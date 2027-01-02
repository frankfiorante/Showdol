import {execFileSync} from 'node:child_process';
import {existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import type {PuzzleFile} from '@/engine/puzzle';

const dir = join(import.meta.dirname, '..', 'public', 'puzzles');
const DATE_FILE = /^(\d{4}-\d{2}-\d{2})\.json$/;
// Cloudflare's bulk read takes at most 100 keys per request.
const GET_BATCH = 100;
// The Worker serves a day once it begins in UTC+14; the extra hour keeps a replacement from racing that.
const HIDDEN_AFTER = new Date(Date.now() + 15 * 3_600_000).toISOString().slice(0, 10);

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

function remoteValues(keys: string[]) {
  const values: Record<string, string> = {};
  withTemp(tmp => {
    for (let i = 0; i < keys.length; i += GET_BATCH) {
      const batch = keys.slice(i, i + GET_BATCH);
      const file = join(tmp, 'keys.json');
      writeFileSync(file, JSON.stringify(batch));
      const got = json<Record<string, string | {value: string} | null>>(wrangler('bulk', 'get', file), '{');
      for (const key of batch) {
        const entry = got[key];
        const value = typeof entry === 'string' ? entry : entry?.value;
        if (value == null) throw new Error(`KV listed ${key} but returned no value`);
        values[key] = value;
      }
    }
  });
  return values;
}

const readLocal = (date: string) => readFileSync(join(dir, `${date}.json`), 'utf8');

const command = process.argv[2];
if (command === 'upload') {
  const remote = remoteKeys();
  const local = localDates();
  const hidden = process.argv.includes('--replace') ? local.filter(d => remote.has(d) && d > HIDDEN_AFTER) : [];
  const stored = remoteValues(hidden);
  const replaced = hidden.filter(d => stored[d] !== readLocal(d));
  const todo = [...local.filter(d => !remote.has(d)), ...replaced].sort();
  const entries = todo.map(date => {
    const value = readLocal(date);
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
  if (hidden.length) console.log(`replaced ${replaced.length} that had changed, all after ${HIDDEN_AFTER}; days through then are visible somewhere and were left alone`);
} else if (command === 'pull') {
  const local = new Set(localDates());
  const todo = [...remoteKeys()].filter(k => DATE_FILE.test(`${k}.json`) && !local.has(k)).sort();
  mkdirSync(dir, {recursive: true});
  for (const [key, value] of Object.entries(remoteValues(todo))) writeFileSync(join(dir, `${key}.json`), value);
  console.log(`downloaded ${todo.length} day(s); ${local.size} were already in public/puzzles/`);
} else {
  console.error('Usage: tsx scripts/puzzles-kv.ts upload [--replace] | pull');
  process.exit(1);
}
