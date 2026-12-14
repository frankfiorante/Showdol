'use client';

import {useCallback, useEffect, useMemo, useState, useSyncExternalStore} from 'react';
import type {BattleView, Frame, FrameMon, PokemonView, TurnEvent} from '@/engine/view';

const DURATION: Partial<Record<TurnEvent['kind'], number>> = {move: 500, damage: 350, heal: 350, faint: 400, switch: 400};
const LATER_HIT = 220;
const SUB_CHANGE = 300;

function duration(e: TurnEvent) {
  if (e.kind === 'sub' && e.action !== 'hit') return SUB_CHANGE;
  if ((e.kind === 'damage' || e.kind === 'sub') && (e.hit ?? 0) >= 2) return LATER_HIT;
  return DURATION[e.kind] ?? 0;
}

interface Run {
  events: TurnEvent[];
  startView: BattleView | null;
  start: Frame;
  /** The current group of events: its first (the cue) and last index. */
  from: number;
  pos: number;
  /** How long the current group shows before the next one. */
  wait: number;
}

export interface Playback {
  /** The actives to draw, or null when idle and the screen shows the view. */
  frame: Frame | null;
  /** The event playing now and the zero-length ones bundled with it (a move's crit, miss, ...). */
  group: TurnEvent[] | null;
  /** The actives just before `group`, so a fainting or switched-out Pokémon can still be drawn leaving. */
  before: Frame | null;
  /** The view from before the step, while playing. */
  startView: BattleView | null;
  /** How many of the step's log lines to show while playing. */
  revealed: number | undefined;
  playing: boolean;
  /** Whether the current step was played back (so its lines skip the stagger). */
  played: boolean;
  skip: () => void;
}

const REDUCED_MOTION = '(prefers-reduced-motion: reduce)';

function subscribeReducedMotion(onChange: () => void) {
  const query = window.matchMedia(REDUCED_MOTION);
  query.addEventListener('change', onChange);
  return () => query.removeEventListener('change', onChange);
}

const useReducedMotion = () =>
  useSyncExternalStore(subscribeReducedMotion, () => window.matchMedia(REDUCED_MOTION).matches, () => false);

function frameMon(p: PokemonView | null): FrameMon | null {
  if (!p) return null;
  const {name, level, types, hp, maxhp, status, fainted, terastallized, boosts, volatiles} = p;
  return {name, species: p.disguise ?? p.species, level, types, hp, maxhp, status, fainted, terastallized, boosts, volatiles};
}

const frameOf = (view: BattleView | null): Frame =>
  ({me: frameMon(view?.me.active ?? null), foe: frameMon(view?.foe.active ?? null)});

/** The next group: one event plus the zero-length ones that follow it. */
function advance(run: Run): Run | null {
  const last = run.events.length - 1;
  if (run.pos >= last) return null;
  const from = run.pos + 1;
  let pos = from;
  while (pos < last && duration(run.events[pos + 1]) === 0) pos++;
  return {...run, from, pos, wait: duration(run.events[from])};
}

function frameAt(run: Run, pos: number): Frame {
  for (let i = pos; i >= 0; i--) {
    const frame = run.events[i].frame;
    if (frame) return frame;
  }
  return run.start;
}

// Starts from the view shown before the step arrived, so the first render after it already shows the old state.
export function usePlayback(events: TurnEvent[], view: BattleView | null, enabled: boolean): Playback {
  const reduced = useReducedMotion();
  const [seen, setSeen] = useState({events, view});
  const [run, setRun] = useState<Run | null>(null);
  const [played, setPlayed] = useState(false);
  if (seen.events !== events || seen.view !== view) {
    setSeen({events, view});
    if (seen.events !== events) {
      const play = events.length > 0 && !reduced && enabled;
      setPlayed(play);
      setRun(play ? {events, startView: seen.view, start: frameOf(seen.view), from: -1, pos: -1, wait: 0} : null);
    }
  }
  if (run && !enabled) setRun(null);

  useEffect(() => {
    if (!run) return;
    const timer = setTimeout(() => setRun(advance(run)), run.wait);
    return () => clearTimeout(timer);
  }, [run]);

  const skip = useCallback(() => setRun(null), []);
  const group = useMemo(() => (run && run.from >= 0 ? run.events.slice(run.from, run.pos + 1) : null), [run]);
  return {
    frame: run && frameAt(run, run.pos),
    group,
    before: run && frameAt(run, run.from - 1),
    startView: run?.startView ?? null,
    revealed: run ? (run.pos >= 0 ? run.events[run.pos].logEnd : 0) : undefined,
    playing: !!run,
    played,
    skip,
  };
}
