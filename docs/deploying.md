# Deploying

The site is a static export: `pnpm build` writes everything to `out/`, and Cloudflare Workers serves those files as static assets (`wrangler.jsonc`). Requests for files never run code. The only Worker code (`src/cloudflare/worker.ts`) runs for `/discord/*`, where it answers Discord's `/showdol` command.

## GitHub Actions

- **Test Project** (`.github/workflows/test.yml`) runs typecheck, `gen:puzzle --check`, `daily:check`, `session:check`, `discord:check` and a build on every push and PR to main.
- **Deploy Project** (`.github/workflows/deploy.yml`) runs when Test Project passes on a push to main. It builds that same commit and runs `wrangler deploy`. It can also be started by hand from the Actions tab.

Deploy needs two repo secrets:

- `CLOUDFLARE_API_TOKEN`: a token made from the "Edit Cloudflare Workers" template
- `CLOUDFLARE_ACCOUNT_ID`: from the Cloudflare dashboard

To check the config locally without deploying, run `pnpm build && npx wrangler@4.168.0 deploy --dry-run`.

## Discord

Discord's Interactions Endpoint URL points at `https://showdol.com/discord/interactions`. The Worker checks each request's signature against `DISCORD_PUBLIC_KEY` in `wrangler.jsonc`. That's the app's public key from the Discord Developer Portal, so it isn't a secret. `pnpm discord:check` tests the endpoint locally.

Anyone can add the app to a server with the [install link](https://discord.com/oauth2/authorize?client_id=1576779251632308234).

## Yearly puzzle refill

Puzzle files run through **2027-11-24**. Before then, generate the next batch:

```sh
pnpm gen:puzzle --from 2027-11-25 --days 365
```

Existing days are kept, and new ones are curated.

`LAUNCH_DATE` in `src/game/daily.ts` (2026-11-25) sets puzzle #1 and must never change. `@pkmn/sim` and `@pkmn/randoms` are pinned to exact versions because upgrading them changes the teams generated from the same seed. Upgrade them only between batches of generated days.
