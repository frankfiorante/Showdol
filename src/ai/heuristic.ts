// Knows its own team, but judges the foe only by what's been revealed, guessing the rest from the format's sets.
// Scores are rough points: ~100 for an attack that does a full HP bar.
import type {Battle, Move, Pokemon, PRNG, Side} from '@pkmn/sim';
import type {BotRequest} from '@/engine/random-bot';
import type {Opponent} from '@/engine/opponent';
import {estimate, NONE, type DamageEstimate, type EstimateOptions} from './calc';
import {Sight, type SeenFoe} from './sight';

export interface AIWeights {
  /** Bonus scaled by KO chance. */
  ko: number;
  /** Extra bonus for a likely KO before the target can act. */
  koFirst: number;
  /** How much an attack is discounted when we'll probably be KO'd first (0-1). */
  outspedPenalty: number;
  /** Fixed cost of switching (lost tempo). */
  switchCost: number;
  /** Extra cost for switching out a Pokémon that just came in. */
  switchChurn: number;
  /** How much of the matchup improvement a switch is credited with (0-1). */
  switchGain: number;
  /** Cost of switching when the active Pokémon isn't under pressure. */
  comfortableSwitchCost: number;
  /** Weight of incoming damage when judging a matchup. */
  defense: number;
  /** Cost of a Pokémon fainting, on top of the HP it had left. */
  faint: number;
  /** Below this fraction of max HP, a Pokémon's faint cost shrinks with its HP: it can barely act again. */
  lowHP: number;
  /** Percent chance of choosing the runner-up when it's close. */
  randomPct: number;
  /** The runner-up must score at least this fraction of the best. */
  randomMargin: number;
  setup: number;
  status: number;
  hazards: number;
  recovery: number;
  /** Switch bonus, per 100% of extra damage the new Pokémon does, when we're idle against a foe that can set up. */
  setupThreat: number;
}

export const DEFAULT_WEIGHTS: AIWeights = {
  ko: 60,
  koFirst: 40,
  outspedPenalty: 0.6,
  switchCost: 20,
  switchChurn: 30,
  switchGain: 0.8,
  comfortableSwitchCost: 30,
  defense: 1,
  faint: 100,
  lowHP: 0.45,
  randomPct: 10,
  randomMargin: 0.8,
  setup: 80,
  status: 45,
  hazards: 12,
  recovery: 110,
  setupThreat: 60,
};

interface Option {
  choice: string;
  score: number;
}

const HAZARDS: Record<string, number> = {stealthrock: 1, spikes: 3, toxicspikes: 2, stickyweb: 1};
const REMOVAL = new Set(['defog', 'rapidspin', 'mortalspin', 'tidyup', 'courtchange']);
const PIVOTS = new Set(['uturn', 'voltswitch', 'flipturn', 'partingshot', 'teleport', 'chillyreception', 'shedtail']);
/** Moves that wipe the user's boosts or force it out, undoing a setup turn. */
const UNDOES_BOOSTS = new Set(['haze', 'clearsmog', 'roar', 'whirlwind', 'dragontail', 'circlethrow', 'spectralthief']);
const SCREENS = new Set(['reflect', 'lightscreen', 'auroraveil']);
const SELF_DESTRUCT = new Set(['explosion', 'selfdestruct', 'mistyexplosion', 'finalgambit', 'memento', 'healingwish', 'lunardance']);
/** Status moves of the type are absorbed too, so Will-O-Wisp fails into Flash Fire. */
const ABSORB: Record<string, string> = {
  flashfire: 'Fire', wellbakedbody: 'Fire', voltabsorb: 'Electric', lightningrod: 'Electric', motordrive: 'Electric',
  waterabsorb: 'Water', stormdrain: 'Water', dryskin: 'Water', sapsipper: 'Grass', eartheater: 'Ground',
};
const BLOCKED_MOVES: Record<string, string[]> = {
  oblivious: ['taunt', 'attract', 'captivate'],
  aromaveil: ['taunt', 'encore', 'attract', 'torment', 'disable', 'healblock'],
};
/** Move targets that aim at the foe's Pokémon (not its side of the field). */
const AT_FOE = new Set(['normal', 'any', 'adjacentFoe', 'allAdjacentFoes', 'allAdjacent', 'randomNormal']);
const IDLE_SCORE = 15;

export function heuristicOpponent(w: AIWeights = DEFAULT_WEIGHTS): Opponent {
  const sights = new WeakMap<Side, Sight>();
  return {
    choose(req, battle, rng) {
      // The sim breaks ties between equal-priority event handlers (getStat's, for one) with the battle's PRNG,
      // so the AI judges on a copy: otherwise every later roll would depend on the AI's thinking.
      const prng = battle.prng;
      battle.prng = prng.clone();
      try {
        const me = battle.sides.find(s => s.activeRequest === (req as unknown))!;
        let sight = sights.get(me);
        if (!sight) sights.set(me, (sight = new Sight(me)));
        sight.catchUp();
        const ai = new Evaluator(battle, me, sight.foeActive(), w, sight.ownSleepAttempts());
        const options = req.forceSwitch ? ai.forcedSwitchOptions(req) : ai.turnOptions(req);
        return pick(options, rng, w) ?? 'default';
      } finally {
        battle.prng = prng;
      }
    },
  };
}

function pick(options: Option[], rng: PRNG, w: AIWeights): string | undefined {
  if (!options.length) return undefined;
  const sorted = [...options].sort((a, b) => b.score - a.score);
  const [best, second] = sorted;
  // A runner-up never spends the one Tera of the battle.
  if (second && best.score > 0 && second.score >= best.score * w.randomMargin && !second.choice.endsWith('terastallize') &&
      rng.random(100) < w.randomPct) {
    return second.choice;
  }
  return best.choice;
}

const fainted = (cond: string) => cond.endsWith(' fnt');

class Evaluator {
  readonly foe: Side;
  readonly self: Pokemon;
  readonly target: Pokemon | null;
  private readonly sleepAttempts: number;

  constructor(
    readonly battle: Battle,
    readonly me: Side,
    seen: SeenFoe | null,
    readonly w: AIWeights,
    private readonly ownSleepAttempts = 0,
  ) {
    this.foe = me.foe;
    this.self = me.active[0];
    this.target = seen?.mon ?? null;
    this.sleepAttempts = seen?.sleepAttempts ?? 0;
  }

  private hpFrac(p: Pokemon) {
    return p.hp / p.maxhp;
  }

  private best(attacker: Pokemon, defender: Pokemon, opts: EstimateOptions = {}) {
    let best: DamageEstimate & {priority: number; id: string} = {exp: 0, pKO: 0, priority: 0, id: ''};
    // An active Pokémon's flags are current (Disable, Choice lock, Taunt...); a benched one's are stale.
    const usable = attacker.moveSlots.filter(s => s.pp > 0 && !(attacker.isActive && s.disabled)).map(s => s.id);
    for (const id of usable.length ? usable : ['struggle']) {
      const e = estimate(this.battle, attacker, defender, id, opts);
      const score = e.exp + e.pKO;
      if (score > best.exp + best.pKO) best = {...e, priority: this.battle.dex.moves.get(id).priority, id};
    }
    return best;
  }

  /** True if `a` moves before `b` with a priority-0 move (ties count as 50/50 → false). */
  private faster(a: Pokemon, b: Pokemon) {
    return a.getActionSpeed() > b.getActionSpeed();
  }

  /** How good it is for `mon` to face the foe's active Pokémon at `hp` (higher is better). */
  private matchup(mon: Pokemon, entering: boolean, hp = mon.hp) {
    if (!this.target) return 0;
    const offense = this.best(mon, this.target);
    const threat = this.best(this.target, mon, {defenderHP: hp});
    let score = offense.exp * 100 + offense.pKO * this.w.ko;
    let incoming = threat.exp * 100;
    if (threat.pKO > 0.5 && (threat.priority > 0 || !this.faster(mon, this.target))) incoming += 50;
    if (entering) incoming += this.hazardDamage(mon) * 100;
    score -= incoming * this.w.defense;
    return score;
  }

  /**
   * How good it is to switch `mon` in by choice: it takes the hazards and `foeMove`, the foe's pick against
   * the Pokémon it expects to face, before it can act, and faces the foe from whatever HP it has left.
   */
  private switchIn(mon: Pokemon, foeMove: string) {
    const hazards = this.hazardDamage(mon);
    const hpOnEntry = mon.hp - hazards * mon.maxhp;
    const hit = hpOnEntry > 0 && foeMove ? estimate(this.battle, this.target!, mon, foeMove, {defenderHP: hpOnEntry, defenderEntering: true}) : NONE;
    const hpLeft = hpOnEntry * (1 - hit.exp);
    const after = hpLeft > 0 ? this.matchup(mon, false, hpLeft) : 0;
    const faints = hpOnEntry > 0 ? hit.pKO : 1;
    const lost = (hazards + hit.exp) * 100 + faints * this.faintCost(mon, mon.hp);
    return (1 - faints) * after - lost * this.w.defense;
  }

  /**
   * How good it is to keep the active Pokémon in, valuing only the HP it really has left: a nearly fainted one
   * has little to save, so it isn't worth a teammate taking a hit for.
   */
  private stayingIn(threat: DamageEstimate & {priority: number}) {
    const self = this.self;
    const target = this.target!;
    const offense = this.best(self, target);
    const first = offense.priority > threat.priority || (offense.priority === threat.priority && this.faster(self, target));
    let incoming = threat.exp * this.hpFrac(self) * 100 + threat.pKO * this.faintCost(self, self.hp);
    if (threat.pKO > 0.5 && !first) incoming += 50;
    // A foe knocked out first never lands its hit.
    if (first) incoming *= 1 - offense.pKO;
    return offense.exp * 100 + offense.pKO * this.w.ko - incoming * this.w.defense;
  }

  private faintCost(mon: Pokemon, hp: number) {
    return this.w.faint * Math.min(1, hp / mon.maxhp / this.w.lowHP);
  }

  /** Fraction of max HP lost to entry hazards on switch-in. */
  private hazardDamage(mon: Pokemon) {
    const conds = this.me.sideConditions;
    let dmg = 0;
    if (conds.stealthrock && mon.getItem().id !== 'heavydutyboots') {
      dmg += 0.125 * 2 ** this.battle.dex.getEffectiveness('Rock', mon.getTypes());
    }
    if (conds.spikes && mon.isGrounded() && mon.getItem().id !== 'heavydutyboots') {
      dmg += [0, 1 / 8, 1 / 6, 1 / 4][conds.spikes.layers ?? 1];
    }
    return Math.min(dmg, this.hpFrac(mon));
  }

  private canSetUp(mon: Pokemon) {
    return mon.moveSlots.some(s => {
      const move = this.battle.dex.moves.get(s.id);
      if (move.category !== 'Status' || s.pp <= 0) return false;
      const boosts = move.target === 'self' ? move.boosts : move.self?.boosts;
      return !!boosts && Object.entries(boosts).some(([k, v]) => (v ?? 0) > 0 && mon.boosts[k as 'atk'] < 6);
    });
  }

  private foeCantAct() {
    const foe = this.target!;
    if (foe.volatiles.mustrecharge) return true;
    if (foe.status !== 'slp' || foe.moveSlots.some(s => this.battle.dex.moves.get(s.id).sleepUsable)) return false;
    return this.stillAsleepChance(foe, this.sleepAttempts) > 0.5;
  }

  // Sleep lasts 1-3 attempts to move, or 2 after Rest, and Early Bird counts each attempt twice. How long it
  // rolled is hidden, even from its own side; only the attempts it has slept through so far show.
  private stillAsleepChance(mon: Pokemon, attempts: number) {
    if (mon.status !== 'slp') return 0;
    const step = mon.hasAbility('earlybird') ? 2 : 1;
    const rested = mon.statusState.source?.side === mon.side;
    const asleepAfter = (n: number) => (rested ? [3] : [2, 3, 4]).filter(t => t - step * n > 0);
    const sofar = asleepAfter(attempts).length;
    return sofar ? asleepAfter(attempts + 1).length / sofar : 0;
  }

  forcedSwitchOptions(req: BotRequest): Option[] {
    const team = req.side.pokemon;
    const reviving = team.some(p => p.active && p.reviving);
    return team.flatMap((p, i) => {
      if (p.active || fainted(p.condition) !== reviving) return [];
      const mon = this.me.pokemon[i];
      return [{choice: `switch ${i + 1}`, score: reviving ? mon.maxhp : this.matchup(mon, true)}];
    });
  }

  turnOptions(req: BotRequest): Option[] {
    const active = req.active?.[0];
    if (!active || !this.target) return [];
    const options: Option[] = [];
    const threat = this.best(this.target, this.self);
    const threatIfTera = active.canTerastallize ? this.best(this.target, this.self, {defenderTera: true}) : threat;

    const usable = active.moves.map((m, i) => ({m, i})).filter(({m}) => !m.disabled);
    const plain = usable.map(({m}) => this.scoreMove(m.id, false, threat));
    const asleep = this.stillAsleepChance(this.self, this.ownSleepAttempts);
    const talkable = plain.filter((_, k) => this.callableBySleepTalk(usable[k].m.id));
    const talked = talkable.length ? talkable.reduce((sum, p) => sum + Math.max(0, p.score), 0) / talkable.length : -50;
    const whileAsleep = (id: string, score: number) => {
      if (id === 'sleeptalk') return this.self.status === 'slp' ? asleep * talked : -50;
      if (this.battle.dex.moves.get(id).sleepUsable) return this.self.status === 'slp' ? score * asleep : -50;
      return score > 0 ? score * (1 - asleep) : score;
    };
    usable.forEach(({m, i}, k) => options.push({choice: `move ${i + 1}`, score: whileAsleep(m.id, plain[k].score)}));
    if (active.canTerastallize) {
      // One rule (docs/plan.md): Tera only when it flips a knockout either way,
      // judged against our best move without it, not just the same move.
      const bestPlainKO = Math.max(0, ...plain.map(p => p.pKO));
      const flipsTheirs = threat.pKO >= 0.5 && threatIfTera.pKO < 0.5;
      usable.forEach(({m, i}) => {
        const tera = this.scoreMove(m.id, true, threatIfTera);
        const flipsOurs = tera.pKO >= 0.5 && bestPlainKO < 0.5;
        if (flipsOurs || flipsTheirs) options.push({choice: `move ${i + 1} terastallize`, score: whileAsleep(m.id, tera.score) + 5});
      });
    }

    // The sim leaves a trap by an unrevealed ability (Shadow Tag, Arena Trap...) out of the request. A player
    // finds out by trying to switch and being refused, so checking the Pokémon itself gives nothing away.
    if (!active.trapped && !this.self.trapped) {
      // Switching gives the foe a free hit, so only consider it under pressure: likely to be KO'd,
      // losing the damage race badly, unable to hurt the foe, or idle while it can set up.
      const ours = this.best(this.self, this.target);
      const struggling = active.moves.length === 1 && active.moves[0].id === 'struggle';
      // Staying in with nothing useful to do hands a foe that can set up a free boost.
      const outpaced = Math.max(-Infinity, ...plain.map(p => p.score)) < IDLE_SCORE && this.canSetUp(this.target);
      const pressured = struggling || outpaced || threat.pKO > 0.4 || threat.exp > 0.55 + ours.exp / 2 || ours.exp < 0.15;
      const current = this.stayingIn(threat);
      // A foe that can't act this turn can't punish a switch.
      const foeIdle = this.foeCantAct();
      const cost = (foeIdle ? 0 : this.w.switchCost + (pressured ? 0 : this.w.comfortableSwitchCost)) +
        (this.self.activeTurns === 0 ? this.w.switchChurn : 0);
      req.side.pokemon.forEach((p, i) => {
        if (p.active || fainted(p.condition)) return;
        const mon = this.me.pokemon[i];
        const value = foeIdle ? this.matchup(mon, true) : this.switchIn(mon, threat.id);
        let gain = (value - current) * this.w.switchGain;
        if (outpaced) gain += Math.max(0, this.best(mon, this.target!).exp - ours.exp) * this.w.setupThreat;
        options.push({choice: `switch ${i + 1}`, score: gain - cost});
      });
    }
    return options;
  }

  private scoreMove(id: string, tera: boolean, threat: DamageEstimate & {priority: number}) {
    const move = this.battle.dex.moves.get(id);
    const target = this.target!;
    const self = this.self;
    const goesFirst = move.priority > threat.priority || (move.priority === threat.priority && this.faster(self, target));
    const likelyKOd = !goesFirst && threat.pKO > 0.5;

    if (move.category !== 'Status') {
      const e = estimate(this.battle, self, target, id, {attackerTera: tera});
      if (e.exp === 0) return {score: -50, pKO: 0};
      let score = e.exp * 100 + e.pKO * this.w.ko;
      if (goesFirst && e.pKO > 0.5) score += this.w.koFirst;
      if (likelyKOd) score *= 1 - this.w.outspedPenalty * threat.pKO;
      if (move.recoil) score -= (e.exp * target.hp * (move.recoil[0] / move.recoil[1]) / self.maxhp) * 60;
      if (move.struggleRecoil) score -= 0.25 * 60;
      score -= this.contactRecoilFrac(move) * 60;
      if (move.mindBlownRecoil || move.id === 'steelbeam') score -= 30;
      if (SELF_DESTRUCT.has(move.id)) score = e.pKO > 0.5 && this.hpFrac(self) < 0.4 ? score : score - 80;
      if (PIVOTS.has(move.id)) score += 5;
      if ((move.id === 'fakeout' || move.id === 'firstimpression') && self.activeTurns > 0) return {score: -50, pKO: 0};
      if (move.flags.futuremove && this.foe.slotConditions[target.position]?.futuremove) return {score: -50, pKO: 0};
      if (move.id === 'suckerpunch' || move.id === 'thunderclap') score *= 0.6; // fails if the target doesn't attack
      if (move.id === 'focuspunch') score *= 0.3;
      if (move.flags.charge && self.getItem().id !== 'powerherb' &&
          !(['solarbeam', 'solarblade'].includes(move.id) && ['sunnyday', 'desolateland'].includes(this.battle.field.effectiveWeather()))) {
        score *= 0.45; // two turns to land
      }
      if (move.flags.recharge) score *= 0.7;
      if (move.self?.boosts && Object.values(move.self.boosts).some(v => (v ?? 0) < 0)) score -= 8;
      return {score, pKO: e.pKO};
    }
    return {score: this.scoreStatus(id, threat, likelyKOd), pKO: 0};
  }

  private callableBySleepTalk(id: string) {
    const move = this.battle.dex.moves.get(id);
    return !move.flags.nosleeptalk && !move.flags.charge && !move.sleepUsable;
  }

  /** Heals fully and cures its status, then sleeps through two turns of free hits. */
  private scoreRest(threat: DamageEstimate, doomed: number) {
    const self = this.self;
    const grounded = self.isGrounded();
    const terrain = this.battle.field.terrain;
    if (self.status === 'slp' || self.hp === self.maxhp || self.hasAbility(['insomnia', 'vitalspirit', 'comatose', 'sweetveil']) ||
        (grounded && (terrain === 'electricterrain' || terrain === 'mistyterrain'))) return -50;
    const gain = 1 - this.hpFrac(self) + (self.status ? 0.25 : 0);
    if (gain < 0.25) return -10;
    const turnsAsleep = self.hasItem(['chestoberry', 'lumberry']) ? 0 : self.hasAbility('earlybird') ? 1 : 2;
    const talks = self.moveSlots.some(s => s.pp > 0 && this.battle.dex.moves.get(s.id).sleepUsable);
    const hitWhileAsleep = this.best(this.target!, self, {defenderHP: self.maxhp}).exp;
    const lost = turnsAsleep * hitWhileAsleep * (talks ? 0.5 : 1);
    const score = (gain - lost) * this.w.recovery - turnsAsleep * (talks ? 5 : 15) - (threat.exp * this.hpFrac(self) > gain ? 40 : 0);
    return score > 0 ? score * doomed : score;
  }

  private contactRecoilFrac(move: Move) {
    const self = this.self;
    const target = this.target!;
    if (!move.flags.contact || self.hasAbility(['longreach', 'magicguard']) || self.hasItem('protectivepads') ||
        (move.flags.punch && self.hasItem('punchingglove'))) return 0;
    const perHit = (target.hasItem('rockyhelmet') ? 1 / 6 : 0) + (target.hasAbility(['roughskin', 'ironbarbs']) ? 1 / 8 : 0);
    if (!perHit) return 0;
    const {multihit} = move;
    // 2-5 hits average 3.1; Skill Link always hits 5 and Loaded Dice 4-5.
    const hits = !multihit ? 1 : typeof multihit === 'number' ? multihit
      : self.hasAbility('skilllink') ? multihit[1] : self.hasItem('loadeddice') ? 4.5 : 3.1;
    return Math.min(this.hpFrac(self), perHit * hits);
  }

  private scoreStatus(id: string, threat: DamageEstimate, likelyKOd: boolean): number {
    const move = this.battle.dex.moves.get(id);
    const self = this.self;
    const target = this.target!;
    const acc = move.accuracy === true ? 1 : move.accuracy / 100;
    const hp = this.hpFrac(self);
    const doomed = likelyKOd ? 0.4 : 1;

    if (this.statusFails(move)) return -50;

    if (move.status && move.target !== 'self') {
      if (move.status === 'slp' && this.sleepClauseBlocks()) return -50;
      if (target.status || target.volatiles.substitute || !this.canStatus(target, move.status, move)) return -20;
      const value: Record<string, number> = {
        slp: 70,
        par: this.faster(target, self) ? 55 : 35,
        brn: target.getStat('atk', false, true) > target.getStat('spa', false, true) ? 55 : 20,
        tox: 45,
        psn: 30,
        frz: 50,
      };
      return (value[move.status] ?? 30) * (this.w.status / 45) * acc * doomed * (0.5 + this.hpFrac(target) / 2);
    }
    if (move.id === 'yawn') {
      if (this.sleepClauseBlocks()) return -50;
      return target.status || target.volatiles.yawn ? -20 : 35 * doomed;
    }

    if (HAZARDS[move.id]) {
      const cond = this.foe.sideConditions[move.id];
      if (cond && (cond.layers ?? 1) >= HAZARDS[move.id]) return -20;
      const left = this.foe.pokemon.filter(p => p.hp > 0 && !p.isActive).length;
      return (15 + this.w.hazards * left) * doomed * (cond ? 0.6 : 1);
    }
    if (REMOVAL.has(move.id)) {
      const mine = Object.keys(this.me.sideConditions).some(c => HAZARDS[c]);
      return mine ? 45 * doomed : 0;
    }

    // Heal-flagged moves that don't heal the user in singles.
    if (move.id === 'revivalblessing') {
      // Fails unless a teammate has fainted; brings one back at half HP.
      return this.me.pokemon.some(p => p.fainted) ? 0.5 * this.w.recovery * doomed : -50;
    }
    if (move.id === 'healingwish' || move.id === 'lunardance') {
      // The user faints so the next Pokémon in comes in fully healed.
      const bench = this.me.pokemon.filter(p => !p.isActive && !p.fainted);
      if (!bench.length) return -50;
      const gain = Math.max(...bench.map(p => 1 - this.hpFrac(p) + (p.status ? 0.3 : 0)));
      const lifeLeft = threat.pKO > 0.5 ? 0.2 : hp; // little to lose if it's going down anyway
      const score = (gain - lifeLeft) * this.w.recovery - 20;
      return score > 0 ? score * doomed : score;
    }
    if (move.id === 'healpulse' || move.id === 'floralhealing') return -50; // would heal the foe
    if (move.id === 'swallow' && !self.volatiles.stockpile) return -50;
    if (move.id === 'wish') return this.me.slotConditions[self.position].wish ? -30 : hp < 0.6 ? 35 : 10;

    if (move.id === 'rest') return this.scoreRest(threat, doomed);
    if (move.heal || move.flags.heal || ['strengthsap', 'synthesis', 'morningsun', 'moonlight', 'shoreup'].includes(move.id)) {
      if (hp > 0.75) return -10;
      const missing = 1 - hp;
      const score = missing * this.w.recovery - (threat.exp * hp > missing ? 40 : 0);
      return score > 0 ? score * doomed : score;
    }

    const boosts = move.boosts && (move.target === 'self' || move.target === 'adjacentAllyOrSelf') ? move.boosts : move.self?.boosts;
    if (boosts && Object.values(boosts).some(v => (v ?? 0) > 0)) {
      const already = Math.max(...Object.entries(boosts).map(([k, v]) => ((v ?? 0) > 0 ? self.boosts[k as 'atk'] : -6)));
      if (already >= 6) return -30;
      const safe = threat.exp < 0.4 ? 1 : threat.exp < 0.7 ? 0.45 : 0.15;
      const undone = target.moveSlots.some(s => s.pp > 0 && !s.disabled && UNDOES_BOOSTS.has(s.id)) ? 0.25 : 1;
      const ignored = target.hasAbility('unaware') && !boosts.spe && !self.hasAbility(['moldbreaker', 'teravolt', 'turboblaze']) ? 0.2 : 1;
      return this.w.setup * safe * doomed * undone * ignored - already * 12;
    }

    if (move.id === 'substitute') return self.volatiles.substitute || hp <= 0.5 ? -20 : threat.exp < 0.25 ? 30 : 5;
    if (move.stallingMove) return this.battle.turn > 1 && self.lastMove?.id === move.id ? -30 : 5;
    if (SCREENS.has(move.id)) return this.me.sideConditions[move.id] ? -20 : 30 * doomed;
    if (move.weather || move.terrain || move.pseudoWeather) return 15;
    if (move.id === 'haze' || move.id === 'clearsmog') {
      return Object.values(target.boosts).some(v => v > 0) ? 50 : -10;
    }
    if (['whirlwind', 'roar', 'dragontail', 'circlethrow'].includes(move.id)) {
      return Object.values(target.boosts).some(v => v > 0) ? 50 : 10;
    }
    if (move.id === 'healbell' || move.id === 'aromatherapy') {
      const statused = this.me.pokemon.filter(p => p.hp && p.status).length;
      return statused ? (20 + 15 * statused) * doomed : -50;
    }
    if (move.id === 'leechseed' && (target.volatiles.leechseed || target.hasType('Grass'))) return -50;
    if (move.id === 'taunt' && target.volatiles.taunt) return -50;
    if (move.id === 'encore') {
      // Fails on a target that hasn't moved since coming in (unless it moves first this turn),
      // is already encored, or last used a move Encore can't repeat.
      const last = target.lastMove;
      if (target.volatiles.encore || (last ? last.flags.failencore : !this.faster(target, self))) return -50;
    }
    if (['taunt', 'encore', 'trick', 'switcheroo', 'destinybond', 'painsplit', 'leechseed'].includes(move.id)) return 20 * doomed;
    const noSwitchIn = !this.battle.canSwitch(self.side);
    if (move.id === 'teleport' && noSwitchIn) return -50;
    if (move.id === 'shedtail' && (noSwitchIn || self.hp <= Math.floor(self.maxhp / 2))) return -50;
    if (PIVOTS.has(move.id)) return 20;
    return 10 * doomed;
  }

  private statusFails(move: {id: string; target: string; type: string; flags: {reflectable?: 1; bypasssub?: 1; sound?: 1}}) {
    if (!AT_FOE.has(move.target)) return false;
    const target = this.target!;
    const self = this.self;
    if (self.hasAbility('prankster') && !this.battle.dex.getImmunity('prankster', target)) return true;
    if (target.volatiles.substitute && !move.flags.bypasssub && !self.hasAbility('infiltrator')) return true;
    const ability = target.getAbility();
    if (ability.flags.breakable && self.hasAbility(['moldbreaker', 'teravolt', 'turboblaze'])) return false;
    if (ability.id === 'goodasgold' || (ability.id === 'magicbounce' && move.flags.reflectable)) return true;
    if (ability.id === 'soundproof' && move.flags.sound) return true;
    if (BLOCKED_MOVES[ability.id]?.includes(move.id)) return true;
    return ABSORB[ability.id] === move.type;
  }

  // Sleep Clause Mod blocks it when one of their Pokémon is already asleep from something other than its own
  // side (Rest doesn't count). Mirrors the sim.
  private sleepClauseBlocks() {
    if (!this.battle.ruleTable.has('sleepclausemod')) return false;
    return this.foe.pokemon.some(p => p.hp && p.status === 'slp' && !p.statusState.source?.isAlly(p));
  }

  private canStatus(target: Pokemon, status: string, move: {flags: {powder?: 1}; type: string}) {
    const types = target.getTypes();
    const ability = target.getAbility().id;
    if (this.battle.field.terrain === 'mistyterrain' && target.isGrounded()) return false;
    if (this.battle.dex.getImmunity(move.type, types) === false) return false;
    if (move.flags.powder && (types.includes('Grass') || ability === 'overcoat' || target.getItem().id === 'safetygoggles')) return false;
    if (['purifyingsalt', 'comatose', 'goodasgold', 'magicbounce'].includes(ability)) return false;
    if (status === 'brn') return !types.includes('Fire') && !['waterveil', 'waterbubble', 'thermalexchange'].includes(ability);
    if (status === 'par') return !types.includes('Electric') && ability !== 'limber';
    if (status === 'tox' || status === 'psn') {
      return !types.includes('Poison') && !types.includes('Steel') && !['immunity', 'pastelveil'].includes(ability);
    }
    if (status === 'slp') {
      return !['insomnia', 'vitalspirit', 'sweetveil'].includes(ability) && this.battle.field.terrain !== 'electricterrain';
    }
    return true;
  }
}
