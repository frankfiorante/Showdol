import assert from 'node:assert/strict';
import worker, {type Env} from '@/cloudflare/worker';
import type {DataPoint} from '@/game/events';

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

const points: DataPoint[] = [];
const counted: Env = {...env, EVENTS: {writeDataPoint: p => void points.push(p)}};
const sendEvent = (body: unknown, origin: string | null = 'https://showdol.com', method = 'POST') =>
  worker.fetch(
    new Request('https://showdol.com/events', {
      method,
      ...(method === 'POST' && {body: typeof body === 'string' ? body : JSON.stringify(body)}),
      headers: origin ? {Origin: origin} : {},
    }),
    counted,
  );
const finish = {mode: 'daily', phase: 'finish', platform: 'web', game: '0123456789abcdef', puzzle: 15, outcome: 'won', turns: 21, left: 3, par: 'beat'};
assert.equal((await sendEvent(finish)).status, 204, 'a valid event is accepted');
assert.deepEqual(points.pop(), {
  indexes: ['daily'],
  blobs: ['daily', 'finish', 'won', 'web', '0123456789abcdef', 'beat'],
  doubles: [15, 21, 3, 0],
}, 'the event is written in schema order');
assert.equal((await sendEvent({mode: 'practice', phase: 'start', platform: 'discord', game: 'ffffffffffffffff'}, 'https://123.discordsays.com')).status, 204, 'Discord is accepted');
assert.deepEqual(points.pop()?.blobs, ['practice', 'start', '', 'discord', 'ffffffffffffffff', ''], 'missing fields are blank');
const extra = {...finish, turns: -1, left: 9, ip: '1.2.3.4'};
assert.equal((await sendEvent(extra)).status, 204, 'bad optional fields are dropped, not fatal');
assert.deepEqual(points.pop()?.doubles, [15, 0, 0, 0], 'out-of-range numbers are dropped');
assert.equal((await sendEvent({...finish, mode: 'ranked'})).status, 400, 'unknown modes are rejected');
assert.equal((await sendEvent({...finish, game: 'player@example.com'})).status, 400, 'game must be a hash');
assert.equal((await sendEvent('not json')).status, 400, 'bad JSON is rejected');
assert.equal((await sendEvent({...finish, pad: 'x'.repeat(600)})).status, 413, 'oversized bodies are rejected');
assert.equal((await sendEvent(finish, 'https://evil.example')).status, 403, 'other sites are rejected');
assert.equal((await sendEvent(finish, null)).status, 403, 'requests without an Origin are rejected');
assert.equal((await sendEvent(finish, 'https://showdol.com', 'GET')).status, 405, 'GET is not allowed');
assert.equal(points.length, 0, 'rejected events are not written');
assert.equal((await worker.fetch(new Request('https://showdol.com/events', {method: 'POST', body: JSON.stringify(finish), headers: {Origin: 'https://showdol.com'}}), env)).status, 204, 'works without the binding');
console.log('events route ok');
