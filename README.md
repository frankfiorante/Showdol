<a href="https://showdol.com"><img src="app/opengraph-image.png" alt="Showdol: a cartoon kid in a backwards cap faces off against a grumpy robot. You vs. the AI. One Pokémon battle a day." width="600"></a>

A daily Pokémon battle. Each day, everyone gets the same Gen 9 Random Battle team and faces the same AI team. Damage rolls, crits and misses are rolled separately for each player. It runs entirely in the browser: no accounts, no backend, and no connection to Pokémon Showdown's servers.

See [PLAN.md](PLAN.md) for the original design and build phases, and [CONTRIBUTING.md](CONTRIBUTING.md) before opening an issue or pull request.

> **Status:** Launched. Puzzle #1 was November 25, 2026. One game a day against a heuristic AI on a mobile-first battle screen, with stats, share text, export/import, a How to play page and a practice mode. Live at [showdol.com](https://showdol.com).

## Getting started

Requires Node 24 (see `.nvmrc`) and pnpm.

```sh
pnpm install
pnpm dev          # http://localhost:3000
```

To build and serve the static site:

```sh
pnpm build        # static export to out/
pnpm start        # serves out/
```

## Scripts

| Command | What it does |
| --- | --- |
| `pnpm dev` | Next.js dev server |
| `pnpm build` | Static export to `out/` |
| `pnpm typecheck` | TypeScript check |
| `pnpm gen:puzzle` | Generates and curates puzzle files (today by default). Takes `--from YYYY-MM-DD --days N`, plus `--battles`, `--min`, `--max` and `--rerolls` for curation. `--check` verifies every existing file still regenerates to the same teams (or only the given dates). Never changes an existing day's file unless given `--force` |
| `pnpm session:check` | Plays battles through `BattleSession` with a random player, checking invariants (including that the opponent tooltip's Speed and ability estimates contain the real values) and resuming each one from a random save point. Every fourth battle uses freshly generated practice teams. Takes `--n 300` and `--print` |
| `pnpm ai:check random\|mirror\|duel` | AI harness: AI vs random bot (both sides), AI vs AI on each day's matchup, or variant weights (`--weights '{"setup":60}'`) vs the defaults with paired seeds |
| `pnpm ai:watch YYYY-MM-DD` | Prints a compact log of one AI-vs-AI battle on that day's matchup |
| `pnpm sprites:fetch` | Downloads any missing sprites for species Gen 9 Random Battle can roll into `public/sprites/gen5/` and rewrites the index (`--dry-run` lists them) |
| `pnpm hints:gen` | Rewrites `src/data/randbats-hints.json`: each species' possible abilities and Speed spread, for the opponent tooltip. Rerun after upgrading `@pkmn/randoms` |
| `pnpm icons:gen` | Renders the logo and link preview from `brand/mark.svg` and `brand/og.svg` into the favicon, Apple touch icon, home-screen icons and `app/opengraph-image.png`. Run on macOS (the preview uses system fonts) |
| `pnpm notices:gen` | Rewrites `public/third-party-licenses.txt`, the license notices for third-party code that ships to the browser (linked from `/credits`). Rerun after upgrading or adding a package the browser uses |
| `pnpm daily:check` | Unit checks for dates, puzzle numbers, the save format, the daily lock, stats, share text and export/import (runs in a time zone with daylight saving time) |
| `pnpm spike:bots` | Random bot vs random bot on a puzzle, in Node. Takes `--date`, `--n` and `--replay` |
| `pnpm spike:size` | JS bundle sizes after a build: what loads up front and what loads on demand |

## How it works

- **Daily puzzles** are generated at build time by `scripts/gen-puzzle.ts`, one JSON file per date in `public/puzzles/`. Seeds come from the date, so the same code and package versions always give the same files. Each matchup is played AI vs AI and rerolled if it's lopsided. The files are committed so a day's teams never change once published. The browser fetches only today's file.
- **The AI** (`src/ai/`) scores every legal option with `@smogon/calc` damage estimates, plus speed, status, setup, hazard, recovery and switching heuristics, and occasionally takes a close runner-up. It sees the player's full team.
- **The battle** runs in a Web Worker (`src/worker/battle.worker.ts`) that loads only when the player starts a battle. Inside it, `BattleSession` (`src/engine/session.ts`) drives the `@pkmn/sim` simulator and the opponent. It feeds only the player's side of the battle messages to an `@pkmn/client` battle, so the UI never sees information the player shouldn't have.
- **The UI** (`src/ui/`) gets a plain, serializable `BattleView` (`src/engine/view.ts`) plus formatted log lines after each choice, and sends back choices like `move 2 terastallize` or `switch 4`.
- **Practice** (`/practice`) gives both sides fresh random teams every game, with no curation. The battle worker generates them with `@pkmn/randoms`, which it imports on demand, so daily games never download the generator. The one practice game is saved under its own key, `showdol:practice:v1`, with its packed teams, seeds and input log, so it resumes like a daily game but never touches daily stats, streaks or export codes.
- **Daily lock and resume** (`src/game/`): everything is saved in localStorage under `showdol:v1`. Starting a battle saves the day's record with a fresh battle seed and AI seed, and every choice is appended to its input log. On reload, the worker replays the log on the same seed to restore the exact battle. The AI's past choices come from the log, and each new decision gets its own seed, so resuming never changes what the AI does.

## Deploying

The site is a static export: `pnpm build` writes everything to `out/`, and Cloudflare Workers serves those files as static assets (`wrangler.jsonc`). There's no Worker code, so requests are free and unlimited.

GitHub Actions does the deploying. **Test Project** (`.github/workflows/test.yml`) runs typecheck, `gen:puzzle --check`, `daily:check`, `session:check` and a build on every push and PR to main. When it passes on a push to main, **Deploy Project** (`.github/workflows/deploy.yml`) builds that same commit and runs `wrangler deploy`. Deploy can also be started by hand from the Actions tab. It needs two repo secrets:

- `CLOUDFLARE_API_TOKEN`: a token made from the "Edit Cloudflare Workers" template
- `CLOUDFLARE_ACCOUNT_ID`: from the Cloudflare dashboard

To check the config locally without deploying, run `pnpm build && npx wrangler@4.168.0 deploy --dry-run`.

Puzzle files run through 2027-11-24. Before then, generate the next batch (`pnpm gen:puzzle --from 2027-11-25 --days 365`). Existing days are kept, and new ones are curated. `LAUNCH_DATE` in `src/game/daily.ts` (2026-11-25) sets puzzle #1 and must never change.

## Project layout

```text
app/                 Next.js pages: home + battle (/), /practice, /stats, /how-to-play, /credits
src/ai/              Heuristic AI and the sim-to-damage-calc bridge
src/engine/          Battle session, battle runner, view types, random bot, puzzle types (runs in Node and the worker)
src/game/            Dates and puzzle numbers, saved data, daily lock rules, stats, share text, export/import, the practice save
src/worker/          The battle Web Worker and its message types
src/ui/              React battle screen, worker hook, formatting helpers
scripts/             Puzzle generation and curation, test and AI harnesses, bundle measurement
public/puzzles/      Generated daily puzzle files
public/sprites/gen5/ Self-hosted Pokémon sprites and their species index
brand/               Logo and link preview sources (SVG)
```

## Dependencies and licensing

Showdol's own code is MIT-licensed (see [LICENSE](LICENSE)). The license doesn't cover the sprites or any Pokémon names, artwork or trademarks.

The simulator and battle libraries (`@pkmn/sim`, `@pkmn/randoms`, `@pkmn/client`, `@pkmn/protocol`, `@pkmn/view`, `@pkmn/data`) and `@smogon/calc` are MIT-licensed. The battle UI is written from scratch, with no code from Pokémon Showdown's AGPL-licensed client.

`@pkmn/sim` and `@pkmn/randoms` are pinned to exact versions because upgrading them changes the teams generated from the same seed. Upgrade them only between batches of generated days.

Sprites are the Gen 5-style sprites used by Pokémon Showdown, including the Smogon Sprite Project's sprites for later Pokémon, self-hosted with credit (see `/credits`). No sprite set licenses the images themselves, since the art belongs to Nintendo/Game Freak/The Pokémon Company.

Showdol is a non-commercial fan project. Pokémon and its names are trademarks of Nintendo, Game Freak and The Pokémon Company.
