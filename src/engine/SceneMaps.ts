import { AutoWalkPassageDef, Point, PointLightDef, SceneAssetsDef } from './schema';

const LW = 320;
const LH = 200;
export const RW = 640;
export const RH = 400;

export interface OccluderLayer {
  id: string;
  sortY: number;
  canvas: HTMLCanvasElement;
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`Failed to load ${url}`));
    img.src = url;
  });
}

function imageToCanvas(img: HTMLImageElement, w: number, h: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d')!;
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(img, 0, 0, w, h);
  return c;
}

function rainbowToDepth(r: number, g: number, b: number): number {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  if (r > 230 && g > 230 && b > 230) return 1.0;
  if (d < 10) return max / 255;

  let h = 0;
  if (max === r) {
    h = ((g - b) / d) % 6;
  } else if (max === g) {
    h = (b - r) / d + 2;
  } else {
    h = (r - g) / d + 4;
  }
  if (h < 0) h += 6;
  return Math.min(1, Math.max(0, h / 5.2));
}

/** Where a point falls on a polyline: segment index, fraction along it, distance. */
export interface PolylineHit {
  index: number;
  t: number;
  point: Point;
  dist: number;
}

export function projectOnPolyline(p: Point, pts: Point[]): PolylineHit {
  let best: PolylineHit = { index: 0, t: 0, point: pts[0], dist: Infinity };
  for (let i = 0; i < pts.length - 1; i++) {
    const ax = pts[i].x;
    const ay = pts[i].y;
    const bx = pts[i + 1].x;
    const by = pts[i + 1].y;
    const dx = bx - ax;
    const dy = by - ay;
    const len2 = dx * dx + dy * dy;
    const raw = len2 > 0 ? ((p.x - ax) * dx + (p.y - ay) * dy) / len2 : 0;
    const t = Math.max(0, Math.min(1, raw));
    const px = ax + dx * t;
    const py = ay + dy * t;
    const dist = Math.hypot(p.x - px, p.y - py);
    if (dist < best.dist) best = { index: i, t, point: { x: px, y: py }, dist };
  }
  return best;
}

/**
 * Resolve an authored passage for a walk, or null when the click is just normal
 * pathfinding. A passage is taken when the click lands on one of its mouths from the
 * far side, or when the player is already standing on its lane (so clicking anywhere
 * past the far mouth — e.g. the beach from the stairs — rides the lane out).
 */
export function planPassageRoute(
  passages: AutoWalkPassageDef[] | undefined,
  from: Point,
  dest: Point
): Point[] | null {
  for (const passage of passages ?? []) {
    const pts = [passage.a, ...(passage.lane ?? []), passage.b];
    if (pts.length < 2) continue;
    const radius = passage.radius ?? 20;
    const onLane = passage.onLane ?? 16;
    const fromA = Math.hypot(from.x - passage.a.x, from.y - passage.a.y);
    const fromB = Math.hypot(from.x - passage.b.x, from.y - passage.b.y);
    const destA = Math.hypot(dest.x - passage.a.x, dest.y - passage.a.y);
    const destB = Math.hypot(dest.x - passage.b.x, dest.y - passage.b.y);
    const hit = projectOnPolyline(from, pts);
    // A click that lands on the lane itself needs no authored detour.
    const destOnLane = projectOnPolyline(dest, pts).dist <= onLane;

    if (hit.dist <= onLane && !destOnLane) {
      // Standing on the passage: ride it toward whichever mouth the click is past.
      const toA = destA <= destB;
      const route: Point[] = [];
      if (toA) {
        if (hit.t > 0.02) route.push(hit.point);
        for (let i = hit.index; i >= 0; i--) route.push(pts[i]);
      } else {
        if (hit.t < 0.98) route.push(hit.point);
        for (let i = hit.index + 1; i < pts.length; i++) route.push(pts[i]);
      }
      if (route.length > 0) return route;
      continue;
    }

    if (destB <= radius && fromA + 8 < fromB) return pts.map((p) => ({ ...p }));
    if (destA <= radius && fromB + 8 < fromA) return pts.slice().reverse().map((p) => ({ ...p }));
  }
  return null;
}

export class SceneMaps {
  public baseBgCanvas: HTMLCanvasElement | null = null;
  public occluders: OccluderLayer[] = [];
  public depthBuffer: Float32Array | null = null;
  public smoothScaleBuffer: Float32Array | null = null;
  public normalBuffer: Float32Array | null = null;
  public walkGrid: Uint8Array | null = null;
  public lights: PointLightDef[] = [];

  public depthImg: HTMLImageElement | null = null;
  public normalImg: HTMLImageElement | null = null;
  public walkImg: HTMLImageElement | null = null;

  public scaleMode: 'perspective' | 'fixed' = 'perspective';
  public fixedScale = 1.0;

  /** Distance (in cells, capped at 6) from each walkable cell to the nearest blocked one. */
  private clearance: Uint8Array | null = null;

  // Reusable A* scratch buffers (the grid is tiny, but clicks should never allocate).
  private pathG = new Float32Array(LW * LH);
  private pathParent = new Int32Array(LW * LH);
  private pathSeen = new Int32Array(LW * LH);
  private pathClosed = new Uint8Array(LW * LH);
  private pathStamp = 0;

  public ready = false;

  public async load(
    assets: SceneAssetsDef,
    scaleMode: 'perspective' | 'fixed' = 'perspective',
    fixedScale = 1.0
  ): Promise<void> {
    this.scaleMode = scaleMode;
    this.fixedScale = fixedScale;
    this.lights = assets.lights ?? [];
    const baseImg = await loadImage(assets.baseBg);
    this.baseBgCanvas = imageToCanvas(baseImg, RW, RH);

    if (assets.layers) {
      const loaded: OccluderLayer[] = [];
      await Promise.all(
        assets.layers.map(async (layerDef) => {
          const img = await loadImage(layerDef.url);
          const full = imageToCanvas(img, RW, RH);
          if (layerDef.splitY) {
            const splitRy = layerDef.splitY.threshold * 2;
            const topC = document.createElement('canvas');
            topC.width = RW;
            topC.height = RH;
            topC.getContext('2d')!.drawImage(full, 0, 0, RW, splitRy, 0, 0, RW, splitRy);

            const botC = document.createElement('canvas');
            botC.width = RW;
            botC.height = RH;
            botC
              .getContext('2d')!
              .drawImage(full, 0, splitRy, RW, RH - splitRy, 0, splitRy, RW, RH - splitRy);

            loaded.push({
              id: `${layerDef.id}_top`,
              sortY: layerDef.splitY.topSortY,
              canvas: topC
            });
            loaded.push({
              id: `${layerDef.id}_bottom`,
              sortY: layerDef.splitY.bottomSortY,
              canvas: botC
            });
          } else {
            loaded.push({
              id: layerDef.id,
              sortY: layerDef.sortY,
              canvas: full
            });
          }
        })
      );
      loaded.sort((a, b) => a.sortY - b.sortY);
      this.occluders = loaded;
    }

    if (assets.depth) {
      const dImg = await loadImage(assets.depth);
      this.depthImg = dImg;
      const dCanvas = imageToCanvas(dImg, LW, LH);
      const dData = dCanvas.getContext('2d')!.getImageData(0, 0, LW, LH).data;
      const buf = new Float32Array(LW * LH);
      for (let i = 0; i < LW * LH; i++) {
        const idx = i * 4;
        buf[i] = rainbowToDepth(dData[idx], dData[idx + 1], dData[idx + 2]);
      }
      this.depthBuffer = buf;
    }

    if (assets.normals) {
      const nImg = await loadImage(assets.normals);
      this.normalImg = nImg;
      // Store normals at logical 320x200 resolution: 4x less RAM and 4x faster lighting!
      const nCanvas = imageToCanvas(nImg, LW, LH);
      const nData = nCanvas.getContext('2d')!.getImageData(0, 0, LW, LH).data;
      const buf = new Float32Array(LW * LH * 3);
      for (let i = 0; i < LW * LH; i++) {
        const idx = i * 4;
        const nx = (nData[idx] / 255) * 2 - 1;
        const ny = (nData[idx + 1] / 255) * 2 - 1;
        const nz = (nData[idx + 2] / 255) * 2 - 1;
        const len = Math.hypot(nx, ny, nz) || 1;
        buf[i * 3] = nx / len;
        buf[i * 3 + 1] = ny / len;
        buf[i * 3 + 2] = nz / len;
      }
      this.normalBuffer = buf;
    }

    if (assets.walkmask) {
      const wImg = await loadImage(assets.walkmask);
      this.walkImg = wImg;
      const wCanvas = imageToCanvas(wImg, LW, LH);
      const wData = wCanvas.getContext('2d')!.getImageData(0, 0, LW, LH).data;
      const grid = new Uint8Array(LW * LH);
      const isCyanBridge = new Uint8Array(LW * LH);

      for (let y = 24; y < LH; y++) {
        for (let x = 0; x < LW; x++) {
          const i = y * LW + x;
          const idx = i * 4;
          const r = wData[idx];
          const g = wData[idx + 1];
          const b = wData[idx + 2];
          if (r + g + b > 45) {
            grid[i] = 1;
            if (g > 160 && b > 160 && r < 100) {
              isCyanBridge[i] = 1;
            }
          }
        }
      }

      const tweaks = assets.walkmaskTweaks;
      if (tweaks?.cyanBridgeTrimBottomPx && tweaks.cyanBridgeTrimBottomPx > 0) {
        const startX = tweaks.cyanBridgeTrimStartX ?? 0;
        const trimPx = tweaks.cyanBridgeTrimBottomPx;
        for (let x = startX; x < LW; x++) {
          let bottomY = -1;
          for (let y = LH - 1; y >= 24; y--) {
            if (isCyanBridge[y * LW + x] === 1) {
              bottomY = y;
              break;
            }
          }
          if (bottomY !== -1) {
            for (let dy = 0; dy < trimPx; dy++) {
              const yy = bottomY - dy;
              if (yy >= 24 && isCyanBridge[yy * LW + x] === 1) {
                grid[yy * LW + x] = 0;
              }
            }
          }
        }
      }

      if (tweaks?.walkablePatches) {
        for (const patch of tweaks.walkablePatches) {
          for (let y = patch.y; y < patch.y + patch.h; y++) {
            for (let x = patch.x; x < patch.x + patch.w; x++) {
              if (x >= 0 && x < LW && y >= 24 && y < LH) {
                grid[y * LW + x] = 1;
              }
            }
          }
        }
      }

      this.walkGrid = grid;
      this.buildClearance();
    }

    this.buildSmoothScaleBuffer();
    this.ready = true;
  }

  private buildSmoothScaleBuffer(): void {
    const out = new Float32Array(LW * LH);
    const R = 10;

    for (let y = 24; y < LH; y++) {
      const yScale = 0.36 + ((y - 80) / 115) * 0.66;
      for (let x = 0; x < LW; x++) {
        let finalScale = yScale;
        if (this.depthBuffer) {
          const samples: number[] = [];
          for (let dy = -R; dy <= R; dy += 2) {
            const ny = y + dy;
            if (ny < 24 || ny >= LH) continue;
            for (let dx = -R; dx <= R; dx += 2) {
              const nx = x + dx;
              if (nx < 0 || nx >= LW) continue;
              const idx = ny * LW + nx;
              if (!this.walkGrid || this.walkGrid[idx] === 1) {
                samples.push(this.depthBuffer[idx]);
              }
            }
          }
          if (samples.length > 0) {
            samples.sort((a, b) => a - b);
            const medianDepth = samples[Math.floor(samples.length / 2)];
            const depthScale = 1.08 - medianDepth * 0.78;
            finalScale = yScale * 0.7 + depthScale * 0.3;
          }
        }
        out[y * LW + x] = Math.max(0.38, Math.min(1.04, finalScale));
      }
    }

    const blurred = new Float32Array(LW * LH);
    const BR = 4;
    for (let y = 24; y < LH; y++) {
      for (let x = 0; x < LW; x++) {
        let sum = 0;
        let cnt = 0;
        for (let dy = -BR; dy <= BR; dy++) {
          const ny = y + dy;
          if (ny < 24 || ny >= LH) continue;
          for (let dx = -BR; dx <= BR; dx++) {
            const nx = x + dx;
            if (nx < 0 || nx >= LW) continue;
            sum += out[ny * LW + nx];
            cnt++;
          }
        }
        blurred[y * LW + x] = cnt > 0 ? sum / cnt : out[y * LW + x];
      }
    }

    this.smoothScaleBuffer = blurred;
  }

  public isWalkable(x: number, y: number): boolean {
    if (!this.walkGrid) return y >= 85 && y <= 195;
    const ix = Math.max(0, Math.min(LW - 1, Math.round(x)));
    const iy = Math.max(24, Math.min(LH - 1, Math.round(y)));
    return this.walkGrid[iy * LW + ix] === 1;
  }

  public getScaleAt(x: number, y: number): number {
    if (this.scaleMode === 'fixed') {
      return this.fixedScale;
    }
    if (!this.smoothScaleBuffer) {
      return Math.max(0.38, Math.min(1.04, 0.36 + ((y - 80) / 115) * 0.66));
    }
    const cx = Math.max(0, Math.min(LW - 2, x));
    const cy = Math.max(24, Math.min(LH - 2, y));
    const x0 = Math.floor(cx);
    const y0 = Math.floor(cy);
    const fx = cx - x0;
    const fy = cy - y0;
    const b = this.smoothScaleBuffer;
    const s00 = b[y0 * LW + x0];
    const s10 = b[y0 * LW + x0 + 1];
    const s01 = b[(y0 + 1) * LW + x0];
    const s11 = b[(y0 + 1) * LW + x0 + 1];
    const top = s00 + (s10 - s00) * fx;
    const bot = s01 + (s11 - s01) * fx;
    return top + (bot - top) * fy;
  }

  /**
   * Breadth-first flood from every blocked cell, so pathing can prefer the middle of
   * the walkable area over hugging the water line or a rock edge.
   */
  private buildClearance(): void {
    const grid = this.walkGrid;
    if (!grid) {
      this.clearance = null;
      return;
    }
    const N = LW * LH;
    const dist = new Uint8Array(N).fill(255);
    const queue: number[] = [];
    for (let i = 0; i < N; i++) {
      if (grid[i] === 0) {
        dist[i] = 0;
        queue.push(i);
      }
    }
    let head = 0;
    while (head < queue.length) {
      const cur = queue[head++];
      const d = dist[cur];
      if (d >= 6) continue;
      const cx = cur % LW;
      const cy = (cur - cx) / LW;
      for (let k = 0; k < 4; k++) {
        const nx = cx + (k === 0 ? 1 : k === 1 ? -1 : 0);
        const ny = cy + (k === 2 ? 1 : k === 3 ? -1 : 0);
        if (nx < 0 || nx >= LW || ny < 0 || ny >= LH) continue;
        const ni = ny * LW + nx;
        if (dist[ni] > d + 1) {
          dist[ni] = d + 1;
          queue.push(ni);
        }
      }
    }
    this.clearance = dist;
  }

  public findNearestWalkable(x: number, y: number): Point {
    const sx = Math.max(0, Math.min(LW - 1, Math.round(x)));
    const sy = Math.max(24, Math.min(LH - 1, Math.round(y)));
    if (this.isWalkable(sx, sy)) return { x: sx, y: sy };

    let bestDist = Infinity;
    let best: Point = { x: sx, y: sy };
    for (let r = 2; r < 140; r += 2) {
      for (let dy = -r; dy <= r; dy += 2) {
        for (let dx = -r; dx <= r; dx += 2) {
          if (Math.abs(dx) !== r && Math.abs(dy) !== r) continue;
          const nx = sx + dx;
          const ny = sy + dy;
          if (nx >= 0 && nx < LW && ny >= 24 && ny < LH && this.isWalkable(nx, ny)) {
            const d = dx * dx + dy * dy;
            if (d < bestDist) {
              bestDist = d;
              best = { x: nx, y: ny };
            }
          }
        }
      }
      if (bestDist < Infinity) return best;
    }
    return best;
  }

  private cellOk(x: number, y: number): boolean {
    if (!this.walkGrid) return false;
    if (x < 0 || x >= LW || y < 24 || y >= LH) return false;
    return this.walkGrid[y * LW + x] === 1;
  }

  /**
   * Voxel line of sight between two walk-grid cells: every cell the segment crosses
   * must be walkable, and a diagonal step may not squeeze between two blocked cells.
   */
  public lineClear(a: Point, b: Point): boolean {
    let x = Math.round(a.x);
    let y = Math.round(a.y);
    const tx = Math.round(b.x);
    const ty = Math.round(b.y);
    const dx = Math.abs(tx - x);
    const dy = Math.abs(ty - y);
    const sx = tx > x ? 1 : -1;
    const sy = ty > y ? 1 : -1;
    let err = dx - dy;
    let guard = dx + dy + 4;
    while (guard-- > 0) {
      if (!this.cellOk(x, y)) return false;
      if (x === tx && y === ty) return true;
      const e2 = 2 * err;
      let stepX = false;
      let stepY = false;
      if (e2 > -dy) {
        err -= dy;
        x += sx;
        stepX = true;
      }
      if (e2 < dx) {
        err += dx;
        y += sy;
        stepY = true;
      }
      if (stepX && stepY && !this.cellOk(x, y - sy) && !this.cellOk(x - sx, y)) return false;
    }
    return false;
  }

  /**
   * String pulling: replace the 8-way BFS staircase with the fewest straight segments
   * that keep line of sight over walkable cells.
   */
  private smoothPath(start: Point, raw: Point[]): Point[] {
    if (raw.length <= 2) return raw;
    const out: Point[] = [];
    let anchor = start;
    let i = 0;
    while (i < raw.length) {
      let j = raw.length - 1;
      for (; j > i; j--) {
        if (this.lineClear(anchor, raw[j])) break;
      }
      out.push(raw[j]);
      anchor = raw[j];
      i = j + 1;
    }
    return out;
  }

  public findPath(x0: number, y0: number, x1: number, y1: number): Point[] {
    const start = this.findNearestWalkable(x0, y0);
    const goal = this.findNearestWalkable(x1, y1);
    const grid = this.walkGrid;
    if (!grid) return [goal];

    const sx = start.x;
    const sy = start.y;
    const gx = goal.x;
    const gy = goal.y;

    if (sx === gx && sy === gy) return [{ x: gx, y: gy }];

    const stamp = ++this.pathStamp;
    const g = this.pathG;
    const parent = this.pathParent;
    const seen = this.pathSeen;
    const closed = this.pathClosed;
    const clearance = this.clearance;

    const startIdx = sy * LW + sx;
    const goalIdx = gy * LW + gx;
    seen[startIdx] = stamp;
    g[startIdx] = 0;
    parent[startIdx] = -1;
    closed[startIdx] = 0;

    // Octile heuristic: admissible for the 1 / √2 step costs below.
    const heuristic = (ax: number, ay: number): number => {
      const hx = Math.abs(ax - gx);
      const hy = Math.abs(ay - gy);
      return hx + hy + (Math.SQRT2 - 2) * Math.min(hx, hy);
    };

    // Binary min-heap on f-score.
    const heapI: number[] = [];
    const heapF: number[] = [];
    const push = (idx: number, f: number): void => {
      let i = heapI.length;
      heapI.push(idx);
      heapF.push(f);
      while (i > 0) {
        const p = (i - 1) >> 1;
        if (heapF[p] <= heapF[i]) break;
        const ti = heapI[p];
        const tf = heapF[p];
        heapI[p] = heapI[i];
        heapF[p] = heapF[i];
        heapI[i] = ti;
        heapF[i] = tf;
        i = p;
      }
    };
    const pop = (): number => {
      const top = heapI[0];
      const lastI = heapI.pop()!;
      const lastF = heapF.pop()!;
      const n = heapI.length;
      if (n > 0) {
        heapI[0] = lastI;
        heapF[0] = lastF;
        let i = 0;
        for (;;) {
          const l = i * 2 + 1;
          const r = l + 1;
          let m = i;
          if (l < n && heapF[l] < heapF[m]) m = l;
          if (r < n && heapF[r] < heapF[m]) m = r;
          if (m === i) break;
          const ti = heapI[m];
          const tf = heapF[m];
          heapI[m] = heapI[i];
          heapF[m] = heapF[i];
          heapI[i] = ti;
          heapF[i] = tf;
          i = m;
        }
      }
      return top;
    };

    push(startIdx, heuristic(sx, sy));

    const dirs = [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
      [1, 1],
      [-1, 1],
      [1, -1],
      [-1, -1]
    ];

    let found = false;
    while (heapI.length > 0) {
      const cur = pop();
      if (closed[cur] === 1) continue;
      if (cur === goalIdx) {
        found = true;
        break;
      }
      closed[cur] = 1;
      const cx = cur % LW;
      const cy = (cur - cx) / LW;
      for (let d = 0; d < dirs.length; d++) {
        const nx = cx + dirs[d][0];
        const ny = cy + dirs[d][1];
        if (nx < 0 || nx >= LW || ny < 24 || ny >= LH) continue;
        const nIdx = ny * LW + nx;
        if (grid[nIdx] === 0) continue;
        const diag = dirs[d][0] !== 0 && dirs[d][1] !== 0;
        if (diag && grid[cy * LW + nx] === 0 && grid[ny * LW + cx] === 0) continue;
        if (seen[nIdx] === stamp && closed[nIdx] === 1) continue;

        // A small clearance toll keeps routes off the surf line and rock edges.
        const c = clearance ? clearance[nIdx] : 255;
        const toll = c <= 1 ? 2.5 : c === 2 ? 1.0 : c === 3 ? 0.3 : 0;
        const tentative = g[cur] + (diag ? Math.SQRT2 : 1) + toll;

        if (seen[nIdx] !== stamp) {
          seen[nIdx] = stamp;
          g[nIdx] = Infinity;
          parent[nIdx] = -1;
          closed[nIdx] = 0;
        }
        if (tentative < g[nIdx]) {
          g[nIdx] = tentative;
          parent[nIdx] = cur;
          push(nIdx, tentative + heuristic(nx, ny));
        }
      }
    }

    if (!found) return [goal];

    const raw: Point[] = [];
    let cur = goalIdx;
    while (cur !== -1 && cur !== startIdx) {
      raw.push({ x: cur % LW, y: (cur - (cur % LW)) / LW });
      cur = parent[cur];
    }
    raw.reverse();
    return this.smoothPath(start, raw);
  }

  public applyTwilightLighting(
    pixels: Uint8ClampedArray,
    lightXLogical: number,
    lightYLogical: number,
    elapsed = 0
  ): void {
    if (!this.normalBuffer) return;
    const norms = this.normalBuffer;
    const lights = [
      {
        x: lightXLogical,
        y: lightYLogical,
        r: 1.0,
        g: 0.82,
        b: 0.5,
        radius: 98,
        power: 1.15
      },
      ...this.lights.map((L, idx) => ({
        x: L.x,
        y: L.y,
        r: L.r,
        g: L.g,
        b: L.b,
        radius: L.radius,
        // Gentle torch/lantern flicker so twilight rooms breathe
        power: L.power * (0.94 + 0.06 * Math.sin(elapsed * 7.2 + idx * 2.3))
      }))
    ];

    // Evaluate lighting at 320x200 logical pixels and apply to each 2x2 SVGA pixel block (4x faster!)
    for (let ly = 0; ly < LH; ly++) {
      const ry0 = ly * 2;
      const ry1 = ry0 + 1;
      for (let lx = 0; lx < LW; lx++) {
        const ni = (ly * LW + lx) * 3;
        const nx = norms[ni];
        const ny = norms[ni + 1];
        const nz = norms[ni + 2];

        let lr = 0.42;
        let lg = 0.46;
        let lb = 0.62;

        for (let k = 0; k < lights.length; k++) {
          const L = lights[k];
          const dx = L.x - lx;
          const dy = L.y - ly;
          const dist = Math.hypot(dx, dy);
          if (dist < L.radius) {
            const atten = 1 - dist / L.radius;
            const lz = 28;
            const invLen = 1 / Math.hypot(dx, dy, lz);
            const dot = Math.max(0.15, (nx * dx + ny * dy + nz * lz) * invLen);
            const contrib = atten * atten * dot * L.power;
            lr += L.r * contrib;
            lg += L.g * contrib;
            lb += L.b * contrib;
          }
        }

        const rx0 = lx * 2;
        const p00 = (ry0 * RW + rx0) * 4;
        const p10 = p00 + 4;
        const p01 = (ry1 * RW + rx0) * 4;
        const p11 = p01 + 4;

        pixels[p00] = Math.min(255, pixels[p00] * lr);
        pixels[p00 + 1] = Math.min(255, pixels[p00 + 1] * lg);
        pixels[p00 + 2] = Math.min(255, pixels[p00 + 2] * lb);
        pixels[p10] = Math.min(255, pixels[p10] * lr);
        pixels[p10 + 1] = Math.min(255, pixels[p10 + 1] * lg);
        pixels[p10 + 2] = Math.min(255, pixels[p10 + 2] * lb);
        pixels[p01] = Math.min(255, pixels[p01] * lr);
        pixels[p01 + 1] = Math.min(255, pixels[p01 + 1] * lg);
        pixels[p01 + 2] = Math.min(255, pixels[p01 + 2] * lb);
        pixels[p11] = Math.min(255, pixels[p11] * lr);
        pixels[p11 + 1] = Math.min(255, pixels[p11 + 1] * lg);
        pixels[p11 + 2] = Math.min(255, pixels[p11 + 2] * lb);
      }
    }
  }
}

/** Load a one-off painted backdrop (cutscenes) pre-scaled to the 640x400 render size. */
export async function loadBackdropCanvas(url: string): Promise<HTMLCanvasElement> {
  const img = await loadImage(url);
  const c = imageToCanvas(img, RW, RH);
  return c;
}
