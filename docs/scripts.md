# Scripts

Run with `pnpm <script>`. CI runs `typecheck`, `gen:puzzle --check`, `daily:check`, `session:check`, `discord:check` and `build` on every push and pull request.

## Develop and build

| Command | What it does |
| --- | --- |
| `pnpm dev` | Next.js dev server at http://localhost:3000 |
| `pnpm build` | Static export to `out/` |
| `pnpm start` | Serves `out/` |
| `pnpm typecheck` | TypeScript check |

## Checks

| Command | What it does |
| --- | --- |
| `pnpm daily:check` | Unit checks for dates, puzzle numbers, the save format, the daily lock, stats, share text and export/import (runs in a time zone with daylight saving time) |
| `pnpm session:check` | Plays battles through `BattleSession` with a random player, checking invariants (including that the opponent tooltip's Speed and ability estimates contain the real values) and resuming each one from a random save point. Every fourth battle uses freshly generated practice teams. Takes `--n 300` and `--print` |
| `pnpm discord:check` | Checks the Worker's Discord endpoint with a throwaway key pair: signed pings and commands are answered, bad signatures get 401, and other paths go to the site |

## Puzzles and the AI

| Command | What it does |
| --- | --- |
| `pnpm gen:puzzle` | Generates and curates puzzle files (today by default). Takes `--from YYYY-MM-DD --days N`, plus `--battles`, `--min`, `--max` and `--rerolls` for curation. `--check` verifies every existing file still regenerates to the same teams (or only the given dates). Never changes an existing day's file unless given `--force` |
| `pnpm ai:check random\|mirror\|duel` | AI harness: AI vs random bot (both sides), AI vs AI on each day's matchup, or variant weights (`--weights '{"setup":60}'`) vs the defaults with paired seeds |
| `pnpm ai:watch YYYY-MM-DD` | Prints a compact log of one AI-vs-AI battle on that day's matchup |
| `pnpm spike:bots` | Random bot vs random bot on a puzzle, in Node. Takes `--date`, `--n` and `--replay` |

## Generated assets

| Command | What it does |
| --- | --- |
| `pnpm sprites:fetch` | Downloads any missing sprites for species Gen 9 Random Battle can roll into `public/sprites/gen5/` and rewrites the index (`--dry-run` lists them) |
| `pnpm hints:gen` | Rewrites `src/data/randbats-hints.json`: each species' possible abilities and Speed spread, for the opponent tooltip. Rerun after upgrading `@pkmn/randoms` |
| `pnpm icons:gen` | Renders the logo and link preview from `brand/mark.svg` and `brand/og.svg` into the favicon, Apple touch icon, home-screen icons and `app/opengraph-image.png` |
| `pnpm notices:gen` | Rewrites `public/third-party-licenses.txt`, the license notices for third-party code that ships to the browser (linked from `/credits`). Rerun after upgrading or adding a package the browser uses |
| `pnpm spike:size` | JS bundle sizes after a build: what loads up front and what loads on demand |
