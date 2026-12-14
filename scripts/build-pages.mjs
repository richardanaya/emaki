#!/usr/bin/env node
/**
 * Generates one static entry page per game (`entries/<slug>.html`) from the root
 * `index.html`, so a single build ships:
 *
 *   docs/index.html            -> the default game
 *   docs/<slug>/index.html     -> that game, standalone
 *   docs/games/**              -> all game JSON + art + audio (from public/)
 *   docs/assets/**             -> the engine bundle
 *
 * Every page uses relative URLs, so the whole folder can be dropped on GitHub
 * Pages, Netlify, or opened from a subdirectory without a rewrite rule.
 *
 * The per-game pages get `data-game` (which game to boot) and `data-root="..\/"`
 * (how far up the served root is) on <body>; src/main.ts reads both.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const entriesDir = join(rootDir, 'entries');

const template = readFileSync(join(rootDir, 'index.html'), 'utf8');
const index = JSON.parse(readFileSync(join(rootDir, 'public/games/index.json'), 'utf8'));
const games = Array.isArray(index.games) ? index.games : [];

if (!template.includes('<body>')) {
  throw new Error('index.html has no plain <body> tag to decorate');
}

/**
 * `prepare` writes the source entry pages Vite bundles; `finalize` moves the built
 * pages from docs/entries/ up into docs/<slug>/index.html. The emitted asset links
 * are already `../assets/...`, so the move keeps them valid.
 */
function prepare() {
  rmSync(entriesDir, { recursive: true, force: true });
  mkdirSync(entriesDir, { recursive: true });

  for (const slug of games) {
    if (!/^[a-z0-9][a-z0-9-]*$/i.test(slug)) {
      throw new Error(`game slug "${slug}" must be a plain folder name`);
    }
    const html = template.replace('<body>', `<body data-game="${slug}" data-root="../">`);
    writeFileSync(join(entriesDir, `${slug}.html`), html);
  }
  console.log(`[pages] wrote ${games.length} game entries: ${games.join(', ')}`);
}

function finalize() {
  const builtEntries = join(rootDir, 'docs/entries');
  if (!existsSync(builtEntries)) return;
  let moved = 0;
  for (const file of readdirSync(builtEntries)) {
    if (!file.endsWith('.html')) continue;
    const slug = file.replace(/\.html$/, '');
    const targetDir = join(rootDir, 'docs', slug);
    mkdirSync(targetDir, { recursive: true });
    renameSync(join(builtEntries, file), join(targetDir, 'index.html'));
    moved++;
  }
  rmSync(builtEntries, { recursive: true, force: true });
  console.log(`[pages] published ${moved} game folders under docs/`);
}

const phase = process.argv[2] ?? 'prepare';
if (phase === 'finalize') finalize();
else prepare();
