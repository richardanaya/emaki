# Emaki (絵巻)

**Emaki** is a reusable, JSON-driven **1992 Sierra SCI1.1-style VGA point-and-click adventure engine** built with TypeScript, HTML5 Canvas, and Vite.

Every game lives cleanly in its own self-contained folder under `public/games/<slug>/` (`game.json`, `scenes/*.json`, and `assets/`), with **zero game-specific logic in `src/`**.

## Included Games
- **`irogonomi`** (`/?game=irogonomi`, default) — *Irogonomi: The Four Seals of the Autumn Moon*, an 8-scene Heian-era Kyoto courtship adventure.
- **`owl-of-athena`** (`/?game=owl-of-athena`) — *Glaux: The Owl of Athena*, an 8-scene Classical Athens (438 BC) mystery adventure proving Emaki runs entirely different worlds purely via JSON + assets with zero engine changes.

## Quick Start
```bash
npm install
npm run dev
```

Launch a specific game with `?game=<slug>` (e.g. `http://localhost:5173/?game=irogonomi`).

## License
MIT — see [LICENSE](./LICENSE).
