'use client';

import Link from 'next/link';
import {useEffect, useState} from 'react';
import {loadSave} from '@/game/storage';
import {encodeSave} from '@/game/transfer';

/** Chrome's install event. The inline script in app/layout.tsx keeps it, since it can fire before this loads. */
interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{outcome: 'accepted' | 'dismissed'}>;
}

declare global {
  interface Window {
    __installPrompt?: BeforeInstallPromptEvent | null;
  }
}

/**
 * How this browser adds sites to the home screen: Chrome's install prompt, the
 * iOS share sheet, an iOS in-app browser that can't (open Safari first), or no way
 * worth offering (desktop, already installed, the Discord activity).
 */
type Way = 'prompt' | 'ios' | 'ios-in-app' | null;

function detectWay(): Way {
  const nav = navigator as Navigator & {standalone?: boolean};
  if (nav.standalone || window.matchMedia('(display-mode: standalone)').matches) return null;
  if (location.hostname.endsWith('.discordsays.com')) return null;
  if (!window.matchMedia('(pointer: coarse)').matches) return null;
  const ua = navigator.userAgent;
  const ios = /iPhone|iPad|iPod/.test(ua) || (ua.includes('Macintosh') && navigator.maxTouchPoints > 1);
  // Safari and the other iOS browsers say "Safari/" in their user agent; in-app browsers (Instagram and the like) don't.
  if (ios) return /Safari\//.test(ua) ? 'ios' : 'ios-in-app';
  return window.__installPrompt ? 'prompt' : null;
}

/** After the day's game: offer to add Showdol to the home screen, for tomorrow's puzzle. */
export function InstallPrompt({onDismiss}: {onDismiss: () => void}) {
  const [way, setWay] = useState<Way>(null);
  const [steps, setSteps] = useState(false);

  useEffect(() => {
    const update = () => setWay(detectWay());
    update();
    const installed = () => {
      window.__installPrompt = null;
      update();
    };
    window.addEventListener('showdol:installable', update);
    window.addEventListener('appinstalled', installed);
    return () => {
      window.removeEventListener('showdol:installable', update);
      window.removeEventListener('appinstalled', installed);
    };
  }, []);

  if (!way) return null;

  async function install() {
    const e = window.__installPrompt;
    if (!e) return;
    // The event can only be used once.
    window.__installPrompt = null;
    await e.prompt();
    const {outcome} = await e.userChoice;
    if (outcome === 'accepted') onDismiss();
    else setWay(detectWay());
  }

  return (
    <section className="install" aria-label="Add Showdol to your home screen">
      <div className="install-head">
        <img src="/icon.svg" alt="" width={36} height={36} />
        <div className="install-text">
          <strong>Play tomorrow in one tap</strong>
          <span className="muted small">
            {way === 'ios-in-app' ? 'Open Showdol in Safari to add it to your home screen.' : 'Add Showdol to your home screen.'}
          </span>
        </div>
        {way === 'prompt' && <button onClick={install}>Install</button>}
        {way === 'ios' && (
          <button aria-expanded={steps} onClick={() => setSteps(s => !s)}>{steps ? 'Hide' : 'How'}</button>
        )}
        <button className="quiet install-close" aria-label="Don't show this again" onClick={onDismiss}>
          <svg width="14" height="14" viewBox="0 0 14 14" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden>
            <path d="M2 2l10 10M12 2L2 12" />
          </svg>
        </button>
      </div>
      {way === 'ios' && steps && <IosSteps />}
    </section>
  );
}

function ShareIcon() {
  return (
    <svg className="inline-icon" width="14" height="16" viewBox="0 0 14 18" fill="none" stroke="currentColor" strokeWidth="1.8"
      strokeLinecap="round" strokeLinejoin="round" role="img" aria-label="Share">
      <path d="M7 1v11M3.5 4.5L7 1l3.5 3.5M4.5 7.5H2v9.5h10V7.5H9.5" />
    </svg>
  );
}

/**
 * Safari's steps. A home screen app on iOS keeps its own storage, apart from
 * Safari's, so the stats code comes first.
 */
function IosSteps() {
  // Chrome, Firefox and Edge on iOS can add to the home screen too (iOS 16.4+), from their own Share button.
  const safari = !/CriOS|FxiOS|EdgiOS/.test(navigator.userAgent);
  const browser = safari ? 'Safari' : 'this browser';
  const [code, setCode] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [copied, setCopied] = useState<'yes' | 'no' | null>(null);

  // Made ahead of the tap: Safari only lets a tap copy if nothing is awaited first.
  useEffect(() => {
    encodeSave(loadSave()).then(setCode, () => setFailed(true));
  }, []);

  function copy() {
    if (!code) return;
    navigator.clipboard.writeText(code).then(() => setCopied('yes'), () => setCopied('no'));
  }

  return (
    <>
      <ol className="install-steps small">
        {code && (
          <li>
            Your stats stay in {browser}, so take them along: <button className="link" onClick={copy}>copy your stats code</button>
            {copied === 'yes' && <span className="muted"> (copied)</span>}
            {copied === 'no' && <span className="muted"> (couldn&apos;t copy; get it from <Link href="/stats">Stats</Link>)</span>}
          </li>
        )}
        <li>
          Tap Share <ShareIcon /> {safari ? <>in Safari&apos;s toolbar (under ··· on newer iPhones)</> : 'in this browser'}.
        </li>
        <li>Choose <strong>Add to Home Screen</strong>.</li>
        {code && (
          <li>Open Showdol from your home screen, go to Stats, then <strong>Move stats to another device</strong>, and paste the code.</li>
        )}
      </ol>
      {failed && <p className="install-note muted small">Your stats so far stay here in {browser}.</p>}
    </>
  );
}
