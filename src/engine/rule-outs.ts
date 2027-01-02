import type {Battle as ClientBattle, Pokemon as ClientPokemon} from '@pkmn/client';
import {Dex, toID, type Move} from '@pkmn/sim';

/** The items and abilities a Pokémon has shown it doesn't have, by what a player watching it saw happen. */
export interface RuledOut {
  items: string[];
  abilities: string[];
}

export const noneRuledOut = (): RuledOut => ({items: [], abilities: []});

export function addRuledOut(into: RuledOut, from: RuledOut) {
  for (const kind of ['items', 'abilities'] as const) {
    for (const id of from[kind]) if (!into[kind].includes(id)) into[kind].push(id);
  }
  return into;
}

/** Whether an item or ability that could lock it into one move would, as far as anyone can see. */
export function locksWork(client: ClientBattle, p: ClientPokemon) {
  return {item: !p.volatiles.embargo && !client.field.pseudoWeather.magicroom, ability: abilitiesWork(client, p)};
}

// Gastro Acid and Neutralizing Gas both show.
function abilitiesWork(client: ClientBattle, p: ClientPokemon) {
  const gas = client.sides.some(side => side.active.some(q => q && q !== p && q.ability === 'neutralizinggas' && !q.volatiles.gastroacid));
  return !p.volatiles.gastroacid && !gas;
}

export const CHOICE_ITEMS = ['choiceband', 'choicescarf', 'choicespecs'];

const MOLD_BREAKERS = ['moldbreaker', 'teravolt', 'turboblaze'];
const ANNOUNCED_ON_ENTRY = ['pressure', 'moldbreaker', 'teravolt', 'turboblaze', 'unnerve', 'cloudnine', 'airlock', 'neutralizinggas'];
const ANNOUNCED_AT_A_FOE = ['intimidate', 'download'];
const IMMUNE_TO_TYPE: Record<string, string[]> = {
  Fire: ['flashfire', 'wellbakedbody'],
  Water: ['waterabsorb', 'stormdrain', 'dryskin'],
  Electric: ['voltabsorb', 'lightningrod', 'motordrive'],
  Grass: ['sapsipper'],
  Ground: ['levitate', 'eartheater'],
};
const IMMUNE_TO_FLAG = {sound: 'soundproof', bullet: 'bulletproof', wind: 'windrider'} as const;
const IMMUNE_TO_STATUS: Record<string, string[]> = {
  slp: ['insomnia', 'vitalspirit', 'sweetveil'],
  par: ['limber'],
  brn: ['waterveil', 'waterbubble', 'thermalexchange'],
  psn: ['immunity', 'pastelveil'],
  tox: ['immunity', 'pastelveil'],
  frz: ['magmaarmor'],
};
const IMMUNE_TO_ANY_STATUS = ['comatose', 'purifyingsalt'];
// Each either stops a foe lowering its stats or shows itself when one does.
const SHOWN_BY_A_DROP = ['clearbody', 'whitesmoke', 'fullmetalbody', 'mirrorarmor', 'defiant', 'competitive'];
const SHOWN_BY_A_STAT_DROP: Record<string, string[]> = {atk: ['hypercutter'], def: ['bigpecks'], accuracy: ['keeneye', 'mindseye', 'illuminate']};
const SHOWN_BY_INTIMIDATE = ['innerfocus', 'owntempo', 'oblivious', 'scrappy', 'guarddog', 'rattled'];
const BLOCKED_BY_MAGIC_GUARD = [
  'stealthrock', 'spikes', 'psn', 'brn', 'recoil', 'sandstorm', 'leechseed', 'lifeorb', 'rockyhelmet', 'roughskin', 'ironbarbs',
  'saltcure', 'curse', 'nightmare', 'baddreams', 'blacksludge', 'stickybarb',
];
const HAZARDS = ['stealthrock', 'spikes'];
const FUTURE_MOVES = ['move: Future Sight', 'move: Doom Desire'];

interface Action {
  user: ClientPokemon;
  move: Move;
  target: ClientPokemon | undefined;
  hit: boolean;
  userItemWorks: boolean;
  targetItemWorks: boolean;
}

interface Entry {
  itemWorks: boolean;
  abilityWorks: boolean;
  gravity: boolean;
}

type Rule = (p: ClientPokemon, kind: keyof RuledOut, ids: string[]) => void;

// A Zoroark known to be on the team can be what left or came back under its name, at an HP of its own.
const illusionStanding = (p: ClientPokemon) =>
  p.side.team.some(q => q !== p && !q.fainted && Object.values(q.species.abilities).includes('Illusion'));

const sourceId = (from: unknown) => toID(String(from ?? '').replace(/^(item|ability|move): /, ''));

/**
 * Watches one side's channel of the log for an item or ability that would have shown and didn't: an item that would
 * have healed, hurt or announced itself, an ability that would have announced itself or blocked what just landed.
 */
export class RuleOutWatch {
  private action: Action | undefined;
  private intimidator: ClientPokemon | undefined;
  private readonly entries = new Map<ClientPokemon, Entry>();
  /** Active Pokémon hurt by anything but a move since the last move or switch, which Leftovers may have healed before. */
  private readonly hurtByEffect = new Set<ClientPokemon>();
  /** Active Pokémon kept from healing or using their item at some point this turn, as Heal Block can end after Leftovers. */
  private readonly keptFromHealing = new Set<ClientPokemon>();
  /** The HP each left at, below full, when Regenerator would have healed it on the way out. */
  private readonly leftAt = new Map<ClientPokemon, number>();
  /** Rule-outs from what just landed, which wait a line for an ability like Insomnia or Defiant to answer it. */
  private answerable: (() => void)[] = [];
  private disguise: ClientPokemon | undefined;

  constructor(private readonly client: ClientBattle, private readonly rule: Rule, private readonly disguised: (p: ClientPokemon) => boolean) {}

  /** Before the client reads the line. */
  before(args: string[]) {
    const [cmd, ident] = args;
    if (cmd === 'turn') this.keptFromHealing.clear();
    for (const p of [this.client.p1.active[0], this.client.p2.active[0]]) {
      if (p && (p.volatiles.healblock || !this.itemWorks(p))) this.keptFromHealing.add(p);
    }
    if (['move', 'switch', 'drag', 'turn', 'upkeep'].includes(cmd) || (cmd === '-end' && FUTURE_MOVES.includes(args[2]))) {
      this.endAction(cmd);
    }
    if (cmd === 'move' || cmd === 'turn' || cmd === 'upkeep') this.endEntries();
    if (cmd === 'upkeep') this.noLeftovers();
    if (['move', 'switch', 'drag', 'turn'].includes(cmd)) this.hurtByEffect.clear();
    if (cmd === 'switch' || cmd === 'drag') {
      const left = this.client.getSide(ident.slice(0, 2) as never).active[0];
      if (left) this.leaving(left);
    }
    if (cmd === 'replace') this.disguise = this.client.getSide(ident.slice(0, 2) as never).active[0] ?? undefined;
  }

  /** After the client has read it. */
  after(args: string[], kwArgs: Record<string, unknown>) {
    const [cmd, ident] = args;
    const intimidating = cmd === '-ability' && args[2] === 'Intimidate';
    if (!intimidating && cmd !== '-unboost') {
      this.intimidator = undefined;
      for (const rule of this.answerable.splice(0)) rule();
    }
    if (cmd === 'switch' || cmd === 'drag') {
      const entered = this.client.getSide(ident.slice(0, 2) as never).active[0];
      if (entered) this.entering(entered);
      return;
    }
    if (cmd === 'replace') {
      const real = this.client.getSide(ident.slice(0, 2) as never).active[0];
      if (this.disguise && real) this.unmasked(this.disguise, real);
      this.disguise = undefined;
      return;
    }
    const p = /^p[12][a-z]: /.test(ident ?? '') ? this.client.getPokemon(ident as never) : null;
    if (!p) return;
    if (intimidating) this.intimidator = p;
    else if (cmd === 'move') this.moving(p, args[2], kwArgs);
    else if (cmd === '-damage') this.damaged(p, kwArgs);
    else if (cmd === '-activate' && args[2] === 'move: Sticky Web') this.noItem(p, ['heavydutyboots']);
    else if (cmd === '-status') this.noAbilityBy(p, [...IMMUNE_TO_STATUS[args[2]] ?? [], ...IMMUNE_TO_ANY_STATUS]);
    else if (cmd === '-start' && args[2] === 'confusion') this.noAbilityBy(p, ['owntempo']);
    else if (cmd === 'cant' && args[2] === 'flinch') this.noAbilityBy(p, ['innerfocus']);
    else if (cmd === '-unboost' && !kwArgs.from) this.lowered(p, args[2]);
  }

  private mayHave(p: ClientPokemon, ability: string) {
    const known = p.ability || p.baseAbility;
    return known ? toID(known) === ability : Object.values(p.species.abilities).some(a => toID(a) === ability);
  }

  private itemWorks(p: ClientPokemon) {
    return locksWork(this.client, p).item && !this.mayHave(p, 'klutz');
  }

  private noItem(p: ClientPokemon, items: string[], works = this.itemWorks(p)) {
    if (works && !p.item && !p.lastItem) this.rule(p, 'items', items);
  }

  private noAbility(p: ClientPokemon, abilities: string[], works = abilitiesWork(this.client, p)) {
    if (works && abilities.length && !p.ability && !p.baseAbility && !p.volatiles.transform) this.rule(p, 'abilities', abilities);
  }

  /** Rules out abilities that would have stopped what just landed on it, unless a foe's move broke through them. */
  private noAbilityBy(p: ClientPokemon, abilities: string[]) {
    const works = abilitiesWork(this.client, p);
    if (!this.breaking(p)) this.answerable.push(() => this.noAbility(p, abilities, works));
  }

  private breaking(p: ClientPokemon) {
    const a = this.action;
    if (!a || a.user.side === p.side) return false;
    return MOLD_BREAKERS.some(m => this.mayHave(a.user, m)) || (a.move.category === 'Status' && this.mayHave(a.user, 'myceliummight'));
  }

  private moving(user: ClientPokemon, name: string, kwArgs: Record<string, unknown>) {
    const move = Dex.moves.get(name);
    const target = user.side.foe.active[0] ?? undefined;
    this.action = {user, move, target, hit: false, userItemWorks: this.itemWorks(user), targetItemWorks: !!target && this.itemWorks(target)};
    // Assault Vest keeps it from choosing a status move, but not from one another move calls.
    if (!kwArgs.from && move.category === 'Status' && move.id !== 'mefirst') this.noItem(user, ['assaultvest']);
  }

  private damaged(p: ClientPokemon, kwArgs: Record<string, unknown>) {
    const a = this.action;
    if (!kwArgs.from) {
      if (a && p === a.target && a.user.side !== p.side) {
        a.hit = true;
        this.hitBy(p, a);
      }
      return;
    }
    this.hurtByEffect.add(p);
    const source = kwArgs.partiallytrapped ? 'partiallytrapped' : sourceId(kwArgs.from);
    if (HAZARDS.includes(source)) this.noItem(p, ['heavydutyboots']);
    // Struggle's recoil gets through Magic Guard.
    if ((BLOCKED_BY_MAGIC_GUARD.includes(source) || source === 'partiallytrapped') && !(source === 'recoil' && a?.move.id === 'struggle')) {
      this.noAbility(p, ['magicguard']);
    }
  }

  private hitBy(p: ClientPokemon, {user, move}: Action) {
    const ignoresAbilities = move.ignoreAbility || MOLD_BREAKERS.some(a => this.mayHave(user, a));
    if (ignoresAbilities) return;
    const typeFixed = !move.onModifyType && !this.mayHave(user, 'normalize') && !user.volatiles.electrify && move.id !== 'thousandarrows';
    const grounded = !!this.client.field.pseudoWeather.gravity || !!p.volatiles.smackdown || !!p.volatiles.ingrain;
    const byType = typeFixed ? (IMMUNE_TO_TYPE[move.type] ?? []).filter(a => a !== 'levitate' || !grounded) : [];
    const byFlag = Object.entries(IMMUNE_TO_FLAG).filter(([flag]) => move.flags[flag as keyof Move['flags']]).map(([, a]) => a);
    this.noAbility(p, [...byType, ...byFlag]);
  }

  private lowered(p: ClientPokemon, stat: string) {
    const byStat = SHOWN_BY_A_STAT_DROP[stat] ?? [];
    const works = abilitiesWork(this.client, p);
    if (this.intimidator && this.intimidator.side !== p.side) {
      this.answerable.push(() => this.noAbility(p, [...SHOWN_BY_A_DROP, ...byStat, ...SHOWN_BY_INTIMIDATE], works));
    } else if (this.action && this.action.user.side !== p.side) {
      this.noAbilityBy(p, [...SHOWN_BY_A_DROP, ...byStat]);
    }
  }

  // Life Orb and Rocky Helmet hurt right after the hit, so by the next action, one that hasn't shown isn't there.
  private endAction(cmd: string) {
    const a = this.action;
    this.action = undefined;
    if (!a?.hit || !a.target || a.user.hp <= 0) return;
    const {user, target, move} = a;
    const sheerForce = this.mayHave(user, 'sheerforce') && !!move.secondaries && !move.hasSheerForceBoost;
    // Red Card drags the attacker out before Life Orb would hurt it.
    if (cmd !== 'drag' && !this.mayHave(user, 'magicguard') && !sheerForce) this.noItem(user, ['lifeorb'], a.userItemWorks);
    const contact = !!move.flags.contact && !this.mayHave(user, 'longreach') && user.item !== 'protectivepads' &&
      !(user.item === 'punchingglove' && move.flags.punch);
    if (contact && !this.mayHave(user, 'magicguard')) this.noItem(target, ['rockyhelmet'], a.targetItemWorks);
  }

  // A broken Illusion can show mid-move, so what's still to show for the disguise is the Zoroark's to show.
  private unmasked(disguise: ClientPokemon, real: ClientPokemon) {
    if (this.action?.user === disguise) this.action.user = real;
    if (this.action?.target === disguise) this.action.target = real;
    const entry = this.entries.get(disguise);
    this.entries.delete(disguise);
    if (entry) this.entries.set(real, entry);
    for (const set of [this.hurtByEffect, this.keptFromHealing]) if (set.delete(disguise)) set.add(real);
  }

  private entering(p: ClientPokemon) {
    this.entries.set(p, {itemWorks: this.itemWorks(p), abilityWorks: abilitiesWork(this.client, p), gravity: !!this.client.field.pseudoWeather.gravity});
    const hp = this.leftAt.get(p);
    this.leftAt.delete(p);
    if (hp !== undefined && p.hp === hp && !illusionStanding(p)) this.noAbility(p, ['regenerator']);
  }

  // Abilities and items that announce themselves do it as their holder comes in, before anyone moves.
  private endEntries() {
    for (const [p, entry] of this.entries) {
      if (p.hp <= 0 || p.side.active[0] !== p) continue;
      const foe = p.side.foe.active[0];
      const facing = !!foe && foe.hp > 0;
      const atFoe = facing ? [...ANNOUNCED_AT_A_FOE, ...(foe.item ? ['frisk'] : [])] : [];
      // A foe coming in alongside it can suppress its ability, as Neutralizing Gas does, before it would announce.
      this.noAbility(p, [...ANNOUNCED_ON_ENTRY, ...atFoe], entry.abilityWorks && abilitiesWork(this.client, p));
      if (!entry.gravity) this.noItem(p, ['airballoon'], entry.itemWorks);
    }
    this.entries.clear();
  }

  private leaving(p: ClientPokemon) {
    this.entries.delete(p);
    this.leftAt.delete(p);
    if (p.hp <= 0 || this.disguised(p) || !abilitiesWork(this.client, p)) return;
    // Natural Cure shows as it cures, before the switch.
    if (p.status) this.noAbility(p, ['naturalcure']);
    if (p.hp < p.maxhp && !p.ability && !p.baseAbility && !illusionStanding(p)) this.leftAt.set(p, p.hp);
  }

  private noLeftovers() {
    for (const p of [this.client.p1.active[0], this.client.p2.active[0]]) {
      if (!p || p.hp <= 0 || p.hp >= p.maxhp || this.hurtByEffect.has(p) || this.keptFromHealing.has(p)) continue;
      this.noItem(p, ['leftovers']);
    }
  }
}
