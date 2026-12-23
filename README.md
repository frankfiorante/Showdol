<p align="center">
  <a href="https://showdol.com"><img src="app/opengraph-image.png" alt="Showdol: a bold S, blue on top and red below, split by a yellow lightning bolt. You vs. the AI. One Pokémon battle a day." width="600"></a>
</p>

<p align="center"><b>A daily Pokémon battle. You vs. the AI.</b><br><a href="https://showdol.com">Play today's battle at showdol.com</a> · <a href="https://discord.com/oauth2/authorize?client_id=1576779251632308234">Add to Discord</a></p>

Each day, everyone gets the same Gen 9 Random Battle team and faces the same AI team. Damage rolls, crits and misses are rolled separately for each player. Once you start, it counts: one try a day, with stats, streaks and spoiler-free share text. Win or lose, you can rematch with fresh luck, but only the first try counts. There's also a practice mode with fresh random teams every game.

You can also play in Discord: [add Showdol to your server](https://discord.com/oauth2/authorize?client_id=1576779251632308234) and type `/showdol` to open it as an Activity.

It runs entirely in the browser: no accounts and no connection to Pokémon Showdown's servers. The only server code is a small Cloudflare Worker that serves each day's puzzle once that day begins.

<table>
  <tr>
    <td align="center" width="25%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/home-dark.webp">
        <img src="docs/screenshots/home-light.webp" alt="Home screen: today's puzzle, your six Pokémon and the AI's hidden team" width="200">
      </picture>
      <br><sub>Today's matchup</sub>
    </td>
    <td align="center" width="25%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/battle-dark.webp">
        <img src="docs/screenshots/battle-light.webp" alt="Battle screen: both active Pokémon, the battle log, moves and your team" width="200">
      </picture>
      <br><sub>The battle</sub>
    </td>
    <td align="center" width="25%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/result-dark.webp">
        <img src="docs/screenshots/result-light.webp" alt="Result screen: the outcome, par and a share button" width="200">
      </picture>
      <br><sub>Result and share</sub>
    </td>
    <td align="center" width="25%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/stats-dark.webp">
        <img src="docs/screenshots/stats-light.webp" alt="Stats page: win and par streaks, rates and how each game finished" width="200">
      </picture>
      <br><sub>Stats and streaks</sub>
    </td>
  </tr>
</table>

## Run it locally

Requires Node 24 (see `.nvmrc`) and pnpm.

```sh
pnpm install
pnpm dev          # http://localhost:3000
```

## Docs

| | |
| --- | --- |
| [How it works](docs/architecture.md) | Puzzles, the AI, the battle worker, saves and resume, and the project layout |
| [Scripts](docs/scripts.md) | Every `pnpm` script: checks, puzzle generation, AI harnesses, generated assets |
| [Deploying](docs/deploying.md) | Cloudflare, GitHub Actions, the Discord command and the yearly puzzle refill |
| [Licensing and credits](docs/licensing.md) | Libraries, sprites and trademarks |
| [Build plan](docs/plan.md) | The original design and build phases |
| [Contributing](CONTRIBUTING.md) | Read before opening an issue or pull request |

## License

Showdol's code is MIT-licensed (see [LICENSE](LICENSE)). That doesn't cover the sprites or any Pokémon names, artwork or trademarks. Showdol is a non-commercial fan project. Pokémon and its names are trademarks of Nintendo, Game Freak and The Pokémon Company.
