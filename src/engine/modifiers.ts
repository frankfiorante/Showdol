/**
 * Stat and move power changes from weather, terrain, items, abilities and the
 * rest, worked out by hand from plain inputs the way Showdown's own tooltips
 * do. Nothing here runs sim events, so it's safe for both sides: the caller
 * passes only what the player is allowed to know.
 */
import {Dex, type Move} from '@pkmn/sim';
import {boostMultiplier} from './boosts';

export type StatId = 'atk' | 'def' | 'spa' | 'spd' | 'spe';
export const STAT_IDS: StatId[] = ['atk', 'def', 'spa', 'spd', 'spe'];

export interface Modifier {
  stat: StatId;
  mult: number;
  label: string;
}

/** The field as it acts on one Pokémon. Ids as the sim uses them ('raindance', 'electricterrain'). */
export interface FieldContext {
  /** The weather in effect, '' if none or suppressed (Cloud Nine, Air Lock). */
  weather: string;
  terrain: string;
  gravity?: boolean;
}

export interface PokemonContext {
  species: string;
  baseSpecies: string;
  types: string[];
  /** Ability id, '' if unknown or suppressed. */
  ability: string;
  /** Item id, '' if none, unknown or suppressed. */
  item: string;
  status?: string;
  hp: number;
  maxhp: number;
  boosts: Record<string, number>;
  /** Volatile ids, plus Protosynthesis / Quark Drive's boosted stat. */
  volatiles: Set<string>;
  boostedStat?: StatId;
  /** Eviolite works on it. */
  nfe?: boolean;
  tailwind?: boolean;
  /** The other side's active Pokémon's ability, if known: its Ruin ability lowers everyone else's stat. */
  foeAbility?: string;
  /** Active only: Supreme Overlord's count of fallen allies, set when it came in. */
  fallen?: number;
  /** Active only: hits taken this battle (Rage Fist). */
  timesAttacked?: number;
  /** Active only: its last move failed (Temper Flare, Stomping Tantrum). */
  lastMoveFailed?: boolean;
  /** Fainted Pokémon on its side (Last Respects). */
  sideFainted?: number;
  /** Weight in hectograms, after Heavy Metal, Float Stone etc. */
  weighthg?: number;
}

const RUIN: Record<string, [StatId, string]> = {
  tabletsofruin: ['atk', 'Tablets of Ruin'], swordofruin: ['def', 'Sword of Ruin'],
  vesselofruin: ['spa', 'Vessel of Ruin'], beadsofruin: ['spd', 'Beads of Ruin'],
};

const SUN = new Set(['sunnyday', 'desolateland']);
const RAIN = new Set(['raindance', 'primordialsea']);
const SNOW = new Set(['snowscape', 'hail']);

/** The weather a Pokémon feels: Utility Umbrella shuts out sun and rain. */
function weatherFor(p: PokemonContext, field: FieldContext) {
  return p.item === 'utilityumbrella' && (SUN.has(field.weather) || RAIN.has(field.weather)) ? '' : field.weather;
}

/** Abilities that change a stat only when something on the field holds. */
const ABILITY_STATS: Record<string, {name: string; stats: StatId[]; mult: number; when: (p: PokemonContext, f: FieldContext, w: string) => boolean}> = {
  hugepower: {name: 'Huge Power', stats: ['atk'], mult: 2, when: () => true},
  purepower: {name: 'Pure Power', stats: ['atk'], mult: 2, when: () => true},
  hustle: {name: 'Hustle', stats: ['atk'], mult: 1.5, when: () => true},
  gorillatactics: {name: 'Gorilla Tactics', stats: ['atk'], mult: 1.5, when: () => true},
  furcoat: {name: 'Fur Coat', stats: ['def'], mult: 2, when: () => true},
  guts: {name: 'Guts', stats: ['atk'], mult: 1.5, when: p => !!p.status},
  quickfeet: {name: 'Quick Feet', stats: ['spe'], mult: 1.5, when: p => !!p.status},
  marvelscale: {name: 'Marvel Scale', stats: ['def'], mult: 1.5, when: p => !!p.status},
  defeatist: {name: 'Defeatist', stats: ['atk', 'spa'], mult: 0.5, when: p => p.hp * 2 <= p.maxhp},
  grasspelt: {name: 'Grass Pelt', stats: ['def'], mult: 1.5, when: (_, f) => f.terrain === 'grassyterrain'},
  surgesurfer: {name: 'Surge Surfer', stats: ['spe'], mult: 2, when: (_, f) => f.terrain === 'electricterrain'},
  hadronengine: {name: 'Hadron Engine', stats: ['spa'], mult: 5461 / 4096, when: (_, f) => f.terrain === 'electricterrain'},
  chlorophyll: {name: 'Chlorophyll', stats: ['spe'], mult: 2, when: (_, __, w) => SUN.has(w)},
  solarpower: {name: 'Solar Power', stats: ['spa'], mult: 1.5, when: (_, __, w) => SUN.has(w)},
  orichalcumpulse: {name: 'Orichalcum Pulse', stats: ['atk'], mult: 5461 / 4096, when: (_, __, w) => SUN.has(w)},
  flowergift: {name: 'Flower Gift', stats: ['atk', 'spd'], mult: 1.5, when: (p, __, w) => p.baseSpecies === 'Cherrim' && SUN.has(w)},
  swiftswim: {name: 'Swift Swim', stats: ['spe'], mult: 2, when: (_, __, w) => RAIN.has(w)},
  sandrush: {name: 'Sand Rush', stats: ['spe'], mult: 2, when: (_, f) => f.weather === 'sandstorm'},
  slushrush: {name: 'Slush Rush', stats: ['spe'], mult: 2, when: (_, f) => SNOW.has(f.weather)},
  slowstart: {name: 'Slow Start', stats: ['atk', 'spe'], mult: 0.5, when: p => p.volatiles.has('slowstart')},
  unburden: {name: 'Unburden', stats: ['spe'], mult: 2, when: p => p.volatiles.has('unburden') && !p.item},
};

/** The abilities whose stat change depends on the field: worth flagging for a foe that might have one. */
export function fieldAbilityModifiers(ability: string, p: PokemonContext, field: FieldContext): Modifier[] {
  const a = ABILITY_STATS[ability];
  if (!a || !a.when(p, field, weatherFor(p, field))) return [];
  return a.stats.map(stat => ({stat, mult: a.mult, label: a.name}));
}

/** Everything that changes a Pokémon's stats right now, boost stages first. */
export function statModifiers(p: PokemonContext, field: FieldContext): Modifier[] {
  const mods: Modifier[] = [];
  const add = (stat: StatId, mult: number, label: string) => mods.push({stat, mult, label});
  for (const stat of STAT_IDS) {
    const stage = p.boosts[stat] ?? 0;
    if (stage) add(stat, boostMultiplier(stage), `${stage > 0 ? '+' : ''}${stage}`);
  }
  mods.push(...fieldAbilityModifiers(p.ability, p, field));
  if (p.boostedStat && (p.volatiles.has('protosynthesis') || p.volatiles.has('quarkdrive'))) {
    add(p.boostedStat, p.boostedStat === 'spe' ? 1.5 : 5325 / 4096, p.volatiles.has('protosynthesis') ? 'Protosynthesis' : 'Quark Drive');
  }
  switch (p.item) {
    case 'choiceband': add('atk', 1.5, 'Choice Band'); break;
    case 'choicespecs': add('spa', 1.5, 'Choice Specs'); break;
    case 'choicescarf': add('spe', 1.5, 'Choice Scarf'); break;
    case 'assaultvest': add('spd', 1.5, 'Assault Vest'); break;
    case 'ironball': add('spe', 0.5, 'Iron Ball'); break;
    case 'eviolite':
      if (p.nfe) {
        add('def', 1.5, 'Eviolite');
        add('spd', 1.5, 'Eviolite');
      }
      break;
    case 'lightball':
      if (p.baseSpecies === 'Pikachu') {
        add('atk', 2, 'Light Ball');
        add('spa', 2, 'Light Ball');
      }
      break;
    case 'thickclub':
      if (p.baseSpecies === 'Cubone' || p.baseSpecies === 'Marowak') add('atk', 2, 'Thick Club');
      break;
  }
  if (field.weather === 'sandstorm' && p.types.includes('Rock')) add('spd', 1.5, 'Sandstorm');
  if (field.weather === 'snowscape' && p.types.includes('Ice')) add('def', 1.5, 'Snow');
  if (p.status === 'par' && p.ability !== 'quickfeet') add('spe', 0.5, 'Paralysis');
  if (p.tailwind) add('spe', 2, 'Tailwind');
  const ruin = p.foeAbility && RUIN[p.foeAbility];
  if (ruin && p.ability !== p.foeAbility) add(ruin[0], 0.75, `Foe’s ${ruin[1]}`);
  return mods;
}

/** A stat after its modifiers: boost stage first (rounded down), then the rest. */
export function applyModifiers(base: number, mods: Modifier[]) {
  let value = base;
  let rest = 1;
  for (const m of mods) {
    if (/^[+-]\d$/.test(m.label)) value = Math.floor(value * m.mult);
    else rest *= m.mult;
  }
  return Math.floor(value * rest);
}

export interface ModifiedStat {
  value: number;
  modifiers: string[];
}

/** The stats that change, with what changed them. */
export function modifiedStats(stats: Record<string, number>, p: PokemonContext, field: FieldContext): Partial<Record<StatId, ModifiedStat>> {
  const mods = statModifiers(p, field);
  const out: Partial<Record<StatId, ModifiedStat>> = {};
  for (const stat of STAT_IDS) {
    const own = mods.filter(m => m.stat === stat);
    if (own.length) out[stat] = {value: applyModifiers(stats[stat], own), modifiers: own.map(m => m.label)};
  }
  return out;
}


/** What the player knows about the target of a move. */
export interface TargetContext {
  status?: string;
  hp: number;
  maxhp: number;
  /** Item id; '' if it holds none; undefined if unknown. */
  item?: string;
  grounded: boolean;
  /** Weight in hectograms from its species and revealed ability or item. */
  weighthg?: number;
  /** Ability id when known, for the Ruin abilities. */
  ability?: string;
}

export interface MovePower {
  /** 0 when the move fails outright (Fire in heavy rain). */
  value: number;
  modifiers: string[];
}

const TYPE_ITEMS: Record<string, string> = {
  Bug: 'silverpowder', Dark: 'blackglasses', Dragon: 'dragonfang', Electric: 'magnet', Fairy: 'fairyfeather',
  Fighting: 'blackbelt', Fire: 'charcoal', Flying: 'sharpbeak', Ghost: 'spelltag', Grass: 'miracleseed',
  Ground: 'softsand', Ice: 'nevermeltice', Normal: 'silkscarf', Poison: 'poisonbarb', Psychic: 'twistedspoon',
  Rock: 'hardstone', Steel: 'metalcoat', Water: 'mysticwater',
};
const PLATES: Record<string, string> = {
  Bug: 'insectplate', Dark: 'dreadplate', Dragon: 'dracoplate', Electric: 'zapplate', Fairy: 'pixieplate',
  Fighting: 'fistplate', Fire: 'flameplate', Flying: 'skyplate', Ghost: 'spookyplate', Grass: 'meadowplate',
  Ground: 'earthplate', Ice: 'icicleplate', Poison: 'toxicplate', Psychic: 'mindplate', Rock: 'stoneplate',
  Steel: 'ironplate', Water: 'splashplate',
};
const SIGNATURE_ITEMS: Record<string, [species: string[], types: string[]]> = {
  adamantorb: [['Dialga'], ['Steel', 'Dragon']], adamantcrystal: [['Dialga'], ['Steel', 'Dragon']],
  lustrousorb: [['Palkia'], ['Water', 'Dragon']], lustrousglobe: [['Palkia'], ['Water', 'Dragon']],
  griseousorb: [['Giratina'], ['Ghost', 'Dragon']], griseouscore: [['Giratina'], ['Ghost', 'Dragon']],
  souldew: [['Latias', 'Latios'], ['Psychic', 'Dragon']],
};
const MASK_FORMS: Record<string, string> = {
  cornerstonemask: 'Ogerpon-Cornerstone', hearthflamemask: 'Ogerpon-Hearthflame', wellspringmask: 'Ogerpon-Wellspring',
};
const ATE = new Set(['aerilate', 'pixilate', 'refrigerate', 'galvanize']);
const TERRAIN_TYPES: Record<string, [string, string]> = {
  electricterrain: ['Electric', 'Electric Terrain'],
  grassyterrain: ['Grass', 'Grassy Terrain'],
  psychicterrain: ['Psychic', 'Psychic Terrain'],
};

/**
 * A damaging move's power right now, with what changed it: weather, terrain,
 * the user's ability and item, and moves whose power depends on the battle.
 * Weather and terrain scale damage rather than base power, but like Showdown
 * they're shown here, since that's where the player looks.
 */
export function movePower(
  move: Move, typing: {type: string; category: string}, user: PokemonContext & {grounded: boolean},
  target: TargetContext | undefined, field: FieldContext, effectiveness?: number,
): MovePower | undefined {
  if (typing.category === 'Status') return undefined;
  const mods: string[] = [];
  const weather = weatherFor(user, field);
  let bp = move.basePower;
  const setBp = (value: number, label: string) => {
    if (value !== bp) {
      bp = value;
      mods.push(label);
    }
  };
  const hpFrac = user.hp / user.maxhp;

  // Moves whose base power depends on the battle.
  switch (move.id) {
    case 'facade': if (user.status) setBp(140, 'Status'); break;
    case 'acrobatics': if (!user.item) setBp(110, 'No item'); break;
    case 'eruption': case 'waterspout': case 'dragonenergy':
      setBp(Math.max(1, Math.floor(150 * user.hp / user.maxhp)), 'HP'); break;
    case 'reversal': case 'flail': {
      const ratio = Math.floor(48 * user.hp / user.maxhp);
      setBp(ratio < 2 ? 200 : ratio < 5 ? 150 : ratio < 10 ? 100 : ratio < 17 ? 80 : ratio < 33 ? 40 : 20, 'HP');
      break;
    }
    case 'storedpower': case 'powertrip': {
      const up = Object.values(user.boosts).reduce((sum, b) => sum + Math.max(0, b), 0);
      setBp(20 + 20 * up, 'Boosts');
      break;
    }
    case 'weatherball':
      if (weather && weather !== 'deltastream') setBp(100, weatherLabel(weather));
      break;
    case 'terrainpulse':
      if (field.terrain && user.grounded) setBp(100, terrainLabel(field.terrain));
      break;
    case 'risingvoltage':
      if (field.terrain === 'electricterrain' && target?.grounded) setBp(140, 'Electric Terrain');
      break;
    case 'expandingforce':
      if (field.terrain === 'psychicterrain' && user.grounded) setBp(120, 'Psychic Terrain');
      break;
    case 'ragefist':
      if (user.timesAttacked) setBp(Math.min(350, 50 + 50 * user.timesAttacked), `Hit ${user.timesAttacked}×`);
      break;
    case 'lastrespects':
      if (user.sideFainted) setBp(50 + 50 * user.sideFainted, `${user.sideFainted} fainted`);
      break;
    case 'temperflare': case 'stompingtantrum':
      if (user.lastMoveFailed) setBp(bp * 2, 'Last move failed');
      break;
    case 'lowkick': case 'grassknot':
      if (target?.weighthg) {
        const w = target.weighthg;
        setBp(w >= 2000 ? 120 : w >= 1000 ? 100 : w >= 500 ? 80 : w >= 250 ? 60 : w >= 100 ? 40 : 20, 'Foe’s weight');
      }
      break;
    case 'heavyslam': case 'heatcrash':
      if (target?.weighthg && user.weighthg) {
        const r = user.weighthg / target.weighthg;
        setBp(r >= 5 ? 120 : r >= 4 ? 100 : r >= 3 ? 80 : r >= 2 ? 60 : 40, 'Weight');
      }
      break;
    case 'hex':
      if (target?.status) setBp(130, 'Foe has a status');
      break;
    case 'venoshock':
      if (target?.status === 'psn' || target?.status === 'tox') setBp(130, 'Foe is poisoned');
      break;
    case 'brine':
      if (target && target.hp * 2 <= target.maxhp) setBp(130, 'Foe at half HP or less');
      break;
  }
  if (!bp) return undefined;

  let mult = 1;
  const mod = (m: number, label: string) => {
    mult *= m;
    mods.push(label);
  };
  const f = move.flags;
  switch (user.ability) {
    case 'technician': if (bp <= 60) mod(1.5, 'Technician'); break;
    case 'sheerforce': if (move.secondaries || (move as {hasSheerForce?: boolean}).hasSheerForce) mod(5325 / 4096, 'Sheer Force'); break;
    case 'ironfist': if (f.punch) mod(1.2, 'Iron Fist'); break;
    case 'strongjaw': if (f.bite) mod(1.5, 'Strong Jaw'); break;
    case 'megalauncher': if (f.pulse) mod(1.5, 'Mega Launcher'); break;
    case 'toughclaws': if (f.contact) mod(5325 / 4096, 'Tough Claws'); break;
    case 'sharpness': if (f.slicing) mod(1.5, 'Sharpness'); break;
    case 'punkrock': if (f.sound) mod(5325 / 4096, 'Punk Rock'); break;
    case 'reckless': if (move.recoil || move.hasCrashDamage) mod(1.2, 'Reckless'); break;
    case 'steelworker': if (typing.type === 'Steel') mod(1.5, 'Steelworker'); break;
    case 'steelyspirit': if (typing.type === 'Steel') mod(1.5, 'Steely Spirit'); break;
    case 'transistor': if (typing.type === 'Electric') mod(5325 / 4096, 'Transistor'); break;
    case 'dragonsmaw': if (typing.type === 'Dragon') mod(1.5, 'Dragon’s Maw'); break;
    case 'rockypayload': if (typing.type === 'Rock') mod(1.5, 'Rocky Payload'); break;
    case 'waterbubble': if (typing.type === 'Water') mod(2, 'Water Bubble'); break;
    case 'blaze': if (typing.type === 'Fire' && hpFrac <= 1 / 3) mod(1.5, 'Blaze'); break;
    case 'torrent': if (typing.type === 'Water' && hpFrac <= 1 / 3) mod(1.5, 'Torrent'); break;
    case 'overgrow': if (typing.type === 'Grass' && hpFrac <= 1 / 3) mod(1.5, 'Overgrow'); break;
    case 'swarm': if (typing.type === 'Bug' && hpFrac <= 1 / 3) mod(1.5, 'Swarm'); break;
    case 'flashfire': if (typing.type === 'Fire' && user.volatiles.has('flashfire')) mod(1.5, 'Flash Fire'); break;
    case 'toxicboost':
      if (typing.category === 'Physical' && (user.status === 'psn' || user.status === 'tox')) mod(1.5, 'Toxic Boost');
      break;
    case 'flareboost': if (typing.category === 'Special' && user.status === 'brn') mod(1.5, 'Flare Boost'); break;
    case 'tintedlens': if (effectiveness && effectiveness < 1) mod(2, 'Tinted Lens'); break;
    case 'supremeoverlord':
      if (user.fallen) mod([4096, 4506, 4915, 5325, 5734, 6144][Math.min(5, user.fallen)] / 4096, 'Supreme Overlord');
      break;
    case 'swordofruin':
      if (typing.category === 'Physical' && target?.ability !== 'swordofruin') mod(4 / 3, 'Sword of Ruin');
      break;
    case 'beadsofruin':
      if (typing.category === 'Special' && target?.ability !== 'beadsofruin') mod(4 / 3, 'Beads of Ruin');
      break;
    case 'sandforce':
      if (field.weather === 'sandstorm' && ['Rock', 'Ground', 'Steel'].includes(typing.type)) mod(5325 / 4096, 'Sand Force');
      break;
    case 'normalize': mod(4915 / 4096, 'Normalize'); break;
    default:
      if (ATE.has(user.ability) && move.type === 'Normal' && typing.type !== 'Normal') mod(4915 / 4096, Dex.abilities.get(user.ability).name);
  }

  if (user.item && (TYPE_ITEMS[typing.type] === user.item || PLATES[typing.type] === user.item)) mod(1.2, Dex.items.get(user.item).name);
  // Charge, or Electromorphosis and Wind Power, which charge it up the same way.
  if (typing.type === 'Electric' && user.volatiles.has('charge')) mod(2, 'Charge');
  const signature = SIGNATURE_ITEMS[user.item];
  if (signature && signature[0].includes(Dex.species.get(user.species).baseSpecies) && signature[1].includes(typing.type)) {
    mod(4915 / 4096, Dex.items.get(user.item).name);
  }
  if (MASK_FORMS[user.item] && user.species.startsWith(MASK_FORMS[user.item])) mod(4915 / 4096, Dex.items.get(user.item).name);
  if (user.item === 'muscleband' && typing.category === 'Physical') mod(1.1, 'Muscle Band');
  if (user.item === 'wiseglasses' && typing.category === 'Special') mod(1.1, 'Wise Glasses');
  if (user.item === 'punchingglove' && f.punch) mod(1.1, 'Punching Glove');

  if (move.id === 'knockoff' && target?.item) mod(1.5, 'Foe holds an item');
  if ((move.id === 'collisioncourse' || move.id === 'electrodrift') && effectiveness && effectiveness > 1) mod(5461 / 4096, 'Super effective');

  // Weather. Sun and rain go by the target's weather, which its Utility Umbrella can shut out.
  const targetWeather = target?.item === 'utilityumbrella' && (SUN.has(field.weather) || RAIN.has(field.weather)) ? '' : field.weather;
  if (move.id === 'hydrosteam' && weather === 'sunnyday') {
    mod(1.5, 'Sun');
  } else if (field.weather === 'desolateland' && typing.type === 'Water') {
    return {value: 0, modifiers: ['Harsh sunshine']};
  } else if (field.weather === 'primordialsea' && typing.type === 'Fire') {
    return {value: 0, modifiers: ['Heavy rain']};
  } else if (SUN.has(targetWeather)) {
    if (typing.type === 'Fire') mod(1.5, 'Sun');
    if (typing.type === 'Water') mod(0.5, 'Sun');
  } else if (RAIN.has(targetWeather)) {
    if (typing.type === 'Water') mod(1.5, 'Rain');
    if (typing.type === 'Fire') mod(0.5, 'Rain');
  }
  if ((move.id === 'solarbeam' || move.id === 'solarblade') && weather && !SUN.has(weather) && weather !== 'deltastream') {
    mod(0.5, weatherLabel(weather));
  }

  // Terrain boosts a grounded user's moves of its type; Misty and Grassy weaken some against a grounded target.
  const terrainType = TERRAIN_TYPES[field.terrain];
  if (terrainType && user.grounded && typing.type === terrainType[0]) mod(5325 / 4096, terrainType[1]);
  if (move.id === 'psyblade' && field.terrain === 'electricterrain') mod(1.5, 'Electric Terrain');
  if (field.terrain === 'mistyterrain' && typing.type === 'Dragon' && target?.grounded) mod(0.5, 'Misty Terrain');
  if (field.terrain === 'grassyterrain' && ['earthquake', 'bulldoze'].includes(move.id) && target?.grounded) mod(0.5, 'Grassy Terrain');
  if (move.id === 'gravapple' && field.gravity) mod(1.5, 'Gravity');

  if (!mods.length) return undefined;
  // Weather Ball in rain is both stronger and Water-type, boosted by the rain: name the rain once.
  return {value: Math.max(1, Math.round(bp * mult)), modifiers: [...new Set(mods)]};
}

function weatherLabel(w: string) {
  return w === 'sandstorm' ? 'Sandstorm' : SUN.has(w) ? 'Sun' : RAIN.has(w) ? 'Rain' : SNOW.has(w) ? 'Snow' : w;
}

function terrainLabel(t: string) {
  return {electricterrain: 'Electric Terrain', grassyterrain: 'Grassy Terrain', psychicterrain: 'Psychic Terrain', mistyterrain: 'Misty Terrain'}[t] ?? t;
}
