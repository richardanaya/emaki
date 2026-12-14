# AGENTS.md — Emaki Engine Scene & Asset Principles

Guidelines for building authentic **1992 Sierra SCI1.1 (*King's Quest VI*)** point-and-click adventure games on the **Emaki** engine (`src/engine/`), with all game content isolated in `public/games/<slug>/` (JSON + PNG + MP3) using **Nano Banana 3** and **Seed Audio 1.5** (`fal` MCP).

---

## 1. Visual Style & Art Direction

- **Target era**: Authentic **1992 MS-DOS 256-color VGA** (*King's Quest VI* / *Leisure Suit Larry 5–6*), **never** modern smooth HD digital painting or clean modern indie pixel art.
- **Render resolution**: Logical world coordinates are `320×200`; the canvas renders crisp **`640×400` (2× SVGA)** with `imageSmoothingEnabled = false` on the main canvas so pixel art, UI borders, and text stay razor-sharp.
- **No CRT scanlines by default**: Scanline overlays destroy text legibility at 640×400. Keep `CRT: OFF` by default (optional toggle only).
- **Protagonist & Tone**: Lord Hikaru is a **handsome, noble, dignified Japanese Heian aristocrat** inspired by *The Tale of Genji* — not a goofy Western cartoon. Puzzles revolve around genuine (and delightfully absurd) Heian courtship rituals: *waka* poetry tied to seasonal branches, *takimono* incense blending, *kasane-no-irome* seasonal robe-color etiquette, *kemari* courtly kickball, *kaiawase* painted clam shells, *koto*/flute serenades, and *kaimami* behind *sudare* blinds.

---

## 2. Nano Banana 3 Multi-Pass Scene Pipeline

**Never** rely on a single flat background image plus crude depth thresholds to slice foreground objects. Rainbow metric depth maps have soft transitions and cannot cleanly separate thin architectural elements (bridge railings, wooden pavilion pillars, willow branches) without slicing characters in half.

Instead, build every scene with this **5-step Nano Banana 3 pipeline**:

1. **Generate a clean UI-less, character-less backdrop (`google/nano-banana-3`)**:
   - Explicitly specify `NO UI bar, NO text, NO cursor, NO characters or people`, `aspect_ratio: "4:3"`, `resolution: "1K"`, `output_format: "png"`.
2. **Decompose major occluders (`google/nano-banana-3/layer-decomposition`)**:
   - Pass explicit `layers[]` descriptions with `thinking_level: "high"` and matching `aspect_ratio: "4:3"`.
   - Always request **Layer 0 = clean inpainted base background** with foreground railings, pillars, and occluding props removed, leaving unobstructed walkways, bridge planks, and veranda floors.
   - **Always visually inspect returned layer indices** — do not assume output order without viewing each PNG!
3. **Segment individual mid-ground & split occluders (`google/nano-banana-3/segment`, `placement: "original"`)**:
   - Extract any object the player can walk both *in front of* and *behind* (trees, stone lanterns, pillars) onto 1:1 aligned transparent RGBA PNGs.
   - For arched bridges or corridors, split the **back railing** and **front railing** into separate transparent PNGs so the player walks physically *inside* between them.
4. **Compute the walkable mask on the CLEAN inpainted base (`google/nano-banana-3/dense-perception`, `task: "instance_segmentation"`)**:
   - Run `instance_segmentation` on the **unobstructed inpainted `base_bg.png`** (never on the obstructed original!) so bridge decks and paths behind pillars/railings come out continuous without needing sloppy dilation.
   - Visually composite the walkmask at 50% opacity over the full scene to verify foot placement. Trim vertical arch side-beams if needed (leaving entrance ramps open), and manually bridge any 2–3px pinches behind tree trunks.
5. **Generate `metric_depth` & `surface_normals` (`google/nano-banana-3/dense-perception`)**:
   - Use **`metric_depth`** for **smooth 3D perspective sprite scaling**, **never** by sampling a single raw pixel (single-pixel lookups hit railing posts, tree trunks, or pond gaps and cause sudden shrink/grow flickering!). Always precompute a **spatially-smoothed neighborhood scale field** (median of walkable neighbor depths in a `±10px` radius, blended with monotonic `y` perspective, passed through a box blur, queried bilinearly, plus temporal scale easing each frame).
   - Use **`surface_normals`** for **post-composite dynamic lighting** (e.g. Twilight lantern glow + cursor light) applied over the composed world buffer so all layers and characters light seamlessly with zero seams.

---

## 3. Unified Sierra Priority Y-Sorting

Every scene object (decomposed occluders, NPCs, ground items, and the player) must be rendered in **one unified Y-sorted draw list** (`SortableRenderable[]`), sorted by ground-contact baseline `sortY` with a deterministic tie-breaker (`a.sortY - b.sortY || a.idx - b.idx`):

- Measure each transparent occluder's exact solid bounding box (`magick <file> -resize 320x200! -channel A -threshold 50% +channel -format "%@" info:`) to find its exact ground baseline `sortY`.
- Place seated/interior NPCs at a `sortY` strictly **less than** the front pillar/blind overlay's `sortY` (and verify their X position sits cleanly inside the bay, not behind an interior rear pillar!).
- Split multi-depth cutouts (like a single PNG containing both a mid-left lantern and bottom foreground rocks) by Y threshold when loading so each gets its true `sortY`.

---

## Auto-walk passages

Some routes must never be trusted to the walk grid: the cliff stairs, a gatehouse throat, any spot split by a narrow gap. Author them per scene as a **bidirectional passage**:

```json
"autoWalk": [
  {
    "id": "cliff_stairs",
    "a": { "x": 254, "y": 140 },
    "b": { "x": 262, "y": 82 },
    "radius": 22,
    "lane": [
      { "x": 262, "y": 132 },
      { "x": 278, "y": 112 },
      { "x": 292, "y": 94 },
      { "x": 288, "y": 87 }
    ]
  }
]
```

- `a` / `b` are the two mouths, `lane` is the authored route between them in **a → b order**. The same lane is walked backwards when the player travels the other way — never author two passages for one crossing.
- `radius` (default `20`) is how close a click must land to a mouth to use the passage; `onLane` (default `16`) is how close the player must stand to the lane to count as being on it.
- `Engine.walkTo` assembles the route as: smoothed BFS to the near mouth → the lane → smoothed BFS to the clicked point (`planPassageRoute` in `SceneMaps.ts`). Lane waypoints bypass the walk grid, so a lane may cross cells the mask cannot describe (stone treads, arch thresholds).
- A click on a mouth from the far side rides the lane; standing on the lane and clicking anywhere past a mouth rides it out toward that mouth (that is what makes "click the beach from the top of the stairs" work with one click).
- Keep `a` and `b` on the walkable mask so the BFS can reach them, and keep the lane on the visible treads / through the middle of the arch.
- `pendingAction` (hotspot verbs, scene exits) still fires only at the last waypoint, and the hourglass/LOADING indicator stays up for the whole passage because `pathQueue` is never empty while auto-walking.

**Path smoothing** (`SceneMaps.findPath`): A* over the 8-connected walk grid with a clearance toll (cells next to blocked ground cost extra, so routes avoid the surf line and rock edges), then a line-of-sight string-pull over walkable cells turns the 8-way staircase into 2–4 straight segments.

## 4. Sprites, Walk Cycles & Zero-Flicker Rendering

- **Every character, NPC, ground item, and HUD/inventory icon must be generated with Nano Banana 3 (`background: "transparent"`, `output_format: "png"`)** — never hand-drawn placeholder rectangles.
- **Walk Animation via Multi-Frame Horizontal Sprite Sheets (`google/nano-banana-3/edit`)**:
  - Do **not** generate independent walk frames in separate calls (models tend to produce near-identical poses).
  - Instead, generate a **single 4-frame horizontal sprite sheet** (`aspect_ratio: "21:9"`, `resolution: "2K"`, `thinking_level: "high"`, `background: "transparent"`) referencing the idle sprite, describing all 4 contrasting stride/passing poses side-by-side.
  - Slice with `magick` into compact `~256px`-tall PNGs and delete the giant raw sheet before deploying.
- **Eliminate sprite flickering**:
  - **Never** apply `ctx.rotate()` to pixelated sprites on a nearest-neighbor canvas — it causes harsh pixel shimmer.
  - Compute each sprite's horizontal pivot (`headCenterX`) from the **centroid of the top ~24% of opaque pixels (head/eboshi hat)** rather than `width / 2`, so swinging sleeves/legs never make the character's head jump horizontally across frames.
- **Ground items**: Keep world-placed items properly scaled (`14–16px` in 640×400 space) with a subtle dark contact shadow underneath so they feel physically seated on steps or gravel rather than floating.
- **Architectural Scale Calibration**: Always size characters against real Heian architectural anchors in the scene rather than eyeballing an arbitrary pixel height:
  - A standing Heian nobleman (`~170 cm` + `~22 cm` *tate-eboshi* hat) should stand slightly taller than a foreground stone lantern (*tōrō*), rise roughly **2× the height of a bridge handrail** (waist-to-chest railing), fit naturally through distant palace gates, and match veranda pillar proportions (~`108 px` base height at 640×400 with depth scaling `0.38..1.04`).
  - Seated NPCs (like a court lady in *seiza* on a tatami veranda) should be sized proportionally (`~60–65%` of a standing nobleman's height at that exact depth, excluding his *eboshi* hat).
- **Noble pacing**: Keep Lord Hikaru's walk speed stately and unhurried (`~28` logical px/sec, `~0.21s` per walk frame).

---

## 5. Retro Top Bar & Controls UX

- **Top Bar (`renderTopBar`)**:
  - Use a custom **5×7 pixel bitmap font (`src/engine/PixelFont.ts`)** for HUD text (`SCORE: 000 OF 500`) — browser `monospace` fonts blur and double-shadow on low-res canvases.
  - Pre-downsample high-res Nano Banana 3 icon PNGs smoothly onto crisp `28×28` offscreen canvases in `Sprites.ts` so they look detailed inside the 3D bevelled stone-grey Sierra buttons rather than jagged.
  - Keep HUD icons **culturally authentic to Heian Japan** (e.g. a white-*tabi* foot wearing a traditional two-toothed wooden *geta* sandal for **Walk**, a gilded cypress folding fan for **Flirt / Court**, a cloth drawstring pouch for **Bag**) — never generic Western boots or anachronistic symbols.
  - Frame the bar with double gold pixel trim and 4 gold corner squares matching Concept Art #2.
- **Mouse + Keyboard Parity**:
  - **Mouse**: Left-click ground walks via 1px-accurate BFS on the `320×200` `walkGrid`. Clicking a hotspot in default **Walk** mode walks to `hotspot.walkTo` and automatically executes its **default action** (**Talk** for `kind: 'person'`, **Look** for objects/items). Right-click cycles verbs.
  - **Keyboard (`WASD` / Arrows + `Space`)**:
    - Never restrict keyboard movement to raw axis-aligned checks — it will snag on curved bridges and winding paths.
    - Use **±75° angular fan steering** with a short lookahead, plus a **BFS lookahead fallback** (`14px` probe in the pressed direction) so holding `D` glides smoothly up and over arched bridges and holding `W` winds effortlessly around garden curves.
    - Pressing `Space` near a hotspot triggers **Talk** (person) or **Look** (object), with a clean `[SPACE] Talk/Look: ...` prompt pill at the bottom.
    - `1`–`3` select dialogue choices directly; `1`–`6` / `L,H,T,F,I` switch verbs/inventory; `Esc` closes modals.

---

## 6. Mandatory Visual Verification Before Every Deploy

Never deploy or report a scene change done based only on `npm run build`. Always visually validate in a real headless browser (`vite preview` + Chrome CDP or `agent-browser`) and inspect the PNG screenshots with `read`:

1. **Top Bar & Text Legibility**: Zoom-crop the top bar and dialogue box to confirm crisp icons, borders, and pixel text.
2. **Walkable Mask Alignment**: Inspect a 50%-opacity walkmask overlay on the composed scene.
3. **Bridge & Occluder Test**: Drive Hikaru onto bridges, behind trees, and beside lanterns — zoom-crop to confirm feet stay on walkable surfaces and railings/branches occlude cleanly.
4. **NPC Framing Test**: Zoom-crop every NPC to confirm they sit behind intended pillars/blinds without unintended rear structures slicing them.
5. **WASD + Click-to-Interact Test**: Actually dispatch `KeyD`/`KeyW` events and hotspot clicks in headless Chrome and verify smooth path crossing, real walk-frame changes, and automatic Talk/Look triggers.
6. **Lighting Test**: Toggle `Light: Twilight` and confirm seamless normal-mapped lighting across all composed layers.

**Run the two commands first, then look at the picture.**

```bash
npm run check   # broken references, dead flags, unwinnable content, walkTo off-mask
npm run qa      # headless Chrome: every room, screenshot + one real LOOK, console errors fail
```

`npm run qa` writes `qa/index.html` (a contact sheet of every room, plus an
`.interact.png` per room) and `qa/report.json`. Read the contact sheet with `read`
before you claim anything works. A warning you decide to live with should be said
out loud in your report; `npm run check:strict` makes warnings fail when you want
that to be enforced.

## 7. Authoring by eye, not by guesswork

- **Place rooms in the workbench** (`npm run author` →
  `/author/?game=<slug>&scene=<id>`): drag/resize hotspot rects, drop `walkTo`
  points, add `walkmaskTweaks.walkablePatches`, toggle the walkmask and layer
  overlays, then export the `scene.json`. Never hand-type a rect you have not seen
  land on the art.
- **Deep-link instead of clicking through menus**: `?game=`, `?scene=`, `?x=`, `?y=`,
  `?flags=`, `?items=`, `?debug=walkmask|depth|normals`, `?boot=0`.
- **Dialogue is a sequence.** `say` waits for the player, `walkTo` waits for the
  feet, `wait` holds a beat, `parallel` fires alongside. A whole exchange belongs in
  one action list; do not wire lines together with callbacks or chained flags.
- **People get topics, not a wall of text.** Give a `person` hotspot `speaker`,
  `portrait`, `topicPrompt` and a `topics[]` hub so the player can ask, re-ask and
  leave. Gate topics with `condition`; `once` defaults to true.
- **Give every room a voice.** `verbFallbacks.look/hand/talk` beat a single
  game-wide shrug; repeats rotate through the pool.
- **Cover the verbs the player will try.** `npm run check` prints LOOK/USE coverage
  per game — a hotspot with no `onLook` is the most common hole, and it is the
  difference between a world and a diorama.
