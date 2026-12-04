import type {Metadata, Viewport} from 'next';
import Script from 'next/script';
// Self-hosted fonts (see /credits): nothing is requested from a font service.
import '@fontsource-variable/figtree';
import '@fontsource-variable/bricolage-grotesque/wght.css';
import './globals.css';
import {DiscordActivity} from '@/ui/DiscordActivity';

const title = 'Showdol: Daily Pokémon Random Battle vs. AI';
const description = 'A free daily Pokémon Random Battle in your browser. Everyone gets the same team against the same AI. One battle a day.';

// Icons and the link preview image come from the files in app/ (see scripts/gen-icons.ts).
export const metadata: Metadata = {
  metadataBase: new URL('https://showdol.com'),
  // Subpages set a short title, like "Practice · Showdol".
  title: {default: title, template: '%s · Showdol'},
  description,
  openGraph: {title, description, url: '/', siteName: 'Showdol', type: 'website'},
  twitter: {card: 'summary_large_image', title, description},
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  // The browser's own bars match the page (--bg in globals.css).
  themeColor: [
    {media: '(prefers-color-scheme: light)', color: '#f7f4ee'},
    {media: '(prefers-color-scheme: dark)', color: '#17171c'},
  ],
};

const installCapture = `addEventListener('beforeinstallprompt',function(e){e.preventDefault();window.__installPrompt=e;dispatchEvent(new Event('showdol:installable'))})`;

export default function RootLayout({children}: {children: React.ReactNode}) {
  return (
    <html lang="en">
      <head>
        {/* Chrome's install event can fire before the app loads; keep it for the home screen prompt (src/ui/InstallPrompt.tsx). */}
        <script dangerouslySetInnerHTML={{__html: installCapture}} />
      </head>
      <body>
        {children}
        <DiscordActivity />
      </body>
      {/* Cloudflare Web Analytics: counts real browser visits (bots that don't run JS aren't counted). */}
      <Script
        src="https://static.cloudflareinsights.com/beacon.min.js"
        data-cf-beacon='{"token": "b5605814a9bb43ffb8ffe6edf0f69e42"}'
      />
    </html>
  );
}
