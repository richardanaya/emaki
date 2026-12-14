# Emaki (絵巻)

**Emaki** is a reusable, JSON-driven **1992 Sierra SCI1.1-style VGA point-and-click adventure engine** built with TypeScript, HTML5 Canvas, and Vite.

Every game lives cleanly in its own self-contained folder under `public/games/<slug>/` (`game.json`, `scenes/*.json`, and `assets/`), with **zero game-specific logic in `src/`**.

## Included Games
- **`irogonomi`** (`/?game=irogonomi`, default) — *Irogonomi: The Four Seals of the Autumn Moon*, an 8-scene Heian-era Kyoto courtship adventure.
- **`owl-of-athena`** (`/?game=owl-of-athena`) — *Glaux: The Owl of Athena*, an 8-scene Classical Athens (438 BC) mystery adventure proving Emaki runs entirely different worlds purely via JSON + assets with zero engine changes.
- **`saltwind`** (`/?game=saltwind`) — *Saltwind: The Glass Rose*, a 3-scene King's Quest VI-style fairytale island adventure with talking-head dialogue, per-scene era-machine music, fatal mistakes and a restore/restart/quit death screen.

## Voice-overs
Dialogue lines are **real recorded speech**, not babble:

1. A **voice reference** is generated once per character with **Seed Audio 1.5** (`bytedance/seed-audio-1.5/text-to-audio`) — 12–24 s of clean speech, kept in `assets/voice/ref/`.
2. Every line is then generated with that reference passed in `audio_urls`, so the timbre stays identical across the whole script (`assets/voice/vNN_<speaker>.mp3`).
3. Scene JSON points at the clip: `{"type": "say", "speaker": "...", "text": "...", "audio": "assets/voice/v06_prince.mp3"}`.
4. At runtime the engine **preloads every line in the scene**, decodes it once, and plays it through a **WebAudio 1992 DAC chain**: high-pass 190 Hz → low-pass 4.9 kHz → AudioWorklet sample-and-hold decimation (~11 kHz) with ~5-bit quantization. It sounds like digitized speech off an era sound card while still being intelligible.
5. The talking-head mouth, the typewriter reveal (when text is on) and the "click to continue" arrow are all paced by the **real clip duration**. Clicking skips the rest of the line. If a clip is missing or fails to decode, the engine falls back to the synthesized era babble.

## King's Quest VI-style presentation
- **Talking heads at the top of the screen** speak every line. Printed dialogue text is **off by default** (`TEXT: OFF` in Options); lines only print when the player turns text on, or when no voice can be produced at all.
- **Per-scene background music** is generated live from the scene id (`musicSynth` in scene JSON) and is deliberately quiet.
- **Tools**: Walk / Use / Eye / Talk / `<Item>` / Inventory, hidden until the mouse approaches the top edge. Left-click acts with the selected tool, right-click cycles tools.
- **Walk cursor** in the scene is the boot/sandal icon; menus, cutscenes, dialogs and modals use an ordinary pointer arrow.
- **Inventory** has its own LOOK / USE / POINT / TALK / SCROLL / OK buttons.
- **Death** is possible: `{"type": "die", ...}` ends the game with a RESTORE / RESTART / QUIT screen.

## Quick Start
```bash
npm install
npm run dev
```

Launch a specific game with `?game=<slug>` (e.g. `http://localhost:5173/?game=irogonomi`).

## License
MIT — see [LICENSE](./LICENSE).
