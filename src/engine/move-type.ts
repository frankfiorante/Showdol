import type {Battle, Pokemon, Species} from '@pkmn/sim';

export interface MoveTyping {
  type: string;
  category: 'Physical' | 'Special' | 'Status';
}

export interface MoveTypingOptions {
  /** Preview the move as if `pokemon` Terastallized this turn. */
  asTera?: boolean;
  /** Leave the ability out, for a foe whose ability the player doesn't know yet. */
  ignoreAbility?: boolean;
}

const STAT_CATEGORY = new Set(['terablast', 'photongeyser']);

/**
 * A move's type as the sim would use it right now: Tera Blast, Revelation Dance,
 * Weather Ball, Terrain Pulse, Judgment, -ate abilities, Electrify and the rest.
 * Runs only the sim's ModifyType handlers (plus a vetted few ModifyMove ones), which
 * read state but never change it or touch the PRNG, so this is safe between turns.
 */
export function moveTyping(battle: Battle, pokemon: Pokemon, moveId: string, opts: MoveTypingOptions = {}): MoveTyping {
  const {terastallized, species, ability} = pokemon;
  if (opts.asTera) {
    pokemon.terastallized = pokemon.teraType;
    // Tera Starstorm reads the form, which only changes on Terastallizing.
    if (species.name === 'Terapagos-Terastal') pokemon.species = battle.dex.species.get('Terapagos-Stellar') as Species;
  }
  if (opts.ignoreAbility) pokemon.ability = '' as never;
  try {
    const move = battle.dex.getActiveMove(moveId);
    const target = pokemon.side.foe.active[0] ?? undefined;
    battle.singleEvent('ModifyType', move, null, pokemon, target, move, move);
    battle.runEvent('ModifyType', pokemon, target, move, move);
    // These pick Physical from the user's stats in ModifyMove. Most ModifyMove handlers aren't
    // safe to run early (Present and Magnitude roll the PRNG), so only these are.
    if (STAT_CATEGORY.has(move.id)) battle.singleEvent('ModifyMove', move, null, pokemon, target, move, move);
    // Struggle turns typeless in ModifyMove, which also logs a line, so it can't run early.
    if (move.id === 'struggle') return {type: '???', category: 'Physical'};
    if (move.id === 'shellsidearm' && target) return {type: move.type, category: shellSideArm(pokemon, target)};
    return {type: move.type, category: move.category};
  } finally {
    pokemon.terastallized = terastallized;
    pokemon.species = species;
    pokemon.ability = ability;
  }
}

/** Its ModifyMove rolls the PRNG on a tie, so this repeats the comparison and calls a tie Special. */
function shellSideArm(user: Pokemon, target: Pokemon): MoveTyping['category'] {
  const base = Math.floor(2 * user.level / 5 + 2) * 90;
  const physical = Math.floor(Math.floor(base * user.getStat('atk', false, true) / target.getStat('def', false, true)) / 50);
  const special = Math.floor(Math.floor(base * user.getStat('spa', false, true) / target.getStat('spd', false, true)) / 50);
  return physical > special ? 'Physical' : 'Special';
}
