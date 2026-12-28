'use client';

import {useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode} from 'react';
import type {BattleResult, BattleView, ConditionView, Frame, FrameMon, MoveOption, PokemonView, Prompt, SideView, TurnEvent} from '@/engine/view';
import {STATUS_LABELS, boostLabel, hpColor, hpPercent, typeVars} from './format';
import {Sprite} from './Sprite';
import {WithPokemonTip} from './PokemonTip';
import {WithMoveTip} from './MoveTip';
import {UnseenIcon} from './Eye';
import {ShareButton} from './ShareButton';
import {ResultView} from './ResultView';
import {ChevronLeft} from './Nav';
import {ConditionBadge, conditionColors, conditionInfo} from './Conditions';
import {usePlayback, type Seen} from './usePlayback';
import {MoveFx} from '@/ui/MoveFx';
import {shareText} from '@/game/share';
import type {Par} from '@/game/par';

interface Props {
  /** Absent in practice: the header says Practice and there's nothing to share. */
  puzzleNumber?: number;
  par?: Par;
  view: BattleView;
  log: string[];
  /** Log lines from the most recent step, shown as "what just happened". */
  latest: string[];
  /** What happened in `latest`, played back before the new state settles. */
  events: TurnEvent[];
  pending: boolean;
  notice: string | null;
  logExpanded: boolean;
  onToggleLog: () => void;
  /** Off: turns show their end state at once and the stage stays still, as with reduced motion. */
  animations: boolean;
  onToggleAnimations: () => void;
  onChoose: (choice: string) => void;
  onForfeit: () => void;
  onDone: () => void;
  /** Practice only: start another game from the result panel. */
  onNewGame?: () => void;
  /** Daily only: which rematch this is (1, 2, …). Absent for the daily game itself. */
  rematch?: number;
  /** Daily only: offered on the result panel after a loss. */
  onRematch?: () => void;
}

export function BattleScreen(props: Props) {
  const {
    puzzleNumber, par, view, log, latest, events, pending, notice, logExpanded, onToggleLog, animations, onToggleAnimations,
    onChoose, onForfeit, onDone, onNewGame, rematch, onRematch,
  } = props;
  const playback = usePlayback(events, view, animations);
  const {frame, group, before, playing, skip, seen} = playback;
  const shown = frame && seen ? playedView(view, playback.startView ?? view, frame, seen) : view;
  const {turnFrames, startView} = playback;
  const reserve = useMemo(() => (turnFrames ? turnInfoStates(view, startView ?? view, turnFrames) : undefined),
    [view, startView, turnFrames]);
  // The prompt just answered stays until the turn has played, so the controls don't change shape at the click.
  const prompt = playing && playback.startView ? playback.startView.prompt : view.prompt;
  useEffect(() => {
    if (!playing) return;
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as Element;
      if (target.closest?.('input, textarea, select')) return;
      // A focused button already turns Space into its own click.
      if (e.key === ' ' && target.closest?.('button, a, [role="button"]')) return;
      if (e.key !== 'Escape' && e.key !== ' ') return;
      e.preventDefault();
      skip();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [playing, skip]);
  const skipOnTap = playing ? (e: React.MouseEvent) => { e.stopPropagation(); skip(); } : undefined;
  function toggleLog() {
    const opening = !logExpanded;
    onToggleLog();
    // The log sits below the controls, so opening it would otherwise happen off screen.
    if (opening) requestAnimationFrame(() => document.getElementById('battle-log')?.scrollIntoView({block: 'nearest'}));
  }
  return (
    <div className={`battle ${animations ? '' : 'still'}`}>
      <header className="battle-head">
        {/* Leaving keeps the game: it resumes from the last answered turn. */}
        <button className="icon-btn" aria-label="Leave battle" disabled={pending} onClick={onDone}><ChevronLeft /></button>
        <div className="battle-title">
          <h1>{puzzleNumber === undefined ? 'Practice' : `Puzzle #${puzzleNumber}${rematch ? ' rematch' : ''}`} · Turn {shown.turn}</h1>
          <FieldBar view={shown} />
        </div>
        <div className="battle-head-tools">
          <button className="icon-btn" aria-pressed={animations} aria-label="Animations"
            title={animations ? 'Animations on' : 'Animations off'} onClick={onToggleAnimations}>
            <MotionIcon off={!animations} />
          </button>
          <button className="quiet" aria-expanded={logExpanded} aria-controls="battle-log" onClick={toggleLog}>Log</button>
        </div>
      </header>
      <Stage view={shown} reserve={reserve} playing={playing} group={group} exits={exitsOf(group, before, frame)}
        onClickCapture={skipOnTap} />
      <LastTurn lines={latest} revealed={playback.revealed} stagger={!playback.played} onClickCapture={skipOnTap} />
      {view.result && !playing ? (
        <ResultPanel result={view.result} puzzleNumber={puzzleNumber} par={par} rematch={rematch} onDone={onDone}
          onNewGame={onNewGame} onRematch={onRematch} />
      ) : (
        <Controls view={shown} prompt={prompt} pending={pending} playing={playing} onSkip={skip} notice={notice} onChoose={onChoose} onForfeit={onForfeit}
          forfeitNote={puzzleNumber === undefined ? 'End this practice game?'
            : rematch ? 'End this rematch? Your daily result stays the same.' : 'Forfeit counts as a loss.'} />
      )}
      {logExpanded && <BattleLog lines={log} />}
    </div>
  );
}

function MotionIcon({off}: {off: boolean}) {
  return (
    <svg width="22" height="22" viewBox="0 0 22 22" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden>
      <circle cx="14" cy="11" r="5" />
      <path d="M2 7h4M1 11h5M2 15h4" />
      {off && <path d="M3 20L19 2" />}
    </svg>
  );
}

function FieldBar({view}: {view: BattleView}) {
  const {weather, terrain, pseudoWeather} = view.field;
  if (!weather && !terrain && !pseudoWeather.length) return null;
  return (
    <div className="field-bar" role="group" aria-label="Field conditions">
      {weather && <ConditionBadge c={weather} kind="weather" />}
      {terrain && <ConditionBadge c={terrain} kind="terrain" />}
      {pseudoWeather.map(c => <ConditionBadge key={c.id} c={c} kind="field" />)}
    </div>
  );
}

const ROOM_FX = new Set(['trickroom', 'magicroom', 'wonderroom', 'gravity']);

function StageEffects({field}: {field: BattleView['field']}) {
  const rooms = field.pseudoWeather.filter(c => ROOM_FX.has(c.id));
  return (
    <div className="fx" aria-hidden>
      {field.terrain && <div className={`fx-layer fx-${field.terrain.id}`} />}
      {rooms.map(c => <div key={c.id} className={`fx-layer fx-${c.id}`} />)}
      {field.weather && <div className={`fx-layer fx-${field.weather.id}`} />}
    </div>
  );
}

function PlatformEffects({side}: {side: SideView}) {
  const has = (id: string) => side.conditions.find(c => c.id === id);
  const layers = (id: string) => {
    const c = has(id);
    return c ? c.layers ?? 1 : 0;
  };
  const screens = side.conditions.filter(c => conditionInfo(c, 'side').kind === 'screen');
  const seeded = side.active?.volatiles.some(v => v.id === 'leechseed');
  const rocks = has('stealthrock') || has('gmaxsteelsurge');
  return (
    <>
      {has('stickyweb') && <StickyWeb />}
      {(rocks || layers('spikes') > 0 || layers('toxicspikes') > 0) && (
        <span className="ground-hazards" aria-hidden>
          {rocks && <Rocks steel={!has('stealthrock')} />}
          {Array.from({length: layers('spikes')}, (_, i) => <Spike key={`s${i}`} />)}
          {Array.from({length: layers('toxicspikes')}, (_, i) => <Spike key={`t${i}`} toxic />)}
          {rocks && <Rocks steel={!has('stealthrock')} flip />}
        </span>
      )}
      {screens.map((c, i) => (
        <span key={c.id} className="screen-wall" aria-hidden
          style={{...conditionColors(conditionInfo(c, 'screen').color), '--i': i} as CSSProperties} />
      ))}
      {seeded && (
        <span className="seeded" aria-hidden>
          <Sprout /><Sprout />
        </span>
      )}
    </>
  );
}

function Rocks({steel, flip}: {steel?: boolean; flip?: boolean}) {
  return (
    <svg className={`hz-rocks ${steel ? 'steel' : ''} ${flip ? 'flip' : ''}`} width="29" height="20" viewBox="0 0 22 15">
      <path d="M1 14L4 6.5l3 2.5L10.5 1 14 8.5l2-2L21 14z" />
      <path d="M10.5 1L9 14M4 6.5L6 14M16 6.5l-1.5 7.5" className="facet" />
    </svg>
  );
}

function Spike({toxic}: {toxic?: boolean}) {
  return (
    <svg className={`hz-spike ${toxic ? 'toxic' : ''}`} width="12" height="17" viewBox="0 0 9 13">
      <path d="M.75 12.25L4.5 1l3.75 11.25z" />
    </svg>
  );
}

function StickyWeb() {
  return (
    <svg className="hz-web" width="74" height="24" viewBox="0 0 60 21" aria-hidden>
      <path d="M30 20.5L10 20.5M30 20.5L15.9 6.4M30 20.5V.5M30 20.5L44.1 6.4M30 20.5H50M16 20.5a14 14 0 0 1 28 0M23 20.5a7 7 0 0 1 14 0" />
    </svg>
  );
}

function Sprout() {
  return (
    <svg className="sprout" width="20" height="20" viewBox="0 0 16 16">
      <path d="M8 15V8.5M8 8.5C8 5.5 6 4 3 4c0 3 2 4.5 5 4.5zM8 10.5c0-2.5 2-4 5-4 0 2.5-2 4-5 4z" />
    </svg>
  );
}

export function TypeBadge({type}: {type: string}) {
  return (
    <span className="type typed" style={typeVars(type)}>
      {type}
    </span>
  );
}

function HpBar({hp, maxhp}: {hp: number; maxhp: number}) {
  const pct = hpPercent(hp, maxhp);
  return (
    <div className="hpbar" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(pct)} aria-label="HP">
      <div style={{width: `${pct}%`, background: hpColor(pct)}} />
    </div>
  );
}

/** "?" slots for the foe's unseen Pokémon, so the player doesn't have to remember how many are left. */
function FoeRoster({side}: {side: SideView}) {
  const unknown = Math.max(0, side.totalPokemon - side.team.length);
  const left = side.team.filter(p => !p.fainted).length + unknown;
  return (
    <div className="foe-roster" role="list" aria-label={`Opponent: ${left} of ${side.totalPokemon} Pokémon remaining`}>
      {side.team.map(p => (
        <WithPokemonTip key={p.name} p={p} foe tapToggle tabIndex={0} role="listitem"
          className={`roster-slot ${p.active ? 'is-active' : ''} ${p.fainted ? 'is-fainted' : ''}`}
          aria-label={`Opposing ${p.species}, ${p.fainted ? 'fainted' : `${Math.ceil(hpPercent(p.hp, p.maxhp))}% HP`}`}>
          <Sprite species={p.species} size={36} type={p.types[0]} />
        </WithPokemonTip>
      ))}
      {Array.from({length: unknown}, (_, i) => (
        <span key={`unknown-${i}`} className="roster-slot unknown" role="listitem" aria-label="Not yet seen">?</span>
      ))}
    </div>
  );
}

function Ground() {
  return (
    <svg className="ground" viewBox="0 0 366 300" preserveAspectRatio="none" aria-hidden focusable="false">
      <path d="M0 0H366V118L190 163L173 137L0 182Z" fill="var(--foe-ground)" />
      <path d="M-4 183L173 137L190 163L370 117" fill="none" stroke="var(--go)" strokeWidth="3" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

const hasSub = (p: PokemonView) => p.volatiles.some(v => v.id === 'substitute');

// While a turn plays, the screen shows what has happened so far: the frame's actives and field, and each
// Pokémon as last seen, over the view from before the turn. What a turn reveals (moves, abilities, items) and
// turns left change when it ends, so they come from before the turn, or from after it for what the turn brought.
function playedView(view: BattleView, start: BattleView, frame: Frame, seen: Seen): BattleView {
  const fieldOf = (v: BattleView) => [v.field.weather, v.field.terrain, ...v.field.pseudoWeather];
  const fieldTimed = (c: ConditionView) => timed(c, fieldOf(start), fieldOf(view));
  const side = (key: Side): SideView => {
    const known = knownBefore(view, start, key);
    return {
      ...known,
      active: shownMon(known, frame[key]),
      team: playedTeam(known.team, start[key].team, seen[key], frame[key]?.name),
      conditions: conditionsAt(view, start, frame, key),
    };
  };
  const {weather, terrain, pseudoWeather} = frame.field;
  return {
    ...view,
    turn: start.turn,
    me: side('me'),
    foe: side('foe'),
    field: {weather: weather && fieldTimed(weather), terrain: terrain && fieldTimed(terrain), pseudoWeather: pseudoWeather.map(fieldTimed)},
  };
}

type Side = 'me' | 'foe';

const knownBefore = (view: BattleView, start: BattleView, key: Side): SideView =>
  ({...view[key], team: view[key].team.map(p => start[key].team.find(s => s.name === p.name) ?? p)});

const conditionsAt = (view: BattleView, start: BattleView, frame: Frame, key: Side) =>
  frame.field[key].map(c => timed(c, start[key].conditions, view[key].conditions));

/** Each info box's states over a turn's frames, and after it. */
function turnInfoStates(view: BattleView, start: BattleView, frames: Frame[]): Record<Side, InfoState[]> {
  const states = (key: Side) => {
    const known = knownBefore(view, start, key);
    const all = [
      ...frames.map(frame => ({active: shownMon(known, frame[key]), conditions: conditionsAt(view, start, frame, key)})),
      {active: view[key].active, conditions: view[key].conditions},
    ];
    return [...new Map(all.map(s => [JSON.stringify(s), s])).values()];
  };
  return {me: states('me'), foe: states('foe')};
}

function timed(c: ConditionView, before: (ConditionView | undefined)[], after: (ConditionView | undefined)[]): ConditionView {
  return {...c, turns: (before.find(b => b?.id === c.id) ?? after.find(a => a?.id === c.id))?.turns};
}

// A foe not yet seen this turn or before it stays hidden.
function playedTeam(team: PokemonView[], start: PokemonView[], seen: Map<string, FrameMon>, active?: string): PokemonView[] {
  return team.flatMap(p => {
    const last = seen.get(p.name) ?? start.find(s => s.name === p.name);
    if (!last) return [];
    const {hp, maxhp, fainted} = last;
    return [{...p, hp, maxhp, status: last.status === 'fnt' ? undefined : last.status, fainted, active: p.name === active}];
  });
}

function shownMon(side: SideView, mon: FrameMon | null): PokemonView | null {
  if (!mon) return null;
  const known = side.team.find(p => p.name === mon.name);
  return {
    ...(known ?? {moves: []}),
    ...mon,
    active: true,
    disguise: undefined,
  };
}

interface Exit {
  mon: FrameMon;
  how: 'faint' | 'switch';
}

// A Pokémon that faints or is switched out has already left the frame, so it's drawn from the one before.
function exitsOf(group: TurnEvent[] | null, before: Frame | null, frame: Frame | null): Partial<Record<'me' | 'foe', Exit>> {
  const cue = group?.[0];
  if (!cue?.side || !before || !frame || (cue.kind !== 'faint' && cue.kind !== 'switch')) return {};
  const mon = before[cue.side];
  if (!mon || mon.name === frame[cue.side]?.name) return {};
  return {[cue.side]: {mon, how: cue.kind}};
}

function Stage({view, reserve, playing, group, exits, onClickCapture}: {
  view: BattleView;
  reserve?: Record<Side, InfoState[]>;
  playing: boolean;
  group: TurnEvent[] | null;
  exits: Partial<Record<'me' | 'foe', Exit>>;
  onClickCapture?: (e: React.MouseEvent) => void;
}) {
  const {foe: {active: foe}, me: {active: me}} = view;
  const ref = useRef<HTMLElement>(null);
  // A faint mid-turn shrinks the infoboxes and platforms; holding the height keeps the controls
  // below from jumping until the turn settles.
  const [floor, setFloor] = useState<number>();
  useLayoutEffect(() => {
    const height = ref.current?.offsetHeight;
    setFloor(f => (playing && height ? Math.max(f ?? 0, height) : undefined));
  }, [playing, foe, me]);
  return (
    <section className="stage" aria-label="Battlefield" data-terrain={view.field.terrain?.id} ref={ref}
      style={floor ? {minHeight: floor} : undefined} onClickCapture={onClickCapture}>
      <Ground />
      <StageEffects field={view.field} />
      <div className="stage-row foe-row">
        <InfoBox side={view.foe} active={foe} reserve={reserve?.foe} foe />
        <div className="platform" data-side="foe">
          <PlatformEffects side={view.foe} />
          {exits.foe && <Leaving key={`${exits.foe.how}-${exits.foe.mon.name}`} exit={exits.foe} />}
          {foe ? (
            <WithPokemonTip p={foe} foe tapToggle tabIndex={0} role="button" aria-label={`Details: opposing ${foe.species}`}>
              <Sprite key={`foe-${foe.name}`} species={foe.species} size={96} type={foe.types[0]}
                hp={foe.hp} enter="foe" afterRecall={exits.foe?.how === 'switch'} tera={foe.terastallized} substitute={hasSub(foe)} />
            </WithPokemonTip>
          ) : <SpriteSpace />}
        </div>
      </div>
      <div className="stage-row me-row">
        <div className="platform" data-side="me">
          <PlatformEffects side={view.me} />
          {exits.me && <Leaving key={`${exits.me.how}-${exits.me.mon.name}`} exit={exits.me} back />}
          {me ? (
            <WithPokemonTip p={me} tapToggle tabIndex={0} role="button" aria-label={`Details: your ${me.species}`}>
              <Sprite key={`me-${me.name}`} species={me.disguise ?? me.species} size={112} back type={me.types[0]}
                hp={me.hp} enter="me" afterRecall={exits.me?.how === 'switch'} tera={me.terastallized} substitute={hasSub(me)} />
            </WithPokemonTip>
          ) : <SpriteSpace />}
        </div>
        <InfoBox side={view.me} active={me} reserve={reserve?.me} />
      </div>
      <MoveFx group={group} playing={playing} />
    </section>
  );
}

// An empty platform keeps an occupied one's height (the sprite's line box included), so a send-out doesn't grow it.
function SpriteSpace() {
  return <span className="sprite-space" aria-hidden><span className="sprite" /></span>;
}

function Leaving({exit: {mon, how}, back}: {exit: Exit; back?: boolean}) {
  return (
    <span className={`leaving ${how}`} aria-hidden>
      <Sprite species={mon.species} size={back ? 112 : 96} back={back} type={mon.types[0]} />
    </span>
  );
}

interface InfoState {
  active: PokemonView | null;
  conditions: ConditionView[];
}

// Hidden copies of every state the box reaches this turn share its grid cell, so it is as tall as the tallest
// from the start and the stage doesn't grow mid-turn.
function InfoBox({side, active, reserve, foe}: {side: SideView; active: PokemonView | null; reserve?: InfoState[]; foe?: boolean}) {
  const details = ({active: p, conditions}: InfoState) => (
    <>
      {p ? <ActiveDetails p={p} foe={foe} /> : <p className="muted small">{foe ? 'Choosing…' : 'No Pokémon active'}</p>}
      <SideConditions conditions={conditions} owner={foe ? 'the opponent’s side' : 'your side'} />
    </>
  );
  return (
    <div className="infobox">
      <div className="info-stack">
        <div>{details({active, conditions: side.conditions})}</div>
        {reserve?.map((state, i) => <div key={i} className="info-ghost" aria-hidden>{details(state)}</div>)}
      </div>
      {foe && <FoeRoster side={side} />}
    </div>
  );
}

/** Hazards first (what hurts on switching in), then screens and the rest. */
function SideConditions({conditions, owner}: {conditions: ConditionView[]; owner: string}) {
  if (!conditions.length) return null;
  const hazard = (c: ConditionView) => conditionInfo(c, 'side').kind === 'hazard';
  const sorted = [...conditions.filter(hazard), ...conditions.filter(c => !hazard(c))];
  return (
    <div className="chips side-conds">
      {sorted.map(c => <ConditionBadge key={c.id} c={c} kind={hazard(c) ? 'hazard' : 'side'} owner={owner} />)}
    </div>
  );
}

function ActiveDetails({p, foe}: {p: PokemonView; foe?: boolean}) {
  const pct = hpPercent(p.hp, p.maxhp);
  const known = foe ? [p.ability, p.item].filter(Boolean).join(' · ') : '';
  return (
    <>
      <div className="mon-line">
        <strong className="mon-name">{p.species}</strong>
        <span className="muted tiny">L{p.level}</span>
        {p.status && <span className={`status ${p.status}`}>{STATUS_LABELS[p.status] ?? p.status}</span>}
      </div>
      <HpBar key={p.name} hp={p.hp} maxhp={p.maxhp} />
      <div className="mon-line">
        <span className="hp-text">{foe ? `${Math.ceil(pct)}%` : `${p.hp} / ${p.maxhp}`}</span>
        {Object.entries(p.boosts).map(([k, v]) => (
          <span key={k} className={`chip ${v > 0 ? 'up' : 'down'}`}>{boostLabel(k, v)}</span>
        ))}
        {p.volatiles.map(v => (
          <ConditionBadge key={v.id} c={v} kind="volatile" compact owner={foe ? `the opposing ${p.species}` : `your ${p.species}`} />
        ))}
        <span className="mon-types">
          {p.terastallized && <span className="chip tera">Tera</span>}
          {p.types.map(t => <TypeBadge key={t} type={t} />)}
        </span>
      </div>
      {known && <p className="muted tiny known">{known}</p>}
      {foe && p.moves.length > 0 && <p className="muted tiny known">{p.moves.join(', ')}</p>}
    </>
  );
}

function LastTurn({lines, revealed, stagger, onClickCapture}: {
  lines: string[];
  /** While playing: how many of `lines` have happened so far. */
  revealed?: number;
  stagger: boolean;
  onClickCapture?: (e: React.MouseEvent) => void;
}) {
  const ref = useRef<HTMLElement>(null);
  const shown = lines.slice(0, revealed).filter(line => !/^== Turn \d+ ==$/.test(line) && !/^Battle started/.test(line));
  useLayoutEffect(() => {
    const box = ref.current;
    const newest = box?.lastElementChild;
    if (!box || !newest || revealed === undefined) return;
    const bottom = newest.getBoundingClientRect().bottom - box.getBoundingClientRect().top + box.scrollTop;
    if (bottom > box.scrollTop + box.clientHeight) box.scrollTo({top: bottom - box.clientHeight, behavior: 'smooth'});
  }, [shown.length, revealed]);
  return (
    <section className="last-turn" aria-live="polite" key={lines.join('\n')} ref={ref} onClickCapture={onClickCapture}>
      {shown.map((line, i) => (
        <div key={i} className={`${lineClass(line)} reveal`}
          style={stagger ? {animationDelay: `${Math.min(i, 12) * 120}ms`} : undefined}>
          {renderLine(line.trim())}
        </div>
      ))}
    </section>
  );
}

function Controls({view, prompt, pending, playing, onSkip, notice, onChoose, onForfeit, forfeitNote}: {
  view: BattleView;
  prompt: Prompt | null;
  pending: boolean;
  playing: boolean;
  onSkip: () => void;
  notice: string | null;
  onChoose: (c: string) => void;
  onForfeit: () => void;
  forfeitNote: string;
}) {
  const [tera, setTera] = useState(false);
  const [confirmForfeit, setConfirmForfeit] = useState(false);
  // Reset the toggle each turn (and so once Tera has been used).
  useEffect(() => setTera(false), [view.turn]);

  const team = view.me.team;
  const disabled = pending || playing || !prompt;
  const switchable = new Map((prompt?.switches ?? []).map(s => [s.teamIndex, s.slot]));

  return (
    <>
      <div className="battle-moves">
        {prompt?.kind === 'switch' && (
          <p className={`prompt-line ${pending || playing ? 'unrevealed' : ''}`}>
            {prompt.reviving ? 'Choose a fainted Pokémon to revive' : 'Choose your next Pokémon'}
          </p>
        )}
        {notice && <p className="notice small" role="alert">{notice}</p>}

        {prompt?.kind === 'move' && (
          <div className={`moves ${tera ? 'tera-armed' : ''}`}>
            {prompt.moves.map(move => {
              // With Tera armed, show moves as they'll be after Terastallizing (e.g. Tera Blast's type).
              const m = tera && move.tera ? {...move, ...move.tera} : move;
              if (m.recharge) {
                return (
                  <button key={m.slot} className="move typed" disabled={disabled} onClick={() => onChoose(`move ${m.slot}`)}
                    style={typeVars(m.type)}>
                    <span className="move-top"><span className="move-name">{m.name}</span></span>
                    <span className="move-meta"><span className="move-kind">Can&apos;t act this turn</span></span>
                  </button>
                );
              }
              return (
                <WithMoveTip key={m.slot} move={m}>
                  <MoveButton move={m} disabled={disabled || m.disabled}
                    onClick={() => onChoose(`move ${m.slot}${tera ? ' terastallize' : ''}`)} />
                </WithMoveTip>
              );
            })}
          </div>
        )}

        <div className="tool-row">
          {confirmForfeit ? (
            <>
              <p className="small">{forfeitNote}</p>
              <div className="row">
                <button className="danger" disabled={pending} onClick={() => { setConfirmForfeit(false); onForfeit(); }}>Forfeit</button>
                <button onClick={() => setConfirmForfeit(false)}>Cancel</button>
              </div>
            </>
          ) : (
            <>
              {prompt?.kind === 'move' && prompt.canTera && (
                <button className="tera" aria-pressed={tera} disabled={disabled} onClick={() => setTera(t => !t)}>
                  <svg width="11" height="14" viewBox="0 0 14 18" aria-hidden focusable="false"><path d="M7 0l6 8-6 10-6-10z" /></svg>
                  Tera {prompt.canTera}
                </button>
              )}
              {playing ? <button onClick={onSkip}>Skip</button>
                : pending ? <p className="muted small" role="status">Waiting for the opponent…</p>
                : prompt?.kind === 'move' && prompt.trapped && <p className="muted small">You can&apos;t switch out.</p>}
              <button className="quiet" disabled={pending || playing} onClick={() => setConfirmForfeit(true)}>Forfeit</button>
            </>
          )}
        </div>
      </div>

      <div className="battle-team">
        <div className="switches">
          {team.map(p => {
            const slot = switchable.get(p.teamIndex!);
            const pct = hpPercent(p.hp, p.maxhp);
            const status = p.status && !p.fainted ? STATUS_LABELS[p.status] ?? p.status : '';
            const unseen = p.seenByFoe === null;
            return (
              <WithPokemonTip key={p.teamIndex} p={p}>
                <button className={`switch ${p.active ? 'is-active' : ''} ${p.fainted ? 'is-fainted' : ''}`}
                  disabled={disabled || slot === undefined} onClick={() => slot && onChoose(`switch ${slot}`)}
                  aria-label={`Switch to ${p.species}, ${p.fainted ? 'fainted' : `${Math.ceil(pct)}% HP`}${status ? `, ${status}` : ''}${unseen ? ', not seen by the foe' : ''}`}>
                  <span className="switch-sprite">
                    <Sprite species={p.species} size={36} type={p.types[0]} />
                    {unseen && <span className="unseen-badge"><UnseenIcon /></span>}
                  </span>
                  <span className="switch-text">
                    <span className="switch-name">{p.species}</span>
                    <span className="switch-state">
                      {p.fainted ? 'Fainted' : (
                        <>
                          <span className="mini-hp"><span style={{width: `${pct}%`, background: hpColor(pct)}} /></span>
                          {status ? <span className={`status ${p.status}`}>{status}</span> : `${Math.ceil(pct)}%`}
                        </>
                      )}
                    </span>
                  </span>
                </button>
              </WithPokemonTip>
            );
          })}
        </div>
      </div>
    </>
  );
}

/** Damage multiplier, color class. Narrow phones drop the word "damage". */
const EFFECTIVENESS: Record<number, [string, string]> = {
  0: ['No effect', 'none'],
  0.125: ['⅛', 'weak'],
  0.25: ['¼', 'weak'],
  0.5: ['½', 'weak'],
  2: ['2×', 'strong'],
  4: ['4×', 'strong'],
  8: ['8×', 'strong'],
};

function MoveButton({move, disabled, onClick}: {move: MoveOption; disabled: boolean; onClick: () => void}) {
  const power = move.power ? move.power.value || 'fails' : move.basePower || '—';
  const meta = move.category === 'Status' ? 'Status' : `${move.category === 'Physical' ? 'Phys' : 'Spec'} ${power}`;
  const eff = move.effectiveness === undefined ? undefined : EFFECTIVENESS[move.effectiveness];
  return (
    <button className="move typed" disabled={disabled} onClick={onClick} style={typeVars(move.type)}>
      <span className="move-top">
        <span className="move-name">{move.name}</span>
        {move.maxpp > 0 && <span className="move-pp">{move.pp}/{move.maxpp}</span>}
      </span>
      <span className="move-meta">
        <span className="move-kind">{move.type} · {meta}</span>
        {eff && (
          <span className={`eff ${eff[1]}`}>
            {eff[0]}{move.effectiveness !== 0 && <span className="eff-word"> damage</span>}
          </span>
        )}
      </span>
    </button>
  );
}

function ResultPanel({result, puzzleNumber, par, rematch, onDone, onNewGame, onRematch}: {
  result: BattleResult;
  puzzleNumber?: number;
  par?: Par;
  rematch?: number;
  onDone: () => void;
  onNewGame?: () => void;
  onRematch?: () => void;
}) {
  const won = result.winner === 'player';
  return (
    // Practice teams are never played again, so even a loss reveals the whole opposing team.
    <ResultView outcome={won ? 'won' : result.winner === 'ai' ? 'lost' : 'tie'}
      label={rematch ? `Rematch${rematch > 1 ? ` ${rematch}` : ''} · doesn't count` : undefined}
      turns={result.turns} myFainted={result.myFainted} aiRemaining={result.aiRemaining} forfeited={result.forfeited}
      aiTeam={result.aiTeam} aiSeen={puzzleNumber === undefined ? undefined : result.aiSeen} par={par}>
      {/* Only the daily game itself is shared; a rematch never changes what the share says. */}
      {puzzleNumber !== undefined && !rematch && (
        <ShareButton text={shareText({...result, puzzleNumber, par, won})} />
      )}
      {onNewGame && <button className="primary" onClick={onNewGame}>New game</button>}
      {onRematch && (
        <button className={rematch ? 'primary' : undefined} onClick={onRematch}>{rematch ? 'Rematch again' : 'Rematch'}</button>
      )}
      <button onClick={onDone}>Done</button>
    </ResultView>
  );
}

/** Renders the LogFormatter's light markup: **bold**, ||exact||percent||. */
function renderLine(line: string): ReactNode {
  const text = line.replace(/\|\|[^|]*\|\|([^|]*)\|\|/g, '$1');
  return text.split(/(\*\*[^*]+\*\*)/).map((part, i) =>
    part.startsWith('**') ? <strong key={i}>{part.slice(2, -2)}</strong> : part,
  );
}

function lineClass(line: string) {
  const foe = /opposing|^AI (sent|withdrew|won)/.test(line.trim());
  return `${line.startsWith('  ') ? 'log-detail' : 'log-main'} ${foe ? 'foe-line' : 'my-line'}`;
}

export function BattleLog({lines}: {lines: string[]}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [lines.length]);
  return (
    <section className="card log-card" id="battle-log" aria-label="Battle log">
      <h2 className="card-title">Battle log</h2>
      <div className="log" ref={ref}>
        {lines.map((line, i) => {
          const turn = line.match(/^== (Turn \d+) ==$/);
          if (turn) return <div key={i} className="log-turn">{turn[1]}</div>;
          return <div key={i} className={lineClass(line)}>{renderLine(line.trim())}</div>;
        })}
      </div>
    </section>
  );
}
