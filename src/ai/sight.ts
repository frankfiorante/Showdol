import {Battle, Pokemon, Teams, extractChannelMessages, toID, type PRNGSeed, type Side} from '@pkmn/sim';
import {Battle as ClientBattle, type Pokemon as ClientPokemon} from '@pkmn/client';
import {Protocol} from '@pkmn/protocol';
import {clientSets, gens} from '@/engine/gens';
import {IllusionAwareReader} from '@/engine/illusion';
import {FORMAT} from '@/engine/puzzle';
import {likelySet, onlyIllusionCouldShow, type Seen} from './sets';

/** One side's view of the battle: its own channel of the log, the same as a Showdown player gets. */
export class Sight {
  private readonly client: ClientBattle;
  private readonly reader: IllusionAwareReader;
  private cursor = 0;

  constructor(private readonly side: Side) {
    this.client = new ClientBattle(gens, side.id as never, clientSets(side.id as 'p1' | 'p2', side.team) as never);
    this.reader = new IllusionAwareReader(this.client, onlyIllusionCouldShow);
  }

  catchUp() {
    const {log} = this.side.battle;
    const fresh = log.slice(this.cursor);
    this.cursor = log.length;
    const channel = (this.side.n + 1) as 1 | 2;
    for (const line of extractChannelMessages(fresh.join('\n'), [channel])[channel]) {
      const {args, kwArgs} = Protocol.parseBattleLine(line);
      this.reader.add(args as string[], kwArgs as Record<string, unknown>);
    }
  }

  /** The foe's active Pokémon as this side can judge it, or null if there isn't one. */
  foeActive(): SeenFoe | null {
    const real = this.side.foe.active[0];
    const view = this.client[this.side.foe.id as 'p1' | 'p2'].active[0];
    if (!real?.hp || !view) return null;
    const shown = seen(view, this.reader.isLead(view));
    const mon = real.transformed ? transformed(real, view, shown) : guess(real, view, shown);
    return {mon, sleepAttempts: view.statusState.sleepTurns};
  }
}

export interface SeenFoe {
  /** The likeliest set for what's shown, with the battle state anyone can see. */
  mon: Pokemon;
  /** Turns it has tried to move while asleep. */
  sleepAttempts: number;
}

function seen(view: ClientPokemon, lead: boolean): Seen {
  const originalItem = view.item && ['', 'found', 'frisked'].includes(view.itemEffect) ? view.item : view.lastItem || undefined;
  return {
    moves: view.moveSlots.filter(s => !s.virtual && s.id !== 'struggle').map(s => s.id),
    ability: view.baseAbility || view.ability || undefined,
    item: originalItem,
    teraType: view.terastallized || undefined,
    lead,
  };
}

/** The item it holds now: known, known to be gone, or the likely set's. */
function heldItem(view: ClientPokemon, likely: string) {
  if (view.item) return view.item;
  return view.lastItem ? '' : likely;
}

// Transform copies the AI's own Pokémon's species, stats, moves and ability, but not the item, HP or Tera type.
function transformed(real: Pokemon, view: ClientPokemon, shown: Seen): Pokemon {
  const likely = likelySet(view.baseSpeciesForme, shown);
  const hidden: Record<string | symbol, unknown> = {
    item: toID(heldItem(view, likely?.item ?? '')),
    hp: Math.max(1, Math.round((view.hp / view.maxhp) * real.maxhp)),
    ...(!real.terastallized && {teraType: likely?.teraType ?? real.baseSpecies.types[0]}),
    // Copies, so the sim's handlers record this proxy as their holder in states the real battle never sees.
    statusState: {...real.statusState},
    abilityState: {...real.abilityState},
    itemState: {...real.itemState},
    speciesState: {...real.speciesState},
    volatiles: Object.fromEntries(Object.entries(real.volatiles).map(([id, state]) => [id, {...state}])),
  };
  return new Proxy(real, {get: (t, k, r) => (k in hidden ? hidden[k] : Reflect.get(t, k, r))});
}

// Built on a battle of its own, so making one never touches the real battle (the constructor can draw from its PRNG).
let scratch: Side | null = null;
function scratchSide() {
  if (!scratch) {
    const battle = new Battle({formatid: FORMAT as never, seed: 'sodium,00000000000000000000000000000000' as PRNGSeed});
    battle.setPlayer('p1', {name: 'Scratch', team: Teams.pack([{species: 'Mew', moves: ['pound'], level: 50} as never])});
    scratch = battle.sides[0];
  }
  return scratch;
}

function build(species: string, view: ClientPokemon, real: Pokemon, s: Seen) {
  const likely = likelySet(species, s);
  const set = {
    name: real.name,
    species,
    level: view.level,
    gender: view.gender || 'M',
    moves: likely?.moves ?? (s.moves.length ? s.moves : ['struggle']),
    ability: view.ability || likely?.ability || 'No Ability',
    item: heldItem(view, likely?.item ?? ''),
    teraType: s.teraType ?? likely?.teraType ?? real.species.types[0],
    evs: likely?.evs ?? {hp: 85, atk: 85, def: 85, spa: 85, spd: 85, spe: 85},
    ivs: likely?.ivs ?? {hp: 31, atk: 31, def: 31, spa: 31, spd: 31, spe: 31},
  };
  return new Pokemon(set as never, scratchSide());
}

// The guess supplies everything hidden (moves, item, ability, stats); everything else is what shows on the field.
function guess(real: Pokemon, view: ClientPokemon, shown: Seen): Pokemon {
  let mon: Pokemon;
  try {
    mon = build(view.speciesForme, view, real, shown);
  } catch {
    mon = build(view.baseSpeciesForme, view, real, shown);
  }
  const itemKnown = toID(view.item) === real.item;
  const abilityKnown = toID(view.ability || view.baseAbility) === real.ability;
  // Choice items, Assault Vest and Gorilla Tactics disable moves too, which would give away an unrevealed one.
  const hiddenCauses = new Set([itemKnown ? '' : real.getItem().name, abilityKnown ? '' : real.getAbility().name].filter(Boolean));
  const pinned = real.volatiles.encore?.move ?? ((itemKnown && real.volatiles.choicelock?.move) || (abilityKnown && real.abilityState.choiceLock) || '');
  for (const slot of mon.moveSlots) {
    const used = view.moveSlots.find(s => s.id === slot.id)?.ppUsed;
    slot.pp = Math.max(0, slot.maxpp - (Array.isArray(used) ? used[0] : used ?? 0));
    const own = real.moveSlots.find(s => s.id === slot.id);
    // The sim refreshes the slots' flags only at the start of a turn, but a Disable from this turn already holds.
    slot.disabled = (!!pinned && slot.id !== pinned) || real.volatiles.disable?.move === slot.id ||
      (!!own?.disabled && !hiddenCauses.has(own.disabledSource ?? ''));
  }
  const {choicelock: _, ...shownVolatiles} = real.volatiles;
  const changedType = !!real.volatiles.typechange;
  const visible: Record<string | symbol, unknown> = {
    battle: real.battle,
    side: real.side,
    hp: Math.max(1, Math.round((view.hp / view.maxhp) * mon.maxhp)),
    status: real.status,
    // Copies, as the sim stores each handler's holder in its state, and that must not be left pointing at this proxy.
    statusState: {...real.statusState},
    boosts: real.boosts,
    volatiles: Object.fromEntries(Object.entries(shownVolatiles).map(([id, state]) => [id, {...state}])),
    isActive: real.isActive,
    activeTurns: real.activeTurns,
    lastMove: real.lastMove,
    lastMoveUsed: real.lastMoveUsed,
    moveThisTurn: real.moveThisTurn,
    moveThisTurnResult: real.moveThisTurnResult,
    moveLastTurnResult: real.moveLastTurnResult,
    timesAttacked: real.timesAttacked,
    attackedBy: [...real.attackedBy],
    hurtThisTurn: real.hurtThisTurn,
    lastDamage: real.lastDamage,
    statsRaisedThisTurn: real.statsRaisedThisTurn,
    statsLoweredThisTurn: real.statsLoweredThisTurn,
    activeMoveActions: real.activeMoveActions,
    newlySwitched: real.newlySwitched,
    ...(abilityKnown && {abilityState: {...real.abilityState}, truantTurn: real.truantTurn}),
    ...(itemKnown && {itemState: {...real.itemState}}),
    position: real.position,
    fainted: real.fainted,
    terastallized: real.terastallized,
    ...(real.terastallized && {teraType: real.teraType}),
    ...(changedType && {types: real.types, apparentType: real.apparentType}),
    addedType: real.addedType,
    illusion: null,
  };
  return new Proxy(mon, {get: (t, k, r) => (k in visible ? visible[k] : Reflect.get(t, k, r))});
}
