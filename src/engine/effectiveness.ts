// Ports Showdown's client `getMoveEffectiveness` so labels match what Showdown players expect.
// Departs only where Showdown is wrong or silent (Mold Breaker vs Levitate, Tera Shell, Strong Winds).
import {Dex, type Battle, type Move} from '@pkmn/sim';
import type {FieldContext} from './modifiers';

export interface EffectivenessTarget {
  species: string;
  types: string[];
  terastallized: boolean;
  /** '' when unknown; a species only possible ability counts as known, as elsewhere in Showdol. */
  ability: string;
  item: string;
  hp: number;
  maxhp: number;
  status?: string;
  volatiles: Set<string>;
}

export interface Effectiveness {
  shown?: number;
  /** Without ability factors: Collision Course's boost in the sim reads only the type chart. */
  chart?: number;
}

const TYPE_CHART_IMMUNE = 3;

const STATUS_BY_MOVE: Record<string, string> = {
  glare: 'par', stunspore: 'par', thunderwave: 'par',
  toxic: 'psn', poisongas: 'psn', poisonpowder: 'psn',
  darkvoid: 'slp', grasswhistle: 'slp', hypnosis: 'slp', lovelykiss: 'slp', sing: 'slp', sleeppowder: 'slp', spore: 'slp', yawn: 'slp',
  willowisp: 'brn',
};
const VOLATILE_BY_MOVE: Record<string, string> = {
  block: 'trapped', meanlook: 'trapped', spiderweb: 'trapped',
  confuseray: 'confusion', supersonic: 'confusion', sweetkiss: 'confusion', teeterdance: 'confusion',
};
/** Levitate is left out: it works through grounding, which Gravity and Smack Down undo. */
const TYPE_IMMUNE_ABILITIES: Record<string, string[]> = {
  Water: ['dryskin', 'stormdrain', 'waterabsorb'],
  Fire: ['flashfire', 'wellbakedbody'],
  Electric: ['lightningrod', 'motordrive', 'voltabsorb'],
  Grass: ['sapsipper'],
  Ground: ['eartheater'],
};
const TYPE_SCALING_ABILITIES: Record<string, Partial<Record<string, number>>> = {
  thickfat: {Fire: 0.5, Ice: 0.5}, waterbubble: {Fire: 0.5}, heatproof: {Fire: 0.5}, purifyingsalt: {Ghost: 0.5}, fluffy: {Fire: 2},
};
const STATUS_IMMUNE_ABILITIES: Record<string, string[]> = {
  comatose: ['par', 'psn', 'slp', 'brn'], purifyingsalt: ['par', 'psn', 'slp', 'brn'],
  insomnia: ['slp'], vitalspirit: ['slp'], sweetveil: ['slp'],
  immunity: ['psn'], pastelveil: ['psn'], limber: ['par'],
  waterveil: ['brn'], waterbubble: ['brn'], thermalexchange: ['brn'],
};
const IGNORES_ABILITIES = new Set(['moldbreaker', 'teravolt', 'turboblaze']);
const NO_TARGET = new Set(['adjacentAlly', 'adjacentAllyOrSelf', 'self', 'allySide', 'foeSide', 'all', 'allies', 'allyTeam']);
const EXPLOSIONS = new Set(['explosion', 'mindblown', 'mistyexplosion', 'selfdestruct']);
const AROMA_VEIL = new Set(['disable', 'encore', 'healblock', 'taunt', 'torment', 'attract']);

export function effectiveness(
  sim: Battle, move: Move, typing: {type: string; category: string}, userAbility: string,
  target: EffectivenessTarget, field: FieldContext,
): Effectiveness {
  const isStatus = typing.category === 'Status';
  if (NO_TARGET.has(move.target)) return {};
  if (move.id === 'struggle') return {shown: 1, chart: 1};
  const moveType = typing.type;
  if (moveType === 'Stellar') return isStatus ? {} : {shown: target.terastallized ? 2 : 1, chart: target.terastallized ? 2 : 1};

  const vol = target.volatiles;
  const ability = IGNORES_ABILITIES.has(userAbility) || move.ignoreAbility ? '' : target.ability;
  const item = target.item;
  const grounded = field.gravity || vol.has('ingrain') || vol.has('smackdown') || item === 'ironball' ||
    !(ability === 'levitate' || vol.has('magnetrise') || vol.has('telekinesis') || item === 'airballoon' || target.types.includes('Flying'));
  const inflicts = isStatus ? STATUS_BY_MOVE[move.id] : undefined;
  const inflictsVolatile = isStatus ? VOLATILE_BY_MOVE[move.id] : undefined;
  const priority = move.priority + (isStatus && userAbility === 'prankster' ? 1 : 0) +
    (move.flags.heal && userAbility === 'triage' ? 3 : 0);

  let nonTypeFactor = TYPE_IMMUNE_ABILITIES[moveType]?.includes(ability) ? 0 : TYPE_SCALING_ABILITIES[ability]?.[moveType] ?? 1;
  let typeFactor = 1;
  // Only the per-type form: `true` (Future Sight, Bide) is about the move landing at all.
  const ignoresImmunity = typeof move.ignoreImmunity === 'object' && move.ignoreImmunity[moveType];
  for (const type of target.types) {
    const taken = sim.dex.types.get(type).damageTaken as Record<string, number>;
    if (inflicts && taken[inflicts] === TYPE_CHART_IMMUNE && !(inflicts === 'psn' && userAbility === 'corrosion')) return {shown: 0};
    if (inflictsVolatile && taken[inflictsVolatile] === TYPE_CHART_IMMUNE) return {shown: 0};
    if (isStatus && userAbility === 'prankster' && taken.prankster === TYPE_CHART_IMMUNE) return {shown: 0};
    if (move.flags.powder && (taken.powder === TYPE_CHART_IMMUNE || ability === 'overcoat')) nonTypeFactor = 0;
    if (move.flags.sound && ability === 'soundproof') nonTypeFactor = 0;
    if (move.flags.bullet && ability === 'bulletproof') nonTypeFactor = 0;

    if (!Dex.getImmunity(moveType, type)) {
      if (ignoresImmunity || item === 'ringtarget') continue;
      if (type === 'Ghost' && (['scrappy', 'mindseye'].includes(userAbility) || vol.has('foresight') || vol.has('odorsleuth'))) continue;
      if (type === 'Dark' && vol.has('miracleeye')) continue;
      if (type === 'Flying' && grounded) continue;
      typeFactor = 0;
    } else {
      const mod = Dex.getEffectiveness(moveType, type);
      // Its handlers only read the defending type and the dex; with no target, Thousand Arrows'
      // grounding check bows out and the chart's 0 against Flying stands.
      const own = move.onEffectiveness?.call(sim, mod, null as never, type, move as never);
      let typeMod = typeof own === 'number' ? own : mod;
      if (field.weather === 'deltastream' && type === 'Flying' && typeMod > 0) typeMod = 0;
      typeFactor *= 2 ** typeMod;
    }
    if (move.id === 'sheercold' && type === 'Ice') nonTypeFactor = 0;
  }

  // Tera Shell overrides the chart at full HP; Showdown's client leaves it out.
  if (!isStatus && ability === 'terashell' && typeFactor && target.hp === target.maxhp) typeFactor = 0.5;
  if (!isStatus && moveType === 'Ground' && typeFactor && !grounded && move.id !== 'thousandarrows') nonTypeFactor = 0;
  if (inflicts && grounded && (field.terrain === 'mistyterrain' || (field.terrain === 'electricterrain' && inflicts === 'slp'))) {
    return {shown: 0};
  }
  if (field.terrain === 'psychicterrain' && grounded && priority > 0) nonTypeFactor = 0;
  if (!isStatus && field.weather === 'primordialsea' && moveType === 'Fire') nonTypeFactor = 0;
  if (!isStatus && field.weather === 'desolateland' && moveType === 'Water') nonTypeFactor = 0;

  if (inflicts) {
    if (target.status || STATUS_IMMUNE_ABILITIES[ability]?.includes(inflicts)) return {shown: 0};
    if (ability === 'shieldsdown' && target.species === 'Minior-Meteor') return {shown: 0};
    if (ability === 'leafguard' && field.weather === 'sunnyday') return {shown: 0};
  }
  if (ability === 'wonderguard' && typeFactor < 2 && !isStatus) nonTypeFactor = 0;
  if (ability === 'goodasgold' && isStatus) return {shown: 0};
  if (ability === 'owntempo' && inflictsVolatile === 'confusion') return {shown: 0};
  if (userAbility === 'tintedlens' && typeFactor < 1) nonTypeFactor *= 2;
  if (ability === 'sturdy' && move.ohko) nonTypeFactor = 0;
  if (ability === 'damp' && EXPLOSIONS.has(move.id)) nonTypeFactor = 0;
  if (ability === 'aromaveil' && AROMA_VEIL.has(move.id)) return {shown: 0};
  if (move.id === 'leechseed' && target.types.includes('Grass')) return {shown: 0};

  if (isStatus) {
    if (vol.has('substitute') && !move.flags.bypasssub && userAbility !== 'infiltrator') return {shown: 0};
    if (move.id === 'thunderwave') return typeFactor * nonTypeFactor === 0 ? {shown: 0} : {};
    return nonTypeFactor === 0 ? {shown: 0} : {};
  }
  const fixedDamage = move.damage || move.damageCallback || move.ohko;
  if (fixedDamage) return {shown: typeFactor * nonTypeFactor === 0 ? 0 : 1, chart: typeFactor};
  return {shown: typeFactor * nonTypeFactor, chart: typeFactor};
}
