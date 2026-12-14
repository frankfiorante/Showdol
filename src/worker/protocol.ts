import type {TeamSeeds} from '@/engine/practice-teams';
import type {BattleView, TurnEvent} from '@/engine/view';

export type ToWorker =
  | {type: 'start'; playerTeam: string; aiTeam: string; battleSeed: string; aiSeed: string; inputLog?: string[]}
  /** Answered with `teams`. */
  | {type: 'generate'; seeds: TeamSeeds}
  | {type: 'choose'; choice: string}
  | {type: 'forfeit'};

export type FromWorker =
  | {type: 'step'; view: BattleView; log: string[]; events: TurnEvent[]; inputLog: string[]}
  | {type: 'teams'; player: string; ai: string}
  /** The battle is unchanged, but the view may have learned something (a hidden trapping ability, say). */
  | {type: 'invalid'; message: string; view: BattleView | null}
  /** `replayFailed`: a saved game could not be restored. */
  | {type: 'error'; message: string; replayFailed?: boolean};
