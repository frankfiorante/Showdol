// Uses the calc's data-free build with the sim's own data. Only reads the battle (no events, no PRNG calls),
// so evaluating options can never change how it plays out.
import {calculate, Field, Move as CalcMove, Pokemon as CalcPokemon} from '@smogon/calc/dist/adaptable';
import type {Battle, Pokemon, Side} from '@pkmn/sim';
import {gen9} from '@/engine/gens';

// The calc's Generation interface is structurally the same as @pkmn/data's.
const gen = gen9 as never;

const WEATHER: Record<string, string> = {
  sunnyday: 'Sun', raindance: 'Rain', sandstorm: 'Sand', snowscape: 'Snow', snow: 'Snow',
  desolateland: 'Harsh Sunshine', primordialsea: 'Heavy Rain', deltastream: 'Strong Winds',
};
const TERRAIN: Record<string, string> = {
  electricterrain: 'Electric', grassyterrain: 'Grassy', psychicterrain: 'Psychic', mistyterrain: 'Misty',
};

export interface DamageEstimate {
  /** Expected damage as a fraction of the defender's current HP (0-1), accuracy included. */
  exp: number;
  /** Chance this hit knocks out the defender, accuracy included. */
  pKO: number;
}

export interface EstimateOptions {
  attackerTera?: boolean;
  defenderTera?: boolean;
  /** Judge the defender at this HP instead of its current HP. */
  defenderHP?: number;
  /** The defender is switching in, so a Stakeout attacker hits it twice as hard. */
  defenderEntering?: boolean;
}

export const NONE: DamageEstimate = {exp: 0, pKO: 0};

export function toCalc(p: Pokemon, terastallizing?: boolean, hp = p.hp): CalcPokemon {
  const isTera = !!terastallizing || !!p.terastallized;
  const {atk, def, spa, spd, spe} = p.boosts;
  return new CalcPokemon(gen, p.species.name, {
    level: p.level,
    ability: (p.getAbility().name || undefined) as never,
    item: (p.getItem().name || undefined) as never,
    nature: (p.set.nature || 'Hardy') as never,
    evs: p.set.evs,
    ivs: p.set.ivs,
    boosts: {atk, def, spa, spd, spe},
    curHP: hp,
    status: (p.status || '') as never,
    teraType: (isTera ? p.teraType : undefined) as never,
  });
}

export function fieldFor(battle: Battle, attacker: Side, defender: Side): Field {
  const side = (s: Side) => ({
    isReflect: !!s.sideConditions.reflect,
    isLightScreen: !!s.sideConditions.lightscreen,
    isAuroraVeil: !!s.sideConditions.auroraveil,
    isSR: !!s.sideConditions.stealthrock,
    spikes: s.sideConditions.spikes?.layers ?? 0,
    isTailwind: !!s.sideConditions.tailwind,
  });
  return new Field({
    gameType: 'Singles',
    weather: WEATHER[battle.field.effectiveWeather()] as never,
    terrain: TERRAIN[battle.field.terrain] as never,
    attackerSide: side(attacker),
    defenderSide: side(defender),
  });
}

function rolls(damage: number | number[] | number[][]): number[] {
  if (typeof damage === 'number') return [damage];
  if (Array.isArray(damage[0])) {
    const multi = damage as number[][];
    return multi[0].map((_, i) => multi.reduce((sum, hit) => sum + hit[i], 0));
  }
  return damage as number[];
}

export function estimate(
  battle: Battle,
  attacker: Pokemon,
  defender: Pokemon,
  moveId: string,
  opts: EstimateOptions = {},
): DamageEstimate {
  const move = battle.dex.moves.get(moveId);
  const hp = opts.defenderHP ?? defender.hp;
  if (move.category === 'Status' || hp <= 0) return NONE;
  try {
    const calcAttacker = toCalc(attacker, opts.attackerTera);
    if (opts.defenderEntering && calcAttacker.hasAbility('Stakeout')) calcAttacker.abilityOn = true;
    const result = calculate(
      gen,
      calcAttacker,
      toCalc(defender, opts.defenderTera, hp),
      new CalcMove(gen, move.name, {isStellarFirstUse: true} as never),
      fieldFor(battle, attacker.side, defender.side),
    );
    const r = rolls(result.damage);
    const acc = move.accuracy === true ? 1 : move.accuracy / 100;
    const mean = r.reduce((a, b) => a + b, 0) / r.length;
    const ko = r.filter(d => d >= hp).length / r.length;
    return {exp: Math.min(1, mean / hp) * acc, pKO: ko * acc};
  } catch {
    return NONE;
  }
}
