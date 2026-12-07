import {writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {toID} from '@pkmn/sim';
import {TeamGenerators} from '@pkmn/randoms';
import {FORMAT} from '@/engine/puzzle';

interface RandomSet { movepool: string[]; abilities: string[] }
const generator = TeamGenerators.getTeamGenerator(FORMAT) as unknown as {
  randomSets: Record<string, {level: number; sets: RandomSet[]}>;
};

// 'normal' is 85 Speed EVs / 31 IVs; 'slow' is 0 / 0, which the generator gives sets with Trick Room or Gyro Ball.
export type SpeedSpread = 'normal' | 'slow' | 'both';
const out: Record<string, {abilities: string[]; spe: SpeedSpread}> = {};

for (const [id, {sets}] of Object.entries(generator.randomSets).sort(([a], [b]) => a.localeCompare(b))) {
  const abilities = [...new Set(sets.flatMap(s => s.abilities))].sort();
  const hasSlowMove = (s: RandomSet) => s.movepool.some(m => ['trickroom', 'gyroball'].includes(toID(m)));
  // The generator picks four moves from the movepool, so only a pool of four or fewer guarantees the slow move.
  const alwaysSlow = sets.every(s => hasSlowMove(s) && s.movepool.length <= 4);
  const maybeSlow = sets.some(hasSlowMove);
  const spe: SpeedSpread = alwaysSlow ? 'slow' : maybeSlow ? 'both' : 'normal';
  out[id] = {abilities, spe};
}

const file = join(import.meta.dirname, '..', 'src', 'data', 'randbats-hints.json');
writeFileSync(file, JSON.stringify(out) + '\n');
const counts = Object.values(out).reduce<Record<string, number>>((acc, h) => ((acc[h.spe] = (acc[h.spe] ?? 0) + 1), acc), {});
console.log(`${Object.keys(out).length} species → ${file.split('/Showdol/')[1]} (${(JSON.stringify(out).length / 1024).toFixed(0)} KB); speed: ${JSON.stringify(counts)}`);
