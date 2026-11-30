/**
 * Checks the Worker's Discord endpoint (src/cloudflare/worker.ts) with a throwaway key pair:
 * signed pings and commands are answered, bad signatures get 401, other paths go to the site.
 *
 *   pnpm discord:check
 */
import assert from 'node:assert/strict';
import worker, {type Env} from '@/cloudflare/worker';

const keys = (await crypto.subtle.generateKey({name: 'Ed25519'}, true, ['sign', 'verify'])) as CryptoKeyPair;
const toHex = (b: ArrayBuffer) => Buffer.from(b).toString('hex');
const publicKey = toHex(await crypto.subtle.exportKey('raw', keys.publicKey));

const env: Env = {
  DISCORD_PUBLIC_KEY: publicKey,
  ASSETS: {fetch: async () => new Response('asset')},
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
