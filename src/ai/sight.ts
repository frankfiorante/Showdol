import {Battle, Pokemon, Teams, extractChannelMessages, toID, type PRNGSeed, type Side} from '@pkmn/sim';
import {Battle as ClientBattle, type Pokemon as ClientPokemon} from '@pkmn/client';
import {Protocol} from '@pkmn/protocol';
import {clientSets, gens} from '@/engine/gens';
import {IllusionAwareReader, OWN_ITEM_EFFECTS, type Lockable, type Stint} from '@/engine/illusion';
import {addRuledOut, noneRuledOut, type RuledOut} from '@/engine/rule-outs';
import {FORMAT} from '@/engine/puzzle';
import {illusionClues, illusionPoser, likelySet, randbatsLevel, type Seen} from './sets';

/** One side's view of the battle: its own channel of the log, the same as a Showdown player gets. */
export class Sight {
  private readonly client: ClientBattle;
  private readonly reader: IllusionAwareReader;
  private cursor = 0;

  constructor(private readonly side: Side) {
    this.client = new ClientBattle(gens, side.id as never, clientSets(side.id as 'p1' | 'p2', side.team) as never);
    this.reader = new IllusionAwareReader(this.client, illusionClues);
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

  /** Turns this side's active Pokémon has tried to move while asleep, as its log shows them. */
  ownSleepAttempts(): number {
    return this.client[this.side.id as 'p1' | 'p2'].active[0]?.statusState.sleepTurns ?? 0;
  }

  /** The foe's active Pokémon as this side can judge it, or null if there isn't one. */
  foeActive(): SeenFoe | null {
    const real = this.side.foe.active[0];
    const view = this.client[this.side.foe.id as 'p1' | 'p2'].active[0];
    if (!real?.hp || !view) return null;
    const stint = this.reader.stint(view);
    const ruledOut = this.reader.ruledOut(view);
    const mon = real.transformed
      ? transformed(real, view, seen(view, this.reader.isLead(view), ruledOut), stint.lockable)
      : guess(real, view, this.posing(view, stint) ?? asShown(view, this.reader.isLead(view), ruledOut), stint.lockable);
    return {mon, sleepAttempts: view.statusState.sleepTurns};
  }

  /** How it looks once its stint has given away a Zoroark posing as it, as a player would read it then. */
  private posing(view: ClientPokemon, stint: Stint): Look | undefined {
    if (!this.reader.disguiseGivenAway(view)) return undefined;
    const known = this.reader.knownIllusion(view);
    const species = known?.speciesForme ?? illusionPoser(stint.shown, new Set(view.side.team.map(p => toID(p.baseSpecies.baseSpecies))));
    if (!species) return undefined;
    const moves = [...new Set([...(known?.moveSlots.filter(s => !s.virtual && s.id !== 'struggle').map(s => s.id) ?? []), ...stint.shown])];
    const knownPP = known ? ppSpent(known) : {};
    return {
      species: [species],
      seen: {
        moves,
        ability: 'illusion',
        item: originalItem(stint) ?? (known && originalItem(known)),
        teraType: stint.terastallized || known?.terastallized || undefined,
        lead: this.reader.ledThisStint(view),
        ruledOut: addRuledOut(known ? this.reader.ruledOut(known) : noneRuledOut(), stint.ruledOut),
      },
      ability: 'illusion',
      held: heldItem(stint) ?? (known && heldItem(known)),
      level: known?.level ?? randbatsLevel(species),
      ppUsed: Object.fromEntries(moves.map(m => [m, (knownPP[m] ?? 0) + (stint.ppUsed[m] ?? 0)])),
    };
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

function ppSpent(p: ClientPokemon): Record<string, number> {
  return Object.fromEntries(p.moveSlots.map(s => [s.id, Array.isArray(s.ppUsed) ? s.ppUsed[0] : s.ppUsed]));
}

/** The item it holds now, if that's known: '' once it's known to hold none. */
function heldItem(p: ItemsShown) {
  if (p.item) return p.item;
  return p.lastItem ? '' : undefined;
}

function seen(view: ClientPokemon, lead: boolean, ruledOut: RuledOut): Seen {
  return {
    moves: view.moveSlots.filter(s => !s.virtual && s.id !== 'struggle').map(s => s.id),
    ability: asOne(view, view.baseAbility || view.ability) || undefined,
    item: originalItem(view),
    teraType: view.terastallized || undefined,
    lead,
    ruledOut,
  };
}

/** What a player has to go on: the species it can be, what it has shown, and the ability and item it has now. */
interface Look {
  species: string[];
  seen: Seen;
  /** Its ability now, once shown. */
  ability: string;
  held: string | undefined;
  /** Its level, as shown or as Random Battles give its species. */
  level: number | undefined;
  /** The PP it has spent on each move. */
  ppUsed: Record<string, number>;
}

function asShown(view: ClientPokemon, lead: boolean, ruledOut: RuledOut): Look {
  return {
    species: [view.speciesForme, view.baseSpeciesForme],
    seen: seen(view, lead, ruledOut),
    ability: asOne(view, view.ability),
    held: heldItem(view),
    level: view.level,
    ppUsed: ppSpent(view),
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

/**
 * Whether it shows a move as unusable, which it mustn't when the cause is an unrevealed item or ability. A lock a
 * player would expect from the guessed item or ability, though, it shows.
 */
function shownLock(real: Pokemon, known: Known, guessedLock = '') {
  // Choice items, Assault Vest and Gorilla Tactics disable moves too, which would give away an unrevealed one.
  const hiddenCauses = new Set([known.item ? '' : real.getItem().name, known.ability ? '' : real.getAbility().name].filter(Boolean));
  const choiceLock = (known.item && real.getItem().isChoice && !itemsSuppressed(real) && real.volatiles.choicelock?.move) ||
    (known.ability && !abilitySuppressed(real) && real.abilityState.choiceLock);
  const pinned = real.volatiles.encore?.move ?? (choiceLock || guessedLock);
  const blocked = blockedByShownEffects(real);
  // The sim refreshes the slots' flags (and clears a Choice lock) only at the start of a turn, so between turns, as
  // before a faint switch, what counts is whether the cause is still there: the effect, item or ability.
  const stillHolds = (source: string) => {
    const id = toID(source);
    if (id === 'gravity') return !!real.battle.field.pseudoWeather.gravity;
    if (real.battle.dex.items.get(id).exists) return real.item === id && !itemsSuppressed(real);
    if (real.battle.dex.abilities.get(id).exists) return real.ability === id && !abilitySuppressed(real);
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

// Transform copies the AI's own Pokémon's species, stats, moves and ability, but not the item, HP or Tera type.
function transformed(real: Pokemon, view: ClientPokemon, shown: Seen, lockable: Lockable): Pokemon {
  const likely = likelySet(view.baseSpeciesForme, shown);
  const known = {item: toID(view.item) === real.item, ability: true};
  const held = heldItem(view);
  const item = toID(held ?? likely?.item ?? '');
  const locked = shownLock(real, known, guessedItemLock(real, held, real.battle.dex.items.get(item).isChoice, lockable));
  const hidden: Record<string | symbol, unknown> = {
    item,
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

function build(species: string, look: Look, view: ClientPokemon, real: Pokemon) {
  const likely = likelySet(species, look.seen);
  const set = {
    name: real.name,
    species,
    level: look.level ?? view.level,
    gender: view.gender || 'M',
    moves: likely?.moves ?? (look.seen.moves.length ? look.seen.moves : ['struggle']),
    ability: look.ability || likely?.ability || 'No Ability',
    item: look.held ?? likely?.item ?? '',
    teraType: look.seen.teraType ?? likely?.teraType ?? real.species.types[0],
    evs: likely?.evs ?? {hp: 85, atk: 85, def: 85, spa: 85, spd: 85, spe: 85},
    ivs: likely?.ivs ?? {hp: 31, atk: 31, def: 31, spa: 31, spd: 31, spe: 31},
  };
  return new Pokemon(set as never, scratchSide());
}

function buildFirst(look: Look, view: ClientPokemon, real: Pokemon) {
  const [species, ...fallbacks] = look.species;
  try {
    return build(species, look, view, real);
  } catch (e) {
    if (!fallbacks.length) throw e;
    return buildFirst({...look, species: fallbacks}, view, real);
  }
}

// Embargo, Magic Room, Gastro Acid and Neutralizing Gas all show, so a player knows the locks they lift.
const itemsSuppressed = (real: Pokemon) => !!real.volatiles.embargo || !!real.battle.field.pseudoWeather.magicroom;
const abilitySuppressed = (real: Pokemon) => !!real.volatiles.gastroacid ||
  real.battle.getAllActive().some(p => p !== real && p.ability === 'neutralizinggas' && !p.volatiles.gastroacid && !p.transformed);

// A player expects a Choice item or Gorilla Tactics they guess at to lock it into the one move it has used since
// coming in, while that could have locked it.
function guessedChoiceLock(real: Pokemon, mon: Pokemon, look: Look, lockable: Lockable) {
  const byItem = guessedItemLock(real, look.held, mon.getItem().isChoice, lockable);
  if (byItem) return byItem;
  if (!look.ability && mon.ability === 'gorillatactics' && !abilitySuppressed(real) && lockable.ability.length === 1) return lockable.ability[0];
  return '';
}

function guessedItemLock(real: Pokemon, held: string | undefined, guessedChoice: boolean | undefined, lockable: Lockable) {
  return held === undefined && guessedChoice && !itemsSuppressed(real) && lockable.item.length === 1 ? lockable.item[0] : '';
}

// The guess supplies everything hidden (moves, item, ability, stats); everything else is what shows on the field.
function guess(real: Pokemon, view: ClientPokemon, look: Look, lockable: Lockable): Pokemon {
  const mon = buildFirst(look, view, real);
  const known = {item: look.held !== undefined && toID(look.held) === real.item, ability: toID(look.ability || look.seen.ability) === real.ability};
  const locked = shownLock(real, known, guessedChoiceLock(real, mon, look, lockable));
  for (const slot of mon.moveSlots) {
    slot.pp = Math.max(0, slot.maxpp - (look.ppUsed[slot.id] ?? 0));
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
