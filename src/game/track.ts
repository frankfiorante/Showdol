import type {BattleResult} from '@/engine/view';
import {EVENTS_PATH, type GameEvent, type GameOutcome, type Platform} from '@/game/events';
import {parVerdict, type Par} from '@/game/par';

type Fields = Omit<GameEvent, 'platform' | 'game'>;

function platform(): Platform {
  if (location.hostname.endsWith('.discordsays.com')) return 'discord';
  const nav = navigator as Navigator & {standalone?: boolean};
  return nav.standalone || window.matchMedia('(display-mode: standalone)').matches ? 'app' : 'web';
}

async function gameId(battleSeed: string) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(battleSeed));
  return Array.from(new Uint8Array(digest).slice(0, 8), b => b.toString(16).padStart(2, '0')).join('');
}

/** Fire and forget: counting must never get in the way of playing. */
export function track(battleSeed: string, fields: Fields) {
  if (process.env.NODE_ENV !== 'production') return;
  gameId(battleSeed)
    .then(game => {
      const event: GameEvent = {...fields, platform: platform(), game};
      navigator.sendBeacon(EVENTS_PATH, JSON.stringify(event));
    })
    .catch(() => {});
}

export function outcomeOf(result: BattleResult): GameOutcome {
  if (result.winner === 'player') return 'won';
  return result.forfeited ? 'forfeit' : 'lost';
}

export function finishFields(result: BattleResult, par?: Par): Pick<GameEvent, 'outcome' | 'turns' | 'left' | 'par'> {
  const left = result.myFainted.filter(f => !f).length;
  const won = result.winner === 'player';
  return {
    outcome: outcomeOf(result),
    turns: result.turns,
    left,
    ...(won && par && {par: parVerdict({left, turns: result.turns}, par)}),
  };
}
