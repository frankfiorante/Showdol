# Deploying

The site is a static export: `pnpm build` writes everything to `out/`, and Cloudflare Workers serves those files as static assets (`wrangler.jsonc`). Requests for files never run code. The only Worker code (`src/cloudflare/worker.ts`) runs for `/discord/*`, where it answers Discord's `/showdol` command, for `/puzzles/*`, where it serves daily puzzles from KV, and for `/events`, where it counts games.

## GitHub Actions

- **Test Project** (`.github/workflows/test.yml`) runs typecheck, `daily:check`, `session:check`, `worker:check` and a build on every push and PR to main.
- **Deploy Project** (`.github/workflows/deploy.yml`) runs when Test Project passes on a push to main. It builds that same commit and runs `wrangler deploy`. It can also be started by hand from the Actions tab.

Deploy needs two repo secrets:

- `CLOUDFLARE_API_TOKEN`: a token made from the "Edit Cloudflare Workers" template (it includes Workers KV, which the deploy needs to bind the `PUZZLES` namespace)
- `CLOUDFLARE_ACCOUNT_ID`: from the Cloudflare dashboard

To check the config locally without deploying, run `pnpm build && npx wrangler@4.168.0 deploy --dry-run`.

## Discord

Discord's Interactions Endpoint URL points at `https://showdol.com/discord/interactions`. The Worker checks each request's signature against `DISCORD_PUBLIC_KEY` in `wrangler.jsonc`. That's the app's public key from the Discord Developer Portal, so it isn't a secret. `pnpm worker:check` tests the endpoint locally.

Anyone can add the app to a server with the [install link](https://discord.com/oauth2/authorize?client_id=1576779251632308234).

## Puzzles

Puzzle files live in the `PUZZLES` Workers KV namespace (bound in `wrangler.jsonc`), not in the repo. The Worker serves `/puzzles/YYYY-MM-DD.json` only once that date has begun in UTC+14, the first time zone to reach it, so nobody can fetch days ahead. Locally they're in `public/puzzles/`, which git ignores. `pnpm dev` serves them from there with no date check.

Days through 2026-12-10 (`LEGACY_LAST_DAY` in `scripts/gen-puzzle.ts`) keep their original seeds, which only hash the date. Their files were public in the repo before the move. Later days mix in `SHOWDOL_PUZZLE_SECRET`, so their teams can't be regenerated from the code. The secret is in `.env.local`, which git ignores. Keep a copy in a password manager. Without it you can still serve and pull the files in KV, but you can't `--check` days after the cutoff or regenerate one if KV loses it.

On a new machine, log in to Wrangler (`npx wrangler@4.168.0 login`), put the secret in `.env.local` and run `pnpm puzzles:pull`.

## Game counts

The browser sends an anonymous event to `/events` when a daily game, rematch or practice game starts and when it ends (`src/game/track.ts`; nothing is sent from `pnpm dev`). The Worker checks it against the schema in `src/game/events.ts` and writes it to the `showdol_events` dataset in Workers Analytics Engine, bound as `EVENTS` in `wrangler.jsonc`. Events carry no IP or player ID. `game` is a hash of that battle's random seed, so a start can be matched to its finish. Analytics Engine keeps data for 3 months.

`pnpm stats:daily` serves a dashboard at http://localhost:4174 with starts, wins, losses, forfeits, abandons, par and rematches per puzzle, and practice games per UTC day, over 7 to 90 days and filterable by platform. The token stays in the local server; the page only talks to it. Takes `--port N`, and `--host 0.0.0.0` to serve it to the local network (it has no login). It needs two values in `.env.local`:

- `CLOUDFLARE_ACCOUNT_ID`: from the Cloudflare dashboard
- `CLOUDFLARE_ANALYTICS_TOKEN`: a token with the **Account Analytics: Read** permission

For other questions, query the [SQL API](https://developers.cloudflare.com/analytics/analytics-engine/sql-api/) directly. The columns are listed in `toDataPoint` in `src/game/events.ts`.

## Yearly puzzle refill

Puzzle files run through **2027-11-24**. Before then, generate the next batch, check it, and upload it:

```sh
pnpm puzzles:pull                                  # if public/puzzles/ isn't up to date
pnpm gen:puzzle --from 2027-11-25 --days 365
pnpm gen:puzzle --check
pnpm puzzles:upload
```

Existing days are kept, and new ones are curated. KV's free plan allows 1,000 writes a day, and the upload only sends days KV doesn't have yet.

## After changing the AI

Par and curation come from AI-vs-AI games, so they go stale when the AI changes. Replay every day, reroll the days that are no longer balanced, and replace them in KV:

```sh
pnpm gen:puzzle --dates <every day in public/puzzles/> --repar
pnpm gen:puzzle --dates <the lopsided future days> --force
pnpm puzzles:upload --replace
```

A day never changes once it has begun somewhere on Earth. `--replace` only overwrites days that start more than an hour from now in UTC+14, and only those whose file changed; earlier days stay as they are in KV, even if the local copy differs.

`LAUNCH_DATE` in `src/game/daily.ts` (2026-11-25) sets puzzle #1 and must never change. `@pkmn/sim` and `@pkmn/randoms` are pinned to exact versions because upgrading them changes the teams generated from the same seed. Upgrade them only between batches of generated days. Each file records the versions that made it. `gen:puzzle --check` fails only when a file made with the installed versions would change, and reports how many older files would, so run it after an upgrade to see whether teams changed. The 0.11.0 days can't all be rebuilt since the move to 0.11.3, but KV keeps their teams.
