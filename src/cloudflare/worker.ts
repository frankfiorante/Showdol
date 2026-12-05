/**
 * Cloudflare Worker in front of the static site (wrangler.jsonc). It handles two paths:
 * - /discord/interactions, Discord's Interactions Endpoint URL: running /showdol in
 *   Discord posts here, and the reply tells Discord to open Showdol as an Activity.
 * - /puzzles/YYYY-MM-DD.json, served from Workers KV only once that date has begun
 *   somewhere on Earth, so future days can't be peeked at.
 * Every other request goes straight to the files in out/.
 */

export interface Env {
  ASSETS: {fetch(request: Request): Promise<Response>};
  /** The app's Public Key from the Discord Developer Portal (General Information). */
  DISCORD_PUBLIC_KEY: string;
  PUZZLES: {get(key: string): Promise<string | null>};
}

// Not exported: Workers treats named value exports as entrypoints.
const INTERACTIONS_PATH = '/discord/interactions';
const PUZZLE_PATH = /^\/puzzles\/(\d{4}-\d{2}-\d{2})\.json$/;
/** UTC+14 (Kiribati) is the first time zone to reach each date. */
const EARLIEST_OFFSET_MS = 14 * 3_600_000;

// https://discord.com/developers/docs/interactions/receiving-and-responding
const PING = 1;
const APPLICATION_COMMAND = 2;
const PONG = 1;
const LAUNCH_ACTIVITY = 12;

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const {pathname} = new URL(request.url);
    if (pathname === INTERACTIONS_PATH) return interactions(request, env);
    if (pathname.startsWith('/puzzles/')) return puzzle(request, env, pathname);
    return env.ASSETS.fetch(request);
  },
};

function latestDate(now = Date.now()) {
  return new Date(now + EARLIEST_OFFSET_MS).toISOString().slice(0, 10);
}

async function puzzle(request: Request, env: Env, pathname: string): Promise<Response> {
  if (request.method !== 'GET' && request.method !== 'HEAD') return new Response('Method not allowed', {status: 405});
  const date = PUZZLE_PATH.exec(pathname)?.[1];
  const body = date && date <= latestDate() ? await env.PUZZLES.get(date) : null;
  if (body === null) return new Response('Not found', {status: 404, headers: {'Cache-Control': 'no-store'}});
  return new Response(request.method === 'HEAD' ? null : body, {
    headers: {'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=86400'},
  });
}

async function interactions(request: Request, env: Env): Promise<Response> {
  if (request.method !== 'POST') return new Response('Method not allowed', {status: 405});
  const body = await request.text();
  const signature = request.headers.get('X-Signature-Ed25519');
  const timestamp = request.headers.get('X-Signature-Timestamp');
  // Discord checks that unsigned or badly signed requests get a 401 before it accepts the URL.
  if (!signature || !timestamp || !(await verify(env.DISCORD_PUBLIC_KEY, signature, timestamp + body))) {
    return new Response('Bad signature', {status: 401});
  }
  const interaction = JSON.parse(body) as {type: number};
  if (interaction.type === PING) return Response.json({type: PONG});
  if (interaction.type === APPLICATION_COMMAND) return Response.json({type: LAUNCH_ACTIVITY});
  return new Response('Unsupported interaction', {status: 400});
}

async function verify(publicKey: string, signature: string, message: string) {
  try {
    const key = await crypto.subtle.importKey('raw', hex(publicKey), {name: 'Ed25519'}, false, ['verify']);
    return await crypto.subtle.verify('Ed25519', key, hex(signature), new TextEncoder().encode(message));
  } catch {
    return false;
  }
}

function hex(s: string) {
  if (!/^(?:[0-9a-f]{2})+$/i.test(s)) throw new Error('not hex');
  return Uint8Array.from(s.match(/../g)!, b => parseInt(b, 16));
}
