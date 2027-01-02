import {Battle, Dex, PRNG, Teams, extractChannelMessages, toID, type PRNGSeed, type Pokemon as SimPokemon} from '@pkmn/sim';
import {Battle as ClientBattle, type Pokemon as ClientPokemon} from '@pkmn/client';
import {clientSets, gens} from '@/engine/gens';
import {IllusionAwareReader} from './illusion';
import {possibleAbilities as speciesAbilities, speedRange} from './hints';
import {Protocol} from '@pkmn/protocol';
import {LogFormatter} from '@pkmn/view';
import {FORMAT} from './puzzle';
import type {BotRequest} from './random-bot';
import {moveTyping, type MoveTyping} from './move-type';
import {effectiveness, type EffectivenessTarget} from './effectiveness';
import {
  applyModifiers, fieldAbilityModifiers, modifiedStats, movePower, statModifiers,
  type FieldContext, type PokemonContext, type StatId, type TargetContext,
} from './modifiers';
import {decisionSeed, type Opponent} from './opponent';
import {heuristicOpponent} from '@/ai/heuristic';
import {illusionClues} from '@/ai/sets';
import {asOne} from '@/ai/sight';
import type {
  BattleResult, BattleView, ConditionView, Frame, FrameMon, MoveOption, PokemonView, Prompt, SeenByFoe, SideView,
  SpeedEstimate, SwitchOption, TurnEvent, TurnEventKind,
} from './view';
import {frameField} from './view';

export type {Opponent} from './opponent';

export interface SessionInit {
  /** Packed teams. */
  playerTeam: string;
  aiTeam: string;
  battleSeed: string;
  aiSeed: string;
  opponent?: Opponent;
  /** Choices already made (from storage) to replay before continuing. */
  inputLog?: string[];
}

export interface StepResult {
  view: BattleView;
  /** Formatted log text added since the previous step. */
  log: string[];
  /** What happened in those lines, in order, for playback. */
  events: TurnEvent[];
}

export class ChoiceError extends Error {}

/** A saved input log that no longer replays (e.g. the sim changed). */
export class ReplayError extends Error {}

const PLAYER = 'Player';
const AI = 'AI';

// The sim is omniscient; the client sees only the player's channel and powers the view and the log.
// Plain TypeScript, so it runs in the worker and in Node tests alike.
export class BattleSession {
  readonly sim: Battle;
  private readonly client: ClientBattle;
  /** The AI's channel of the log, as its Sight reads it: what the AI knows of the player's team. */
  private readonly foeClient: ClientBattle;
  private readonly foeReader: IllusionAwareReader;
  private readonly formatter: LogFormatter;
  private readonly opponent: Opponent;
  private readonly aiSeed: string;
  private aiDecisions = 0;
  private readonly playerSets: ReturnType<typeof Teams.unpack> & object;
  private cursor = 0;
  private lastFrame = '';
  private lastField = JSON.stringify(frameField({pseudoWeather: []}, [], []));
  /** Each `|move|` line's typing, in log order, taken when the sim logged it. */
  private readonly usedMoves: {typing: MoveTyping; withoutAbility?: MoveTyping}[] = [];
  /** What each transformed foe copied: its target's ability then, which may have changed since (Tera, Skill Swap...). */
  private readonly copiedAbilities = new Map<ClientPokemon, string>();
  private forfeited = false;
  /** Every choice in order, as `>p1 move 1` lines. */
  readonly inputLog: string[] = [];
  readonly log: string[] = [];

  constructor(init: SessionInit) {
    this.playerSets = Teams.unpack(init.playerTeam)!;
    this.opponent = init.opponent ?? heuristicOpponent();
    this.aiSeed = init.aiSeed;
    this.sim = new Battle({formatid: FORMAT as never, seed: init.battleSeed as PRNGSeed});
    this.client = new ClientBattle(gens, 'p1' as never, this.playerSets as never);
    this.foeClient = new ClientBattle(gens, 'p2' as never, clientSets('p2', Teams.unpack(init.aiTeam)!) as never);
    this.foeReader = new IllusionAwareReader(this.foeClient, illusionClues);
    this.formatter = new LogFormatter('p1', this.client);
    this.recordUsedMoves();
    this.sim.setPlayer('p1', {name: PLAYER, team: init.playerTeam});
    this.sim.setPlayer('p2', {name: AI, team: init.aiTeam});
    if (init.inputLog) this.replay(init.inputLog);
  }

  // Weather, Tera and the user's ability can change a move's type, and the sim has the result only
  // while the move is being used: by the time a turn is fed to the client, the weather may have ended.
  private recordUsedMoves() {
    const addMove = this.sim.addMove.bind(this.sim);
    this.sim.addMove = (...args: Parameters<Battle['addMove']>) => {
      if (args[0] === 'move') this.usedMoves.push(this.usedMoveTyping(args[1] as unknown as SimPokemon));
      addMove(...args);
    };
  }

  private usedMoveTyping(user: SimPokemon): {typing: MoveTyping; withoutAbility?: MoveTyping} {
    const move = this.sim.activeMove;
    if (!move) return {typing: {type: '???', category: 'Status'}};
    const typing = {type: move.type, category: move.category};
    // In case the foe's ability is still unknown when the line reaches the client.
    const abilityTypes = user.side.n === 1 && !!(user.getAbility() as {onModifyType?: unknown}).onModifyType;
    if (!abilityTypes) return {typing};
    try {
      return {typing, withoutAbility: moveTyping(this.sim, user, move.id, {ignoreAbility: true})};
    } catch {
      return {typing};
    }
  }

  /** Re-applies saved choices without asking the AI again. */
  private replay(lines: string[]) {
    for (const line of lines) {
      if (line === '>forcelose p1') {
        this.forfeited = true;
        this.sim.lose('p1');
      } else {
        const m = line.match(/^>(p[12]) (.+)$/);
        if (!m || this.sim.ended || !this.sim.choose(m[1] as 'p1' | 'p2', m[2])) {
          throw new ReplayError(`Saved battle could not be replayed at "${line}" (turn ${this.sim.turn})`);
        }
        if (m[1] === 'p2') this.aiDecisions++;
      }
      this.inputLog.push(line);
    }
  }

  start(): StepResult {
    return this.advance();
  }

  choose(choice: string): StepResult {
    if (this.sim.ended) throw new ChoiceError('The battle is over.');
    const side = this.sim.sides[0];
    if (!this.needsChoice(0)) throw new ChoiceError('Not waiting for a choice.');
    if (!this.sim.choose('p1', choice)) {
      const error = side.choice.error || `Invalid choice: ${choice}`;
      // Keeps any request update the sim made (e.g. trapped: true).
      side.clearChoice();
      throw new ChoiceError(error.replace(/^\[[^\]]+]\s*/, ''));
    }
    this.inputLog.push(`>p1 ${choice}`);
    return this.advance();
  }

  forfeit(): StepResult {
    if (!this.sim.ended) {
      this.forfeited = true;
      this.inputLog.push('>forcelose p1');
      this.sim.lose('p1');
    }
    return this.advance();
  }

  private needsChoice(n: 0 | 1) {
    const side = this.sim.sides[n];
    const req = side.activeRequest;
    return !!req && !req.wait && !side.isChoiceDone();
  }

  private advance(): StepResult {
    // The AI decides as soon as it's asked, before seeing the player's choice.
    while (!this.sim.ended && this.needsChoice(1)) {
      const req = this.sim.sides[1].activeRequest as unknown as BotRequest;
      const rng = new PRNG(decisionSeed(this.aiSeed, this.aiDecisions++));
      let choice = this.opponent.choose(req, this.sim, rng);
      if (!this.sim.choose('p2', choice)) {
        this.sim.sides[1].clearChoice();
        choice = 'default';
        this.sim.choose('p2', choice);
      }
      this.inputLog.push(`>p2 ${choice}`);
    }
    if (!this.sim.ended && !this.needsChoice(0)) {
      throw new Error(`Battle stalled on turn ${this.sim.turn}`);
    }
    const {log, events} = this.feedClient();
    return {view: this.view(), log, events};
  }

  /** Feeds new sim output to the client and formatter (player's channel) and the foe's client (AI's channel). */
  private feedClient(): {log: string[]; events: TurnEvent[]} {
    const fresh = this.sim.log.slice(this.cursor);
    this.cursor = this.sim.log.length;
    const channels = extractChannelMessages(fresh.join('\n'), [1, 2]);
    for (const line of channels[2]) {
      const {args, kwArgs} = Protocol.parseBattleLine(line);
      this.foeReader.add(args as string[], kwArgs as Record<string, unknown>);
    }
    const lines = channels[1];
    let out = '';
    const events: TurnEvent[] = [];
    let move: TurnEvent | null = null;
    let hits = 0;
    for (const line of lines) {
      const {args, kwArgs} = Protocol.parseBattleLine(line);
      // Showdown leaves [silent] lines out of the log; the formatter doesn't, and some give away an Illusion.
      const quiet = 'silent' in kwArgs || this.isBlockedHit(args as string[], kwArgs);
      const text = quiet ? '' : this.formatter.formatText(args as never, kwArgs as never);
      if (text) out += text;
      this.meetUnseenOwn(args);
      if (args[0] === '-transform') this.recordCopiedAbility(args[1] as string, args[2] as string);
      this.client.add(args as never, kwArgs as never);
      if (args[0] === 'replace') this.restoreRevealedTypes(args[1] as string);
      if (args[0] === 'upkeep') this.dropFizzledFutureAttacks();
      // The sim logs a blank line (`done`) before end-of-turn effects, so a Dry Skin heal there isn't an absorb.
      if (args[0] === 'move' || args[0] === 'turn' || args[0] === 'done') move = null;
      const event = this.turnEvent(args as string[], kwArgs as Record<string, unknown>);
      const aimed = move?.target && !move.still && !move.notarget && move.target !== move.side ? move : null;
      const onTarget = !!aimed && sideOf(args[1] as string) === aimed.target;
      const outcome = aimed && !hits && !aimed.outcome && moveOutcome(args as string[], kwArgs, onTarget);
      if (aimed && outcome) aimed.outcome = outcome;
      if (move && !aimed && !move.still && !move.outcome && args[0] === '-fail') move.outcome = 'failed';
      const frame = this.frame();
      const key = JSON.stringify(frame);
      const changed = key !== this.lastFrame;
      this.lastFrame = key;
      const fieldKey = JSON.stringify(frame.field);
      const fieldChanged = fieldKey !== this.lastField;
      this.lastField = fieldKey;
      if (!event && !changed) continue;
      const pushed: TurnEvent = {...(event ?? {kind: fieldChanged ? 'field' : 'other'}), ...(changed && {frame}), logEnd: splitLog(out).length};
      if (onTarget && isDirectHit(pushed, kwArgs)) pushed.hit = ++hits;
      if (pushed.kind === 'move') {
        move = pushed;
        hits = 0;
      }
      events.push(pushed);
    }
    // The client never gets |request| data: the player's side comes straight from the sim, and a client that's a
    // pure function of the log formats a resumed battle exactly like a live one.
    const formatted = splitLog(out);
    this.log.push(...formatted);
    return {log: formatted, events};
  }

  private turnEvent(args: string[], kwArgs: Record<string, unknown>): Omit<TurnEvent, 'logEnd'> | null {
    const [cmd, ident] = args;
    if (cmd === 'move') {
      const flags = {still: !!kwArgs.still, notarget: !!kwArgs.notarget};
      return {
        kind: 'move', side: sideOf(ident), target: sideOf(args[3]), move: args[2], range: Dex.moves.get(args[2]).target,
        ...this.loggedMoveTyping(ident),
        ...Object.fromEntries(Object.entries(flags).filter(([, on]) => on)),
        ...(kwArgs.miss && !kwArgs.still ? {outcome: 'missed'} : {}),
      };
    }
    if (cmd === '-miss') return {kind: 'miss', side: sideOf(ident), target: sideOf(args[2])};
    if ((cmd === '-start' || cmd === '-end' || cmd === '-activate') && /Substitute$/.test(args[2] ?? '')) {
      return {kind: 'sub', side: sideOf(ident), action: cmd === '-start' ? 'start' : cmd === '-end' ? 'end' : 'hit'};
    }
    if (cmd === '-sethp') return {kind: this.hpRose(ident) ? 'heal' : 'damage', side: sideOf(ident)};
    const kind = EVENT_KINDS[cmd];
    return kind ? {kind, side: sideOf(ident)} : null;
  }

  // A Zoroark that fainted in disguise was never seen as itself, so Revival Blessing names one the client hasn't met.
  private meetUnseenOwn(args: readonly unknown[]) {
    for (const arg of args) {
      if (typeof arg !== 'string' || !arg.startsWith('p1: ') || this.client.p1.team.some(c => c.originalIdent === arg)) continue;
      const real = this.sim.sides[0].pokemon.find(p => `p1: ${p.name}` === arg);
      if (real) this.client.p1.addPokemon(Protocol.parseDetails(real.name, arg as never, real.details as never));
    }
  }

  // Disguise and Ice Face still send a -damage line for the hit they block, which would log "lost 0%".
  private isBlockedHit([cmd, ident, health]: string[], kwArgs: Record<string, unknown>) {
    if (cmd !== '-damage' || kwArgs.from) return false;
    const after = Protocol.parseHealth(health as never);
    const before = this.client.getPokemon(ident as never);
    return !!after && !!before && after.hp / after.maxhp === before.hp / before.maxhp;
  }

  private hpRose(ident: string) {
    const before = (JSON.parse(this.lastFrame || 'null') as Frame | null)?.[sideOf(ident) ?? 'me'];
    const now = this.client.getPokemon(ident as never);
    return !!before && !!now && now.hp / now.maxhp > before.hp / before.maxhp;
  }

  // An unrevealed foe ability is left out, as in the move list.
  private loggedMoveTyping(ident: string): Pick<TurnEvent, 'type' | 'category'> {
    const used = this.usedMoves.shift();
    if (!used) return {type: '???', category: 'Status'};
    const user = this.client.getPokemon(ident as never);
    const unknownAbility = !!user && ident.startsWith('p2') && !abilityName(user, user.ability);
    return unknownAbility && used.withoutAbility ? used.withoutAbility : used.typing;
  }

  private frame(): Frame {
    const {p1, p2} = this.client;
    const conditions = (side: typeof p1) => sideConditions(side.sideConditions, side.foe.sideConditions);
    return {
      me: this.frameMon(p1.active[0]), foe: this.frameMon(p2.active[0]),
      field: frameField(fieldView(this.client.field), conditions(p1), conditions(p2)),
    };
  }

  private frameMon(p: ClientPokemon | null | undefined): FrameMon | null {
    if (!p) return null;
    const species = p.volatiles.transform && p.fainted ? p.baseSpeciesForme : p.speciesForme;
    return {
      name: p.name,
      species,
      level: p.level,
      types: this.foeTypes(p, species),
      hp: p.hp,
      maxhp: p.maxhp,
      status: p.status || undefined,
      fainted: p.fainted,
      terastallized: p.terastallized || undefined,
      boosts: nonZero(p.boosts as Record<string, number>),
      volatiles: volatiles(p),
    };
  }

  // A future attack whose target fainted or was its user gets a -hint, never an -end, and the
  // client ignores the next -start of that move while the spent one is still filed.
  private dropFizzledFutureAttacks() {
    for (const side of [this.client.p1, this.client.p2]) {
      for (const id of FUTURE) if (side.sideConditions[id]?.minDuration === 0) side.removeSideCondition(toID(id));
    }
  }

  // When Illusion breaks, the client copies the disguise's volatiles, including the silent typechange
  // the sim sends for a Terastallized disguise. Only a type change announced on the real one stands.
  private restoreRevealedTypes(ident: string) {
    const revealed = this.client.getPokemon(ident as never);
    if (!revealed?.volatiles.typechange) return;
    const side = this.sim.sides[ident.startsWith('p1') ? 0 : 1];
    const real = side.pokemon.find(mon => `${side.id}: ${mon.name}` === revealed.originalIdent);
    if (!real) return;
    if (real.apparentType === real.species.types.join('/')) revealed.removeVolatile(toID('typechange'));
    else revealed.volatiles.typechange.apparentType = real.apparentType;
  }

  view(): BattleView {
    return {
      turn: this.sim.turn,
      me: this.mySide(),
      foe: this.foeSide(),
      field: fieldView(this.client.field),
      prompt: this.sim.ended ? null : this.prompt(),
      result: this.sim.ended ? this.result() : null,
    };
  }

  private mySide(): SideView {
    const simSide = this.sim.sides[0];
    const clientSide = this.client.p1;
    // Sim Pokémon in original team order (the sim reorders side.pokemon on switches).
    const team = simSide.team.map((set, teamIndex) => {
      const p = simSide.pokemon.find(mon => mon.set === set)!;
      // A disguised Zoroark is tracked under its disguise's name, so take the active one as it is.
      const known = p.isActive && clientSide.active[0]
        ? clientSide.active[0]
        : clientSide.team.find(c => c.originalIdent === `p1: ${p.name}`);
      const view: PokemonView = {
        teamIndex,
        name: p.name,
        species: p.species.name,
        level: p.level,
        types: p.getTypes(),
        hp: p.hp,
        maxhp: p.maxhp,
        status: p.status || undefined,
        fainted: p.fainted,
        active: p.isActive,
        boosts: p.isActive ? nonZero(p.boosts) : {},
        volatiles: p.isActive && known ? volatiles(known) : [],
        item: p.item ? Dex.items.get(p.item).name : undefined,
        lostItem: p.item || !known ? undefined : lostItem(known),
        ability: Dex.abilities.get(p.ability).name,
        moves: p.baseMoveSlots.map(m => m.move),
        moveDetails: p.moveSlots.map(m => ({name: m.move, type: moveTyping(this.sim, p, m.id).type, pp: m.pp, maxpp: m.maxpp})),
        teraType: p.teraType,
        terastallized: p.terastallized || undefined,
        stats: {...p.storedStats},
        modifiedStats: p.fainted ? undefined : modifiedStats(p.storedStats, this.ownContext(p), this.fieldContext()),
        disguise: p.isActive && p.illusion ? p.illusion.species.name : undefined,
        seenByFoe: this.seenByFoe(p),
      };
      return view;
    });
    return {
      active: team.find(p => p.active) ?? null,
      team,
      totalPokemon: team.length,
      conditions: sideConditions(clientSide.sideConditions, clientSide.foe.sideConditions),
    };
  }

  // By name, as the AI does: while Illusion holds, what Zoroark does is filed under its disguise until it breaks, or
  // until the stint shows a move only a Zoroark could have, when the AI pictures Zoroark from what the stint showed.
  private seenByFoe(p: SimPokemon): SeenByFoe | null {
    const shown = this.foeClient.p1.active[0];
    if (p.isActive && p.illusion && shown && this.foeReader.disguiseGivenAway(shown)) return this.seenGivenAway(p, shown);
    const known = this.foeClient.p1.team.find(c => c.originalIdent === `p1: ${p.name}`);
    if (!known) return null;
    // While a Zoroark that has given itself away poses as p, what the stint showed is the Zoroark's.
    const posedAs = !p.isActive && known === shown && this.foeReader.disguiseGivenAway(known);
    const own = posedAs ? this.foeReader.beforeStint(known) : known;
    if (!own) return null;
    // Transform copies the AI's own Pokémon's moves and ability.
    const copied = p.transformed;
    const ability = copied || [known.ability, known.baseAbility].some(a => toID(abilityName(known, a)) === p.ability);
    const item = p.item ? toID(itemName(own.item)) === p.item : !!itemName(own.lastItem);
    const moves = p.moveSlots.filter(m => copied || own.moveSlots.some(k => k.id === m.id)).map(m => m.move);
    return {ability, item, moves};
  }

  private seenGivenAway(zoroark: SimPokemon, disguise: ClientPokemon): SeenByFoe {
    const stint = this.foeReader.stint(disguise);
    const known = this.foeReader.knownIllusion(disguise);
    const moves = zoroark.moveSlots.filter(m => stint.shown.includes(m.id) || known?.moveSlots.some(k => k.id === m.id)).map(m => m.move);
    const held = stint.item || (!stint.lastItem && known?.item) || '';
    const lost = stint.lastItem || known?.lastItem;
    return {ability: true, item: zoroark.item ? toID(itemName(held)) === zoroark.item : !!itemName(lost ?? ''), moves};
  }

  private foeSide(): SideView {
    const side = this.client.p2;
    const toView = (p: ClientPokemon): PokemonView => {
      const ability = abilityName(p, p.ability);
      const item = itemName(p.item);
      const isActive = side.active.includes(p);
      // The client never clears Transform from a Pokémon that fainted transformed, so it would
      // keep showing as what it copied. Once fainted, show it as itself.
      const transformed = !!p.volatiles.transform && !p.fainted;
      const species = transformed || !p.volatiles.transform ? p.speciesForme : p.baseSpeciesForme;
      const target = transformed ? this.transformTarget(p) : undefined;
      const copied = target && (this.copiedAbilities.get(p) ?? target.getAbility().name);
      const possibleAbilities = ability ? undefined : copied ? [copied] : speciesAbilities(species);
      // Type moves with the sim, but leave out an ability the player can't know yet (e.g. an
      // unrevealed -ate ability), so the move list doesn't give it away.
      const simMon = this.sim.sides[1].pokemon.find(mon => `p2: ${mon.name}` === p.originalIdent);
      const ignoreAbility = !ability && possibleAbilities?.length !== 1;
      const moveType = (id: string) => simMon ? moveTyping(this.sim, simMon, id, {ignoreAbility}).type : Dex.moves.get(id).type;
      const types = this.foeTypes(p, species);
      const knownAbility = ignoreAbility ? undefined : ability ?? possibleAbilities?.[0];
      const ctx: PokemonContext = {
        species,
        baseSpecies: Dex.species.get(species).baseSpecies,
        types,
        ability: p.volatiles.gastroacid ? '' : toID(knownAbility),
        item: p.volatiles.embargo || this.sim.field.pseudoWeather.magicroom ? '' : toID(item),
        status: p.status,
        hp: p.hp,
        maxhp: p.maxhp,
        boosts: p.boosts as Record<string, number>,
        volatiles: new Set(Object.keys(p.volatiles)),
        boostedStat: (p.volatiles.protosynthesis ?? p.volatiles.quarkdrive)?.stat as StatId | undefined,
        tailwind: !!side.sideConditions.tailwind,
      };
      const unknownAbilities = ignoreAbility && !p.volatiles.gastroacid ? possibleAbilities : undefined;
      return {
        name: p.name,
        species,
        level: p.level,
        types,
        hp: p.hp,
        maxhp: p.maxhp,
        status: p.status,
        fainted: p.fainted,
        active: isActive,
        boosts: nonZero(p.boosts as Record<string, number>),
        volatiles: volatiles(p),
        item,
        lostItem: item ? undefined : lostItem(p),
        ability,
        moves: p.moveSlots.map(m => m.name),
        moveDetails: p.moveSlots.map(m => ({name: m.name, type: moveType(m.id), ...foePP(m)})),
        terastallized: p.terastallized,
        possibleAbilities,
        transformed,
        speed: foeSpeed(ctx, this.fieldContext(), p.level, target?.storedStats.spe, unknownAbilities),
      };
    };
    const active = side.active[0];
    return {
      active: active && !active.fainted ? toView(active) : null,
      team: withoutIllusionGhosts(side.team).map(toView),
      totalPokemon: side.totalPokemon || 6,
      conditions: sideConditions(side.sideConditions, side.foe.sideConditions),
    };
  }

  // Covers Tera, Protean, Soak, Reflect Type, Transform, Roost and Forest's Curse. The client never clears a
  // fainted Pokémon's volatiles, so a fainted one shows its species' types.
  private foeTypes(p: ClientPokemon, species: string): string[] {
    if (p.terastallized) return [p.terastallized];
    const speciesTypes = [...(this.client.gen.species.get(species)?.types ?? [])];
    if (p.fainted) return speciesTypes;
    let types: string[] = p.volatiles.typechange?.apparentType?.split('/') ?? speciesTypes;
    if (p.volatiles.roost && types.includes('Flying')) {
      types = types.filter(t => t !== 'Flying');
      if (!types.length) types = ['Normal'];
    }
    const added = p.addedType;
    return added && !types.includes(added) ? [...types, added] : types;
  }

  // The client leaves the player's own abilities blank until revealed, so fall back on the set.
  private recordCopiedAbility(user: string, target: string) {
    const foe = this.client.getPokemon(user as never);
    const own = this.client.getPokemon(target as never);
    if (!foe || !own || foe.side !== this.client.p2) return;
    const set = this.sim.sides[0].pokemon.find(mon => `p1: ${mon.name}` === own.originalIdent)?.set;
    const ability = abilityName(own, own.ability) ?? (set && Dex.abilities.get(set.ability).name);
    if (ability) this.copiedAbilities.set(foe, ability);
  }

  // Transform copies the target's stats and ability, and the player knows their own Pokémon, so these are exact.
  private transformTarget(p: ClientPokemon) {
    const target = p.volatiles.transform?.pokemon;
    if (!target) return undefined;
    return this.sim.sides[0].pokemon.find(mon => `p1: ${mon.name}` === target.originalIdent);
  }

  /** The field as the player sees it: weather (unless Cloud Nine or Air Lock cancel it), terrain, Gravity. */
  private fieldContext(): FieldContext {
    const f = this.sim.field;
    return {weather: f.effectiveWeather(), terrain: f.terrain, gravity: !!f.pseudoWeather.gravity};
  }

  // The sim ignores a benched Pokémon's ability and item; here they count, to show its stats as it would
  // switch in.
  private ownContext(p: SimPokemon): PokemonContext {
    const active = p.isActive;
    const boosted = (p.volatiles.protosynthesis ?? p.volatiles.quarkdrive) as {bestStat?: StatId} | undefined;
    return {
      species: p.species.name,
      baseSpecies: p.species.baseSpecies,
      types: p.getTypes(),
      ability: active && p.ignoringAbility() ? '' : p.ability,
      item: active && p.ignoringItem() ? '' : p.item,
      status: p.status || undefined,
      hp: p.hp,
      maxhp: p.maxhp,
      boosts: active ? p.boosts : {},
      volatiles: new Set(active ? Object.keys(p.volatiles) : []),
      boostedStat: active ? boosted?.bestStat : undefined,
      nfe: p.species.nfe,
      tailwind: !!p.side.sideConditions.tailwind,
      foeAbility: active ? this.foeActiveAbility() : undefined,
      fallen: active ? (p.abilityState.fallen as number | undefined) : undefined,
      timesAttacked: active ? p.timesAttacked : undefined,
      lastMoveFailed: active && p.moveLastTurnResult === false,
      sideFainted: p.side.totalFainted,
      weighthg: p.getWeight(),
    };
  }

  /** The foe's active Pokémon's ability, if the player knows it (revealed, or the only one it can have). */
  private foeActiveAbility(): string | undefined {
    const p = this.client.p2.active[0];
    if (!p || p.fainted || p.volatiles.gastroacid) return undefined;
    const known = abilityName(p, p.ability);
    if (known) return toID(known);
    const possible = p.volatiles.transform ? undefined : speciesAbilities(p.speciesForme);
    return possible?.length === 1 ? toID(possible[0]) : undefined;
  }

  /** The foe's active Pokémon as a move target, from what the player knows. */
  private targetContext(foe: PokemonView | null): TargetContext | undefined {
    const p = this.client.p2.active[0];
    if (!foe || !p) return undefined;
    const known = (a?: string) => foe.ability === a || (!foe.ability && foe.possibleAbilities?.length === 1 && foe.possibleAbilities[0] === a);
    const airborne = foe.types.includes('Flying') || known('Levitate') || foe.item === 'Air Balloon' || !!p.volatiles.magnetrise;
    const pinned = !!this.sim.field.pseudoWeather.gravity || foe.item === 'Iron Ball' || !!p.volatiles.smackdown || !!p.volatiles.ingrain;
    const ability = this.foeActiveAbility();
    let weighthg = Dex.species.get(foe.species).weighthg;
    if (ability === 'heavymetal') weighthg *= 2;
    if (ability === 'lightmetal') weighthg = Math.floor(weighthg / 2);
    if (foe.item === 'Float Stone') weighthg = Math.floor(weighthg / 2);
    return {
      status: foe.status,
      hp: foe.hp,
      maxhp: foe.maxhp,
      item: foe.item ? toID(foe.item) : foe.lostItem ? '' : undefined,
      grounded: pinned || !airborne,
      weighthg: Math.max(1, weighthg),
      ability,
    };
  }

  private effectivenessTarget(foe: PokemonView | null, user: SimPokemon): EffectivenessTarget | undefined {
    const p = this.client.p2.active[0];
    if (!foe || !p) return undefined;
    const userNeutralizingGas = user.ability === 'neutralizinggas' && !user.ignoringAbility();
    const ability = userNeutralizingGas ? '' : this.foeActiveAbility() ?? '';
    const itemSuppressed = !!this.sim.field.pseudoWeather.magicroom || !!p.volatiles.embargo || ability === 'klutz';
    return {
      species: foe.species,
      types: foe.types,
      terastallized: !!foe.terastallized,
      ability,
      item: foe.item && !itemSuppressed ? toID(foe.item) : '',
      hp: foe.hp,
      maxhp: foe.maxhp,
      status: foe.status,
      volatiles: new Set(Object.keys(p.volatiles)),
    };
  }

  private prompt(): Prompt | null {
    if (!this.needsChoice(0)) return null;
    const req = this.sim.sides[0].activeRequest!;
    const simSide = this.sim.sides[0];
    const teamIndex = (slot: number) => simSide.team.indexOf(simSide.pokemon[slot - 1].set);
    const reqTeam = req.side.pokemon;
    const fainted = (i: number) => reqTeam[i].condition.endsWith(' fnt');

    if ('forceSwitch' in req && req.forceSwitch) {
      const reviving = reqTeam.some(p => p.active && p.reviving);
      const switches: SwitchOption[] = reqTeam
        .map((p, i) => ({slot: i + 1, teamIndex: teamIndex(i + 1), ok: !p.active && fainted(i) === reviving}))
        .filter(s => s.ok)
        .map(({slot, teamIndex}) => ({slot, teamIndex}));
      return {kind: 'switch', switches, reviving};
    }
    if (!('active' in req) || !req.active) return null;
    const active = req.active[0];
    const foe = this.foeSide().active;
    const user = simSide.active[0];
    const field = this.fieldContext();
    const userCtx = {...this.ownContext(user), grounded: !!user.isGrounded()};
    const target = this.targetContext(foe);
    const effTarget = this.effectivenessTarget(foe, user);
    const effectivenessOf = (moveId: string, typing: {type: string; category: string}) =>
      effTarget ? effectiveness(this.sim, Dex.moves.get(moveId), typing, userCtx.ability, effTarget, field) : {};
    const moves: MoveOption[] = active.moves.map((m, i) => {
      // Not in the Dex, so it has no type or category.
      if (m.id === 'recharge') {
        return {
          slot: i + 1, id: m.id, name: m.move, type: '???', category: 'Status', basePower: 0, accuracy: true,
          pp: 0, maxpp: 0, disabled: false, priority: 0, desc: '', flags: [], recharge: true,
        };
      }
      const move = Dex.moves.get(m.id);
      const typing = moveTyping(this.sim, user, m.id);
      const teraTyping = active.canTerastallize ? moveTyping(this.sim, user, m.id, {asTera: true}) : undefined;
      const tera = teraTyping && (teraTyping.type !== typing.type || teraTyping.category !== typing.category)
        ? {...teraTyping, effectiveness: effectivenessOf(m.id, teraTyping).shown}
        : undefined;
      // A locked move (Outrage, a Solar Beam charge...) comes without PP; Struggle has none.
      const slotData = user.getMoveData(m.id);
      return {
        slot: i + 1,
        id: m.id,
        name: m.move,
        ...typing,
        basePower: move.basePower,
        power: movePower(move, typing, userCtx, target, field, effectivenessOf(m.id, typing).chart),
        accuracy: move.accuracy,
        pp: m.pp ?? slotData?.pp ?? 0,
        maxpp: m.maxpp ?? slotData?.maxpp ?? 0,
        disabled: !!m.disabled,
        priority: move.priority,
        desc: move.shortDesc || move.desc,
        flags: moveFlags(move),
        effectiveness: effectivenessOf(m.id, typing).shown,
        tera,
      };
    });
    const trapped = !!active.trapped;
    const switches: SwitchOption[] = trapped
      ? []
      : reqTeam
          .map((p, i) => ({slot: i + 1, teamIndex: teamIndex(i + 1), ok: !p.active && !fainted(i)}))
          .filter(s => s.ok)
          .map(({slot, teamIndex}) => ({slot, teamIndex}));
    return {kind: 'move', moves, canTera: active.canTerastallize, switches, trapped};
  }

  private result(): BattleResult {
    const [me, ai] = this.sim.sides;
    // Match on base species so form changes (Mimikyu-Busted, Ogerpon's Tera forms) still count as seen.
    // baseSpeciesForme, not speciesForme: a Ditto that fainted transformed still reads as what it copied.
    const base = (name: string) => Dex.species.get(name).baseSpecies;
    const seen = new Set(this.client.p2.team.map(p => base(p.baseSpeciesForme || p.speciesForme)));
    return {
      winner: this.sim.winner === PLAYER ? 'player' : this.sim.winner === AI ? 'ai' : 'tie',
      turns: this.sim.turn,
      myFainted: me.team.map(set => me.pokemon.find(p => p.set === set)!.fainted),
      aiRemaining: ai.pokemon.filter(p => !p.fainted).length,
      forfeited: this.forfeited,
      // Safe to reveal once the battle is over.
      aiTeam: ai.team.map(set => Dex.species.get(set.species).name),
      aiSeen: ai.team.map(set => seen.has(base(set.species))),
    };
  }
}

const splitLog = (text: string) => text.split('\n').filter(l => l.trim() !== '');

const sideOf = (ident?: string): TurnEvent['side'] =>
  ident?.startsWith('p1') ? 'me' : ident?.startsWith('p2') ? 'foe' : undefined;

const BOOST_COMMANDS = [
  '-boost', '-unboost', '-setboost', '-swapboost', '-copyboost', '-clearboost', '-clearallboost',
  '-clearpositiveboost', '-clearnegativeboost', '-invertboost',
];
const EVENT_KINDS: Record<string, TurnEventKind> = {
  switch: 'switch', drag: 'switch', replace: 'switch', faint: 'faint',
  '-damage': 'damage', '-heal': 'heal', '-status': 'status', '-curestatus': 'status',
  '-crit': 'crit', '-supereffective': 'supereffective', '-resisted': 'resisted', '-immune': 'immune',
  '-terastallize': 'tera',
  ...Object.fromEntries(BOOST_COMMANDS.map(c => [c, 'boost' as const])),
};

const GUARDS = /^move: (Protect|Quick Guard|Wide Guard|Crafty Shield|Mat Block|Max Guard|Psychic Terrain)$/;
const ABSORBERS =
  /^(ability: )?(Volt Absorb|Water Absorb|Dry Skin|Earth Eater|Flash Fire|Lightning Rod|Storm Drain|Motor Drive|Sap Sipper|Well-Baked Body|Wind Rider)$/;

// Every Protect variant blocks with `-activate|<target>|move: Protect`, which the parser turns into `-block`.
// Boosting absorbers (Sap Sipper, Storm Drain...) announce themselves with `-ability|<target>|<name>|boost`.
function moveOutcome([cmd, , effect]: string[], kwArgs: Record<string, unknown>, onTarget: boolean): TurnEvent['outcome'] {
  if (cmd === '-miss') return 'missed';
  if (cmd === '-fail') return 'failed';
  if (!onTarget) return undefined;
  const absorbLine = cmd === '-start' || cmd === '-ability';
  if (ABSORBERS.test(String(kwArgs.from ?? '')) || (absorbLine && ABSORBERS.test(effect ?? ''))) return 'absorbed';
  if ((cmd === '-block' || cmd === '-activate') && GUARDS.test(effect ?? '')) return 'blocked';
  if (cmd === '-immune') return 'immune';
  return undefined;
}

const isDirectHit = (e: TurnEvent, kwArgs: Record<string, unknown>) =>
  !kwArgs.from && (e.kind === 'damage' || (e.kind === 'sub' && e.action !== 'start'));

// When Illusion breaks, the client keeps a stale entry for the disguise (with Zoroark's HP and Tera).
// The real one is always tracked later, so keep the last entry per name.
function withoutIllusionGhosts(team: ClientPokemon[]): ClientPokemon[] {
  return team.filter((p, i) => !team.slice(i + 1).some(q => q.name === p.name));
}

// Random Battle sets have max PP Ups; moves copied by Transform have 5 PP. The client only tracks a range
// of PP used in Gen 3, where Pressure can go unannounced.
function foePP(m: ClientPokemon['moveSlots'][number]): {pp: number; maxpp: number} {
  const move = Dex.moves.get(m.id);
  const maxpp = m.virtual ? 5 : move.pp === 1 || move.noPPBoosts ? move.pp : move.pp * 8 / 5;
  const used = typeof m.ppUsed === 'number' ? m.ppUsed : m.ppUsed[0];
  return {pp: Math.max(0, maxpp - used), maxpp};
}

// The client sometimes stores an effect id like "itemlifeorb" (from "[from] item: Life Orb").
function itemName(id: string) {
  if (!id) return undefined;
  const plain = Dex.items.get(id);
  if (plain.exists) return plain.name;
  const stripped = Dex.items.get(id.replace(/^item/, ''));
  return stripped.exists ? stripped.name : undefined;
}

/** "Life Orb (knocked off)" for an item the client saw it lose, if it holds nothing now. */
function lostItem(p: ClientPokemon) {
  if (p.item) return undefined;
  const name = itemName(p.lastItem);
  return name && `${name} (${p.lastItemEffect || 'lost'})`;
}

function abilityName(view: ClientPokemon, id: string) {
  if (!id) return undefined;
  const plain = Dex.abilities.get(asOne(view, id));
  if (plain.exists) return plain.name;
  const stripped = Dex.abilities.get(id.replace(/^ability/, ''));
  return stripped.exists ? stripped.name : undefined;
}

// From public information only: base stat, level, Random Battle spreads and revealed modifiers. While its
// ability is unknown, also how fast it would be with one the field turns on.
function foeSpeed(ctx: PokemonContext, field: FieldContext, level: number, copied?: number, possibleAbilities?: string[]): SpeedEstimate {
  const [min, max] = copied === undefined ? speedRange(ctx.species, level) : [copied, copied];
  const mods = statModifiers(ctx, field).filter(m => m.stat === 'spe');
  const modifiers = [...(copied === undefined ? [] : ['Transformed']), ...mods.map(m => m.label)];
  const estimate: SpeedEstimate = mods.length
    ? {min, max, modifiedMin: applyModifiers(min, mods), modifiedMax: applyModifiers(max, mods), modifiers}
    : {min, max, modifiers};
  const maybe = (possibleAbilities ?? [])
    .flatMap(a => fieldAbilityModifiers(toID(a), ctx, field))
    .filter(m => m.stat === 'spe' && m.mult > 1);
  if (maybe.length) {
    const best = maybe.reduce((a, b) => (b.mult > a.mult ? b : a));
    estimate.ifAbility = {max: applyModifiers(max, [...mods, best]), abilities: maybe.map(m => m.label)};
  }
  return estimate;
}

/** The flag notes Showdown's move tooltip lists. */
function moveFlags(move: ReturnType<typeof Dex.moves.get>): string[] {
  const f = move.flags;
  const notes: string[] = [];
  if (f.contact) notes.push('Contact');
  if (f.sound) notes.push('Sound');
  if (f.powder) notes.push('Powder');
  if (f.punch) notes.push('Punch');
  if (f.slicing) notes.push('Slicing');
  if (f.pulse) notes.push('Pulse');
  if (f.bite) notes.push('Bite');
  if (f.bullet) notes.push('Bullet');
  if (f.wind) notes.push('Wind');
  const hitsTarget = !['self', 'allySide', 'foeSide', 'all', 'allies', 'allyTeam'].includes(move.target);
  if (hitsTarget && !f.protect) notes.push('Not blocked by Protect');
  if (hitsTarget && f.bypasssub && !f.sound) notes.push('Bypasses Substitute');
  if (f.reflectable) notes.push('Bounceable (Magic Bounce / Magic Coat)');
  return notes;
}

function nonZero(boosts: Record<string, number>) {
  return Object.fromEntries(Object.entries(boosts).filter(([, v]) => v));
}

const SHOWN_VOLATILES = new Set([
  'confusion', 'substitute', 'leechseed', 'taunt', 'encore', 'torment', 'yawn', 'perishsong',
  'curse', 'saltcure', 'focusenergy', 'protosynthesis', 'quarkdrive', 'flashfire', 'disable',
  'magnetrise', 'aquaring', 'ingrain', 'destinybond', 'partiallytrapped', 'trapped', 'charge', 'healblock',
  'throatchop', 'attract', 'glaiverush', 'syrupbomb', 'noretreat', 'slowstart', 'imprison', 'tarshot', 'smackdown',
  'uproar', 'stockpile', 'powertrick', 'mimic', 'dragoncheer',
]);

/** The client keys a binding move's trap by the move (magmastorm, infestation...), not "partiallytrapped". */
const BINDING = new Set<string>(Dex.moves.all().filter(m => m.volatileStatus === 'partiallytrapped').map(m => m.id));

function volatiles(p: ClientPokemon): ConditionView[] {
  return Object.keys(p.volatiles).flatMap(key => {
    // An ability's effect is keyed "ability:flashfire".
    const id = BINDING.has(key) ? 'partiallytrapped' : key.replace(/^ability:/, '');
    if (!SHOWN_VOLATILES.has(id)) return [];
    if (id === 'trapped' && p.volatiles.noretreat) return [];
    // Perish Song's count is the only volatile duration the client tracks.
    const d = id === 'perishsong' ? p.volatiles.perishsong.duration : undefined;
    const count = typeof d === 'number' ? d : undefined;
    const name = BINDING.has(key) ? Dex.moves.get(key).name : effectName(id);
    const layers = id === 'stockpile' ? p.volatiles.stockpile.level : undefined;
    return [{id, name, layers, turns: count ? {min: count, max: count} : undefined}];
  });
}

/** Effects with no condition of their own (Slow Start, Mimic) come back from Dex.conditions named by their id. */
function effectName(id: string) {
  if (id === 'trapped') return 'Trapped';
  for (const table of [Dex.conditions, Dex.moves, Dex.abilities]) {
    const effect = table.get(id);
    if (effect.exists && effect.name !== id) return effect.name;
  }
  return id;
}

interface Timed {minDuration: number; maxDuration: number}

// The client counts both ends down each turn, as Showdown's does: "5 or 8 turns" until the longer one is
// the only one left. Both 0: until removed.
function turnsLeft({minDuration: min, maxDuration: max}: Timed): ConditionView['turns'] {
  if (min && max && min !== max) return {min, max};
  const n = min || max;
  return n ? {min: n, max: n} : undefined;
}

function fieldView(field: ClientBattle['field']): BattleView['field'] {
  const {weather, terrain} = field;
  return {
    weather: weather && {id: toID(weather), name: weather, turns: turnsLeft(field.weatherState)},
    terrain: terrain && {id: `${toID(terrain)}terrain`, name: `${terrain} Terrain`, turns: turnsLeft(field.terrainState)},
    pseudoWeather: Object.entries(field.pseudoWeather).map(([id, state]) => ({
      id, name: Dex.conditions.get(id).name || id, turns: turnsLeft(state),
    })),
  };
}

/** The client files a future attack under its user's side; show it on the side it will hit. */
const FUTURE = new Set(['futuresight', 'doomdesire']);
type ClientConditions = Record<string, {name: string; level: number} & Timed>;

function sideConditions(own: ClientConditions, foe: ClientConditions): ConditionView[] {
  const conds = [
    ...Object.entries(own).filter(([id]) => !FUTURE.has(id)),
    ...Object.entries(foe).filter(([id]) => FUTURE.has(id)),
  ];
  return conds.map(([id, c]) => ({
    id, name: c.name, layers: c.level > 1 ? c.level : undefined, turns: turnsLeft(c),
  }));
}
