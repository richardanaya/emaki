import { AmbientEffectDef, TransitionKind } from './schema';
import { RH, RW } from './SceneMaps';

function hash(n: number): number {
  let x = (n ^ 0x45d9f3b) >>> 0;
  x = Math.imul(x ^ (x >>> 16), 0x45d9f3b) >>> 0;
  x = Math.imul(x ^ (x >>> 16), 0x45d9f3b) >>> 0;
  return ((x ^ (x >>> 16)) >>> 0) / 4294967296;
}

/**
 * Draw one declarative ambient VGA effect into the 640x400 world canvas.
 * Everything is deterministic from `elapsed` so there is zero per-frame allocation.
 */
export function drawAmbientEffect(
  ctx: CanvasRenderingContext2D,
  eff: AmbientEffectDef,
  elapsed: number
): void {
  if (eff.type === 'koi') {
    const kx = eff.x * 2 + Math.sin(elapsed * 0.7) * eff.rangeX * 2;
    const ky = eff.y * 2 + Math.cos(elapsed * 0.5) * eff.rangeY * 2;
    ctx.fillStyle = eff.color;
    ctx.fillRect(Math.round(kx), Math.round(ky), 10, 4);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(Math.round(kx) + 2, Math.round(ky), 4, 2);
    return;
  }

  if (eff.type === 'waterShimmer') {
    const b = eff.bounds;
    const speed = eff.speed ?? 1.0;
    const baseColor = eff.color ?? 'rgba(218, 240, 255, 0.42)';
    const bx = b.x * 2;
    const by = b.y * 2;
    const bw = Math.max(8, b.w * 2);
    const bh = Math.max(8, b.h * 2);
    const rows = Math.max(4, Math.min(28, Math.floor(bh / 6)));
    ctx.fillStyle = baseColor;
    for (let i = 0; i < rows; i++) {
      const r1 = hash(i * 31 + b.x * 7 + b.y);
      const r2 = hash(i * 53 + b.w * 11);
      const y = Math.round(by + ((i + 0.5) / rows) * bh);
      const drift = Math.sin(elapsed * (1.2 + r1 * 1.4) * speed + r2 * Math.PI * 2);
      const len = Math.round(6 + r2 * 16);
      const x = Math.round(bx + r1 * Math.max(1, bw - len) + drift * 6);
      if (x >= bx && x + len <= bx + bw) {
        // Stepped twinkle like SCI1.1 VGA palette cycling
        const phase = Math.sin(elapsed * 2.6 * speed + i * 1.7);
        if (phase > -0.25) {
          ctx.fillRect(x, y, len, 2);
        }
      }
    }
    return;
  }

  if (eff.type === 'particles') {
    const count = Math.max(4, Math.min(90, eff.count ?? 22));
    const b = eff.bounds ?? { x: 0, y: 24, w: 320, h: 176 };
    const bx = b.x * 2;
    const by = b.y * 2;
    const bw = Math.max(8, b.w * 2);
    const bh = Math.max(8, b.h * 2);

    const style = eff.style;
    for (let i = 0; i < count; i++) {
      const s1 = hash(i * 19 + 3);
      const s2 = hash(i * 37 + 11);
      const s3 = hash(i * 71 + 29);

      if (style === 'petals') {
        const px = bx + ((s1 * bw + elapsed * (10 + s2 * 14) + Math.sin(elapsed * 1.4 + s3 * 6) * 14) % bw + bw) % bw;
        const py = by + ((s2 * bh + elapsed * (14 + s3 * 16)) % bh);
        ctx.fillStyle = eff.color ?? (i % 3 === 0 ? '#ffd8e4' : '#f7b2c6');
        ctx.fillRect(Math.round(px), Math.round(py), 4, 2);
      } else if (style === 'snow') {
        const px = bx + ((s1 * bw + Math.sin(elapsed * 0.9 + s3 * 8) * 12) % bw + bw) % bw;
        const py = by + ((s2 * bh + elapsed * (18 + s3 * 22)) % bh);
        ctx.fillStyle = eff.color ?? (i % 2 === 0 ? '#ffffff' : '#d8e8f8');
        ctx.fillRect(Math.round(px), Math.round(py), 2, 2);
      } else if (style === 'rain') {
        const px = bx + ((s1 * bw - elapsed * 60) % bw + bw) % bw;
        const py = by + ((s2 * bh + elapsed * (220 + s3 * 90)) % bh);
        ctx.fillStyle = eff.color ?? 'rgba(180, 212, 240, 0.55)';
        ctx.fillRect(Math.round(px), Math.round(py), 2, 8);
      } else if (style === 'fireflies') {
        const pulse = Math.sin(elapsed * (2.2 + s3 * 2.5) + s1 * 12);
        if (pulse < 0.1) continue;
        const px = bx + s1 * bw + Math.sin(elapsed * (0.6 + s2 * 0.6) + s3 * 6) * 18;
        const py = by + s2 * bh + Math.cos(elapsed * (0.5 + s1 * 0.7) + s2 * 6) * 12;
        ctx.fillStyle = eff.color ?? (pulse > 0.65 ? '#fff8a6' : '#c8d850');
        ctx.fillRect(Math.round(px), Math.round(py), 2, 2);
      } else if (style === 'embers') {
        const px = bx + ((s1 * bw + Math.sin(elapsed * 2.2 + s3 * 7) * 10) % bw + bw) % bw;
        const py = by + bh - ((s2 * bh + elapsed * (24 + s3 * 24)) % bh);
        ctx.fillStyle = eff.color ?? (i % 2 === 0 ? '#ff9436' : '#ffd25a');
        ctx.fillRect(Math.round(px), Math.round(py), 2, 2);
      } else {
        // dust motes
        const px = bx + ((s1 * bw + Math.sin(elapsed * 0.4 + s3 * 6) * 10) % bw + bw) % bw;
        const py = by + ((s2 * bh + Math.cos(elapsed * 0.35 + s1 * 6) * 8) % bh + bh) % bh;
        ctx.fillStyle = eff.color ?? 'rgba(248, 236, 198, 0.45)';
        ctx.fillRect(Math.round(px), Math.round(py), 2, 2);
      }
    }
  }
}

/**
 * Draw a scene transition mask (fade, cut, iris, wipeLeft, wipeRight).
 * `alpha` goes 0 (clear) -> 1 (covered).
 */
export function renderTransitionOverlay(
  ctx: CanvasRenderingContext2D,
  kind: TransitionKind,
  alpha: number
): void {
  if (alpha <= 0.005 || kind === 'cut') return;
  const a = Math.max(0, Math.min(1, alpha));

  if (kind === 'fade') {
    ctx.fillStyle = `rgba(0, 0, 0, ${a})`;
    ctx.fillRect(0, 0, RW, RH);
    return;
  }

  if (kind === 'wipeLeft') {
    const w = Math.round(RW * a);
    ctx.fillStyle = '#000000';
    ctx.fillRect(RW - w, 0, w, RH);
    return;
  }

  if (kind === 'wipeRight') {
    const w = Math.round(RW * a);
    ctx.fillStyle = '#000000';
    ctx.fillRect(0, 0, w, RH);
    return;
  }

  if (kind === 'iris') {
    const maxR = Math.hypot(RW / 2, RH / 2) + 8;
    const r = Math.max(0, maxR * (1 - a));
    ctx.save();
    ctx.fillStyle = '#000000';
    ctx.beginPath();
    ctx.rect(0, 0, RW, RH);
    if (r > 1) {
      ctx.arc(RW / 2, RH / 2, r, 0, Math.PI * 2, true);
    }
    ctx.fill();
    ctx.restore();
  }
}
