import {Battle, Pokemon, Teams, extractChannelMessages, toID, type PRNGSeed, type Side} from '@pkmn/sim';
import {Battle as ClientBattle, type Pokemon as ClientPokemon} from '@pkmn/client';
import {Protocol} from '@pkmn/protocol';
import {clientSets, gens} from '@/engine/gens';
import {IllusionAwareReader, OWN_ITEM_EFFECTS} from '@/engine/illusion';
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

type ItemsShown = Pick<ClientPokemon, 'item' | 'itemEffect' | 'lastItem'>;

/** The item it started with, once that's known: one it picked up or was given isn't. */
function originalItem(p: ItemsShown) {
  return (p.item && OWN_ITEM_EFFECTS.includes(p.itemEffect) ? p.item : p.lastItem) || undefined;
}

function seen(view: ClientPokemon, lead: boolean): Seen {
  return {
    moves: view.moveSlots.filter(s => !s.virtual && s.id !== 'struggle').map(s => s.id),
    ability: asOne(view, view.baseAbility || view.ability) || undefined,
    item: originalItem(view),
    teraType: view.terastallized || undefined,
    lead,
  };
}

// As One announces itself as plain As One, then as Unnerve and its Neigh, and the client keeps the last name it saw.
export function asOne(view: ClientPokemon, ability: string) {
  const own = Object.values(view.species.abilities).map(toID).find(a => a.startsWith('asone'));
  return own && ['asone', 'unnerve', 'chillingneigh', 'grimneigh'].includes(ability) ? own : ability;
}

interface Known {
  item: boolean;
  ability: boolean;
}

/** Whether it shows a move as unusable, which it mustn't when the cause is an unrevealed item or ability. */
function shownLock(real: Pokemon, known: Known) {
  // Choice items, Assault Vest and Gorilla Tactics disable moves too, which would give away an unrevealed one.
  const hiddenCauses = new Set([known.item ? '' : real.getItem().name, known.ability ? '' : real.getAbility().name].filter(Boolean));
  const pinned = real.volatiles.encore?.move ?? ((known.item && real.volatiles.choicelock?.move) || (known.ability && real.abilityState.choiceLock) || '');
  const blocked = blockedByShownEffects(real);
  // The sim refreshes the slots' flags only at the start of a turn, so between turns (a Disable from this turn, or
  // one that ended in the residuals before a faint switch) the effect itself is what counts.
  const stillHolds = (source: string) => {
    const id = toID(source);
    if (id === 'gravity') return !!real.battle.field.pseudoWeather.gravity;
    return !EFFECT_LOCKS.includes(id) || !!real.volatiles[id];
  };
  return (move: string) => {
    const own = real.moveSlots.find(s => s.id === move);
    return (!!pinned && move !== pinned) || real.volatiles.disable?.move === move || blocked(move) ||
      (!!own?.disabled && !hiddenCauses.has(own.disabledSource ?? '') && stillHolds(own.disabledSource ?? ''));
  };
}

const EFFECT_LOCKS = ['disable', 'encore', 'taunt', 'torment', 'healblock', 'throatchop', 'imprison'];

// The real slots carry the sim's flags only for moves the foe really has, so a guessed move needs the rules applied.
function blockedByShownEffects(real: Pokemon) {
  const {taunt, healblock, throatchop} = real.volatiles;
  const gravity = !!real.battle.field.pseudoWeather.gravity;
  const imprisoner = real.side.foe.active.find(p => p?.volatiles.imprison);
  return (id: string) => {
    const move = real.battle.dex.moves.get(id);
    return (!!taunt && move.category === 'Status' && id !== 'mefirst') || (!!healblock && !!move.flags.heal) ||
      (!!throatchop && !!move.flags.sound) || (gravity && !!move.flags.gravity) || (id !== 'struggle' && !!imprisoner?.hasMove(id));
  };
}

// Copies, as the sim stores each handler's holder in its state, and that must not be left pointing at a proxy. Some,
// like Unburden's, an unrevealed ability or item gives its holder silently.
function shownVolatiles(real: Pokemon, known: Known) {
  const hidden: string[] = [known.ability ? '' : real.ability, known.item ? '' : real.item].filter(Boolean);
  const fromHidden = (id: string, state: Pokemon['volatiles'][string]) =>
    hidden.includes(id) || (hidden.includes(state.sourceEffect?.id) && state.source === real);
  return Object.fromEntries(Object.entries(real.volatiles)
    .filter(([id, state]) => id !== 'choicelock' && !fromHidden(id, state))
    .map(([id, state]) => [id, {...state}]));
}

/** The item it holds now: known, known to be gone, or the likely set's. */
function heldItem(view: ClientPokemon, likely: string) {
  if (view.item) return view.item;
  return view.lastItem ? '' : likely;
}

// Transform copies the AI's own Pokémon's species, stats, moves and ability, but not the item, HP or Tera type.
function transformed(real: Pokemon, view: ClientPokemon, shown: Seen): Pokemon {
  const likely = likelySet(view.baseSpeciesForme, shown);
  const known = {item: toID(view.item) === real.item, ability: true};
  const locked = shownLock(real, known);
  const hidden: Record<string | symbol, unknown> = {
    item: toID(heldItem(view, likely?.item ?? '')),
    hp: Math.max(1, Math.round((view.hp / view.maxhp) * real.maxhp)),
    ...(!real.terastallized && {teraType: likely?.teraType ?? real.baseSpecies.types[0]}),
    // Copies, so the sim's handlers record this proxy as their holder in states the real battle never sees.
    statusState: {...real.statusState},
    abilityState: {...real.abilityState},
    itemState: {...real.itemState},
    speciesState: {...real.speciesState},
    volatiles: shownVolatiles(real, known),
    moveSlots: real.moveSlots.map(s => ({...s, disabled: locked(s.id)})),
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
    ability: asOne(view, view.ability) || likely?.ability || 'No Ability',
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
  const known = {item: toID(view.item) === real.item, ability: asOne(view, toID(view.ability || view.baseAbility)) === real.ability};
  const locked = shownLock(real, known);
  for (const slot of mon.moveSlots) {
    const used = view.moveSlots.find(s => s.id === slot.id)?.ppUsed;
    slot.pp = Math.max(0, slot.maxpp - (Array.isArray(used) ? used[0] : used ?? 0));
    slot.disabled = locked(slot.id);
  }
  const changedType = !!real.volatiles.typechange;
  const visible: Record<string | symbol, unknown> = {
    battle: real.battle,
    side: real.side,
    hp: Math.max(1, Math.round((view.hp / view.maxhp) * mon.maxhp)),
    status: real.status,
    // A copy, as the sim stores each handler's holder in its state, and that must not be left pointing at this proxy.
    statusState: {...real.statusState},
    boosts: real.boosts,
    volatiles: {
      // Unburden works silently, so a player who expects it on a Pokémon that just lost its item assumes it's working.
      ...(!known.ability && view.volatiles.itemremoved && mon.ability === 'unburden' && {unburden: {id: 'unburden', target: mon}}),
      ...shownVolatiles(real, known),
    },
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
    ...(known.ability && {abilityState: {...real.abilityState}, truantTurn: real.truantTurn}),
    ...(known.item && {itemState: {...real.itemState}}),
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
