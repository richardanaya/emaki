#!/usr/bin/env node
/**
 * `npm run check` — the content compiler.
 *
 * Every scene is a hand- (or model-) written JSON document with references into a
 * manifest with no compiler behind them, so a typo used to be invisible until a
 * playtester walked into that room. This validates the whole content graph:
 *
 *   errors   broken references, unreachable content, unplayable geometry
 *   warnings coverage holes, dead flags, score mismatches
 *
 * Exit code 1 means the game is broken. Use --json for machine output.
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inflateSync } from 'node:zlib';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const GAMES_DIR = join(ROOT, "public", "games");
const COLOR = process.stdout.isTTY && !process.env.NO_COLOR;
const paint = (code, s) => (COLOR ? `\u001b[${code}m${s}\u001b[0m` : s);
const red = (s) => paint("31", s);
const yellow = (s) => paint("33", s);
const green = (s) => paint("32", s);
const dim = (s) => paint("2", s);
const bold = (s) => paint("1", s);

const args = process.argv.slice(2);
const onlyGame = args.find((a) => a.startsWith("--game="))?.split("=")[1];
const asJson = args.includes("--json");
const strict = args.includes("--strict");

/* ------------------------------------------------------------------ PNG read */

/** Minimal 8-bit PNG reader (enough for walkmasks: grey, RGB, palette, RGBA). */
function readPng(file) {
  const buf = readFileSync(file);
  if (buf.readUInt32BE(0) !== 0x89504e47) throw new Error("not a png");
  let pos = 8;
  let width = 0,
    height = 0,
    depth = 8,
    colorType = 6,
    interlace = 0;
  let palette = null;
  let trns = null;
  const idat = [];
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString("ascii", pos + 4, pos + 8);
    const data = buf.subarray(pos + 8, pos + 8 + len);
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      depth = data[8];
      colorType = data[9];
      interlace = data[12];
    } else if (type === "PLTE") palette = data;
    else if (type === "tRNS") trns = data;
    else if (type === "IDAT") idat.push(data);
    else if (type === "IEND") break;
    pos += 12 + len;
  }
  if (interlace !== 0) throw new Error("interlaced png");
  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[colorType];
  if (!channels) throw new Error("unsupported colour type");
  if (![1, 2, 4, 8, 16].includes(depth)) throw new Error("unsupported bit depth");
  const bitsPP = channels * depth;
  const stride = Math.ceil((width * bitsPP) / 8);
  const bpp = Math.max(1, Math.floor(bitsPP / 8));
  const raw = inflateSync(Buffer.concat(idat));
  const out = Buffer.alloc(width * height * 4);
  const maxSample = (1 << depth) - 1;
  const sample = (line, index) => {
    if (depth === 16) return line[index * 2];
    if (depth === 8) return line[index];
    const bit = index * depth;
    const byte = line[bit >> 3];
    const shift = 8 - depth - (bit & 7);
    return (byte >> shift) & maxSample;
  };
  // 16-bit samples are read as their high byte, so they are already 0..255.
  const to8 = (v) => (depth === 8 || depth === 16 ? v : Math.round((v / maxSample) * 255));
  let prev = Buffer.alloc(stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const line = Buffer.from(raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)));
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? line[x - bpp] : 0;
      const b = prev[x];
      const c = x >= bpp ? prev[x - bpp] : 0;
      let v = line[x];
      if (filter === 1) v += a;
      else if (filter === 2) v += b;
      else if (filter === 3) v += (a + b) >> 1;
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a),
          pb = Math.abs(p - b),
          pc = Math.abs(p - c);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      line[x] = v & 0xff;
    }
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4;
      const i = x * channels;
      if (colorType === 0) {
        const g = to8(sample(line, i));
        out[o] = out[o + 1] = out[o + 2] = g;
        out[o + 3] = 255;
      } else if (colorType === 4) {
        const g = to8(sample(line, i));
        out[o] = out[o + 1] = out[o + 2] = g;
        out[o + 3] = to8(sample(line, i + 1));
      } else if (colorType === 2) {
        out[o] = sample(line, i);
        out[o + 1] = sample(line, i + 1);
        out[o + 2] = sample(line, i + 2);
        out[o + 3] = 255;
      } else if (colorType === 3) {
        const idx = sample(line, i);
        const p = idx * 3;
        out[o] = palette?.[p] ?? 0;
        out[o + 1] = palette?.[p + 1] ?? 0;
        out[o + 2] = palette?.[p + 2] ?? 0;
        out[o + 3] = trns?.[idx] ?? 255;
      } else {
        out[o] = sample(line, i);
        out[o + 1] = sample(line, i + 1);
        out[o + 2] = sample(line, i + 2);
        out[o + 3] = sample(line, i + 3);
      }
    }
    prev = line;
  }
  return { width, height, data: out };
}

/** Sample the 320x200 walk grid the engine builds from a mask image. */
function walkGrid(file, patches) {
  const png = readPng(file);
  const grid = new Uint8Array(320 * 200);
  for (let y = 24; y < 200; y++) {
    for (let x = 0; x < 320; x++) {
      const sx = Math.min(png.width - 1, Math.floor((x / 320) * png.width));
      const sy = Math.min(png.height - 1, Math.floor((y / 200) * png.height));
      const i = (sy * png.width + sx) * 4;
      const sum = png.data[i] + png.data[i + 1] + png.data[i + 2];
      if (sum > 45) grid[y * 320 + x] = 1;
    }
  }
  for (const r of patches ?? []) {
    for (let y = r.y; y < r.y + r.h; y++) {
      for (let x = r.x; x < r.x + r.w; x++) {
        if (x >= 0 && x < 320 && y >= 0 && y < 200) grid[y * 320 + x] = 1;
      }
    }
  }
  return grid;
}

/* -------------------------------------------------------------------- report */

class Report {
  constructor(game) {
    this.game = game;
    this.items = [];
    this.stats = {};
  }
  error(where, message) {
    this.items.push({ level: "error", where, message });
  }
  warn(where, message) {
    this.items.push({ level: "warn", where, message });
  }
  get errors() {
    return this.items.filter((i) => i.level === "error");
  }
  get warnings() {
    return this.items.filter((i) => i.level === "warn");
  }
}

/* ------------------------------------------------------------ action walking */

/** Visit every action in a tree, carrying a readable path. */
function walkActions(actions, path, visit) {
  if (!actions) return;
  if (!Array.isArray(actions)) {
    visit(null, path + " (not an array)");
    return;
  }
  actions.forEach((act, i) => {
    const here = `${path}[${i}]`;
    if (!act || typeof act !== "object") {
      visit(null, here);
      return;
    }
    visit(act, here);
    if (act.type === "if") {
      walkActions(act.then, here + ".then", visit);
      walkActions(act.else, here + ".else", visit);
    } else if (act.type === "parallel") {
      walkActions(act.actions, here + ".actions", visit);
    } else if (act.type === "cycle" || act.type === "random") {
      (act.choices ?? []).forEach((branch, bi) =>
        walkActions(branch, `${here}.choices[${bi}]`, visit)
      );
    } else if (act.type === "say") {
      (act.choices ?? []).forEach((c, ci) =>
        walkActions(c.actions, `${here}.choices[${ci}].actions`, visit)
      );
    } else if (act.type === "cutscene") {
      const cs = act.cutscene;
      (cs?.steps ?? []).forEach((st, si) => {
        walkActions(st.actions, `${here}.cutscene.steps[${si}].actions`, visit);
      });
      const then = cs?.then;
      if (then && Array.isArray(then.actions)) {
        walkActions(then.actions, `${here}.cutscene.then.actions`, visit);
      }
    }
  });
}

/** Collect all flag/item/scene refs inside a possibly-nested ConditionDef. */
function collectConditionRefs(cond, flagsRead, itemsRequired) {
  if (!cond || typeof cond !== "object") return;
  if (cond.flag) flagsRead.add(cond.flag);
  if (cond.notFlag) flagsRead.add(cond.notFlag);
  if (cond.hasItem) itemsRequired.add(cond.hasItem);
  if (cond.notHasItem) itemsRequired.add(cond.notHasItem);
  if (Array.isArray(cond.all)) cond.all.forEach((c) => collectConditionRefs(c, flagsRead, itemsRequired));
  if (Array.isArray(cond.any)) cond.any.forEach((c) => collectConditionRefs(c, flagsRead, itemsRequired));
  if (cond.not) collectConditionRefs(cond.not, flagsRead, itemsRequired);
}

/** Every action list reachable from a scene (hotspots, triggers, onEnter...). */
function sceneActionLists(scene) {
  const out = [];
  if (scene.onFirstEnter) out.push(["onFirstEnter", scene.onFirstEnter]);
  if (scene.onEnter) out.push(["onEnter", scene.onEnter]);
  if (scene.onRestore) out.push(["onRestore", scene.onRestore]);
  (scene.triggers ?? []).forEach((tr, i) => {
    if (tr.onEnter) out.push([`triggers[${i}](${tr.id ?? "?"}).onEnter`, tr.onEnter]);
  });
  (scene.hotspots ?? []).forEach((h, i) => {
    const base = `hotspots[${i}](${h.id ?? "?"})`;
    for (const key of ["onWalk", "onLook", "onHand", "onTalk", "onFlirt"]) {
      if (h[key]) out.push([`${base}.${key}`, h[key]]);
    }
    for (const [itemId, actions] of Object.entries(h.onUseItem ?? {})) {
      out.push([`${base}.onUseItem.${itemId}`, actions]);
    }
    (h.topics ?? []).forEach((t, ti) => {
      out.push([`${base}.topics[${ti}](${t.id}).actions`, t.actions]);
    });
  });
  return out;
}

/* ------------------------------------------------------------------ validate */

const CONTAINER_ACTIONS = new Set(["say", "if", "parallel", "cutscene", "cycle", "random"]);
const ACTION_TYPES = new Set([
  "say", "addScore", "giveItem", "removeItem", "setFlag", "setVar", "incVar",
  "playSound", "playMusic", "playAmbient", "shake", "playAnim",
  "setEntityState", "moveEntity", "openInset", "closeInset", "cycle", "random",
  "changeScene", "if", "walkTo", "die", "victory", "closeDialogue", "cutscene",
  "quitToTitle", "wait", "parallel"
]);
const HOTSPOT_KINDS = new Set(["person", "object", "exit"]);

function validateGame(slug) {
  const report = new Report(slug);
  const dir = join(GAMES_DIR, slug);
  const manifestPath = join(dir, "game.json");
  if (!existsSync(manifestPath)) {
    report.error("game.json", "missing");
    return report;
  }
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  } catch (e) {
    report.error("game.json", "invalid JSON: " + e.message);
    return report;
  }

  // Asset paths in game data are served URLs ("/games/<slug>/assets/x.png").
  const toDisk = (rel) => {
    let p = String(rel).replace(/^\.\//, "");
    if (p.startsWith("/")) p = p.slice(1);
    if (p.startsWith("public/")) p = p.slice(7);
    const served = `games/${slug}/`;
    if (p.startsWith(served)) p = p.slice(served.length);
    return join(dir, p);
  };
  const fileExists = (rel) => {
    if (!rel || typeof rel !== "string") return false;
    if (/^(https?:|data:)/.test(rel)) return true;
    return existsSync(toDisk(rel));
  };

  // ---- manifest basics
  for (const key of ["id", "title", "startSceneId", "scenes", "player", "sprites", "items"]) {
    if (!(key in manifest)) report.error("game.json", `missing required field "${key}"`);
  }
  if (manifest.maxScore === undefined) report.error("game.json", "missing maxScore");

  // ---- sprites
  const spriteIds = new Set(Object.keys(manifest.sprites ?? {}));
  for (const [id, def] of Object.entries(manifest.sprites ?? {})) {
    if (!def?.url) report.error(`game.json sprites.${id}`, "has no url");
    else if (!fileExists(def.url)) report.error(`game.json sprites.${id}`, `missing file ${def.url}`);
  }
  const needSprite = (where, id) => {
    if (id === undefined || id === null || id === "") return;
    if (id === "player") return;
    if (!spriteIds.has(id)) report.error(where, `unknown sprite "${id}"`);
  };
  const player = manifest.player ?? {};
  needSprite("game.json player.idleSprite", player.idleSprite);
  needSprite("game.json player.idleUpSprite", player.idleUpSprite);
  needSprite("game.json player.idleDownSprite", player.idleDownSprite);
  needSprite("game.json player.portraitSprite", player.portraitSprite);
  (player.walkSprites ?? []).forEach((s, i) => needSprite(`game.json player.walkSprites[${i}]`, s));
  (player.walkUpSprites ?? []).forEach((s, i) => needSprite(`game.json player.walkUpSprites[${i}]`, s));
  (player.walkDownSprites ?? []).forEach((s, i) => needSprite(`game.json player.walkDownSprites[${i}]`, s));
  (player.bendSprites ?? []).forEach((s, i) => needSprite(`game.json player.bendSprites[${i}]`, s));
  for (const [animName, anim] of Object.entries(player.animations ?? {})) {
    (anim?.frames ?? []).forEach((s, i) =>
      needSprite(`game.json player.animations.${animName}.frames[${i}]`, s)
    );
  }
  if ((player.walkSprites ?? []).length === 0) report.warn("game.json player", "no walk frames");

  // ---- items
  const itemIds = new Set(Object.keys(manifest.items ?? {}));
  for (const [id, item] of Object.entries(manifest.items ?? {})) {
    if (!item?.name) report.error(`game.json items.${id}`, "has no name");
    if (!item?.spriteId) report.error(`game.json items.${id}`, "has no spriteId");
    else needSprite(`game.json items.${id}.spriteId`, item.spriteId);
    walkActions(item.onUse, `game.json items.${id}.onUse`, (act, where) => {
      if (act && act.type === "giveItem") {
        if (!itemIds.has(act.itemId)) report.error(where, `unknown item "${act.itemId}"`);
      }
    });
  }
  const needItem = (where, id) => {
    if (id === undefined || id === null) return;
    if (!itemIds.has(id)) report.error(where, `unknown item "${id}"`);
  };
  (manifest.initialInventory ?? []).forEach((id, i) =>
    needItem(`game.json initialInventory[${i}]`, id)
  );

  // ---- audio
  const sfxKeys = new Set(Object.keys(manifest.audio?.sfx ?? {}));
  const musicKeys = new Set(Object.keys(manifest.audio?.music ?? {}));
  const ambientKeys = new Set(Object.keys(manifest.audio?.ambient ?? {}));
  for (const [kind, table] of [
    ["sfx", manifest.audio?.sfx],
    ["music", manifest.audio?.music],
    ["ambient", manifest.audio?.ambient]
  ]) {
    for (const [key, path] of Object.entries(table ?? {})) {
      if (!fileExists(path)) report.error(`game.json audio.${kind}.${key}`, `missing file ${path}`);
    }
  }
  if (player.footstepSound && !sfxKeys.has(player.footstepSound)) {
    report.error("game.json player.footstepSound", `unknown sfx "${player.footstepSound}"`);
  }

  // ---- insets (closeups, books, maps)
  const insetIds = new Set(Object.keys(manifest.insets ?? {}));
  for (const [id, inset] of Object.entries(manifest.insets ?? {})) {
    if (!inset || !["closeup", "book", "map"].includes(inset.kind)) {
      report.error(`game.json insets.${id}`, `unknown inset kind "${inset?.kind}"`);
      continue;
    }
    if ((inset.kind === "closeup" || inset.kind === "map") && inset.background) {
      const bg = String(inset.background);
      if (!spriteIds.has(bg.replace(/^sprite:/, "")) && !fileExists(bg)) {
        report.error(`game.json insets.${id}.background`, `missing file or sprite ${bg}`);
      }
    }
    if (inset.kind === "book") {
      (inset.pages ?? []).forEach((pg, pi) => {
        if (pg.image && !spriteIds.has(String(pg.image).replace(/^sprite:/, "")) && !fileExists(pg.image)) {
          report.error(`game.json insets.${id}.pages[${pi}].image`, `missing file or sprite ${pg.image}`);
        }
      });
    }
  }

  // ---- other art
  const artRefs = [];
  artRefs.push(["titleScreen.backgroundUrl", manifest.titleScreen?.backgroundUrl]);
  artRefs.push(["faviconUrl", manifest.faviconUrl]);
  (manifest.introSlides ?? []).forEach((s, i) => {
    artRefs.push([`introSlides[${i}].backgroundUrl`, s.backgroundUrl]);
    if (s.portrait) needSprite(`game.json introSlides[${i}].portrait`, s.portrait);
  });
  (manifest.bootScreens ?? []).forEach((s, i) =>
    artRefs.push([`bootScreens[${i}].background`, s.background])
  );
  for (const [where, path] of artRefs) {
    if (path && !fileExists(path)) report.error(`game.json ${where}`, `missing file ${path}`);
  }
  (manifest.bootScreens ?? []).forEach((s, i) => {
    if (s.music && !musicKeys.has(s.music))
      report.error(`game.json bootScreens[${i}].music`, `unknown music "${s.music}"`);
    if (s.sound && !sfxKeys.has(s.sound))
      report.error(`game.json bootScreens[${i}].sound`, `unknown sfx "${s.sound}"`);
  });

  // ---- scenes on disk vs manifest
  const sceneDir = join(dir, "scenes");
  const filesOnDisk = existsSync(sceneDir)
    ? readdirSync(sceneDir).filter((f) => f.endsWith(".json"))
    : [];
  const sceneMap = manifest.scenes ?? {};
  for (const sceneId of Object.keys(sceneMap)) {
    if (!existsSync(toDisk(sceneMap[sceneId]))) {
      report.error(`game.json scenes.${sceneId}`, `missing file ${sceneMap[sceneId]}`);
    }
  }
  const unusedFiles = filesOnDisk.filter((f) =>
    Object.values(sceneMap).every((p) => !String(p).endsWith("/" + f))
  );
  if (unusedFiles.length) {
    report.warn("scenes/", `not referenced by game.json: ${unusedFiles.join(", ")}`);
  }
  if (!sceneMap[manifest.startSceneId]) {
    report.error("game.json startSceneId", `"${manifest.startSceneId}" is not in scenes`);
  }

  // ---- per scene
  const stats = {
    scenes: 0,
    hotspots: 0,
    actions: 0,
    lookMissing: 0,
    handMissing: 0,
    talkMissing: 0,
    walkToOffGrid: 0,
    scenesWithoutWalkmask: 0
  };
  const flagsWritten = new Set(Object.keys(manifest.initialFlags ?? {}));
  const onceFlags = new Set();
  const flagsRead = new Set();
  const sceneTargets = new Set();
  const itemsGiven = new Set(manifest.initialInventory ?? []);
  const itemsRequired = new Set();
  const itemsRemoved = new Set();
  const scoreAwards = [];
  const visited = new Map();

  for (const [sceneId, relPath] of Object.entries(sceneMap)) {
    const full = toDisk(relPath);
    if (!existsSync(full)) continue;
    let scene;
    try {
      scene = JSON.parse(readFileSync(full, "utf8"));
    } catch (e) {
      report.error(relPath, "invalid JSON: " + e.message);
      continue;
    }
    visited.set(sceneId, scene);
    stats.scenes++;
    const shortPath = String(relPath).split("/").pop();
    const at = (p) => `${shortPath} \u203a ${p}`;

    if (scene.id !== sceneId) {
      report.warn(at("id"), `scene id "${scene.id}" does not match manifest key "${sceneId}"`);
    }
    if (!scene.assets?.baseBg) report.error(at("assets.baseBg"), "missing background");
    else if (!fileExists(scene.assets.baseBg))
      report.error(at("assets.baseBg"), `missing file ${scene.assets.baseBg}`);
    for (const key of ["depth", "normals", "walkmask"]) {
      if (scene.assets?.[key] && !fileExists(scene.assets[key]))
        report.error(at(`assets.${key}`), `missing file ${scene.assets[key]}`);
    }
    (scene.assets?.layers ?? []).forEach((l, i) => {
      if (!l.url) report.error(at(`assets.layers[${i}]`), "has no url");
      else if (!fileExists(l.url)) report.error(at(`assets.layers[${i}].url`), `missing file ${l.url}`);
      if (typeof l.sortY !== "number") report.error(at(`assets.layers[${i}]`), "has no sortY");
    });
    // per-scene local sprites
    const localSpriteIds = new Set(spriteIds);
    for (const [sid, sdef] of Object.entries(scene.sprites ?? {})) {
      localSpriteIds.add(sid);
      if (!sdef?.url) report.error(at(`sprites.${sid}`), "has no url");
      else if (!fileExists(sdef.url)) report.error(at(`sprites.${sid}`), `missing file ${sdef.url}`);
    }
    const needSceneSprite = (where, id) => {
      if (id === undefined || id === null || id === "" || id === "player") return;
      if (!localSpriteIds.has(id)) report.error(where, `unknown sprite "${id}"`);
    };
    if (scene.ambientAudio && !ambientKeys.has(scene.ambientAudio) && !sfxKeys.has(scene.ambientAudio)) {
      report.error(at("ambientAudio"), `unknown ambient/sfx "${scene.ambientAudio}"`);
    }
    (scene.triggers ?? []).forEach((tr, ti) => {
      if (!tr.id) report.error(at(`triggers[${ti}]`), "has no id");
      if (tr.once) onceFlags.add(`trigger_${sceneId}_${tr.id}`);
      collectConditionRefs(tr.condition, flagsRead, itemsRequired);
    });

    // walk grid, if we can read the mask
    let grid = null;
    if (scene.assets?.walkmask && fileExists(scene.assets.walkmask)) {
      try {
        grid = walkGrid(
          toDisk(scene.assets.walkmask),
          scene.assets?.walkmaskTweaks?.walkablePatches
        );
      } catch (e) {
        report.warn(at("assets.walkmask"), "could not read mask: " + e.message);
      }
    }
    const onGrid = (pt, where) => {
      if (!grid || !pt) return;
      const x = Math.round(pt.x);
      const y = Math.round(pt.y);
      if (x < 0 || x >= 320 || y < 0 || y >= 200) {
        report.error(where, `(${x},${y}) is outside the 320x200 world`);
        return;
      }
      if (!grid[y * 320 + x]) {
        stats.walkToOffGrid++;
        report.warn(where, `(${x},${y}) is not walkable on the mask`);
      }
    };
    onGrid(scene.playerStart, at("playerStart"));
    (scene.autoWalk ?? []).forEach((p, i) => {
      onGrid(p.a, at(`autoWalk[${i}].a`));
      onGrid(p.b, at(`autoWalk[${i}].b`));
      (p.lane ?? []).forEach((pt, li) => onGrid(pt, at(`autoWalk[${i}].lane[${li}]`)));
      if (!p.lane || p.lane.length < 2) report.warn(at(`autoWalk[${i}]`), "lane needs 2+ waypoints");
    });

    // hotspots
    const ids = new Set();
    (scene.hotspots ?? []).forEach((h, i) => {
      stats.hotspots++;
      const base = `hotspots[${i}](${h.id ?? "?"})`;
      if (!h.id) report.error(at(base), "has no id");
      else if (ids.has(h.id)) report.error(at(base), `duplicate hotspot id "${h.id}"`);
      ids.add(h.id);
      if (!h.name) report.error(at(base), "has no name");
      if (h.kind && !HOTSPOT_KINDS.has(h.kind))
        report.error(at(base + ".kind"), `unknown kind "${h.kind}"`);
      const b = h.bounds;
      if (!b) report.error(at(base), "has no bounds");
      else {
        if (b.w <= 0 || b.h <= 0) report.error(at(base + ".bounds"), "has zero size");
        if (b.x < 0 || b.y < 0 || b.x + b.w > 320 || b.y + b.h > 200)
          report.warn(at(base + ".bounds"), "extends outside the 320x200 world");
      }
      if (h.walkTo) onGrid(h.walkTo, at(base + ".walkTo"));
      else report.warn(at(base), "has no walkTo (the player walks to the bottom of its box)");
      if (!h.onLook) stats.lookMissing++;
      if (!h.onHand) stats.handMissing++;
      if (h.kind === "person" && !h.onTalk && !h.topics?.length) stats.talkMissing++;
      if (h.visibleIfFlag) flagsRead.add(h.visibleIfFlag);
      if (h.hiddenIfFlag) flagsRead.add(h.hiddenIfFlag);
      // Using an item on this hotspot is what the item is for.
      for (const itemId of Object.keys(h.onUseItem ?? {})) itemsRequired.add(itemId);
      (h.topics ?? []).forEach((t, ti) => {
        if (!t.id) report.error(at(`${base}.topics[${ti}]`), "has no id");
        if (!t.label) report.error(at(`${base}.topics[${ti}]`), "has no label");
        if (!Array.isArray(t.actions)) report.error(at(`${base}.topics[${ti}]`), "has no actions");
        if (t.condition?.flag) flagsRead.add(t.condition.flag);
        if (t.condition?.notFlag) flagsRead.add(t.condition.notFlag);
        if (t.once !== false) flagsWritten.add(`topic_${h.id}_${t.id}`);
        if (t.condition?.hasItem) itemsRequired.add(t.condition.hasItem);
      });
    });
    if (!scene.assets?.walkmask) stats.scenesWithoutWalkmask++;
    const entityIds = new Set((scene.entities ?? []).map((e) => e.id).filter(Boolean));
    (scene.entities ?? []).forEach((e, i) => {
      const base = `entities[${i}](${e.id ?? "?"})`;
      needSceneSprite(at(base + ".spriteId"), e.spriteId);
      (e.frames ?? []).forEach((s, fi) => needSceneSprite(at(`${base}.frames[${fi}]`), s));
      for (const [stName, st] of Object.entries(e.states ?? {})) {
        if (st?.spriteId) needSceneSprite(at(`${base}.states.${stName}.spriteId`), st.spriteId);
        (st?.frames ?? []).forEach((s, fi) =>
          needSceneSprite(at(`${base}.states.${stName}.frames[${fi}]`), s)
        );
      }
      (e.glint?.sprites ?? []).forEach((s, si) =>
        needSceneSprite(at(`${base}.glint.sprites[${si}]`), s)
      );
      if (e.visibleIfFlag) flagsRead.add(e.visibleIfFlag);
      if (e.hiddenIfFlag) flagsRead.add(e.hiddenIfFlag);
      collectConditionRefs(e.condition, flagsRead, itemsRequired);
      if (typeof e.sortY !== "number") report.warn(at(base), "has no sortY (uses y)");
    });

    // actions
    for (const [path, list] of sceneActionLists(scene)) {
      walkActions(list, path, (act, where) => {
        if (!act) {
          report.error(at(where), "malformed action");
          return;
        }
        stats.actions++;
        if (!ACTION_TYPES.has(act.type)) {
          report.error(at(where), `unknown action type "${act.type}"`);
          return;
        }
        if (act.type === "say") {
          if (!act.text) report.error(at(where), "say has no text");
          if (act.audio) {
            if (!fileExists(act.audio)) report.error(at(where), `missing voice file ${act.audio}`);
          }
          if (act.portrait) needSprite(at(where + ".portrait"), act.portrait);
          (act.choices ?? []).forEach((c, ci) => {
            if (!c.label) report.error(at(`${where}.choices[${ci}]`), "has no label");
            if (!Array.isArray(c.actions)) report.error(at(`${where}.choices[${ci}]`), "has no actions");
            if (c.condition?.flag) flagsRead.add(c.condition.flag);
            if (c.condition?.notFlag) flagsRead.add(c.condition.notFlag);
            if (c.condition?.hasItem) itemsRequired.add(c.condition.hasItem);
          });
        } else if (act.type === "addScore") {
          if (typeof act.points !== "number") report.error(at(where), "addScore has no points");
          else scoreAwards.push({ where, points: act.points, onceFlag: act.onceFlag });
          // A onceFlag is consumed by the runner itself, not by a writer/reader pair.
          if (act.onceFlag) onceFlags.add(act.onceFlag);
        } else if (act.type === "giveItem") {
          needItem(at(where), act.itemId);
          itemsGiven.add(act.itemId);
        } else if (act.type === "removeItem") {
          needItem(at(where), act.itemId);
          itemsRemoved.add(act.itemId);
        } else if (act.type === "setFlag") {
          if (!act.key) report.error(at(where), "setFlag has no key");
          else flagsWritten.add(act.key);
        } else if (act.type === "changeScene") {
          if (!act.sceneId) report.error(at(where), "changeScene has no sceneId");
          else {
            sceneTargets.add(act.sceneId);
            if (!sceneMap[act.sceneId])
              report.error(at(where), `unknown scene "${act.sceneId}"`);
          }
        } else if (act.type === "walkTo") {
          onGrid({ x: act.x, y: act.y }, at(where));
        } else if (act.type === "playSound") {
          if (!sfxKeys.has(act.sound)) report.error(at(where), `unknown sfx "${act.sound}"`);
        } else if (act.type === "playMusic") {
          if (act.musicId && !musicKeys.has(act.musicId))
            report.error(at(where), `unknown music "${act.musicId}"`);
        } else if (act.type === "playAmbient") {
          if (act.ambientId && !ambientKeys.has(act.ambientId) && !sfxKeys.has(act.ambientId))
            report.error(at(where), `unknown ambient "${act.ambientId}"`);
        } else if (act.type === "openInset") {
          if (!insetIds.has(act.insetId))
            report.error(at(where), `unknown inset "${act.insetId}"`);
        } else if (act.type === "setEntityState" || act.type === "moveEntity") {
          if (!entityIds.has(act.entityId))
            report.warn(at(where), `unknown entity "${act.entityId}" in scene "${sceneId}"`);
        } else if (act.type === "if") {
          const c = act.condition ?? {};
          collectConditionRefs(c, flagsRead, itemsRequired);
          if (!Object.keys(c).length) report.warn(at(where), "if with an empty condition");
        } else if (act.type === "wait") {
          if (typeof act.seconds !== "number") report.error(at(where), "wait has no seconds");
        } else if (act.type === "victory") {
          if (act.crest) needSprite(at(where + ".crest"), act.crest);
        } else if (act.type === "die" && act.portrait) {
          needSprite(at(where + ".portrait"), act.portrait);
        } else if (act.type === "cutscene") {
          const cs = act.cutscene ?? {};
          if (cs.sceneId && !sceneMap[cs.sceneId])
            report.error(at(where), `unknown cutscene scene "${cs.sceneId}"`);
          if (cs.background && !fileExists(cs.background))
            report.error(at(where), `missing cutscene backdrop ${cs.background}`);
          (cs.actors ?? []).forEach((a, ai) => {
            needSprite(at(`${where}.cutscene.actors[${ai}]`), a.spriteId);
            (a.walkSprites ?? []).forEach((s, si) =>
              needSprite(at(`${where}.cutscene.actors[${ai}].walkSprites[${si}]`), s)
            );
            if (a.portrait) needSprite(at(`${where}.cutscene.actors[${ai}].portrait`), a.portrait);
          });
          (cs.steps ?? []).forEach((st, si) => {
            if (st.say?.audio && !fileExists(st.say.audio))
              report.error(at(`${where}.cutscene.steps[${si}].say`), `missing voice ${st.say.audio}`);
            if (st.say?.portrait) needSprite(at(`${where}.cutscene.steps[${si}]`), st.say.portrait);
            (st.effects ?? []).forEach((ef, ei) => {
              if (ef.type === "sound" && !sfxKeys.has(ef.sound))
                report.error(at(`${where}.cutscene.steps[${si}].effects[${ei}]`), `unknown sfx "${ef.sound}"`);
              if (ef.type === "music" && ef.sceneId && !musicKeys.has(ef.sceneId))
                report.warn(at(`${where}.cutscene.steps[${si}].effects[${ei}]`), `unknown music "${ef.sceneId}"`);
            });
          });
        }
      });
    }

    // duplicate say beats with no wait between them are a smell, not an error:
    // they now sequence correctly, but two lines back to back read as one paragraph
  }

  // ---- manifest-level actions (items, player self-hooks, insets)
  const manifestActionLists = [];
  for (const [id, item] of Object.entries(manifest.items ?? {})) {
    if (item?.onLook) manifestActionLists.push([`game.json items.${id}.onLook`, item.onLook]);
    if (item?.onUse) manifestActionLists.push([`game.json items.${id}.onUse`, item.onUse]);
    if (item?.onTalk) manifestActionLists.push([`game.json items.${id}.onTalk`, item.onTalk]);
    for (const [otherId, acts] of Object.entries(item?.onUseItem ?? {})) {
      itemsRequired.add(otherId);
      itemsRequired.add(id);
      manifestActionLists.push([`game.json items.${id}.onUseItem.${otherId}`, acts]);
    }
  }
  for (const key of ["onLook", "onHand", "onTalk", "onFlirt"]) {
    if (player[key]) manifestActionLists.push([`game.json player.${key}`, player[key]]);
  }
  for (const [itemId, acts] of Object.entries(player.onUseItem ?? {})) {
    itemsRequired.add(itemId);
    manifestActionLists.push([`game.json player.onUseItem.${itemId}`, acts]);
  }
  for (const [id, inset] of Object.entries(manifest.insets ?? {})) {
    if (inset?.onClose) manifestActionLists.push([`game.json insets.${id}.onClose`, inset.onClose]);
    if (inset?.kind === "closeup") {
      (inset.hotspots ?? []).forEach((h, hi) => {
        collectConditionRefs(h.condition, flagsRead, itemsRequired);
        for (const key of ["onLook", "onHand", "onTalk"]) {
          if (h[key]) manifestActionLists.push([`game.json insets.${id}.hotspots[${hi}].${key}`, h[key]]);
        }
        for (const [itemId, acts] of Object.entries(h.onUseItem ?? {})) {
          itemsRequired.add(itemId);
          manifestActionLists.push([`game.json insets.${id}.hotspots[${hi}].onUseItem.${itemId}`, acts]);
        }
      });
    } else if (inset?.kind === "map") {
      (inset.pins ?? []).forEach((p, pi) => {
        collectConditionRefs(p.condition, flagsRead, itemsRequired);
        if (p.sceneId) {
          sceneTargets.add(p.sceneId);
          if (!sceneMap[p.sceneId]) report.error(`game.json insets.${id}.pins[${pi}]`, `unknown scene "${p.sceneId}"`);
        }
        if (p.actions) manifestActionLists.push([`game.json insets.${id}.pins[${pi}].actions`, p.actions]);
      });
    }
  }
  if (manifest.hintBook) {
    const sections = manifest.hintBook.sections ?? [];
    if (!Array.isArray(sections) || sections.length === 0) {
      report.warn("game.json hintBook", "hintBook has no sections");
    }
    const seenHintIds = new Set();
    sections.forEach((sec, si) => {
      if (!sec?.id || !sec?.title) {
        report.error(`game.json hintBook.sections[${si}]`, "section missing id or title");
      }
      if (sec?.sceneId && !sceneMap[sec.sceneId]) {
        report.error(`game.json hintBook.sections[${si}]`, `unknown sceneId "${sec.sceneId}"`);
      }
      collectConditionRefs(sec?.condition, flagsRead, itemsRequired);
      (sec?.entries ?? []).forEach((entry, ei) => {
        const where = `game.json hintBook.sections[${si}].entries[${ei}]`;
        if (!entry?.id || !entry?.question) {
          report.error(where, "hint entry missing id or question");
        } else if (seenHintIds.has(entry.id)) {
          report.error(where, `duplicate hint entry id "${entry.id}"`);
        } else {
          seenHintIds.add(entry.id);
        }
        if (!Array.isArray(entry?.hints) || entry.hints.length === 0) {
          report.error(where, "hint entry has no hints");
        }
        collectConditionRefs(entry?.condition, flagsRead, itemsRequired);
        collectConditionRefs(entry?.solvedWhen, flagsRead, itemsRequired);
      });
    });
  }
  for (const [path, list] of manifestActionLists) {
    walkActions(list, path, (act, where) => {
      if (!act) {
        report.error(where, "malformed action");
        return;
      }
      stats.actions++;
      if (!ACTION_TYPES.has(act.type)) {
        report.error(where, `unknown action type "${act.type}"`);
        return;
      }
      if (act.type === "say") {
        if (!act.text) report.error(where, "say has no text");
        if (act.audio && !fileExists(act.audio)) report.error(where, `missing voice file ${act.audio}`);
        if (act.portrait) needSprite(where + ".portrait", act.portrait);
        (act.choices ?? []).forEach((c) => collectConditionRefs(c.condition, flagsRead, itemsRequired));
      } else if (act.type === "addScore") {
        if (typeof act.points === "number") scoreAwards.push({ where, points: act.points, onceFlag: act.onceFlag });
        if (act.onceFlag) onceFlags.add(act.onceFlag);
      } else if (act.type === "giveItem") {
        needItem(where, act.itemId);
        itemsGiven.add(act.itemId);
      } else if (act.type === "removeItem") {
        needItem(where, act.itemId);
        itemsRemoved.add(act.itemId);
      } else if (act.type === "setFlag") {
        if (act.key) flagsWritten.add(act.key);
      } else if (act.type === "changeScene") {
        if (act.sceneId) {
          sceneTargets.add(act.sceneId);
          if (!sceneMap[act.sceneId]) report.error(where, `unknown scene "${act.sceneId}"`);
        }
      } else if (act.type === "playSound") {
        if (!sfxKeys.has(act.sound)) report.error(where, `unknown sfx "${act.sound}"`);
      } else if (act.type === "playMusic") {
        if (act.musicId && !musicKeys.has(act.musicId)) report.error(where, `unknown music "${act.musicId}"`);
      } else if (act.type === "openInset") {
        if (!insetIds.has(act.insetId)) report.error(where, `unknown inset "${act.insetId}"`);
      } else if (act.type === "if") {
        collectConditionRefs(act.condition, flagsRead, itemsRequired);
      }
    });
  }

  // ---- flags
  flagsWritten.add(`visited_${manifest.startSceneId}`);
  for (const id of Object.keys(sceneMap)) flagsWritten.add(`visited_${id}`);
  for (const flag of flagsRead) {
    // scene-level flags the engine writes itself
    if (flag.startsWith("visited_")) continue;
    if (!flagsWritten.has(flag)) {
      report.error(`flags`, `"${flag}" is read but never set (dead condition — the branch can never fire)`);
    }
  }
  const autoFlags = new Set([...flagsWritten].filter((f) => f.startsWith("visited_")));
  for (const flag of flagsWritten) {
    if (autoFlags.has(flag)) continue;
    if (onceFlags.has(flag)) continue;
    if (!flagsRead.has(flag) && !flag.startsWith("topic_")) {
      // a topic flag is read by its own menu, so it is fine
      report.warn(`flags`, `"${flag}" is set but never read`);
    }
  }

  // ---- items
  for (const id of itemsRequired) {
    if (!itemsGiven.has(id)) {
      report.error(`items`, `"${id}" is required by a condition but never granted`);
    }
  }
  for (const id of itemsGiven) {
    if (!itemsRequired.has(id) && !itemsRemoved.has(id)) {
      report.warn(`items`, `"${id}" is granted but nothing ever needs it`);
    }
  }

  // ---- reachability
  const reached = new Set([manifest.startSceneId]);
  const queue = [manifest.startSceneId];
  while (queue.length) {
    const id = queue.pop();
    const scene = visited.get(id);
    if (!scene) continue;
    for (const [, list] of sceneActionLists(scene)) {
      walkActions(list, "", (act) => {
        if (act?.type === "changeScene" && act.sceneId && !reached.has(act.sceneId)) {
          reached.add(act.sceneId);
          queue.push(act.sceneId);
        }
      });
    }
  }
  for (const id of Object.keys(sceneMap)) {
    if (!reached.has(id)) report.warn(`scenes.${id}`, "unreachable from the start scene");
  }

  // ---- score
  const seenOnce = new Set();
  let total = 0;
  for (const award of scoreAwards) {
    if (award.onceFlag) {
      if (seenOnce.has(award.onceFlag)) continue;
      seenOnce.add(award.onceFlag);
    }
    total += award.points;
  }
  stats.scoreSum = total;
  stats.maxScore = manifest.maxScore;
  if (manifest.maxScore !== undefined && total !== manifest.maxScore) {
    report.warn(
      "score",
      `addScore awards total ${total} but maxScore is ${manifest.maxScore}` +
        (total < manifest.maxScore ? " (a perfect game cannot reach the maximum)" : " (the player can overshoot)")
    );
  }

  // ---- coverage
  const totalHotspots = stats.hotspots || 1;
  const pct = (n) => Math.round((n / totalHotspots) * 100) + "%";
  report.stats = {
    ...stats,
    lookCoverage: pct(stats.hotspots - stats.lookMissing),
    handCoverage: pct(stats.hotspots - stats.handMissing),
    speakablePeople: (manifest.scenes ? 0 : 0)
  };
  if (stats.lookMissing > 0) {
    report.warn(
      "coverage",
      `${stats.lookMissing}/${stats.hotspots} hotspots fall back to the generic LOOK reply (${pct(stats.hotspots - stats.lookMissing)} covered)`
    );
  }
  if (stats.handMissing > 0) {
    report.warn(
      "coverage",
      `${stats.handMissing}/${stats.hotspots} hotspots have no USE handler`
    );
  }
  if (stats.talkMissing > 0) {
    report.warn("coverage", `${stats.talkMissing} person hotspots cannot be talked to`);
  }
  return report;
}

/* ---------------------------------------------------------------------- main */

const index = JSON.parse(readFileSync(join(GAMES_DIR, "index.json"), "utf8"));
const games = onlyGame ? [onlyGame] : index.games;
const reports = [];
for (const slug of games) reports.push(validateGame(slug));

if (asJson) {
  console.log(
    JSON.stringify(
      reports.map((r) => ({ game: r.game, errors: r.errors, warnings: r.warnings, stats: r.stats })),
      null,
      2
    )
  );
} else {
  for (const report of reports) {
    const errs = report.errors;
    const warns = report.warnings;
    console.log("");
    console.log(bold(report.game));
    const s = report.stats;
    if (s.scenes) {
      console.log(
        dim(
          `  ${s.scenes} scenes \u00b7 ${s.hotspots} hotspots \u00b7 ${s.actions} actions \u00b7 ` +
            `score ${s.scoreSum ?? "?"}/${s.maxScore ?? "?"}`
        )
      );
      console.log(
        dim(
          `  LOOK ${s.lookCoverage ?? "?"} \u00b7 USE ${s.handCoverage ?? "?"} \u00b7 ` +
            `${s.scenesWithoutWalkmask} scene(s) without a walkmask`
        )
      );
    }
    for (const e of errs) console.log("  " + red("error") + " " + e.where + "\n        " + e.message);
    for (const w of warns) console.log("  " + yellow("warn ") + " " + w.where + "\n        " + w.message);
    console.log(
      "  " +
        (errs.length ? red(`${errs.length} error(s)`) : green("no errors")) +
        dim(`, ${warns.length} warning(s)`)
    );
  }
}

const failed = reports.some((r) => r.errors.length > 0);
const tooManyWarnings = strict && reports.some((r) => r.warnings.length > 0);
process.exit(failed || tooManyWarnings ? 1 : 0);