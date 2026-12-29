import type {Battle as ClientBattle, Pokemon as ClientPokemon} from '@pkmn/client';

type Kept = Pick<ClientPokemon, 'item' | 'itemEffect' | 'lastItem' | 'lastItemEffect' | 'hp' | 'status' | 'moveSlots'>;

const keep = (p: ClientPokemon): Kept => ({
  item: p.item, itemEffect: p.itemEffect, lastItem: p.lastItem, lastItemEffect: p.lastItemEffect, hp: p.hp, status: p.status,
  moveSlots: p.moveSlots.map(s => ({...s})),
});

const blank = (p: ClientPokemon): Kept => ({...keep(p), item: '', itemEffect: '', lastItem: '', lastItemEffect: '', hp: p.maxhp, status: undefined, moveSlots: []});

const used = (pp: ClientPokemon['moveSlots'][number]['ppUsed']) => (typeof pp === 'number' ? pp : pp[0]);

/**
 * Feeds one side's channel of the log to a client. When an Illusion breaks, the client leaves what Zoroark revealed
 * while disguised on its disguise; this files it under Zoroark and puts the disguise back as it was before.
 * A stint that showed a move its species can't have was a disguised Zoroark too: once it ends, it's undone the same way.
 */
export class IllusionAwareReader {
  /** Each active Pokémon as it was before it switched in, or null if it was new then. */
  private readonly before = new Map<ClientPokemon, Kept | null>();

  constructor(readonly client: ClientBattle, private readonly canHave: (species: string, move: string) => boolean = () => true) {}

  add(args: string[], kwArgs: Record<string, unknown>) {
    const [cmd, ident] = args;
    const side = /^p[12]/.test(ident ?? '') ? this.client.getSide(ident.slice(0, 2)) : null;
    if (side && (cmd === 'switch' || cmd === 'drag')) {
      const left = side.active[0];
      if (left && this.stintWasDisguise(left)) Object.assign(left, this.before.get(left) ?? blank(left));
      const kept = new Map(side.team.map(p => [p, keep(p)]));
      this.client.add(args as never, kwArgs as never);
      const entered = side.active[0];
      if (entered) this.before.set(entered, kept.get(entered) ?? null);
      return;
    }
    if (side && cmd === 'replace') {
      const disguise = side.active[0];
      this.client.add(args as never, kwArgs as never);
      const real = side.active[0];
      if (disguise && real && disguise !== real) this.unmask(disguise, real);
      return;
    }
    this.client.add(args as never, kwArgs as never);
  }

  private stintWasDisguise(p: ClientPokemon) {
    const earlier = this.before.get(p)?.moveSlots ?? [];
    return p.moveSlots.some(slot => {
      if (slot.virtual || slot.id === 'struggle') return false;
      const old = earlier.find(s => s.id === slot.id);
      return (!old || used(slot.ppUsed) > used(old.ppUsed)) && !this.canHave(p.speciesForme, slot.id);
    });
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
  }
}
