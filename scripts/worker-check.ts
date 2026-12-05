/**
 * Checks the Worker (src/cloudflare/worker.ts). Discord endpoint, with a throwaway key
 * pair: signed pings and commands are answered, bad signatures get 401. Puzzles: days
 * that have begun somewhere are served from KV, later days and bad paths get 404.
 * Other paths go to the site.
 *
 *   pnpm worker:check
 */
import assert from 'node:assert/strict';
import worker, {type Env} from '@/cloudflare/worker';

const keys = (await crypto.subtle.generateKey({name: 'Ed25519'}, true, ['sign', 'verify'])) as CryptoKeyPair;
const toHex = (b: ArrayBuffer) => Buffer.from(b).toString('hex');
const publicKey = toHex(await crypto.subtle.exportKey('raw', keys.publicKey));

const env: Env = {
  DISCORD_PUBLIC_KEY: publicKey,
  ASSETS: {fetch: async () => new Response('asset')},
  PUZZLES: {get: async key => `{"date":"${key}"}`},
};
const url = 'https://showdol.com/discord/interactions';

async function post(body: object, sign = true) {
  const text = JSON.stringify(body);
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = sign
    ? toHex(await crypto.subtle.sign('Ed25519', keys.privateKey, new TextEncoder().encode(timestamp + text)))
    : '00'.repeat(64);
  const res = await worker.fetch(
    new Request(url, {method: 'POST', body: text, headers: {'X-Signature-Ed25519': signature, 'X-Signature-Timestamp': timestamp}}),
    env,
  );
  return {status: res.status, json: res.ok ? await res.json() : null};
}

assert.deepEqual(await post({type: 1}), {status: 200, json: {type: 1}}, 'PING gets PONG');
assert.deepEqual(await post({type: 2, data: {name: 'showdol'}}), {status: 200, json: {type: 12}}, '/showdol launches the Activity');
assert.equal((await post({type: 1}, false)).status, 401, 'bad signature is rejected');
assert.equal((await worker.fetch(new Request(url, {method: 'POST', body: '{}'}), env)).status, 401, 'missing signature is rejected');
assert.equal((await worker.fetch(new Request(url), env)).status, 405, 'GET is not allowed');
assert.equal(await (await worker.fetch(new Request('https://showdol.com/practice'), env)).text(), 'asset', 'other paths serve the site');

console.log('discord endpoint ok');

const day = (offsetHours: number) => new Date(Date.now() + offsetHours * 3_600_000).toISOString().slice(0, 10);
const getPuzzle = (path: string, init?: RequestInit) => worker.fetch(new Request(`https://showdol.com${path}`, init), env);
const today = await getPuzzle(`/puzzles/${day(0)}.json`);
assert.equal(today.status, 200, "today's UTC puzzle is served");
assert.deepEqual(await today.json(), {date: day(0)}, 'the puzzle comes from KV');
assert.equal(today.headers.get('Content-Type'), 'application/json');
assert.equal((await getPuzzle('/puzzles/2026-11-25.json')).status, 200, 'past puzzles are served');
// Leave a minute either side of the UTC+14 boundary so the clock can't tick past it mid-check.
assert.equal((await getPuzzle(`/puzzles/${day(14 - 1 / 60)}.json`)).status, 200, 'a day that has begun in UTC+14 is served');
assert.equal((await getPuzzle(`/puzzles/${day(14 + 24 + 1 / 60)}.json`)).status, 404, 'the day after that is not');
assert.equal((await getPuzzle('/puzzles/2999-01-01.json')).status, 404, 'far-future puzzles are not served');
assert.equal((await getPuzzle('/puzzles/')).status, 404, 'no listing');
assert.equal((await getPuzzle('/puzzles/today.json')).status, 404, 'non-date names are not served');
assert.equal((await getPuzzle('/puzzles/2026-11-25.json', {method: 'POST'})).status, 405, 'POST is not allowed');
const missing: Env = {...env, PUZZLES: {get: async () => null}};
assert.equal((await worker.fetch(new Request('https://showdol.com/puzzles/2026-11-25.json'), missing)).status, 404, 'missing days get 404');
console.log('puzzle route ok');
