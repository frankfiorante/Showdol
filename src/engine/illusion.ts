import type {Battle as ClientBattle, Pokemon as ClientPokemon} from '@pkmn/client';

type Kept = Pick<ClientPokemon, 'item' | 'itemEffect' | 'lastItem' | 'lastItemEffect' | 'hp' | 'status' | 'moveSlots'>;

const keep = (p: ClientPokemon): Kept => ({
  item: p.item, itemEffect: p.itemEffect, lastItem: p.lastItem, lastItemEffect: p.lastItemEffect, hp: p.hp, status: p.status,
  moveSlots: p.moveSlots.map(s => ({...s})),
});

const used = (pp: ClientPokemon['moveSlots'][number]['ppUsed']) => (typeof pp === 'number' ? pp : pp[0]);

/**
 * Feeds one side's channel of the log to a client. When an Illusion breaks, the client leaves what Zoroark revealed
 * while disguised on its disguise; this files it under Zoroark and puts the disguise back as it was before.
 */
export class IllusionAwareReader {
  /** Each active Pokémon as it was before it switched in, or null if it was new then. */
  private readonly before = new Map<ClientPokemon, Kept | null>();

  constructor(readonly client: ClientBattle) {}

  add(args: string[], kwArgs: Record<string, unknown>) {
    const [cmd, ident] = args;
    const side = /^p[12]/.test(ident ?? '') ? this.client.getSide(ident.slice(0, 2)) : null;
    if (side && (cmd === 'switch' || cmd === 'drag')) {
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

  /** Ids of the moves it has revealed since it last switched in. */
  movesSinceSwitchIn(p: ClientPokemon): Set<string> {
    const earlier = new Set(this.before.get(p)?.moveSlots.map(s => s.id));
    return new Set(p.moveSlots.filter(s => !earlier.has(s.id)).map(s => s.id));
  }

  private unmask(disguise: ClientPokemon, real: ClientPokemon) {
    const was = this.before.get(disguise) ?? {...keep(disguise), item: '', itemEffect: '', lastItem: '', lastItemEffect: '', hp: disguise.maxhp, status: undefined, moveSlots: []};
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
