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

### Phase 2 QA findings (open)

Found Dec 12, 2026 in 5 practice games in Chrome at desktop width (dark mode). More QA sessions to come; a fix plan gets drafted once they're done.

**Bugs: a move that didn't land still plays its hit effect.** `MoveFx` only treats `miss` and `immune` as "didn't land" (`src/ui/MoveFx.tsx`, `playMove`), and `turnEvent()` in `src/engine/session.ts` emits nothing for the cases below.

1. **Protect.** Earthquake into Morpeko's Protect played the full impact burst on Morpeko. The block is a `-activate|...|move: Protect` line, which isn't an event. Likely the same for Detect, King's Shield, Spiky Shield, Baneful Bunker, Silk Trap, Burning Bulwark and Obstruct.
2. **Absorbing abilities.** Bullet Seed and Leech Seed into Girafarig's Sap Sipper played a burst and sparkles. The sim sends `-boost ... [from] ability: Sap Sipper` with no `-immune`. Probably the same for Motor Drive, Lightning Rod, Storm Drain, Volt/Water Absorb, Flash Fire, and Earth Eater below full HP (untested). Earth Eater at full HP does send `-immune` and correctly sidesteps.
3. **Failed status moves not marked `[still]`.** Thunder Wave on an already-paralyzed Oranguru landed sparkles on it (`-fail` after a normal `|move|`). Failures the sim marks `[still]` play nothing as intended: Encore and Protect failing, and Stealth Rock when it's already up.

**Odd behavior**

4. **Hazards, terrain and weather appear before the move that sets them.** `PlatformEffects`, `StageEffects` and `FieldBar` render from `view`, so Sticky Web was already drawn under the foe (and in its info box) while the foe's Flamethrower orb was still in flight, before Vikavolt moved. Grassy Terrain from Seed Sower did the same. This matches the design above, but it looks wrong next to the playback.
5. **Results show before they play.** The roster and the foe's team icons in its info box render from `view`, so "Fainted", final HP and the icon of a foe not yet sent out are visible from the start of the turn.
6. **Multi-hit moves.** Icicle Spear (5 hits) played one lunge, burst and flash, then the HP bar dropped four more times with nothing on screen (about 1.8s). `Sprite`'s `hit` class is still set when the next drop comes, so the flash doesn't restart.
7. **The move buttons jump about 18px down on click,** because `LastTurn` reserves space for the new turn's lines. On one turn this slid Synthesis under the cursor and opened its tooltip.

**Second session** (Dec 12, 2026): 10 practice games, about 215 turns, at 390×844 in Chrome. Games 2, 3, 6 and 7 were in light mode, emulated by dropping the dark-scheme rules in the page. Every effect and HP drop was logged against the turn's events.

8. **The stage jumps at every click at phone width.** The stage fills the leftover height, so when the move buttons give way to Skip and `LastTurn` reserves room for the new lines, it resizes at once: 187 of 216 turns changed its height at the click, by 50–190px. Your sprite and the log jump with it. The move buttons themselves stayed put at this width, so #7 is the desktop form of the same problem.
9. **A Pokémon sent in after a faint shows as an empty span for one frame.** `useSpriteIndex` loads in an effect on every mount, so its slide-in starts, then restarts on the `<img>`. Seen twice (Donphan, Dragonite). Minor, and older than Phase 2.

#1 (Acrobatics into Gliscor's Protect played a burst) and #5 (the roster shows "Fainted" from the start of the turn) showed up again.

**Works as intended:** light mode (orbs, bursts, rings and sparkles all read well) and 390px width. Plain misses (Pyro Ball, Grav Apple, Poltergeist, Hurricane): the move plays and the target sidesteps. Immunities: Levitate, Ghost and Flying sidestep. Drag-outs (Circle Throw), U-turn and Parting Shot switches, and `[still]` failures (Encore, Protect, Double Shock) all played as intended. So did Skip mid-turn and resuming a saved game (no replay). A tooltip opened on a sprite stays put while the sprite lunges.

**Third session** (Dec 13, 2026): 5 more practice games, 121 turns, same setup (games 2 and 4 in light mode). No console errors.

10. **The hit flash sticks after damage followed by a heal.** In `Sprite`, a heal within 450ms of a hit (drain or Leftovers, which now play 350ms after the damage) runs the effect cleanup, which clears the timer that would remove `hit`. The class stays until the next HP drop, and that drop can't restart the flash. 16 turns ended with a sprite stuck in `hit`, and Arbok then took Scald and Thunderbolt on the next two turns with no flash. Before playback, HP changed once per turn, so this couldn't happen.
11. **A fainting Pokémon blinks out for a frame before it drops.** The `.leaving` copy is a fresh `Sprite`, so #9's empty first render also hits faints. The active sprite is already gone, and `faint-out` starts on the empty span, then restarts on the `<img>`. Seen on 5 of about 30 faints. Loading the sprite index once, outside the component, would fix #9 and #11 together.

More evidence for #4, now with weather: on the turn the rain stopped, the rain layer vanished before Leaf Blade played in the rain. Sunny Day's sun was drawn before Victreebel used the move, even before the foe's switch-in that came first. #3 showed up again (Thunder Wave on an already paralyzed Amoonguss landed sparkles), and #8 again (106 of 121 turns).

**Works as intended:** Protean/Libero type changes color the effect with the new type (Greninja's Spikes in Ground brown). So do Weather Ball in rain and Revelation Dance. Cramorant's Gulp Missile counter-hit and form change, a double faint, Whirlwind's drag-out, confusion self-hits, Yawn, and a status move that misses (Thunder Wave: no burst, the target sidesteps) all played as intended.

**Fourth session** (Dec 13, 2026): forced cases with hand-built teams, injected in place of the worker's `teams` reply in Practice. Using one-Pokémon AI teams kept the AI from switching out.

12. **Substitute dolls appear and vanish at the start of the move, not when it lands.** `sub` events are zero-length, so they join the move's group, and the group shows its final frame from the start. The doll is up before the Substitute ring plays. A hit that breaks a sub removes the doll before the lunge or orb arrives, so the hit lands on the Pokémon itself. Seen with Earthquake into Heatran, Ember into Mewtwo, and Icicle Spear breaking Blissey's sub on hit 1 of 5.
13. **Paying for a Substitute plays the hit flash on the new doll.** The 25% HP cost is a `damage` event, so `Sprite` flashes the doll as if it had been attacked. A Leftovers heal right after leaves it stuck in `hit` (#10).

Confirmed:
- **#1** with all eight variants: Protect, Detect, King's Shield, Baneful Bunker, Silk Trap, Spiky Shield, Burning Bulwark and Obstruct. A failed (`[still]`) protect lets the hit through, and that burst is correct.
- **#2** with Storm Drain (Surf) and Flash Fire (Flamethrower), and with Sap Sipper (Bullet Seed and Seed Bomb played a burst, Leech Seed its sparkles). Volt Absorb and Earth Eater below full HP play a burst, then HP goes up. At full HP both send `-immune` and sidestep correctly.
- **#6** with Icicle Spear (5 hits) and the foe's Rock Blast (3 hits): one burst, then bare HP drops 365ms apart. Hits into a sub collapse into the move (Dragon Darts' two hits showed one burst).

Population Bomb missing on its first hit sidesteps correctly.

**Not covered yet:** the Dev iPhone. Motor Drive, Lightning Rod and Water Absorb weren't tried, but they work like Volt Absorb and Sap Sipper.

### Phase 2 fixes (done)

_Drafted Dec 13, 2026, from the findings above (#1–#13)._ Five batches, A to E, in the order below. Each one ends like a phase: typecheck, the checks, a Chrome test, then a pause for the user's approval and a commit. A and B touch different files, so they can go to separate agents.

| Batch | Fixes | Main files |
|---|---|---|
| A. Did the move land? | #1, #2, #3, #6, #12 | `src/engine/session.ts`, `src/engine/view.ts`, `src/ui/usePlayback.ts`, `src/ui/MoveFx.tsx` |
| B. Hit flash | #6 (flash), #10, #13 | `src/ui/Sprite.tsx`, `app/globals.css` |
| C. Sprite index | #9, #11 | `src/ui/sprites.ts` |
| D. Layout holds still | #7, #8 | `src/ui/BattleScreen.tsx` (`Controls`, `LastTurn`, `Stage`), `app/globals.css` |
| E. Nothing shows early | #4, #5 | `src/engine/session.ts`, `src/engine/view.ts`, `src/ui/usePlayback.ts`, `src/ui/BattleScreen.tsx` |

#### A. Did the move land? (#1, #2, #3, #6, #12)

`MoveFx` guesses the outcome from the other events in the move's group, and the protocol often says nothing it recognizes. Let the engine decide instead, since it sees every line.

1. **`outcome` on the move event.** In `feedClient`, remember the index of the last `move` event. When one of these lines follows it, before the next `move` or turn, set `outcome` on that event:
   - `'blocked'`: `-activate|<target>|move: Protect`. Every Protect variant sends this line: Protect, Detect, King's Shield, Spiky Shield, Baneful Bunker, Silk Trap, Burning Bulwark and Obstruct. Quick Guard, Wide Guard, Crafty Shield, Mat Block and Max Guard send `move: <their name>` instead, and Psychic Terrain sends `move: Psychic Terrain` when it blocks a priority move. Match those too.
   - `'absorbed'`: a line on the target whose effect is `ability: <X>`, either `[from] ability: X` or the `-start|…|ability: Flash Fire` form, where X is one of Volt Absorb, Water Absorb, Dry Skin, Earth Eater, Flash Fire, Lightning Rod, Storm Drain, Motor Drive, Sap Sipper, Well-Baked Body or Wind Rider. This covers `-immune`, `-heal`, `-boost` and `-start`, so a full-HP absorb counts too.
   - `'failed'`: `-fail` for the user or target (Thunder Wave on a paralyzed target, "But it failed!" without `[still]`).
   - `'missed'`/`'immune'`: fold the existing `-miss`/`-immune` checks in here too, so `MoveFx` reads one field.
   The heal and boost events keep their own kinds and durations. Only the move is marked. The text log can't change: `pnpm session:check` proves it.
2. **`MoveFx` reads `outcome`.** `missed`/`immune` keep the sidestep. `blocked` and `absorbed` play no burst, flash or shake. Instead a ring pulses on the target, white for `blocked` and in the move's type color for `absorbed` (it takes the move in). `failed` plays nothing on the target. The user's lunge or orb still plays in every case. Phase 3's Protect bubble can replace the white ring later.
3. **Multi-hit (#6).** Give each direct hit (a `damage` with no `[from]`, or a sub `hit`, see 4) a 1-based `hit` count since the last move. For `hit` ≥ 2, `MoveFx` plays a smaller burst on the target. Physical moves also get a half-size lunge. Shorten those later hits to about 220ms in `usePlayback`, so a 10-hit Population Bomb stays near 2.5s.
4. **Substitute timing (#12).** Split the `sub` kind with an `action`: `'start'` (`-start Substitute`), `'end'` (`-end Substitute`) or `'hit'` (`-activate …Substitute`, a hit taken by the doll). Give `start` and `end` 300ms each in `usePlayback`, so they become their own step: the doll appears after the Substitute ring and fades after the hit that breaks it. A `hit` with `hit` ≥ 2 gets the later-hit duration from 3, so Dragon Darts into a sub shows two hits.
5. **Checks.** In `scripts/session-check.ts`, assert that `[still]` moves have no `outcome`, and that `hit` counts in each move run 1, 2, 3… The frame-vs-view invariant must still pass.

**Done when** the forced cases below play as described in Chrome: every Protect variant, every absorber at full and below full HP, Thunder Wave on a paralyzed target, Icicle Spear (5 hits), Population Bomb, Dragon Darts into a sub, and Icicle Spear breaking a sub on its first hit.

#### B. Hit flash (#6 flash, #10, #13)

Replace `Sprite`'s `hit` state, class and 450ms timer with a Web Animations call. A layout effect runs `el.animate(...)` on the image whenever `hp` drops, with the same keyframes as the CSS `hit` animation. It needs no state, so it can't get stuck (#10), and each drop restarts it (#6). Then:
- Skip it when `substitute` is set: the doll's HP isn't the Pokémon's (#13).
- Skip it under reduced motion and inside `.battle.still`. WAAPI ignores the CSS `animation: none` rules, so check `matchMedia` and `el.closest('.battle.still')` directly.
- Remove `.sprite.hit` and its keyframes from `globals.css`, including the two reduced-motion lists that name it.

**Done when** Leftovers or a drain right after a hit leaves no `hit` class, the next hit flashes, each hit of Icicle Spear flashes, and putting up a Substitute doesn't flash the doll.

**How A and B differ from the plan:**

- `@pkmn/protocol` rewrites Protect's `-activate|…|move: Protect` (and Quick Guard, Wide Guard, Crafty Shield, Mat Block, Psychic Terrain) as `-block`, so `moveOutcome` in `session.ts` matches both forms.
- Boosting absorbers (Sap Sipper, Storm Drain, Lightning Rod and the like) log `-ability|<target>|Sap Sipper|boost` and then a plain `-boost`, so `-ability` lines count too.
- The sim logs a blank line (parsed as `done`) before end-of-turn effects, and that ends the move's window, so a Dry Skin heal in the rain isn't read as an absorb. A new `move` or `turn` line ends it too. Once a move has landed a hit, later lines can't give it an outcome, so Population Bomb missing on hit 4 still plays its earlier hits.
- `[still]` moves never get an outcome. The move's own `[miss]` flag became `outcome: 'missed'`, and the `miss` field is gone.
- A sub-breaking hit is a `sub` event with `action: 'end'`, and it gets a hit count. Dragon Darts breaking a sub on dart 1 plays the move, then the doll fading (300ms), then dart 2 with a small burst.
- Later hits (`hit` ≥ 2) take 220ms. `MoveFx` remembers the group's move and plays a 0.6× burst, plus a half-length lunge (160ms) for physical moves. No crit flash or shake on later hits.
- Paying for a Substitute: the `-start` comes before the `-damage`, so the doll is already up when the HP drops and nothing flashes.
- The white `blocked` ring gets a gray edge in light mode (`.fx-ring.blocked`), since plain white barely showed on the pale stage.

Checked in Chrome at 390×844 with forced teams: Protect, Spiky Shield and Baneful Bunker blocks (including Thunder Wave into Spiky Shield) and a Protect that failed and let the hit through. Volt Absorb at full HP and below it, Flash Fire, Sap Sipper (Leech Seed and Bullet Seed), Storm Drain, and Thunder Wave on a paralyzed target. Triple Axel (3 hits), Icicle Spear breaking a sub on hit 2 and then 3 more hits, and Dragon Darts breaking a sub on dart 1. No hit flash with the Animations toggle off, and no console errors. Over 300 random games, every outcome landed on a sensible move (Ghost immunities, Thunder Wave and Spore failing on statused targets, Earthquake into Earth Eater).

#### C. Sprite index (#9, #11)

`loadIndex()` already caches its promise. Also keep the resolved index in a module variable. `useSpriteIndex` should start from that value (`useState(() => resolved)`), so any `Sprite` mounted after the first load renders its `<img>` straight away. Start the fetch when the module loads, so the battle screen usually has the index before the first send-out.

**Done when** no `span.sprite` without an `aria-label` shows up on a send-out after a faint, or in a `.leaving` copy, over a practice game.

**How C differs from the plan:** `useSpriteIndex` reads the index with `useSyncExternalStore`, not `useState(() => resolved)`. Its server snapshot is `null`, so the home page's prerendered sprites still hydrate without a mismatch. The fetch starts at module load, but only in the browser.

Checked in Chrome at 390×844 over an 18-turn practice game with 7 faints: 17 `.leaving` copies and 53 sprite images mounted, and no empty `span.sprite`. No console errors on the home page or in battle.

#### D. Layout holds still (#7, #8)

Three things change height when a move is picked:
- The move grid swaps to the next turn's prompt, which is a switch prompt or a locked move.
- `LastTurn` makes room for the new lines (min 38px, max 95px; 60–132px on desktop).
- At phone width, the stage stretches into whatever is left over.

1. **Controls keep the old prompt while playing.** Keep the prompt the player just answered (from the view before the step, see E1) on screen and disabled until playback ends. This also stops a locked Outrage or a switch prompt showing before the turn has played.
2. **`LastTurn` gets a fixed height:** its current max (95px, or 132px on desktop), scrolling as it does now. A one-line turn leaves empty space, which is the cost.
3. Check `Stage`'s `floor` (it holds the height when a faint shrinks the info boxes) still does its job with 1 and 2 in place, and remove it if nothing needs it.
4. A prompt that changes shape at the end of the turn (moves → "Choose your next Pokémon") will still resize things then. At phone width, give `.battle-moves` a min-height equal to the 2×2 move grid so the stage doesn't grow.

**Done when** the sampler from the QA sessions shows the stage height and the move-button top unchanged at the click on every turn, at 390×844 and at desktop width.

**How D differs from the plan:**

- E1 came forward: `usePlayback` exposes `startView`, and `Controls` takes the prompt from it while playing. While waiting or playing, a switch prompt's "Choose your next Pokémon" keeps its space but is hidden.
- `LastTurn` is 95px tall (132px from 720px of height) and no longer renders lines that haven't played, since nothing needs their space now.
- `Stage`'s `floor` stays. At 390×844 and on desktop the page is taller than the screen, so the stage takes its content's height, and a faint mid-turn would still shrink it.
- `.battle-moves` holds the move grid's height below 900px wide. On desktop the moves sit in their own grid row, so nothing above them moves.

Checked in Chrome with an auto-playing sampler in a same-origin iframe: 114 turns at 390×844 (26 of them switches), 206 at 1280×800 and 134 at 375×667. On none did the stage height, the move area's top or `LastTurn`'s height change at the click or while the turn played, apart from three cases. On one desktop turn the move area glided about 50px up and back while the stage held still. It came before scroll tracking was added and didn't recur. On two turns at 375×667 the stage grew 12px mid-turn: the known shift where taller info-box content makes it grow. Between turns, the size changed only when the result panel appeared.

#### E. Nothing shows early (#4, #5)

1. **Keep the starting view.** In `usePlayback`, store the view from before the step on the run (`startView`) and expose it. D1 needs it too.
2. **Field in frames.** Add a compact `field` to `Frame`: weather id, terrain id, pseudo-weather ids, and each side's condition ids with their layers (`spikes:2`). A field change then makes its own event at the line that caused it, as HP already does. Add `field` to the frame-vs-view invariant in `session-check`.
3. **Draw the field from the frame while playing.** `StageEffects`, `PlatformEffects`, `FieldBar` and the info-box condition chips show the entries whose ids are in the current frame. They take the details (turns left, names) from `view`, or from `startView` for a condition that ended this turn.
4. **Roster and foe team icons.** While playing, build the roster from `startView`'s team and overlay the actives seen in frames so far, matched by name: HP, status, and fainted once the faint has played. Do the same for the foe's team icons, so a foe that hasn't been sent out yet stays hidden until it appears.

**Done when** on the turn the rain stops, the rain stays up until the "The rain stopped." line. Sunny Day, Sticky Web, Stealth Rock and a terrain also appear on their own line. A Pokémon fainting this turn shows its old HP in the roster until it faints, and a foe's team icon appears when it's sent out.

**How E differs from the plan:**

- Frames carry each condition as `{id, name, layers}` (no turns left), not bare ids. That way a condition that starts and ends within one turn, like Quick Guard, still has a name. `frameField()` in `view.ts` builds it for both the engine and the UI.
- A line that changes the field and isn't already an event becomes a `field` event of 300ms, so it plays as its own step and doesn't join the step before it. A field change right after another (Defog clearing each hazard) takes 150ms.
- Turns left come from the view before the turn, and from the view after it only for a condition this turn started, so counts go down when the turn ends rather than at the click.
- While playing, `BattleScreen` builds a played-so-far view (`playedView`) and hands it to the header, `FieldBar`, `Stage` and `Controls`. The turn number in the header also stays until the turn has played. `usePlayback` exposes `seen`: each Pokémon as last seen in this turn's frames, fainted only once its `faint` has played. The roster uses it for HP, status and fainted.
- Leech Seed's sprouts follow the frame's active, so they appear when the seed lands.
- Known gap: the player's own Zoroark under Illusion is tracked under its disguise's name, so during playback its HP changes show on the disguise's roster slot until the turn ends.

Checked in Chrome at 390×844 with forced teams: Stealth Rock, Sticky Web, Spikes, Toxic Spikes (both layers), Rain Dance, Sunny Day replacing rain, Grassy Terrain and Trick Room each appeared on their own line. "The rain stopped." and "The harsh sunlight faded." removed the weather on that line. Defog cleared Spikes, Stealth Rock and Sticky Web one line at a time. Over 3 random practice games (80 turns), nothing in the roster, foe icons, field or chips changed before the turn's first line. All 23 faints showed in the roster on the faint's step, and all 3 new foe icons appeared on their "AI sent out" line. No console errors.

#### Phones (Dec 13, 2026)

All five batches tested on the Dev iPhone (Safari 15.6, 375×548, Reduce Motion on) and the Galaxy Note 8 (Chrome, 411×751), with the forced teams below. With Reduce Motion on, a turn goes straight to its end state with no effects or flash. With motion forced on from JS, every fix behaves as it does in Chrome. Two problems turned up and are fixed:

- **What a turn reveals showed at the click.** The foe's info box took its known moves, ability and item from the end-of-turn view. While playing, they now come from the view before the turn (`knownBefore`), so they appear when the turn ends.
- **The stage grew mid-turn on phones.** There the stage takes its content's height, so a chip appearing in an info box (Substitute, Spikes, a boost that wraps) pushed the moves down 16–24px. Each info box now stacks hidden copies of every state it reaches this turn, and its end state, in one grid cell (`.info-stack`), so it is as tall as the tallest from the click. The stage can still grow once at the click, on turns that need it (chosen over always reserving the space). An empty platform also keeps an occupied one's height (`SpriteSpace`): the sprite's line box made it 3px taller, which grew the stage when a replacement came in.

Checked with the layout sampler: at 375×548, 90 random turns had no change partway through a turn, and 20 grew once at the click. At 390×844, 50 turns had no change at all. On both phones the forced games changed the layout only at the click.

#### Testing the forced cases

Random games rarely hit these cases. The fourth QA session forced them in Practice by intercepting the worker's `teams` reply in the page and returning hand-built teams. Pack them with `Teams.pack(Teams.import(text))` from `@pkmn/sim`; `gen9randombattle` doesn't validate teams, so any species can have any moves. A one-Pokémon AI team stops the AI from switching away from the matchup.
- **Protect variants:** an AI Shuckle with only protecting moves, attacked by Weavile's Ice Shard and Triple Axel.
- **Absorbers:** Mew (Surf, Thunderbolt, Flamethrower, Earthquake) and Mewtwo (Bullet Seed, Seed Bomb, Leech Seed, Substitute) against Gastrodon, Lanturn, Heatran, Bouffalant and Orthworm. Damage the absorber first for the below-full case.
- **Substitute and multi-hit:** an AI Blissey with Substitute and Soft-Boiled, hit by Skill Link Cloyster's Icicle Spear. A Maushold with Population Bomb and Wide Lens, and a Dragapult with Dragon Darts.

Clear `showdol:practice:v1` from localStorage afterwards.

#### Questions for the user before starting

- ~~Blocked and absorbed moves: a ring on the target, or nothing?~~ A ring pulse on the target, as in A2 (answered Dec 13, 2026).
- ~~Is a fixed-height `LastTurn` (D2) acceptable, given the empty space on short turns?~~ Yes (answered Dec 13, 2026).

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
