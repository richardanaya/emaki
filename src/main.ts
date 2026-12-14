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
      backgroundUrl: resolvePath(gameBase, s.backgroundUrl)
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
  for (const key of Object.keys(m.scenes)) {
    m.scenes[key] = resolvePath(gameBase, m.scenes[key]);
  }
  return m;
}

async function boot(): Promise<void> {
  const canvas = document.getElementById('game-canvas') as HTMLCanvasElement;
  const crtOverlay = document.getElementById('crt-overlay');

  const params = new URLSearchParams(window.location.search);
  let gameSlug = params.get('game');

  if (!gameSlug) {
    const idxResp = await fetch('/games/index.json');
    const idx = (await idxResp.json()) as GamesIndex;
    gameSlug = idx.defaultGame;
  }

  const gameBase = `/games/${encodeURIComponent(gameSlug)}`;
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
