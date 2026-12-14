#!/usr/bin/env node
/**
 * The repo root is the published site (GitHub Pages: Deploy from a branch → /),
 * so the pages served from it are build output generated from `src/app.html`:
 *
 *   index.html              the default game
 *   <slug>/index.html       one game, standalone
 *   assets/main-*.js        the engine bundle
 *   public/games/**         every game's JSON, sprites and audio (never copied)
 *
 * Because game data stays in `public/`, the pages point at it explicitly:
 * `./public/` from the root page, `../public/` from a game page. That keeps the
 * repository free of duplicated assets.
 *
 * Phases:
 *   prepare           write the Vite inputs (root index.html, one entry per game,
 *                     plus the dev page under dev/)
 *   finalize          move the built pages into <slug>/index.html and publish
 *                     index.html + assets/ at the repo root
 *   dev               write only dev/index.html (`npm run dev` serves /dev/)
 *
 * `npm run build` runs: prepare → vite build → finalize.
 */
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync
} from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const template = readFileSync(join(rootDir, 'src/app.html'), 'utf8');
const index = JSON.parse(readFileSync(join(rootDir, 'public/games/index.json'), 'utf8'));
const games = Array.isArray(index.games) ? index.games : [];

if (!template.includes('<body>')) {
  throw new Error('src/app.html has no plain <body> tag to decorate');
}

const page = (attrs) => template.replace('<body>', `<body ${attrs}>`);

function prepare() {
  // Root page: the default game, assets one level down, games under public/.
  writeFileSync(join(rootDir, 'index.html'), page('data-root="./public/"'));

  const entriesDir = join(rootDir, 'entries');
  rmSync(entriesDir, { recursive: true, force: true });
  mkdirSync(entriesDir, { recursive: true });
  for (const slug of games) {
    if (!/^[a-z0-9][a-z0-9-]*$/i.test(slug)) {
      throw new Error(`game slug "${slug}" must be a plain folder name`);
    }
    writeFileSync(
      join(entriesDir, `${slug}.html`),
      page(`data-game="${slug}" data-root="../public/"`)
    );
  }
  console.log(`[pages] prepared ${games.length + 1} pages: ${games.join(', ')}`);
}

function writeDev() {
  const devDir = join(rootDir, 'dev');
  mkdirSync(devDir, { recursive: true });
  // The Vite dev server hosts public/ at /, so games sit at ../games from /dev/.
  writeFileSync(join(devDir, 'index.html'), page('data-root="../" data-dev="1"'));
  console.log('[pages] dev page ready at http://localhost:5173/dev/');
}

function finalize() {
  const dist = join(rootDir, 'dist');
  const distEntries = join(dist, 'entries');
  if (!existsSync(dist)) return;

  let published = 0;
  if (existsSync(distEntries)) {
    for (const file of readdirSync(distEntries)) {
      if (!file.endsWith('.html')) continue;
      const slug = file.replace(/\.html$/, '');
      const targetDir = join(rootDir, slug);
      mkdirSync(targetDir, { recursive: true });
      renameSync(join(distEntries, file), join(targetDir, 'index.html'));
      published++;
    }
  }

  copyFileSync(join(dist, 'index.html'), join(rootDir, 'index.html'));

  const assetsDir = join(rootDir, 'assets');
  rmSync(assetsDir, { recursive: true, force: true });
  copyDir(join(dist, 'assets'), assetsDir);

  rmSync(dist, { recursive: true, force: true });
  console.log(`[pages] published ${published} game pages + index.html at the repo root`);
}

function copyDir(from, to) {
  mkdirSync(to, { recursive: true });
  for (const entry of readdirSync(from, { withFileTypes: true })) {
    const src = join(from, entry.name);
    const dst = join(to, entry.name);
    if (entry.isDirectory()) copyDir(src, dst);
    else copyFileSync(src, dst);
  }
}

const phase = process.argv[2] ?? 'prepare';
if (phase === 'finalize') finalize();
else if (phase === 'dev') writeDev();
else prepare();
