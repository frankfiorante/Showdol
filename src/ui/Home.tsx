'use client';

import Link from 'next/link';
import {shareText} from '@/game/share';
import {Footer, Nav} from '@/ui/Nav';
import {ShareButton} from '@/ui/ShareButton';
import {useCallback, useEffect, useState} from 'react';
import type {PuzzleFile} from '@/engine/puzzle';
import type {BattleView} from '@/engine/view';
import {dateKey, formatCountdown, msUntilMidnight, puzzleNumber} from '@/game/daily';
import {expireAbandoned, homeState, type HomeState} from '@/game/lock';
import {finishRecord, loadSave, newerSaveStored, writeSave, type GameRecord, type SaveData, type SaveWrite} from '@/game/storage';
import {BattleScreen} from '@/ui/BattleScreen';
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

/** Fetches a date's puzzle file, cached per date. */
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
  /** Date of the game open in the battle screen, if any. */
  const [openDate, setOpenDate] = useState<string | null>(null);
  const [storage, setStorage] = useState<SaveWrite>('ok');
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
    if (expired) commit(expired);
    else if (!save) setSave(current);
  }, [today, openDate, save, commit]);

  const home: HomeState | null = save && today ? homeState(save, today) : null;
  const puzzleDate = openDate ?? (home && home.kind !== 'before-launch' ? home.date : null);
  const puzzle = usePuzzle(puzzleDate);
  const loadedPuzzle = puzzle instanceof Error ? null : puzzle;
  /** Par for a date, if its puzzle file is the one loaded. */
  const parFor = (date: string) => (loadedPuzzle?.date === date ? loadedPuzzle.par : undefined);

  const onStep = useCallback(
    (view: BattleView, inputLog: string[]) => {
      if (!openDate) return;
      // Re-read storage so another tab's writes to other dates aren't lost.
      const latest = loadSave();
      const rec = latest.games[openDate] ?? save?.games[openDate];
      if (!rec) return;
      // Games started before par existed pick it up when they finish.
      const par = rec.par ?? (loadedPuzzle?.date === openDate ? loadedPuzzle.par : undefined);
      const updated: GameRecord = view.result ? finishRecord({...rec, ...(par && {par})}, view.result, inputLog, new Date())
        : {...rec, inputLog, turns: view.turn};
      commit({...latest, games: {...latest.games, [openDate]: updated}});
    },
    [openDate, save, commit, loadedPuzzle],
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
    setOpenDate(date);
    battle.start({teams: p, battleSeed: rec.battleSeed, aiSeed: rec.aiSeed});
  }

  function resume(p: PuzzleFile, date: string, rec: GameRecord) {
    setOpenDate(date);
    battle.start({teams: p, battleSeed: rec.battleSeed, aiSeed: rec.aiSeed, inputLog: rec.inputLog});
  }

  function closeBattle() {
    battle.reset();
    setOpenDate(null);
  }

  function giveUpBrokenGame() {
    if (!openDate) return;
    const latest = loadSave();
    const rec = latest.games[openDate];
    if (rec) {
      const lost: GameRecord = {...rec, status: 'lost', abandoned: true, finishedAt: new Date().toISOString()};
      commit({...latest, games: {...latest.games, [openDate]: lost}});
    }
    closeBattle();
  }

  if (!now || !save || !home) {
    return <main><Nav mode="daily" /><Intro /><p className="muted">Loading…</p></main>;
  }

  if (battle.error) {
    return (
      <main>
        <Nav mode="daily" />
        <section className="card">
          {battle.error.replayFailed ? (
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
          logExpanded={save.settings.logExpanded}
          onToggleLog={() => {
            const latest = loadSave();
            commit({...latest, settings: {...latest.settings, logExpanded: !save.settings.logExpanded}});
          }}
          pending={battle.pending}
          notice={battle.notice}
          onChoose={battle.choose}
          onForfeit={battle.forfeit}
          onDone={closeBattle}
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
          loading={!!openDate || battle.pending} countdown={countdown} firstTime={!Object.keys(save.games).length}
          newerSave={storage === 'newer'} onPlay={(p, d) => play(p, d)} onResume={(p, d, r) => resume(p, d, r)} />
      </div>
      <Footer />
    </main>
  );
}

/**
 * What Showdol is, for screen readers and search engines (it's in the
 * prerendered HTML; the rest of the page waits for the browser). The matchup
 * says it visually.
 */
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

function HomeCard({home, puzzle, puzzleError, loading, countdown, firstTime, newerSave, onPlay, onResume}: {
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
}) {
  if (home.kind === 'before-launch') {
    return <section className="card"><p>Showdol hasn&apos;t launched yet. Check back soon.</p></section>;
  }

  if (home.kind === 'done') {
    const r = {...home.record, par: home.record.par ?? (puzzle?.date === home.date ? puzzle.par : undefined)};
    const won = r.status === 'won';
    return (
      <>
        <PuzzleHead number={r.puzzleNumber} date={home.date} />
        <ResultView outcome={won ? 'won' : 'lost'} title={r.abandoned ? 'Not finished' : undefined}
          turns={r.abandoned ? undefined : r.turns} myFainted={r.myFainted} aiRemaining={r.aiRemaining}
          forfeited={r.forfeited} aiTeam={r.aiTeam} aiSeen={r.aiSeen} par={r.par}>
          <ShareButton text={shareText({...r, won}, window.location.host)} />
        </ResultView>
        {r.abandoned && <p className="muted small countdown">An unfinished game counts as a loss.</p>}
        <p className="countdown">Next puzzle in {countdown}</p>
        <p className="countdown small"><Link href="/stats">See your stats</Link></p>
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
        {home.kind === 'play' && !newerSave && <p className="muted small">One try a day. It counts once you start.</p>}
        {home.kind === 'play' && firstTime && (
          <p className="small">New here? <Link href="/how-to-play">How to play</Link></p>
        )}
      </div>
    </>
  );
}
