#!/usr/bin/env node
/**
 * `npm run qa` — the visual + behavioural smoke test.
 *
 * Boots a real headless Chrome against the dev server, walks every scene of every
 * game, screenshots it, and drives one interaction per room to prove the action
 * runner actually runs. Console errors fail the run.
 *
 *   npm run qa                     every game, every scene
 *   npm run qa -- --game=saltwind  only one game
 *   npm run qa -- --scene=kamo_river
 */
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Cdp, launchChrome, waitForHttp } from "./lib/cdp.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const GAMES_DIR = join(ROOT, "public", "games");
const OUT = join(ROOT, "qa");
const PORT = Number(process.env.QA_PORT ?? 5188);
const CDP_PORT = Number(process.env.QA_CDP_PORT ?? 9333);
const BASE = `http://127.0.0.1:${PORT}`;

const args = process.argv.slice(2);
const onlyGame = args.find((a) => a.startsWith("--game="))?.split("=")[1];
const onlyScene = args.find((a) => a.startsWith("--scene="))?.split("=")[1];
const externalServer = args.includes("--no-server");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const paint = process.stdout.isTTY ? (c, s) => `\u001b[${c}m${s}\u001b[0m` : (_c, s) => s;
const red = (s) => paint("31", s);
const green = (s) => paint("32", s);
const dim = (s) => paint("2", s);

async function startServer() {
  if (externalServer) {
    await waitForHttp(BASE + "/dev/", 8000);
    return null;
  }
  const proc = spawn(
    process.platform === "win32" ? "npx.cmd" : "npx",
    ["vite", "--port", String(PORT), "--strictPort", "--host", "127.0.0.1"],
    { cwd: ROOT, stdio: "ignore" }
  );
  await waitForHttp(BASE + "/dev/", 30000);
  return proc;
}

function sceneList(slug) {
  const manifest = JSON.parse(readFileSync(join(GAMES_DIR, slug, "game.json"), "utf8"));
  return Object.keys(manifest.scenes).map((id) => ({ id, name: manifest.sceneNames?.[id] ?? id }));
}

const results = [];

async function shootScene(page, slug, sceneId) {
  const url = `${BASE}/dev/?game=${slug}&scene=${sceneId}&boot=0`;
  const errorsBefore = page.consoleErrors.length;
  const networkBefore = page.networkErrors.length;
  const record = { game: slug, scene: sceneId, ok: true, errors: [], checks: {} };
  try {
    await page.goto(url);
    await page.waitFor(
      `window.__emaki && window.__emaki.debugSnapshot().sceneId === ${JSON.stringify(sceneId)}`,
      { timeoutMs: 25000, label: `scene ${sceneId} to load` }
    );
    await page.waitFor(`window.__emaki.debugSnapshot().mode === "playing"`, { timeoutMs: 15000 });
    await sleep(900);

    const shot = await page.screenshot();
    const file = join(OUT, slug, sceneId + ".png");
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, shot);
    record.shot = file.replace(ROOT + "/", "");

    const snap = await page.evaluate("window.__emaki.debugSnapshot()");
    const hotspots = await page.evaluate("window.__emaki.debugHotspots()");
    record.checks = {
      hotspots: hotspots.length,
      score: snap.score,
      maxScore: snap.maxScore,
      inventory: snap.inventory.length,
      walked: false,
      interacted: false,
      dialogue: null
    };

    if (hotspots.length > 0) {
      await page.evaluate(`window.__emaki.debugHotspot(${JSON.stringify(hotspots[0].id)}, "look")`);
      // Walk + the beat it triggers: wait for the reply instead of guessing a delay.
      let after = await page.evaluate("window.__emaki.debugSnapshot()");
      // Wait for the walk to finish, then for the beat it triggered to speak.
      for (let i = 0; i < 90 && after.player.walking; i++) {
        await sleep(100);
        after = await page.evaluate("window.__emaki.debugSnapshot()");
      }
      for (let i = 0; i < 30 && !after.dialogue; i++) {
        await sleep(100);
        after = await page.evaluate("window.__emaki.debugSnapshot()");
      }
      record.checks.interacted = true;
      record.checks.walked =
        Math.abs(after.player.x - snap.player.x) + Math.abs(after.player.y - snap.player.y) > 0.5;
      record.checks.dialogue = after.dialogue ? after.dialogue.text.slice(0, 90) : null;
      if (record.checks.dialogue === null) {
        record.errors.push("LOOK on " + hotspots[0].id + " produced no reply");
        record.ok = false;
      }
      const second = await page.screenshot();
      writeFileSync(join(OUT, slug, sceneId + ".interact.png"), second);
    }
  } catch (e) {
    record.ok = false;
    record.errors.push(e.message);
  }
  const newErrors = page.consoleErrors.slice(errorsBefore);
  if (newErrors.length) {
    record.ok = false;
    record.errors.push(...newErrors.filter((e) => !/status of 404/.test(e)));
  }
  // A failed asset is a hard failure: the room renders wrong and nobody notices.
  const failedAssets = page.networkErrors
    .slice(networkBefore)
    .filter((e) => !/\/favicon\.ico$/.test(e));
  if (failedAssets.length) {
    record.ok = false;
    record.errors.push(...failedAssets);
  }
  results.push(record);
  const mark = record.ok ? green("ok  ") : red("FAIL");
  const extra = record.checks.dialogue ? dim(" \u2192 " + record.checks.dialogue) : "";
  console.log(`  ${mark} ${sceneId.padEnd(22)}${extra}`);
}

async function main() {
  const index = JSON.parse(readFileSync(join(GAMES_DIR, "index.json"), "utf8"));
  const games = onlyGame ? [onlyGame] : index.games;
  rmSync(OUT, { recursive: true, force: true });
  mkdirSync(OUT, { recursive: true });

  const server = await startServer();
  const chrome = await launchChrome({ port: CDP_PORT });
  const cdp = await Cdp.connect(CDP_PORT);
  try {
    for (const slug of games) {
      const scenes = sceneList(slug).filter((s) => !onlyScene || s.id === onlyScene);
      console.log("");
      console.log(slug);
      for (const scene of scenes) {
        const page = await cdp.newPage();
        await shootScene(page, slug, scene.id);
        await page.close();
      }
    }
  } finally {
    cdp.close();
    await chrome.close();
    server?.kill("SIGKILL");
  }

  const failed = results.filter((r) => !r.ok);
  writeFileSync(join(OUT, "report.json"), JSON.stringify(results, null, 2));
  writeFileSync(join(OUT, "index.html"), contactSheet(results));

  console.log("");
  console.log(
    `${results.length - failed.length}/${results.length} scenes captured` +
      (failed.length ? red(`, ${failed.length} failed`) : green(", no console errors"))
  );
  for (const f of failed) {
    console.log(red("  " + f.game + "/" + f.scene));
    for (const e of f.errors.slice(0, 3)) console.log("    " + e);
  }
  console.log(dim(`  screenshots: ${OUT.replace(ROOT + "/", "")}/index.html`));
  process.exit(failed.length ? 1 : 0);
}

const ESCAPES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;" };
function escapeHtml(s) {
  return String(s).replace(/[&<>"]/g, (c) => ESCAPES[c]);
}

function contactSheet(rows) {
  const cards = rows
    .map(
      (r) => `
      <figure class="${r.ok ? "" : "fail"}">
        <a href="${r.shot ?? "#"}"><img src="${r.shot ?? ""}" loading="lazy" alt="${r.scene}"></a>
        <figcaption><b>${r.scene}</b> <span>${r.game}</span>
          <em>${escapeHtml(r.checks.dialogue ?? "")}</em>
          ${r.errors.map((e) => `<s>${escapeHtml(e)}</s>`).join("")}
        </figcaption>
      </figure>`
    )
    .join("\n");
  const good = rows.filter((r) => r.ok).length;
  return `<!doctype html><meta charset="utf-8"><title>Emaki QA</title>
<style>
  body{background:#14120f;color:#d6cba8;font:13px/1.4 ui-monospace,monospace;margin:0;padding:24px}
  h1{font-size:16px;letter-spacing:.18em;margin:0 0 18px}
  .grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(340px,1fr));gap:16px}
  figure{margin:0;background:#1d1a15;border:2px solid #3a342c}
  figure.fail{border-color:#8c2f2f}
  img{display:block;width:100%;image-rendering:pixelated}
  figcaption{padding:6px 8px;display:flex;flex-direction:column;gap:2px}
  figcaption span{opacity:.55}
  em{opacity:.8;font-style:normal;color:#c8a86a}
  s{color:#d98a8a;text-decoration:none;font-size:11px}
</style>
<h1>EMAKI \u2014 SCENE CONTACT SHEET (${good}/${rows.length})</h1>
<div class="grid">${cards}</div>`;
}

void main();