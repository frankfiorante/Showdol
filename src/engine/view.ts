// Built only from what the player is allowed to know.

export interface PokemonView {
  /** Index in the original team order (0-5). Only set for the player's side. */
  teamIndex?: number;
  name: string;
  species: string;
  level: number;
  types: string[];
  /** For the player: real HP. For the foe: percent, with maxhp 100. */
  hp: number;
  maxhp: number;
  status?: string;
  fainted: boolean;
  active: boolean;
  boosts: Record<string, number>;
  volatiles: ConditionView[];
  item?: string;
  /** An item it held and lost, with how: "Life Orb (knocked off)". Only when it holds nothing now. */
  lostItem?: string;
  ability?: string;
  /** Known move names (all for the player, revealed ones for the foe). */
  moves: string[];
  teraType?: string;
  terastallized?: string;
  stats?: Record<string, number>;
  /** Player only: stats that boosts, weather, items, abilities etc. change now, with what changed them. */
  modifiedStats?: Partial<Record<string, {value: number; modifiers: string[]}>>;
  /** The player's moves with remaining PP; the foe's revealed moves with PP left from what the player has seen. */
  moveDetails?: {name: string; type: string; pp?: number; maxpp?: number}[];
  /** Foe only, while its ability is unrevealed: what its Random Battle sets can have. */
  possibleAbilities?: string[];
  /** Player only, while its Illusion holds: the species the foe sees it as. */
  disguise?: string;
  /** Player only, in battle: what the AI has seen of it, or null while the AI hasn't seen it at all. */
  seenByFoe?: SeenByFoe | null;
  /** Foe only: it used Transform (or Imposter), so species, stats and moves are copies. */
  transformed?: boolean;
  /** Foe only: Speed from public info (base stat, level, Random Battle spreads). */
  speed?: SpeedEstimate;
}

export interface SeenByFoe {
  ability: boolean;
  /** The item it holds, or the one it lost if it holds nothing. */
  item: boolean;
  /** Names of the moves the AI has seen, from those it has now. */
  moves: string[];
}

export interface SpeedEstimate {
  /** Before items, abilities and other modifiers. */
  min: number;
  max: number;
  /** After the modifiers listed in `modifiers`, if any are known. */
  modifiedMin?: number;
  modifiedMax?: number;
  /** Known modifiers, e.g. "Transformed", "+1", "Paralysis", "Choice Scarf", "Tailwind", "Swift Swim". */
  modifiers: string[];
  /** While its ability is unknown: top Speed with one of these abilities, which the field would turn on now. */
  ifAbility?: {max: number; abilities: string[]};
}

export interface MoveOption {
  /** 1-based, as used in `move N`. */
  slot: number;
  id: string;
  name: string;
  type: string;
  category: 'Physical' | 'Special' | 'Status';
  basePower: number;
  // Only when something changes it (weather, terrain, the user's ability and item, HP- or status-based
  // moves), with what did. 0 when it would fail (Fire in heavy rain).
  power?: {value: number; modifiers: string[]};
  accuracy: number | true;
  pp: number;
  maxpp: number;
  disabled: boolean;
  priority: number;
  desc: string;
  /** Showdown-style flag notes, e.g. "Contact", "Sound", "Not blocked by Protect". */
  flags: string[];
  /** Counts only revealed abilities and items, as Showdown does. Status moves get 0 or nothing. */
  effectiveness?: number;
  /** How the move changes if the user Terastallizes this turn (e.g. Tera Blast), when it does. */
  tera?: {type: string; category: MoveOption['category']; effectiveness?: number};
  /** The sim's stand-in "move" on the turn after Hyper Beam, Giga Impact etc. It isn't a real move. */
  recharge?: boolean;
}

export interface SwitchOption {
  /** 1-based, as used in `switch N` (the sim's current position order). */
  slot: number;
  teamIndex: number;
}

export type Prompt =
  | {
      kind: 'move';
      moves: MoveOption[];
      /** Tera type if Terastallizing is available this turn. */
      canTera?: string;
      switches: SwitchOption[];
      trapped: boolean;
    }
  | {kind: 'switch'; switches: SwitchOption[]; reviving: boolean};

export interface BattleResult {
  winner: 'player' | 'ai' | 'tie';
  turns: number;
  /** In original team order. */
  myFainted: boolean[];
  aiRemaining: number;
  forfeited: boolean;
  /** The AI's full team, revealed at the end. */
  aiTeam: string[];
  /** Per aiTeam entry: whether the player saw it during the battle. */
  aiSeen: boolean[];
}

/** A weather, terrain, field effect, side condition or volatile, as the player can know it. */
export interface ConditionView {
  /** Showdown id: 'raindance' → 'rain' for weather, 'stealthrock', 'trickroom', 'leechseed', ... */
  id: string;
  name: string;
  /** Spikes, Toxic Spikes and Stockpile layers. */
  layers?: number;
  // Turns left counting this one. Min and max differ when an unseen item (Light Clay, Damp Rock, ...) could
  // extend it. Absent when it lasts until removed.
  turns?: {min: number; max: number};
}

export interface SideView {
  active: PokemonView | null;
  /** Player: full team in original order. Foe: only revealed Pokémon. */
  team: PokemonView[];
  totalPokemon: number;
  conditions: ConditionView[];
}

export interface BattleView {
  turn: number;
  me: SideView;
  foe: SideView;
  field: {weather?: ConditionView; terrain?: ConditionView; pseudoWeather: ConditionView[]};
  /** What the player must answer now, or null while waiting / after the end. */
  prompt: Prompt | null;
  result: BattleResult | null;
}

/** An active Pokémon as it looks at one moment of a turn's playback. */
export interface FrameMon {
  name: string;
  /** As drawn: the disguise while Illusion holds. */
  species: string;
  level: number;
  types: string[];
  /** For the foe: percent, with maxhp 100. */
  hp: number;
  maxhp: number;
  status?: string;
  fainted: boolean;
  terastallized?: string;
  boosts: Record<string, number>;
  volatiles: ConditionView[];
}

/** The field at one moment of playback. Turn counts are left out, so they don't make a frame of their own. */
export interface FrameField {
  weather?: ConditionView;
  terrain?: ConditionView;
  pseudoWeather: ConditionView[];
  me: ConditionView[];
  foe: ConditionView[];
}

export interface Frame {
  me: FrameMon | null;
  foe: FrameMon | null;
  field: FrameField;
}

export function frameField(field: BattleView['field'], me: ConditionView[], foe: ConditionView[]): FrameField {
  const bare = (c: ConditionView): ConditionView => ({id: c.id, name: c.name, layers: c.layers});
  const {weather, terrain, pseudoWeather} = field;
  return {
    weather: weather && bare(weather), terrain: terrain && bare(terrain), pseudoWeather: pseudoWeather.map(bare),
    me: me.map(bare), foe: foe.map(bare),
  };
}

export type TurnEventKind =
  | 'move' | 'damage' | 'heal' | 'switch' | 'faint' | 'status' | 'boost' | 'miss' | 'crit'
  | 'supereffective' | 'resisted' | 'immune' | 'tera' | 'sub' | 'field' | 'other';

export interface TurnEvent {
  kind: TurnEventKind;
  /** Whose Pokémon it's about. */
  side?: 'me' | 'foe';
  target?: 'me' | 'foe';
  move?: string;
  type?: string;
  category?: MoveOption['category'];
  /** For a move: what it can reach, from the move data. The log names the user as the target of field and side moves. */
  range?: string;
  still?: boolean;
  notarget?: boolean;
  /** For a move: why it didn't land, if it didn't. */
  outcome?: 'missed' | 'immune' | 'blocked' | 'absorbed' | 'failed';
  /** For a direct hit on the move's target (damage, or a hit taken by a substitute): which hit of the move it is. */
  hit?: number;
  action?: 'start' | 'end' | 'hit';
  /** Both actives after this event, when it changed what's on screen. */
  frame?: Frame;
  /** How many of the step's log lines exist once this event has happened. */
  logEnd: number;
}
