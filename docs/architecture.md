# How Showdol works

Showdol is a static Next.js site. Everything happens in the browser. The only server code is a small Cloudflare Worker that answers Discord's `/showdol` command, serves each day's puzzle once that day begins and counts anonymous game events (see [Deploying](deploying.md)).

## The pieces

- **Daily puzzles** are generated ahead of time by `scripts/gen-puzzle.ts`, one JSON file per date. Seeds come from the date and a secret, so the same code, package versions and secret always give the same files, and nobody can generate future days without the secret. Each matchup is played AI vs AI and rerolled if it's lopsided. The files are stored in Workers KV so a day's teams never change once published. The browser fetches only today's file, and the Worker won't serve a day before it begins.
- **The AI** (`src/ai/`) scores every legal option with `@smogon/calc` damage estimates, plus speed, status, setup, hazard, recovery and switching heuristics, and occasionally takes a close runner-up. It sees only what a player would: it follows the battle from its own side of the log and fills in what hasn't been revealed with the likeliest Random Battle set (`src/data/randbats-sets.json`).
- **The battle** runs in a Web Worker (`src/worker/battle.worker.ts`) that loads only when the player starts a battle. Inside it, `BattleSession` (`src/engine/session.ts`) drives the `@pkmn/sim` simulator and the opponent. It feeds only the player's side of the battle messages to an `@pkmn/client` battle, so the UI never sees information the player shouldn't have. A second client reads the AI's side, as the AI's own `Sight` does, to show which of the player's Pokémon, moves, items and abilities the AI has seen.
- **The UI** (`src/ui/`) gets a plain, serializable `BattleView` (`src/engine/view.ts`) plus formatted log lines after each choice, and sends back choices like `move 2 terastallize` or `switch 4`.
- **Practice** (`/practice`) gives both sides fresh random teams every game, with no curation. The battle worker generates them with `@pkmn/randoms`, which it imports on demand, so daily games never download the generator. The one practice game is saved under its own key, `showdol:practice:v1`, with its packed teams, seeds and input log, so it resumes like a daily game but never touches daily stats, streaks or export codes.
- **Daily lock and resume** (`src/game/`): everything is saved in localStorage under `showdol:v1`. Starting a battle saves the day's record with a fresh battle seed and AI seed, and every choice is appended to its input log. On reload, the worker replays the log on the same seed to restore the exact battle. The AI's past choices come from the log, and each new decision gets its own seed, so resuming never changes what the AI does.
- **Discord** (`src/ui/DiscordActivity.tsx`, `src/cloudflare/worker.ts`): `/showdol` in a Discord server opens the site as an Activity. The page does Discord's SDK handshake only when it's served from `discordsays.com`, so the SDK is never downloaded anywhere else.

## Project layout

```text
app/                 Next.js pages: home + battle (/), /practice, /stats, /how-to-play, /credits
src/ai/              Heuristic AI and the sim-to-damage-calc bridge
src/engine/          Battle session, battle runner, view types, random bot, puzzle types (runs in Node and the worker)
src/game/            Dates and puzzle numbers, saved data, daily lock rules, stats, share text, export/import, the practice save, game events
src/worker/          The battle Web Worker and its message types
src/ui/              React battle screen, worker hook, formatting helpers
src/cloudflare/      The Cloudflare Worker: Discord's /showdol command, date-gated puzzles and game counts
scripts/             Puzzle generation and curation, test and AI harnesses, bundle measurement
public/puzzles/      Local copy of the daily puzzle files (git ignores it; served from KV)
public/sprites/gen5/ Self-hosted Pokémon sprites and their species index
brand/               Logo and link preview sources (SVG)
docs/                These docs and the README screenshots
```

For the original design and the reasoning behind it, see the [build plan](plan.md).
