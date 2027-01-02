import {existsSync, readFileSync, readdirSync} from 'node:fs';
import {join} from 'node:path';
import {Battle, PRNG, Pokemon, State, Teams, extractChannelMessages, toID} from '@pkmn/sim';
import {Battle as ClientBattle} from '@pkmn/client';
import {Protocol} from '@pkmn/protocol';
import {heuristicOpponent} from '@/ai/heuristic';
import {Sight} from '@/ai/sight';
import {BattleSession, ChoiceError, type Opponent, type StepResult} from '@/engine/session';
import {generateTeams} from '@/engine/practice-teams';
import {clientSets, gens} from '@/engine/gens';
import {IllusionAwareReader} from '@/engine/illusion';
import {illusionClues, onlyIllusionCouldShow} from '@/ai/sets';
import randbatsSets from '@/data/randbats-sets.json';
import {frameField, type BattleView, type Frame, type FrameMon, type PokemonView} from '@/engine/view';
import type {PuzzleFile} from '@/engine/puzzle';

const dir = join(import.meta.dirname, '..', 'public', 'puzzles');
const puzzles: PuzzleFile[] = existsSync(dir)
  ? readdirSync(dir).filter(f => f.endsWith('.json')).map(f => JSON.parse(readFileSync(join(dir, f), 'utf8')))
  : [];
const argN = process.argv.indexOf('--n');
const n = argN >= 0 ? Number(process.argv[argN + 1]) : 200;
const print = process.argv.includes('--print');
const verbose = process.argv.includes('--verbose');

function pickChoice(view: BattleView, rng: PRNG): string {
  const p = view.prompt!;
  if (p.kind === 'switch') return `switch ${p.switches[rng.random(p.switches.length)].slot}`;
  const moves = p.moves.filter(m => !m.disabled);
  if (p.switches.length && (moves.length === 0 || rng.random(5) === 0)) {
    return `switch ${p.switches[rng.random(p.switches.length)].slot}`;
  }
  if (!moves.length) return 'move 1';
  const tera = p.canTera && rng.random(8) === 0 ? ' terastallize' : '';
  return `move ${moves[rng.random(moves.length)].slot}${tera}`;
}

function firstDiff(a: string[], b: string[]) {
  const k = a.findIndex((line, j) => line !== b[j]);
  const at = k < 0 ? Math.min(a.length, b.length) : k;
  return `at line ${at}: ${JSON.stringify(a.slice(at - 2, at + 2))} vs ${JSON.stringify(b.slice(at - 2, at + 2))}`;
}

function fail(msg: string): never {
  console.error(`FAIL: ${msg}`);
  process.exit(1);
}

function passed(scenario: string) {
  if (verbose) console.log(scenario);
}

function changedPath(a: unknown, b: unknown, path: string): string {
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    const x = a as Record<string, unknown>, y = b as Record<string, unknown>;
    for (const k of new Set([...Object.keys(x), ...Object.keys(y)])) {
      if (JSON.stringify(x[k]) !== JSON.stringify(y[k])) return changedPath(x[k], y[k], `${path}.${k}`);
    }
  }
  return `${path}: ${JSON.stringify(a)?.slice(0, 80)} -> ${JSON.stringify(b)?.slice(0, 80)}`;
}

// A resumed game replays the AI's past choices without asking it again, so its thinking must leave the battle untouched.
function watched(where: () => string): Opponent {
  const ai = heuristicOpponent();
  let decision = 0;
  const snapshot = (battle: Battle) => {
    try {
      return State.serializeBattle(battle);
    } catch (e) {
      fail(`couldn't snapshot the battle around AI decision ${decision} (${(e as Error).message}): the AI likely left one of its stand-in Pokémon in it ${where()}`);
    }
  };
  return {
    choose(req, battle, rng) {
      const before = snapshot(battle), json = JSON.stringify(before);
      const choice = ai.choose(req, battle, rng);
      const after = snapshot(battle);
      if (JSON.stringify(after) !== json) fail(`AI decision ${decision} changed ${changedPath(before, after, 'battle')} ${where()}`);
      decision++;
      return choice;
    },
  };
}

// The sim announces these as their base species.
const PROTOCOL_NAME: Record<string, string> = {'Greninja-Bond': 'Greninja', 'Rockruff-Dusk': 'Rockruff'};

function sameMon(shown: PokemonView | null, mon: FrameMon | null, foe: boolean): string | null {
  if (!shown) return !mon || (foe && mon.fainted) ? null : `frame has ${mon.species}, view has none`;
  if (!mon) return `frame has none, view has ${shown.species}`;
  if (mon.fainted !== shown.fainted) return `${mon.species} fainted ${mon.fainted} vs ${shown.fainted}`;
  if (mon.fainted) return null;
  const species = PROTOCOL_NAME[shown.disguise ?? shown.species] ?? shown.disguise ?? shown.species;
  if (mon.species !== species) return `species ${mon.species} vs ${species}`;
  if (mon.hp !== shown.hp || mon.maxhp !== shown.maxhp) return `${species} HP ${mon.hp}/${mon.maxhp} vs ${shown.hp}/${shown.maxhp}`;
  if ((mon.status ?? '') !== (shown.status ?? '')) return `${species} status ${mon.status} vs ${shown.status}`;
  return null;
}

const noFrame = (): Frame => ({me: null, foe: null, field: frameField({pseudoWeather: []}, [], [])});
let frame = noFrame();
let events = 0;
// Playback ends on the last event's frame, so it has to match the view shown afterwards.
function checkEvents(step: StepResult, where: string) {
  let end = 0;
  let hits = 0;
  for (const e of step.events) {
    if (e.logEnd < end || e.logEnd > step.log.length) fail(`event logEnd ${e.logEnd} out of order ${where}`);
    end = e.logEnd;
    if (e.frame) frame = e.frame;
    if (e.kind === 'move' && (!e.move || !e.side || !e.type || !e.category)) fail(`incomplete move event ${JSON.stringify(e)} ${where}`);
    if (e.kind === 'move' && e.still && e.outcome) fail(`[still] move with an outcome ${JSON.stringify(e)} ${where}`);
    if (e.kind === 'move') hits = 0;
    if (e.hit !== undefined && e.hit !== ++hits) fail(`hit ${e.hit}, expected ${hits} ${where}`);
  }
  events += step.events.length;
  const count = (kind: string) => step.events.filter(e => e.kind === kind).length;
  const lines = (re: RegExp) => step.log.filter(l => re.test(l)).length;
  if (count('faint') !== lines(/ fainted!$/)) fail(`${count('faint')} faint events, ${lines(/ fainted!$/)} faint lines ${where}`);
  if (count('move') < lines(/ used \*\*/)) fail(`${count('move')} move events, ${lines(/ used \*\*/)} move lines ${where}`);
  const mismatch = sameMon(step.view.me.active, frame.me, false) ?? sameMon(step.view.foe.active, frame.foe, true);
  if (mismatch) fail(`last frame differs from the view: ${mismatch} ${where}`);
  const field = JSON.stringify(frameField(step.view.field, step.view.me.conditions, step.view.foe.conditions));
  if (JSON.stringify(frame.field) !== field) fail(`last frame's field ${JSON.stringify(frame.field)} differs from the view's ${field} ${where}`);
}

// What the AI has seen of the player's team must stay within what's on screen, and agree with Illusion and Transform.
function checkSeen(v: BattleView, where: string) {
  for (const p of v.me.team) {
    const seen = p.seenByFoe;
    if (seen === undefined) fail(`${p.species} has no seenByFoe ${where}`);
    if (p.active && !p.disguise && seen === null) fail(`active ${p.species} not seen by the foe ${where}`);
    const extra = seen?.moves.filter(m => !p.moveDetails?.some(d => d.name === m));
    if (extra?.length) fail(`${p.species} seen moves ${extra} it doesn't have ${where}`);
  }
}

function setOf(species: string, ability: string, item: string, moves: string[]) {
  const evs = {hp: 85, atk: 85, def: 85, spa: 85, spd: 85, spe: 85}, ivs = {hp: 31, atk: 31, def: 31, spa: 31, spd: 31, spe: 31};
  return {name: species, species, ability, item, moves, level: 80, evs, ivs, teraType: 'Dark', gender: 'M'};
}

function scripted(choices: string[]): Opponent {
  return {choose: () => choices.shift() ?? 'default'};
}

function checkDisguises() {
  const player = Teams.pack([
    setOf('Zoroark', 'Illusion', 'Life Orb', ['Night Daze', 'Flamethrower', 'Sludge Bomb', 'U-turn']),
    setOf('Ditto', 'Imposter', 'Expert Belt', ['Transform']),
    setOf('Toxapex', 'Regenerator', 'Black Sludge', ['Toxic', 'Recover', 'Haze', 'Surf']),
  ] as never);
  const ai = Teams.pack([
    setOf('Garchomp', 'Rough Skin', 'Rocky Helmet', ['Earthquake', 'Stealth Rock', 'Scale Shot', 'Fire Fang']),
    setOf('Clefable', 'Magic Guard', 'Leftovers', ['Moonblast', 'Calm Mind', 'Soft-Boiled', 'Thunder Wave']),
  ] as never);
  const s = new BattleSession({
    playerTeam: player, aiTeam: ai, battleSeed: 'sodium,11111111111111111111111111111111', aiSeed: 'sodium,22222222222222222222222222222222',
    opponent: scripted(['move 2', 'move 1']),
  });
  const mon = (v: BattleView, name: string) => v.me.team.find(p => p.name === name)!;
  const expect = (ok: boolean, what: string) => ok || fail(`disguises: ${what}`);

  let v = s.start().view;
  expect(mon(v, 'Zoroark').disguise === 'Toxapex', 'Zoroark leads disguised as Toxapex');
  expect(mon(v, 'Zoroark').seenByFoe === null, 'a disguised Zoroark is unseen');
  expect(mon(v, 'Toxapex').seenByFoe !== null, 'its disguise counts as seen');
  expect(mon(v, 'Ditto').seenByFoe === null, 'Ditto is unseen on the bench');

  v = s.choose('move 1').view;
  expect(mon(v, 'Zoroark').seenByFoe === null, 'Zoroark stays unseen while the disguise holds');
  const disguise = mon(v, 'Toxapex').seenByFoe;
  expect(!!disguise && !disguise.item && !disguise.moves.length, "what Zoroark showed isn't marked on the real Toxapex");

  v = s.choose('move 2').view;
  const zoroark = mon(v, 'Zoroark');
  expect(!zoroark.disguise && zoroark.seenByFoe?.ability === true, 'a broken Illusion reveals Zoroark and its ability');
  const unmasked = zoroark.seenByFoe;
  expect(!!unmasked?.moves.includes('Night Daze') && unmasked.item, 'what Zoroark showed in disguise is filed under Zoroark once it breaks');
  const real = mon(v, 'Toxapex').seenByFoe;
  expect(!!real && !real.item && !real.moves.length, 'and taken off the Toxapex it posed as');

  v = s.choose('switch 2').view;
  const ditto = mon(v, 'Ditto');
  expect(ditto.active && ditto.species === 'Garchomp', 'Ditto is in, transformed');
  const copied = ditto.seenByFoe;
  expect(!!copied?.ability && copied.moves.length === ditto.moveDetails!.length && !copied.item, "a transformed Ditto's copied moves and ability are seen, its item isn't");
  const sight = new Sight(s.sim.sides[1]);
  sight.catchUp();
  expect(sight.foeActive()?.mon.item !== 'expertbelt', "the AI doesn't see a transformed Ditto's unrevealed item");

  for (let turn = 0; !v.result && mon(v, 'Ditto').active && turn < 10; turn++) v = s.choose(v.prompt?.kind === 'switch' ? 'default' : 'move 1').view;
  const after = mon(v, 'Ditto').seenByFoe;
  expect(!!after?.ability && !after.moves.includes('Transform'), 'once out, Ditto shows Imposter as seen and Transform as unseen');
  checkSeen(v, 'after the disguise battle');
  passed('Illusion and Transform agree with what the AI has seen');
}
checkDisguises();

// Transform copies the ability the target has at that moment; a later change to the target doesn't carry over.
function checkCopiedAbility() {
  const battle = (player: ReturnType<typeof setOf>, ai: string[], aiChoices: string[]) => new BattleSession({
    playerTeam: Teams.pack([player, setOf('Blissey', 'Natural Cure', 'Leftovers', ['Soft-Boiled'])] as never),
    aiTeam: Teams.pack(ai.map(sp => setOf(sp, sp === 'Ditto' ? 'Imposter' : 'Natural Cure', 'Leftovers', sp === 'Ditto' ? ['Transform'] : ['Soft-Boiled'])) as never),
    battleSeed: 'sodium,33333333333333333333333333333333', aiSeed: 'sodium,44444444444444444444444444444444', opponent: scripted(aiChoices),
  });
  const copied = (v: BattleView) => v.foe.active?.transformed ? v.foe.active.ability ?? v.foe.active.possibleAbilities?.join('/') : 'not transformed';

  let s = battle({...setOf('Ogerpon-Cornerstone', 'Sturdy', 'Cornerstone Mask', ['Ivy Cudgel', 'Synthesis']), teraType: 'Rock'}, ['Ditto'], []);
  s.start();
  let v = s.choose('move 2 terastallize').view;
  if (copied(v) !== 'Sturdy') fail(`a Ditto that copied Ogerpon before it terastallized shows ${copied(v)}, not Sturdy`);

  s = battle(setOf('Alakazam', 'Magic Guard', 'Leftovers', ['Skill Swap', 'Recover']), ['Chansey', 'Ditto'], ['move 1', 'switch 2']);
  s.start();
  s.choose('move 1');
  v = s.choose('move 2').view;
  if (copied(v) !== 'Natural Cure') fail(`a Ditto that copied an Alakazam after it Skill Swapped shows ${copied(v)}, not Natural Cure`);
  passed('a transformed foe shows the ability it copied, not its target\'s current or original one');
}
checkCopiedAbility();

// A move Pikachu can't have, shown by a Zoroark posing as it, stays in the AI's picture only while that Zoroark may be in.
// Once it's out, nothing it showed in that stint counts for Pikachu: not its moves, and not its item.
function checkImpossibleMoves() {
  const player = Teams.pack([
    setOf('Zoroark', 'Illusion', 'Life Orb', ['Dark Pulse', 'Flamethrower', 'Nasty Plot', 'Sludge Bomb']),
    setOf('Corviknight', 'Pressure', 'Leftovers', ['Brave Bird', 'Body Press', 'Roost', 'Defog']),
    setOf('Pikachu', 'Lightning Rod', 'Light Ball', ['Volt Tackle', 'Surf', 'Knock Off', 'Play Rough']),
  ] as never);
  const ai = Teams.pack(['Blissey', 'Chansey', 'Slowbro', 'Toxapex'].map(sp => setOf(sp, 'Natural Cure', 'Heavy-Duty Boots', ['Calm Mind', 'Soft-Boiled', 'Protect', 'Wish'])) as never);
  const s = new BattleSession({
    playerTeam: player, aiTeam: ai, battleSeed: 'sodium,33333333333333333333333333333333', aiSeed: 'sodium,44444444444444444444444444444444',
    opponent: scripted([]),
  });
  const pictured = () => {
    const sight = new Sight(s.sim.sides[1]);
    sight.catchUp();
    const mon = sight.foeActive()?.mon;
    return {moves: mon?.moveSlots.map(m => m.id as string) ?? [], item: mon?.item, species: mon?.species.name, types: mon?.getTypes(), level: mon?.level};
  };
  const expect = (ok: boolean, what: string) => ok || fail(`impossible moves: ${what}`);
  s.start();
  s.choose('move 1');
  expect(pictured().moves.includes('darkpulse'), 'the AI expects Dark Pulse from the "Pikachu" that just used it');
  expect(pictured().item === 'lifeorb', 'and the Life Orb it showed');
  expect(pictured().species === 'Zoroark' && pictured().types?.join() === 'Dark', `the "Pikachu" that used Dark Pulse is pictured as the Zoroark it is, not ${pictured().species}`);
  expect(pictured().level === 83, `at Random Battles' level for Zoroark, not this test Zoroark's level ${pictured().level}`);
  const tip = s.view().me.team.find(p => p.name === 'Zoroark')!.seenByFoe;
  expect(!!tip?.ability && !!tip.item && tip.moves.join() === 'Dark Pulse', `the player's Zoroark shows as seen with Illusion, Life Orb and Dark Pulse, not ${JSON.stringify(tip)}`);
  s.choose('switch 2');
  s.choose('switch 2');
  s.choose('move 1');
  expect(pictured().moves.includes('darkpulse'), 'the AI expects Dark Pulse again from the "Pikachu" that used it again');
  s.choose('switch 2');
  s.choose('switch 3');
  for (let i = 1; i <= 4; i++) s.choose(`move ${i}`);
  const real = pictured();
  expect(!real.moves.includes('darkpulse') && real.moves.length === 4, `the real Pikachu is pictured with its own 4 moves, not ${real.moves}`);
  expect(real.item !== 'lifeorb', "the real Pikachu isn't pictured with the Life Orb Zoroark showed");
  passed("what a disguised Zoroark showed leaves the AI's picture once it has switched out");
}
checkImpossibleMoves();

/** A side's channel of the log, read the way the AI's Sight reads it. */
function sideReader(sim: Battle, side: 'p1' | 'p2') {
  const channel = side === 'p1' ? 1 : 2;
  const reader = new IllusionAwareReader(new ClientBattle(gens, side as never, clientSets(side, sim[side].team) as never), illusionClues);
  for (const line of extractChannelMessages(sim.log.join('\n'), [channel])[channel]) {
    const {args, kwArgs} = Protocol.parseBattleLine(line);
    reader.add(args as string[], kwArgs as Record<string, unknown>);
  }
  return reader;
}

function aiReader(s: BattleSession) {
  const reader = sideReader(s.sim, 'p2');
  const named = (species: string) => reader.client.p1.team.filter(p => p.speciesForme === species);
  return {named, isLead: (species: string) => named(species).some(p => reader.isLead(p))};
}

// Each way a disguised Zoroark's stint can end, and a real Pokémon's stint that must not be mistaken for one.
function checkStintEnds() {
  const team = (corviknight: string[]) => Teams.pack([
    setOf('Zoroark', 'Illusion', 'Life Orb', ['Nasty Plot', 'Dark Pulse', 'Flamethrower', 'Sludge Bomb']),
    setOf('Corviknight', 'Pressure', 'Leftovers', corviknight),
    setOf('Pikachu', 'Lightning Rod', 'Light Ball', ['Volt Tackle', 'Surf', 'Knock Off', 'Play Rough']),
  ] as never);
  const foes = (moves: string[]) => Teams.pack(['Blissey', 'Chansey'].map(sp => setOf(sp, 'Natural Cure', 'Heavy-Duty Boots', moves)) as never);
  const battle = (player: string, ai: string, aiChoices: string[] = []) => new BattleSession({
    playerTeam: player, aiTeam: ai, battleSeed: 'sodium,55555555555555555555555555555555', aiSeed: 'sodium,66666666666666666666666666666666',
    opponent: scripted(aiChoices),
  });
  const mon = (v: BattleView, name: string) => v.me.team.find(p => p.name === name)!;
  const expect = (ok: boolean, what: string) => ok || fail(`stint ends: ${what}`);
  const corviknight = ['Brave Bird', 'Body Press', 'Roost', 'Defog'];
  const harmless = ['Soft-Boiled', 'Protect', 'Wish', 'Calm Mind'];

  let s = battle(team(corviknight), foes(['Toxic', ...harmless.slice(0, 3)]));
  let v = s.start().view;
  for (let turn = 0; v.prompt?.kind !== 'switch' && turn < 20; turn++) v = s.choose('move 2').view;
  expect(mon(v, 'Zoroark').hp === 0, 'Zoroark faints in disguise to poison and Life Orb');
  const [shown] = aiReader(s).named('Pikachu');
  expect(!shown.fainted && !shown.item && !shown.status, "a Zoroark fainting in disguise leaves its disguise standing, without its item or poison");
  s.choose('switch 3');
  v = s.choose('move 1').view;
  expect(!!mon(v, 'Pikachu').seenByFoe?.moves.includes('Volt Tackle') && aiReader(s).named('Pikachu').length === 1, 'the AI then sees one Pikachu, with its own moves');

  s = battle(team(corviknight), foes(harmless));
  s.start();
  s.choose('move 1');
  s.choose('switch 2');
  expect(!aiReader(s).isLead('Pikachu'), "a lead known to have been a disguise isn't the lead");

  s = battle(team(corviknight), foes(['Spore', 'Seismic Toss', 'Protect', 'Wish']), ['move 1', 'move 2']);
  s.start();
  s.choose('move 1');
  v = s.choose('move 1').view;
  expect(!mon(v, 'Zoroark').disguise, "Zoroark sleeps a turn in disguise, then a hit breaks its Illusion");
  expect(aiReader(s).isLead('Zoroark') && !aiReader(s).isLead('Pikachu'), 'once its Illusion breaks, a Zoroark lead is the lead');
  s.choose('switch 3');
  const sight = new Sight(s.sim.sides[1]);
  sight.catchUp();
  expect(sight.foeActive()?.sleepAttempts === 0, "the real Pikachu doesn't inherit the sleep turns of the Zoroark that posed as it");

  s = battle(team(['Iron Head', 'Body Press', 'Roost', 'Defog']), foes(harmless));
  s.start();
  s.choose('switch 2');
  s.choose('move 1');
  v = s.choose('switch 2').view;
  expect(!!mon(v, 'Corviknight').seenByFoe?.moves.includes('Iron Head'), "a move outside both its movepool and Zoroark's stays seen");
  expect(!onlyIllusionCouldShow('Uxie', 'nastyplot'), 'a move an older generator gave the species passes for its own');

  for (const [how, aiMoves] of [['its Illusion breaks', ['Seismic Toss', ...harmless.slice(0, 3)]], ['it switches out', harmless]] as const) {
    s = battle(team(corviknight), foes([...aiMoves]));
    s.start();
    s.choose('move 1 terastallize');
    s.choose('switch 2');
    expect(!aiReader(s).named('Pikachu').some(p => p.terastallized), `once ${how}, a Zoroark that Terastallized in disguise leaves its disguise untouched`);
    s.choose('switch 3');
    v = s.choose('move 1').view;
    expect(aiReader(s).named('Pikachu').length === 1 && !!mon(v, 'Pikachu').seenByFoe?.moves.includes('Volt Tackle'), `once ${how}, the AI then sees one Pikachu, with its own moves`);
  }

  s = battle(team(corviknight), foes(['Seismic Toss', 'Toxic', 'Soft-Boiled', 'Protect']), ['move 1', 'move 2', ...Array(30).fill('move 3')]);
  s.start();
  v = s.choose('move 1').view;
  expect(!mon(v, 'Zoroark').disguise, 'a hit breaks the Illusion of a Zoroark lead');
  s.choose('move 1');
  s.choose('switch 2');
  v = s.choose('switch 2').view;
  expect(mon(v, 'Zoroark').disguise === 'Pikachu', 'Zoroark comes back disguised as Pikachu');
  for (let turn = 0; v.prompt?.kind !== 'switch' && turn < 30; turn++) v = s.choose('move 2').view;
  expect(mon(v, 'Zoroark').hp === 0, 'Zoroark faints in disguise to poison and Life Orb');
  const [knownZoroark] = aiReader(s).named('Zoroark');
  expect(knownZoroark.fainted && !aiReader(s).named('Pikachu').some(p => p.fainted || p.moveSlots.length),
    'a Zoroark already seen that faints in disguise is filed as fainted, and its disguise left standing');
  passed("a disguised Zoroark's stint is undone however it ends, and only then");
}
checkStintEnds();

function checkRevivedDisguise() {
  const player = Teams.pack([
    setOf('Zoroark', 'Illusion', 'Life Orb', ['Dark Pulse', 'Flamethrower', 'Sludge Bomb', 'U-turn']),
    setOf('Pawmot', 'Volt Absorb', 'Leftovers', ['Revival Blessing', 'Double Shock', 'Close Combat', 'Ice Punch']),
  ] as never);
  const ai = Teams.pack(['Blissey', 'Chansey'].map(sp => setOf(sp, 'Natural Cure', 'Heavy-Duty Boots', ['Toxic', 'Soft-Boiled', 'Protect', 'Wish'])) as never);
  const s = new BattleSession({
    playerTeam: player, aiTeam: ai, battleSeed: 'sodium,55555555555555555555555555555555', aiSeed: 'sodium,66666666666666666666666666666666',
    opponent: scripted([]),
  });
  const expect = (ok: boolean, what: string) => ok || fail(`revived disguise: ${what}`);
  let v = s.start().view;
  for (let turn = 0; v.prompt?.kind !== 'switch' && turn < 30; turn++) v = s.choose('move 1').view;
  expect(v.me.team.find(p => p.name === 'Zoroark')!.hp === 0, 'Zoroark faints in disguise to poison and Life Orb');
  s.choose('switch 2');
  s.choose('move 1');
  v = s.choose('switch 2').view;
  expect(v.me.team.find(p => p.name === 'Zoroark')!.hp > 0, 'Revival Blessing brings back a Zoroark the AI never saw');
  passed('reviving a Zoroark that fainted in disguise keeps the battle going');
}
checkRevivedDisguise();

function checkDisabledMoves() {
  const garchomp = (item: string) => Teams.pack([
    setOf('Garchomp', 'Rough Skin', item, ['Earthquake', 'Outrage', 'Stone Edge', 'Fire Fang']),
    setOf('Corviknight', 'Pressure', 'Leftovers', ['Brave Bird', 'Body Press', 'Roost', 'Defog']),
  ] as never);
  const foes = (ability: string, moves: string[]) => Teams.pack(['Blissey', 'Chansey'].map(sp => setOf(sp, ability, 'Heavy-Duty Boots', moves)) as never);
  const guessAfterEarthquake = (player: string, ai: string) => {
    const s = new BattleSession({
      playerTeam: player, aiTeam: ai, battleSeed: 'sodium,77777777777777777777777777777777', aiSeed: 'sodium,88888888888888888888888888888888',
      opponent: scripted(['move 1']),
    });
    s.start();
    s.choose('move 1');
    const sight = new Sight(s.sim.sides[1]);
    sight.catchUp();
    return sight.foeActive()!.mon.moveSlots;
  };
  const expect = (ok: boolean, what: string) => ok || fail(`disabled moves: ${what}`);
  const harmless = ['Soft-Boiled', 'Protect', 'Wish'];

  let slots = guessAfterEarthquake(garchomp('Life Orb'), foes('Natural Cure', ['Torment', ...harmless]));
  expect(slots.some(s => s.id === 'earthquake' && s.disabled), 'a Tormented foe is pictured unable to repeat its move');

  slots = guessAfterEarthquake(garchomp('Choice Scarf'), foes('Natural Cure', harmless));
  expect(slots.every(s => !s.disabled), "a Choice lock doesn't show while the item is hidden");

  slots = guessAfterEarthquake(garchomp('Choice Scarf'), foes('Frisk', harmless));
  expect(slots.every(s => !s.disabled === (s.id === 'earthquake')), 'a foe whose Choice Scarf was Frisked is pictured locked into its move');

  let atSwitch: {id: string; disabled: boolean | string}[] = [];
  const aiChoices = ['move 2', 'move 1'];
  const s = new BattleSession({
    playerTeam: garchomp('Life Orb'),
    aiTeam: Teams.pack(['Electrode', 'Blissey'].map(sp => setOf(sp, 'Static', 'Heavy-Duty Boots', ['Disable', 'Thunderbolt', 'Protect', 'Soft-Boiled'])) as never),
    battleSeed: 'sodium,77777777777777777777777777777777', aiSeed: 'sodium,88888888888888888888888888888888',
    opponent: {
      choose: (req, battle) => {
        if (!req.forceSwitch) return aiChoices.shift() ?? 'move 3';
        const sight = new Sight(battle.sides[1]);
        sight.catchUp();
        atSwitch = sight.foeActive()!.mon.moveSlots;
        return 'switch 2';
      },
    },
  });
  s.start();
  s.choose('move 4');
  s.choose('move 1');
  expect(atSwitch.some(s => s.id === 'firefang' && s.disabled),
    'a move Disabled in the turn that KOs the AI is pictured disabled as it picks a replacement');
  passed('the AI sees which of the foe\'s moves are disabled, unless that gives away its item');
}
checkDisabledMoves();

// Disable ends in the residuals, before the faint switch, while the sim's slot flags stay as the turn began.
function checkEndedDisable() {
  const expect = (ok: boolean, what: string) => ok || fail(`ended Disable: ${what}`);
  let atSwitch: {id: string; disabled: boolean | string}[] = [];
  let stale = false;
  const aiChoices = ['move 1', 'move 3', 'move 3', 'move 3', 'move 2'];
  const s = new BattleSession({
    playerTeam: Teams.pack([setOf('Garchomp', 'Rough Skin', 'Life Orb', ['Earthquake', 'Outrage', 'Stone Edge', 'Splash'])] as never),
    aiTeam: Teams.pack(['Blissey', 'Chansey'].map(sp => setOf(sp, 'Natural Cure', 'Heavy-Duty Boots', ['Disable', 'Memento', 'Soft-Boiled', 'Protect'])) as never),
    battleSeed: 'sodium,77777777777777777777777777777777', aiSeed: 'sodium,88888888888888888888888888888888',
    opponent: {
      choose: (req, battle) => {
        if (!req.forceSwitch) return aiChoices.shift() ?? 'move 3';
        const garchomp = battle.sides[0].active[0];
        stale = !garchomp.volatiles.disable && !!garchomp.moveSlots.find(m => m.id === 'earthquake')?.disabled;
        const sight = new Sight(battle.sides[1]);
        sight.catchUp();
        atSwitch = sight.foeActive()!.mon.moveSlots;
        return 'switch 2';
      },
    },
  });
  s.start();
  for (let turn = 0; turn < 5 && !atSwitch.length; turn++) s.choose(turn ? 'move 4' : 'move 1');
  expect(stale, 'the faint switch comes with Disable over and Earthquake still flagged disabled');
  expect(atSwitch.some(m => m.id === 'earthquake' && !m.disabled), 'the AI expects Earthquake again once the Disable on it has ended');
  passed('the AI sees a Disable end in the turn that KOs it');
}
checkEndedDisable();

// Shedinja's own Toxic Orb KOs it the turn it Tricks it for the Choice Scarf, before the sim clears the Scarf's lock.
function checkLostChoiceItem() {
  const expect = (ok: boolean, what: string) => ok || fail(`lost Choice item: ${what}`);
  let atSwitch: {id: string; disabled: boolean | string}[] = [];
  let stale = false;
  const aiChoices = ['move 2', 'move 1'];
  const s = new BattleSession({
    playerTeam: Teams.pack([setOf('Garchomp', 'Rough Skin', 'Choice Scarf', ['Earthquake', 'Outrage', 'Stone Edge', 'Fire Fang'])] as never),
    aiTeam: Teams.pack([
      setOf('Shedinja', 'Wonder Guard', 'Toxic Orb', ['Trick', 'Splash', 'Protect', 'Shadow Sneak']),
      setOf('Blissey', 'Natural Cure', 'Heavy-Duty Boots', ['Soft-Boiled', 'Protect', 'Wish', 'Calm Mind']),
    ] as never),
    battleSeed: 'sodium,77777777777777777777777777777777', aiSeed: 'sodium,88888888888888888888888888888888',
    opponent: {
      choose: (req, battle) => {
        if (!req.forceSwitch) return aiChoices.shift() ?? 'move 2';
        const garchomp = battle.sides[0].active[0];
        stale = !garchomp.getItem().isChoice && !!garchomp.volatiles.choicelock;
        const sight = new Sight(battle.sides[1]);
        sight.catchUp();
        atSwitch = sight.foeActive()!.mon.moveSlots;
        return 'switch 2';
      },
    },
  });
  s.start();
  s.choose('move 1');
  s.choose('move 1');
  expect(stale, 'the faint switch comes with the Scarf gone and its lock still on');
  expect(atSwitch.length > 1 && atSwitch.every(m => !m.disabled), `the AI expects any move from a foe it took the Choice Scarf from, not ${JSON.stringify(atSwitch)}`);
  passed('the AI expects no Choice lock once the foe has lost its Choice item');
}
checkLostChoiceItem();

// Venusaur's Sludge Bomb is in Zoroark's sets too, but a Zoroark posing as Venusaur hasn't spent its PP.
function checkPosingPP() {
  const s = new BattleSession({
    playerTeam: Teams.pack([
      setOf('Venusaur', 'Chlorophyll', 'Black Sludge', ['Sludge Bomb', 'Giga Drain', 'Synthesis', 'Leech Seed']),
      setOf('Corviknight', 'Pressure', 'Leftovers', ['Brave Bird', 'Body Press', 'Roost', 'Defog']),
      setOf('Zoroark', 'Illusion', 'Life Orb', ['Nasty Plot', 'Dark Pulse', 'Flamethrower', 'Sludge Bomb']),
    ] as never),
    aiTeam: Teams.pack([setOf('Blissey', 'Natural Cure', 'Heavy-Duty Boots', ['Soft-Boiled', 'Protect', 'Wish', 'Calm Mind'])] as never),
    battleSeed: 'sodium,99999999999999999999999999999999', aiSeed: 'sodium,aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    opponent: scripted(Array(10).fill('move 4')),
  });
  s.start();
  for (let i = 0; i < 3; i++) s.choose('move 1');
  s.choose('switch 3');
  s.choose('move 2');
  const sight = new Sight(s.sim.sides[1]);
  sight.catchUp();
  const mon = sight.foeActive()!.mon;
  const sludgeBomb = mon.moveSlots.find(m => m.id === 'sludgebomb');
  if (mon.species.name !== 'Zoroark' || !sludgeBomb || sludgeBomb.pp !== sludgeBomb.maxpp) {
    fail(`posing PP: a Zoroark posing as Venusaur is pictured with the Sludge Bomb PP Venusaur spent (${mon.species.name}, ${sludgeBomb?.pp}/${sludgeBomb?.maxpp})`);
  }
  passed("a Zoroark pictured as itself mid-disguise hasn't spent its disguise's PP");
}
checkPosingPP();

// A Zoroark already seen as itself, back in disguise, gives itself away and then switches out.
function checkKnownZoroarkSwitchesOut() {
  const expect = (ok: boolean, what: string) => ok || fail(`known Zoroark switches out: ${what}`);
  const s = new BattleSession({
    playerTeam: Teams.pack([
      setOf('Zoroark', 'Illusion', 'Life Orb', ['Nasty Plot', 'Dark Pulse', 'Flamethrower', 'Sludge Bomb']),
      setOf('Corviknight', 'Pressure', 'Leftovers', ['Brave Bird', 'Body Press', 'Roost', 'Defog']),
      setOf('Pikachu', 'Lightning Rod', 'Light Ball', ['Volt Tackle', 'Surf', 'Knock Off', 'Play Rough']),
    ] as never),
    aiTeam: Teams.pack([setOf('Blissey', 'Natural Cure', 'Heavy-Duty Boots', ['Seismic Toss', 'Soft-Boiled', 'Protect', 'Wish'])] as never),
    battleSeed: 'sodium,55555555555555555555555555555555', aiSeed: 'sodium,66666666666666666666666666666666',
    opponent: scripted(['move 1', ...Array(10).fill('move 4')]),
  });
  s.start();
  let v = s.choose('move 1').view;
  expect(!v.me.team.find(p => p.name === 'Zoroark')!.disguise, 'a hit breaks the Illusion of a Zoroark lead');
  s.choose('switch 2');
  v = s.choose('switch 2').view;
  expect(v.me.team.find(p => p.name === 'Zoroark')!.disguise === 'Pikachu', 'Zoroark comes back disguised as Pikachu');
  s.choose('move 2');
  s.choose('switch 2');
  const reader = aiReader(s);
  const [zoroark] = reader.named('Zoroark');
  const [pikachu] = reader.named('Pikachu');
  expect(zoroark.moveSlots.some(m => m.id === 'darkpulse' && (m.ppUsed as number) > 0), 'the Dark Pulse it used in disguise is filed under the Zoroark the AI knows');
  expect(!pikachu.moveSlots.some(m => m.id === 'darkpulse'), 'and not under Pikachu');
  const real = s.sim.sides[0].pokemon.find(p => p.name === 'Zoroark')!;
  expect(Math.abs(zoroark.hp / zoroark.maxhp - real.hp / real.maxhp) < 0.01, `and so is the HP it showed (${zoroark.hp}/${zoroark.maxhp} vs ${real.hp}/${real.maxhp})`);
  passed('a known Zoroark that gives its disguise away and switches out keeps what it showed');
}
checkKnownZoroarkSwitchesOut();

// Lunar Dance restores the PP of a hurt Zoroark that comes in posing as a Venusaur that had used Sludge Bomb: the
// Zoroark's own Sludge Bomb after that counts as one use, not as the 2 PP fewer than Venusaur had spent.
function checkPosingRestoredPP() {
  const expect = (ok: boolean, what: string) => ok || fail(`restored PP: ${what}`);
  const s = new BattleSession({
    playerTeam: Teams.pack([
      setOf('Venusaur', 'Chlorophyll', 'Black Sludge', ['Sludge Bomb', 'Giga Drain', 'Synthesis', 'Leech Seed']),
      setOf('Zoroark', 'Illusion', 'Life Orb', ['Nasty Plot', 'Dark Pulse', 'Flamethrower', 'Sludge Bomb']),
      setOf('Cresselia', 'Levitate', 'Leftovers', ['Lunar Dance', 'Moonblast', 'Moonlight', 'Psychic']),
    ] as never),
    aiTeam: Teams.pack([setOf('Garganacl', 'Purifying Salt', 'Leftovers', ['Seismic Toss', 'Recover', 'Protect', 'Iron Defense'])] as never),
    battleSeed: 'sodium,99999999999999999999999999999999', aiSeed: 'sodium,aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    opponent: scripted(['move 4', 'move 4', 'move 4', 'move 1', ...Array(10).fill('move 4')]),
  });
  s.start();
  for (let i = 0; i < 3; i++) s.choose('move 1');
  let v = s.choose('switch 2').view;
  expect(!v.me.team.find(p => p.name === 'Zoroark')!.disguise, 'a hit breaks the Illusion of the Zoroark that came in');
  s.choose('switch 3');
  s.choose('move 1');
  v = s.choose('switch 3').view;
  expect(v.me.team.find(p => p.name === 'Zoroark')!.disguise === 'Venusaur', 'Zoroark comes in after Lunar Dance disguised as Venusaur');
  expect(s.sim.log.some(l => l.includes('[from] move: Lunar Dance')), 'and Lunar Dance heals it');
  s.choose('move 4');
  s.choose('move 2');
  const sight = new Sight(s.sim.sides[1]);
  sight.catchUp();
  const mon = sight.foeActive()!.mon;
  expect(mon.species.name === 'Zoroark', `the "Venusaur" that used Dark Pulse is pictured as Zoroark, not ${mon.species.name}`);
  const sludgeBomb = mon.moveSlots.find(m => m.id === 'sludgebomb');
  expect(sludgeBomb?.pp === sludgeBomb!.maxpp - 1, `the Zoroark is pictured with the one Sludge Bomb it used since Lunar Dance, not ${sludgeBomb?.pp}/${sludgeBomb?.maxpp}`);
  s.choose('switch 2');
  const filed = aiReader(s).named('Zoroark')[0].moveSlots.find(m => m.id === 'sludgebomb');
  expect(filed?.ppUsed === 1, `once it switches out, the known Zoroark is filed with that one Sludge Bomb, not ${JSON.stringify(filed)}`);
  passed('PP restored to a disguised Zoroark leaves what it spends after counted as its own');
}
checkPosingRestoredPP();

// Magic Room, which everyone sees go up, lets a Pokémon with a Frisked Choice Scarf pick any move.
function checkSuppressedChoiceLock() {
  const s = new BattleSession({
    playerTeam: Teams.pack([setOf('Garchomp', 'Rough Skin', 'Choice Scarf', ['Earthquake', 'Outrage', 'Stone Edge', 'Fire Fang'])] as never),
    aiTeam: Teams.pack([setOf('Blissey', 'Frisk', 'Heavy-Duty Boots', ['Magic Room', 'Soft-Boiled', 'Protect', 'Wish'])] as never),
    battleSeed: 'sodium,77777777777777777777777777777777', aiSeed: 'sodium,88888888888888888888888888888888',
    opponent: scripted(['move 1']),
  });
  s.start();
  s.choose('move 1');
  if (!s.sim.field.pseudoWeather.magicroom) fail('suppressed Choice lock: Magic Room is up');
  const sight = new Sight(s.sim.sides[1]);
  sight.catchUp();
  const slots = sight.foeActive()!.mon.moveSlots;
  if (slots.some(m => m.disabled)) fail(`suppressed Choice lock: a foe whose Choice Scarf Magic Room suppresses is pictured locked: ${slots.filter(m => m.disabled).map(m => m.id)}`);
  passed('the AI expects no Choice lock while Magic Room suppresses the item');
}
checkSuppressedChoiceLock();

// A sleeping Pikachu switches out to a Zoroark posing as it, which the client takes for a new Pikachu, and back.
function checkSleepThroughDisguise() {
  const expect = (ok: boolean, what: string) => ok || fail(`sleep through a disguise: ${what}`);
  const s = new BattleSession({
    playerTeam: Teams.pack([
      setOf('Pikachu', 'Lightning Rod', 'Light Ball', ['Volt Tackle', 'Surf', 'Knock Off', 'Play Rough']),
      setOf('Corviknight', 'Pressure', 'Leftovers', ['Brave Bird', 'Body Press', 'Roost', 'Defog']),
      setOf('Zoroark', 'Illusion', 'Life Orb', ['Nasty Plot', 'Dark Pulse', 'Flamethrower', 'Sludge Bomb']),
    ] as never),
    aiTeam: Teams.pack([setOf('Blissey', 'Natural Cure', 'Heavy-Duty Boots', ['Spore', 'Soft-Boiled', 'Protect', 'Calm Mind'])] as never),
    battleSeed: 'sodium,55555555555555555555555555555555', aiSeed: 'sodium,66666666666666666666666666666666',
    opponent: scripted(['move 1', ...Array(10).fill('move 4')]),
  });
  const attempts = () => {
    const sight = new Sight(s.sim.sides[1]);
    sight.catchUp();
    return sight.foeActive()!.sleepAttempts;
  };
  const pikachu = s.sim.sides[0].pokemon.find(p => p.name === 'Pikachu')!;
  s.start();
  s.choose('move 2');
  s.choose('move 2');
  const before = attempts();
  expect(pikachu.status === 'slp' && before > 0, `Pikachu has tried to move asleep (${pikachu.status}, ${before})`);
  let v = s.choose('switch 3').view;
  expect(v.me.team.find(p => p.name === 'Zoroark')!.disguise === 'Pikachu', 'Zoroark comes in disguised as the Pikachu it replaces');
  v = s.choose('switch 3').view;
  expect(v.me.active?.name === 'Pikachu' && pikachu.status === 'slp', 'the real Pikachu comes back still asleep');
  expect(attempts() === before, `the AI still counts the ${before} turns it tried to move asleep, not ${attempts()}`);
  passed("a Pokémon a Zoroark posed as while replacing it keeps its sleep count");
}
checkSleepThroughDisguise();

// A Pikachu that Terastallized can't come back in without its Tera, so a Zoroark posing as it gives itself away.
// Pikachu Terastallizes Water, as no Random Battle Zoroark can, so a Pikachu seen without it later can only be one.
function checkPosingAsTerastallized() {
  const expect = (ok: boolean, what: string) => ok || fail(`posing as a Terastallized Pokémon: ${what}`);
  const pikachu = {...setOf('Pikachu', 'Lightning Rod', 'Light Ball', ['Volt Tackle', 'Surf', 'Knock Off', 'Play Rough']), teraType: 'Water'};
  const zoroark = setOf('Zoroark', 'Illusion', 'Life Orb', ['Nasty Plot', 'Dark Pulse', 'Flamethrower', 'Sludge Bomb']);
  const corviknight = setOf('Corviknight', 'Pressure', 'Leftovers', ['Brave Bird', 'Body Press', 'Roost', 'Defog']);
  for (const [how, team, switches] of [
    ['from the bench', [pikachu, zoroark, corviknight], ['switch 3', 'switch 2']],
    ['as it replaces it', [pikachu, corviknight, zoroark], ['switch 3']],
  ] as const) {
    const s = new BattleSession({
      playerTeam: Teams.pack(team as never),
      aiTeam: Teams.pack([setOf('Blissey', 'Natural Cure', 'Heavy-Duty Boots', ['Soft-Boiled', 'Protect', 'Wish', 'Calm Mind'])] as never),
      battleSeed: 'sodium,55555555555555555555555555555555', aiSeed: 'sodium,66666666666666666666666666666666',
      opponent: scripted(Array(10).fill('move 4')),
    });
    s.start();
    let v = s.choose('move 2 terastallize').view;
    for (const choice of switches) v = s.choose(choice).view;
    expect(v.me.team.find(p => p.name === 'Zoroark')!.disguise === 'Pikachu', `Zoroark comes in disguised as the Terastallized Pikachu, ${how}`);
    expect(aiReader(s).named('Pikachu').length === 1, `the AI sees one Pikachu, not a second one the client took the disguise for, ${how}`);
    const sight = new Sight(s.sim.sides[1]);
    sight.catchUp();
    const species = sight.foeActive()!.mon.species.name;
    expect(species === 'Zoroark', `the un-Terastallized "Pikachu" that came in ${how} is pictured as the Zoroark it is, not ${species}`);
    s.choose('switch 3');
    const real = aiReader(s).named('Pikachu');
    expect(real.length === 1 && real[0].terastallized === 'Water' && real[0].moveSlots.some(m => m.id === 'surf'),
      `the real Pikachu keeps its Tera and the Surf it showed once a Zoroark posed as it ${how}`);
  }
  passed('a Zoroark posing as a Terastallized Pokémon gives itself away');
}
checkPosingAsTerastallized();

// A Zoroark already seen Terastallizes in disguise, gives itself away and switches out, then comes back disguised
// with that Tera, which the real Pikachu can't have, and has its Illusion broken.
function checkKnownZoroarkTerastallized() {
  const expect = (ok: boolean, what: string) => ok || fail(`known Zoroark Terastallized in disguise: ${what}`);
  const s = new BattleSession({
    playerTeam: Teams.pack([
      setOf('Zoroark', 'Illusion', 'Life Orb', ['Nasty Plot', 'Dark Pulse', 'Flamethrower', 'Sludge Bomb']),
      setOf('Corviknight', 'Pressure', 'Leftovers', ['Brave Bird', 'Body Press', 'Roost', 'Defog']),
      setOf('Pikachu', 'Lightning Rod', 'Light Ball', ['Volt Tackle', 'Surf', 'Knock Off', 'Play Rough']),
    ] as never),
    aiTeam: Teams.pack([setOf('Blissey', 'Natural Cure', 'Heavy-Duty Boots', ['Seismic Toss', 'Soft-Boiled', 'Protect', 'Calm Mind'])] as never),
    battleSeed: 'sodium,55555555555555555555555555555555', aiSeed: 'sodium,66666666666666666666666666666666',
    opponent: scripted(['move 1', ...Array(5).fill('move 4'), 'move 1', ...Array(5).fill('move 4')]),
  });
  s.start();
  let v = s.choose('move 1').view;
  expect(!v.me.team.find(p => p.name === 'Zoroark')!.disguise, 'a hit breaks the Illusion of a Zoroark lead');
  s.choose('switch 2');
  v = s.choose('switch 2').view;
  expect(v.me.team.find(p => p.name === 'Zoroark')!.disguise === 'Pikachu', 'Zoroark comes back disguised as Pikachu');
  s.choose('move 2 terastallize');
  s.choose('switch 2');
  let reader = aiReader(s);
  expect(reader.named('Zoroark').length === 1 && reader.named('Zoroark')[0].terastallized === 'Dark', 'the known Zoroark is filed as Terastallized');
  v = s.choose('switch 2').view;
  expect(v.me.team.find(p => p.name === 'Zoroark')!.disguise === 'Pikachu', 'Zoroark comes back disguised as Pikachu, with its Tera');
  reader = aiReader(s);
  expect(reader.named('Pikachu').length === 1, 'the AI sees one Pikachu, not a second one the client took the disguise for');
  const sight = new Sight(s.sim.sides[1]);
  sight.catchUp();
  expect(sight.foeActive()!.mon.species.name === 'Zoroark', 'the Terastallized "Pikachu" is pictured as the Zoroark it is');
  v = s.choose('move 1').view;
  expect(!v.me.team.find(p => p.name === 'Zoroark')!.disguise, 'a hit breaks its Illusion again');
  reader = aiReader(s);
  expect(reader.named('Zoroark').length === 1 && reader.named('Zoroark')[0].moveSlots.some(m => m.id === 'darkpulse'),
    'the AI still sees one Zoroark, with the Dark Pulse it showed');
  expect(reader.named('Pikachu').length === 1 && !reader.named('Pikachu')[0].terastallized, 'and one Pikachu, which never Terastallized');
  passed('a known Zoroark that Terastallizes in disguise stays one Pokémon to the AI');
}
checkKnownZoroarkTerastallized();

// Sandstorm makes both Pikachu's Leftovers and the Leftovers of a Zoroark posing as it show.
function checkSameItemAsDisguise() {
  const expect = (ok: boolean, what: string) => ok || fail(`same item as the disguise: ${what}`);
  const s = new BattleSession({
    playerTeam: Teams.pack([
      setOf('Pikachu', 'Lightning Rod', 'Leftovers', ['Volt Tackle', 'Surf', 'Knock Off', 'Play Rough']),
      setOf('Zoroark', 'Illusion', 'Leftovers', ['Nasty Plot', 'Dark Pulse', 'Flamethrower', 'Sludge Bomb']),
      setOf('Corviknight', 'Pressure', 'Leftovers', ['Brave Bird', 'Body Press', 'Roost', 'Defog']),
    ] as never),
    aiTeam: Teams.pack([setOf('Hippowdon', 'Sand Stream', 'Heavy-Duty Boots', ['Seismic Toss', 'Slack Off', 'Protect', 'Calm Mind'])] as never),
    battleSeed: 'sodium,55555555555555555555555555555555', aiSeed: 'sodium,66666666666666666666666666666666',
    opponent: scripted([...Array(4).fill('move 4'), 'move 1', ...Array(5).fill('move 4')]),
  });
  s.start();
  s.choose('move 2');
  expect(aiReader(s).named('Pikachu')[0].item === 'leftovers', "Pikachu's Leftovers shows");
  s.choose('switch 3');
  let v = s.choose('switch 2').view;
  expect(v.me.team.find(p => p.name === 'Zoroark')!.disguise === 'Pikachu', 'Zoroark comes in disguised as Pikachu');
  s.choose('move 2');
  expect(s.sim.log.slice(-12).some(l => l.startsWith('|-heal|p1a: Pikachu') && l.includes('Leftovers')), "the Zoroark's Leftovers shows");
  const sight = new Sight(s.sim.sides[1]);
  sight.catchUp();
  const mon = sight.foeActive()!.mon;
  expect(mon.species.name === 'Zoroark' && mon.item === 'leftovers', `the Zoroark is pictured with the Leftovers it showed, not ${mon.item}`);
  v = s.choose('move 1').view;
  expect(!v.me.team.find(p => p.name === 'Zoroark')!.disguise, 'a hit breaks its Illusion');
  expect(aiReader(s).named('Zoroark')[0].item === 'leftovers', 'and the Leftovers it showed in disguise is filed under it');
  passed("a Zoroark's item shows even when its disguise was known to hold the same");
}
checkSameItemAsDisguise();

// A Zoroark can pose as the lead from the bench, or as the lead it replaces, which the client can't match to it.
function checkLeadAfterDisguise() {
  const expect = (ok: boolean, what: string) => ok || fail(`lead after a disguise: ${what}`);
  const pikachu = setOf('Pikachu', 'Lightning Rod', 'Light Ball', ['Volt Tackle', 'Surf', 'Knock Off', 'Play Rough']);
  const corviknight = setOf('Corviknight', 'Pressure', 'Leftovers', ['Brave Bird', 'Body Press', 'Roost', 'Defog']);
  const zoroark = setOf('Zoroark', 'Illusion', 'Life Orb', ['Nasty Plot', 'Dark Pulse', 'Flamethrower', 'Sludge Bomb']);
  const ai = Teams.pack(['Blissey', 'Chansey'].map(sp => setOf(sp, 'Natural Cure', 'Heavy-Duty Boots', ['Seismic Toss', 'Soft-Boiled', 'Protect', 'Wish'])) as never);
  for (const [how, team, switches] of [
    ['from the bench', [pikachu, zoroark, corviknight], ['switch 3', 'switch 2']],
    ['as it replaces it', [pikachu, corviknight, zoroark], ['switch 3']],
  ] as const) {
    const s = new BattleSession({
      playerTeam: Teams.pack(team as never), aiTeam: ai,
      battleSeed: 'sodium,99999999999999999999999999999999', aiSeed: 'sodium,aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      opponent: scripted([...Array(switches.length + 1).fill('move 2'), 'move 1']),
    });
    s.start();
    let v = s.choose('move 2').view;
    for (const choice of switches) v = s.choose(choice).view;
    expect(v.me.team.find(p => p.name === 'Zoroark')!.disguise === 'Pikachu', `Zoroark comes in disguised as the Pikachu that led, ${how}`);
    v = s.choose('move 1').view;
    expect(!v.me.team.find(p => p.name === 'Zoroark')!.disguise, `a hit breaks its Illusion, ${how}`);
    const reader = aiReader(s);
    expect(reader.isLead('Pikachu') && !reader.isLead('Zoroark'), `a Zoroark unmasked after posing as the lead ${how} leaves the lead as it was`);
    const real = reader.named('Pikachu');
    expect(real.length === 1 && real[0].moveSlots.some(m => m.id === 'surf') && !real[0].moveSlots.some(m => m.id === 'nastyplot'),
      `the real Pikachu keeps the Surf it showed, without what the Zoroark that posed as it ${how} did`);
  }
  passed('a Zoroark unmasked after posing as the lead leaves the lead and what it showed as they were');
}
checkLeadAfterDisguise();

function checkTrickedItem() {
  const s = new BattleSession({
    playerTeam: Teams.pack([setOf('Entei', 'Inner Focus', 'Choice Band', ['Flare Blitz', 'Extreme Speed', 'Sacred Fire', 'Stomping Tantrum'])] as never),
    aiTeam: Teams.pack([setOf('Garganacl', 'Purifying Salt', 'Leftovers', ['Trick', 'Recover', 'Iron Defense', 'Wish'])] as never),
    battleSeed: 'sodium,99999999999999999999999999999999', aiSeed: 'sodium,aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    opponent: scripted(['move 1']),
  });
  s.start();
  s.choose('move 1');
  const [entei] = aiReader(s).named('Entei');
  if (entei.item !== 'leftovers' || entei.lastItem !== 'choiceband') fail('tricked item: a foe that Trick takes an item from is known to have started with it');
  passed('a foe that Trick takes an item from is known to have started with it');
}
checkTrickedItem();

// Entei's Random Battle sets all have a Choice item; this one has Expert Belt, which never shows.
function checkGuessedChoiceLock() {
  const expect = (ok: boolean, what: string) => ok || fail(`guessed Choice lock: ${what}`);
  const s = new BattleSession({
    playerTeam: Teams.pack([setOf('Entei', 'Inner Focus', 'Expert Belt', ['Flare Blitz', 'Extreme Speed', 'Sacred Fire', 'Stomping Tantrum'])] as never),
    aiTeam: Teams.pack([setOf('Garganacl', 'Purifying Salt', 'Leftovers', ['Recover', 'Iron Defense', 'Wish', 'Calm Mind'])] as never),
    battleSeed: 'sodium,99999999999999999999999999999999', aiSeed: 'sodium,aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    opponent: scripted([]),
  });
  const pictured = () => {
    const sight = new Sight(s.sim.sides[1]);
    sight.catchUp();
    return sight.foeActive()!.mon;
  };
  s.start();
  s.choose('move 1');
  expect(pictured().moveSlots.every(m => !m.disabled === (m.id === 'flareblitz')), 'a foe whose likely set has a Choice item is expected to stay locked into its move');
  s.choose('move 2');
  expect(pictured().moveSlots.every(m => !m.disabled) && pictured().item !== 'choiceband', 'once it uses a second move, no Choice item is expected');
  passed('the AI expects a Choice lock from a Choice item it guesses, until a second move rules it out');
}
checkGuessedChoiceLock();

// Entei uses Flare Blitz before Magic Room goes up and Extreme Speed under it, which a Choice item allows.
function checkMovesUnderMagicRoom() {
  const s = new BattleSession({
    playerTeam: Teams.pack([setOf('Entei', 'Inner Focus', 'Expert Belt', ['Flare Blitz', 'Extreme Speed', 'Sacred Fire', 'Stomping Tantrum'])] as never),
    aiTeam: Teams.pack([setOf('Garganacl', 'Purifying Salt', 'Leftovers', ['Magic Room', 'Recover', 'Iron Defense', 'Wish'])] as never),
    battleSeed: 'sodium,99999999999999999999999999999999', aiSeed: 'sodium,aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    opponent: scripted(['move 1', 'move 3']),
  });
  s.start();
  s.choose('move 1');
  s.choose('move 2');
  if (!s.sim.field.pseudoWeather.magicroom) fail('moves under Magic Room: Magic Room is up');
  const sight = new Sight(s.sim.sides[1]);
  sight.catchUp();
  const item = sight.foeActive()!.mon.item;
  if (item !== 'choiceband') fail(`moves under Magic Room: a move used under Magic Room doesn't rule out a Choice item, but the AI pictures ${item || 'none'}`);
  passed("moves used while Magic Room lifts a Choice lock don't rule out a Choice item");
}
checkMovesUnderMagicRoom();

// Each foe's real item and ability never shows, but what it does rules out the likelier sets that would have shown theirs.
function checkRuledOutSets() {
  const expect = (ok: boolean, what: string) => ok || fail(`ruled-out sets: ${what}`);
  const battle = (player: ReturnType<typeof setOf>[], ai: ReturnType<typeof setOf>[], aiChoices: string[], choices: string[]) => {
    const s = new BattleSession({
      playerTeam: Teams.pack(player as never), aiTeam: Teams.pack(ai as never),
      battleSeed: 'sodium,99999999999999999999999999999999', aiSeed: 'sodium,aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      opponent: scripted(aiChoices),
    });
    s.start();
    for (const choice of choices) s.choose(choice);
    const sight = new Sight(s.sim.sides[1]);
    sight.catchUp();
    return {mon: sight.foeActive()!.mon, reader: sideReader(s.sim, 'p2')};
  };
  const wall = setOf('Garganacl', 'Purifying Salt', 'Leftovers', ['Stealth Rock', 'Recover', 'Iron Defense', 'Calm Mind']);

  const gyarados = battle([setOf('Gyarados', 'Moxie', 'Heavy-Duty Boots', ['Waterfall', 'Earthquake', 'Dragon Dance', 'Stone Edge'])], [wall], [], []);
  expect(gyarados.mon.ability === 'moxie', `a Gyarados that comes in without Intimidate is pictured with Moxie, not ${gyarados.mon.ability}`);

  const tauros = setOf('Tauros', 'Intimidate', 'Choice Band', ['Body Slam', 'Close Combat', 'Earthquake', 'Zen Headbutt']);
  const alomomola = setOf('Alomomola', 'Regenerator', 'Rocky Helmet', ['Wish', 'Protect', 'Scald', 'Mirror Coat']);
  const rocks = battle([tauros, alomomola], [wall], ['move 1', 'move 3'], ['move 1', 'switch 2']);
  expect(rocks.mon.item === 'rockyhelmet',
    `an Alomomola that Stealth Rock hurt and no Leftovers healed is pictured with its Rocky Helmet, not ${rocks.mon.item}`);

  const darkrai = battle([setOf('Darkrai', 'Bad Dreams', 'Expert Belt', ['Dark Pulse', 'Sludge Bomb', 'Focus Blast', 'Nasty Plot'])], [wall], ['move 3'], ['move 1']);
  expect(darkrai.reader.ruledOut(darkrai.reader.client.p1.active[0]!).items.includes('lifeorb') && darkrai.mon.item === 'leftovers',
    `a Darkrai that hits without Life Orb recoil is pictured with Leftovers, not ${darkrai.mon.item}`);

  const snorlax = setOf('Snorlax', 'Thick Fat', 'Leftovers', ['Body Slam', 'Curse', 'Rest', 'Sleep Talk']);
  const corviknight = battle([setOf('Corviknight', 'Mirror Armor', 'Shed Shell', ['Roost', 'Defog', 'Iron Defense', 'Brave Bird'])], [snorlax], ['move 1'], ['move 3']);
  expect(corviknight.mon.ability === 'mirrorarmor', `a Corviknight that comes in without Pressure is pictured with Mirror Armor, not ${corviknight.mon.ability}`);
  expect(corviknight.mon.item === '', `a Corviknight hit by contact with no Rocky Helmet, and left hurt with no Leftovers, is pictured with neither, not ${corviknight.mon.item}`);

  const gas = setOf('Weezing-Galar', 'Neutralizing Gas', 'Black Sludge', ['Strange Steam', 'Will-O-Wisp', 'Pain Split', 'Defog']);
  const pressure = setOf('Corviknight', 'Pressure', 'Leftovers', ['Roost', 'Defog', 'Iron Defense', 'Brave Bird']);
  const gassed = battle([pressure], [gas], [], []);
  expect(!gassed.reader.ruledOut(gassed.reader.client.p1.active[0]!).abilities.includes('pressure'),
    "a Corviknight that leads into Neutralizing Gas isn't ruled out of the Pressure the gas kept from showing");

  const zoroark = setOf('Zoroark', 'Illusion', 'Life Orb', ['Night Daze', 'Flamethrower', 'Sludge Bomb', 'U-turn']);
  const intimidating = setOf('Gyarados', 'Intimidate', 'Heavy-Duty Boots', ['Waterfall', 'Earthquake', 'Dragon Dance', 'Stone Edge']);
  const quake = setOf('Garchomp', 'Rough Skin', 'Loaded Dice', ['Earthquake', 'Scale Shot', 'Swords Dance', 'Fire Fang']);
  const posed = battle([zoroark, intimidating], [quake], ['move 1'], ['move 1']);
  const [shownGyarados] = posed.reader.client.p1.team.filter(p => p.speciesForme === 'Gyarados');
  expect(!posed.reader.ruledOut(shownGyarados).abilities.includes('intimidate'),
    "a Gyarados that a Zoroark posed as isn't ruled out of the Intimidate the Zoroark didn't show, once its Illusion breaks");
  passed("the AI rules out sets whose item or ability would have shown and didn't, though not for a Zoroark's disguise");
}
checkRuledOutSets();

// What shows by the way: an item Poltergeist hits, a transformed Ditto's likely Scarf lock, and nothing of a fainted Zoroark's disguise.
function checkShownBySideEffects() {
  const expect = (ok: boolean, what: string) => ok || fail(`shown by side effects: ${what}`);
  const battle = (player: ReturnType<typeof setOf>[], ai: ReturnType<typeof setOf>[], aiChoices: string[], choices: string[]) => {
    const s = new BattleSession({
      playerTeam: Teams.pack(player as never), aiTeam: Teams.pack(ai as never),
      battleSeed: 'sodium,99999999999999999999999999999999', aiSeed: 'sodium,aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      opponent: scripted(aiChoices),
    });
    s.start();
    for (const choice of choices) s.choose(choice);
    const sight = new Sight(s.sim.sides[1]);
    sight.catchUp();
    return sight.foeActive()!.mon;
  };
  const wall = setOf('Garganacl', 'Purifying Salt', 'Leftovers', ['Stealth Rock', 'Recover', 'Iron Defense', 'Calm Mind']);

  const houndstone = setOf('Houndstone', 'Fluffy', 'Leftovers', ['Poltergeist', 'Body Press', 'Will-O-Wisp', 'Roar']);
  const weavile = battle([setOf('Weavile', 'Pickpocket', 'Heavy-Duty Boots', ['Swords Dance', 'Knock Off', 'Triple Axel', 'Ice Shard'])], [houndstone], ['move 1'], ['move 2']);
  expect(weavile.item === 'heavydutyboots' && weavile.moveSlots.some(m => m.id === 'swordsdance'),
    `a Weavile whose Boots Poltergeist showed is pictured with a Boots set, not ${weavile.moveSlots.map(m => m.id)}`);

  const ditto = battle([setOf('Ditto', 'Imposter', 'Choice Scarf', ['Transform'])], [wall], ['move 2'], ['move 2']);
  expect(ditto.moveSlots.every(m => !m.disabled === (m.id === 'recover')), "a transformed Ditto, likely Scarfed, is expected to stay locked into the one move it used");

  const reader = new IllusionAwareReader(new ClientBattle(gens, 'p2' as never), illusionClues);
  const lines = [
    '|player|p1|Player||', '|player|p2|AI||', '|teamsize|p1|3', '|teamsize|p2|1', '|gen|9', '|start',
    '|switch|p1a: Pikachu|Pikachu, L93, M|100/100', '|switch|p2a: Blissey|Blissey, L80, F|100/100', '|turn|1',
    '|move|p2a: Blissey|Seismic Toss|p1a: Pikachu', '|-damage|p1a: Pikachu|60/100',
    '|move|p1a: Pikachu|Volt Switch|p2a: Blissey', '|-damage|p2a: Blissey|90/100',
    '|switch|p1a: Zoroark|Zoroark, L83, M|100/100', '|upkeep', '|turn|2',
    '|switch|p1a: Pikachu|Pikachu, L93, M|100/100', '|move|p2a: Blissey|Toxic|p1a: Pikachu', '|-status|p1a: Pikachu|tox', '|upkeep', '|turn|3',
    '|move|p1a: Pikachu|Nasty Plot|p1a: Pikachu', '|-boost|p1a: Pikachu|spa|2',
    '|move|p2a: Blissey|Seismic Toss|p1a: Pikachu', '|-damage|p1a: Pikachu|0 fnt', '|faint|p1a: Pikachu', '|upkeep',
    '|switch|p1a: Raichu|Raichu, L90, M|100/100', '|turn|4',
  ];
  for (const line of lines) {
    const {args, kwArgs} = Protocol.parseBattleLine(line);
    reader.add(args as string[], kwArgs as Record<string, unknown>);
  }
  const pikachu = reader.client.p1.team.find(p => p.speciesForme === 'Pikachu')!;
  const zoroark = reader.client.p1.team.find(p => p.speciesForme === 'Zoroark')!;
  expect(zoroark.fainted && !pikachu.fainted, 'a known Zoroark that faints in disguise leaves the Pikachu it posed as standing');
  expect(!reader.ruledOut(pikachu).items.includes('leftovers'), "a Pikachu isn't ruled out of Leftovers from its disguise left standing, hurt, when Zoroark fainted");
  passed('Poltergeist shows an item as its own, a transformed Ditto stays Scarf-locked, and a fainted disguise shows nothing');
}
checkShownBySideEffects();

// What one Pokémon shows mustn't land on another: the one an item hurt, the one a Zoroark posed as, or a Zoroark's name.
function checkShownByWhom() {
  const expect = (ok: boolean, what: string) => ok || fail(`shown by whom: ${what}`);
  const read = (lines: string[]) => {
    const reader = new IllusionAwareReader(new ClientBattle(gens, 'p2' as never), illusionClues);
    const start = ['|player|p1|Player||', '|player|p2|AI||', '|teamsize|p1|3', '|teamsize|p2|1', '|gen|9', '|start'];
    for (const line of [...start, ...lines]) {
      const {args, kwArgs} = Protocol.parseBattleLine(line);
      reader.add(args as string[], kwArgs as Record<string, unknown>);
    }
    return {reader, named: (species: string) => reader.client.p1.team.find(p => p.speciesForme === species)!};
  };

  const helmet = read([
    '|switch|p1a: Garchomp|Garchomp, L74, M|100/100', '|switch|p2a: Blissey|Blissey, L80, F|100/100', '|turn|1',
    '|move|p1a: Garchomp|Earthquake|p2a: Blissey', '|-damage|p2a: Blissey|70/100', '|-damage|p1a: Garchomp|90/100|[from] item: Life Orb', '|upkeep', '|turn|2',
    '|switch|p1a: Raichu|Raichu, L90, M|100/100', '|upkeep', '|turn|3', '|switch|p1a: Garchomp|Garchomp, L74, M|90/100',
    '|move|p1a: Garchomp|Outrage|p2a: Blissey', '|-damage|p2a: Blissey|40/100', '|-damage|p1a: Garchomp|73/100|[from] item: Rocky Helmet|[of] p2a: Blissey',
  ]);
  expect(!helmet.reader.stint(helmet.named('Garchomp')).item, "a Garchomp hurt by a foe's Rocky Helmet isn't taken to have shown its own Life Orb again");

  const regenerator = read([
    '|switch|p1a: Zoroark|Zoroark, L83, M|100/100', '|switch|p2a: Blissey|Blissey, L80, F|100/100', '|turn|1',
    '|switch|p1a: Slowking|Slowking, L85, M|100/100', '|move|p2a: Blissey|Seismic Toss|p1a: Slowking', '|-damage|p1a: Slowking|60/100', '|upkeep', '|turn|2',
    '|switch|p1a: Raichu|Raichu, L90, M|100/100', '|upkeep', '|turn|3', '|switch|p1a: Slowking|Slowking, L85, M|60/100', '|upkeep', '|turn|4',
  ]);
  expect(!regenerator.reader.ruledOut(regenerator.named('Slowking')).abilities.includes('regenerator'),
    "a Slowking back at the HP it left with isn't ruled out of Regenerator while a Zoroark seen on its team could have been either");

  const s = new BattleSession({
    playerTeam: Teams.pack([
      setOf('Zoroark', 'Illusion', 'Life Orb', ['Knock Off', 'Dark Pulse', 'Flamethrower', 'Sludge Bomb']),
      setOf('Corviknight', 'Pressure', 'Leftovers', ['Brave Bird', 'Body Press', 'Roost', 'Defog']),
      setOf('Pikachu', 'Lightning Rod', 'Light Ball', ['Volt Tackle', 'Surf', 'Knock Off', 'Play Rough']),
    ] as never),
    aiTeam: Teams.pack(['Blissey', 'Chansey'].map(sp => setOf(sp, 'Natural Cure', 'Heavy-Duty Boots', ['Soft-Boiled', 'Protect', 'Wish', 'Calm Mind'])) as never),
    battleSeed: 'sodium,33333333333333333333333333333333', aiSeed: 'sodium,44444444444444444444444444444444',
    opponent: scripted([]),
  });
  s.start();
  s.choose('move 1');
  const v = s.choose('move 2').view;
  expect(v.me.team.find(p => p.name === 'Zoroark')!.disguise === 'Pikachu', 'Zoroark is still posing as Pikachu');
  const pikachu = v.me.team.find(p => p.name === 'Pikachu')!.seenByFoe;
  expect(pikachu === null, `the benched Pikachu a given-away Zoroark poses as shows as unseen, not ${JSON.stringify(pikachu)}`);
  passed("what an item, a Zoroark or its disguise shows lands only on the Pokémon that showed it");
}
checkShownByWhom();

// The Pokémon each Zoroark has come in disguised as, as the sim knows and the log doesn't say.
const posedAs = new WeakMap<Battle, Set<string>>();
const simAdd = Battle.prototype.add;
Battle.prototype.add = function (this: Battle, ...parts: Parameters<Battle['add']>) {
  const [cmd, mon] = parts;
  if ((cmd === 'switch' || cmd === 'drag') && mon instanceof Pokemon && mon.illusion) {
    if (!posedAs.has(this)) posedAs.set(this, new Set());
    posedAs.get(this)!.add(mon.illusion.fullname);
  }
  return simAdd.apply(this, parts);
};

// A Zoroark's Tera tells it apart only when the species couldn't have it, its item goes with it, and Transform resets a lock.
function checkWhatChanges() {
  const expect = (ok: boolean, what: string) => ok || fail(`what changes: ${what}`);
  const read = (team: number, lines: string[], ownTeam = 1) => {
    const reader = new IllusionAwareReader(new ClientBattle(gens, 'p2' as never), illusionClues);
    const start = ['|player|p1|Player||', '|player|p2|AI||', `|teamsize|p1|${team}`, `|teamsize|p2|${ownTeam}`, '|gen|9', '|start'];
    for (const line of [...start, ...lines]) {
      const {args, kwArgs} = Protocol.parseBattleLine(line);
      reader.add(args as string[], kwArgs as Record<string, unknown>);
    }
    return {reader, named: (species: string) => reader.client.p1.team.find(p => p.speciesForme === species)!};
  };

  const s = new BattleSession({
    playerTeam: Teams.pack([
      {...setOf('Zoroark', 'Illusion', 'Life Orb', ['Knock Off', 'Dark Pulse', 'Flamethrower', 'Sludge Bomb']), teraType: 'Poison'},
      setOf('Corviknight', 'Pressure', 'Leftovers', ['Brave Bird', 'Body Press', 'Roost', 'Defog']),
      setOf('Pikachu', 'Lightning Rod', 'Light Ball', ['Volt Tackle', 'Surf', 'Knock Off', 'Play Rough']),
    ] as never),
    aiTeam: Teams.pack([setOf('Blissey', 'Natural Cure', 'Heavy-Duty Boots', ['Soft-Boiled', 'Protect', 'Wish', 'Calm Mind'])] as never),
    battleSeed: 'sodium,55555555555555555555555555555555', aiSeed: 'sodium,66666666666666666666666666666666',
    opponent: scripted(Array(10).fill('move 4')),
  });
  s.start();
  s.choose('move 1 terastallize');
  s.choose('switch 2');
  const v = s.choose('switch 3').view;
  expect(v.me.active?.name === 'Pikachu' && !v.me.active.disguise, 'the real Pikachu comes in after a Zoroark posed as it and Terastallized Poison');
  const sight = new Sight(s.sim.sides[1]);
  sight.catchUp();
  const species = sight.foeActive()!.mon.species.name;
  expect(species === 'Pikachu', `a Pikachu without the Poison Tera only a Zoroark posing as it could have shown is pictured as Pikachu, not ${species}`);

  const knocked = read(2, [
    '|switch|p1a: Pikachu|Pikachu, L93, M|100/100', '|switch|p2a: Weavile|Weavile, L79, M|100/100', '|turn|1',
    '|move|p2a: Weavile|Triple Axel|p1a: Pikachu', '|-damage|p1a: Pikachu|80/100', '|replace|p1a: Zoroark|Zoroark, L83, M', '|-end|p1a: Zoroark|Illusion',
    '|move|p1a: Zoroark|Dark Pulse|p2a: Weavile', '|-damage|p2a: Weavile|50/100', '|-damage|p1a: Zoroark|70/100|[from] item: Life Orb', '|upkeep', '|turn|2',
    '|switch|p1a: Pikachu|Pikachu, L93, M|70/100', '|move|p1a: Pikachu|Nasty Plot|p1a: Pikachu', '|-boost|p1a: Pikachu|spa|2',
    '|move|p2a: Weavile|Knock Off|p1a: Pikachu', '|-damage|p1a: Pikachu|40/100', '|-enditem|p1a: Pikachu|Life Orb|[from] move: Knock Off|[of] p2a: Weavile',
    '|upkeep', '|turn|3', '|switch|p1a: Raichu|Raichu, L90, M|100/100', '|turn|4',
  ]);
  const zoroark = knocked.named('Zoroark');
  expect(!zoroark.item && zoroark.lastItem === 'lifeorb', `a known Zoroark whose Life Orb was knocked off in disguise holds nothing, not ${zoroark.item}`);

  const ditto = read(1, [
    '|switch|p1a: Ditto|Ditto, L88|100/100', '|switch|p2a: Blissey|Blissey, L80, F|100/100', '|turn|1',
    '|move|p1a: Ditto|Transform|p2a: Blissey', '|-transform|p1a: Ditto|p2a: Blissey', '|upkeep', '|turn|2',
    '|move|p1a: Ditto|Seismic Toss|p2a: Blissey', '|-damage|p2a: Blissey|80/100', '|upkeep', '|turn|3',
  ]);
  const shown = ditto.reader.client.p1.team.find(p => p.name === 'Ditto')!;
  expect(!ditto.reader.ruledOut(shown).items.includes('choicescarf') && ditto.reader.stint(shown).lockable.item.join() === 'seismictoss',
    'a Ditto that used Transform and then one copied move can still be Scarf-locked into that move');

  const gassed = read(1, [
    '|switch|p1a: Darmanitan|Darmanitan-Galar, L84, M|100/100', '|switch|p2a: Blissey|Blissey, L80, F|100/100', '|turn|1',
    '|move|p1a: Darmanitan|Icicle Crash|p2a: Blissey', '|-damage|p2a: Blissey|60/100', '|upkeep', '|turn|2',
    '|switch|p2a: Weezing|Weezing-Galar, L86, F|100/100', '|-ability|p2a: Weezing|Neutralizing Gas',
    '|move|p1a: Darmanitan|Flare Blitz|p2a: Weezing', '|-damage|p2a: Weezing|50/100', '|upkeep', '|turn|3',
    '|-end|p2a: Weezing|ability: Neutralizing Gas', '|switch|p2a: Blissey|Blissey, L80, F|60/100',
    '|move|p1a: Darmanitan|Flare Blitz|p2a: Blissey', '|-damage|p2a: Blissey|20/100', '|upkeep', '|turn|4',
  ], 2);
  const darmanitan = gassed.named('Darmanitan-Galar');
  expect(!gassed.reader.ruledOut(darmanitan).abilities.includes('gorillatactics') && gassed.reader.stint(darmanitan).lockable.ability.join() === 'flareblitz',
    'Gorilla Tactics, which starts unlocked once Neutralizing Gas lifts, is still possible after another move follows');
  passed("a Zoroark's Tera gives it away only when the species couldn't have it, its lost item goes with it, and Transform and Neutralizing Gas reset a lock");
}
checkWhatChanges();

function checkBlockedHits() {
  const team = Teams.pack([
    setOf('Mimikyu', 'Disguise', 'Leftovers', ['Shadow Claw']),
    setOf('Eiscue', 'Ice Face', 'Leftovers', ['Icicle Crash']),
  ] as never);
  const s = new BattleSession({
    playerTeam: team, aiTeam: team, battleSeed: 'sodium,77777777777777777777777777777777', aiSeed: 'sodium,88888888888888888888888888888888',
    opponent: scripted(['move 1', 'switch 2', 'move 1', 'move 1']),
  });
  s.start();
  const log = [s.choose('move 1'), s.choose('switch 2'), s.choose('move 1'), s.choose('move 1')].flatMap(r => r.log);
  const expect = (ok: boolean, what: string) => ok || fail(`blocked hits: ${what}`);
  expect(log.filter(l => /disguise was busted/.test(l)).length === 2, 'both disguises are busted');
  expect(log.filter(l => /Ice Face/.test(l)).length === 2, 'both Ice Faces block a hit');
  expect(!log.some(l => /\|\|0%\|\||\b0%/.test(l)), `no hit is logged as losing 0%:\n${log.join('\n')}`);
  expect(log.some(l => /lost/.test(l)), 'hits that do land still log their damage');
  passed('a hit that Disguise or Ice Face blocks logs no "lost 0%" line, on either side');
}
checkBlockedHits();

const ruledOutCounts = new Map<string, number>();
// Nothing a foe is shown not to have may be what it has, but for a Pokémon a Zoroark posed as: a player watching
// can be fooled too, and that Zoroark only ever counts once caught.
function checkRuledOut(sim: Battle, where: string) {
  for (const side of ['p1', 'p2'] as const) {
    const foe = sim[side].foe;
    const reader = sideReader(sim, side);
    for (const p of reader.client[foe.id as 'p1' | 'p2'].team) {
      if (posedAs.get(sim)?.has(p.originalIdent)) continue;
      const real = foe.pokemon.find(q => q.fullname === p.originalIdent)!;
      const {items, abilities} = reader.ruledOut(p);
      // A Zoroark can lose or trade its item unseen in disguise, and after that what it holds isn't what it started with.
      const itemChangedInDisguise = toID(real.set.ability) === 'illusion' && real.item !== toID(real.set.item);
      if (!itemChangedInDisguise && items.includes(toID(real.set.item))) fail(`${real.name} ruled out its own item ${real.set.item} ${where}`);
      if (abilities.includes(toID(real.set.ability))) fail(`${real.name} ruled out its own ability ${real.set.ability} ${where}`);
      for (const id of [...items, ...abilities]) ruledOutCounts.set(id, (ruledOutCounts.get(id) ?? 0) + 1);
    }
  }
}

// Random teams with a Random Battle Zoroark slipped into each, somewhere it can pose as a teammate.
async function checkRuledOutWithZoroark(battles: number) {
  const table = randbatsSets as unknown as Record<string, {level: number; sets: [number, number, string, string, string, string][]}>;
  const rng = new PRNG(PRNG.generateSeed());
  const zoroark = () => {
    const species = rng.random(2) ? 'Zoroark' : 'Zoroark-Hisui';
    const {level, sets} = table[toID(species)];
    const [, , , moves, , item] = sets[rng.random(sets.length)];
    return {...setOf(species, 'Illusion', item, moves.split(' ')), level};
  };
  const withZoroark = (team: string) => {
    const sets = Teams.unpack(team)!;
    if (sets.some(set => toID(set.ability) === 'illusion')) return team;
    sets[rng.random(sets.length - 1)] = zoroark() as never;
    return Teams.pack(sets);
  };
  let caught = 0;
  for (let i = 0; i < battles; i++) {
    const seeds = {player: PRNG.generateSeed(), ai: PRNG.generateSeed()};
    const teams = await generateTeams(seeds);
    const init = {playerTeam: withZoroark(teams.player), aiTeam: withZoroark(teams.ai), battleSeed: PRNG.generateSeed(), aiSeed: PRNG.generateSeed()};
    const choiceSeed = PRNG.generateSeed();
    const s = new BattleSession({...init, opponent: heuristicOpponent()});
    const choices = new PRNG(choiceSeed);
    let step = s.start();
    while (!step.view.result) {
      try {
        step = s.choose(pickChoice(step.view, choices));
      } catch (e) {
        if (!(e instanceof ChoiceError)) throw e;
        step = s.choose('default');
      }
    }
    checkRuledOut(s.sim, `with Zoroark, teams ${JSON.stringify([init.playerTeam, init.aiTeam])}, seeds ${JSON.stringify({battle: init.battleSeed, ai: init.aiSeed, choices: choiceSeed})}`);
    caught += [...(posedAs.get(s.sim) ?? [])].length;
  }
  passed(`with a Zoroark on each team, nothing ruled out was really held in ${battles} battles (${caught} disguises)`);
}
await checkRuledOutWithZoroark(Math.max(20, Math.round(n / 4)));

let wins = 0, forfeits = 0, rejected = 0, turns = 0, hintChecks = 0, practice = 0;
const t0 = performance.now();
for (let i = 0; i < n; i++) {
  let pz: Pick<PuzzleFile, 'date' | 'player' | 'ai'> | undefined = puzzles.length ? puzzles[i % puzzles.length] : undefined;
  if (i % 4 === 3 || !pz) {
    const seeds = {player: PRNG.generateSeed(), ai: PRNG.generateSeed()};
    pz = {date: `practice ${seeds.player}/${seeds.ai}`, ...(await generateTeams(seeds))};
    practice++;
  }
  const init = {playerTeam: pz.player, aiTeam: pz.ai, battleSeed: PRNG.generateSeed(), aiSeed: PRNG.generateSeed()};
  const choiceSeed = PRNG.generateSeed();
  const date = pz.date;
  const seedInfo = () => `on ${date}, seeds ${JSON.stringify({battle: init.battleSeed, ai: init.aiSeed, choices: choiceSeed})}`;
  const s = new BattleSession({...init, opponent: watched(seedInfo)});
  const rng = new PRNG(choiceSeed);
  let step = s.start();
  frame = noFrame();
  checkEvents(step, `at start on ${pz.date}`);
  const savePoints = [s.inputLog.length];
  const foeNames = new Set(s.sim.sides[1].pokemon.map(p => p.name));
  const forfeitAt = i % 10 === 9 ? 5 : Infinity;
  while (!step.view.result) {
    const v = step.view;
    if (!v.prompt) fail(`no prompt and no result on turn ${v.turn}`);
    if (v.me.team.length !== 6) fail('player team not 6');
    if (v.foe.team.length > 6) fail(`foe team > 6 on ${pz.date}: ${v.foe.team.map(f => f.name + '/' + f.species).join(', ')}`);
    for (const f of v.foe.team) if (!foeNames.has(f.name)) fail(`foe ${f.name} not on AI team`);
    if (v.foe.active && v.foe.active.maxhp !== 100) fail('foe HP should be a percentage');
    checkSeen(v, `on turn ${v.turn} of ${pz.date}`);
    const me = v.me.active;
    if (me && s.sim.sides[0].active[0]?.transformed && (!me.seenByFoe?.ability || me.seenByFoe.moves.length !== me.moveDetails?.length)) {
      fail(`transformed ${me.species} should show its copied moves and ability as seen on ${pz.date}`);
    }
    // The tooltip's public estimates must contain the real hidden values.
    const shown = v.foe.active, real = s.sim.sides[1].active[0];
    // Illusion disguises the Pokémon on purpose; Transform is checked (its Speed is exact).
    if (shown && real && !real.fainted && real.species.name === shown.species && !real.illusion) {
      hintChecks++;
      const spe = real.storedStats.spe;
      if (!shown.speed || spe < shown.speed.min || spe > shown.speed.max) {
        fail(`${shown.species} speed ${spe} outside ${shown.speed?.min}-${shown.speed?.max} on ${pz.date}`);
      }
      if (real.transformed && shown.speed?.min !== spe) fail(`transformed ${real.name}: speed ${spe} vs exact ${shown.speed?.min}`);
      // Transform copies the target's ability; otherwise compare the set's own ability.
      const realAbility = s.sim.dex.abilities.get(real.transformed ? real.ability : real.baseAbility).name;
      if (shown.possibleAbilities && !shown.possibleAbilities.includes(realAbility)) {
        fail(`${shown.species} ability ${realAbility} not in ${shown.possibleAbilities.join('/')} on ${pz.date}`);
      }
      // Types are public (type changes are announced), so they must match exactly. A Stellar
      // Tera keeps its types in the sim but shows as Stellar.
      const realTypes = (real.terastallized === 'Stellar' ? ['Stellar'] : real.getTypes()).join('/');
      if (shown.types.join('/') !== realTypes) {
        fail(`${shown.species} shown as ${shown.types.join('/')}, really ${realTypes}, turn ${v.turn} on ${pz.date}`);
      }
    }
    if (v.turn >= forfeitAt) { step = s.forfeit(); checkEvents(step, `on forfeit of ${pz.date}`); break; }
    try {
      step = s.choose(pickChoice(v, rng));
    } catch (e) {
      if (!(e instanceof ChoiceError)) throw e;
      rejected++; // e.g. a switch into a not-yet-revealed trapping ability
      const after = s.view().prompt;
      if (after?.kind === 'move' && !after.trapped && /trapped/.test((e as Error).message)) fail('trap not reflected in prompt');
      if (process.argv.includes("--why")) console.log(`rejected on ${pz.date}: ${(e as Error).message}`);
      step = s.choose('default');
    }
    checkEvents(step, `on turn ${step.view.turn} of ${pz.date}`);
    savePoints.push(s.inputLog.length);
  }
  checkRuledOut(s.sim, seedInfo());
  const r = step.view.result!;
  if (r.myFainted.length !== 6) fail('myFainted not 6');
  if (r.winner === 'ai' && !r.forfeited && !r.myFainted.every(Boolean)) fail('lost without all fainted');
  if (r.winner === 'player') wins++;
  if (r.forfeited) forfeits++;
  turns += r.turns;

  // Resume from a random save point, then replay only the player's later choices.
  const cut = savePoints[rng.random(savePoints.length)];
  const repro = `${seedInfo()}, cut ${cut} of ${s.inputLog.length}`;
  const resumed = new BattleSession({...init, inputLog: s.inputLog.slice(0, cut), opponent: watched(() => `resuming ${repro}`)});
  let rstep = resumed.start();
  for (const line of s.inputLog.slice(cut)) {
    try {
      if (line === '>forcelose p1') rstep = resumed.forfeit();
      else if (line.startsWith('>p1 ')) rstep = resumed.choose(line.slice(4));
    } catch (e) {
      fail(`resumed battle ${i} refused "${line}" (${(e as Error).message}) ${repro} ${firstDiff(s.inputLog, resumed.inputLog)}`);
    }
  }
  const strip = (log: string[]) => log.filter(l => !l.startsWith('|t:|'));
  if (resumed.inputLog.join('\n') !== s.inputLog.join('\n')) fail(`resumed input log diverged in battle ${i} ${repro} ${firstDiff(s.inputLog, resumed.inputLog)}`);
  const simLog = strip(s.sim.log), resumedSimLog = strip(resumed.sim.log);
  if (resumedSimLog.join('\n') !== simLog.join('\n')) fail(`resumed sim log diverged in battle ${i} ${repro} ${firstDiff(simLog, resumedSimLog)}`);
  if (resumed.log.join('\n') !== s.log.join('\n')) fail(`resumed formatted log diverged in battle ${i} ${repro} ${firstDiff(s.log, resumed.log)}`);
  if (cut < s.inputLog.length && JSON.stringify(rstep.events) !== JSON.stringify(step.events)) {
    fail(`resumed events for the last step differ in battle ${i}`);
  }
  if (JSON.stringify(rstep.view.result) !== JSON.stringify(r)) fail(`resumed result differs in battle ${i}`);
  if (r.aiTeam.length !== 6) fail('aiTeam not revealed at end');
  if (r.aiSeen.length !== 6) fail('aiSeen not 6');
  if (r.winner === 'player' && !r.aiSeen.every(Boolean)) fail(`won without seeing every foe: ${r.aiTeam.filter((_, j) => !r.aiSeen[j])}`);
  if (r.winner === 'ai' && !r.forfeited && !r.aiSeen.some(Boolean)) fail('lost without seeing any foe');

  if (print && i === 0) console.log(s.log.join('\n'), '\n');
}
const ms = performance.now() - t0;
console.log(`${n} battles (${practice} with practice teams): player won ${wins}, forfeits ${forfeits}, avg turns ${(turns / n).toFixed(1)}, rejected choices ${rejected}`);
console.log(`foe types matched and speed/ability estimates contained the real values in ${hintChecks} checks`);
console.log(`${events} turn events; the last frame matched the view after every step`);
console.log(`nothing ruled out was really held; ruled out ${[...ruledOutCounts].sort(([, a], [, b]) => b - a).map(([id, k]) => `${id} ${k}`).join(', ')}`);
console.log(`resumes identical and the AI left every battle untouched; ${(ms / n).toFixed(1)} ms per battle incl. replay`);
