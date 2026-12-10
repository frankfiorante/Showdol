import type {Metadata} from 'next';
import {Footer, PageHeader} from '@/ui/Nav';

export const metadata: Metadata = {
  title: 'Credits',
  description: 'The open-source projects, sprites and licenses behind Showdol, a free, non-commercial Pokémon fan project.',
  alternates: {canonical: '/credits'},
};

export default function Credits() {
  return (
    <main className="wide-page">
      <PageHeader title="Credits" />

      <section className="prose">
        <h2>Pokémon</h2>
        <p>
          Showdol is a free, non-commercial fan project with no affiliation with or endorsement from Nintendo,
          Creatures Inc., GAME FREAK Inc. or The Pokémon Company. Pokémon, the Pokémon names and all Pokémon artwork
          are © and ™ Nintendo, Creatures Inc., GAME FREAK Inc. and The Pokémon Company.
        </p>
      </section>

      <section className="prose">
        <h2>Sprites</h2>
        <p>
          Pokémon sprites are the Black/White-style sprites used by{' '}
          <a href="https://pokemonshowdown.com" rel="noopener noreferrer">Pokémon Showdown</a>. Sprites for Pokémon
          introduced after Generation 5 were drawn by the{' '}
          <a href="https://www.smogon.com/forums/threads/smogon-sprite-project.3647722/" rel="noopener noreferrer">
            Smogon Sprite Project
          </a>{' '}
          and its artists, who allow non-profit use with credit. Thank you to every contributor.
        </p>
      </section>

      <section className="prose">
        <h2>Battle engine and data</h2>
        <ul>
          <li>
            Battle simulation: <a href="https://github.com/pkmn/ps" rel="noopener noreferrer">@pkmn/sim</a>, an
            extraction of the Pokémon Showdown simulator by Guangcong Luo and contributors (MIT).
          </li>
          <li>Random Battle teams: @pkmn/randoms (MIT). Battle state and log text: @pkmn/client, @pkmn/protocol, @pkmn/view (MIT).</li>
          <li>
            Damage calculation: <a href="https://github.com/smogon/damage-calc" rel="noopener noreferrer">@smogon/calc</a> (MIT).
          </li>
        </ul>
        <p>
          Built with Next.js and React (MIT). Full license texts for all open-source code in Showdol:{' '}
          <a href="/third-party-licenses.txt">third-party licenses</a>.
        </p>
      </section>

      <section className="prose">
        <h2>Fonts</h2>
        <p>
          <a href="https://github.com/erikdkennedy/figtree" rel="noopener noreferrer">Figtree</a> and{' '}
          <a href="https://github.com/ateliertriay/bricolage" rel="noopener noreferrer">Bricolage Grotesque</a>, both
          under the SIL Open Font License and served from this site.
        </p>
      </section>

      <section className="prose" id="privacy">
        <h2>Privacy</h2>
        <p>
          Showdol has no accounts and sets no cookies. Your games and stats are saved only in your browser&apos;s
          local storage. When a battle starts or ends, we count it anonymously (daily, rematch or practice, the
          result, turns and Pokémon left) with no identifier that links it to you or your other games. We use
          Cloudflare Web Analytics, which counts page views without cookies or tracking you across sites. The site is hosted on Cloudflare, which processes basic request data
          such as IP addresses to serve it. See{' '}
          <a href="https://www.cloudflare.com/privacypolicy/" rel="noopener noreferrer">Cloudflare&apos;s privacy policy</a>.
        </p>
      </section>
      <Footer />
    </main>
  );
}
