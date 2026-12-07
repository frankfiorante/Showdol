import type {Battle, PRNG, PRNGSeed} from '@pkmn/sim';
import {chooseRandom, type BotRequest} from './random-bot';

/** `rng` is seeded per decision, so a decision gets the same randomness whether or not the page reloaded. */
export interface Opponent {
  choose(request: BotRequest, battle: Battle, rng: PRNG): string;
}

export const randomOpponent: Opponent = {
  choose: (req, _battle, rng) => chooseRandom(req, n => rng.random(n)),
};

// A sodium seed has 32 bytes of key and ours only use the first 16, so the decision number goes in the rest.
export function decisionSeed(seed: string, n: number): PRNGSeed {
  const hex = seed.split(',')[1].slice(0, 32).padEnd(32, '0');
  return `sodium,${hex}${n.toString(16).padStart(32, '0')}`;
}
