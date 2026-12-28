import {createHash, createHmac} from 'node:crypto';
import {existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync} from 'node:fs';
import {availableParallelism} from 'node:os';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {Teams, type PRNGSeed} from '@pkmn/sim';
import {TeamGenerators} from '@pkmn/randoms';
import {FORMAT, type PuzzleFile} from '@/engine/puzzle';
import {evaluateMatchup, myShard, shardMap} from './lib/matchup';
import {playerSetInfo} from '@/engine/player-sets';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = join(root, 'public', 'puzzles');

const pkgVersion = (name: string) =>
  JSON.parse(readFileSync(join(root, 'node_modules', name, 'package.json'), 'utf8')).version as string;

// Days through this date hash only the date: their files were public in the repo before puzzles moved to KV.
// Later days mix in a secret so nobody can regenerate them from this code. Never change it.
export const LEGACY_LAST_DAY = '2026-12-10';

try {
  process.loadEnvFile(join(root, '.env.local'));
} catch {}

export function seedFor(date: string, role: 'player' | 'ai', reroll: number): PRNGSeed {
  if (date <= LEGACY_LAST_DAY) {
    return `sodium,${createHash('sha256').update(`showdol:v1:${date}:${role}:${reroll}`).digest('hex')}`;
  }
  const secret = process.env.SHOWDOL_PUZZLE_SECRET;
  if (!secret) throw new Error(`SHOWDOL_PUZZLE_SECRET isn't set; days after ${LEGACY_LAST_DAY} need it (see docs/deploying.md)`);
  return `sodium,${createHmac('sha256', secret).update(`showdol:v2:${date}:${role}:${reroll}`).digest('hex')}`;
}

export function generatePuzzle(date: string, reroll = 0): PuzzleFile {
  const seeds = {player: seedFor(date, 'player', reroll), ai: seedFor(date, 'ai', reroll)};
  const gen = (seed: PRNGSeed) => TeamGenerators.getTeamGenerator(FORMAT, seed).getTeam();
  const player = gen(seeds.player);
  return {
    schema: 1,
    date,
    format: FORMAT,
    generator: {sim: pkgVersion('@pkmn/sim'), randoms: pkgVersion('@pkmn/randoms')},
    reroll,
    seeds,
    playerSpecies: player.map(set => set.species),
    playerSets: playerSetInfo(Teams.pack(player)),
    player: Teams.pack(player),
    ai: Teams.pack(gen(seeds.ai)),
  };
}

export interface Curated {
  puzzle: PuzzleFile;
  attempts: {reroll: number; rate: number}[];
  balanced: boolean;
}

export function curatePuzzle(date: string, opts: {battles: number; min: number; max: number; rerolls: number}): Curated {
  const attempts: Curated['attempts'] = [];
  let best: PuzzleFile | null = null;
  let bestDistance = Infinity;
  for (let reroll = 0; reroll <= opts.rerolls; reroll++) {
    const puzzle = generatePuzzle(date, reroll);
    const stats = evaluateMatchup(puzzle.player, puzzle.ai, opts.battles, `curate:${date}:${reroll}`);
    const rate = stats.p1Wins / stats.battles;
    attempts.push({reroll, rate});
    const curated: PuzzleFile = {
      ...puzzle,
      curation: {battles: stats.battles, playerWins: stats.p1Wins},
      ...(stats.par && {par: stats.par}),
    };
    if (rate >= opts.min && rate <= opts.max) return {puzzle: curated, attempts, balanced: true};
    if (Math.abs(rate - 0.5) < bestDistance) {
      best = curated;
      bestDistance = Math.abs(rate - 0.5);
    }
  }
  return {puzzle: best!, attempts, balanced: false};
}

function localDateKey(d = new Date()) {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function addDays(date: string, n: number) {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

function arg(name: string) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const from = arg('from') ?? localDateKey();
const days = Number(arg('days') ?? 1);
const dates = arg('dates')?.split(',') ?? Array.from({length: days}, (_, i) => addDays(from, i));
const fileFor = (date: string) => join(outDir, `${date}.json`);
const insertFieldAfter = (obj: object, afterKey: string, key: string, value: unknown) =>
  Object.fromEntries(Object.entries(obj).flatMap(([k, v]) => (k === afterKey ? [[k, v], [key, value]] : [[k, v]])));
const force = process.argv.includes('--force');
const repar = process.argv.includes('--repar');
const opts = {
  battles: Number(arg('battles') ?? 100),
  min: Number(arg('min') ?? 0.2),
  max: Number(arg('max') ?? 0.8),
  rerolls: Number(arg('rerolls') ?? 8),
};
const shard = myShard();
interface Row { date: string; attempts: Curated['attempts']; balanced: boolean; player: string; ai: string }
interface ParRow { date: string; was: number | null; now: number; par: PuzzleFile['par'] | null }

if (process.argv.includes('--check')) {
  // Files made with the installed packages must still regenerate to the same teams. Older files are regenerated
  // too, to show whether an upgrade changed generation, but don't fail: KV keeps their teams.
  if (!existsSync(outDir)) {
    console.error('No public/puzzles/ folder. Run pnpm puzzles:pull first.');
    process.exit(1);
  }
  const pickedDates = ['from', 'days', 'dates'].some(name => arg(name) !== undefined);
  const toCheck = pickedDates
    ? dates
    : readdirSync(outDir).filter(f => /^\d{4}-\d{2}-\d{2}\.json$/.test(f)).map(f => f.slice(0, 10)).sort();
  const versionsOf = (generator: PuzzleFile['generator']) => `sim ${generator.sim}, randoms ${generator.randoms}`;
  const installed = versionsOf({sim: pkgVersion('@pkmn/sim'), randoms: pkgVersion('@pkmn/randoms')});
  const byVersions = new Map<string, {files: number; changed: string[]}>([[installed, {files: 0, changed: []}]]);
  for (const date of toCheck) {
    if (!existsSync(fileFor(date))) continue;
    const saved: PuzzleFile = JSON.parse(readFileSync(fileFor(date), 'utf8'));
    const madeWith = versionsOf(saved.generator);
    const group = byVersions.get(madeWith) ?? byVersions.set(madeWith, {files: 0, changed: []}).get(madeWith)!;
    const again = generatePuzzle(date, saved.reroll);
    if (again.player !== saved.player || again.ai !== saved.ai) group.changed.push(date);
    group.files++;
  }
  const current = byVersions.get(installed)!;
  console.log(current.files
    ? `${current.files} made with ${installed} (installed): ${current.changed.length} would change${current.changed.length ? `: ${current.changed.join(', ')}` : ''}`
    : `None made with ${installed} (installed), so nothing here can fail the check`);
  for (const [versions, group] of byVersions) {
    if (versions === installed) continue;
    console.log(`${group.files} made with ${versions}: ${group.changed.length} would change with the installed versions, which doesn't fail the check since KV keeps their teams`);
  }
  if (current.changed.length) process.exit(1);
} else if (shard && process.argv.includes('--backfill-par')) {
  for (const date of dates.filter((_, i) => i % shard.k === shard.i)) {
    const saved: PuzzleFile = JSON.parse(readFileSync(fileFor(date), 'utf8'));
    const stats = evaluateMatchup(saved.player, saved.ai, saved.curation?.battles ?? opts.battles, `curate:${date}:${saved.reroll}`);
    const {par: _, ...rest} = saved;
    const updated: PuzzleFile = {...rest, curation: {battles: stats.battles, playerWins: stats.p1Wins}};
    const ordered = stats.par ? insertFieldAfter(updated, 'curation', 'par', stats.par) : updated;
    writeFileSync(fileFor(date), JSON.stringify(ordered, null, 2) + '\n');
    console.log(JSON.stringify({date, was: saved.curation?.playerWins ?? null, now: stats.p1Wins, par: stats.par} satisfies ParRow));
  }
} else if (shard) {
  const todo = dates.filter((_, i) => i % shard.k === shard.i);
  for (const date of todo) {
    const {puzzle, attempts, balanced} = curatePuzzle(date, opts);
    writeFileSync(fileFor(date), JSON.stringify(puzzle, null, 2) + '\n');
    const names = (packed: string) => Teams.unpack(packed)!.map(s => s.species).join(', ');
    console.log(JSON.stringify({date, attempts, balanced, player: names(puzzle.player), ai: names(puzzle.ai)} satisfies Row));
  }
} else {
  mkdirSync(outDir, {recursive: true});
  const todo = dates.filter(d => force || !existsSync(fileFor(d)));
  const kept = dates.length - todo.length;
  // Existing days keep their teams and curation; only fill in fields derived from their own packed team.
  let backfilled = 0;
  for (const date of dates.filter(d => !todo.includes(d))) {
    const saved: PuzzleFile = JSON.parse(readFileSync(fileFor(date), 'utf8'));
    if (saved.playerSets) continue;
    const updated = insertFieldAfter(saved, 'playerSpecies', 'playerSets', playerSetInfo(saved.player));
    writeFileSync(fileFor(date), JSON.stringify(updated, null, 2) + '\n');
    backfilled++;
  }
  if (backfilled) console.log(`added playerSets to ${backfilled} existing file(s)`);
  const needPar = dates.filter(d => !todo.includes(d) && (repar || !JSON.parse(readFileSync(fileFor(d), 'utf8')).par));
  if (needPar.length) {
    const jobs = Math.min(needPar.length, Number(arg('jobs') ?? Math.max(1, availableParallelism() - 1)));
    const t0 = performance.now();
    const args = ['--from', needPar[0], '--days', '0', ...process.argv.slice(2), '--backfill-par'];
    const rows = await shardMap<ParRow>(fileURLToPath(import.meta.url), [...args, '--dates', needPar.join(',')], jobs);
    // The replay uses the current AI; if it changed since a day was curated, its win count moves too.
    const drifted = rows.filter(r => r.was !== null && r.was !== r.now).sort((a, b) => a.date.localeCompare(b.date));
    for (const r of drifted) console.log(`${r.date}  curation win count ${r.was} → ${r.now} (AI changed since curation)`);
    const missing = rows.filter(r => !r.par).length;
    console.log(`${repar ? 'recalculated' : 'added'} par for ${rows.length - missing} existing file(s)${missing ? `, ${missing} had no wins to take it from` : ''} in ${((performance.now() - t0) / 1000).toFixed(0)}s with ${jobs} jobs`);
  }
  if (todo.length) {
    const jobs = Math.min(todo.length, Number(arg('jobs') ?? Math.max(1, availableParallelism() - 1)));
    const t0 = performance.now();
    const args = ['--from', todo[0], '--days', '0', ...process.argv.slice(2)];
    // Children get the exact date list via --dates so gaps (kept files) are skipped.
    const rows = (await shardMap<Row>(fileURLToPath(import.meta.url), [...args, '--dates', todo.join(',')], jobs))
      .sort((a, b) => a.date.localeCompare(b.date));
    for (const r of rows) {
      const tries = r.attempts.map(a => `${Math.round(a.rate * 100)}%`).join(' → ');
      console.log(`${r.date}  player wins ${tries}${r.balanced ? '' : '  (kept most balanced)'}`);
      if (rows.length <= 7) console.log(`  player: ${r.player}\n  ai:     ${r.ai}`);
    }
    const rerolled = rows.filter(r => r.attempts.length > 1).length;
    const unbalanced = rows.filter(r => !r.balanced).length;
    console.log(`${rows.length} generated (${rerolled} rerolled, ${unbalanced} never balanced) in ${((performance.now() - t0) / 1000).toFixed(0)}s with ${jobs} jobs`);
  }
  if (kept) console.log(`${kept} existing file(s) kept (use --force to regenerate).`);
}
