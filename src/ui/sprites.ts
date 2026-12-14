'use client';

import {useSyncExternalStore} from 'react';

/** Species id (toID of the name) → sprite file id. Written by `pnpm sprites:fetch`. */
export type SpriteIndex = Record<string, string>;

let resolved: SpriteIndex | null = null;
const listeners = new Set<() => void>();

function subscribe(notify: () => void) {
  listeners.add(notify);
  return () => {
    listeners.delete(notify);
  };
}

if (typeof window !== 'undefined') {
  fetch('/sprites/gen5/index.json')
    .then(r => (r.ok ? (r.json() as Promise<SpriteIndex>) : {}))
    .catch(() => ({}))
    .then(index => {
      resolved = index;
      listeners.forEach(notify => notify());
    });
}

/** Same normalization as the sim's toID. */
export const toID = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, '');

export function useSpriteIndex(): SpriteIndex | null {
  return useSyncExternalStore(subscribe, () => resolved, () => null);
}

export function spriteUrl(index: SpriteIndex, species: string): string | null {
  const id = index[toID(species)];
  return id ? `/sprites/gen5/${id}.png` : null;
}
