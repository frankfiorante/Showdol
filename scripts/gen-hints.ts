import {writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {toID} from '@pkmn/sim';
import {TeamGenerators} from '@pkmn/randoms';
import {FORMAT} from '@/engine/puzzle';
import {lookupBySpecies, type SpeedSpread} from '@/engine/hints';

interface RandomSet { movepool: string[] }
const generator = TeamGenerators.getTeamGenerator(FORMAT) as unknown as {
  randomSets: Record<string, {level: number; sets: RandomSet[]}>;
};

// 'normal' is 85 Speed EVs / 31 IVs; 'slow' is 0 / 0, which the generator gives sets with Trick Room or Gyro Ball.
const spreads = Object.entries(generator.randomSets).sort(([a], [b]) => a.localeCompare(b)).map(([id, {sets}]) => {
  const hasSlowMove = (s: RandomSet) => s.movepool.some(m => ['trickroom', 'gyroball'].includes(toID(m)));
  // The generator picks four moves from the movepool, so only a pool of four or fewer guarantees the slow move.
  const alwaysSlow = sets.every(s => hasSlowMove(s) && s.movepool.length <= 4);
  const spe: SpeedSpread = alwaysSlow ? 'slow' : sets.some(hasSlowMove) ? 'both' : 'normal';
  return [id, spe] as const;
});

const out: Record<string, SpeedSpread> = Object.fromEntries(spreads.filter(([, spe]) => spe !== 'normal'));
// A form missing from the table falls back to its base species, so keep a 'normal' form whose base isn't.
for (const [id, spe] of spreads) if (spe === 'normal' && lookupBySpecies(out, id)) out[id] = spe;

const file = join(import.meta.dirname, '..', 'src', 'data', 'randbats-hints.json');
writeFileSync(file, JSON.stringify(out, null, 2) + '\n');
console.log(`${spreads.length} species, ${Object.keys(out).length} kept → ${file.split('/Showdol/')[1]}: ${JSON.stringify(out)}`);
