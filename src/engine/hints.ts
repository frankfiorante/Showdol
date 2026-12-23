// Public, pre-reveal facts for the opponent's tooltip: nothing here comes from the actual hidden set.
import {Dex, toID} from '@pkmn/sim';
import hints from '@/data/randbats-hints.json';

export type SpeedSpread = 'normal' | 'slow' | 'both';
const exceptions = hints as Record<string, SpeedSpread>;

export function lookupBySpecies<T>(table: Record<string, T>, speciesName: string): T | undefined {
  const species = Dex.species.get(speciesName);
  const battleOnly = Array.isArray(species.battleOnly) ? species.battleOnly[0] : species.battleOnly;
  for (const name of [species.name, battleOnly, species.baseSpecies]) {
    if (name && table[toID(name)]) return table[toID(name)];
  }
  return undefined;
}

/** Every ability the species can have, as Showdown lists them: Random Battle sets narrow these, but that isn't shown. */
export function possibleAbilities(speciesName: string): string[] {
  return Object.values(Dex.species.get(speciesName).abilities).filter(Boolean);
}

/** Random Battle sets have no nature. */
function stat(base: number, level: number, iv: number, ev: number) {
  return Math.floor(((2 * base + iv + Math.floor(ev / 4)) * level) / 100) + 5;
}

/** Before modifiers. Random Battle sets use 85 EVs / 31 IVs, or 0 / 0 on Trick Room and Gyro Ball sets. */
export function speedRange(speciesName: string, level: number): [number, number] {
  const base = Dex.species.get(speciesName).baseStats.spe;
  const fast = stat(base, level, 31, 85);
  const slow = stat(base, level, 0, 0);
  const spread = lookupBySpecies(exceptions, speciesName) ?? 'normal';
  return spread === 'normal' ? [fast, fast] : spread === 'slow' ? [slow, slow] : [slow, fast];
}

export {boostMultiplier} from './boosts';
