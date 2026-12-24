import {readFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {networkInterfaces} from 'node:os';
import {join} from 'node:path';
import {parseArgs} from 'node:util';
import {addDays, LAUNCH_DATE} from '@/game/daily';

try {
  process.loadEnvFile(join(import.meta.dirname, '..', '.env.local'));
} catch {}

// --host 0.0.0.0 serves the dashboard to the local network; it has no login, so don't expose it further.
const {values} = parseArgs({
  options: {port: {type: 'string', default: '4174'}, host: {type: 'string', default: '127.0.0.1'}},
});
const port = Number(values.port);
const host = values.host;

const account = process.env.CLOUDFLARE_ACCOUNT_ID;
const token = process.env.CLOUDFLARE_ANALYTICS_TOKEN;
if (!account || !token) {
  throw new Error('Set CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_ANALYTICS_TOKEN in .env.local (see docs/deploying.md)');
}

interface Row {
  day: string;
  puzzle: number | string;
  mode: string;
  phase: string;
  outcome: string;
  platform: string;
  par: string;
  n: number | string;
}

async function queryStats(days: number) {
  // _sample_interval scales each row back up if Analytics Engine sampled it under heavy traffic.
  const sql = `
    SELECT toStartOfInterval(timestamp, INTERVAL '1' DAY) AS day, double1 AS puzzle, blob1 AS mode, blob2 AS phase,
      blob3 AS outcome, blob4 AS platform, blob6 AS par, SUM(_sample_interval) AS n
    FROM showdol_events
    WHERE timestamp > NOW() - INTERVAL '${days}' DAY
    GROUP BY day, puzzle, mode, phase, outcome, platform, par
    FORMAT JSON`;
  const res = await fetch(`https://api.cloudflare.com/client/v4/accounts/${account}/analytics_engine/sql`, {
    method: 'POST',
    headers: {Authorization: `Bearer ${token}`},
    body: sql,
  });
  if (!res.ok) throw new Error(`Analytics Engine query failed (${res.status}): ${await res.text()}`);
  const rows = ((await res.json()) as {data: Row[]}).data;
  return rows.map(r => {
    const puzzle = Number(r.puzzle);
    return {
      day: r.day.slice(0, 10),
      puzzle,
      date: puzzle ? addDays(LAUNCH_DATE, puzzle - 1) : null,
      mode: r.mode,
      phase: r.phase,
      outcome: r.outcome,
      platform: r.platform,
      par: r.par,
      n: Number(r.n),
    };
  });
}

const pagePath = join(import.meta.dirname, 'stats-dashboard.html');

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', `http://${req.headers.host}`);
  try {
    if (url.pathname === '/') {
      res.writeHead(200, {'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store'});
      res.end(await readFile(pagePath));
    } else if (url.pathname === '/api/stats') {
      const days = Number(url.searchParams.get('days') ?? 14);
      if (!Number.isInteger(days) || days < 1 || days > 90) {
        res.writeHead(400, {'Content-Type': 'application/json'});
        res.end(JSON.stringify({error: 'days must be 1-90 (Analytics Engine keeps 3 months)'}));
        return;
      }
      res.writeHead(200, {'Content-Type': 'application/json', 'Cache-Control': 'no-store'});
      res.end(JSON.stringify({days, fetchedAt: new Date().toISOString(), rows: await queryStats(days)}));
    } else {
      res.writeHead(404).end();
    }
  } catch (e) {
    res.writeHead(502, {'Content-Type': 'application/json'});
    res.end(JSON.stringify({error: e instanceof Error ? e.message : String(e)}));
  }
});

server.listen(port, host, () => {
  console.log(`Stats dashboard: http://localhost:${port}`);
  if (host === '0.0.0.0' || host === '::') {
    for (const addrs of Object.values(networkInterfaces())) {
      for (const a of addrs ?? []) {
        if (a.family === 'IPv4' && !a.internal) console.log(`  on the network: http://${a.address}:${port}`);
      }
    }
  }
});
