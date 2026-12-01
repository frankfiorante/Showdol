/**
 * Unit checks for dates, puzzle numbers, the save format and the daily lock.
 * Run with a DST time zone so the daylight-saving cases are real:
 *
 *   pnpm daily:check        (sets TZ=America/Chicago)
 */
import assert from 'node:assert/strict';
import {addDays, dateKey, daysBetween, formatCountdown, LAUNCH_DATE, msUntilMidnight, puzzleNumber} from '@/game/daily';
import {expireAbandoned, homeState} from '@/game/lock';
import {BACKUP_KEY_PREFIX, canRematch, classifySave, emptySave, finishRecord, parseSave, STORAGE_KEY, writeSave, type GameRecord, type RematchRecord, type SaveData} from '@/game/storage';
import {computeStats} from '@/game/stats';
import {shareText} from '@/game/share';
import {compareResults, parFromWins, parVerdict} from '@/game/par';
import {decodeSave, encodeSave, mergeSaves, TransferError} from '@/game/transfer';
import {parsePractice, stepPractice, type PracticeRecord} from '@/game/practice';

let passed = 0;
async function test(name: string, fn: () => void | Promise<void>) {
  try {
    await fn();
    passed++;
  } catch (e) {
    console.error(`FAIL ${name}\n`, e);
    process.exit(1);
  }
}

assert.equal(Intl.DateTimeFormat().resolvedOptions().timeZone, 'America/Chicago', 'run via pnpm daily:check');

await test('dateKey uses the local date', () => {
  assert.equal(dateKey(new Date(2026, 11, 31, 23, 59)), '2026-12-31');
  assert.equal(dateKey(new Date(2027, 0, 1, 0, 0)), '2027-01-01');
  // 03:30 UTC on Mar 1 is still Feb 28 in Chicago.
  assert.equal(dateKey(new Date('2027-03-01T03:30:00Z')), '2027-02-28');
});

await test('addDays / daysBetween across month, year and DST boundaries', () => {
  assert.equal(addDays('2026-11-30', 1), '2026-12-01');
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(addDays('2027-03-14', 1), '2027-03-15'); // US DST starts Mar 14, 2027
  assert.equal(addDays('2027-11-07', -1), '2027-11-06'); // DST ends Nov 7, 2027
  assert.equal(addDays('2028-02-28', 1), '2028-02-29');
  assert.equal(daysBetween('2026-11-24', '2027-11-24'), 365);
  assert.equal(daysBetween('2027-03-13', '2027-03-15'), 2);
});

await test('puzzle numbers', () => {
  assert.equal(puzzleNumber('2026-11-24', '2026-11-24'), 1);
  assert.equal(puzzleNumber('2026-12-05', '2026-11-24'), 12);
  assert.equal(puzzleNumber('2026-11-23', '2026-11-24'), null);
});

await test('msUntilMidnight, including 23- and 25-hour days', () => {
  assert.equal(msUntilMidnight(new Date(2026, 10, 24, 23, 59, 0)), 60_000);
  assert.equal(msUntilMidnight(new Date(2026, 10, 24, 0, 0, 0)), 86_400_000);
  assert.equal(msUntilMidnight(new Date(2027, 2, 14, 0, 0, 0)), 23 * 3_600_000);
  assert.equal(msUntilMidnight(new Date(2027, 10, 7, 0, 0, 0)), 25 * 3_600_000);
  assert.equal(formatCountdown(3_723_400), '01:02:04');
  assert.equal(formatCountdown(-5), '00:00:00');
});

const rec = (over: Partial<GameRecord> = {}): GameRecord => ({
  puzzleNumber: 1, status: 'in_progress', battleSeed: 'sodium,aa', aiSeed: 'sodium,bb',
  inputLog: [], startedAt: '2026-11-24T10:00:00.000Z', ...over,
});
const save = (games: Record<string, GameRecord>): SaveData => ({...emptySave(), games});

await test('parseSave tolerates garbage and drops malformed records', () => {
  assert.deepEqual(parseSave(null), emptySave());
  assert.deepEqual(parseSave('not json'), emptySave());
  assert.deepEqual(parseSave('[]').games, {});
  assert.deepEqual(parseSave(JSON.stringify({schemaVersion: 99, games: {}})), emptySave());
  const raw = JSON.stringify({
    schemaVersion: 1,
    settings: {logExpanded: false},
    games: {'2026-11-24': rec(), 'bad-key': rec(), '2026-11-25': {status: 'won'}},
  });
  const parsed = parseSave(raw);
  assert.deepEqual(Object.keys(parsed.games), ['2026-11-24']);
  assert.equal(parsed.settings.logExpanded, false);
  assert.equal(parsed.settings.animations, true);
});

await test('classifySave tells current, newer and unreadable saves apart', () => {
  assert.equal(classifySave(null), 'empty');
  assert.equal(classifySave(''), 'empty');
  assert.equal(classifySave(JSON.stringify(emptySave())), 'current');
  assert.equal(classifySave(JSON.stringify({games: {}, schemaVersion: 1})), 'current');
  assert.equal(classifySave(JSON.stringify({schemaVersion: 2, games: {}})), 'newer');
  assert.equal(classifySave(JSON.stringify({games: {}, schemaVersion: 7})), 'newer');
  assert.equal(classifySave('not json'), 'unreadable');
  assert.equal(classifySave('[]'), 'unreadable');
  assert.equal(classifySave(JSON.stringify({schemaVersion: 0})), 'unreadable');
  assert.equal(classifySave(JSON.stringify({schemaVersion: '2'})), 'unreadable');
  assert.equal(classifySave(JSON.stringify({games: {}})), 'unreadable');
});

await test('writeSave never overwrites a save it cannot read', () => {
  const store = new Map<string, string>();
  let full = false;
  const fake = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => {
      if (full) throw new Error('QuotaExceededError');
      store.set(k, v);
    },
  };
  const g = globalThis as {localStorage?: unknown};
  const had = 'localStorage' in g;
  const original = g.localStorage;
  g.localStorage = fake;
  try {
    const mine = save({'2026-11-25': rec()});
    const backups = () => [...store.keys()].filter(k => k.startsWith(BACKUP_KEY_PREFIX));

    // Nothing stored, or a current save: plain write.
    assert.equal(writeSave(mine), 'ok');
    assert.equal(writeSave(mine), 'ok');
    assert.deepEqual(backups(), []);

    // A newer version's save is left alone.
    const newer = JSON.stringify({schemaVersion: 2, games: {'2026-11-25': {kept: true}}});
    store.set(STORAGE_KEY, newer);
    assert.equal(writeSave(mine), 'newer');
    assert.equal(store.get(STORAGE_KEY), newer);

    // Unreadable data is backed up before it's replaced.
    store.set(STORAGE_KEY, '{"games": broken');
    assert.equal(writeSave(mine), 'ok');
    assert.equal(backups().length, 1);
    assert.equal(store.get(backups()[0]), '{"games": broken');
    assert.deepEqual(parseSave(store.get(STORAGE_KEY) ?? null), mine);

    // If the backup can't be written, neither is the save.
    store.clear();
    store.set(STORAGE_KEY, 'garbage');
    full = true;
    assert.equal(writeSave(mine), 'blocked');
    assert.equal(store.get(STORAGE_KEY), 'garbage');
  } finally {
    if (had) g.localStorage = original;
    else delete g.localStorage;
  }
});

await test('decodeSave refuses a code from a newer version', async () => {
  const code = await encodeSave(save({'2026-11-25': rec({status: 'won', finishedAt: '2026-11-25T11:00:00.000Z'})}));
  assert.equal((await decodeSave(code)).schemaVersion, 1);
  // Rebuild the same code with a newer schemaVersion.
  const json = JSON.stringify({schemaVersion: 2, games: {}});
  const deflated = await new Response(new Blob([json]).stream().pipeThrough(new CompressionStream('deflate-raw'))).arrayBuffer();
  const b64 = Buffer.from(deflated).toString('base64url');
  await assert.rejects(decodeSave(code.slice(0, code.indexOf('-') + 1) + b64), (e: unknown) => e instanceof TransferError && /newer version/.test(e.message));
});

await test('home: play, resume, done, before launch', () => {
  const day2 = addDays(LAUNCH_DATE, 1);
  assert.deepEqual(homeState(save({}), day2), {kind: 'play', date: day2, puzzleNumber: 2});
  assert.equal(homeState(save({}), addDays(LAUNCH_DATE, -1)).kind, 'before-launch');
  const t = homeState(save({'2026-11-25': rec()}), '2026-11-25');
  assert.equal(t.kind, 'resume');
  assert.equal(t.kind === 'resume' && t.fromYesterday, false);
  assert.equal(homeState(save({'2026-11-25': rec({status: 'won'})}), '2026-11-25').kind, 'done');
});

await test('home: yesterday\'s unfinished game comes first and locks today', () => {
  const s = save({'2026-11-24': rec()});
  const h = homeState(s, '2026-11-25');
  assert.equal(h.kind, 'resume');
  assert.equal(h.kind === 'resume' && h.date, '2026-11-24');
  assert.equal(h.kind === 'resume' && h.fromYesterday, true);
  // Once it's finished (after midnight), today unlocks.
  const after = save({'2026-11-24': rec({status: 'lost'})});
  assert.equal(homeState(after, '2026-11-25').kind, 'play');
});

await test('expireAbandoned: only games older than yesterday become losses', () => {
  const now = new Date('2026-11-26T15:00:00Z');
  const s = save({'2026-11-24': rec(), '2026-11-25': rec(), '2026-11-23': rec({status: 'won'})});
  const out = expireAbandoned(s, '2026-11-26', now)!;
  assert.equal(out.games['2026-11-24'].status, 'lost');
  assert.equal(out.games['2026-11-24'].abandoned, true);
  assert.equal(out.games['2026-11-25'].status, 'in_progress');
  assert.equal(out.games['2026-11-23'].status, 'won');
  assert.equal(expireAbandoned(out, '2026-11-26', now), null, 'no-op returns null');
});

await test('finishRecord', () => {
  const done = finishRecord(rec(), {
    winner: 'tie', turns: 1000, myFainted: [true, false, true, true, true, true],
    aiRemaining: 2, forfeited: false, aiTeam: ['A', 'B', 'C', 'D', 'E', 'F'],
    aiSeen: [true, true, false, true, false, false],
  }, ['>p1 move 1'], new Date('2026-11-24T12:00:00Z'));
  assert.equal(done.status, 'lost');
  assert.deepEqual(done.aiSeen, [true, true, false, true, false, false]);
  assert.equal(done.turns, 1000);
  assert.deepEqual(done.inputLog, ['>p1 move 1']);
  assert.equal(done.finishedAt, '2026-11-24T12:00:00.000Z');
});

const won = (left: number, over: Partial<GameRecord> = {}) =>
  rec({status: 'won', turns: 20, myFainted: Array.from({length: 6}, (_, i) => i >= left), finishedAt: '2026-11-24T12:00:00Z', ...over});
const lost = (over: Partial<GameRecord> = {}) =>
  rec({status: 'lost', turns: 30, myFainted: Array(6).fill(true), aiRemaining: 2, finishedAt: '2026-11-24T12:00:00Z', ...over});

await test('stats: counts, win %, distribution', () => {
  const s = computeStats(save({
    '2026-11-24': won(3), '2026-11-25': lost(), '2026-11-26': won(6), '2026-11-27': won(0), '2026-11-28': rec(),
  }), '2026-11-28');
  assert.equal(s.played, 4, 'in-progress games are not counted');
  assert.equal(s.wins, 3);
  assert.equal(s.winPct, 75);
  assert.equal(s.losses, 1);
  assert.deepEqual(s.winsByLeft, [0, 1, 0, 1, 0, 0, 1], 'a 0-left win counts as 1 left');
});

await test('stats: streaks', () => {
  const g = {'2026-11-20': won(2), '2026-11-21': won(2), '2026-11-22': won(2), '2026-11-23': lost(), '2026-11-24': won(1), '2026-11-25': won(1)};
  // Today (26th) not played yet: the streak through yesterday is still alive.
  assert.equal(computeStats(save(g), '2026-11-26').currentStreak, 2);
  assert.equal(computeStats(save(g), '2026-11-26').bestStreak, 3);
  // Today finished and won extends it; lost resets it.
  assert.equal(computeStats(save({...g, '2026-11-26': won(4)}), '2026-11-26').currentStreak, 3);
  assert.equal(computeStats(save({...g, '2026-11-26': lost()}), '2026-11-26').currentStreak, 0);
  // A missed day breaks the streak but isn't a loss.
  const missed = computeStats(save(g), '2026-11-27');
  assert.equal(missed.currentStreak, 0);
  assert.equal(missed.losses, 1);
  // Gaps break best-streak runs too.
  assert.equal(computeStats(save({'2026-11-20': won(1), '2026-11-22': won(1)}), '2026-11-22').bestStreak, 1);
});

await test('par: ranks by Pokémon left, then turns', () => {
  assert.ok(compareResults({left: 3, turns: 40}, {left: 2, turns: 10}) < 0, 'more left beats fewer turns');
  assert.ok(compareResults({left: 3, turns: 20}, {left: 3, turns: 25}) < 0, 'same left: fewer turns wins');
  assert.equal(compareResults({left: 3, turns: 20}, {left: 3, turns: 20}), 0);
  assert.equal(parVerdict({left: 4, turns: 50}, {left: 3, turns: 20}), 'beat');
  assert.equal(parVerdict({left: 3, turns: 20}, {left: 3, turns: 20}), 'matched');
  assert.equal(parVerdict({left: 3, turns: 21}, {left: 3, turns: 20}), 'missed');
  assert.equal(parVerdict({left: 2, turns: 5}, {left: 3, turns: 20}), 'missed');
});

await test('par: median win, a result that actually happened', () => {
  assert.equal(parFromWins([]), null);
  const wins = [{left: 1, turns: 30}, {left: 4, turns: 20}, {left: 2, turns: 25}, {left: 2, turns: 18}, {left: 5, turns: 12}];
  assert.deepEqual(parFromWins(wins), {left: 2, turns: 18});
  // Even count: the better of the two middle wins.
  assert.deepEqual(parFromWins(wins.slice(0, 4)), {left: 2, turns: 18});
  assert.deepEqual(wins[0], {left: 1, turns: 30}, 'input is not reordered');
});

await test('stats: par count and streaks', () => {
  const par = {left: 3, turns: 20};
  const g = {
    '2026-11-20': won(4, {par}), // beat
    '2026-11-21': won(3, {par, turns: 20}), // matched
    '2026-11-22': won(3, {par, turns: 21}), // missed
    '2026-11-23': won(5, {par}), '2026-11-24': won(3, {par, turns: 15}),
    '2026-11-25': lost({par}),
    '2026-11-26': won(6), // no par known
  };
  const s = computeStats(save(g), '2026-11-27');
  assert.equal(s.madePar, 4);
  assert.equal(s.parPct, 57);
  assert.equal(s.bestParStreak, 2);
  assert.equal(s.currentParStreak, 0);
  assert.equal(computeStats(save({...g, '2026-11-25': rec()}), '2026-11-25').currentParStreak, 2, "today's unfinished game doesn't break it");
  assert.equal(s.currentStreak, 1, 'win streak is unaffected by par');
});

await test('parseSave keeps a valid par and drops a malformed one', () => {
  const raw = (par: unknown) => JSON.stringify({...save({'2026-11-24': won(3, {par: par as never})})});
  assert.deepEqual(parseSave(raw({left: 3, turns: 20})).games['2026-11-24'].par, {left: 3, turns: 20});
  const bad = parseSave(raw({left: 'x', turns: 20})).games['2026-11-24'];
  assert.ok(bad, 'the game itself survives');
  assert.equal(bad.par, undefined);
});

await test('share text matches the PLAN format', () => {
  const par = {left: 3, turns: 30};
  assert.equal(shareText({...won(5), puzzleNumber: 12, turns: 22, par, won: true}),
    'Showdol #12 · W · Beat par ⭐\nYou: 5 Pokémon remaining, 22 turns\nPar: 3 Pokémon remaining, 30 turns\n🟩🟩🟩🟩🟩⬛\nhttps://showdol.com');
  assert.equal(shareText({...won(3), puzzleNumber: 12, turns: 30, par, won: true}).split('\n')[0], 'Showdol #12 · W · Matched par');
  assert.equal(shareText({...won(3), puzzleNumber: 12, turns: 31, par, won: true}).split('\n')[0], 'Showdol #12 · W · Missed par');
  assert.equal(shareText({...lost(), puzzleNumber: 12, turns: 31, par, won: false}),
    'Showdol #12 · L in 31 turns (AI had 2 Pokémon remaining)\nPar: 3 Pokémon remaining, 30 turns\n⬛⬛⬛⬛⬛⬛\nhttps://showdol.com');
  // Without a par (older puzzle files) the old headline stays.
  assert.equal(shareText({...won(3), puzzleNumber: 12, turns: 23, won: true}),
    'Showdol #12 · W in 23 turns\n🟩🟩🟩⬛⬛⬛\nhttps://showdol.com');
  assert.equal(shareText({...lost(), puzzleNumber: 12, turns: 31, won: false}),
    'Showdol #12 · L in 31 turns (AI had 2 Pokémon remaining)\n⬛⬛⬛⬛⬛⬛\nhttps://showdol.com');
  assert.equal(shareText({...lost({forfeited: true}), puzzleNumber: 3, won: false}).split('\n')[0], 'Showdol #3 · L (forfeit)');
  assert.equal(shareText({puzzleNumber: 4, won: false, abandoned: true}), 'Showdol #4 · L (unfinished)\nhttps://showdol.com');
  assert.equal(shareText({...won(6), puzzleNumber: 1, turns: 1, won: true}).split('\n')[0], 'Showdol #1 · W in 1 turn');
});

await test('export code round-trips and rejects junk', async () => {
  const log = Array.from({length: 80}, (_, i) => `>p${(i % 2) + 1} move ${(i % 4) + 1}`);
  const s = save({'2026-11-24': won(3, {inputLog: log}), '2026-11-25': rec({inputLog: ['>p1 move 1', '>p2 move 2']})});
  const code = await encodeSave(s);
  assert.match(code, /^SHOWDOL1-[A-Za-z0-9_-]+$/);
  const back = await decodeSave(`  ${code.slice(0, 20)}\n${code.slice(20)} `); // whitespace is ignored
  assert.deepEqual(back.games['2026-11-24'], {...s.games['2026-11-24'], battleSeed: '', aiSeed: '', inputLog: []},
    'finished games drop what only resume needs');
  assert.deepEqual(back.games['2026-11-25'], s.games['2026-11-25'], 'unfinished games keep theirs, so they can resume');
  for (const bad of ['hello', 'SHOWDOL1-', 'SHOWDOL1-abc', code.slice(0, -10)]) {
    await assert.rejects(decodeSave(bad), TransferError, bad);
  }
});

await test('merge: finished beats unfinished, earliest finish wins', () => {
  const here = save({'2026-11-24': rec(), '2026-11-25': won(2, {finishedAt: '2026-11-25T10:00:00Z'})});
  const there = save({
    '2026-11-23': lost(),
    '2026-11-24': won(5),
    '2026-11-25': lost({finishedAt: '2026-11-25T20:00:00Z'}),
  });
  const {save: merged, added, replaced} = mergeSaves(here, there);
  assert.equal(added, 1);
  assert.equal(replaced, 1);
  assert.equal(merged.games['2026-11-24'].status, 'won');
  assert.equal(merged.games['2026-11-25'].status, 'won', 'kept the result that finished first');
});

await test('rematch: only after a loss, never counts, survives save and export', async () => {
  const rematch = (over: Partial<RematchRecord> = {}): RematchRecord => ({
    status: 'in_progress', battleSeed: 'sodium,cc', aiSeed: 'sodium,dd', inputLog: ['>p1 move 1'], attempt: 1,
    startedAt: '2026-11-24T13:00:00.000Z', ...over,
  });
  const result = {winner: 'player' as const, turns: 18, myFainted: [false, false, false, false, true, true], aiRemaining: 0,
    forfeited: false, aiTeam: ['A', 'B', 'C', 'D', 'E', 'F'], aiSeen: Array(6).fill(true)};
  const beaten = finishRecord(rematch(), result, ['>p1 move 1'], new Date('2026-11-24T14:00:00Z'));
  assert.equal(beaten.status, 'won');
  assert.equal(beaten.attempt, 1);

  assert.equal(canRematch(lost()), true);
  assert.equal(canRematch(lost({rematch: rematch({status: 'lost', attempt: 2})})), true, 'again after a lost rematch');
  assert.equal(canRematch(lost({rematch: rematch()})), false, 'one at a time');
  assert.equal(canRematch(lost({rematch: beaten})), false, 'not after winning one');
  assert.equal(canRematch(won(3)), false);
  assert.equal(canRematch(rec()), false);

  // Share text, stats, streaks and the lock only ever read the daily game.
  const par = {left: 3, turns: 30};
  const day = lost({par, rematch: beaten});
  assert.equal(shareText({...day, won: false}), shareText({...lost({par}), won: false}));
  const stats = computeStats(save({'2026-11-23': won(2), '2026-11-24': day}), '2026-11-24');
  assert.equal(stats.wins, 1);
  assert.equal(stats.losses, 1);
  assert.equal(stats.currentStreak, 0);
  assert.equal(stats.madePar, 0);
  assert.equal(homeState(save({'2026-11-24': lost({rematch: rematch()})}), '2026-11-24').kind, 'done',
    'a rematch in progress doesn\'t reopen the day');
  assert.equal(expireAbandoned(save({'2026-11-20': lost({rematch: rematch()})}), '2026-11-24', new Date()), null);

  // Saved and read back; a malformed rematch is dropped, not the game.
  assert.deepEqual(parseSave(JSON.stringify(save({'2026-11-24': day}))).games['2026-11-24'], day);
  const junk = JSON.stringify(save({'2026-11-24': {...lost(), rematch: {status: 'won'}} as unknown as GameRecord}));
  assert.deepEqual(parseSave(junk).games['2026-11-24'], lost());

  // Export slims a finished rematch like a finished game, and keeps one in progress.
  const back = await decodeSave(await encodeSave(save({'2026-11-24': day, '2026-11-25': lost({rematch: rematch()})})));
  assert.deepEqual(back.games['2026-11-24'].rematch, {...beaten, battleSeed: '', aiSeed: '', inputLog: []});
  assert.deepEqual(back.games['2026-11-25'].rematch, rematch());
});

await test('practice save: parses, drops garbage, finishes', () => {
  const p: PracticeRecord = {
    status: 'in_progress', teamSeeds: {player: 'sodium,aa', ai: 'sodium,bb'}, playerTeam: 'x', aiTeam: 'y',
    battleSeed: 'sodium,cc', aiSeed: 'sodium,dd', inputLog: ['>p1 move 1'], startedAt: '2026-11-24T10:00:00.000Z',
  };
  assert.deepEqual(parsePractice(JSON.stringify(p)), p);
  for (const bad of [null, '', 'not json', '[]', '5', JSON.stringify({...p, playerTeam: undefined}),
    JSON.stringify({...p, inputLog: [1]}), JSON.stringify({...p, status: 'finished'})]) {
    assert.equal(parsePractice(bad), null, String(bad));
  }
  const mid = stepPractice(p, null, 4, ['>p1 move 1', '>p2 move 2'], new Date());
  assert.equal(mid.status, 'in_progress');
  assert.equal(mid.turns, 4);
  const result = {winner: 'ai' as const, turns: 9, myFainted: Array(6).fill(true), aiRemaining: 2, forfeited: false,
    aiTeam: ['A', 'B', 'C', 'D', 'E', 'F'], aiSeen: [true, true, false, false, false, false]};
  const done = stepPractice(mid, result, 9, mid.inputLog, new Date('2026-11-24T11:00:00Z'));
  assert.equal(done.status, 'finished');
  assert.equal(done.turns, 9);
  assert.deepEqual(parsePractice(JSON.stringify(done)), done);
  // Practice lives under its own key, so the daily save never sees it.
  assert.deepEqual(parseSave(JSON.stringify(done)), emptySave());
});

console.log(`daily-check: ${passed} groups passed`);
