import { EmakiEngine } from './engine/Engine';
import type { GameManifest } from './engine/schema';

interface GamesIndex {
  defaultGame: string;
  games: string[];
}

function resolvePath(baseUrl: string, path: string): string {
  if (/^(https?:|\/|data:)/.test(path)) return path;
  return `${baseUrl.replace(/\/$/, '')}/${path.replace(/^\.\//, '')}`;
}

function normalizeManifestUrls(manifest: GameManifest, gameBase: string): GameManifest {
  const m = structuredClone(manifest);
  m.titleScreen.backgroundUrl = resolvePath(gameBase, m.titleScreen.backgroundUrl);
  if (m.faviconUrl) m.faviconUrl = resolvePath(gameBase, m.faviconUrl);
  if (m.introSlides) {
    m.introSlides = m.introSlides.map((s) => ({
      ...s,
      backgroundUrl: resolvePath(gameBase, s.backgroundUrl),
      audio: s.audio ? resolvePath(gameBase, s.audio) : undefined
    }));
  }
  if (m.bootScreens) {
    m.bootScreens = m.bootScreens.map((s) => ({
      ...s,
      background: s.background ? resolvePath(gameBase, s.background) : undefined
    }));
  }
  if (m.quitPrompt?.audio) {
    m.quitPrompt.audio = resolvePath(gameBase, m.quitPrompt.audio);
  }
  for (const key of Object.keys(m.sprites)) {
    m.sprites[key].url = resolvePath(gameBase, m.sprites[key].url);
  }
  for (const key of Object.keys(m.audio.sfx)) {
    m.audio.sfx[key] = resolvePath(gameBase, m.audio.sfx[key]);
  }
  for (const key of Object.keys(m.audio.music)) {
    m.audio.music[key] = resolvePath(gameBase, m.audio.music[key]);
  }
  if (m.audio.ambient) {
    for (const key of Object.keys(m.audio.ambient)) {
      m.audio.ambient[key] = resolvePath(gameBase, m.audio.ambient[key]);
    }
  }
  for (const key of Object.keys(m.scenes)) {
    m.scenes[key] = resolvePath(gameBase, m.scenes[key]);
  }
  return m;
}

/**
 * Where the served root sits relative to this page. The generated per-game pages
 * (dist/<slug>/index.html) declare `data-root="../"`; the root page uses "./".
 * Everything else is built from this, so the build works from any subfolder.
 */
function servedRoot(): string {
  const declared = document.body.dataset.root;
  const root = declared && declared.trim() !== '' ? declared.trim() : './';
  return root.endsWith('/') ? root : `${root}/`;
}

async function boot(): Promise<void> {
  const canvas = document.getElementById('game-canvas') as HTMLCanvasElement;
  const crtOverlay = document.getElementById('crt-overlay');
  const root = servedRoot();

  const params = new URLSearchParams(window.location.search);
  // A per-game page pins its game; ?game= still works on the root page.
  let gameSlug = document.body.dataset.game || params.get('game');

  if (!gameSlug) {
    const idxResp = await fetch(`${root}games/index.json`);
    const idx = (await idxResp.json()) as GamesIndex;
    gameSlug = idx.defaultGame;
  }

  const gameBase = `${root}games/${encodeURIComponent(gameSlug)}`;
  const resp = await fetch(`${gameBase}/game.json`);
  const rawManifest = (await resp.json()) as GameManifest;
  const manifest = normalizeManifestUrls(rawManifest, gameBase);

  document.title = `${manifest.title} - ${manifest.subtitle}`;
  if (manifest.faviconUrl) {
    const link = document.createElement('link');
    link.rel = 'icon';
    link.href = manifest.faviconUrl;
    document.head.appendChild(link);
  }

  const engine = new EmakiEngine(canvas, manifest, crtOverlay, gameBase);
}

void boot();
