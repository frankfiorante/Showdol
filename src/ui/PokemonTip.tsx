'use client';

import type {ReactNode} from 'react';
import type {PlayerSetInfo} from '@/engine/puzzle';
import type {PokemonView} from '@/engine/view';
import {STATUS_LABELS, hpPercent, typeVars} from './format';
import {SeenIcon} from './Eye';
import {Tooltip, useTooltip} from './Tooltip';

const STAT_LABELS: [string, string][] = [['atk', 'Atk'], ['def', 'Def'], ['spa', 'SpA'], ['spd', 'SpD'], ['spe', 'Spe']];

function Badge({type}: {type: string}) {
  return <span className="type typed" style={typeVars(type)}>{type}</span>;
}

export function PokemonTip({p, foe}: {p: PokemonView; foe?: boolean}) {
  const pct = Math.ceil(hpPercent(p.hp, p.maxhp));
  return (
    <div className="tip">
      <div className="tip-head tip-band typed" style={typeVars(p.types[0])}>
        <strong>{p.species}</strong>
        <span className="muted"> L{p.level}</span>
        {foe && p.transformed && <span className="muted"> · {p.name} (transformed)</span>}
        {!foe && p.disguise && <span className="muted"> · disguised as {p.disguise}</span>}
      </div>
      <div className="tip-row">
        {p.types.map(t => <Badge key={t} type={t} />)}
        {p.terastallized ? <span className="chip tera">Terastallized</span> : p.teraType && <span className="small muted">Tera <Badge type={p.teraType} /></span>}
      </div>
      <div className="tip-row">
        <span>{p.fainted ? 'Fainted' : foe ? `HP ${pct}%` : `HP ${p.hp}/${p.maxhp} (${pct}%)`}</span>
        {p.status && !p.fainted && <span className={`status ${p.status}`}>{STATUS_LABELS[p.status] ?? p.status}</span>}
      </div>
      {foe ? <FoeDetails p={p} /> : <OwnDetails p={p} />}
    </div>
  );
}

function Line({label, children}: {label: string; children: ReactNode}) {
  return <div className="tip-line"><span className="tip-label">{label}</span> {children}</div>;
}

function OwnDetails({p}: {p: PokemonView}) {
  const seen = p.seenByFoe;
  return (
    <>
      <Line label="Ability:">{p.ability ?? '—'}{seen?.ability && <SeenIcon label="Seen by the foe" />}</Line>
      <Line label="Item:">{p.item ?? p.lostItem ?? 'None'}{seen?.item && <SeenIcon label="Seen by the foe" />}</Line>
      {p.stats && <StatList stats={p.stats} modified={p.modifiedStats} />}
      <MoveList p={p} seen={seen?.moves.length ? seen.moves : undefined} />
      {seen !== undefined && <SeenNote p={p} />}
    </>
  );
}

function SeenNote({p}: {p: PokemonView}) {
  const seen = p.seenByFoe;
  if (!seen) return <p className="tip-note">The foe hasn&apos;t seen {p.species} yet.</p>;
  if (!seen.ability && !seen.item && !seen.moves.length) {
    return <p className="tip-note">The foe hasn&apos;t seen its ability, item or moves yet.</p>;
  }
  return <p className="tip-note"><SeenIcon /> Seen by the foe</p>;
}

function StatList({stats, modified = {}}: {stats: Record<string, number>; modified?: PokemonView['modifiedStats']}) {
  const changed = STAT_LABELS.filter(([key]) => modified[key]);
  return (
    <>
      <div className="tip-stats">
        {STAT_LABELS.map(([key, label]) => {
          const base = stats[key];
          const shown = modified[key]?.value ?? base;
          return <span key={key} className={shown > base ? 'up' : shown < base ? 'down' : ''}>{label} {shown}</span>;
        })}
      </div>
      {changed.length > 0 && (
        <div className="small muted">
          {changed.map(([key, label]) => `${label}: ${modified[key]!.modifiers.join(', ')}`).join(' · ')}
        </div>
      )}
    </>
  );
}

function FoeDetails({p}: {p: PokemonView}) {
  const s = p.speed;
  const range = (min: number, max: number) => (min === max ? `${min}` : `${min} to ${max}`);
  return (
    <>
      {p.ability ? (
        <Line label="Ability:">{p.ability}</Line>
      ) : p.possibleAbilities?.length ? (
        <Line label={p.possibleAbilities.length === 1 ? 'Possible ability:' : 'Possible abilities:'}>{p.possibleAbilities.join(', ')}</Line>
      ) : null}
      <Line label="Item:">{p.item ?? p.lostItem ?? <span className="muted">unknown</span>}</Line>
      {s && (
        <Line label="Spe">
          {range(s.min, s.max)} <span className="muted small">(before items/abilities/modifiers)</span>
          {s.modifiedMin !== undefined && (
            <div className="small">→ {range(s.modifiedMin, s.modifiedMax!)} with {s.modifiers.join(', ')}</div>
          )}
          {s.modifiedMin === undefined && s.modifiers.length > 0 && <div className="small muted">{s.modifiers.join(', ')}</div>}
          {s.ifAbility && <div className="small">→ up to {s.ifAbility.max} if it has {s.ifAbility.abilities.join(' or ')}</div>}
        </Line>
      )}
      {p.moveDetails?.length ? <MoveList p={p} title="Revealed moves" /> : <p className="small muted tip-line">No moves revealed yet</p>}
    </>
  );
}

function MoveList({p, title, seen}: {p: PokemonView; title?: string; seen?: string[]}) {
  if (!p.moveDetails?.length) return null;
  return (
    <div className="tip-moves">
      {title && <div className="tip-label">{title}</div>}
      <ul>
        {p.moveDetails.map(m => (
          <li key={m.name}>
            <Badge type={m.type} /> <span>{m.name}</span>
            {m.maxpp ? <span className="muted small pp">{m.pp}/{m.maxpp}</span> : null}
            {seen && (seen.includes(m.name) ? <SeenIcon label="Seen by the foe" /> : <span className="eye" />)}
          </li>
        ))}
      </ul>
    </div>
  );
}

export function viewFromSet(set: PlayerSetInfo, teamIndex: number): PokemonView {
  return {
    teamIndex,
    name: set.species,
    species: set.species,
    level: set.level,
    types: set.types,
    hp: set.maxhp,
    maxhp: set.maxhp,
    fainted: false,
    active: false,
    boosts: {},
    volatiles: [],
    item: set.item,
    ability: set.ability,
    moves: set.moves.map(m => m.name),
    teraType: set.teraType,
    stats: set.stats,
    moveDetails: set.moves.map(m => ({name: m.name, type: m.type, pp: m.pp, maxpp: m.pp})),
  };
}

export function WithPokemonTip({p, foe, tapToggle, children, className, as = 'span', ...rest}: {
  p: PokemonView;
  foe?: boolean;
  tapToggle?: boolean;
  children: ReactNode;
  className?: string;
  as?: 'span' | 'div';
} & React.HTMLAttributes<HTMLElement>) {
  const {triggerProps, ...tip} = useTooltip({tapToggle});
  const Tag = as;
  return (
    <>
      <Tag {...rest} {...triggerProps} className={`tip-trigger ${className ?? ''}`}>
        {children}
      </Tag>
      <Tooltip {...tip}><PokemonTip p={p} foe={foe} /></Tooltip>
    </>
  );
}
