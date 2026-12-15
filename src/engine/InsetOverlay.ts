import { drawPixelText, formatDisplayText, measurePixelText } from './PixelFont';
import {
  ActionDef,
  ConditionDef,
  Facing,
  InsetDef,
  InsetHotspotDef,
  InsetMapPinDef,
  Point,
  Rect,
  Verb
} from './schema';
import { RH, RW } from './SceneMaps';
import { SpriteBank } from './SpriteBank';

export interface InsetCallbacks {
  resolveUrl: (path: string) => string;
  evalCondition: (cond?: ConditionDef) => boolean;
  runActions: (actions: ActionDef[]) => void;
  showNarrator: (text: string, audio?: string) => void;
  changeScene: (sceneId: string, spawn?: { x?: number; y?: number; facing?: Facing }) => void;
  playSfx: (id: string) => void;
  onCloseComplete: (onClose?: ActionDef[]) => void;
}

const FRAME_X = 76;
const FRAME_Y = 44;
const FRAME_W = 488;
const FRAME_H = 312;
const VIEW_X = FRAME_X + 20;
const VIEW_Y = FRAME_Y + 38;
const VIEW_W = 448;
const VIEW_H = 236;

/**
 * KQ6-style modal close-up / illustrated book / Magic Map fast-travel overlay.
 * Click outside the frame (or press Esc) to dismiss, just like SCI1.1 insets.
 */
export class InsetOverlay {
  public activeId: string | null = null;
  public activeDef: InsetDef | null = null;
  public pageIndex = 0;
  public hoverLabel = '';

  private imageCache = new Map<string, HTMLImageElement>();
  private buttons: Array<{ rect: Rect; onClick: () => void }> = [];

  public get isOpen(): boolean {
    return this.activeDef !== null;
  }

  public open(id: string, def: InsetDef, resolveUrl: (p: string) => string): void {
    this.activeId = id;
    this.activeDef = def;
    this.pageIndex = 0;
    this.hoverLabel = '';
    if (def.kind === 'closeup' || def.kind === 'map') {
      this.ensureImage(resolveUrl(def.background));
    } else if (def.kind === 'book') {
      for (const p of def.pages) {
        if (p.image && !p.image.startsWith('sprite:')) {
          this.ensureImage(resolveUrl(p.image));
        }
      }
    }
  }

  public close(callbacks?: InsetCallbacks): void {
    const onClose = this.activeDef?.onClose;
    this.activeId = null;
    this.activeDef = null;
    this.hoverLabel = '';
    this.buttons = [];
    if (callbacks) callbacks.onCloseComplete(onClose);
  }

  public handleKey(key: string, callbacks: InsetCallbacks): boolean {
    if (!this.activeDef) return false;
    const k = key.toLowerCase();
    if (k === 'escape') {
      callbacks.playSfx('click');
      this.close(callbacks);
      return true;
    }
    if (this.activeDef.kind === 'book') {
      const total = this.activeDef.pages.length;
      if ((k === 'arrowright' || k === 'd' || k === ' ') && this.pageIndex < total - 1) {
        this.pageIndex++;
        callbacks.playSfx('click');
        return true;
      }
      if ((k === 'arrowleft' || k === 'a') && this.pageIndex > 0) {
        this.pageIndex--;
        callbacks.playSfx('click');
        return true;
      }
    }
    return false;
  }

  public handleClick(
    ptLogical: Point,
    verb: Verb,
    selectedItemId: string | null,
    callbacks: InsetCallbacks
  ): boolean {
    const def = this.activeDef;
    if (!def) return false;
    const rx = ptLogical.x * 2;
    const ry = ptLogical.y * 2;

    // Click outside inset frame closes it (authentic KQ6 behavior)
    if (
      rx < FRAME_X ||
      rx > FRAME_X + FRAME_W ||
      ry < FRAME_Y ||
      ry > FRAME_Y + FRAME_H
    ) {
      callbacks.playSfx('click');
      this.close(callbacks);
      return true;
    }

    // Check modal chrome buttons (Close, Prev, Next)
    for (const btn of this.buttons) {
      const r = btn.rect;
      if (rx >= r.x && rx <= r.x + r.w && ry >= r.y && ry <= r.y + r.h) {
        btn.onClick();
        return true;
      }
    }

    // Local coordinates inside the 448x236 viewport
    const lx = rx - VIEW_X;
    const ly = ry - VIEW_Y;
    if (lx < 0 || lx > VIEW_W || ly < 0 || ly > VIEW_H) return true;

    if (def.kind === 'closeup') {
      const hs = this.findHotspot(def.hotspots, lx, ly, callbacks.evalCondition);
      if (!hs) return true;
      callbacks.playSfx('click');
      const v: Verb = verb === 'walk' ? 'look' : verb;
      if (v === 'item' && selectedItemId) {
        const actions = hs.onUseItem?.[selectedItemId];
        if (actions) callbacks.runActions(actions);
        else callbacks.showNarrator(`That does not seem to work on ${hs.name}.`);
      } else if (v === 'hand') {
        if (hs.onHand) callbacks.runActions(hs.onHand);
        else callbacks.showNarrator(`You touch ${hs.name}, but nothing happens.`);
      } else if (v === 'talk') {
        if (hs.onTalk) callbacks.runActions(hs.onTalk);
        else callbacks.showNarrator(`${hs.name} has nothing to say.`);
      } else {
        if (hs.onLook) callbacks.runActions(hs.onLook);
        else callbacks.showNarrator(`You inspect ${hs.name} closely.`);
      }
      return true;
    }

    if (def.kind === 'map') {
      const pin = this.findPin(def.pins, lx, ly, callbacks.evalCondition);
      if (!pin) return true;
      callbacks.playSfx('click');
      this.close();
      if (pin.actions && pin.actions.length > 0) {
        callbacks.runActions(pin.actions);
      } else {
        callbacks.changeScene(pin.sceneId, {
          x: pin.spawnX,
          y: pin.spawnY,
          facing: pin.facing
        });
      }
      return true;
    }

    return true;
  }

  public render(
    ctx: CanvasRenderingContext2D,
    mouseLogical: Point,
    sprites: SpriteBank,
    callbacks: InsetCallbacks,
    elapsed: number
  ): void {
    const def = this.activeDef;
    if (!def) return;
    this.buttons = [];
    this.hoverLabel = '';

    const rx = mouseLogical.x * 2;
    const ry = mouseLogical.y * 2;

    // Dim backdrop
    ctx.fillStyle = 'rgba(0, 0, 0, 0.66)';
    ctx.fillRect(0, 0, RW, RH);

    // Classic Sierra bevelled gold-trimmed inset window
    ctx.fillStyle = '#8b8b8b';
    ctx.fillRect(FRAME_X, FRAME_Y, FRAME_W, FRAME_H);
    ctx.strokeStyle = '#e8c454';
    ctx.lineWidth = 2;
    ctx.strokeRect(FRAME_X + 3, FRAME_Y + 3, FRAME_W - 6, FRAME_H - 6);
    ctx.strokeStyle = '#383838';
    ctx.lineWidth = 1;
    ctx.strokeRect(FRAME_X + 6.5, FRAME_Y + 6.5, FRAME_W - 13, FRAME_H - 13);

    // Title bar
    ctx.fillStyle = '#182b4c';
    ctx.fillRect(FRAME_X + 8, FRAME_Y + 8, FRAME_W - 16, 24);
    const title = (def.title ?? 'CLOSE-UP').toUpperCase();
    drawPixelText(ctx, title, FRAME_X + 18, FRAME_Y + 14, 2, '#fce07a', '#0c1220');

    // Close X button
    const closeRect: Rect = { x: FRAME_X + FRAME_W - 34, y: FRAME_Y + 10, w: 22, h: 20 };
    this.drawMiniButton(ctx, closeRect, 'X', rx, ry, () => {
      callbacks.playSfx('click');
      this.close(callbacks);
    });

    // Inner viewport border
    ctx.fillStyle = '#121822';
    ctx.fillRect(VIEW_X, VIEW_Y, VIEW_W, VIEW_H);
    ctx.strokeStyle = '#2c2c2c';
    ctx.lineWidth = 2;
    ctx.strokeRect(VIEW_X - 1, VIEW_Y - 1, VIEW_W + 2, VIEW_H + 2);

    const lx = rx - VIEW_X;
    const ly = ry - VIEW_Y;

    if (def.kind === 'closeup') {
      const bg = this.getBackdrop(def.background, sprites, callbacks.resolveUrl);
      if (bg) ctx.drawImage(bg, VIEW_X, VIEW_Y, VIEW_W, VIEW_H);

      const hovered = this.findHotspot(def.hotspots, lx, ly, callbacks.evalCondition);
      if (hovered) {
        this.hoverLabel = hovered.name;
        const b = hovered.bounds;
        ctx.strokeStyle = 'rgba(255, 229, 143, 0.78)';
        ctx.lineWidth = 1;
        ctx.strokeRect(VIEW_X + b.x + 0.5, VIEW_Y + b.y + 0.5, b.w - 1, b.h - 1);
      }

      const footer = this.hoverLabel
        ? this.hoverLabel.toUpperCase()
        : 'CLICK TO INTERACT - CLICK OUTSIDE TO CLOSE';
      drawPixelText(ctx, footer, VIEW_X + 4, VIEW_Y + VIEW_H + 12, 1, '#f2eee0', '#1a1a1a');
      return;
    }

    if (def.kind === 'map') {
      const bg = this.getBackdrop(def.background, sprites, callbacks.resolveUrl);
      if (bg) ctx.drawImage(bg, VIEW_X, VIEW_Y, VIEW_W, VIEW_H);

      const hovered = this.findPin(def.pins, lx, ly, callbacks.evalCondition);
      const pulse = 0.5 + 0.5 * Math.sin(elapsed * 5);

      for (const pin of def.pins) {
        if (!callbacks.evalCondition(pin.condition)) continue;
        const px = VIEW_X + Math.round(pin.x);
        const py = VIEW_Y + Math.round(pin.y);
        const isHov = hovered?.id === pin.id;

        // Diamond compass marker
        ctx.fillStyle = isHov ? '#fff4b8' : pulse > 0.5 ? '#fce07a' : '#d8a63c';
        ctx.fillRect(px - 5, py - 5, 10, 10);
        ctx.strokeStyle = '#241406';
        ctx.lineWidth = 2;
        ctx.strokeRect(px - 5, py - 5, 10, 10);

        const lw = measurePixelText(pin.label, 1);
        const lxPos = Math.max(VIEW_X + 4, Math.min(VIEW_X + VIEW_W - lw - 10, px - Math.round(lw / 2) - 4));
        const lyPos = py + 9;
        ctx.fillStyle = isHov ? 'rgba(24, 43, 76, 0.94)' : 'rgba(12, 18, 30, 0.82)';
        ctx.fillRect(lxPos, lyPos, lw + 8, 13);
        drawPixelText(ctx, pin.label, lxPos + 4, lyPos + 3, 1, isHov ? '#ffe58f' : '#e8dec4');
      }

      const footer = hovered
        ? `TRAVEL TO: ${hovered.label.toUpperCase()}`
        : 'SELECT A DESTINATION ON THE MAP';
      drawPixelText(ctx, footer, VIEW_X + 4, VIEW_Y + VIEW_H + 12, 1, '#fce07a', '#1a1a1a');
      return;
    }

    if (def.kind === 'book') {
      const pages = def.pages;
      const page = pages[Math.max(0, Math.min(pages.length - 1, this.pageIndex))];

      // Parchment background
      ctx.fillStyle = '#ece2c6';
      ctx.fillRect(VIEW_X, VIEW_Y, VIEW_W, VIEW_H);
      ctx.strokeStyle = '#9c824e';
      ctx.lineWidth = 2;
      ctx.strokeRect(VIEW_X + 4, VIEW_Y + 4, VIEW_W - 8, VIEW_H - 8);

      if (page) {
        let textX = VIEW_X + 18;
        let textW = VIEW_W - 36;
        let textY = VIEW_Y + 22;

        if (page.title) {
          drawPixelText(ctx, page.title, textX, textY, 2, '#5c1f2c');
          textY += 24;
        }

        if (page.image) {
          const img = this.getBackdrop(page.image, sprites, callbacks.resolveUrl);
          if (img) {
            const iw = 136;
            const ih = 136;
            ctx.fillStyle = '#d4c6a2';
            ctx.fillRect(VIEW_X + 16, textY, iw + 4, ih + 4);
            ctx.drawImage(img, VIEW_X + 18, textY + 2, iw, ih);
            textX = VIEW_X + 170;
            textW = VIEW_W - 188;
          }
        }

        ctx.font = '14px Georgia, serif';
        ctx.fillStyle = '#241a10';
        const lines = this.wrapText(ctx, page.text, textW);
        for (let i = 0; i < lines.length && textY + i * 19 < VIEW_Y + VIEW_H - 12; i++) {
          ctx.fillText(lines[i], textX, textY + 14 + i * 19);
        }
      }

      // Pagination footer
      const fy = VIEW_Y + VIEW_H + 8;
      if (this.pageIndex > 0) {
        this.drawMiniButton(ctx, { x: VIEW_X, y: fy, w: 66, h: 20 }, '< PREV', rx, ry, () => {
          this.pageIndex--;
          callbacks.playSfx('click');
        });
      }
      const counter = `PAGE ${this.pageIndex + 1} / ${Math.max(1, pages.length)}`;
      const cw = measurePixelText(counter, 1);
      drawPixelText(ctx, counter, Math.round(VIEW_X + (VIEW_W - cw) / 2), fy + 6, 1, '#f2eee0', '#1a1a1a');
      if (this.pageIndex < pages.length - 1) {
        this.drawMiniButton(
          ctx,
          { x: VIEW_X + VIEW_W - 66, y: fy, w: 66, h: 20 },
          'NEXT >',
          rx,
          ry,
          () => {
            this.pageIndex++;
            callbacks.playSfx('click');
          }
        );
      }
    }
  }

  private drawMiniButton(
    ctx: CanvasRenderingContext2D,
    rect: Rect,
    label: string,
    rx: number,
    ry: number,
    onClick: () => void
  ): void {
    this.buttons.push({ rect, onClick });
    const hov =
      rx >= rect.x && rx <= rect.x + rect.w && ry >= rect.y && ry <= rect.y + rect.h;
    ctx.fillStyle = hov ? '#b4b4b4' : '#969696';
    ctx.fillRect(rect.x, rect.y, rect.w, rect.h);
    ctx.fillStyle = '#e0e0e0';
    ctx.fillRect(rect.x, rect.y, rect.w, 2);
    ctx.fillRect(rect.x, rect.y, 2, rect.h);
    ctx.fillStyle = '#3c3c3c';
    ctx.fillRect(rect.x, rect.y + rect.h - 2, rect.w, 2);
    ctx.fillRect(rect.x + rect.w - 2, rect.y, 2, rect.h);
    const tw = measurePixelText(label, 1);
    drawPixelText(
      ctx,
      label,
      Math.round(rect.x + (rect.w - tw) / 2),
      Math.round(rect.y + (rect.h - 7) / 2),
      1,
      '#141414'
    );
  }

  private findHotspot(
    hotspots: InsetHotspotDef[] | undefined,
    lx: number,
    ly: number,
    evalCond: (c?: ConditionDef) => boolean
  ): InsetHotspotDef | null {
    for (const h of hotspots ?? []) {
      if (!evalCond(h.condition)) continue;
      const b = h.bounds;
      if (lx >= b.x && lx <= b.x + b.w && ly >= b.y && ly <= b.y + b.h) return h;
    }
    return null;
  }

  private findPin(
    pins: InsetMapPinDef[],
    lx: number,
    ly: number,
    evalCond: (c?: ConditionDef) => boolean
  ): InsetMapPinDef | null {
    let best: InsetMapPinDef | null = null;
    let bestD = 22;
    for (const p of pins) {
      if (!evalCond(p.condition)) continue;
      const d = Math.hypot(lx - p.x, ly - p.y);
      if (d < bestD) {
        bestD = d;
        best = p;
      }
    }
    return best;
  }

  private getBackdrop(
    ref: string,
    sprites: SpriteBank,
    resolveUrl: (p: string) => string
  ): HTMLImageElement | HTMLCanvasElement | null {
    const clean = ref.startsWith('sprite:') ? ref.slice(7) : ref;
    const spr = sprites.get(clean);
    if (spr) return spr.canvas;
    const url = resolveUrl(ref);
    const cached = this.imageCache.get(url);
    if (cached && cached.complete && cached.naturalWidth > 0) return cached;
    this.ensureImage(url);
    return null;
  }

  private ensureImage(url: string): void {
    if (this.imageCache.has(url)) return;
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.src = url;
    this.imageCache.set(url, img);
  }

  private wrapText(ctx: CanvasRenderingContext2D, text: string, maxW: number): string[] {
    const out: string[] = [];
    for (const para of formatDisplayText(text).split('\n')) {
      const words = para.split(/\s+/).filter(Boolean);
      if (words.length === 0) {
        out.push('');
        continue;
      }
      let cur = words[0];
      for (let i = 1; i < words.length; i++) {
        const test = `${cur} ${words[i]}`;
        if (ctx.measureText(test).width <= maxW) {
          cur = test;
        } else {
          out.push(cur);
          cur = words[i];
        }
      }
      out.push(cur);
    }
    return out;
  }
}
