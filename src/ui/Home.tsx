'use client';

import Link from 'next/link';
import {shareText} from '@/game/share';
import {InstallPrompt} from '@/ui/InstallPrompt';
import {Footer, Nav} from '@/ui/Nav';
import {ShareButton} from '@/ui/ShareButton';
import {useCallback, useEffect, useState, type ReactNode} from 'react';
import type {PuzzleFile} from '@/engine/puzzle';
import type {BattleView} from '@/engine/view';
import {dateKey, formatCountdown, msUntilMidnight, puzzleNumber} from '@/game/daily';
import {expireAbandoned, homeState, type HomeState} from '@/game/lock';
import {canRematch, finishRecord, loadSave, newerSaveStored, writeSave, type GameRecord, type RematchRecord, type SaveData, type SaveWrite} from '@/game/storage';
import {finishFields, track} from '@/game/track';
import {BattleLog, BattleScreen} from '@/ui/BattleScreen';
import {Bolt} from '@/ui/Bolt';
import {shortPar} from '@/ui/format';
import {ResultView} from '@/ui/ResultView';
import {Sprite} from '@/ui/Sprite';
import {viewFromSet, WithPokemonTip} from '@/ui/PokemonTip';
import {randomSeed, useBattle} from '@/ui/useBattle';

/** Updates every second so the countdown runs and midnight is noticed. */
function useNow() {
  const [now, setNow] = useState<Date | null>(null);
  useEffect(() => {
    setNow(new Date());
    const id = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(id);
  }, []);
  return now;
}

function usePuzzle(date: string | null) {
  const [cache, setCache] = useState<Record<string, PuzzleFile | Error>>({});
  useEffect(() => {
    if (!date || cache[date]) return;
    fetch(`/puzzles/${date}.json`)
      .then(r => (r.ok ? r.json() : Promise.reject(new Error(`No puzzle file for ${date}.`))))
      .then((p: PuzzleFile) => setCache(c => ({...c, [date]: p})))
      .catch((e: Error) => setCache(c => ({...c, [date]: e})));
  }, [date, cache]);
  return date ? cache[date] : undefined;
}

export function Home() {
  const now = useNow();
  const [save, setSave] = useState<SaveData | null>(null);
  const [openDate, setOpenDate] = useState<string | null>(null);
  /** Battle seed of the rematch open in the battle screen, if it's a rematch rather than the daily game. */
  const [openRematch, setOpenRematch] = useState<string | null>(null);
  const [storage, setStorage] = useState<SaveWrite>('ok');
  /** The finished daily game's log is shown on the home card, replayed from its saved choices. */
  const [logOpen, setLogOpen] = useState(false);
  const today = now ? dateKey(now) : null;

  const commit = useCallback((next: SaveData) => {
    setSave(next);
    setStorage(writeSave(next));
  }, []);

  // Load once, then expire abandoned games whenever the day changes (not mid-battle).
  useEffect(() => {
    if (!today || openDate) return;
    if (!save && newerSaveStored()) setStorage('newer');
    const current = save ?? loadSave();
    const expired = expireAbandoned(current, today, new Date());
    if (expired) {
      for (const [date, rec] of Object.entries(expired.games)) {
        if (rec.abandoned && current.games[date]?.status === 'in_progress') trackAbandoned(rec);
      }
      commit(expired);
    }
    else if (!save) setSave(current);
  }, [today, openDate, save, commit]);

  const home: HomeState | null = save && today ? homeState(save, today) : null;
  const puzzleDate = openDate ?? (home && home.kind !== 'before-launch' ? home.date : null);
  const puzzle = usePuzzle(puzzleDate);
  const loadedPuzzle = puzzle instanceof Error ? null : puzzle;
  const parFor = (date: string) => (loadedPuzzle?.date === date ? loadedPuzzle.par : undefined);

  const onStep = useCallback(
    (view: BattleView, inputLog: string[]) => {
      if (!openDate) return;
      // Re-read storage so another tab's writes to other dates aren't lost.
      const latest = loadSave();
      const rec = latest.games[openDate] ?? save?.games[openDate];
      if (!rec) return;
      if (openRematch) {
        const r = rec.rematch;
        // Another tab started a newer rematch; leave it alone.
        if (r?.battleSeed !== openRematch) return;
        if (view.result && r.status === 'in_progress') {
          track(r.battleSeed, {mode: 'rematch', phase: 'finish', puzzle: rec.puzzleNumber, attempt: r.attempt, ...finishFields(view.result, rec.par)});
        }
        const updated: RematchRecord = view.result ? finishRecord(r, view.result, inputLog, new Date()) : {...r, inputLog, turns: view.turn};
        commit({...latest, games: {...latest.games, [openDate]: {...rec, rematch: updated}}});
        return;
      }
      // Games started before par existed pick it up when they finish.
      const par = rec.par ?? (loadedPuzzle?.date === openDate ? loadedPuzzle.par : undefined);
      if (view.result && rec.status === 'in_progress') {
        track(rec.battleSeed, {mode: 'daily', phase: 'finish', puzzle: rec.puzzleNumber, ...finishFields(view.result, par)});
      }
      const updated: GameRecord = view.result ? finishRecord({...rec, ...(par && {par})}, view.result, inputLog, new Date())
        : {...rec, inputLog, turns: view.turn};
      commit({...latest, games: {...latest.games, [openDate]: updated}});
    },
    [openDate, openRematch, save, commit, loadedPuzzle],
  );
  const battle = useBattle(onStep);

  // A game finished before par existed gets it once the day's puzzle file is loaded, so it counts in stats.
  const doneDate = home?.kind === 'done' && !home.record.par ? home.date : null;
  useEffect(() => {
    if (!doneDate || loadedPuzzle?.date !== doneDate || !loadedPuzzle.par) return;
    const latest = loadSave();
    const rec = latest.games[doneDate];
    if (rec && !rec.par) commit({...latest, games: {...latest.games, [doneDate]: {...rec, par: loadedPuzzle.par}}});
  }, [doneDate, loadedPuzzle, commit]);

  function play(p: PuzzleFile, date: string) {
    const latest = loadSave();
    if (latest.games[date]) {
      // Started in another tab meanwhile; show whatever state that left.
      setSave(latest);
      return;
    }
    const rec: GameRecord = {
      puzzleNumber: puzzleNumber(date)!,
      status: 'in_progress',
      battleSeed: randomSeed(),
      aiSeed: randomSeed(),
      inputLog: [],
      ...(p.par && {par: p.par}),
      startedAt: new Date().toISOString(),
    };
    // The day counts from here, before the engine even loads.
    commit({...latest, games: {...latest.games, [date]: rec}});
    track(rec.battleSeed, {mode: 'daily', phase: 'start', puzzle: rec.puzzleNumber});
    setOpenDate(date);
    battle.start({teams: p, battleSeed: rec.battleSeed, aiSeed: rec.aiSeed});
  }

  function resume(p: PuzzleFile, date: string, rec: GameRecord) {
    setOpenDate(date);
    setOpenRematch(null);
    battle.start({teams: p, battleSeed: rec.battleSeed, aiSeed: rec.aiSeed, inputLog: rec.inputLog});
  }

  function rematch(p: PuzzleFile, date: string) {
    const latest = loadSave();
    const rec = latest.games[date];
    if (rec?.rematch?.status === 'in_progress') {
      // Started in another tab meanwhile.
      setSave(latest);
      resumeRematch(p, date, rec.rematch);
      return;
    }
    setLogOpen(false);
    if (!rec || !canRematch(rec)) {
      setSave(latest);
      closeBattle();
      return;
    }
    const next: RematchRecord = {
      status: 'in_progress',
      battleSeed: randomSeed(),
      aiSeed: randomSeed(),
      inputLog: [],
      attempt: (rec.rematch?.attempt ?? 0) + 1,
      startedAt: new Date().toISOString(),
    };
    commit({...latest, games: {...latest.games, [date]: {...rec, rematch: next}}});
    track(next.battleSeed, {mode: 'rematch', phase: 'start', puzzle: rec.puzzleNumber, attempt: next.attempt});
    setOpenDate(date);
    setOpenRematch(next.battleSeed);
    battle.start({teams: p, battleSeed: next.battleSeed, aiSeed: next.aiSeed});
  }

  function resumeRematch(p: PuzzleFile, date: string, r: RematchRecord) {
    setOpenDate(date);
    setOpenRematch(r.battleSeed);
    battle.start({teams: p, battleSeed: r.battleSeed, aiSeed: r.aiSeed, inputLog: r.inputLog});
  }

  function closeBattle() {
    battle.reset();
    setOpenDate(null);
    setOpenRematch(null);
    setLogOpen(false);
  }

  function showLog(p: PuzzleFile, rec: GameRecord) {
    setLogOpen(true);
    battle.start({teams: p, battleSeed: rec.battleSeed, aiSeed: rec.aiSeed, inputLog: rec.inputLog});
  }

  function hideLog() {
    setLogOpen(false);
    battle.reset();
  }

  function giveUpBrokenGame() {
    if (!openDate) return;
    const latest = loadSave();
    const rec = latest.games[openDate];
    const finishedAt = new Date().toISOString();
    if (rec && openRematch) {
      if (rec.rematch?.battleSeed === openRematch) {
        if (rec.rematch.status === 'in_progress') {
          track(rec.rematch.battleSeed, {mode: 'rematch', phase: 'finish', puzzle: rec.puzzleNumber, attempt: rec.rematch.attempt, outcome: 'abandoned'});
        }
        commit({...latest, games: {...latest.games, [openDate]: {...rec, rematch: {...rec.rematch, status: 'lost', finishedAt}}}});
      }
    } else if (rec) {
      const lost: GameRecord = {...rec, status: 'lost', abandoned: true, finishedAt};
      if (rec.status === 'in_progress') trackAbandoned(rec);
      commit({...latest, games: {...latest.games, [openDate]: lost}});
    }
    closeBattle();
  }

  if (!now || !save || !home) {
    return <main><Nav mode="daily" /><Intro /><p className="muted">Loading…</p></main>;
  }

  const logShown = logOpen && !openDate;

  if (battle.error && !logShown) {
    return (
      <main>
        <Nav mode="daily" />
        <section className="card">
          {battle.error.replayFailed && openRematch ? (
            <>
              <p><strong>This rematch can&apos;t be restored.</strong></p>
              <p className="muted small">The game engine may have changed since it was started. Your daily result stays the same.</p>
              <button className="primary" onClick={giveUpBrokenGame}>End the rematch</button>
            </>
          ) : battle.error.replayFailed ? (
            <>
              <p><strong>This saved game can&apos;t be restored.</strong></p>
              <p className="muted small">The game engine may have changed since it was started. It can be recorded as a loss.</p>
              <button className="primary" onClick={giveUpBrokenGame}>Record as a loss</button>
            </>
          ) : (
            <>
              <p><strong>Something went wrong in the battle engine.</strong></p>
              <button onClick={closeBattle}>Back</button>
            </>
          )}
          <pre className="small" style={{marginTop: 12}}>{battle.error.message}</pre>
        </section>
      </main>
    );
  }

  if (openDate && battle.view) {
    const p = loadedPuzzle?.date === openDate ? loadedPuzzle : null;
    // Rematches are for today's puzzle only; yesterday's, finished late, just closes.
    const onRematch = p && openDate === today && storage !== 'newer' ? () => rematch(p, openDate) : undefined;
    return (
      <main className="battle-main">
        {storage === 'newer' && (
          <p className="notice small">A newer version of Showdol is open in another tab. This game is no longer being saved. Reload to continue there.</p>
        )}
        <BattleScreen
          puzzleNumber={save.games[openDate]?.puzzleNumber ?? puzzleNumber(openDate)!}
          par={save.games[openDate]?.par ?? parFor(openDate)}
          view={battle.view}
          log={battle.log}
          latest={battle.latest}
          events={battle.events}
          logExpanded={save.settings.logExpanded}
          onToggleLog={() => {
            const latest = loadSave();
            commit({...latest, settings: {...latest.settings, logExpanded: !save.settings.logExpanded}});
          }}
          animations={save.settings.animations}
          onToggleAnimations={() => {
            const latest = loadSave();
            commit({...latest, settings: {...latest.settings, animations: !save.settings.animations}});
          }}
          pending={battle.pending}
          notice={battle.notice}
          onChoose={battle.choose}
          onForfeit={battle.forfeit}
          onDone={closeBattle}
          rematch={openRematch ? save.games[openDate]?.rematch?.attempt : undefined}
          onRematch={onRematch}
        />
      </main>
    );
  }

  const countdown = formatCountdown(msUntilMidnight(now));

  return (
    <main>
      <Nav mode="daily" />
      <Intro />
      <div className="home">
        {storage === 'blocked' && (
          <p className="notice small">This browser isn&apos;t saving progress (private mode or storage blocked).</p>
        )}
        {storage === 'newer' && (
          <p className="notice small">A newer version of Showdol saved your games. Reload the page to see them and keep saving.</p>
        )}
        <HomeCard home={home} puzzle={loadedPuzzle} puzzleError={puzzle instanceof Error ? puzzle.message : null}
          loading={!!openDate || (battle.pending && !logShown)} countdown={countdown} firstTime={!Object.keys(save.games).length}
          newerSave={storage === 'newer'} onPlay={(p, d) => play(p, d)} onResume={(p, d, r) => resume(p, d, r)}
          onRematch={(p, d) => rematch(p, d)}
          log={logShown ? {lines: battle.view ? battle.log : null, loading: battle.pending, failed: !!battle.error} : null}
          onToggleLog={(p, r) => (logShown ? hideLog() : showLog(p, r))}
          showInstall={storage === 'ok' && !save.settings.installDismissed}
          onDismissInstall={() => {
            const latest = loadSave();
            commit({...latest, settings: {...latest.settings, installDismissed: true}});
          }} />
      </div>
      <Footer />
    </main>
  );
}

function trackAbandoned(rec: GameRecord) {
  track(rec.battleSeed, {mode: 'daily', phase: 'finish', puzzle: rec.puzzleNumber, outcome: 'abandoned', turns: rec.turns});
}

function RematchAction({rec, loading, disabled, onClick, children}: {
  rec: GameRecord;
  loading: boolean;
  disabled: boolean;
  onClick: () => void;
  /** More actions, placed between the rematch button and its note. */
  children?: ReactNode;
}) {
  const r = rec.rematch;
  const turns = r?.turns === undefined ? '' : ` in ${r.turns} ${r.turns === 1 ? 'turn' : 'turns'}`;
  const status = r?.status === 'won' ? `Won the rematch${turns}. ` : r?.status === 'lost' ? 'Lost the rematch. ' : 'Same teams, new luck. ';
  return (
    <>
      <button disabled={disabled} onClick={onClick}>
        {loading ? 'Loading battle…' : r?.status === 'in_progress' ? `Resume rematch (turn ${r.turns ?? 1})` : r ? 'Rematch again' : 'Rematch'}
      </button>
      {children}
      <p className="muted small">
        {status}Only your first battle counts.
      </p>
    </>
  );
}

// For screen readers and search engines: it's in the prerendered HTML, while the rest of the page waits for
// the browser. The matchup says it visually.
function Intro() {
  return (
    <div className="sr-only">
      <h1>A daily Pokémon battle against the AI</h1>
      <p>
        Every day, everyone gets the same Gen 9 Random Battle team and faces the same AI team. One battle a day,
        played right in your browser.
      </p>
    </div>
  );
}

/** "2026-11-28" → "Saturday, Nov 28". */
function longDate(key: string) {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString('en-US', {weekday: 'long', month: 'short', day: 'numeric'});
}

function PuzzleHead({number, date}: {number: number; date: string}) {
  return (
    <div className="puzzle-head">
      <h2>Puzzle #{number}</h2>
      <span className="muted small">{longDate(date)}</span>
    </div>
  );
}

function HomeCard({home, puzzle, puzzleError, loading, countdown, firstTime, newerSave, showInstall, onPlay, onResume, onRematch, log, onToggleLog, onDismissInstall}: {
  home: HomeState;
  firstTime: boolean;
  /** A newer version's save is stored. Nothing here could be saved, so starting a game is blocked. */
  newerSave: boolean;
  puzzle: PuzzleFile | null | undefined;
  puzzleError: string | null;
  loading: boolean;
  countdown: string;
  onPlay: (p: PuzzleFile, date: string) => void;
  onResume: (p: PuzzleFile, date: string, rec: GameRecord) => void;
  onRematch: (p: PuzzleFile, date: string) => void;
  /** The finished game's log, while open. `lines` is null until the replay is done. */
  log: {lines: string[] | null; loading: boolean; failed: boolean} | null;
  onToggleLog: (p: PuzzleFile, rec: GameRecord) => void;
  /** Offer "add to home screen" after the day's game (it still hides where that isn't possible). */
  showInstall: boolean;
  onDismissInstall: () => void;
}) {
  const logReady = !!log?.lines;
  useEffect(() => {
    if (logReady) document.getElementById('battle-log')?.scrollIntoView({block: 'nearest'});
  }, [logReady]);

  if (home.kind === 'before-launch') {
    return <section className="card"><p>Showdol hasn&apos;t launched yet. Check back soon.</p></section>;
  }

  if (home.kind === 'done') {
    const r = {...home.record, par: home.record.par ?? (puzzle?.date === home.date ? puzzle.par : undefined)};
    const won = r.status === 'won';
    const logButton = (
      <button aria-expanded={!!log} aria-controls="battle-log" disabled={!puzzle || loading || !!log?.loading}
        onClick={() => puzzle && onToggleLog(puzzle, home.record)}>
        {log?.loading ? 'Loading log…' : log ? 'Hide battle log' : 'Battle log'}
      </button>
    );
    return (
      <>
        <PuzzleHead number={r.puzzleNumber} date={home.date} />
        <ResultView outcome={won ? 'won' : 'lost'} title={r.abandoned ? 'Not finished' : undefined}
          turns={r.abandoned ? undefined : r.turns} myFainted={r.myFainted} aiRemaining={r.aiRemaining}
          forfeited={r.forfeited} aiTeam={r.aiTeam} aiSeen={r.aiSeen} par={r.par}>
          <ShareButton text={shareText({...r, won})} />
          {newerSave ? logButton : (
            <RematchAction rec={r} loading={loading} disabled={!puzzle || loading || !!log?.loading}
              onClick={() => puzzle && onRematch(puzzle, home.date)}>
              {logButton}
            </RematchAction>
          )}
        </ResultView>
        {log?.failed && <p className="muted small countdown">This battle&apos;s log can&apos;t be rebuilt.</p>}
        {log?.lines && <BattleLog lines={log.lines} />}
        {r.abandoned && <p className="muted small countdown">An unfinished game counts as a loss.</p>}
        <p className="countdown">Next puzzle in {countdown}</p>
        <p className="countdown small"><Link href="/stats">See your stats</Link></p>
        {showInstall && <InstallPrompt onDismiss={onDismissInstall} />}
      </>
    );
  }

  const number = home.kind === 'play' ? home.puzzleNumber : home.record.puzzleNumber;
  const team = puzzle?.playerSpecies;
  return (
    <>
      <PuzzleHead number={number} date={home.date} />
      {home.kind === 'resume' && home.fromYesterday && (
        <p className="notice small">
          Yesterday&apos;s game isn&apos;t finished. Finish it in the next {countdown} or it counts as a loss.
          Today&apos;s puzzle unlocks after.
        </p>
      )}
      <section className="matchup" aria-label="The matchup">
        <div className="side you">
          <h3>You</h3>
          {team ? (
            <ol className="team-grid">
              {team.map((s, i) => {
                const set = puzzle?.playerSets?.[i];
                const member = (
                  <>
                    <Sprite species={s} size={44} />
                    <span>{s}</span>
                  </>
                );
                return (
                  <li key={s}>
                    {set ? (
                      <WithPokemonTip p={viewFromSet(set, i)} tapToggle tabIndex={0} role="button"
                        aria-label={`Details: ${s}`} className="team-member">
                        {member}
                      </WithPokemonTip>
                    ) : <span className="team-member">{member}</span>}
                  </li>
                );
              })}
            </ol>
          ) : (
            <p className="small">{puzzleError ?? 'Loading…'}</p>
          )}
        </div>
        <Bolt top="var(--you)" bottom="var(--foe)" />
        <div className="side them">
          <div className="side-head">
            <h3>The AI</h3>
            <span>Hidden until sent out</span>
          </div>
          <ul className="hidden-team" aria-label="Six hidden Pokémon">
            {Array.from({length: 6}, (_, i) => <li key={i} aria-hidden>?</li>)}
          </ul>
        </div>
      </section>
      {puzzle?.par && (
        <div className="par-row">
          <span className="muted">Par</span>
          <strong>{shortPar(puzzle.par)}</strong>
          <Link href="/how-to-play#par" aria-label="How par works">How?</Link>
        </div>
      )}
      <div className="home-action">
        {newerSave ? (
          <button className="primary wide" onClick={() => window.location.reload()}>Reload to play</button>
        ) : (
          <button
            className="primary wide"
            disabled={!puzzle || loading}
            onClick={() => {
              if (!puzzle) return;
              if (home.kind === 'resume') onResume(puzzle, home.date, home.record);
              else onPlay(puzzle, home.date);
            }}
          >
            {loading ? 'Loading battle…' : home.kind === 'resume' ? `Resume (turn ${home.record.turns ?? 1})` : 'Battle'}
          </button>
        )}
        {home.kind === 'play' && !newerSave && <p className="muted small">Only your first battle counts, from the moment you start.</p>}
        {home.kind === 'play' && firstTime && (
          <p className="small">New here? <Link href="/how-to-play">How to play</Link></p>
        )}
      </div>
    </>
  );
}
