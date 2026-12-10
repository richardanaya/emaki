import { EmakiEngine } from './engine/Engine';
import { GameManifest, Verb } from './engine/schema';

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

function shortVerbLabel(manifest: GameManifest, key: string, fallback: string): string {
  const custom = manifest.ui.mobileVerbLabels?.[key];
  if (custom) return custom.toUpperCase();
  const full = manifest.ui.verbLabels?.[key];
  if (!full) return fallback;
  return full.split(/[ /]/)[0].slice(0, 6).toUpperCase();
}

function bindMobileControls(engine: EmakiEngine, manifest: GameManifest): void {
  const root = document.getElementById('mobile-controls');
  if (!root) return;

  const verbBtns = root.querySelectorAll<HTMLButtonElement>('[data-verb]');
  const bagBtn = root.querySelector<HTMLButtonElement>('[data-action="bag"]');
  const menuBtn = root.querySelector<HTMLButtonElement>('[data-action="settings"]');
  const dirBtns = root.querySelectorAll<HTMLButtonElement>('[data-dir]');

  verbBtns.forEach((btn) => {
    const verb = btn.dataset.verb as Verb;
    btn.textContent = shortVerbLabel(manifest, verb, verb.toUpperCase());
    btn.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      engine.selectVerb(verb);
    });
  });

  if (bagBtn) {
    bagBtn.textContent = shortVerbLabel(manifest, 'bag', 'BAG');
  }

  bagBtn?.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    engine.toggleBag();
  });

  menuBtn?.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    engine.toggleSettings();
  });

  dirBtns.forEach((btn) => {
    const dir = btn.dataset.dir as 'w' | 'a' | 's' | 'd';
    const press = (e: PointerEvent) => {
      e.preventDefault();
      btn.classList.add('active');
      engine.setVirtualKey(dir, true);
    };
    const release = () => {
      btn.classList.remove('active');
      engine.setVirtualKey(dir, false);
    };
    btn.addEventListener('pointerdown', press);
    btn.addEventListener('pointerup', release);
    btn.addEventListener('pointercancel', release);
    btn.addEventListener('pointerleave', release);
  });

  engine.setStateListener((verb, bagOpen, settingsOpen) => {
    verbBtns.forEach((btn) => {
      btn.classList.toggle('active', !bagOpen && !settingsOpen && btn.dataset.verb === verb);
    });
    bagBtn?.classList.toggle('active', bagOpen);
    menuBtn?.classList.toggle('active', settingsOpen);
  });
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
  bindMobileControls(engine, manifest);
}

void boot();
