'use client';

import {useCallback, useEffect, useRef, useState} from 'react';
import type {BattleView} from '@/engine/view';
import {loadPractice, stepPractice, writePractice, type PracticeRecord} from '@/game/practice';
import {loadSave, writeSave, type Settings} from '@/game/storage';
import {finishFields, track} from '@/game/track';
import {BattleScreen} from '@/ui/BattleScreen';
import {Footer, Nav} from '@/ui/Nav';
import {ResultView} from '@/ui/ResultView';
import {randomSeed, useBattle} from '@/ui/useBattle';

export function Practice() {
  /** undefined while loading; null when there's no saved practice game. */
  const [rec, setRec] = useState<PracticeRecord | null | undefined>(undefined);
  /** Mirrors `rec` synchronously, so a step that lands right after a new game saves to it. */
  const recRef = useRef<PracticeRecord | null>(null);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [open, setOpen] = useState(false);
  const [storageOk, setStorageOk] = useState(true);

  useEffect(() => {
    const saved = loadPractice();
    recRef.current = saved;
    setRec(saved);
    setSettings(loadSave().settings);
  }, []);

  const commit = useCallback((next: PracticeRecord) => {
    recRef.current = next;
    setRec(next);
    setStorageOk(writePractice(next));
  }, []);

  const onStep = useCallback(
    (view: BattleView, inputLog: string[]) => {
      const cur = recRef.current;
      if (cur?.status !== 'in_progress') return;
      if (view.result) track(cur.battleSeed, {mode: 'practice', phase: 'finish', ...finishFields(view.result)});
      commit(stepPractice(cur, view.result, view.turn, inputLog, new Date()));
    },
    [commit],
  );
  const battle = useBattle(onStep);

  async function newGame() {
    setOpen(true);
    const teamSeeds = {player: randomSeed(), ai: randomSeed()};
    let teams;
    try {
      teams = await battle.generateTeams(teamSeeds);
    } catch {
      return; // battle.error has the message
    }
    // The previous practice game is only replaced once the new one exists.
    const next: PracticeRecord = {
      status: 'in_progress',
      teamSeeds,
      playerTeam: teams.player,
      aiTeam: teams.ai,
      battleSeed: randomSeed(),
      aiSeed: randomSeed(),
      inputLog: [],
      startedAt: new Date().toISOString(),
    };
    commit(next);
    track(next.battleSeed, {mode: 'practice', phase: 'start'});
    battle.start({teams, battleSeed: next.battleSeed, aiSeed: next.aiSeed});
  }

  function resume(r: PracticeRecord) {
    setOpen(true);
    battle.start({teams: {player: r.playerTeam, ai: r.aiTeam}, battleSeed: r.battleSeed, aiSeed: r.aiSeed, inputLog: r.inputLog});
  }

  function close() {
    battle.reset();
    setOpen(false);
  }

  if (rec === undefined || !settings) {
    return <main><Nav mode="practice" /><h1 className="sr-only">Practice</h1><p className="muted">Loading…</p></main>;
  }

  if (battle.error) {
    return (
      <main>
        <Nav mode="practice" />
        <section className="card">
          {battle.error.replayFailed ? (
            <>
              <p><strong>This practice game can&apos;t be restored.</strong></p>
              <p className="muted small">The game engine may have changed since it was started.</p>
              <div className="row">
                <button className="primary" onClick={newGame}>Start a new game</button>
                <button onClick={close}>Back</button>
              </div>
            </>
          ) : (
            <>
              <p><strong>Something went wrong in the battle engine.</strong></p>
              <button onClick={close}>Back</button>
            </>
          )}
          <pre className="small" style={{marginTop: 12}}>{battle.error.message}</pre>
        </section>
      </main>
    );
  }

  if (open && battle.view) {
    return (
      <main className="battle-main">
        <BattleScreen
          view={battle.view}
          log={battle.log}
          latest={battle.latest}
          events={battle.events}
          logExpanded={settings.logExpanded}
          onToggleLog={() => {
            // Settings live in the daily save, shared with the home page.
            const latest = loadSave();
            const next = {...latest.settings, logExpanded: !settings.logExpanded};
            writeSave({...latest, settings: next});
            setSettings(next);
          }}
          animations={settings.animations}
          onToggleAnimations={() => {
            const latest = loadSave();
            const next = {...latest.settings, animations: !settings.animations};
            writeSave({...latest, settings: next});
            setSettings(next);
          }}
          pending={battle.pending}
          notice={battle.notice}
          onChoose={battle.choose}
          onForfeit={battle.forfeit}
          onDone={close}
          onNewGame={newGame}
        />
      </main>
    );
  }

  const loading = open || battle.pending;
  const result = rec?.status === 'finished' ? rec.result : undefined;
  return (
    <main>
      <Nav mode="practice" />
      <div className="home">
        {!storageOk && (
          <p className="notice small">This browser isn&apos;t saving progress (private mode or storage blocked).</p>
        )}
        <div className="puzzle-head">
          <h1>Practice</h1>
          <span className="muted small">As many as you like</span>
        </div>
        <p className="muted">New random teams for both sides every game. Doesn&apos;t count toward your stats or streaks.</p>
        <div className="home-action">
          {rec?.status === 'in_progress' ? (
            <>
              <button className="primary wide" disabled={loading} onClick={() => resume(rec)}>
                {loading ? 'Loading battle…' : `Resume (turn ${rec.turns ?? 1})`}
              </button>
              <p className="muted small">
                Only one practice game is saved. <button className="link" disabled={loading} onClick={newGame}>Start a new
                one</button> to replace it.
              </p>
            </>
          ) : (
            <button className="primary wide" disabled={loading} onClick={newGame}>
              {loading ? 'Loading battle…' : result ? 'New game' : 'Battle'}
            </button>
          )}
        </div>
        {result && (
          <ResultView outcome={result.winner === 'player' ? 'won' : result.winner === 'ai' ? 'lost' : 'tie'}
            label="Last practice game" turns={result.turns} myFainted={result.myFainted} aiRemaining={result.aiRemaining}
            forfeited={result.forfeited} aiTeam={result.aiTeam} />
        )}
      </div>
      <Footer />
    </main>
  );
}
