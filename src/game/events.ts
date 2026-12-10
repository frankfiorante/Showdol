// Anonymous game counts, shared by the browser (which sends them) and the Worker (which checks and stores them).
// No player identifiers: `game` is a hash of one battle's random seed, so a start can be matched to its finish.

export const EVENTS_PATH = '/events';

const MODES = ['daily', 'rematch', 'practice'] as const;
const PHASES = ['start', 'finish'] as const;
const OUTCOMES = ['won', 'lost', 'forfeit', 'abandoned'] as const;
const PLATFORMS = ['web', 'app', 'discord'] as const;
const PAR_VERDICTS = ['beat', 'matched', 'missed'] as const;

export type GameMode = (typeof MODES)[number];
export type GameOutcome = (typeof OUTCOMES)[number];
export type Platform = (typeof PLATFORMS)[number];

export interface GameEvent {
  mode: GameMode;
  phase: (typeof PHASES)[number];
  platform: Platform;
  game: string;
  puzzle?: number;
  outcome?: GameOutcome;
  turns?: number;
  left?: number;
  attempt?: number;
  par?: (typeof PAR_VERDICTS)[number];
}

export const MAX_EVENT_BYTES = 512;
const GAME_ID = /^[0-9a-f]{16}$/;

const oneOf = <T extends string>(values: readonly T[], v: unknown): v is T => values.includes(v as T);
const count = (v: unknown, max: number): v is number => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= max;

/** Rebuilds an event from untrusted JSON, keeping only known fields with sane values. */
export function readEvent(data: unknown): GameEvent | null {
  if (!data || typeof data !== 'object') return null;
  const d = data as Record<string, unknown>;
  if (!oneOf(MODES, d.mode) || !oneOf(PHASES, d.phase) || !oneOf(PLATFORMS, d.platform)) return null;
  if (typeof d.game !== 'string' || !GAME_ID.test(d.game)) return null;
  const event: GameEvent = {mode: d.mode, phase: d.phase, platform: d.platform, game: d.game};
  if (count(d.puzzle, 100_000)) event.puzzle = d.puzzle;
  if (oneOf(OUTCOMES, d.outcome)) event.outcome = d.outcome;
  if (count(d.turns, 1000)) event.turns = d.turns;
  if (count(d.left, 6)) event.left = d.left;
  if (count(d.attempt, 10_000)) event.attempt = d.attempt;
  if (oneOf(PAR_VERDICTS, d.par)) event.par = d.par;
  return event;
}

export interface DataPoint {
  indexes: string[];
  blobs: string[];
  doubles: number[];
}

// Column order is the query schema: blob1 mode, blob2 phase, blob3 outcome, blob4 platform, blob5 game,
// blob6 par; double1 puzzle, double2 turns, double3 left, double4 attempt. Only ever append.
export function toDataPoint(e: GameEvent): DataPoint {
  return {
    indexes: [e.mode],
    blobs: [e.mode, e.phase, e.outcome ?? '', e.platform, e.game, e.par ?? ''],
    doubles: [e.puzzle ?? 0, e.turns ?? 0, e.left ?? 0, e.attempt ?? 0],
  };
}
