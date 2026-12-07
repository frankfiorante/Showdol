import type {Par} from '@/game/par';

export interface PuzzleFile {
  schema: 1;
  date: string;
  format: 'gen9randombattle';
  generator: {sim: string; randoms: string};
  /** How many times this date was rerolled by the curation filter. */
  reroll: number;
  /** Team-generation seeds, kept so a file can be reproduced. */
  seeds: {player: string; ai: string};
  /** Player's species in team order, for the home screen (no sim needed). */
  playerSpecies: string[];
  /** Player's full sets in team order, as the sim sees them, for home-screen tooltips. */
  playerSets?: PlayerSetInfo[];
  /** Heuristic AI vs heuristic AI on this matchup, the player's team as p1. */
  curation?: {battles: number; playerWins: number};
  /** The median of the curation battles the player's side won: the result to beat. */
  par?: Par;
  /** Packed teams (Teams.pack format). */
  player: string;
  ai: string;
}

export const FORMAT = 'gen9randombattle';

export interface PlayerSetInfo {
  species: string;
  level: number;
  types: string[];
  ability: string;
  item?: string;
  teraType: string;
  maxhp: number;
  /** atk, def, spa, spd, spe. */
  stats: Record<string, number>;
  moves: {name: string; type: string; pp: number}[];
}
