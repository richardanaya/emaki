import { Point, PointLightDef, SceneAssetsDef } from './schema';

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

  public ready = false;

  public async load(assets: SceneAssetsDef): Promise<void> {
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
      const nCanvas = imageToCanvas(nImg, RW, RH);
      const nData = nCanvas.getContext('2d')!.getImageData(0, 0, RW, RH).data;
      const buf = new Float32Array(RW * RH * 3);
      for (let i = 0; i < RW * RH; i++) {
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

  public findPath(x0: number, y0: number, x1: number, y1: number): Point[] {
    const start = this.findNearestWalkable(x0, y0);
    const goal = this.findNearestWalkable(x1, y1);
    if (!this.walkGrid) return [goal];

    const sx = start.x;
    const sy = start.y;
    const gx = goal.x;
    const gy = goal.y;

    if (sx === gx && sy === gy) return [goal];

    const visited = new Uint8Array(LW * LH);
    const parent = new Int32Array(LW * LH).fill(-1);
    const queue = new Int32Array(LW * LH);
    let head = 0;
    let tail = 0;

    const startIdx = sy * LW + sx;
    const goalIdx = gy * LW + gx;
    visited[startIdx] = 1;
    queue[tail++] = startIdx;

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
    while (head < tail) {
      const cur = queue[head++];
      if (cur === goalIdx) {
        found = true;
        break;
      }
      const cx = cur % LW;
      const cy = Math.floor(cur / LW);
      for (let d = 0; d < dirs.length; d++) {
        const nx = cx + dirs[d][0];
        const ny = cy + dirs[d][1];
        if (nx < 0 || nx >= LW || ny < 24 || ny >= LH) continue;
        const nIdx = ny * LW + nx;
        if (visited[nIdx]) continue;
        if (this.walkGrid[nIdx] === 0) continue;
        visited[nIdx] = 1;
        parent[nIdx] = cur;
        queue[tail++] = nIdx;
      }
    }

    if (!found) return [goal];

    const raw: Point[] = [];
    let cur = goalIdx;
    while (cur !== -1 && cur !== startIdx) {
      raw.push({ x: cur % LW, y: Math.floor(cur / LW) });
      cur = parent[cur];
    }
    raw.reverse();

    const path: Point[] = [];
    for (let i = 0; i < raw.length; i += 8) {
      path.push(raw[i]);
    }
    if (
      path.length === 0 ||
      path[path.length - 1].x !== goal.x ||
      path[path.length - 1].y !== goal.y
    ) {
      path.push(goal);
    }
    return path;
  }

  public applyTwilightLighting(
    pixels: Uint8ClampedArray,
    lightXLogical: number,
    lightYLogical: number
  ): void {
    if (!this.normalBuffer) return;
    const norms = this.normalBuffer;
    const lights = [
      {
        x: lightXLogical * 2,
        y: lightYLogical * 2,
        r: 1.0,
        g: 0.82,
        b: 0.5,
        radius: 195,
        power: 1.15
      },
      ...this.lights.map((L) => ({
        x: L.x * 2,
        y: L.y * 2,
        r: L.r,
        g: L.g,
        b: L.b,
        radius: L.radius * 2,
        power: L.power
      }))
    ];

    for (let y = 48; y < RH; y++) {
      for (let x = 0; x < RW; x++) {
        const i = y * RW + x;
        const p = i * 4;
        const nIdx = i * 3;
        const nx = norms[nIdx];
        const ny = norms[nIdx + 1];
        const nz = norms[nIdx + 2];

        let lr = 0.42;
        let lg = 0.46;
        let lb = 0.62;

        for (let k = 0; k < lights.length; k++) {
          const L = lights[k];
          const dx = L.x - x;
          const dy = L.y - y;
          const dist = Math.hypot(dx, dy);
          if (dist < L.radius) {
            const atten = 1 - dist / L.radius;
            const lz = 56;
            const invLen = 1 / Math.hypot(dx, dy, lz);
            const dot = Math.max(0.15, (nx * dx + ny * dy + nz * lz) * invLen);
            const contrib = atten * atten * dot * L.power;
            lr += L.r * contrib;
            lg += L.g * contrib;
            lb += L.b * contrib;
          }
        }

        pixels[p] = Math.min(255, pixels[p] * lr);
        pixels[p + 1] = Math.min(255, pixels[p + 1] * lg);
        pixels[p + 2] = Math.min(255, pixels[p + 2] * lb);
      }
    }
  }
}
