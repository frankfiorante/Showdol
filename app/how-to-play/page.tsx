import type {Metadata} from 'next';
import Link from 'next/link';
import {Footer, PageHeader} from '@/ui/Nav';

export const metadata: Metadata = {
  title: 'How to play',
  description: 'How Showdol works: one Gen 9 Random Battle a day, the same teams for everyone, par, streaks and sharing.',
  alternates: {canonical: '/how-to-play'},
};

export default function HowToPlay() {
  return (
    <main className="wide-page">
      <PageHeader title="How to play" />

      <section className="prose">
        <h2>One battle a day</h2>
        <p>
          Every day there&apos;s a new Gen 9 Random Battle (singles). Everyone gets the same team of six and faces the
          same AI team. A new puzzle unlocks at midnight, your local time.
        </p>
        <p>
          You see your own team before you start. The opponent&apos;s team stays hidden until each Pokémon is sent
          out. The AI plays by the same rules: it learns your Pokémon as they appear, and works out their likely
          moves, item and ability from what they reveal and the sets Random Battle gives them.
        </p>
        <p>
          To see what the AI knows, tap one of your Pokémon. A red eye marks the moves, item and ability it has seen,
          and in your team a crossed-out eye marks the Pokémon it hasn&apos;t seen yet.
        </p>
      </section>

      <section className="prose">
        <h2>Your own luck</h2>
        <p>
          Damage rolls, critical hits, misses and side effects are rolled separately for every player, so the same
          moves won&apos;t play out the same way for your friends.
        </p>
        <p>
          Once you press Battle, your luck is fixed for the day. Reloading the page brings back the exact same battle,
          so a bad critical hit can&apos;t be undone. You can close the tab and come back later.
        </p>
        <p>
          Lost? You can rematch the same teams with new luck until midnight, as many times as it takes to win. Only
          your first battle counts toward your stats, streaks and share text.
        </p>
      </section>

      <section className="prose">
        <h2>Playing</h2>
        <ul>
          <li>Tap a move to attack, or one of your Pokémon to switch.</li>
          <li>Each battle you can Terastallize once: tap Tera, then pick a move.</li>
          <li>Hold or hover a move or a Pokémon to see its details.</li>
          <li>Move buttons show their damage multiplier against the opponent&apos;s types. Abilities aren&apos;t included.</li>
          <li>Forfeiting counts as a loss.</li>
          <li>
            If you don&apos;t finish a game, you can still finish it the next day before midnight. After that it
            counts as a loss.
          </li>
        </ul>
      </section>

      <section className="prose" id="par">
        <h2>Par</h2>
        <p>
          Before each puzzle goes live, the AI plays your team against the opponent&apos;s 100 times. Par is its
          typical win: the middle one when its wins are lined up best to worst.
        </p>
        <p>
          A result is better when more of your Pokémon are remaining. If two results have the same number remaining,
          the one with fewer turns is better. Beat par by doing better than the AI did, and keep a par streak going
          on the stats page.
        </p>
      </section>

      <section className="prose" id="home-screen">
        <h2>Play it like an app</h2>
        <p>
          Add Showdol to your phone&apos;s home screen and it opens full screen, like an app, one tap from
          tomorrow&apos;s puzzle.
        </p>
        <ul>
          <li>
            <strong>iPhone and iPad:</strong> in Safari, tap Share (under ··· on newer iPhones), then Add to Home
            Screen.
          </li>
          <li><strong>Android:</strong> in Chrome, open the ⋮ menu and tap Add to Home screen or Install app.</li>
        </ul>
        <p>
          On iPhone and iPad, the home screen app starts with its own empty stats. To bring yours along, copy a code
          under Move stats to another device on the <Link href="/stats">Stats</Link> page in Safari, then paste it in
          the same place in the app.
        </p>
      </section>

      <section className="prose">
        <h2>Practice</h2>
        <p>
          Want more battles? <Link href="/practice">Practice</Link> gives both sides brand-new random teams every
          game, as many times as you like. Practice games don&apos;t count toward your stats or streaks, and one
          unfinished practice game is saved so you can pick it back up later.
        </p>
      </section>

      <section className="prose">
        <h2>Sharing</h2>
        <pre className="share-example">{'Showdol #12 · W · Beat par ⭐\nYou: 5 Pokémon remaining, 22 turns\nPar: 3 Pokémon remaining, 30 turns\n🟩🟩⬛🟩🟩🟩'}</pre>
        <p>
          The squares are your six Pokémon in team order: 🟩 remaining at the end, ⬛ fainted. A loss shows how
          many Pokémon the AI had remaining, plus the day&apos;s par. The share never names a Pokémon, so it doesn&apos;t
          spoil the puzzle.
        </p>
        <p>Missing a day breaks your streak but doesn&apos;t count as a loss.</p>
      </section>
      <Footer />
    </main>
  );
}
