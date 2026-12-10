import { SpriteDef } from './schema';

export interface LoadedSprite {
  canvas: HTMLCanvasElement;
  w: number;
  h: number;
  headCenterX: number;
}

export class SpriteBank {
  private cache = new Map<string, LoadedSprite>();

  public async loadAll(defs: Record<string, SpriteDef>): Promise<void> {
    await Promise.all(
      Object.entries(defs).map(async ([id, def]) => {
        try {
          const sprite = await this.loadAndCrop(def.url, def.targetSize);
          this.cache.set(id, sprite);
        } catch {
          // keep loading remaining sprites
        }
      })
    );
  }

  public get(id: string): LoadedSprite | undefined {
    return this.cache.get(id);
  }

  public drawCentered(
    ctx: CanvasRenderingContext2D,
    id: string,
    boxX: number,
    boxY: number,
    boxW: number,
    boxH: number,
    maxSize?: number
  ): void {
    const s = this.cache.get(id);
    if (!s) return;
    let dw = s.w;
    let dh = s.h;
    if (maxSize) {
      const sc = Math.min(maxSize / s.w, maxSize / s.h);
      dw = Math.max(1, Math.round(s.w * sc));
      dh = Math.max(1, Math.round(s.h * sc));
    }
    ctx.drawImage(
      s.canvas,
      Math.round(boxX + (boxW - dw) / 2),
      Math.round(boxY + (boxH - dh) / 2),
      dw,
      dh
    );
  }

  public drawPortrait(
    ctx: CanvasRenderingContext2D,
    spriteId: string,
    x: number,
    y: number,
    size = 68
  ): void {
    ctx.fillStyle = '#243c4c';
    ctx.fillRect(Math.round(x), Math.round(y), size, size);
    const s = this.cache.get(spriteId);
    if (!s) return;
    // Frame head + shoulders centered on headCenterX so tall hats never crop off the face!
    const srcSize = Math.round(Math.min(s.w, s.h * 0.42));
    const srcX = Math.max(
      0,
      Math.min(s.w - srcSize, Math.round(s.headCenterX - srcSize / 2))
    );
    const srcY = Math.round(s.h * 0.03);
    ctx.drawImage(s.canvas, srcX, srcY, srcSize, srcSize, x, y, size, size);
  }

  private loadAndCrop(url: string, targetSize?: number): Promise<LoadedSprite> {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => {
        const tmp = document.createElement('canvas');
        tmp.width = img.width;
        tmp.height = img.height;
        const tctx = tmp.getContext('2d')!;
        tctx.drawImage(img, 0, 0);
        const data = tctx.getImageData(0, 0, img.width, img.height).data;

        let minX = img.width;
        let minY = img.height;
        let maxX = 0;
        let maxY = 0;
        for (let y = 0; y < img.height; y++) {
          for (let x = 0; x < img.width; x++) {
            if (data[(y * img.width + x) * 4 + 3] > 24) {
              if (x < minX) minX = x;
              if (x > maxX) maxX = x;
              if (y < minY) minY = y;
              if (y > maxY) maxY = y;
            }
          }
        }

        if (maxX < minX || maxY < minY) {
          minX = 0;
          minY = 0;
          maxX = img.width - 1;
          maxY = img.height - 1;
        }

        const cw = maxX - minX + 1;
        const ch = maxY - minY + 1;

        // Head centroid from upper 24% of opaque pixels keeps walk cycles locked horizontally
        let sumX = 0;
        let count = 0;
        const headLimitY = minY + Math.floor(ch * 0.24);
        for (let y = minY; y <= headLimitY; y++) {
          for (let x = minX; x <= maxX; x++) {
            if (data[(y * img.width + x) * 4 + 3] > 24) {
              sumX += x - minX;
              count++;
            }
          }
        }
        const headCenterRatio = count > 0 ? sumX / count / cw : 0.5;

        let outW = cw;
        let outH = ch;
        if (targetSize) {
          const sc = Math.min(targetSize / cw, targetSize / ch);
          outW = Math.max(1, Math.round(cw * sc));
          outH = Math.max(1, Math.round(ch * sc));
        }

        const out = document.createElement('canvas');
        out.width = outW;
        out.height = outH;
        const octx = out.getContext('2d')!;
        octx.imageSmoothingEnabled = Boolean(targetSize);
        octx.drawImage(img, minX, minY, cw, ch, 0, 0, outW, outH);

        resolve({
          canvas: out,
          w: outW,
          h: outH,
          headCenterX: headCenterRatio * outW
        });
      };
      img.onerror = () => reject(new Error(`Failed to load sprite ${url}`));
      img.src = url;
    });
  }
}
