import {existsSync, readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {toID, type PRNGSeed} from '@pkmn/sim';
import {TeamGenerators} from '@pkmn/randoms';
import {FORMAT} from '@/engine/puzzle';
import type {KnownSets, KnownSpecies} from '@/ai/sets';

interface RoleSets {
  level: number;
  sets: {movepool: string[]}[];
}

interface GeneratedSet {
  role: string;
  moves: string[];
  ability: string;
  item: string;
  teraType: string;
  evs: Record<string, number>;
}

interface Context {
  teamDetails: object;
  isLead: boolean;
}

const generator = TeamGenerators.getTeamGenerator(FORMAT, 'sodium,00000000000000000000000000000001' as PRNGSeed) as unknown as {
  randomSets: Record<string, RoleSets>;
  randomSet(species: string | {id: string}, teamDetails: object, isLead: boolean, isDoubles: boolean): GeneratedSet;
  randomTeam(): unknown;
  sample<T>(list: T[]): T;
};

// A set depends on whether it leads (Glimmora's Focus Sash) and on what its teammates already have (Stealth Rock,
// Defog, screens), so each species is sampled in the situations real teams put it in.
const TEAMS = 30000;
const contexts: Record<string, Context[]> = {};
const randomSet = generator.randomSet.bind(generator);
generator.randomSet = (species, teamDetails, isLead, isDoubles) => {
  (contexts[typeof species === 'string' ? toID(species) : species.id] ??= []).push({teamDetails: {...teamDetails}, isLead});
  return randomSet(species, teamDetails, isLead, isDoubles);
};
for (let i = 0; i < TEAMS; i++) generator.randomTeam();
generator.randomSet = randomSet;

// Per species, as a lead and not: enough that a set coming up 1 time in 1,000 almost surely shows.
const SAMPLES = 2000;

const bump = (m: Record<string, number>, k: string) => (m[k] = (m[k] ?? 0) + 1);

const file = join(import.meta.dirname, '..', 'src', 'data', 'randbats-sets.json');
// Puzzles keep the teams of the generator version that made them, so movepools only grow across upgrades: otherwise
// an older puzzle's real Pokémon could show a move its species has since lost, and pass for a disguised Zoroark.
const previous: KnownSets = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};

const out: KnownSets = {};
for (const id of Object.keys(generator.randomSets).sort()) {
  const counts: Record<string, [number, number]> = {};
  const tera: KnownSpecies['tera'] = {};
  const seenIn = contexts[id] ?? [];
  for (const isLead of [false, true]) {
    const pool = seenIn.filter(c => c.isLead === isLead);
    const alone = !seenIn.length && !isLead;
    if (!pool.length && !alone) continue;
    for (let i = 0; i < SAMPLES; i++) {
      const context = pool.length ? generator.sample(pool) : {teamDetails: {}, isLead};
      const set = generator.randomSet(id, context.teamDetails, isLead, false);
      // IVs follow the EVs: the generator zeroes both for Attack (no physical moves) and Speed (Trick Room, Gyro Ball).
      const evs = Object.entries(set.evs).filter(([, v]) => v !== 85).map(([k, v]) => `${k}${v}`).join(' ');
      const key = [set.role, set.moves.map(toID).sort().join(' '), toID(set.ability), toID(set.item), evs].join('|');
      (counts[key] ??= [0, 0])[Number(isLead)]++;
      bump((tera[set.role] ??= {}), set.teraType);
    }
  }
  const sets = Object.entries(counts)
    .sort(([a, [x, xl]], [b, [y, yl]]) => y - x || yl - xl || a.localeCompare(b))
    .map(([key, [n, lead]]) => {
      const [role, moves, ability, item, evs] = key.split('|');
      return [n, lead, role, moves, ability, item, ...(evs ? [evs] : [])] as KnownSpecies['sets'][number];
    });
  const movepool = [...new Set([
    ...generator.randomSets[id].sets.flatMap(s => s.movepool.map(toID)),
    ...(previous[id]?.movepool.split(' ') ?? []),
  ])].sort().join(' ');
  out[id] = {level: generator.randomSets[id].level, tera, sets, movepool};
}

writeFileSync(file, JSON.stringify(out) + '\n');
const total = Object.values(out).reduce((a, s) => a + s.sets.length, 0);
const unseen = Object.keys(out).filter(id => !contexts[id]);
console.log(`${Object.keys(out).length} species, ${total} distinct sets → ${file.split('/Showdol/')[1]}`);
if (unseen.length) console.log(`never on a generated team, so sampled as non-leads alone: ${unseen.join(', ')}`);
