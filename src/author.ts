/**
 * The Emaki workbench: place a scene's hotspots, walk-to points and walk patches
 * by looking at the room instead of guessing rects in a text file.
 *
 * It never writes to disk. It edits a scene in memory and hands back the JSON, so
 * the workbench can stay a static page with no server, no save API and no risk of
 * clobbering authored content.
 */
import type { HotspotDef, Point, Rect, SceneDefinition } from './engine/schema';

const W = 320;
const H = 200;
const SCALE = 2;
type Mode = 'select' | 'walkto' | 'patch' | 'unpatch';

interface GamesIndex {
  defaultGame: string;
  games: string[];
}

const $ = <T extends HTMLElement>(id: string): T =>
  document.getElementById(id) as T;

/** Assets in game data are either absolute URLs or game-folder-relative paths. */
function resolveUrl(path?: string): string | undefined {
  if (!path) return undefined;
  if (/^(https?:|\/|data:)/.test(path)) return path;
  return `/games/${state.game}/${path.replace(/^\.\//, '')}`;
}

const canvas = $<HTMLCanvasElement>('c');
const ctx = canvas.getContext('2d')!;
ctx.imageSmoothingEnabled = false;

const state = {
  game: '',
  sceneId: '',
  scene: null as SceneDefinition | null,
  baseBg: null as HTMLImageElement | null,
  layers: [] as HTMLImageElement[],
  walkmask: null as HTMLImageElement | null,
  walkData: null as Uint8ClampedArray | null,
  mode: 'select' as Mode,
  selected: -1,
  overlay: 'none' as 'none' | 'walk' | 'layers',
  drag: null as
    | {
        kind: 'move' | 'resize' | 'new';
        handle: string;
        startX: number;
        startY: number;
        rect: Rect;
      }
    | null,
  cursor: { x: 0, y: 0 },
  dirty: false
};

/* --------------------------------------------------------------- data access */


async function loadGame(slug: string): Promise<void> {
  state.game = slug;
  const manifest = await fetch(`/games/${slug}/game.json`).then((r) => r.json());
  const select = $<HTMLSelectElement>('scene');
  select.innerHTML = '';
  for (const id of Object.keys(manifest.scenes)) {
    const opt = document.createElement('option');
    opt.value = id;
    opt.textContent = (manifest.sceneNames?.[id] ?? id) + '  ·  ' + id;
    select.appendChild(opt);
  }
  const params = new URLSearchParams(location.search);
  const wanted = params.get('scene');
  select.value = wanted && manifest.scenes[wanted] ? wanted : Object.keys(manifest.scenes)[0];
  await loadScene(select.value);
}

async function loadScene(sceneId: string): Promise<void> {
  state.sceneId = sceneId;
  state.selected = -1;
  state.dirty = false;
  const manifest = await fetch(`/games/${state.game}/game.json`).then((r) => r.json());
  const path = resolveUrl(manifest.scenes[sceneId] as string)!;
  const raw = (await fetch(path).then((r) => r.json())) as SceneDefinition;
  // Keep the manifest-relative paths: this is what gets written back.
  state.scene = raw;

  const load = (src?: string): Promise<HTMLImageElement | null> =>
    new Promise((resolve) => {
      if (!src) return resolve(null);
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => resolve(null);
      img.src = src;
    });

  const assets = raw.assets;
  [state.baseBg, state.walkmask] = await Promise.all([
    load(resolveUrl(assets.baseBg)),
    load(resolveUrl(assets.walkmask))
  ]);
  state.layers = (
    await Promise.all((assets.layers ?? []).map((l) => load(resolveUrl(l.url))))
  ).filter((i): i is HTMLImageElement => Boolean(i));

  state.walkData = null;
  if (state.walkmask) {
    const off = document.createElement('canvas');
    off.width = W;
    off.height = H;
    const octx = off.getContext('2d')!;
    octx.drawImage(state.walkmask, 0, 0, W, H);
    state.walkData = octx.getImageData(0, 0, W, H).data;
  }

  history.replaceState(null, '', `?game=${state.game}&scene=${sceneId}`);
  const play = $<HTMLAnchorElement>('play');
  play.href = `/dev/?game=${state.game}&scene=${sceneId}&boot=0`;
  $('scene-info').textContent = `${sceneId} · ${raw.hotspots?.length ?? 0} hotspots`;
  log(`loaded ${sceneId}`);
  renderHotspotList();
  render();
}

function walkableAt(x: number, y: number): boolean {
  const scene = state.scene;
  if (!scene) return false;
  for (const r of scene.assets.walkmaskTweaks?.walkablePatches ?? []) {
    if (x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h) return true;
  }
  if (!state.walkData) return true;
  const i = (Math.round(y) * W + Math.round(x)) * 4;
  const d = state.walkData;
  return d[i] + d[i + 1] + d[i + 2] > 45;
}

/* -------------------------------------------------------------------- drawing */

function render(): void {
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.save();
  ctx.scale(SCALE, SCALE);
  if (state.baseBg) ctx.drawImage(state.baseBg, 0, 0, W, H);
  else {
    ctx.fillStyle = '#101010';
    ctx.fillRect(0, 0, W, H);
  }

  if (state.overlay === 'layers') {
    for (const img of state.layers) ctx.drawImage(img, 0, 0, W, H);
  }
  if (state.overlay === 'walk') drawWalkOverlay(ctx);

  // walkable patches are engine data, so they are always visible
  ctx.strokeStyle = 'rgba(80,220,120,0.85)';
  ctx.fillStyle = 'rgba(80,220,120,0.18)';
  for (const r of state.scene?.assets.walkmaskTweaks?.walkablePatches ?? []) {
    ctx.fillRect(r.x, r.y, r.w, r.h);
    ctx.strokeRect(r.x + 0.5, r.y + 0.5, r.w - 1, r.h - 1);
  }

  // autoWalk passages (cyan dashed lanes + mouth dots)
  for (const p of state.scene?.autoWalk ?? []) {
    const pts = [p.a, ...(p.lane ?? []), p.b];
    if (pts.length < 2) continue;
    ctx.save();
    ctx.strokeStyle = 'rgba(90, 225, 255, 0.9)';
    ctx.lineWidth = 1;
    ctx.setLineDash([3, 2]);
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
    ctx.stroke();
    ctx.restore();
    ctx.fillStyle = '#5ae1ff';
    ctx.fillRect(p.a.x - 2, p.a.y - 2, 4, 4);
    ctx.fillRect(p.b.x - 2, p.b.y - 2, 4, 4);
  }

  // walk-triggered regions (magenta dashed boxes)
  for (const tr of state.scene?.triggers ?? []) {
    const b = tr.bounds;
    ctx.save();
    ctx.strokeStyle = 'rgba(240, 110, 220, 0.85)';
    ctx.fillStyle = 'rgba(240, 110, 220, 0.12)';
    ctx.lineWidth = 1;
    ctx.setLineDash([2, 2]);
    ctx.fillRect(b.x, b.y, b.w, b.h);
    ctx.strokeRect(b.x + 0.5, b.y + 0.5, b.w - 1, b.h - 1);
    ctx.restore();
    ctx.font = '6px monospace';
    ctx.fillStyle = '#f8a8f0';
    ctx.fillText(`⚡${tr.id}`, b.x + 2, Math.max(7, b.y + 7));
  }

  // entity baseline sortY ticks (amber crosshairs)
  for (const ent of state.scene?.entities ?? []) {
    ctx.fillStyle = '#ffb84d';
    ctx.fillRect(ent.x - 3, ent.sortY, 7, 1);
    ctx.fillRect(ent.x, ent.y - 2, 1, 5);
  }

  (state.scene?.hotspots ?? []).forEach((h, i) => drawHotspot(ctx, h, i === state.selected));
  ctx.restore();
}

function drawWalkOverlay(c: CanvasRenderingContext2D): void {
  const data = state.walkData;
  if (!data) return;
  for (let y = 0; y < H; y += 1) {
    for (let x = 0; x < W; x += 1) {
      const i = (y * W + x) * 4;
      const on = data[i] + data[i + 1] + data[i + 2] > 45;
      if (!on) continue;
      c.fillStyle = 'rgba(60,190,255,0.20)';
      c.fillRect(x, y, 1, 1);
    }
  }
}

function drawHotspot(c: CanvasRenderingContext2D, h: HotspotDef, selected: boolean): void {
  const b = h.bounds;
  c.lineWidth = selected ? 1.5 : 1;
  c.strokeStyle = selected ? '#ffd479' : 'rgba(200,168,106,0.7)';
  c.fillStyle = selected ? 'rgba(255,212,121,0.12)' : 'rgba(200,168,106,0.05)';
  c.fillRect(b.x, b.y, b.w, b.h);
  c.strokeRect(b.x + 0.5, b.y + 0.5, b.w - 1, b.h - 1);
  if (h.walkTo) {
    c.fillStyle = '#ff6b3d';
    c.fillRect(h.walkTo.x - 1.5, h.walkTo.y - 1.5, 3, 3);
  }
  c.font = '7px monospace';
  c.fillStyle = selected ? '#fff1c9' : 'rgba(230,214,170,0.85)';
  c.fillText(h.id, b.x + 2, Math.max(7, b.y - 2));
  if (selected) {
    c.fillStyle = '#ffd479';
    for (const [hx, hy] of corners(b)) c.fillRect(hx - 2, hy - 2, 4, 4);
  }
}

function corners(r: Rect): Array<[number, number]> {
  return [
    [r.x, r.y],
    [r.x + r.w, r.y],
    [r.x, r.y + r.h],
    [r.x + r.w, r.y + r.h]
  ];
}

/* --------------------------------------------------------------------- input */

function toLogical(e: PointerEvent): Point {
  const rect = canvas.getBoundingClientRect();
  const x = ((e.clientX - rect.left) / rect.width) * canvas.width;
  const y = ((e.clientY - rect.top) / rect.height) * canvas.height;
  return { x: Math.round(x / SCALE), y: Math.round(y / SCALE) };
}

function hitHandle(pt: Point, r: Rect): string | null {
  for (const [i, [hx, hy]] of corners(r).entries()) {
    if (Math.abs(pt.x - hx) <= 5 && Math.abs(pt.y - hy) <= 5) return ['nw', 'ne', 'sw', 'se'][i];
  }
  return null;
}

function hotspotAt(pt: Point, skip = -1): number {
  const list = state.scene?.hotspots ?? [];
  for (let i = list.length - 1; i >= 0; i--) {
    if (i === skip) continue;
    const b = list[i].bounds;
    if (pt.x >= b.x && pt.x <= b.x + b.w && pt.y >= b.y && pt.y <= b.y + b.h) return i;
  }
  // Grabbing a selected hotspot anywhere near its edge beats grabbing nothing.
  if (skip >= 0 && list[skip]) {
    const b = list[skip].bounds;
    const pad = 4;
    if (
      pt.x >= b.x - pad &&
      pt.x <= b.x + b.w + pad &&
      pt.y >= b.y - pad &&
      pt.y <= b.y + b.h + pad
    )
      return skip;
  }
  return -1;
}

canvas.addEventListener('pointerdown', (e) => {
  const pt = toLogical(e);
  canvas.setPointerCapture(e.pointerId);
  const scene = state.scene;
  if (!scene) return;

  if (state.mode === 'walkto') {
    const hs = scene.hotspots[state.selected] ?? scene.hotspots[hotspotAt(pt)];
    if (hs) {
      hs.walkTo = { x: pt.x, y: pt.y };
      markDirty();
      log(`walkTo ${hs.id} → ${pt.x},${pt.y} (${walkableAt(pt.x, pt.y) ? 'walkable' : 'NOT walkable'})`);
    }
    return;
  }
  if (state.mode === 'patch' || state.mode === 'unpatch') {
    scene.assets.walkmaskTweaks ??= {};
    const patches = (scene.assets.walkmaskTweaks.walkablePatches ??= []);
    if (state.mode === 'patch') {
      patches.push({ x: pt.x - 4, y: pt.y - 4, w: 8, h: 8 });
    } else {
      const idx = patches.findIndex(
        (r) => pt.x >= r.x && pt.x < r.x + r.w && pt.y >= r.y && pt.y < r.y + r.h
      );
      if (idx >= 0) patches.splice(idx, 1);
    }
    markDirty();
    render();
    return;
  }

  const idx = hotspotAt(pt, state.selected);
  if (idx < 0) {
    state.selected = -1;
    renderHotspotList();
    renderInspector();
    render();
    return;
  }
  state.selected = idx;
  const h = scene.hotspots[idx];
  const handle = hitHandle(pt, h.bounds);
  state.drag = {
    kind: handle ? 'resize' : 'move',
    handle: handle ?? '',
    startX: pt.x,
    startY: pt.y,
    rect: { ...h.bounds }
  };
  renderHotspotList();
  renderInspector();
  render();
});

canvas.addEventListener('pointermove', (e) => {
  const pt = toLogical(e);
  state.cursor = pt;
  const inside = pt.x >= 0 && pt.x < W && pt.y >= 0 && pt.y < H;
  $('coords').textContent = inside ? `x ${pt.x}  y ${pt.y}` : '—';
  $('probe').textContent = inside
    ? walkableAt(pt.x, pt.y)
      ? 'walkable'
      : 'not walkable'
    : '';

  const drag = state.drag;
  const scene = state.scene;
  if (!drag || !scene) return;
  const h = scene.hotspots[state.selected];
  if (!h) return;
  const dx = pt.x - drag.startX;
  const dy = pt.y - drag.startY;
  const r = drag.rect;
  if (drag.kind === 'move') {
    h.bounds.x = clamp(r.x + dx, 0, W - r.w);
    h.bounds.y = clamp(r.y + dy, 0, H - r.h);
  } else {
    const left = drag.handle.includes('w');
    const top = drag.handle.includes('n');
    let x1 = left ? Math.min(r.x + r.w - 1, r.x + dx) : r.x;
    let y1 = top ? Math.min(r.y + r.h - 1, r.y + dy) : r.y;
    let x2 = left ? r.x + r.w : Math.max(r.x + 1, r.x + r.w + dx);
    let y2 = top ? r.y + r.h : Math.max(r.y + 1, r.y + r.h + dy);
    x1 = clamp(x1, 0, W - 1);
    y1 = clamp(y1, 0, H - 1);
    x2 = clamp(x2, x1 + 1, W);
    y2 = clamp(y2, y1 + 1, H);
    h.bounds.x = Math.round(x1);
    h.bounds.y = Math.round(y1);
    h.bounds.w = Math.round(x2 - x1);
    h.bounds.h = Math.round(y2 - y1);
  }
  markDirty();
  renderInspector();
  render();
});

canvas.addEventListener('pointerup', () => {
  state.drag = null;
});

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, Math.round(v)));
}

/* ----------------------------------------------------------------- inspector */

function renderHotspotList(): void {
  const ul = $('hotspots');
  ul.innerHTML = '';
  (state.scene?.hotspots ?? []).forEach((h, i) => {
    const li = document.createElement('li');
    li.className = i === state.selected ? 'sel' : '';
    const flags: string[] = [h.kind ?? 'object'];
    if (!h.onLook) flags.push('no-look');
    if (!h.walkTo) flags.push('no-walkTo');
    li.innerHTML = `${h.id} <small>${flags.join(' · ')}</small>`;
    li.onclick = () => {
      state.selected = i;
      renderHotspotList();
      renderInspector();
      render();
    };
    ul.appendChild(li);
  });
}

function field(label: string, value: string, onChange: (v: string) => void, type = 'text') {
  const label_ = document.createElement('label');
  label_.className = 'row';
  label_.textContent = label;
  const input = document.createElement('input');
  input.type = type;
  input.value = value;
  input.oninput = () => onChange(input.value);
  label_.appendChild(input);
  return label_;
}

function renderInspector(): void {
  const box = $('fields');
  const scene = state.scene;
  if (!scene || state.selected < 0 || !scene.hotspots[state.selected]) {
    box.className = 'hint';
    box.textContent = 'Select a hotspot to edit it.';
    return;
  }
  box.className = '';
  box.innerHTML = '';
  const h = scene.hotspots[state.selected];
  box.appendChild(field('id', h.id, (v) => ((h.id = v), markDirty(), renderHotspotList())));
  box.appendChild(field('name', h.name, (v) => ((h.name = v), markDirty())));

  const kind = document.createElement('label');
  kind.className = 'row';
  kind.textContent = 'kind';
  const select = document.createElement('select');
  for (const k of ['person', 'object', 'exit']) {
    const opt = document.createElement('option');
    opt.value = k;
    opt.textContent = k;
    select.appendChild(opt);
  }
  select.value = h.kind ?? 'object';
  select.onchange = () => {
    h.kind = select.value as HotspotDef['kind'];
    markDirty();
    renderHotspotList();
  };
  kind.appendChild(select);
  box.appendChild(kind);

  box.appendChild(field('speaker', h.speaker ?? '', (v) => ((h.speaker = v || undefined), markDirty())));
  box.appendChild(field('portrait', h.portrait ?? '', (v) => ((h.portrait = v || undefined), markDirty())));

  const rect = document.createElement('div');
  rect.className = 'hint';
  const b = h.bounds;
  rect.textContent = `bounds ${b.x},${b.y} ${b.w}×${b.h}` +
    (h.walkTo ? `  walkTo ${h.walkTo.x},${h.walkTo.y}` : '  (no walkTo)');
  box.appendChild(rect);

  const verbs = document.createElement('div');
  verbs.className = 'hint';
  verbs.style.marginTop = '6px';
  verbs.textContent = `handlers: ${['onLook', 'onHand', 'onTalk', 'onFlirt', 'onWalk']
    .filter((k) => (h as unknown as Record<string, unknown>)[k])
    .join(' ')}${h.onUseItem ? ' onUseItem' : ''}`;
  box.appendChild(verbs);
}

function markDirty(): void {
  state.dirty = true;
  $('status').textContent = 'unsaved edits (export the JSON)';
}

function log(msg: string): void {
  const el = $('log');
  el.textContent = msg;
}

/* ------------------------------------------------------------------ commands */

function setMode(mode: Mode): void {
  state.mode = mode;
  for (const btn of Array.from(document.querySelectorAll('[data-mode]'))) {
    btn.classList.toggle('on', (btn as HTMLElement).dataset.mode === mode);
  }
  canvas.style.cursor = mode === 'select' ? 'default' : 'crosshair';
}

$('add').onclick = () => {
  const scene = state.scene;
  if (!scene) return;
  scene.hotspots ??= [];
  const n = scene.hotspots.length + 1;
  scene.hotspots.push({
    id: `hotspot_${n}`,
    name: 'New Hotspot',
    kind: 'object',
    bounds: { x: 140, y: 150, w: 32, h: 18 },
    walkTo: { x: 156, y: 168 }
  });
  state.selected = scene.hotspots.length - 1;
  markDirty();
  renderHotspotList();
  renderInspector();
  render();
};

$('dup').onclick = () => {
  const scene = state.scene;
  if (!scene || state.selected < 0) return;
  const src = scene.hotspots[state.selected];
  const copy = structuredClone(src);
  copy.id = src.id + '_copy';
  copy.bounds = { ...src.bounds, x: Math.min(W - src.bounds.w, src.bounds.x + 6) };
  scene.hotspots.push(copy);
  state.selected = scene.hotspots.length - 1;
  markDirty();
  renderHotspotList();
  renderInspector();
  render();
};

$('del').onclick = () => {
  const scene = state.scene;
  if (!scene || state.selected < 0) return;
  scene.hotspots.splice(state.selected, 1);
  state.selected = Math.min(state.selected, scene.hotspots.length - 1);
  markDirty();
  renderHotspotList();
  renderInspector();
  render();
};

$('overlay-walk').onclick = () => {
  state.overlay = state.overlay === 'walk' ? 'none' : 'walk';
  $('overlay-pill').textContent = 'OVERLAY: ' + state.overlay.toUpperCase();
  render();
};
$('overlay-layers').onclick = () => {
  state.overlay = state.overlay === 'layers' ? 'none' : 'layers';
  $('overlay-pill').textContent = 'OVERLAY: ' + state.overlay.toUpperCase();
  render();
};

const sceneJson = (): string => JSON.stringify(state.scene, null, 2) + '\n';

$('copy').onclick = async () => {
  await navigator.clipboard.writeText(sceneJson());
  $('status').textContent = 'scene JSON copied';
};

$('save').onclick = () => {
  const blob = new Blob([sceneJson()], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = state.sceneId + '.json';
  a.click();
  URL.revokeObjectURL(a.href);
  $('status').textContent = 'downloaded ' + state.sceneId + '.json';
};

for (const btn of Array.from(document.querySelectorAll('[data-mode]'))) {
  btn.addEventListener('click', () =>
    setMode((btn as HTMLElement).dataset.mode as Mode)
  );
}

window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') setMode('select');
  if ((e.metaKey || e.ctrlKey) && e.key === 's') {
    e.preventDefault();
    $<HTMLButtonElement>('save').click();
  }
  if (e.key === 'v') setMode('select');
  if (e.key === 'w') setMode('walkto');
});

$<HTMLSelectElement>('scene').onchange = (e) => {
  const target = e.target as HTMLSelectElement;
  if (state.dirty && !confirm('Discard unsaved hotspot edits?')) {
    target.value = state.sceneId;
    return;
  }
  void loadScene(target.value);
};

$<HTMLSelectElement>('game').onchange = (e) => {
  if (state.dirty && !confirm('Discard unsaved hotspot edits?')) {
    (e.target as HTMLSelectElement).value = state.game;
    return;
  }
  void loadGame((e.target as HTMLSelectElement).value);
};

async function boot(): Promise<void> {
  const index = (await fetch('/games/index.json').then((r) => r.json())) as GamesIndex;
  const select = $<HTMLSelectElement>('game');
  for (const slug of index.games) {
    const opt = document.createElement('option');
    opt.value = slug;
    opt.textContent = slug;
    select.appendChild(opt);
  }
  const params = new URLSearchParams(location.search);
  const game = params.get('game') ?? index.defaultGame;
  select.value = game;
  await loadGame(game);
}

void boot();