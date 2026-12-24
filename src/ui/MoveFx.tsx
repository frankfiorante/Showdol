'use client';

import {useEffect, useLayoutEffect, useRef} from 'react';
import type {TurnEvent} from '@/engine/view';
import {TYPE_COLORS, mix} from '@/ui/format';

type Side = 'me' | 'foe';

interface Mon {
  el: HTMLElement;
  x: number;
  y: number;
  size: number;
}

const LUNGE = 20;
const SIDESTEP = 14;
const DODGE = 34;

function star(points: number, outer: number, inner: number) {
  const corners = Array.from({length: points * 2}, (_, i) => {
    const r = i % 2 ? inner : outer;
    const angle = (Math.PI * i) / points - Math.PI / 2;
    return `${(r * Math.cos(angle)).toFixed(1)} ${(r * Math.sin(angle)).toFixed(1)}`;
  });
  return `M${corners.join('L')}Z`;
}

const BURST = star(9, 48, 21);
const BURST_CORE = star(9, 27, 11);
const SPARKLE = star(4, 48, 12);

export function MoveFx({group, playing}: {group: TurnEvent[] | null; playing: boolean}) {
  const layer = useRef<HTMLDivElement>(null);
  const running = useRef<Animation[]>([]);
  const lastMove = useRef<TurnEvent | null>(null);

  useLayoutEffect(() => {
    const fx = layer.current;
    if (!group || !fx) return;
    const [cue] = group;
    if (cue.kind === 'move') lastMove.current = cue;
    const move = lastMove.current;
    const anims = cue.kind === 'move' ? playMove(fx, cue, group)
      : move && (cue.hit ?? 0) >= 2 ? playLaterHit(fx, move) : [];
    running.current = [...running.current.filter(a => a.playState !== 'finished'), ...anims];
  }, [group]);

  useEffect(() => {
    if (playing) return;
    for (const a of running.current) a.cancel();
    running.current = [];
    lastMove.current = null;
    layer.current?.replaceChildren();
  }, [playing]);

  return <div className="move-fx" ref={layer} aria-hidden />;
}

function locate(layer: HTMLElement, side: Side | undefined): Mon | null {
  const stage = layer.parentElement;
  const el = side && stage?.querySelector<HTMLElement>(`[data-side="${side}"] > .tip-trigger`);
  const sprite = el?.querySelector<HTMLElement>('.sprite');
  const platform = el?.parentElement;
  if (!el || !sprite || !platform) return null;
  // Layout offsets ignore transforms, so a slide-in or lunge still under way can't throw the aim off.
  // Sprites stand on the bottom of a square canvas, so their middle sits a little low.
  const box = platform.getBoundingClientRect();
  const origin = layer.getBoundingClientRect();
  const size = sprite.offsetWidth;
  const x = box.left - origin.left + el.offsetLeft + el.offsetWidth / 2;
  const y = box.top - origin.top + el.offsetTop + size * 0.56;
  return {el, x, y, size};
}

function playMove(layer: HTMLElement, move: TurnEvent, group: TurnEvent[]): Animation[] {
  const user = !move.still ? locate(layer, move.side) : null;
  if (!user) return [];
  const aimed = !move.notarget && move.target && move.target !== move.side;
  const target = aimed ? locate(layer, move.target) : null;
  const has = (kind: TurnEvent['kind']) => group.some(e => e.kind === kind);
  const {outcome} = move;
  const color = TYPE_COLORS[move.type ?? ''] ?? TYPE_COLORS.Normal;
  const anims: Animation[] = [];

  if (move.category === 'Status') {
    if (!target && outcome === 'failed') return [];
    if (move.range === 'all') return wash(layer, user, locate(layer, move.side === 'me' ? 'foe' : 'me'), color);
    if (move.range === 'allySide' || move.range === 'allyTeam') return veil(layer, user, color);
    if (!target) return ring(layer, user, color);
    if (!outcome) anims.push(...(move.range === 'foeSide' ? scatter(layer, user, target, color) : sparkles(layer, target, color)));
  } else if (move.category === 'Physical') {
    anims.push(lunge(user, target ?? {...user, y: move.side === 'me' ? user.y - 1 : user.y + 1}));
  } else if (target) {
    anims.push(orb(layer, user, target, color));
  }
  if (!target) return anims;

  const impact = move.category === 'Physical' ? 130 : move.category === 'Special' ? 260 : 200;
  switch (outcome) {
    case 'missed':
      return [...anims, dodge(layer, user, target, impact), ...afterimage(layer, target, impact)];
    case 'immune':
      return [...anims, sidestep(user, target, impact)];
    case 'blocked':
      return [...anims, ...ring(layer, target, '#ffffff', impact, 'blocked')];
    case 'absorbed':
      return [...anims, ...ring(layer, target, color, impact)];
    case 'failed':
      return anims;
  }
  if (move.category !== 'Status') anims.push(burst(layer, target, color, has('resisted') ? 0.6 : 1, impact));
  if (has('crit')) anims.push(flash(layer, target, impact));
  if (has('supereffective')) anims.push(shake(layer.parentElement!, impact));
  return anims;
}

function playLaterHit(layer: HTMLElement, move: TurnEvent): Animation[] {
  const user = locate(layer, move.side);
  const target = locate(layer, move.target);
  if (!user || !target) return [];
  const color = TYPE_COLORS[move.type ?? ''] ?? TYPE_COLORS.Normal;
  const physical = move.category === 'Physical';
  const hit = burst(layer, target, color, 0.6, physical ? 60 : 0);
  return physical ? [lunge(user, target, 0.5), hit] : [hit];
}

function spawn(layer: HTMLElement, className: string, x: number, y: number, size: number, color: string) {
  const node = document.createElement('div');
  node.className = className;
  Object.assign(node.style, {left: `${x - size / 2}px`, top: `${y - size / 2}px`, width: `${size}px`, height: `${size}px`});
  node.style.setProperty('--c', color);
  node.style.setProperty('--c-fade', `${color}00`);
  node.style.setProperty('--c-dark', mix(color, '#000000', 0.55));
  node.style.setProperty('--c-light', mix(color, '#ffffff', 0.45));
  layer.append(node);
  return node;
}

function once(node: HTMLElement, keyframes: Keyframe[], options: KeyframeAnimationOptions) {
  const anim = node.animate(keyframes, {fill: 'both', ...options});
  anim.onfinish = () => node.remove();
  return anim;
}

function toward(from: Mon, to: Mon, distance: number) {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const length = Math.hypot(dx, dy) || 1;
  return {dx: (dx / length) * distance, dy: (dy / length) * distance};
}

function lunge(user: Mon, target: Mon, scale = 1) {
  const {dx, dy} = toward(user, target, LUNGE * scale);
  return user.el.animate(
    [{transform: 'none'}, {transform: `translate(${dx}px, ${dy}px)`, offset: 0.4}, {transform: 'none'}],
    {duration: 320 * scale, easing: 'ease-in-out'},
  );
}

function sidestep(user: Mon, target: Mon, delay: number) {
  const away = target.x >= user.x ? SIDESTEP : -SIDESTEP;
  return target.el.animate(
    [{transform: 'none'}, {transform: `translateX(${away}px)`, offset: 0.35}, {transform: `translateX(${away}px)`, offset: 0.6}, {transform: 'none'}],
    {duration: 300, delay, easing: 'ease-out'},
  );
}

function dodge(layer: HTMLElement, user: Mon, target: Mon, delay: number) {
  const preferred = target.x >= user.x ? DODGE : -DODGE;
  const landing = target.x + preferred + Math.sign(preferred) * target.size / 2;
  const away = landing < 0 || landing > layer.offsetWidth ? -preferred : preferred;
  const hop = `translate(${away}px, -8px)`;
  return target.el.animate([
    {transform: 'none', opacity: 1},
    {transform: hop, opacity: 0.45, offset: 0.2},
    {transform: `translate(${away}px, 0)`, opacity: 0.75, offset: 0.35},
    {transform: `translate(${away}px, 0)`, opacity: 1, offset: 0.7},
    {transform: 'none', opacity: 1},
  ], {duration: 560, delay, easing: 'ease-out'});
}

function afterimage(layer: HTMLElement, target: Mon, delay: number) {
  const sprite = target.el.querySelector<HTMLElement>('.sprite');
  if (!sprite) return [];
  const ghost = sprite.cloneNode(true) as HTMLElement;
  ghost.removeAttribute('id');
  Object.assign(ghost.style, {
    position: 'absolute', left: `${target.x - target.size / 2}px`, top: `${target.y - target.size * 0.56}px`,
    width: `${target.size}px`, height: `${target.size}px`, margin: '0', animation: 'none',
  });
  layer.append(ghost);
  return [once(ghost, [{opacity: 0.6}, {opacity: 0.35, offset: 0.4}, {opacity: 0}], {duration: 420, delay, easing: 'ease-out'})];
}

function orb(layer: HTMLElement, user: Mon, target: Mon, color: string) {
  const node = spawn(layer, 'fx-orb', user.x, user.y, Math.max(16, user.size * 0.26), color);
  return once(node, [
    {transform: 'scale(.4)', opacity: 0},
    {transform: 'scale(1)', opacity: 1, offset: 0.15},
    {transform: `translate(${target.x - user.x}px, ${target.y - user.y}px) scale(1)`, opacity: 1, offset: 0.92},
    {transform: `translate(${target.x - user.x}px, ${target.y - user.y}px) scale(.6)`, opacity: 0},
  ], {duration: 300, easing: 'ease-in'});
}

function burst(layer: HTMLElement, target: Mon, color: string, scale: number, delay: number) {
  const node = spawn(layer, 'fx-burst', target.x, target.y, target.size * 0.8 * scale, color);
  node.innerHTML = `<svg viewBox="-50 -50 100 100"><path d="${BURST}"/><path class="core" d="${BURST_CORE}"/></svg>`;
  return once(node, [
    {transform: 'scale(.3)', opacity: 0},
    {transform: 'scale(.9)', opacity: 1, offset: 0.25},
    {transform: 'scale(1.15)', opacity: 0},
  ], {duration: 280, delay, easing: 'ease-out'});
}

function flash(layer: HTMLElement, target: Mon, delay: number) {
  const node = spawn(layer, 'fx-flash', target.x, target.y, target.size * 1.3, '#ffffff');
  return once(node, [{opacity: 0}, {opacity: 0.95, offset: 0.3}, {opacity: 0}], {duration: 240, delay});
}

function shake(stage: HTMLElement, delay: number) {
  return stage.animate([
    {transform: 'none'}, {transform: 'translateX(-5px)'}, {transform: 'translateX(4px)'},
    {transform: 'translateX(-3px)'}, {transform: 'translateX(2px)'}, {transform: 'none'},
  ], {duration: 300, delay});
}

function ring(layer: HTMLElement, mon: Mon, color: string, after = 0, variant = '') {
  return [after, after + 140].map(delay => {
    const node = spawn(layer, `fx-ring ${variant}`, mon.x, mon.y, mon.size * 0.9, color);
    return once(node, [
      {transform: 'scale(.3)', opacity: 0},
      {transform: 'scale(.7)', opacity: 1, offset: 0.3},
      {transform: 'scale(1.25)', opacity: 0},
    ], {duration: 380, delay, easing: 'ease-out'});
  });
}

const SPARKLE_SPOTS = [[-0.28, -0.22], [0.26, -0.3], [-0.12, 0.18], [0.3, 0.12]];

function sparkles(layer: HTMLElement, target: Mon, color: string) {
  return SPARKLE_SPOTS.map(([fx, fy], i) => {
    const node = spawn(layer, 'fx-sparkle', target.x + fx * target.size, target.y + fy * target.size, target.size * 0.24, color);
    node.innerHTML = `<svg viewBox="-50 -50 100 100"><path d="${SPARKLE}"/></svg>`;
    return once(node, [
      {transform: 'translateY(-18px) scale(.4)', opacity: 0},
      {transform: 'translateY(0) scale(1)', opacity: 1, offset: 0.5},
      {transform: 'translateY(4px) scale(.6)', opacity: 0},
    ], {duration: 360, delay: 60 + i * 70, easing: 'ease-out'});
  });
}

function wash(layer: HTMLElement, user: Mon, other: Mon | null, color: string) {
  const {width, height} = layer.getBoundingClientRect();
  const reach = Math.max(...[[0, 0], [width, 0], [0, height], [width, height]].map(([x, y]) => Math.hypot(x - user.x, y - user.y)));
  const node = spawn(layer, 'fx-wash', user.x, user.y, reach * 2, color);
  const duration = 540;
  const anims = [once(node, [
    {transform: 'scale(.05)', opacity: 0},
    {transform: 'scale(.35)', opacity: 0.7, offset: 0.25},
    {transform: 'scale(1)', opacity: 0},
  ], {duration, easing: 'ease-out'}), ...ring(layer, user, color)];
  if (other) anims.push(...ring(layer, other, color, duration * 0.25 + (Math.hypot(other.x - user.x, other.y - user.y) / reach) * duration * 0.4));
  return anims;
}

function veil(layer: HTMLElement, user: Mon, color: string) {
  const feet = user.y + user.size * 0.36;
  const base = spawn(layer, 'fx-base', user.x, feet, user.size * 1.5, color);
  base.style.height = `${user.size * 0.36}px`;
  base.style.top = `${feet - user.size * 0.18}px`;
  const wall = spawn(layer, 'fx-veil', user.x, feet, user.size * 1.2, color);
  wall.style.height = `${user.size}px`;
  wall.style.top = `${feet - user.size}px`;
  return [
    once(base, [
      {transform: 'scaleX(.2)', opacity: 0},
      {transform: 'scaleX(1)', opacity: 1, offset: 0.35},
      {transform: 'scaleX(1.1)', opacity: 0},
    ], {duration: 500, easing: 'ease-out'}),
    once(wall, [
      {transform: 'scaleY(0)', opacity: 0},
      {transform: 'scaleY(1)', opacity: 0.6, offset: 0.45},
      {transform: 'scaleY(1)', opacity: 0},
    ], {duration: 460, delay: 40, easing: 'ease-out'}),
  ];
}

const SCATTER_SPOTS = [-0.34, 0.02, 0.3];

function scatter(layer: HTMLElement, user: Mon, target: Mon, color: string) {
  const size = Math.max(10, target.size * 0.13);
  const rise = Math.max(36, Math.abs(target.y - user.y) * 0.45);
  return SCATTER_SPOTS.map((spot, i) => {
    const node = spawn(layer, 'fx-pellet', user.x, user.y, size, color);
    const dx = target.x + spot * target.size - user.x;
    const dy = target.y + target.size * (0.36 + (i % 2) * 0.06) - user.y;
    const arc = [0, 0.25, 0.5, 0.75, 1].map(t => ({
      transform: `translate(${dx * t}px, ${dy * t - rise * 4 * t * (1 - t)}px)`, opacity: 1, offset: t * 0.75,
    }));
    return once(node, [
      ...arc,
      {transform: `translate(${dx}px, ${dy}px) scale(1.3, .7)`, opacity: 1, offset: 0.82},
      {transform: `translate(${dx}px, ${dy}px)`, opacity: 0},
    ], {duration: 560, delay: i * 90});
  });
}
