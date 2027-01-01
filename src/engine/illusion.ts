import type {Battle as ClientBattle, Pokemon as ClientPokemon, Side as ClientSide} from '@pkmn/client';
import {CHOICE_ITEMS, RuleOutWatch, addRuledOut, locksWork, noneRuledOut, type RuledOut} from '@/engine/rule-outs';

type Kept = Pick<ClientPokemon,
  'item' | 'itemEffect' | 'lastItem' | 'lastItemEffect' | 'hp' | 'status' | 'statusState' | 'moveSlots' | 'terastallized' | 'details' | 'searchid'>;

const keep = (p: ClientPokemon): Kept => ({
  item: p.item, itemEffect: p.itemEffect, lastItem: p.lastItem, lastItemEffect: p.lastItemEffect, hp: p.hp, status: p.status,
  statusState: {...p.statusState}, moveSlots: p.moveSlots.map(s => ({...s})),
  terastallized: p.terastallized, details: p.details, searchid: p.searchid,
});

// Terastallizing adds the type to the details the client matches switch-ins by, so a disguise left with it would
// no longer match the real Pokémon when it comes in.
const withoutTera = <T extends string>(details: T) => details.replace(/, tera:[a-z]+/i, '') as T;

const blank = (p: ClientPokemon): Kept => ({
  ...keep(p), item: '', itemEffect: '', lastItem: '', lastItemEffect: '', hp: p.maxhp, status: undefined,
  statusState: {sleepTurns: 0, toxicTurns: 0}, moveSlots: [],
  terastallized: undefined, details: withoutTera(p.details), searchid: withoutTera(p.searchid),
});

/** How the client marks an item a Pokémon shows that it started with. Not "found", which Pickup gives another's item. */
export const OWN_ITEM_EFFECTS = ['', 'frisked', 'harvested', 'disturbed'];

/** Whether what it holds, if anything is known, is the item it started with. */
const holdsOwnItem = (p: ClientPokemon) => !p.lastItem && (!p.item || OWN_ITEM_EFFECTS.includes(p.itemEffect));

/** As the client marks a Pokémon that Terastallizes, so its switch-ins still match it. */
function terastallize(p: ClientPokemon, type: NonNullable<ClientPokemon['terastallized']>) {
  p.terastallized = type;
  p.details = `${p.details}, tera:${type}` as ClientPokemon['details'];
  p.searchid = `${p.searchid}, tera:${type}` as ClientPokemon['searchid'];
}

const used = (pp: ClientPokemon['moveSlots'][number]['ppUsed']) => (typeof pp === 'number' ? pp : pp[0]);

const hasIllusion = (p: ClientPokemon) => Object.values(p.species.abilities).includes('Illusion');

const SWAPS = ['move: Trick', 'move: Switcheroo'];

/** What Random Battles give each species, to tell it from a Zoroark posing as it. */
export interface IllusionClues {
  /** Whether only a Pokémon with Illusion posing as the species could have shown the move. */
  move(species: string, move: string): boolean;
  /** Whether the species, and whether a Pokémon with Illusion, can Terastallize into the type. */
  tera(species: string, type: string): {species: boolean; illusion: boolean};
}

const noClues: IllusionClues = {move: () => false, tera: () => ({species: true, illusion: false})};

/** What a Pokémon has shown since it last switched in. */
export interface Stint extends Pick<Kept, 'item' | 'itemEffect' | 'lastItem' | 'terastallized'> {
  /** Moves it has shown, used or not. */
  shown: string[];
  /** The PP it has spent on each move. */
  ppUsed: Record<string, number>;
  /** The moves it has used while a Choice item, or Gorilla Tactics, could have locked it. */
  lockable: Lockable;
  /** What it has been shown not to have since it came in. */
  ruledOut: RuledOut;
}

export interface Lockable {
  item: string[];
  ability: string[];
}

/**
 * Feeds one side's channel of the log to a client. When an Illusion breaks, the client leaves what Zoroark revealed
 * while disguised on its disguise; this files it under Zoroark and puts the disguise back as it was before.
 * A stint that showed a move only a disguised Zoroark could have was one too: once it ends, it's undone the same way.
 */
export class IllusionAwareReader {
  /** Each active Pokémon as it was before it switched in, or null if it was new then. */
  private readonly before = new Map<ClientPokemon, Kept | null>();
  /** Each side's lead, or null once it's known to have been a disguise whose Zoroark hasn't been seen. */
  private readonly leads = new Map<ClientSide, ClientPokemon | null>();
  /** Sides whose lead hasn't switched out yet, so a disguise undone now was the lead's. */
  private readonly leadStillIn = new Set<ClientSide>();
  /** At a Trick or Switcheroo, the active Pokémon that held their own items, so what each gives is its own. */
  private swappers = new Set<ClientPokemon>();
  /** The PP each active Pokémon has spent on each move since it came in, which a restore like Lunar Dance doesn't undo. */
  private readonly spent = new Map<ClientPokemon, Record<string, number>>();
  /** The moves each active Pokémon has used since it came in while a Choice item, or Gorilla Tactics, could lock it. */
  private readonly lockable = new Map<ClientPokemon, Lockable>();
  /** What each active Pokémon has shown of its items since it came in, even what its disguise was known to hold. */
  private readonly itemsShown = new Map<ClientPokemon, Partial<Pick<Kept, 'item' | 'itemEffect' | 'lastItem' | 'lastItemEffect'>>>();
  /** Active Pokémon that came in with a Tera other than theirs, or none, which only a Zoroark posing as one does. */
  private readonly teraMissing = new Set<ClientPokemon>();
  /** Pokémon whose Tera was shown while a Zoroark could have been posing as them, so may have been the Zoroark's. */
  private readonly teraMaybeIllusion = new Set<ClientPokemon>();
  /** What each Pokémon has been shown not to have, in the stints a Zoroark can't have been posing as it. */
  private readonly ruledOutBefore = new Map<ClientPokemon, RuledOut>();
  /** What each active Pokémon has been shown not to have since it came in. */
  private readonly ruledOutNow = new Map<ClientPokemon, RuledOut>();
  private readonly watch: RuleOutWatch;

  constructor(readonly client: ClientBattle, private readonly clues: IllusionClues = noClues) {
    this.watch = new RuleOutWatch(client, (p, kind, ids) => this.ruleOut(p, {...noneRuledOut(), [kind]: ids}), p => this.disguiseGivenAway(p));
  }

  add(args: string[], kwArgs: Record<string, unknown>) {
    // A line can name a benched Pokémon this side has never seen, as Revival Blessing does a Zoroark that fainted in
    // disguise; the client can't look it up. Its switch-in will bring it in with its details.
    if (args.some(arg => this.unseen(arg))) return;
    const actives = [this.client.p1.active[0], this.client.p2.active[0]].filter(p => !!p) as ClientPokemon[];
    const pp = new Map(actives.map(p => [p, new Map(p.moveSlots.map(s => [s.id, used(s.ppUsed)]))]));
    const items = new Map(actives.map(p => [p, [p.item, p.lastItem]]));
    const locks = new Map(actives.map(p => [p, locksWork(this.client, p)]));
    // Gorilla Tactics starts unlocked when Neutralizing Gas lifts; a Choice lock outlasts Magic Room and Embargo.
    for (const [p, works] of locks) if (!works.ability) this.lockable.get(p)?.ability.splice(0);
    this.watch.before(args);
    this.read(args, kwArgs);
    this.watch.after(args, kwArgs);
    for (const [p, was] of pp) {
      const spent = this.spent.get(p);
      const lockable = this.lockable.get(p);
      if (!spent || !lockable) continue;
      for (const slot of p.moveSlots) {
        const gain = used(slot.ppUsed) - (was.get(slot.id) ?? 0);
        if (gain <= 0) continue;
        spent[slot.id] = (spent[slot.id] ?? 0) + gain;
        const works = locks.get(p)!;
        if (works.item && !lockable.item.includes(slot.id)) lockable.item.push(slot.id);
        if (works.ability && !lockable.ability.includes(slot.id)) lockable.ability.push(slot.id);
        if (lockable.item.length > 1 && !p.item && !p.lastItem) this.ruleOut(p, {items: CHOICE_ITEMS, abilities: []});
        if (lockable.ability.length > 1 && !p.ability && !p.baseAbility) this.ruleOut(p, {items: [], abilities: ['gorillatactics']});
      }
    }
    // A Choice lock holds only a move still in the moveset, which Transform replaces, so it can lock afresh after.
    if (args[0] === '-transform' && /^p[12][a-z]: /.test(args[1] ?? '')) {
      const transformed = this.client.getPokemon(args[1] as never);
      if (transformed && this.lockable.has(transformed)) this.lockable.set(transformed, {item: [], ability: []});
    }
    // A line from an item names its holder: first on -item and -enditem, else as [of] if it hurt or helped another.
    const fromItem = String(kwArgs.from ?? '').startsWith('item:');
    const holder = args[0] === '-item' || args[0] === '-enditem' ? args[1] : fromItem ? kwArgs.of ?? args[1] : undefined;
    for (const [p, [item, lastItem]] of items) {
      const shown = this.itemsShown.get(p);
      if (!shown) continue;
      const reveal = typeof holder === 'string' && /^p[12][a-z]: /.test(holder) && this.client.getPokemon(holder as never) === p;
      if (p.item !== item || (reveal && p.item)) Object.assign(shown, {item: p.item, itemEffect: p.itemEffect});
      if (p.lastItem !== lastItem || (reveal && !p.item && p.lastItem)) Object.assign(shown, {lastItem: p.lastItem, lastItemEffect: p.lastItemEffect});
    }
  }

  private read(args: string[], kwArgs: Record<string, unknown>) {
    const [cmd, ident] = args;
    const side = /^p[12]/.test(ident ?? '') ? this.client.getSide(ident.slice(0, 2)) : null;
    if (side && (cmd === 'switch' || cmd === 'drag')) {
      const left = side.active[0];
      if (left && this.disguiseGivenAway(left)) {
        const zoroark = this.knownIllusion(left);
        if (zoroark) {
          // As the client does when an Illusion breaks: what showed of the disguise on the field was the Zoroark's.
          Object.assign(zoroark, {hp: left.hp, status: left.status, statusState: {...left.statusState}});
          if (left.terastallized && !zoroark.terastallized) terastallize(zoroark, left.terastallized);
          this.unmask(left, zoroark);
        } else {
          this.undoStint(left);
        }
      } else if (left) {
        this.keepRuledOut(left);
      }
      this.leadStillIn.delete(side);
      const kept = new Map(side.team.map(p => [p, keep(p)]));
      // Illusion shows the disguise's details with the Zoroark's own Tera, which the client can't match when only one of
      // them Terastallized, so it would add a second one; it's matched to the known one, and its Tera put right after.
      const tera = /, tera:([a-z]+)/i.exec(args[2] ?? '')?.[1];
      const lookalike = this.teraLookalike(side, ident, args[2] ?? '');
      // Coming in without a Tera it was seen with gives nothing away if a Zoroark may have shown that one.
      const teraInDoubt = !!lookalike?.terastallized && this.teraMaybeIllusion.has(lookalike);
      this.client.add((lookalike ? [cmd, ident, lookalike.details, ...args.slice(3)] : args) as never, kwArgs as never);
      const entered = side.active[0];
      if (entered && lookalike) entered.terastallized = tera as ClientPokemon['terastallized'];
      // The client can't match a Zoroark posing as the Pokémon it replaces to that one, which is still in then, so it
      // takes it for a new one and drops the real one: the new one takes over what the real one had shown.
      const dropped = left && entered && left !== entered && !side.team.includes(left) ? left : undefined;
      if (entered && dropped) this.adopt(entered, dropped, kept.get(dropped)!);
      if (entered) this.before.set(entered, kept.get(dropped ?? entered) ?? null);
      if (entered) this.spent.set(entered, {});
      if (entered) this.lockable.set(entered, {item: [], ability: []});
      if (entered) this.itemsShown.set(entered, {});
      if (entered) this.ruledOutNow.set(entered, noneRuledOut());
      if (entered && lookalike && !hasIllusion(entered) && !teraInDoubt) this.teraMissing.add(entered);
      else if (entered) this.teraMissing.delete(entered);
      if (entered && !this.leads.has(side)) {
        this.leads.set(side, entered);
        this.leadStillIn.add(side);
      }
      return;
    }
    if (side && cmd === 'replace') {
      const disguise = side.active[0];
      const kept = new Map(side.team.map(p => [p, keep(p)]));
      // The sim leaves the Tera out of a broken Illusion's details, which a Zoroark known to have Terastallized has.
      const lookalike = this.teraLookalike(side, ident, args[2] ?? '');
      this.client.add((lookalike ? [cmd, ident, lookalike.details, ...args.slice(3)] : args) as never, kwArgs as never);
      const real = side.active[0];
      if (disguise && real && disguise !== real) {
        this.spent.set(real, {...this.spent.get(disguise)});
        const lockable = this.lockable.get(disguise);
        this.lockable.set(real, {item: [...lockable?.item ?? []], ability: [...lockable?.ability ?? []]});
        this.itemsShown.set(real, {...this.itemsShown.get(disguise)});
        this.ruledOutNow.set(real, noneRuledOut());
        this.unmask(disguise, real);
        this.before.set(real, kept.get(real) ?? null);
      }
      return;
    }
    if (cmd === '-activate' && SWAPS.includes(args[2])) {
      this.swappers = new Set([this.client.p1.active[0], this.client.p2.active[0]].filter(p => !!p && holdsOwnItem(p)) as ClientPokemon[]);
    }
    // The client forgets what a Pokémon gave away in a swap, though the one it went to shows it.
    if (side && cmd === '-item' && SWAPS.includes(kwArgs.from as string)) {
      const giver = side.foe.active[0];
      this.client.add(args as never, kwArgs as never);
      if (giver && this.swappers.has(giver) && !giver.lastItem) [giver.lastItem, giver.lastItemEffect] = [side.active[0]!.item, 'given away'];
      return;
    }
    // Poltergeist shows what it holds, even an item it's already known to have been given.
    if (side && cmd === '-activate' && args[2] === 'move: Poltergeist') {
      const target = side.active[0];
      const [item, itemEffect] = [target?.item, target?.itemEffect];
      this.client.add(args as never, kwArgs as never);
      if (target && item && target.item === item) target.itemEffect = itemEffect!;
      return;
    }
    if (side && cmd === '-terastallize') {
      const terastallizing = side.active[0];
      this.client.add(args as never, kwArgs as never);
      const could = terastallizing && this.clues.tera(terastallizing.speciesForme, args[2]);
      if (could && could.illusion && !hasIllusion(terastallizing) && this.zoroarkMayBeHidden(terastallizing)) this.teraMaybeIllusion.add(terastallizing);
      return;
    }
    // The sim logs a disguised Zoroark's faint under its disguise's name unless a hit broke the Illusion first.
    if (side && cmd === 'faint') {
      const fainted = side.active[0];
      const disguised = !!fainted && this.disguiseGivenAway(fainted);
      this.client.add(args as never, kwArgs as never);
      if (fainted && disguised) {
        const zoroark = this.knownIllusion(fainted);
        if (zoroark) {
          this.unmask(fainted, zoroark);
          [zoroark.fainted, zoroark.hp] = [true, 0];
        } else {
          this.undoStint(fainted);
        }
        fainted.fainted = false;
      } else if (fainted) {
        this.keepRuledOut(fainted);
      }
      return;
    }
    this.client.add(args as never, kwArgs as never);
  }

  /** Whether it was its side's first Pokémon in, as far as this side can tell. */
  isLead(p: ClientPokemon) {
    return this.leads.get(p.side) === p;
  }

  /** Whether this stint is its side's first, so the Pokémon in now, disguised or not, led. */
  ledThisStint(p: ClientPokemon) {
    return this.isLead(p) && this.leadStillIn.has(p.side);
  }

  stint(p: ClientPokemon): Stint {
    const was = this.before.get(p);
    const earlier = was?.moveSlots ?? [];
    const moves = p.moveSlots.filter(slot => !slot.virtual && slot.id !== 'struggle');
    const spent = this.spent.get(p) ?? {};
    const usedNow = (slot: ClientPokemon['moveSlots'][number]) => (spent[slot.id] ?? 0) > 0;
    const items = this.itemsShown.get(p) ?? {};
    return {
      shown: moves.filter(slot => !earlier.some(s => s.id === slot.id) || usedNow(slot)).map(s => s.id),
      ppUsed: {...spent},
      lockable: this.lockable.get(p) ?? {item: [], ability: []},
      ruledOut: addRuledOut(noneRuledOut(), this.ruledOutNow.get(p) ?? noneRuledOut()),
      item: items.item ?? '',
      itemEffect: items.itemEffect ?? '',
      lastItem: items.lastItem ?? '',
      terastallized: (was && p.terastallized === was.terastallized ? undefined : p.terastallized) || undefined,
    };
  }

  /** How p looked as its stint began, or null if it was new then: before a Zoroark posing as it showed anything. */
  beforeStint(p: ClientPokemon) {
    return this.before.get(p) ?? null;
  }

  /** Whether p's stint so far showed what only a Zoroark posing as it could: a move, or coming in with another Tera. */
  disguiseGivenAway(p: ClientPokemon) {
    if (!this.zoroarkMayBeHidden(p)) return false;
    const {shown, terastallized} = this.stint(p);
    const could = terastallized && this.clues.tera(p.speciesForme, terastallized);
    return this.teraMissing.has(p) || (!!could && !could.species && could.illusion) ||
      shown.some(move => this.clues.move(p.speciesForme, move));
  }

  /** The one Pokémon with Illusion already seen on p's side and still standing, which must be what posed as p. */
  knownIllusion(p: ClientPokemon) {
    const standing = p.side.team.filter(q => q !== p && !q.fainted && hasIllusion(q));
    return standing.length === 1 ? standing[0] : undefined;
  }

  /** What it has been shown not to have: in this stint, and in earlier ones that can't have been a Zoroark posing as it. */
  ruledOut(p: ClientPokemon): RuledOut {
    return addRuledOut(addRuledOut(noneRuledOut(), this.ruledOutBefore.get(p) ?? noneRuledOut()), this.ruledOutNow.get(p) ?? noneRuledOut());
  }

  private ruleOut(p: ClientPokemon, ruledOut: RuledOut) {
    if (p.side.active[0] !== p) return;
    if (!this.ruledOutNow.has(p)) this.ruledOutNow.set(p, noneRuledOut());
    addRuledOut(this.ruledOutNow.get(p)!, ruledOut);
  }

  /** Files what its stint showed it doesn't have under the Pokémon that was really in: itself, or its Zoroark. */
  private keepRuledOut(p: ClientPokemon, under = p) {
    if (!this.ruledOutBefore.has(under)) this.ruledOutBefore.set(under, noneRuledOut());
    const {items, abilities} = this.ruledOutNow.get(p) ?? noneRuledOut();
    // A disguise's stint can't rule out what its Zoroark is already known to have had, only what it holds then.
    const known = {items: under.item || under.lastItem ? [] : items, abilities: under.ability || under.baseAbility ? [] : abilities};
    addRuledOut(this.ruledOutBefore.get(under)!, under === p ? {items, abilities} : known);
    this.ruledOutNow.delete(p);
  }

  /** The team member a switch-in matches in all but its Tera. */
  private teraLookalike(side: ClientSide, ident: string, details: string) {
    const searchid = `${ident.replace(/^(p[12])[a-z]:/, '$1:')}|${details}`;
    return side.team.find(q => !q.fainted && q.searchid !== searchid && withoutTera(q.searchid) === withoutTera(searchid));
  }

  private unseen(arg: unknown) {
    const benched = typeof arg === 'string' && /^(p[12]): /.exec(arg);
    return !!benched && !this.client.getSide(benched[1] as never).team.some(p => p.originalIdent === arg);
  }

  /** Whether p's side may have a Pokémon with Illusion that could be posing as it: unseen, or seen and still standing. */
  private zoroarkMayBeHidden(p: ClientPokemon) {
    const {side} = p;
    return side.team.length < side.totalPokemon || side.team.some(q => q !== p && !q.fainted && hasIllusion(q));
  }

  private adopt(into: ClientPokemon, from: ClientPokemon, was: Kept) {
    const {moveSlots, item, itemEffect, lastItem, lastItemEffect, statusState, terastallized} = was;
    Object.assign(into, {
      moveSlots: moveSlots.map(s => ({...s})), item, itemEffect, lastItem, lastItemEffect, statusState: {...statusState}, terastallized,
    });
    [into.ability, into.baseAbility] = [from.ability, from.baseAbility];
    this.ruledOutBefore.set(into, this.ruledOut(from));
    if (this.leads.get(from.side) === from) this.leads.set(from.side, into);
  }

  private undoStint(p: ClientPokemon) {
    Object.assign(p, this.before.get(p) ?? blank(p));
    this.ruledOutNow.delete(p);
    if (this.leadStillIn.has(p.side)) this.leads.set(p.side, null);
  }

  private unmask(disguise: ClientPokemon, real: ClientPokemon) {
    const was = this.before.get(disguise) ?? blank(disguise);
    const spent = this.spent.get(disguise) ?? {};
    for (const slot of disguise.moveSlots) {
      if (slot.virtual) continue;
      const extra = spent[slot.id] ?? 0;
      if (!was.moveSlots.some(s => s.id === slot.id) || extra > 0) real.rememberMove(slot.name, extra);
    }
    const shown = this.itemsShown.get(disguise) ?? {};
    // What it was last seen holding in the stint is what it holds now, even nothing once it lost an item.
    if (shown.item !== undefined || shown.lastItem) [real.item, real.itemEffect] = [shown.item ?? '', shown.itemEffect ?? ''];
    if (shown.lastItem) [real.lastItem, real.lastItemEffect] = [shown.lastItem, shown.lastItemEffect ?? ''];
    this.keepRuledOut(disguise, real);
    Object.assign(disguise, was);
    if (this.leadStillIn.has(disguise.side)) this.leads.set(disguise.side, real);
  }
}
