import {writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {toID, type PRNGSeed} from '@pkmn/sim';
import {TeamGenerators} from '@pkmn/randoms';
import {FORMAT} from '@/engine/puzzle';
import type {KnownSets, KnownSpecies} from '@/ai/sets';

interface RoleSets {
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
const generator = TeamGenerators.getTeamGenerator(FORMAT, 'sodium,00000000000000000000000000000001' as PRNGSeed) as unknown as {
  randomSets: Record<string, RoleSets>;
  randomSet(species: string, teamDetails: object, isLead: boolean, isDoubles: boolean): GeneratedSet;
};

// Enough samples that a species' rarest sets still show up (the whole format has about 3,000 distinct ones).
const SAMPLES = 2000;

const bump = (m: Record<string, number>, k: string) => (m[k] = (m[k] ?? 0) + 1);

const out: KnownSets = {};
for (const id of Object.keys(generator.randomSets).sort()) {
  const counts: Record<string, number> = {};
  const tera: KnownSpecies['tera'] = {};
  for (let i = 0; i < SAMPLES; i++) {
    const set = generator.randomSet(id, {}, false, false);
    // IVs follow the EVs: the generator zeroes both for Attack (no physical moves) and Speed (Trick Room, Gyro Ball).
    const evs = Object.entries(set.evs).filter(([, v]) => v !== 85).map(([k, v]) => `${k}${v}`).join(' ');
    bump(counts, [set.role, set.moves.map(toID).sort().join(' '), toID(set.ability), toID(set.item), evs].join('|'));
    bump((tera[set.role] ??= {}), set.teraType);
  }
  const sets = Object.entries(counts).sort(([a, x], [b, y]) => y - x || a.localeCompare(b)).map(([key, n]) => {
    const [role, moves, ability, item, evs] = key.split('|');
    return [n, role, moves, ability, item, ...(evs ? [evs] : [])] as KnownSpecies['sets'][number];
  });
  const movepool = [...new Set(generator.randomSets[id].sets.flatMap(s => s.movepool.map(toID)))].sort().join(' ');
  out[id] = {tera, sets, movepool};
}

const file = join(import.meta.dirname, '..', 'src', 'data', 'randbats-sets.json');
writeFileSync(file, JSON.stringify(out) + '\n');
const total = Object.values(out).reduce((a, s) => a + s.sets.length, 0);
console.log(`${Object.keys(out).length} species, ${total} distinct sets → ${file.split('/Showdol/')[1]}`);
