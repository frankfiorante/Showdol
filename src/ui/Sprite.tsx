'use client';

import {useEffect, useRef, useState, type CSSProperties} from 'react';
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
  /** Tera type once Terastallized: a crystal sheen, a glow and a Tera gem over its head. */
  tera?: string;
  /** Show the Substitute doll in its place while its Substitute is up. */
  substitute?: boolean;
  className?: string;
}

/**
 * A Pokémon sprite, or a monogram card when there's no sprite for it.
 * A form change (Cramorant-Gulping, Mimikyu-Busted) swaps the image in place.
 */
export function Sprite({species, size = 96, back, type, hp, fainted, enter, tera, substitute, className = ''}: Props) {
  const index = useSpriteIndex();
  // Per URL, so a form change with a working sprite recovers from an earlier broken one.
  const [brokenUrl, setBrokenUrl] = useState<string | null>(null);
  // Cleared when the slide-in ends: the hit flash swaps `animation`, and putting the
  // entrance class back afterwards would replay it.
  const [entering, setEntering] = useState(!!enter);
  const [hit, setHit] = useState(false);
  const lastHp = useRef(hp);

  useEffect(() => {
    if (hp !== undefined && lastHp.current !== undefined && hp < lastHp.current) {
      setHit(true);
      const t = setTimeout(() => setHit(false), 450);
      lastHp.current = hp;
      return () => clearTimeout(t);
    }
    lastHp.current = hp;
  }, [hp]);

  const enterClass = enter && entering ? `enter-${enter}` : '';
  const classes = `sprite ${back ? 'back' : ''} ${hit ? 'hit' : ''} ${fainted ? 'fainted' : ''} ${enterClass} ${className}`;
  const style = {width: size, height: size};
  const onAnimationEnd = (e: React.AnimationEvent) => {
    if (e.animationName.startsWith('enter-')) setEntering(false);
  };
  if (substitute) {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img src="/sprites/substitute.png" alt={`${species}'s substitute`} width={96} height={96}
        className={`${classes} substitute`} style={style} draggable={false} onAnimationEnd={onAnimationEnd} />
    );
  }
  if (!index) return <span className={classes} style={style} aria-hidden />;

  const url = spriteUrl(index, species);
  if (!url || brokenUrl === url) {
    const initials = species.replace(/[^A-Za-z ]/g, ' ').split(/\s+/).filter(Boolean).map(w => w[0]).join('').slice(0, 2);
    return (
      <span className={`${classes} monogram`} style={{...style, ...typeStyle(type ?? '')}}
        role="img" aria-label={species} onAnimationEnd={onAnimationEnd}>
        {initials || species.slice(0, 2)}
      </span>
    );
  }
  const img = (
    // Pixel art: plain <img> with nearest-neighbour scaling; next/image would smooth it.
    // eslint-disable-next-line @next/next/no-img-element
    <img src={url} alt={species} width={96} height={96} className={classes} style={style}
      draggable={false} onError={() => setBrokenUrl(url)} onAnimationEnd={onAnimationEnd} />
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

/** A faceted Tera jewel that floats over a Terastallized Pokémon's head. */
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
