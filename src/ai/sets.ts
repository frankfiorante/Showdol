// The most likely Random Battle set for a Pokémon, given what's been seen of it: a Showdown player can look up
// the format's sets the same way. The table is sampled from the generator by scripts/gen-sets.ts.
import {Dex, toID} from '@pkmn/sim';
import table from '@/data/randbats-sets.json';
import {lookupBySpecies} from '@/engine/hints';
import type {IllusionClues} from '@/engine/illusion';
import type {RuledOut} from '@/engine/rule-outs';

export interface KnownSpecies {
  /** The level Random Battles give it. */
  level: number;
  /** Each role's Tera types, by how often the generator picked them. */
  tera: Record<string, Record<string, number>>;
  /**
   * [times generated, times generated as a lead, role, move ids, ability id, item id, EVs that aren't 85 (e.g. "hp81 atk0")],
   * commonest first. Each count is out of the same number of samples; a species that never leads has no lead counts.
   */
  sets: [number, number, string, string, string, string, string?][];
  /** Every move any of its roles can have, in this generator version or an earlier one. */
  movepool: string;
}
export type KnownSets = Record<string, KnownSpecies>;

const known = table as unknown as KnownSets;

export interface Seen {
  moves: string[];
  ability?: string;
  /** The item it started with, once that's known. */
  item?: string;
  teraType?: string;
  /** Whether it was its side's lead. */
  lead?: boolean;
  /** Items and abilities it has been shown not to have, which count only while its own are unknown. */
  ruledOut?: RuledOut;
}

export interface LikelySet {
  moves: string[];
  ability: string;
  item: string;
  teraType: string;
  evs: Record<string, number>;
  ivs: Record<string, number>;
}

const STATS = ['hp', 'atk', 'def', 'spa', 'spd', 'spe'];

function spread(changes = '') {
  const evs = Object.fromEntries(STATS.map(s => [s, 85]));
  for (const change of changes.split(' ').filter(Boolean)) evs[change.match(/^[a-z]+/)![0]] = Number(change.match(/\d+$/)![0]);
  // The generator zeroes Attack and Speed IVs along with their EVs.
  const ivs = Object.fromEntries(STATS.map(s => [s, (s === 'atk' || s === 'spe') && evs[s] === 0 ? 0 : 31]));
  return {evs, ivs};
}

/** Whether any of the species' Random Battle roles can have the move. Yes for a species not in the table. */
function canHave(species: string, move: string) {
  const data = lookupBySpecies(known, species);
  return !data || data.movepool.split(' ').includes(move);
}

const illusionSpecies = Object.keys(known).filter(id => known[id].sets.some(([, , , , ability]) => ability === 'illusion'));
const illusionMovepool = new Set(illusionSpecies.flatMap(id => known[id].movepool.split(' ')));

// Movepools keep moves earlier generator versions gave, as an older puzzle's real Pokémon may have a move its
// species has since lost.
/** Whether only a Pokémon with Illusion posing as the species could have shown the move. */
export function onlyIllusionCouldShow(species: string, move: string) {
  return !canHave(species, move) && illusionMovepool.has(move);
}

const teraTypes = (data: KnownSpecies) => Object.values(data.tera).flatMap(Object.keys);
const illusionTeras = new Set(illusionSpecies.flatMap(id => teraTypes(known[id])));

export const illusionClues: IllusionClues = {
  move: onlyIllusionCouldShow,
  tera: (species, type) => {
    const data = lookupBySpecies(known, species);
    return {species: !data || teraTypes(data).includes(type), illusion: illusionTeras.has(type)};
  },
};

/** The likeliest Pokémon with Illusion to have shown the moves, of the species its side hasn't already shown. */
export function illusionPoser(moves: string[], shownBaseSpecies: Set<string>) {
  let best: string | undefined;
  let bestScore = -Infinity;
  for (const id of illusionSpecies) {
    const species = Dex.species.get(id);
    if (shownBaseSpecies.has(toID(species.baseSpecies))) continue;
    const pool = known[id].movepool.split(' ');
    const score = moves.filter(m => pool.includes(m)).length * 1e6 + known[id].sets.reduce((sum, [n]) => sum + n, 0);
    if (score > bestScore) [best, bestScore] = [species.name, score];
  }
  return best;
}

/** The level Random Battles give the species, if it's in them. */
export function randbatsLevel(species: string) {
  return lookupBySpecies(known, species)?.level;
}

const itemRuledOut = (seen: Seen, item: string) => seen.item === undefined && !!seen.ruledOut?.items.includes(item);
const abilityRuledOut = (seen: Seen, ability: string) => !seen.ability && !!seen.ruledOut?.abilities.includes(ability);

/** Its commonest Random Battle ability it hasn't been shown not to have, or else any of its species'. */
function otherAbility(species: string, data: KnownSpecies, seen: Seen) {
  const fromSets = [...data.sets].sort(([a], [b]) => b - a).map(([, , , , ability]) => ability);
  const any = Object.values(Dex.species.get(species).abilities).map(toID);
  return [...fromSets, ...any].find(a => !abilityRuledOut(seen, a));
}

/** Every reveal that doesn't fit a set rules it out, unless nothing fits: then the closest set wins. */
export function likelySet(species: string, seen: Seen): LikelySet | undefined {
  const data = lookupBySpecies(known, species);
  if (!data?.sets.length) return undefined;
  const asLead = !!seen.lead && data.sets.some(([, lead]) => lead > 0);
  let best = data.sets[0];
  let bestScore = -Infinity;
  for (const set of data.sets) {
    const [n, lead, role, moves, ability, item] = set;
    const times = asLead ? lead : n;
    const pool = moves.split(' ');
    const teras = data.tera[role] ?? {};
    const teraShare = seen.teraType ? (teras[seen.teraType] ?? 0) / Object.values(teras).reduce((a, b) => a + b, 0) : 1;
    const misses = seen.moves.filter(m => !pool.includes(m)).length + Number(!!seen.ability && seen.ability !== ability) +
      Number(seen.item !== undefined && seen.item !== item) + Number(!teraShare) + Number(!times) +
      Number(itemRuledOut(seen, item)) + Number(abilityRuledOut(seen, ability));
    const score = -misses * 1e6 + Math.log((times || 1) * (teraShare || 1));
    if (score > bestScore) [best, bestScore] = [set, score];
  }
  const [, , role, moves, ability, item, evs] = best;
  const teras = Object.entries(data.tera[role] ?? {}).sort(([, a], [, b]) => b - a);
  const unseen = moves.split(' ').filter(m => !seen.moves.includes(m));
  return {
    moves: [...seen.moves, ...unseen].slice(0, Math.max(4, seen.moves.length)),
    ability: seen.ability ?? (abilityRuledOut(seen, ability) ? otherAbility(species, data, seen) ?? ability : ability),
    // A species whose every set has an item it has been shown not to have holds another, or none.
    item: seen.item ?? (itemRuledOut(seen, item) ? '' : item),
    teraType: seen.teraType ?? teras[0]?.[0] ?? 'Normal',
    ...spread(evs),
  };
}
