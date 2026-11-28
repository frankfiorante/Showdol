import Link from 'next/link';

/** Site header: the name (home), stats and how to play. `mode` adds the Daily / Practice switch. */
export function Nav({mode}: {mode?: 'daily' | 'practice'}) {
  return (
    <>
      <header className="nav">
        <Link href="/" className="nav-title">
          {/* app/icon.svg, which Next serves at /icon.svg */}
          <img src="/icon.svg" alt="" width={30} height={30} />
          Showdol
        </Link>
        <nav className="nav-icons" aria-label="Main">
          <Link href="/stats" className="icon-btn" aria-label="Stats">
            <svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden>
              <path d="M4 16v-5M10 16V4M16 16V8" />
            </svg>
          </Link>
          <Link href="/how-to-play" className="icon-btn" aria-label="How to play">
            <svg width="22" height="22" viewBox="0 0 22 22" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              <circle cx="11" cy="11" r="9" />
              <path d="M8.6 8.6a2.5 2.5 0 1 1 3.5 2.3c-.7.3-1.1.8-1.1 1.6M11 15.6v.1" />
            </svg>
          </Link>
        </nav>
      </header>
      {mode && (
        <nav className="mode-switch" aria-label="Mode">
          <Link href="/" aria-current={mode === 'daily' ? 'page' : undefined}>Daily</Link>
          <Link href="/practice" aria-current={mode === 'practice' ? 'page' : undefined}>Practice</Link>
        </nav>
      )}
    </>
  );
}

export function ChevronLeft() {
  return (
    <svg width="20" height="20" viewBox="0 0 22 22" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M13 4L6 11l7 7" />
    </svg>
  );
}

/** Header of the secondary pages: back home, and the page's title. */
export function PageHeader({title, children}: {title: string; children?: React.ReactNode}) {
  return (
    <header className="page-head">
      <Link href="/" className="icon-btn" aria-label="Back to the daily battle"><ChevronLeft /></Link>
      <h1>{title}</h1>
      {children}
    </header>
  );
}

export function Footer() {
  return (
    <footer className="site-footer small muted">
      <Link href="/credits">Credits</Link>
      <span aria-hidden="true"> · </span>
      <a href="https://github.com/frankfiorante/Showdol" target="_blank" rel="noopener noreferrer">GitHub</a>
    </footer>
  );
}
