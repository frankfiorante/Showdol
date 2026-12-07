import {existsSync, mkdirSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {Dex, toID, type Species} from '@pkmn/sim';
import {TeamGenerators} from '@pkmn/randoms';
import {FORMAT} from '@/engine/puzzle';

const SOURCE = 'https://play.pokemonshowdown.com/sprites/gen5';
const SUB_SOURCE = 'https://play.pokemonshowdown.com/sprites/substitutes/gen5';
const outDir = join(import.meta.dirname, '..', 'public', 'sprites', 'gen5');
const dryRun = process.argv.includes('--dry-run');

const generator = TeamGenerators.getTeamGenerator(FORMAT) as unknown as {randomSets: Record<string, unknown>};

const index = new Map<string, string>();
const add = (s: Species) => {
  if (!s.exists) return;
  index.set(toID(s.name), s.spriteid);
  // Cosmetic forms (Vivillon patterns, Florges colors, ...) share the base sprite.
  for (const name of s.cosmeticFormes ?? []) index.set(toID(name), s.spriteid);
};
for (const id of Object.keys(generator.randomSets)) {
  const species = Dex.species.get(id);
  add(species);
  // Forms it can change into mid-battle (Palafin-Hero, Mimikyu-Busted, Terapagos-Stellar, ...), and
  // ones the generator picks at random for a set (Maushold-Four, Pikachu-Alola, Sinistcha-Masterpiece, ...).
  for (const name of species.otherFormes ?? []) {
    const form = Dex.species.get(name);
    // Skip forms Gen 9 can't use (Megas, Primals, Pikachu-Cosplay, ...).
    if (!form.isNonstandard) add(form);
  }
}

const spriteIds = [...new Set(index.values())].sort();
console.log(`${Object.keys(generator.randomSets).length} species in the random sets → ${index.size} names → ${spriteIds.length} sprites`);

if (dryRun) {
  console.log(spriteIds.join(' '));
  process.exit(0);
}

mkdirSync(outDir, {recursive: true});
const missing: string[] = [];
let fetched = 0, bytes = 0;

async function fetchOne(id: string) {
  const file = join(outDir, `${id}.png`);
  if (existsSync(file)) return;
  for (let attempt = 0; attempt < 2; attempt++) {
    const res = await fetch(`${SOURCE}/${id}.png`, {headers: {'User-Agent': 'showdol-build (non-commercial fan project)'}});
    if (res.status === 404) break;
    if (!res.ok) continue;
    const buf = Buffer.from(await res.arrayBuffer());
    writeFileSync(file, buf);
    fetched++;
    bytes += buf.length;
    return;
  }
  missing.push(id);
}

// A few at a time, to be gentle on the server.
const queue = [...spriteIds];
await Promise.all(Array.from({length: 4}, async () => {
  for (let id = queue.shift(); id; id = queue.shift()) await fetchOne(id);
}));

const subFile = join(outDir, '..', 'substitute.png');
if (!existsSync(subFile)) {
  const res = await fetch(`${SUB_SOURCE}/substitute.png`, {headers: {'User-Agent': 'showdol-build (non-commercial fan project)'}});
  if (res.ok) writeFileSync(subFile, Buffer.from(await res.arrayBuffer()));
  else missing.push('substitute');
}

const available = new Set(spriteIds.filter(id => existsSync(join(outDir, `${id}.png`))));
// A form without its own sprite (e.g. Greninja-Bond) uses its base species' sprite.
const resolve = (name: string, sprite: string) =>
  available.has(sprite) ? sprite : [Dex.species.get(Dex.species.get(name).baseSpecies).spriteid].find(id => available.has(id));
const out = Object.fromEntries(
  [...index].map(([name, sprite]) => [name, resolve(name, sprite)] as const).filter(([, s]) => s).sort(),
);
writeFileSync(join(outDir, 'index.json'), JSON.stringify(out, null, 2) + '\n');

console.log(`fetched ${fetched} (${(bytes / 1024).toFixed(0)} KB), ${available.size}/${spriteIds.length} available`);
const noSprite = [...index.keys()].filter(name => !(name in out));
if (missing.length) console.log(`not on the server: ${missing.join(', ')}`);
console.log(noSprite.length ? `no sprite at all (UI shows a placeholder): ${noSprite.join(', ')}` : 'every species has a sprite (some forms use their base species)');
