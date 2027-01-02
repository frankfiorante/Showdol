# Scripts

Run with `pnpm <script>`. CI runs `typecheck`, `daily:check`, `session:check`, `worker:check` and `build` on every push and pull request.

## Develop and build

| Command | What it does |
| --- | --- |
| `pnpm dev` | Next.js dev server at http://localhost:3000 |
| `pnpm build` | Static export to `out/` |
| `pnpm start` | Serves `out/` |
| `pnpm serve:lan` | Builds, then serves `out/` on port 4173 to the local network, for testing on a phone at `http://<this computer's IP>:4173` |
| `pnpm typecheck` | TypeScript check |

## Checks

| Command | What it does |
| --- | --- |
| `pnpm daily:check` | Unit checks for dates, puzzle numbers, the save format, the daily lock, stats, share text and export/import (runs in a time zone with daylight saving time) |
| `pnpm session:check` | Plays battles through `BattleSession` with a random player, checking invariants (including that the opponent's shown types match the real ones and its tooltip's Speed and ability estimates contain the real values), checking what the AI has seen of the player's team in scripted Zoroark and Ditto battles, and resuming each one from a random save point. Uses the puzzles in `public/puzzles/`, with every fourth battle on freshly generated practice teams. Without that folder (as in CI) every battle uses practice teams. Takes `--n 300`, `--print` and `--verbose` (lists each scripted scenario as it passes) |
| `pnpm worker:check` | Checks the Worker. Discord endpoint, with a throwaway key pair: signed pings and commands are answered, bad signatures get 401. Puzzles: days that have begun somewhere on Earth are served, later days get 404. Events: valid ones are written in schema order, and bad or cross-site ones are rejected. Other paths go to the site |

## Game counts

| Command | What it does |
| --- | --- |
| `pnpm stats:daily` | Serves a local dashboard of game counts from Analytics Engine at http://localhost:4174: starts, wins, losses, forfeits, abandons, par and rematches per puzzle, and practice games per UTC day, over 7 to 90 days and filterable by platform. Takes `--port N`, and `--host 0.0.0.0` to serve it to the local network (it has no login). Needs `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_ANALYTICS_TOKEN` (see [Deploying](deploying.md#game-counts)) |

## Puzzles and the AI

| Command | What it does |
| --- | --- |
| `pnpm gen:puzzle` | Generates and curates puzzle files into `public/puzzles/` (today by default). Takes `--from YYYY-MM-DD --days N`, plus `--battles`, `--min`, `--max` and `--rerolls` for curation. `--check` regenerates every existing file (or only the given dates) and fails if one made with the installed `@pkmn/sim` and `@pkmn/randoms` would change; files made with other versions only report how many would change. Never changes an existing day's file unless given `--force`, or `--repar` to replay every existing day with the current AI and rewrite its curation wins and par (same seeds, same teams). Days after 2026-12-10 need `SHOWDOL_PUZZLE_SECRET` (see [Deploying](deploying.md)). Curation plays each matchup `--battles` times AI vs AI (default 100) and rerolls the day, up to `--rerolls` times (default 8), while the player's side wins outside `--min`..`--max` (default 0.2..0.8); if none fit, the most balanced attempt is kept. Uses all CPU cores; `--jobs K` limits it |
| `pnpm puzzles:upload` | Uploads days in `public/puzzles/` that aren't in the `PUZZLES` KV namespace yet. Never overwrites a day already there, unless given `--replace`: then it also replaces changed days that haven't begun anywhere on Earth (see [Deploying](deploying.md#after-changing-the-ai)) |
| `pnpm puzzles:pull` | Downloads days from KV that are missing from `public/puzzles/` |
| `pnpm ai:check random\|mirror\|duel` | AI harness: AI vs random bot (both sides), AI vs AI on each day's matchup, or variant weights (`--weights '{"setup":60}'`) vs the defaults with paired seeds. Takes `--n`, `--days`, `--from YYYY-MM-DD` and `--jobs K` |
| `pnpm ai:watch YYYY-MM-DD [seedLabel]` | Prints a compact log of one AI-vs-AI battle on that day's matchup |
| `pnpm spike:bots` | Random bot vs random bot on a puzzle, in Node. Takes `--date`, `--n` and `--replay` |

## Generated assets

| Command | What it does |
| --- | --- |
| `pnpm sprites:fetch` | Downloads any missing sprites for species Gen 9 Random Battle can roll into `public/sprites/gen5/` and rewrites the index (`--dry-run` lists them) |
| `pnpm sets:gen` | Rewrites `src/data/randbats-sets.json`: every Gen 9 Random Battle set, sampled from the generator in the situations its generated teams put each species in, with how often each comes up as a lead and not, plus each species' level and movepool, which the AI uses to guess what it hasn't seen of the player's Pokémon. Movepools only grow: each keeps the moves the file already had, since older puzzles keep their teams and the AI mustn't take a real Pokémon's since-dropped move for a disguised Zoroark's. Rerun after upgrading `@pkmn/randoms` |
| `pnpm hints:gen` | Rewrites `src/data/randbats-hints.json`: the species whose Random Battle sets can have the 0-Speed spread of Trick Room and Gyro Ball sets, for the opponent tooltip's Speed. Rerun after upgrading `@pkmn/randoms` |
| `pnpm icons:gen` | Renders the logo and link preview from `brand/mark.svg` and `brand/og.svg` into the favicon, Apple touch icon, home-screen icons and `app/opengraph-image.png` |
| `pnpm notices:gen` | Rewrites `public/third-party-licenses.txt`, the license notices for third-party code that ships to the browser (linked from `/credits`). Rerun after upgrading or adding a package the browser uses. To see what ships, build once with `productionBrowserSourceMaps: true` in `next.config.ts` and list the `node_modules` paths in the `.map` files' `sources` |
| `pnpm spike:size` | JS bundle sizes after a build: what loads up front and what loads on demand |
