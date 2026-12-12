# Move animations: build plan

_Written Dec 12, 2026. Phase 1 and Phase 2 done Dec 12, 2026; Phase 3 not started._

Goal: play each turn back step by step, with small Showdown-like animations for moves. The attacker lunges or fires a type-colored orb, the target gets hit, HP drains in order, and switches and faints happen at the right moment. This plan is written for agents starting with no context, so each phase lists what to read, what to build and how to check it.

## Ground rules (read first)

- **No Pokémon Showdown client code or assets.** The client is AGPL and Showdol is MIT ([licensing.md](licensing.md)). Don't copy, port or closely paraphrase `battle-animations.ts`, and don't use Showdown's `fx/` images. Every effect is written from scratch in CSS, SVG or the Web Animations API.
- Follow `CLAUDE.md`: no comments unless the *why* is non-obvious, and never more than two lines.
- Import `src/` modules as `@/...`, never with `../` paths.
- Write "form"/"forms", never "forme" (except `@pkmn` API names like `otherFormes`).
- **Safari 15 (iOS 15, iPhone 7) is the oldest target.** Don't use CSS `color-mix()`; compute colors with `mix()` in `src/ui/format.ts`. Animate only `transform`/`translate`/`scale`/`opacity`. `Element.animate()` is fine.
- **Respect `prefers-reduced-motion`.** With reduced motion on, a turn shows its final state at once with no playback. Note that the test iPhone has Reduce Motion turned on.
- **Leave the battle logic alone.** The text log, the input log and the results must come out byte-for-byte the same. `pnpm session:check` proves this.
- **Git:** commit to `main` only after the user approves, using short commit messages with no AI attribution lines. **Never push**: pushing deploys showdol.com.
- Next.js here is newer than your training data. Read `AGENTS.md` before touching Next-specific code (you probably won't need to).

## How it works today

- `src/engine/session.ts`, `BattleSession.feedClient()`, reads the sim's output for the player's channel one protocol line at a time. It feeds each line to the `@pkmn/view` `LogFormatter` (text) and to the `@pkmn/client` battle (state).
- `advance()` returns `{view, log}`. `view()` builds the **end-of-turn** `BattleView`. The player's side comes from the sim, not the client (see the comment in `feedClient`).
- `src/worker/battle.worker.ts` posts `{type: 'step', view, log, inputLog}`. The message types live in `src/worker/protocol.ts`.
- `src/ui/useBattle.ts` stores `view`, `log` and `latest` (the last step's lines). A resumed game's first step carries the whole log, and `lastTurn()` trims it down to the last turn.
- `src/ui/BattleScreen.tsx`:
  - `Stage` draws both sprites.
  - `InfoBox`/`ActiveDetails` draw the HP bars, status and boosts.
  - `LastTurn` reveals the turn's text 120ms per line.
  - `Controls` is disabled while `pending`.
- `src/ui/Sprite.tsx` already has:
  - a hit flash when the `hp` prop drops
  - `enter-foe`/`enter-me` slide-ins (the sprite is keyed by Pokémon, so a switch remounts it)
  - `fainted` styling, the substitute and the Tera sheen
- The CSS is in `app/globals.css` (sprite keyframes around line 129, reduced-motion blocks around lines 498 and 648).
- `Home.tsx` (daily) and `Practice.tsx` both use `useBattle` and render `BattleScreen`.

The problem: the screen jumps straight to the end-of-turn state, so there's nothing to play animations against.

## Design

### Turn events (engine)

While `feedClient` walks a turn's protocol lines, it also builds a list of `TurnEvent`s, which `StepResult` returns as `events`. Each event that matters for display records:

- `kind`: `'move' | 'damage' | 'heal' | 'switch' | 'faint' | 'status' | 'boost' | 'miss' | 'crit' | 'supereffective' | 'resisted' | 'immune' | 'tera' | 'sub' | 'other'`
- `side`: `'me' | 'foe'` (whose Pokémon it's about). For `move`, add `target` (when there is one), `move` (name), `type` (after Tera and similar changes; reuse `moveTyping` in `src/engine/move-type.ts` if that helps), `category`, and whether the protocol marked it `[still]`, `[miss]` or `[notarget]`.
- `frame`: a small snapshot of both active Pokémon **after** this line, read from the client: `{name, species (the disguise if Illusion is up), hp, maxhp, status, fainted, substitute, terastallized, boosts}` per side. The foe's HP is a percentage, as in `view.ts`.
- `logEnd`: how many formatted log lines exist after this event. Playback uses it to reveal `LastTurn` lines in sync. The formatter's output is joined and split on `\n` at the end of `feedClient`, so count the same way.

Store frames only on events that change something on screen, to keep messages small. Formatting the text stays exactly as it is.

**Invariant check.** The last event's frame must match the final `view` (active species, HP, fainted, status) for both sides. Add this assertion to `scripts/session-check.ts`. It catches Illusion, Transform and form-change mistakes in the snapshots, because the final `view` takes the player's side from the sim.

### Playback (UI)

- Pass `events` through the worker `step` message and into `useBattle` state (`latestEvents`, empty for a resumed game's first step, just as `lastTurn` trims the log).
- Add a `usePlayback(events, view)` hook in `src/ui/usePlayback.ts`. It walks the events on timers and exposes:
  - `frame`: the current snapshot, or `null` when playback is idle and the screen should show `view`
  - `cue`: the animation currently playing
  - `revealed`: how many `LastTurn` lines to show
  - `playing` and `skip()`
- Timing per event: about 500ms for `move`, 350ms for `damage` (to animate the HP bar), 400ms for `faint`/`switch`, and 0ms for the rest (bundle them with the previous step). A whole turn should usually play in under 3s.
- **What renders from what:**
  - `Stage`, `InfoBox`/`ActiveDetails` and the HP bars render from `frame` while playing, and from `view` when idle.
  - The roster, `FieldBar`, side conditions and `Controls` always use `view`.
- `Controls` is disabled while `playing`. Tapping the stage or the `LastTurn` area calls `skip()`. Reduced motion, or a step with no events, skips playback.
- `LastTurn` shows lines up to `revealed` instead of its CSS stagger delay while playing, and keeps the stagger when not playing.
- When the battle ends, show `ResultPanel` only after playback finishes.

### Effects (UI)

These are generic, Showdown fallback-style effects, driven by `cue`, in a new `src/ui/MoveFx.tsx` with its CSS in `globals.css`.

- **Physical:** the attacker lunges about 20px toward the target and back. An impact burst (an SVG starburst in the type color) appears on the target.
- **Special:** an orb in the type's color travels from the attacker to the target, then the impact burst plays.
- **Status:**
  - aimed at itself or its side: a ring or glow pulses on the user
  - aimed at the foe: a few sparkles land on the target
- **Modifiers:**
  - `crit`: a brief white flash on the target
  - `supereffective`: a short stage shake
  - `resisted`: a smaller burst
  - `immune`/`miss`: no burst, and the target sidesteps
- **Faint:** the sprite drops down and fades. **Switch-out:** the sprite slides back and fades. The current enter animations cover switching in.
- **HP:** the HP bar width transitions over the `damage` step (around 300ms). The existing `hit` flash on the sprite keeps working, because `hp` now changes during the turn.
- Take colors from `TYPE_COLORS` in `src/ui/format.ts`. Position the orb with the two sprites' bounding boxes measured on the stage, since the layout changes with phone width.

## Phases

Each phase ends with typecheck, the checks and a Chrome test, then a pause for the user's approval and a commit. Within a phase, the tasks marked (parallel) can go to separate agents once the shared types are in.

### Phase 1: turn events and playback (done)

1. **Types.** Add `TurnEvent` and `Frame` to `src/engine/view.ts`, and `events` to `StepResult` and to the worker's `step` message. Do this first, since every other task depends on it.
2. **Engine** (parallel with 3). Build the events in `feedClient`, then add the frame-vs-view invariant and an event-count sanity check to `scripts/session-check.ts`. Done when `pnpm session:check` passes over all its battles and the text log is unchanged.
3. **Playback hook** (parallel with 2). `usePlayback` with its timings, skip and reduced-motion handling. Wire it into `useBattle`, `BattleScreen`, `Stage`, `InfoBox`, `LastTurn` and `Controls` as described above. For now the cues show nothing; only the order of state changes is visible.
4. **Done when:**
   - In Chrome, on a turn where the foe moves first and the player's Pokémon faints, the foe's HP and then the player's HP drop in order, the faint happens, and the switch prompt appears afterwards.
   - Tapping skips to the end of the turn.
   - Resuming a saved game doesn't replay anything.
   - Reduced motion (emulate it in DevTools) shows the final state at once.

**How it differs from the plan above:**

- Heals also take 350ms, so a Leftovers heal doesn't land at the same moment as the hit before it.
- Frames also carry `level`, `types` and `volatiles`. While playing, `BattleScreen` fills in the rest of each active Pokémon from the view, matched by name.
- A Pokémon at 0 HP stays on screen until its `faint` line. The client marks it fainted on the damage line but only clears the slot on `faint`.
- The layout holds still while a turn plays. Unplayed `LastTurn` lines and the switch prompt keep their space, and the stage can grow but not shrink until the turn ends. One known shift remains: a newly sent-out foe with a taller info box pushes things down once.
- `session:check` treats Greninja-Bond and Rockruff-Dusk as their base species, because that's how the sim announces them.
- Added: an **Animations** toggle in the battle header (the saved `animations` setting), a **Skip** button while a turn plays, and Escape or Space to skip. With the toggle off, the battle screen behaves exactly as it does with reduced motion, through the `.battle.still` rules in `globals.css`.

### Phase 2: generic move effects (done)

5. **`MoveFx.tsx` and its CSS** for physical, special and status moves, plus the crit, super-effective, resisted, miss and immune modifiers.
6. **Faint and switch-out** animations in `Sprite`/`Stage`, plus the HP bar transition.
7. **Reduced-motion rules** for everything new, added to the existing `@media (prefers-reduced-motion: reduce)` blocks and to the matching `.battle.still` rules next to them.
8. **Done when:**
   - Every move category and modifier above has been seen in Chrome at 390px width in light and dark mode. Use `pnpm ai:watch` or a practice game to find these cases.
   - On the Dev iPhone (Safari 15) nothing is broken and the colors show. Reduce Motion is on there, so force a frame from JS to see an effect (see the memory notes on testing).

**How it differs from the plan above:**

- `usePlayback` exposes `group` (the cue plus the zero-length events bundled with it) and `before` (the actives just before it) instead of `cue`. A move's crit, super-effective, resisted, miss and immune lines come before its damage line, so they land in the move's group.
- Motion runs on the Web Animations API with pixel offsets measured at the start of the move; the look (shapes, colors, light and dark edges) is in `globals.css`. Positions come from layout offsets, not the sprite's box, so a slide-in or lunge still in progress can't throw the aim off (this was visible on Safari).
- A failed move is marked `[still]` by the sim, so it plays no effect; the same goes for charge turns like Solar Beam's.
- A status move aimed at the other side (Stealth Rock, Spikes, Leech Seed) puts the sparkles on the target. A physical move with no target only lunges.
- Fainting and recalled Pokémon are drawn from `before` as a `.leaving` copy. A Pokémon sent out in place of a recalled one waits for it (`.after-recall`), so recall and send-out both fit the 400ms switch step.
- The HP bar is keyed by Pokémon, so a switch-in shows its own HP at once instead of sliding from the previous one's.
- A move event's type and category now come from the sim at the moment it logs `|move|`, not from end-of-turn state. Before, a Weather Ball used on the turn the rain stopped showed as Normal, and Aura Wheel used while Morpeko was Hangry showed as Electric. A foe's type-changing ability (Pixilate and the like) still stays hidden until it's revealed.

### Phase 3 (optional): per-type flavor (about 2–3 days)

9. Swap the plain orb or burst for a small effect per type: embers (Fire), bubbles (Water), a bolt (Electric), leaves (Grass), shards (Ice), a fist (Fighting), droplets (Poison), dirt (Ground), wind (Flying), rings (Psychic), dust (Bug), rocks (Rock), a wisp (Ghost), a scale (Dragon), a slash (Dark), a glint (Steel), sparkles (Fairy) and a star (Normal). Keep each one under about 30 lines of CSS/SVG. These can go to several agents in parallel, a few types each.
10. Optionally, add hand-made effects for a few common moves: Stealth Rock (rocks fall onto the foe's side), Protect (a shield bubble) and U-turn (out and back). Add each one only when the user asks.

## Verification checklist (every phase)

- `pnpm typecheck`, `pnpm session:check`, `pnpm daily:check`, `pnpm worker:check` and `pnpm build` all pass. These are the CI steps in `.github/workflows/test.yml`.
- Play a daily puzzle and a practice game in Chrome with the Claude in Chrome extension: one full game each, plus leaving and resuming mid-game.
- Check nothing animates while a tooltip is open and that tooltips still open on the sprites.
- Check performance on the Dev iPhone (iPhone 7): no dropped frames you can see during an orb or a shake.
- Clear any test keys from localStorage when done.

## Questions for the user before Phase 2

- ~~Should players be able to turn animations off?~~ Yes: Phase 1 added the Animations toggle next to Log.
- ~~Is the playback speed right? Check after Phase 1 by playing a few turns.~~ Yes, playback speed looks right.
