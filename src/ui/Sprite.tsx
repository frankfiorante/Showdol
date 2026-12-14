'use client';

import {useLayoutEffect, useRef, useState, type CSSProperties} from 'react';
import {TYPE_COLORS, mix, typeStyle} from './format';
import {spriteUrl, useSpriteIndex} from './sprites';

interface Props {
  species: string;
  /** Rendered size in CSS pixels (sprites are 96px pixel art). */
  size?: number;
  /** Mirror horizontally (the player's own Pokémon face the foe). */
  back?: boolean;
  /** Used for the fallback card's color. */
  type?: string;
  /** Current HP; a drop triggers a short hit flash. */
  hp?: number;
  fainted?: boolean;
  /** Slide in once when mounted (the caller keys it by Pokémon, so a switch-in remounts it). */
  enter?: 'foe' | 'me';
  /** Replacing a Pokémon that's being recalled: the slide-in waits for it and is quicker. */
  afterRecall?: boolean;
  tera?: string;
  substitute?: boolean;
  className?: string;
}

const REDUCED_MOTION = '(prefers-reduced-motion: reduce)';
const HIT_FLASH: Keyframe[] = [
  {opacity: 1}, {opacity: 0.2, offset: 0.2}, {opacity: 1, offset: 0.4}, {opacity: 0.2, offset: 0.6}, {opacity: 1, offset: 0.8}, {opacity: 1},
];

export function Sprite({species, size = 96, back, type, hp, fainted, enter, afterRecall, tera, substitute, className = ''}: Props) {
  const index = useSpriteIndex();
  // Per URL, so a form change with a working sprite recovers from an earlier broken one.
  const [brokenUrl, setBrokenUrl] = useState<string | null>(null);
  // Cleared when the slide-in ends, so the entrance class doesn't hold back a substitute's own animation.
  const [entering, setEntering] = useState(!!enter);
  const [recalling] = useState(afterRecall);
  const el = useRef<HTMLElement | null>(null);
  const setEl = (node: HTMLElement | null) => { el.current = node; };
  const lastHp = useRef(hp);
  const flash = useRef<Animation | null>(null);

  // The doll's HP isn't the Pokémon's. Web Animations ignore the CSS `animation: none` rules, hence the checks.
  useLayoutEffect(() => {
    const dropped = hp !== undefined && lastHp.current !== undefined && hp < lastHp.current;
    lastHp.current = hp;
    const node = el.current;
    if (!dropped || substitute || !node) return;
    if (window.matchMedia(REDUCED_MOTION).matches || node.closest('.battle.still')) return;
    flash.current?.cancel();
    flash.current = node.animate(HIT_FLASH, {duration: 450});
  }, [hp, substitute]);

  const enterClass = enter && entering ? `enter-${enter} ${recalling ? 'after-recall' : ''}` : '';
  const classes = `sprite ${back ? 'back' : ''} ${fainted ? 'fainted' : ''} ${enterClass} ${className}`;
  const style = {width: size, height: size};
  const onAnimationEnd = (e: React.AnimationEvent) => {
    if (e.animationName.startsWith('enter-')) setEntering(false);
  };
  if (substitute) {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img src="/sprites/substitute.png" alt={`${species}'s substitute`} width={96} height={96}
        className={`${classes} substitute`} style={style} draggable={false} onAnimationEnd={onAnimationEnd} ref={setEl} />
    );
  }
  if (!index) return <span className={classes} style={style} aria-hidden ref={setEl} />;

  const url = spriteUrl(index, species);
  if (!url || brokenUrl === url) {
    const initials = species.replace(/[^A-Za-z ]/g, ' ').split(/\s+/).filter(Boolean).map(w => w[0]).join('').slice(0, 2);
    return (
      <span className={`${classes} monogram`} style={{...style, ...typeStyle(type ?? '')}}
        role="img" aria-label={species} onAnimationEnd={onAnimationEnd} ref={setEl}>
        {initials || species.slice(0, 2)}
      </span>
    );
  }
  const img = (
    // Pixel art: plain <img> with nearest-neighbour scaling; next/image would smooth it.
    // eslint-disable-next-line @next/next/no-img-element
    <img src={url} alt={species} width={96} height={96} className={classes} style={style}
      draggable={false} onError={() => setBrokenUrl(url)} onAnimationEnd={onAnimationEnd} ref={setEl} />
  );
  if (!tera) return img;
  const color = TYPE_COLORS[tera] ?? TYPE_COLORS.Stellar;
  // Worked out here, not with CSS color-mix(), which Safari 15 doesn't support.
  const teraVars = {'--tera': color, '--tera-glow': `${color}bf`, '--tera-shine': mix(color, '#ffffff', 0.35)} as CSSProperties;
  return (
    <span className="tera-mon" style={teraVars}>
      {img}
      {/* The sprite's own silhouette, so the sheen only crosses the Pokémon. */}
      <span className={`tera-sheen ${back ? 'back' : ''}`} style={{maskImage: `url(${url})`, WebkitMaskImage: `url(${url})`}} aria-hidden />
      <TeraGem stellar={tera === 'Stellar'} />
    </span>
  );
}

function TeraGem({stellar}: {stellar: boolean}) {
  return (
    <svg className={`tera-gem ${stellar ? 'stellar' : ''}`} width="22" height="26" viewBox="0 0 22 26" aria-hidden>
      {stellar && (
        <defs>
          <linearGradient id="tera-stellar" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stopColor="#f87171" /><stop offset=".35" stopColor="#facc15" />
            <stop offset=".65" stopColor="#4ade80" /><stop offset="1" stopColor="#60a5fa" />
          </linearGradient>
        </defs>
      )}
      <path className="gem-body" d="M11 1l9 8-9 16L2 9z" />
      <path className="gem-light" d="M11 1L6.5 9H2zM11 1l4.5 8H11z" />
      <path className="gem-shade" d="M11 25l9-16h-4.5z" />
      <path className="gem-edge" d="M11 1l9 8-9 16L2 9zM2 9h18M6.5 9L11 25l4.5-16L11 1 6.5 9" />
    </svg>
  );
}
