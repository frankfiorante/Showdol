/**
 * Syncs public/puzzles/ (git ignores it) with the PUZZLES Workers KV namespace the
 * site serves them from (src/cloudflare/worker.ts). Needs Wrangler to be logged in
 * (`npx wrangler@4.168.0 login`) or CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID.
 *
 *   pnpm puzzles:upload   # uploads local days KV doesn't have yet; never overwrites one
 *   pnpm puzzles:pull     # downloads days missing from public/puzzles/
 */
import {execFileSync} from 'node:child_process';
import {existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import type {PuzzleFile} from '@/engine/puzzle';

const dir = join(import.meta.dirname, '..', 'public', 'puzzles');
const DATE_FILE = /^(\d{4}-\d{2}-\d{2})\.json$/;
// Cloudflare's bulk read takes at most 100 keys per request.
const GET_BATCH = 100;

function wrangler(...args: string[]) {
  return execFileSync('npx', ['--yes', 'wrangler@4.168.0', 'kv', ...args, '--binding', 'PUZZLES', '--remote'], {
    cwd: join(import.meta.dirname, '..'),
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
    maxBuffer: 256 * 1024 * 1024,
  });
}

/** Wrangler may print a banner before its JSON output. */
function json<T>(out: string, open: '[' | '{'): T {
  const start = out.indexOf(open);
  if (start < 0) throw new Error(`Unexpected Wrangler output:\n${out}`);
  return JSON.parse(out.slice(start)) as T;
}

function remoteKeys() {
  return new Set(json<{name: string}[]>(wrangler('key', 'list'), '[').map(k => k.name));
}

function localDates() {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap(f => DATE_FILE.exec(f)?.[1] ?? []).sort();
}

function withTemp<T>(fn: (tmp: string) => T): T {
  const tmp = mkdtempSync(join(tmpdir(), 'showdol-puzzles-'));
  try {
    return fn(tmp);
  } finally {
    rmSync(tmp, {recursive: true, force: true});
  }
}

const command = process.argv[2];
if (command === 'upload') {
  const remote = remoteKeys();
  const todo = localDates().filter(d => !remote.has(d));
  const entries = todo.map(date => {
    const value = readFileSync(join(dir, `${date}.json`), 'utf8');
    const parsed = JSON.parse(value) as PuzzleFile;
    if (parsed.date !== date || !parsed.player || !parsed.ai) throw new Error(`${date}.json doesn't look like that day's puzzle`);
    return {key: date, value};
  });
  if (entries.length) {
    withTemp(tmp => {
      const file = join(tmp, 'bulk.json');
      writeFileSync(file, JSON.stringify(entries));
      wrangler('bulk', 'put', file);
    });
  }
  console.log(`uploaded ${entries.length} day(s)${entries.length ? ` (${todo[0]} to ${todo.at(-1)})` : ''}; ${remote.size} were already in KV`);
} else if (command === 'pull') {
  const local = new Set(localDates());
  const todo = [...remoteKeys()].filter(k => DATE_FILE.test(`${k}.json`) && !local.has(k)).sort();
  mkdirSync(dir, {recursive: true});
  withTemp(tmp => {
    for (let i = 0; i < todo.length; i += GET_BATCH) {
      const keys = todo.slice(i, i + GET_BATCH);
      const file = join(tmp, 'keys.json');
      writeFileSync(file, JSON.stringify(keys));
      const got = json<Record<string, string | {value: string} | null>>(wrangler('bulk', 'get', file), '{');
      for (const key of keys) {
        const entry = got[key];
        const value = typeof entry === 'string' ? entry : entry?.value;
        if (value == null) throw new Error(`KV listed ${key} but returned no value`);
        writeFileSync(join(dir, `${key}.json`), value);
      }
    }
  });
  console.log(`downloaded ${todo.length} day(s); ${local.size} were already in public/puzzles/`);
} else {
  console.error('Usage: tsx scripts/puzzles-kv.ts upload|pull');
  process.exit(1);
}
