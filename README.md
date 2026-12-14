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

## Scripted cutscenes (death plays, endings, vignettes)

Deaths and endings are **data**, not engine code. The engine ships one generic
cutscene interpreter; every beat is authored in scene JSON, so a new game needs
no TypeScript at all.

```json
{
  "type": "cutscene",
  "cutscene": {
    "sceneId": "shipwreck_shore",          // play on an existing room
    // "background": "assets/scenes/x.png",// …or on a one-off painted backdrop
    "letterbox": true,                     // cinema bars (default true)
    "skippable": true,                     // a click fast-forwards the play
    "hold": 0.9,                           // seconds to hold the last frame
    "actors": [
      { "id": "alex", "spriteId": "player", "x": 118, "y": 166, "height": 53, "facing": "left" },
      { "id": "wave", "spriteId": "fx_wave_0", "x": 150, "y": 206, "height": 96, "overlay": true, "hidden": true }
    ],
    "steps": [
      { "at": 0.3, "say": { "speaker": "Prince Alexander", "text": "...", "audio": "assets/voice/v26_prince.mp3" } },
      { "at": 0.5, "tween": [{ "actor": "alex", "x": 94, "y": 178, "duration": 1.7 }] },
      { "at": 2.1, "effects": [{ "type": "shake", "intensity": 3, "duration": 0.8 }],
        "tween": [{ "actor": "wave", "x": 148, "y": 196, "duration": 0.9, "ease": "in" }] },
      { "at": 3.0, "tween": [{ "actor": "alex", "alpha": 0, "hideAtEnd": true, "duration": 0.8 }] },
      { "at": 4.4, "effects": [{ "type": "fade", "direction": "out", "duration": 1.3 }] }
    ],
    "then": { "type": "die", "title": "SWEPT OUT TO SEA", "message": "..." }
  }
}
```

- **Actors** may be `"spriteId": "player"` (uses the manifest player sprite set, idle +
  walk frames + portrait), any registered sprite, optional `walkSprites`, `overlay`,
  `hidden`, `alpha`, `facing`, `height` (authored at scale 1.0 — the scene's depth
  field and cutscene camera scale it). Performers join the same Y-sorted draw list as
  the pillars and lanterns, so they occlude correctly.
- **Steps** fire at `at` seconds and can carry `say` (talking head + subtitle strip),
  `tween` (move along a straight line or an authored `lane`, fade, swap pose via
  `spriteId`, `hideAtEnd`), `effects`, and any ordinary `actions`.
- **Effects**: `fade`, `shake`, `flash`, `camera` (pan/zoom), `music`, `sound`.
- **`then`**: `die`, `victory` (with optional `crest` sprite and `showRose`) or `resume`
  (hand control back to the player). The death and victory plaques zoom into the
  frozen final frame, so an ending staged on a one-off backdrop stays on screen.

Plain `{"type": "die"}` / `{"type": "victory"}` still work without a cutscene.

## Optional per-game features

Two engine flourishes are opt-out per game manifest, because not every world wants
them:

```json
{
  "features": {
    "flirt": false,               // hide the Flirt tool and ignore onFlirt hooks
    "illuminatedInitials": false  // plain dialogue wrap, no parchment drop cap
  }
}
```

Both default to `true`, so existing games are unchanged.

## Chrome wording and voice pitches

The engine ships the classic Sierra chrome, and a game may rename any of it:

```json
{
  "ui": {
    "labels": { "newGame": "BEGIN PILGRIMAGE", "loadGame": "RESTORE", "loading": "ONE MOMENT..." },
    "voices": {
      "Narrator": { "pitch": 112 },
      "Princess Aurelia": { "pitch": 205 },
      "Captain of the Guard": { "pitch": 102 }
    }
  }
}
```

`labels` keys: `newGame`, `continueGame`, `loadGame`, `settings`, `quit`, `restart`,
`restore`, `save`, `close`, `optionsTitle`, `tabSettings`, `tabSaves`, `itemSlot`,
`loading`, `skipIntro`, `beginJourney`, `nextSlide`, `yes`, `no`. Unset keys keep
their defaults.

`voices` gives each speaking character a base pitch for the 1992 OPL2/Covox babble
used when a line has no recorded clip; unknown speakers get a stable pitch hashed
from their name. Keys are the `speaker` strings used in scenes, matched
case-insensitively.

## Startup screens (copyright → maker → menu intro)

`bootScreens` plays a `KQ6`-style sequence before the main menu: every plate fades
in, holds, fades out, and any click or key skips ahead (fast-fading picture and
music). The last plate usually waits for a click and shares the main menu artwork,
so the menu appears seamlessly out of it. Add `?boot=0` to the URL to skip the
sequence while iterating.

```json
{
  "audio": { "music": { "theme": "audio/theme.mp3" } },
  "bootScreens": [
    {
      "background": "assets/boot/copyright.png",
      "music": "theme",              // optional track, cross-faded between plates
      "fadeIn": 2.0, "hold": 3.0, "fadeOut": 1.0,
      "lines": [
        { "text": "EMAKI ADVENTURE ENGINE", "y": 22, "scale": 1, "color": "#c8be9e" },
        { "text": "SALTWIND ISLE", "y": 72, "scale": 3, "color": "#fce07a", "delay": 0.9 }
      ]
    },
    {
      "background": "assets/title_art.png",  // same plate as the menu
      "waitForClick": true,                   // stays until the player clicks
      "lines": [{ "text": "click to begin", "y": 372, "scale": 1, "backdrop": "rgba(6,8,14,0.72)", "delay": 1.0 }]
    }
  ]
}
```

Line fields: `x`, `y`, `scale`, `color`, `shadow`, `align`, `delay`, and an optional
`backdrop` scrim so text stays readable over busy artwork. `waitForClick`,
`skippable: false`, and `duration` give you full pacing control.

## Quitting with a quip

`quitPrompt` replaces the instant jump to the menu with a confirmation that plays a
recorded line — the `KQ6` "Taking off your adventurer's hat so soon?" moment. It is
drawn as the same stone-grey window as Options, with Yes / No buttons.

```json
{
  "quitPrompt": {
    "text": "Taking off your adventurer's hat so soon? Will you truly abandon your quest?",
    "audio": "assets/voice/quit.mp3",
    "yesLabel": "Yes",
    "noLabel": "No",
    "yesActions": [{ "type": "quitToTitle", "save": true }]
  }
}
```

Without a `quitPrompt`, quitting goes straight to the title screen as before.

## Actions are a sequence, not a fan-out

Every story beat is a list of actions, and a list **plays in order**: a `say` holds
the script until the player answers it, a `walkTo` holds it until the feet arrive,
a `wait` holds it for its seconds, and a `changeScene`/`cutscene` holds it until the
fade or the timeline is done. A new interaction (a click on the world, a new verb on
a hotspot) cancels the running script, which is what makes interruptions feel right.

```json
{
  "type": "if",
  "condition": { "notFlag": "met_the_keeper" },
  "then": [
    { "type": "setFlag", "key": "met_the_keeper", "value": true },
    { "type": "walkTo", "x": 148, "y": 162, "facing": "left" },
    { "type": "say", "speaker": "Keeper", "portrait": "pf_keeper",
      "text": "You are late, my lord.", "audio": "assets/voice/v04_keeper.mp3" },
    { "type": "wait", "seconds": 0.6 },
    { "type": "say", "speaker": "Lord Hikaru", "text": "The moon kept me." },
    // Runs alongside the rest of the list instead of blocking it:
    { "type": "parallel", "actions": [
      { "type": "playSound", "sound": "lantern" },
      { "type": "say", "speaker": "Narrator", "text": "A lantern gutters awake." }
    ] },
    { "type": "addScore", "points": 10, "onceFlag": "score_keeper" }
  ]
}
```

A line that a script is waiting on never expires by itself: it stays on screen with
its continue arrow until it is answered. Choices work the same way — the reply's
actions run *after* the line, inside the same script, so a whole exchange is one
readable list.

## Conversations: people with topics

A `kind: 'person'` hotspot can hold a conversation hub instead of one flat reply.
`onTalk` plays once as an introduction, then a menu of questions opens and stays
open, spending each question as it is asked (KQ6's "ask about…").

```json
{
  "id": "peddler",
  "name": "Island Peddler",
  "kind": "person",
  "speaker": "Island Peddler",
  "portrait": "pf_peddler",
  "topicPrompt": "Anything else you'd like to ask about, lad?",
  "topicsEnd": "Fair winds to you, lad.",
  "topics": [
    { "id": "rose", "label": "Ask about the Crystal Glass Rose", "actions": [
      { "type": "say", "speaker": "Island Peddler", "portrait": "pf_peddler",
        "text": "Blown mainland glass, thin as a bubble. A true signet would change my mind." }
    ] },
    { "id": "ring", "label": "Show him the royal ring",
      "condition": { "hasItem": "royal_ring" }, "actions": [ /* … */ ] }
  ]
}
```

- `once` defaults to `true`; a topic is asked once and disappears from the menu.
- `condition` gates a topic on flags or carried items.
- `askedLabel` renames a topic that stays on the menu (`once: false`).
- Each asked topic sets `topic_<hotspot>_<topic>` so the rest of the game can react.

## Room-specific shrugs

The generic `ui.defaultMessages` reply is the floor, not the ceiling: a scene can
give every verb a pool of its own lines, and repeats rotate through it.

```json
"verbFallbacks": {
  "look": ["The reeds have nothing to say.", "Water, reeds, and an old heron."],
  "hand": ["Cold river. Best left alone."]
}
```

## King's Quest VI-Grade Engine Capabilities

All of the classic SCI1.1 systems are declarative JSON — zero custom TypeScript per game:

- **Composed Music, Ambient Soundscapes & Voice Ducking**: Set `musicId` on a scene to crossfade a real composed track from `audio.music` (falling back to procedural `RetroSynth` when omitted), layer a looping `ambientAudio` soundscape (`audio.ambient`), and let the engine automatically duck music while voice clips play. Independent `MUS / VOX / SFX / AMB` volume steppers and `VOICE FLOW: AUTO/CLICK` live in Options.
- **4-Directional Movement & Depth-Scaled Speed**: Optional `idleUpSprite` / `idleDownSprite` / `walkUpSprites` / `walkDownSprites`, `footstepSound`, named `animations` (`{ "type": "playAnim", "anim": "knock" }`), and perspective-scaled walking velocity (`walkSpeedScaleByDepth`, default `true`).
- **Inventory Combining & Self-Interaction**: Define `ItemDef.onUseItem` to combine two items inside the inventory bag (`USE` item A → click item B), `ItemDef.onLook` for scripted inspection, and `player.onLook / onHand / onTalk / onUseItem` so players can examine or use items on the protagonist himself.
- **Close-Up Insets, Books & Fast-Travel Maps**: Define `manifest.insets` (`kind: "closeup" | "book" | "map"`) and open them with `{ "type": "openInset", "insetId": "..." }` (click outside or press `Esc` to dismiss).
- **Living Entities & Walk-Triggered Zones**: Entities support named animation `states` (`setEntityState`), smooth in-room movement (`moveEntity`), and `ambientEffects` (`koi`, `waterShimmer`, and `particles`: `petals`, `fireflies`, `snow`, `rain`, `embers`, `dust`). Scenes support `triggers` (walk-in rects and screen-edge exits), `onFirstEnter` / `onEnter` / `onRestore` lifecycles, and transitions (`fade`, `cut`, `iris`, `wipeLeft`, `wipeRight`).
- **Compound Conditions, Counters & Multi-Tier Replies**: `ConditionDef` supports `all`, `any`, `not`, `visited`/`notVisited`, and numeric comparisons (`varEq`, `varGt`, `varLte`, etc.) alongside `setVar`, `incVar`, `cycle`, `random`, and `shake`.
- **Talking-Head Polish & QoL**: Expression portraits (`expression: "smile"` → `<portrait>_smile`), periodic blinks (`<portrait>_blink`), hold `Tab` to peek hotspots, 12 paginated named save slots, a live **Dialogue Log** (`J` or Journal tab), and bounded LRU scene caching with background adjacent-room prefetching.

## Scene workbench

Placing hotspots by typing rects into JSON is guessing. The workbench shows the
room at 2× and edits the scene in memory:

```bash
npm run author
# → http://localhost:5173/author/?game=saltwind&scene=crown_courtyard
```

- drag / resize a hotspot (corners are handles), or `+ Add` a new one;
- `Set walk-to` drops the point the player walks to; `+ / − Walk patch` edits
  `walkmaskTweaks.walkablePatches`;
- `Walkmask` and `Layers` overlays check the mask and the occlusion;
- the footer exports the patched `scene.json` (or copies it) — the workbench never
  writes to disk;
- `Open in game ↗` jumps to the same room with `?game=&scene=&boot=0`.

Dev deep links work on any page: `?game=`, `?scene=`, `?x=`, `?y=`, `?flags=a,b`,
`?items=c`, `?debug=walkmask|depth|normals`, and `?boot=0` to skip the startup plates.

## Checking content, and seeing it

Scene JSON has no compiler behind it, so the repo ships one:

```bash
npm run check          # every game: broken refs, dead flags, unwinnable content
npm run check:strict   # warnings are failures too
npm run qa             # headless Chrome: every scene, screenshot + one real LOOK
npm run verify         # check && qa
```

`npm run check` validates the whole content graph: sprite/item/scene/sound/asset
references, `walkTo` points against the actual walkmask pixels, score totals versus
`maxScore`, flags that are read but never set (a branch that can never fire), items
that are required but never granted, unreachable scenes, and verb coverage per
hotspot (`LOOK 63% · USE 5%`).

`npm run qa` boots a real headless Chrome, deep-links into every room of every game,
walks to the first hotspot, LOOKs at it, and fails the run on any console error, any
failed asset or any interaction that produces no reply. It writes a contact sheet to
`qa/index.html` — the fastest way for a person *or a model* to see every room at once.

## Publishing the games (GitHub Pages serves the repo root)

```bash
npm run build          # publishes index.html, <slug>/ and assets/ to the repo root
```

The repository root **is** the site, because GitHub Pages is set to
*Deploy from a branch → `main` / `/`*:

```
index.html              default game (public/games/index.json → defaultGame)
irogonomi/index.html    one game, standalone
owl-of-athena/index.html
saltwind/index.html
assets/main-*.js        the engine bundle
public/games/**         game JSON, sprites, audio — never copied
```

`index.html`, `<slug>/` and `assets/` are generated build output (committed, since
Pages serves the branch): they come from `src/app.html` via
`scripts/build-pages.mjs`, which writes one page per game listed in
`public/games/index.json`. Game data is read from `public/` directly
(`./public/` from the root page, `../public/` from a game page), so the repository
holds each asset exactly once.

Every URL is relative, so the same tree works at
`https://you.github.io/emaki/`, at a custom domain, or from any static host.

Adding a game: drop it in `public/games/<slug>/`, add the slug to
`public/games/index.json`, run `npm run build`.

### Developing

```bash
npm run dev            # writes dev/index.html and serves http://localhost:5173/dev/
```

`npm run dev` never touches the published pages, so the repo root always holds a
deployable build. Vercel is configured to serve the same root.

## Quick Start
```bash
npm install
npm run dev
```

Launch a specific game with `?game=<slug>` (e.g. `http://localhost:5173/?game=irogonomi`).

## License
MIT — see [LICENSE](./LICENSE).
