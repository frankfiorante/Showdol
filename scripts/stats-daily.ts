import {join} from 'node:path';
import {parseArgs} from 'node:util';
import {addDays, LAUNCH_DATE} from '@/game/daily';

try {
  process.loadEnvFile(join(import.meta.dirname, '..', '.env.local'));
} catch {}

const {values} = parseArgs({options: {days: {type: 'string', default: '14'}}});
const days = Number(values.days);
if (!Number.isInteger(days) || days < 1 || days > 90) throw new Error('--days must be 1-90 (Analytics Engine keeps 3 months)');

const account = process.env.CLOUDFLARE_ACCOUNT_ID;
const token = process.env.CLOUDFLARE_ANALYTICS_TOKEN;
if (!account || !token) {
  throw new Error('Set CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_ANALYTICS_TOKEN in .env.local (see docs/deploying.md)');
}

// _sample_interval scales each row back up if Analytics Engine sampled it under heavy traffic.
const sql = `
  SELECT toStartOfInterval(timestamp, INTERVAL '1' DAY) AS day, double1 AS puzzle, blob1 AS mode, blob2 AS phase,
    blob3 AS outcome, blob6 AS par, SUM(_sample_interval) AS n
  FROM showdol_events
  WHERE timestamp > NOW() - INTERVAL '${days}' DAY
  GROUP BY day, puzzle, mode, phase, outcome, par
  FORMAT JSON`;

const res = await fetch(`https://api.cloudflare.com/client/v4/accounts/${account}/analytics_engine/sql`, {
  method: 'POST',
  headers: {Authorization: `Bearer ${token}`},
  body: sql,
});
if (!res.ok) throw new Error(`Analytics Engine query failed (${res.status}): ${await res.text()}`);

interface Row {
  day: string;
  puzzle: number | string;
  mode: string;
  phase: string;
  outcome: string;
  par: string;
  n: number | string;
}
const rows = ((await res.json()) as {data: Row[]}).data;

type Counts = Record<string, number>;
const bump = (map: Map<string, Counts>, key: string, col: string, n: number) => {
  const c = map.get(key) ?? {};
  c[col] = (c[col] ?? 0) + n;
  map.set(key, c);
};

const daily = new Map<string, Counts>();
const practice = new Map<string, Counts>();
for (const r of rows) {
  const n = Number(r.n);
  if (r.mode === 'practice') {
    const day = r.day.slice(0, 10);
    bump(practice, day, r.phase === 'start' ? 'started' : 'finished', n);
    if (r.outcome === 'won') bump(practice, day, 'won', n);
    continue;
  }
  const key = String(Number(r.puzzle));
  if (r.mode === 'rematch') {
    bump(daily, key, r.phase === 'start' ? 'rematches' : `rematch_${r.outcome}`, n);
  } else if (r.phase === 'start') {
    bump(daily, key, 'started', n);
  } else {
    bump(daily, key, r.outcome, n);
    if (r.par === 'beat' || r.par === 'matched') bump(daily, key, 'par', n);
  }
}

const pct = (part = 0, whole = 0) => (whole ? `${Math.round((100 * part) / whole)}%` : '-');

console.log(`Daily puzzles (events from the last ${days} days)`);
console.table(
  [...daily].sort(([a], [b]) => Number(b) - Number(a)).map(([puzzle, c]) => {
    const finished = (c.won ?? 0) + (c.lost ?? 0) + (c.forfeit ?? 0) + (c.abandoned ?? 0);
    return {
      puzzle: `#${puzzle}`,
      date: addDays(LAUNCH_DATE, Number(puzzle) - 1),
      started: c.started ?? 0,
      won: c.won ?? 0,
      lost: c.lost ?? 0,
      forfeit: c.forfeit ?? 0,
      abandoned: c.abandoned ?? 0,
      'win %': pct(c.won, finished),
      'made par': c.par ?? 0,
      rematches: c.rematches ?? 0,
      'rematch wins': c.rematch_won ?? 0,
    };
  }),
);

console.log('Practice (UTC days)');
console.table(
  [...practice].sort(([a], [b]) => b.localeCompare(a)).map(([day, c]) => ({
    day,
    started: c.started ?? 0,
    finished: c.finished ?? 0,
    won: c.won ?? 0,
    'win %': pct(c.won, c.finished),
  })),
);
