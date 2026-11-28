import type {ReactNode} from 'react';
import {parVerdict, type Par, type ParVerdict} from '@/game/par';
import {Bolt} from './Bolt';
import {shortPar} from './format';
import {Sprite} from './Sprite';

// The share text keeps its star (VERDICT_LABEL); on screen the words are enough.
const VERDICT: Record<ParVerdict, string> = {beat: 'Beat par', matched: 'Matched par', missed: 'Missed par'};

const turnsText = (n: number) => `${n} ${n === 1 ? 'turn' : 'turns'}`;

interface Props {
  outcome: 'won' | 'lost' | 'tie';
  /** Overrides "You won" / "You lost". */
  title?: string;
  /** Small line above the title, e.g. "Puzzle #4". */
  label?: string;
  turns?: number;
  myFainted?: boolean[];
  aiRemaining?: number;
  forfeited?: boolean;
  aiTeam?: string[];
  aiSeen?: boolean[];
  par?: Par;
  /** Buttons, shown above the opponent's team. */
  children?: ReactNode;
}

/** How a game ended: the headline, you against par, your team and the AI's. */
export function ResultView({outcome, title, label, turns, myFainted, aiRemaining, forfeited, aiTeam, aiSeen, par, children}: Props) {
  const won = outcome === 'won';
  // After a loss, Pokémon never sent out stay hidden. Older records without aiSeen show everything.
  const hidden = (i: number) => !won && aiSeen !== undefined && !aiSeen[i];
  const left = myFainted ? myFainted.filter(f => !f).length : undefined;
  const mine = left !== undefined && turns !== undefined ? {left, turns} : undefined;
  const verdict = won && par && mine ? parVerdict(mine, par) : undefined;
  const summary = [
    turns !== undefined && turnsText(turns),
    !won && (forfeited ? 'forfeit' : aiRemaining !== undefined && `the AI had ${aiRemaining} left`),
  ].filter(Boolean).join(' · ');
  const color = outcome === 'won' ? 'var(--you)' : outcome === 'lost' ? 'var(--foe)' : '#4a4955';
  return (
    <section className="result-view">
      <div className={`result-banner ${outcome}`}>
        {label && <p>{label}</p>}
        <h2>{title ?? (outcome === 'won' ? 'You won' : outcome === 'lost' ? 'You lost' : 'Tie')}</h2>
        {verdict ? <p className="verdict">{VERDICT[verdict]}</p> : summary && <p>{summary}</p>}
      </div>
      <Bolt top={color} />
      <div className="result-body">
        {verdict && mine && par ? (
          <dl className="par-compare">
            <Score label="You" result={mine} />
            <Score label="Par" result={par} />
          </dl>
        ) : (
          par && <p className="muted small">Par was {shortPar(par)}</p>
        )}
        {myFainted && (
          <div className="squares" role="img" aria-label={`${left} of 6 of your Pokémon remaining`}>
            {myFainted.map((f, i) => <span key={i} className={f ? 'down' : ''} />)}
          </div>
        )}
        {children && <div className="result-actions">{children}</div>}
        {aiTeam && (
          <div className="ai-team">
            <h3>The AI&apos;s team</h3>
            <ul>
              {aiTeam.map((s, i) => hidden(i) ? (
                <li key={s} style={{opacity: 0.6}}>
                  <span className="unseen" aria-hidden>?</span>
                  <span className="name">Not seen</span>
                </li>
              ) : (
                <li key={s}>
                  <Sprite species={s} size={48} />
                  <span className="name">{s}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </section>
  );
}

function Score({label, result}: {label: string; result: Par}) {
  return (
    <div>
      <dt>{label}</dt>
      <dd className="big">{result.left} left</dd>
      <dd>{turnsText(result.turns)}</dd>
    </div>
  );
}
