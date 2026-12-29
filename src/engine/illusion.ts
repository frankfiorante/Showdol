import type {Battle as ClientBattle, Pokemon as ClientPokemon, Side as ClientSide} from '@pkmn/client';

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
export const OWN_ITEM_EFFECTS = ['', 'frisked', 'harvested'];

/** Whether what it holds, if anything is known, is the item it started with. */
const holdsOwnItem = (p: ClientPokemon) => !p.lastItem && (!p.item || OWN_ITEM_EFFECTS.includes(p.itemEffect));

const used = (pp: ClientPokemon['moveSlots'][number]['ppUsed']) => (typeof pp === 'number' ? pp : pp[0]);

const hasIllusion = (p: ClientPokemon) => Object.values(p.species.abilities).includes('Illusion');

const SWAPS = ['move: Trick', 'move: Switcheroo'];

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

  constructor(readonly client: ClientBattle, private readonly onlyIllusionCouldShow: (species: string, move: string) => boolean = () => false) {}

  add(args: string[], kwArgs: Record<string, unknown>) {
    // A line can name a benched Pokémon this side has never seen, as Revival Blessing does a Zoroark that fainted in
    // disguise; the client can't look it up. Its switch-in will bring it in with its details.
    if (args.some(arg => this.unseen(arg))) return;
    const [cmd, ident] = args;
    const side = /^p[12]/.test(ident ?? '') ? this.client.getSide(ident.slice(0, 2)) : null;
    if (side && (cmd === 'switch' || cmd === 'drag')) {
      const left = side.active[0];
      if (left && this.stintWasDisguise(left)) this.undoStint(left);
      this.leadStillIn.delete(side);
      const kept = new Map(side.team.map(p => [p, keep(p)]));
      this.client.add(args as never, kwArgs as never);
      const entered = side.active[0];
      // The client can't match a Zoroark posing as the Pokémon it replaces to that one, which is still in then, so it
      // takes it for a new one and drops the real one: the new one takes over what the real one had shown.
      const dropped = left && entered && left !== entered && !side.team.includes(left) ? left : undefined;
      if (entered && dropped) this.adopt(entered, dropped, kept.get(dropped)!);
      if (entered) this.before.set(entered, kept.get(dropped ?? entered) ?? null);
      if (entered && !this.leads.has(side)) {
        this.leads.set(side, entered);
        this.leadStillIn.add(side);
      }
      return;
    }
    if (side && cmd === 'replace') {
      const disguise = side.active[0];
      this.client.add(args as never, kwArgs as never);
      const real = side.active[0];
      if (disguise && real && disguise !== real) this.unmask(disguise, real);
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
    // The sim logs a disguised Zoroark's faint under its disguise's name unless a hit broke the Illusion first.
    if (side && cmd === 'faint') {
      const fainted = side.active[0];
      const disguised = !!fainted && this.stintWasDisguise(fainted);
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
      }
      return;
    }
    this.client.add(args as never, kwArgs as never);
  }

  /** Whether it was its side's first Pokémon in, as far as this side can tell. */
  isLead(p: ClientPokemon) {
    return this.leads.get(p.side) === p;
  }

  private unseen(arg: unknown) {
    const benched = typeof arg === 'string' && /^(p[12]): /.exec(arg);
    return !!benched && !this.client.getSide(benched[1] as never).team.some(p => p.originalIdent === arg);
  }

  private stintWasDisguise(p: ClientPokemon) {
    if (!this.zoroarkMayBeHidden(p)) return false;
    const earlier = this.before.get(p)?.moveSlots ?? [];
    return p.moveSlots.some(slot => {
      if (slot.virtual || slot.id === 'struggle') return false;
      const old = earlier.find(s => s.id === slot.id);
      return (!old || used(slot.ppUsed) > used(old.ppUsed)) && this.onlyIllusionCouldShow(p.speciesForme, slot.id);
    });
  }

  /** Whether p's side may have a Pokémon with Illusion that could be posing as it: unseen, or seen and still standing. */
  private zoroarkMayBeHidden(p: ClientPokemon) {
    const {side} = p;
    return side.team.length < side.totalPokemon || side.team.some(q => q !== p && !q.fainted && hasIllusion(q));
  }

  /** The one Pokémon with Illusion already seen on p's side and still standing, which must be what posed as p. */
  private knownIllusion(p: ClientPokemon) {
    const standing = p.side.team.filter(q => q !== p && !q.fainted && hasIllusion(q));
    return standing.length === 1 ? standing[0] : undefined;
  }

  private adopt(into: ClientPokemon, from: ClientPokemon, was: Kept) {
    const {moveSlots, item, itemEffect, lastItem, lastItemEffect} = was;
    Object.assign(into, {moveSlots: moveSlots.map(s => ({...s})), item, itemEffect, lastItem, lastItemEffect});
    [into.ability, into.baseAbility] = [from.ability, from.baseAbility];
    if (this.leads.get(from.side) === from) this.leads.set(from.side, into);
  }

  private undoStint(p: ClientPokemon) {
    Object.assign(p, this.before.get(p) ?? blank(p));
    if (this.leadStillIn.has(p.side)) this.leads.set(p.side, null);
  }

  private unmask(disguise: ClientPokemon, real: ClientPokemon) {
    const was = this.before.get(disguise) ?? blank(disguise);
    for (const slot of disguise.moveSlots) {
      if (slot.virtual) continue;
      const old = was.moveSlots.find(s => s.id === slot.id);
      const extra = used(slot.ppUsed) - (old ? used(old.ppUsed) : 0);
      if (!old || extra > 0) real.rememberMove(slot.name, extra);
    }
    if (disguise.item !== was.item && !real.item) [real.item, real.itemEffect] = [disguise.item, disguise.itemEffect];
    if (disguise.lastItem !== was.lastItem) [real.lastItem, real.lastItemEffect] = [disguise.lastItem, disguise.lastItemEffect];
    Object.assign(disguise, was);
    if (this.leadStillIn.has(disguise.side)) this.leads.set(disguise.side, real);
  }
}
