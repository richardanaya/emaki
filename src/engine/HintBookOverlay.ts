import { drawPixelText, measurePixelText } from './PixelFont';
import { ConditionDef, HintBookDef, HintEntryDef, HintSectionDef, Point, Rect } from './schema';
import { RH, RW } from './SceneMaps';

export interface HintBookCallbacks {
  evalCondition: (cond?: ConditionDef) => boolean;
  playSfx: (id: string) => void;
  onClose?: () => void;
}

interface LayoutBar {
  key: string;
  entryId: string;
  tierIndex: number;
  tierCount: number;
  text: string;
  lines: string[];
  rect: Rect;
  pageSide: 'left' | 'right';
  patternOffsetX: number;
  patternOffsetY: number;
}

interface LayoutQuestion {
  entry: HintEntryDef;
  solved: boolean;
  pageSide: 'left' | 'right';
  x: number;
  y: number;
  lines: string[];
  bars: LayoutBar[];
}

interface SpreadLayout {
  section: HintSectionDef;
  spreadIndexInSection: number;
  totalSpreadsInSection: number;
  questions: LayoutQuestion[];
  bars: LayoutBar[];
}

interface TearEffect {
  rect: Rect;
  progress: number; // 0 -> 1
}

// Book geometry in 640x400 hi-res render space
const BOOK_X = 24;
const BOOK_Y = 18;
const BOOK_W = 592;
const BOOK_H = 356;

const LEFT_PAGE_X = 34;
const RIGHT_PAGE_X = 322;
const PAGE_Y = 26;
const PAGE_W = 284;
const PAGE_H = 340;
const PAGE_PAD_X = 16;
const CONTENT_TOP = PAGE_Y + 34;
const CONTENT_BOTTOM = PAGE_Y + PAGE_H - 28;
const TEXT_W = PAGE_W - PAGE_PAD_X * 2;
const BAR_TEXT_W = TEXT_W - 22;

// Resting position of the draggable Red Lens near the bottom center of the open spread
const LENS_REST_X = 320;
const LENS_REST_Y = 300;

const QUESTION_FONT = 'bold 11.5px Georgia, "Times New Roman", serif';
const HINT_FONT = 'bold 10.5px Georgia, "Times New Roman", serif';
const HEADER_FONT = 'bold 11px Georgia, "Times New Roman", serif';
const SUBHEADER_FONT = 'italic bold 12px Georgia, "Times New Roman", serif';

/**
 * Sierra KQ4/KQ6-inspired optical Red-Lens Hint Book overlay.
 *
 * - Hidden hints are printed in pale cyan ink under a dense crimson-rose camouflage
 *   pattern — unreadable to the naked eye.
 * - The physical Red Cellophane Decoder Card rests near the bottom of the open spread
 *   so your mouse cursor stays completely free. Grab and drag the card over any
 *   unsealed bar (or glide it with Gamepad Left Stick / D-Pad) to optically filter
 *   out the crimson static and reveal the hidden hint text live through the ruby glass!
 * - Progressive tiers (Hint II, Solution) are protected by tear-away paper seals so
 *   players never accidentally spoil deeper answers.
 */
export class HintBookOverlay {
  public isOpen = false;
  public spreadIndex = 0;

  private bookDef: HintBookDef | null = null;
  private bookTitle = 'OFFICIAL HINT BOOK';
  private spreads: SpreadLayout[] = [];

  /** Tier bars whose paper seals have been torn open (key = `${entryId}:${tierIndex}`). */
  private unsealed = new Set<string>();
  /** Tier bars the player actually scanned with the Red Lens. */
  private decoded = new Set<string>();
  /** Active seal-tearing animations. */
  private tearEffects: TearEffect[] = [];

  // Physical Red Lens card state (render-space 640x400)
  private lensX = LENS_REST_X;
  private lensY = LENS_REST_Y;
  private targetLensX = LENS_REST_X;
  private targetLensY = LENS_REST_Y;
  private lensVelX = 0;
  private lensTilt = 0;
  private hasMovedLens = false;

  // Independent pointer & drag state (render-space 640x400)
  private pointerX = RW / 2;
  private pointerY = RH / 2;
  private dragging = false;
  private dragOffsetX = 0;
  private dragOffsetY = 0;
  private dragStartX = 0;
  private dragStartY = 0;
  private didDragMove = false;

  /** 0 = pocket decoder card, 1 = wide full-bar magnifier. */
  private wideAmount = 0;
  private wheelZoom = 0;
  private rightMouseHeld = false;
  private shiftHeld = false;
  private gamepadWide = 0;
  private touchActive = false;
  private inputMode: 'mouse' | 'gamepad' | 'touch' = 'mouse';

  // UI hit targets refreshed on render
  private prevBtn: Rect | null = null;
  private nextBtn: Rect | null = null;
  private closeBtn: Rect = { x: RIGHT_PAGE_X + PAGE_W - 26, y: PAGE_Y + 6, w: 20, h: 18 };
  private chapterTabs: Array<{ spreadIdx: number; rect: Rect; label: string }> = [];

  // Page-turn subtle wipe animation
  private pageFlipTimer = 0;
  private pageFlipDir: -1 | 1 = 1;

  // Offscreen assets
  private scrambleTile: HTMLCanvasElement | null = null;
  private measureCanvas: HTMLCanvasElement | null = null;

  public resetProgress(): void {
    this.unsealed.clear();
    this.decoded.clear();
    this.tearEffects = [];
  }

  public getDecodedCount(): number {
    return this.decoded.size;
  }

  public open(
    def: HintBookDef,
    gameTitle: string,
    currentSceneId: string | null,
    callbacks: HintBookCallbacks,
    initialPointerLogical?: Point
  ): void {
    this.bookDef = def;
    this.bookTitle = def.title || `${gameTitle} — HINT BOOK`;
    this.isOpen = true;
    this.dragging = false;
    this.didDragMove = false;
    this.rightMouseHeld = false;
    this.shiftHeld = false;
    this.gamepadWide = 0;
    this.touchActive = false;
    this.hasMovedLens = false;
    this.tearEffects = [];

    if (initialPointerLogical) {
      this.pointerX = initialPointerLogical.x * 2;
      this.pointerY = initialPointerLogical.y * 2;
    }

    this.rebuildSpreads(callbacks);

    // Auto-open to the chapter matching the player's current scene, if any.
    let targetSpread = 0;
    if (currentSceneId) {
      const idx = this.spreads.findIndex((s) => s.section.sceneId === currentSceneId);
      if (idx >= 0) targetSpread = idx;
    }
    this.spreadIndex = Math.max(0, Math.min(targetSpread, Math.max(0, this.spreads.length - 1)));

    // Always park the physical Red Lens card near the bottom center of the hint page
    // so the player's cursor stays free to read, click tabs, or grab and drag the lens!
    this.lensX = LENS_REST_X;
    this.lensY = LENS_REST_Y;
    this.targetLensX = LENS_REST_X;
    this.targetLensY = LENS_REST_Y;
    this.lensVelX = 0;
    this.lensTilt = 0;
  }

  public close(callbacks?: HintBookCallbacks): void {
    if (!this.isOpen) return;
    this.isOpen = false;
    this.dragging = false;
    this.didDragMove = false;
    this.rightMouseHeld = false;
    this.shiftHeld = false;
    this.gamepadWide = 0;
    this.touchActive = false;
    callbacks?.onClose?.();
  }

  public update(dt: number, callbacks: HintBookCallbacks): void {
    if (!this.isOpen) return;

    // Smoothly track target lens position with tactile cardboard inertia + tilt
    const prevX = this.lensX;
    const follow = Math.min(1, dt * (this.dragging ? 28 : 16));
    this.lensX += (this.targetLensX - this.lensX) * follow;
    this.lensY += (this.targetLensY - this.lensY) * follow;

    const vx = dt > 0.0001 ? (this.lensX - prevX) / dt : 0;
    this.lensVelX += (vx - this.lensVelX) * Math.min(1, dt * 14);
    const targetTilt = Math.max(-0.055, Math.min(0.055, this.lensVelX * 0.00014));
    this.lensTilt += (targetTilt - this.lensTilt) * Math.min(1, dt * 12);

    // Wide-lens magnifier interpolation (Right-click, Shift, Scroll wheel, or Gamepad RT)
    const desiredWide = Math.max(
      this.wheelZoom,
      this.gamepadWide,
      this.rightMouseHeld || this.shiftHeld ? 1 : 0
    );
    this.wideAmount += (desiredWide - this.wideAmount) * Math.min(1, dt * 14);

    // Animate seal-tearing effects
    for (let i = this.tearEffects.length - 1; i >= 0; i--) {
      this.tearEffects[i].progress += dt * 3.1;
      if (this.tearEffects[i].progress >= 1) {
        this.tearEffects.splice(i, 1);
      }
    }

    if (this.pageFlipTimer > 0) {
      this.pageFlipTimer = Math.max(0, this.pageFlipTimer - dt * 5.2);
    }

    // Track when the Red Lens decodes an unsealed bar
    const spread = this.spreads[this.spreadIndex];
    if (spread) {
      const win = this.getLensWindowRect();
      for (const bar of spread.bars) {
        if (!this.isBarUnsealed(bar)) continue;
        if (this.rectsOverlap(win, bar.rect)) {
          this.decoded.add(bar.key);
        }
      }
    }

    void callbacks;
  }

  // --- Mouse / Touch / Keyboard / Gamepad Input ---

  public handlePointerMove(ptLogical: Point, isTouch: boolean): void {
    if (!this.isOpen) return;
    const rx = ptLogical.x * 2;
    const ry = ptLogical.y * 2;
    this.inputMode = isTouch ? 'touch' : 'mouse';
    this.pointerX = rx;
    this.pointerY = ry;

    if (this.dragging) {
      if (Math.hypot(rx - this.dragStartX, ry - this.dragStartY) > 4) {
        this.didDragMove = true;
      }
      this.hasMovedLens = true;
      this.targetLensX = this.clampLensX(rx - this.dragOffsetX);
      this.targetLensY = this.clampLensY(ry - this.dragOffsetY);
    }
  }

  public handlePointerDown(
    ptLogical: Point,
    button: number,
    isTouch: boolean,
    callbacks: HintBookCallbacks
  ): void {
    if (!this.isOpen) return;
    const rx = ptLogical.x * 2;
    const ry = ptLogical.y * 2;
    this.inputMode = isTouch ? 'touch' : 'mouse';
    this.pointerX = rx;
    this.pointerY = ry;

    if (button === 2) {
      this.rightMouseHeld = true;
      return;
    }

    if (button !== 0 && !isTouch) return;
    if (isTouch) this.touchActive = true;

    // 1. Click outside hardcover closes the Hint Book
    if (rx < BOOK_X || rx > BOOK_X + BOOK_W || ry < BOOK_Y - 16 || ry > BOOK_Y + BOOK_H + 18) {
      callbacks.playSfx('click');
      this.close(callbacks);
      return;
    }

    // 2. Always let top/bottom book chrome buttons respond first ([X], Prev, Next, Chapter Tabs)
    if (this.pointInRect(rx, ry, this.closeBtn)) {
      callbacks.playSfx('click');
      this.close(callbacks);
      return;
    }
    if (this.prevBtn && this.pointInRect(rx, ry, this.prevBtn)) {
      this.turnPage(-1, callbacks);
      return;
    }
    if (this.nextBtn && this.pointInRect(rx, ry, this.nextBtn)) {
      this.turnPage(1, callbacks);
      return;
    }
    for (const tab of this.chapterTabs) {
      if (this.pointInRect(rx, ry, tab.rect)) {
        if (tab.spreadIdx !== this.spreadIndex) {
          this.pageFlipDir = tab.spreadIdx > this.spreadIndex ? 1 : -1;
          this.pageFlipTimer = 1;
          this.spreadIndex = tab.spreadIdx;
          callbacks.playSfx('click');
        }
        return;
      }
    }

    // 3. Grabbing the physical Red Lens card starts a smooth drag (no sound spam!)
    const cardRect = this.getLensCardRect();
    if (this.pointInRect(rx, ry, cardRect)) {
      this.dragging = true;
      this.didDragMove = false;
      this.dragStartX = rx;
      this.dragStartY = ry;
      this.dragOffsetX = rx - this.lensX;
      this.dragOffsetY = ry - this.lensY;
      return;
    }

    // 4. Clicking a sealed Tier II / III bar tears open its wax paper seal
    const spread = this.spreads[this.spreadIndex];
    if (spread) {
      for (const bar of spread.bars) {
        if (this.pointInRect(rx, ry, bar.rect) && !this.isBarUnsealed(bar)) {
          this.unsealBar(bar, callbacks);
          return;
        }
      }
    }
  }

  public handlePointerUp(button: number, callbacks: HintBookCallbacks): void {
    if (button === 2) {
      this.rightMouseHeld = false;
      return;
    }
    if (this.dragging) {
      // Quick click on the Red Lens without dragging: if centered over a sealed bar, unseal it!
      if (!this.didDragMove) {
        const spread = this.spreads[this.spreadIndex];
        const bar = spread?.bars.find(
          (b) => !this.isBarUnsealed(b) && this.pointInRect(this.lensX, this.lensY, b.rect)
        );
        if (bar) {
          this.unsealBar(bar, callbacks);
        }
      }
      this.dragging = false;
      this.didDragMove = false;
    }
    this.touchActive = false;
  }

  public handleWheel(deltaY: number): void {
    if (!this.isOpen) return;
    const step = deltaY < 0 ? 0.25 : -0.25;
    this.wheelZoom = Math.max(0, Math.min(1, this.wheelZoom + step));
  }

  public handleKeyDown(key: string, repeat: boolean, callbacks: HintBookCallbacks): boolean {
    if (!this.isOpen) return false;
    const k = key.toLowerCase();
    if (k === 'shift') {
      this.shiftHeld = true;
      return true;
    }
    if (repeat) return true; // Never spam click SFX while a key is held down

    if (k === 'escape' || k === 'f1' || k === '?' || k === '/') {
      callbacks.playSfx('click');
      this.close(callbacks);
      return true;
    }
    if (k === '[' || k === 'pageup') {
      this.turnPage(-1, callbacks);
      return true;
    }
    if (k === ']' || k === 'pagedown') {
      this.turnPage(1, callbacks);
      return true;
    }
    if (k === 'arrowup' || k === 'w') {
      this.snapToAdjacentBar(0, -1, callbacks);
      return true;
    }
    if (k === 'arrowdown' || k === 's') {
      this.snapToAdjacentBar(0, 1, callbacks);
      return true;
    }
    if (k === 'arrowleft' || k === 'a') {
      if (!this.snapToAdjacentBar(-1, 0, callbacks)) {
        this.turnPage(-1, callbacks);
      }
      return true;
    }
    if (k === 'arrowright' || k === 'd') {
      if (!this.snapToAdjacentBar(1, 0, callbacks)) {
        this.turnPage(1, callbacks);
      }
      return true;
    }
    if (k === 'enter' || k === ' ') {
      this.activateAtLens(callbacks);
      return true;
    }
    if (k === '+' || k === '=') {
      this.wheelZoom = Math.min(1, this.wheelZoom + 0.35);
      return true;
    }
    if (k === '-' || k === '_') {
      this.wheelZoom = Math.max(0, this.wheelZoom - 0.35);
      return true;
    }
    return true;
  }

  public handleKeyUp(key: string): void {
    if (key.toLowerCase() === 'shift') {
      this.shiftHeld = false;
    }
  }

  /**
   * Dedicated gamepad driver for the Red-Lens Hint Book:
   * - Left Stick: smooth free-sliding Red Decoder Card across the pages!
   * - D-Pad: snap cleanly between hint bars (Up/Down) and left/right pages!
   * - RT (analog): smoothly widens the ruby lens & presses it closer to the page!
   * - LB / RB: flip chapters!
   * - A: rip paper seal on focused Tier II/III bar (or toggle wide lock on unsealed bar)!
   * - B / X / Select: close the Hint Book!
   */
  public handleGamepad(
    dt: number,
    stickX: number,
    stickY: number,
    dpadX: number,
    dpadY: number,
    prevDpadX: number,
    prevDpadY: number,
    rtValue: number,
    justPressed: (button: number) => boolean,
    callbacks: HintBookCallbacks
  ): void {
    if (!this.isOpen) return;

    // B (1), X (2), or Select/View (8) closes the Hint Book
    if (justPressed(1) || justPressed(2) || justPressed(8)) {
      callbacks.playSfx('click');
      this.close(callbacks);
      return;
    }

    // LB (4) / RB (5) flip chapter spreads
    if (justPressed(4)) {
      this.turnPage(-1, callbacks);
      return;
    }
    if (justPressed(5)) {
      this.turnPage(1, callbacks);
      return;
    }

    // Analog Right Trigger smoothly controls wide-lens magnifier
    this.gamepadWide = Math.max(0, Math.min(1, rtValue));

    // Left stick: tactile analog glide of the physical Red Decoder Card
    const mag = Math.hypot(stickX, stickY);
    if (mag > 0.16) {
      this.inputMode = 'gamepad';
      this.hasMovedLens = true;
      const scaled = (mag - 0.16) / 0.84;
      const speed = 285 * scaled * scaled;
      const nx = stickX / mag;
      const ny = stickY / mag;
      this.targetLensX = this.clampLensX(this.targetLensX + nx * speed * dt);
      this.targetLensY = this.clampLensY(this.targetLensY + ny * speed * dt);
    }

    // D-Pad edge triggers: snap smoothly between hint bars & left/right pages
    const dpadChanged = dpadX !== prevDpadX || dpadY !== prevDpadY;
    if (dpadChanged && (dpadX !== 0 || dpadY !== 0)) {
      this.inputMode = 'gamepad';
      this.hasMovedLens = true;
      if (dpadY !== 0) {
        this.snapToAdjacentBar(0, dpadY, callbacks);
      } else if (dpadX !== 0) {
        if (!this.snapToAdjacentBar(dpadX, 0, callbacks)) {
          this.turnPage(dpadX > 0 ? 1 : -1, callbacks);
        }
      }
    }

    // A (0): unseal the bar under the Red Lens (or toggle wide-lens reading lock)
    if (justPressed(0)) {
      this.inputMode = 'gamepad';
      this.activateAtLens(callbacks);
    }
  }

  /**
   * Cursor hint for Engine: show Sierra grab hand while hovering or dragging
   * the Red Lens card, and standard arrow everywhere else (never traps cursor!).
   */
  public getCursorKind(ptLogical: Point): 'hand' | 'arrow' | 'none' {
    if (!this.isOpen) return 'arrow';
    if (this.inputMode === 'gamepad') return 'none';
    if (this.dragging) return 'hand';
    const rx = ptLogical.x * 2;
    const ry = ptLogical.y * 2;
    if (this.pointInRect(rx, ry, this.getLensCardRect())) return 'hand';
    return 'arrow';
  }

  public getDebugInfo(): {
    open: boolean;
    spreadIndex: number;
    spreadCount: number;
    sectionId: string | null;
    lensX: number;
    lensY: number;
    dragging: boolean;
    wideAmount: number;
    unsealedCount: number;
    decodedCount: number;
    bars: Array<{ key: string; unsealed: boolean; rect: Rect }>;
  } {
    const spread = this.spreads[this.spreadIndex];
    return {
      open: this.isOpen,
      spreadIndex: this.spreadIndex,
      spreadCount: this.spreads.length,
      sectionId: spread?.section.id ?? null,
      lensX: Math.round(this.lensX),
      lensY: Math.round(this.lensY),
      dragging: this.dragging,
      wideAmount: Number(this.wideAmount.toFixed(2)),
      unsealedCount: this.unsealed.size,
      decodedCount: this.decoded.size,
      bars: (spread?.bars ?? []).map((b) => ({
        key: b.key,
        unsealed: this.isBarUnsealed(b),
        rect: b.rect
      }))
    };
  }

  // --- Rendering ---

  public render(ctx: CanvasRenderingContext2D, elapsed: number): void {
    if (!this.isOpen) return;
    const spread = this.spreads[this.spreadIndex];
    const hoverX = this.inputMode === 'gamepad' ? this.lensX : this.pointerX;
    const hoverY = this.inputMode === 'gamepad' ? this.lensY : this.pointerY;

    ctx.save();

    // 1. Dimmed backdrop over gameplay scene
    ctx.fillStyle = 'rgba(14, 9, 10, 0.78)';
    ctx.fillRect(0, 0, RW, RH);

    // 2. Hardcover crimson outer book silhouette + drop shadow
    ctx.fillStyle = 'rgba(0, 0, 0, 0.45)';
    ctx.fillRect(BOOK_X + 6, BOOK_Y + 7, BOOK_W, BOOK_H);

    ctx.fillStyle = '#5e1623';
    ctx.fillRect(BOOK_X, BOOK_Y, BOOK_W, BOOK_H);
    ctx.strokeStyle = '#9e2e40';
    ctx.lineWidth = 2;
    ctx.strokeRect(BOOK_X + 1, BOOK_Y + 1, BOOK_W - 2, BOOK_H - 2);

    // Stepped paper page edges on left & right
    ctx.fillStyle = '#cfc2a6';
    ctx.fillRect(LEFT_PAGE_X - 5, PAGE_Y + 3, PAGE_W + 5, PAGE_H - 4);
    ctx.fillRect(RIGHT_PAGE_X, PAGE_Y + 3, PAGE_W + 5, PAGE_H - 4);
    ctx.fillStyle = '#dfd4ba';
    ctx.fillRect(LEFT_PAGE_X - 3, PAGE_Y + 1, PAGE_W + 3, PAGE_H - 2);
    ctx.fillRect(RIGHT_PAGE_X, PAGE_Y + 1, PAGE_W + 3, PAGE_H - 2);

    // 3. Cream printed pages (left & right)
    ctx.fillStyle = '#f5eedc';
    ctx.fillRect(LEFT_PAGE_X, PAGE_Y, PAGE_W, PAGE_H);
    ctx.fillRect(RIGHT_PAGE_X, PAGE_Y, PAGE_W, PAGE_H);

    // Subtle aged paper vignette + spine gutter shadow
    const spineGradL = ctx.createLinearGradient(LEFT_PAGE_X + PAGE_W - 22, 0, LEFT_PAGE_X + PAGE_W, 0);
    spineGradL.addColorStop(0, 'rgba(92, 68, 44, 0)');
    spineGradL.addColorStop(1, 'rgba(68, 44, 24, 0.24)');
    ctx.fillStyle = spineGradL;
    ctx.fillRect(LEFT_PAGE_X + PAGE_W - 22, PAGE_Y, 22, PAGE_H);

    const spineGradR = ctx.createLinearGradient(RIGHT_PAGE_X, 0, RIGHT_PAGE_X + 22, 0);
    spineGradR.addColorStop(0, 'rgba(68, 44, 24, 0.22)');
    spineGradR.addColorStop(1, 'rgba(92, 68, 44, 0)');
    ctx.fillStyle = spineGradR;
    ctx.fillRect(RIGHT_PAGE_X, PAGE_Y, 22, PAGE_H);

    // Center spine crease line
    ctx.fillStyle = '#8b755a';
    ctx.fillRect(318, PAGE_Y, 4, PAGE_H);
    ctx.fillStyle = '#69533c';
    ctx.fillRect(319, PAGE_Y, 2, PAGE_H);

    // 4. Headers, chapter title, and Close [X] button
    ctx.textBaseline = 'top';
    ctx.font = HEADER_FONT;
    ctx.fillStyle = '#b8293d';
    ctx.fillText(this.bookTitle.toUpperCase(), LEFT_PAGE_X + PAGE_PAD_X, PAGE_Y + 11);

    // Small decoded counter on left header right side
    const statText = `DECODED: ${this.decoded.size}`;
    drawPixelText(
      ctx,
      statText,
      LEFT_PAGE_X + PAGE_W - PAGE_PAD_X - measurePixelText(statText, 1),
      PAGE_Y + 13,
      1,
      '#b8293d'
    );

    // Crimson header hairline rules
    ctx.fillStyle = 'rgba(184, 41, 61, 0.35)';
    ctx.fillRect(LEFT_PAGE_X + PAGE_PAD_X, PAGE_Y + 26, TEXT_W, 1);
    ctx.fillRect(RIGHT_PAGE_X + PAGE_PAD_X, PAGE_Y + 26, TEXT_W, 1);

    if (spread) {
      ctx.font = SUBHEADER_FONT;
      ctx.fillStyle = '#b8293d';
      const chSuffix =
        spread.totalSpreadsInSection > 1
          ? ` (${spread.spreadIndexInSection + 1}/${spread.totalSpreadsInSection})`
          : '';
      ctx.fillText(spread.section.title + chSuffix, RIGHT_PAGE_X + PAGE_PAD_X, PAGE_Y + 10);
    }

    // Close [X] button in upper-right corner of right page
    const hoverClose = this.pointInRect(hoverX, hoverY, this.closeBtn);
    ctx.fillStyle = hoverClose ? '#b8293d' : '#ede2c8';
    ctx.fillRect(this.closeBtn.x, this.closeBtn.y, this.closeBtn.w, this.closeBtn.h);
    ctx.strokeStyle = '#b8293d';
    ctx.lineWidth = 1;
    ctx.strokeRect(this.closeBtn.x + 0.5, this.closeBtn.y + 0.5, this.closeBtn.w - 1, this.closeBtn.h - 1);
    drawPixelText(
      ctx,
      'X',
      this.closeBtn.x + 7,
      this.closeBtn.y + 5,
      1,
      hoverClose ? '#fff8ec' : '#b8293d'
    );

    // 5. Render questions + red-noise scrambled bars (naked-eye layer)
    const pattern = this.getScramblePattern(ctx);
    if (spread) {
      for (const q of spread.questions) {
        this.drawQuestionHeading(ctx, q, false);
        for (const bar of q.bars) {
          this.drawScrambledBar(ctx, bar, pattern, elapsed, hoverX, hoverY);
        }
      }
    }

    // 6. Render tear-away animations for freshly unsealed bars
    for (const tear of this.tearEffects) {
      this.drawTearAnimation(ctx, tear);
    }

    // 7. Page numbers, Prev/Next buttons, and chapter tabs
    this.renderPageChrome(ctx, hoverX, hoverY);

    // Subtle page-flip shading transition
    if (this.pageFlipTimer > 0) {
      const a = this.pageFlipTimer * 0.22;
      const flipX = this.pageFlipDir > 0 ? RIGHT_PAGE_X : LEFT_PAGE_X;
      ctx.fillStyle = `rgba(92, 42, 46, ${a.toFixed(3)})`;
      ctx.fillRect(flipX, PAGE_Y, PAGE_W, PAGE_H);
    }

    // 8. THE DRAGGABLE OPTICAL RED-CELLOPHANE DECODER CARD
    this.renderRedLensCard(ctx, spread, elapsed);

    // 9. Bottom control legend strip
    const legend =
      this.inputMode === 'gamepad'
        ? 'L-STICK: SLIDE LENS  |  D-PAD: SNAP  |  A: UNSEAL  |  RT: WIDE  |  LB/RB: PAGES  |  B: CLOSE'
        : 'DRAG RED LENS OVER BARS  |  CLICK SEAL TO UNSEAL  |  R-CLICK/WHEEL: WIDE  |  ESC/?: CLOSE';
    const lw = measurePixelText(legend, 1);
    drawPixelText(ctx, legend, Math.round((RW - lw) / 2), RH - 13, 1, '#f0d8a8', '#1f0b0e');

    ctx.restore();
  }

  private drawQuestionHeading(
    ctx: CanvasRenderingContext2D,
    q: LayoutQuestion,
    underRedFilter: boolean
  ): void {
    ctx.font = QUESTION_FONT;
    ctx.textBaseline = 'top';
    ctx.fillStyle = underRedFilter ? 'rgba(226, 78, 96, 0.28)' : '#b8293d';
    let cy = q.y;
    for (let i = 0; i < q.lines.length; i++) {
      ctx.fillText(q.lines[i], q.x, cy);
      cy += 13;
    }

    if (q.solved && !underRedFilter) {
      const badge = 'SOLVED';
      const bw = measurePixelText(badge, 1) + 8;
      const bx = q.x + TEXT_W - bw;
      const by = q.y;
      ctx.fillStyle = 'rgba(184, 41, 61, 0.12)';
      ctx.fillRect(bx, by, bw, 11);
      ctx.strokeStyle = 'rgba(184, 41, 61, 0.65)';
      ctx.lineWidth = 1;
      ctx.strokeRect(bx + 0.5, by + 0.5, bw - 1, 10);
      drawPixelText(ctx, badge, bx + 4, by + 2, 1, '#a02234');
    }
  }

  private drawScrambledBar(
    ctx: CanvasRenderingContext2D,
    bar: LayoutBar,
    pattern: CanvasPattern | null,
    elapsed: number,
    hoverX: number,
    hoverY: number
  ): void {
    const { x, y, w, h } = bar.rect;
    const unsealed = this.isBarUnsealed(bar);

    // Cream paper inside bar
    ctx.fillStyle = '#f5eedc';
    ctx.fillRect(x, y, w, h);

    // Layer A: Camouflaged pale cyan hidden text
    ctx.save();
    ctx.beginPath();
    ctx.rect(x + 2, y + 1, w - 4, h - 2);
    ctx.clip();

    ctx.font = HINT_FONT;
    ctx.textBaseline = 'top';
    ctx.fillStyle = 'rgba(84, 174, 192, 0.44)';
    let ty = y + 5;
    for (const line of bar.lines) {
      ctx.fillText(line, x + 15, ty);
      ty += 12;
    }

    // Layer B: Dense crimson-red filigree scramble pattern masking the cyan text
    if (pattern) {
      ctx.save();
      ctx.translate(bar.patternOffsetX, bar.patternOffsetY);
      ctx.fillStyle = pattern;
      ctx.fillRect(x - bar.patternOffsetX, y - bar.patternOffsetY, w, h);
      ctx.restore();
    } else {
      ctx.fillStyle = 'rgba(214, 50, 74, 0.85)';
      ctx.fillRect(x, y, w, h);
    }

    // Subtle tier badge strip on left edge (1, 2, 3)
    ctx.fillStyle = 'rgba(245, 238, 220, 0.88)';
    ctx.fillRect(x + 1, y + 1, 11, h - 2);
    drawPixelText(ctx, String(bar.tierIndex + 1), x + 4, y + Math.floor((h - 7) / 2), 1, '#b8293d');

    // If sealed (Tier II / III not yet torn open), draw vintage perforated paper seal
    if (!unsealed) {
      const hovered =
        (!this.dragging && this.pointInRect(hoverX, hoverY, bar.rect)) ||
        this.pointInRect(this.lensX, this.lensY, bar.rect);
      const pulse = hovered ? 0.5 + 0.5 * Math.sin(elapsed * 7) : 0;

      const sx = x + 12;
      const sw = w - 16;
      const sy = y + 3;
      const sh = h - 6;

      ctx.fillStyle = hovered ? '#f7ecd1' : '#efe3c6';
      ctx.fillRect(sx, sy, sw, sh);

      ctx.save();
      ctx.setLineDash([3, 2]);
      ctx.strokeStyle = hovered ? '#c8243c' : '#a84452';
      ctx.lineWidth = 1;
      ctx.strokeRect(sx + 0.5, sy + 0.5, sw - 1, sh - 1);
      ctx.restore();

      const waxX = sx + 12;
      const waxY = sy + Math.floor(sh / 2);
      ctx.fillStyle = hovered ? '#d92842' : '#a32134';
      ctx.beginPath();
      ctx.arc(waxX, waxY, 4.5, 0, Math.PI * 2);
      ctx.fill();
      if (hovered) {
        ctx.strokeStyle = `rgba(248, 212, 112, ${(0.55 + pulse * 0.45).toFixed(2)})`;
        ctx.lineWidth = 1.5;
        ctx.stroke();
      }

      const tierName =
        bar.tierIndex === bar.tierCount - 1 && bar.tierCount >= 3
          ? 'SOLUTION'
          : `HINT ${bar.tierIndex + 1}`;
      const prompt =
        this.inputMode === 'gamepad'
          ? `SEALED ${tierName} - [A] TO UNSEAL`
          : `SEALED ${tierName} - CLICK TO UNSEAL`;
      const pw = measurePixelText(prompt, 1);
      drawPixelText(
        ctx,
        prompt,
        Math.max(sx + 21, Math.round(sx + (sw - pw) / 2 + 5)),
        sy + Math.floor((sh - 7) / 2),
        1,
        hovered ? '#9e1529' : '#7d3a42'
      );
    }

    ctx.restore();

    // Crisp hairline bar border
    ctx.strokeStyle = '#7b2a37';
    ctx.lineWidth = 1;
    ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
  }

  private drawTearAnimation(ctx: CanvasRenderingContext2D, tear: TearEffect): void {
    const p = tear.progress;
    const ease = 1 - (1 - p) * (1 - p);
    const alpha = Math.max(0, 1 - p);
    const halfW = (tear.rect.w - 16) / 2;
    const offset = ease * 30;
    const sy = tear.rect.y + 3;
    const sh = tear.rect.h - 6;
    const sx = tear.rect.x + 12;

    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.fillStyle = '#f5e8c8';
    ctx.strokeStyle = '#b8293d';
    ctx.lineWidth = 1;

    ctx.fillRect(sx - offset, sy - ease * 3, halfW, sh);
    ctx.strokeRect(sx - offset + 0.5, sy - ease * 3 + 0.5, halfW - 1, sh - 1);

    ctx.fillRect(sx + halfW + offset, sy + ease * 3, halfW, sh);
    ctx.strokeRect(sx + halfW + offset + 0.5, sy + ease * 3 + 0.5, halfW - 1, sh - 1);

    ctx.restore();
  }

  private renderPageChrome(
    ctx: CanvasRenderingContext2D,
    hoverX: number,
    hoverY: number
  ): void {
    const footerY = PAGE_Y + PAGE_H - 18;
    const leftPageNum = String(this.spreadIndex * 2 + 1);
    const rightPageNum = String(this.spreadIndex * 2 + 2);

    ctx.font = 'bold 10px Georgia, "Times New Roman", serif';
    ctx.fillStyle = '#b8293d';
    ctx.textBaseline = 'top';
    ctx.fillText(leftPageNum, LEFT_PAGE_X + PAGE_W / 2 - 4, footerY + 2);
    ctx.fillText(rightPageNum, RIGHT_PAGE_X + PAGE_W / 2 - 4, footerY + 2);

    // Prev Page button (bottom-left of left page)
    this.prevBtn = null;
    if (this.spreadIndex > 0) {
      const rect: Rect = { x: LEFT_PAGE_X + 12, y: footerY - 3, w: 72, h: 16 };
      this.prevBtn = rect;
      const hover = !this.dragging && this.pointInRect(hoverX, hoverY, rect);
      ctx.fillStyle = hover ? '#b8293d' : '#eadec2';
      ctx.fillRect(rect.x, rect.y, rect.w, rect.h);
      ctx.strokeStyle = '#b8293d';
      ctx.lineWidth = 1;
      ctx.strokeRect(rect.x + 0.5, rect.y + 0.5, rect.w - 1, rect.h - 1);
      const label = this.inputMode === 'gamepad' ? '< LB PREV' : '< PREV';
      drawPixelText(
        ctx,
        label,
        rect.x + Math.round((rect.w - measurePixelText(label, 1)) / 2),
        rect.y + 5,
        1,
        hover ? '#fff8ec' : '#a02234'
      );
    }

    // Next Page button (bottom-right of right page)
    this.nextBtn = null;
    if (this.spreadIndex < this.spreads.length - 1) {
      const rect: Rect = { x: RIGHT_PAGE_X + PAGE_W - 84, y: footerY - 3, w: 72, h: 16 };
      this.nextBtn = rect;
      const hover = !this.dragging && this.pointInRect(hoverX, hoverY, rect);
      ctx.fillStyle = hover ? '#b8293d' : '#eadec2';
      ctx.fillRect(rect.x, rect.y, rect.w, rect.h);
      ctx.strokeStyle = '#b8293d';
      ctx.lineWidth = 1;
      ctx.strokeRect(rect.x + 0.5, rect.y + 0.5, rect.w - 1, rect.h - 1);
      const label = this.inputMode === 'gamepad' ? 'NEXT RB >' : 'NEXT >';
      drawPixelText(
        ctx,
        label,
        rect.x + Math.round((rect.w - measurePixelText(label, 1)) / 2),
        rect.y + 5,
        1,
        hover ? '#fff8ec' : '#a02234'
      );
    }

    // Chapter tabs along top crimson cover lip
    this.chapterTabs = [];
    if (this.spreads.length > 1) {
      const seenSections = new Map<string, number>();
      this.spreads.forEach((s, idx) => {
        if (!seenSections.has(s.section.id)) seenSections.set(s.section.id, idx);
      });
      const entries = [...seenSections.entries()];
      let tx = BOOK_X + 18;
      const ty = BOOK_Y - 14;
      for (const [secId, firstSpreadIdx] of entries) {
        const sec = this.spreads[firstSpreadIdx].section;
        const shortLabel = sec.title.toUpperCase().slice(0, 20);
        const tw = measurePixelText(shortLabel, 1) + 12;
        if (tx + tw > BOOK_X + BOOK_W - 12) break;
        const active = this.spreads[this.spreadIndex]?.section.id === secId;
        const rect: Rect = { x: tx, y: ty, w: tw, h: 14 };
        this.chapterTabs.push({ spreadIdx: firstSpreadIdx, rect, label: shortLabel });

        const hover = !this.dragging && this.pointInRect(hoverX, hoverY, rect);
        ctx.fillStyle = active ? '#b8293d' : hover ? '#6e1e2e' : '#4a1520';
        ctx.fillRect(rect.x, rect.y, rect.w, rect.h);
        ctx.strokeStyle = active || hover ? '#f0cf7b' : '#852b3b';
        ctx.lineWidth = 1;
        ctx.strokeRect(rect.x + 0.5, rect.y + 0.5, rect.w - 1, rect.h - 1);
        drawPixelText(
          ctx,
          shortLabel,
          rect.x + 6,
          rect.y + 4,
          1,
          active || hover ? '#fff7e0' : '#d6a4aa'
        );
        tx += tw + 5;
      }
    }
  }

  private getLensDimensions(): { winW: number; winH: number; padX: number; padY: number } {
    const winW = Math.round(148 + this.wideAmount * 108);
    const winH = Math.round(44 + this.wideAmount * 20);
    return { winW, winH, padX: 13, padY: 13 };
  }

  private getClampedLensCenter(): { drawX: number; drawY: number } {
    const { winW, winH, padX, padY } = this.getLensDimensions();
    const chw = (winW + padX * 2) / 2;
    const chh = (winH + padY * 2) / 2;
    return {
      drawX: Math.max(BOOK_X + 2 + chw, Math.min(BOOK_X + BOOK_W - 2 - chw, this.lensX)),
      drawY: Math.max(BOOK_Y + 2 + chh, Math.min(BOOK_Y + BOOK_H - 2 - chh, this.lensY))
    };
  }

  private getLensCardRect(): Rect {
    const { winW, winH, padX, padY } = this.getLensDimensions();
    const cardW = winW + padX * 2;
    const cardH = winH + padY * 2;
    const { drawX, drawY } = this.getClampedLensCenter();
    return {
      x: drawX - cardW / 2,
      y: drawY - cardH / 2,
      w: cardW,
      h: cardH
    };
  }

  private getLensWindowRect(): Rect {
    const { winW, winH } = this.getLensDimensions();
    const { drawX, drawY } = this.getClampedLensCenter();
    return {
      x: drawX - winW / 2,
      y: drawY - winH / 2,
      w: winW,
      h: winH
    };
  }

  /**
   * Renders the physical draggable Sierra Red Cellophane Decoder Card with a true
   * optical subtractive-red clip pass: inside the ruby window, crimson scramble noise
   * vanishes and the hidden cyan text pops out sharp in dark burgundy-black!
   */
  private renderRedLensCard(
    ctx: CanvasRenderingContext2D,
    spread: SpreadLayout | undefined,
    elapsed: number
  ): void {
    const { winW, winH, padX, padY } = this.getLensDimensions();
    const cardW = winW + padX * 2;
    const cardH = winH + padY * 2;
    const hw = winW / 2;
    const hh = winH / 2;
    const chw = cardW / 2;
    const chh = cardH / 2;
    const { drawX, drawY } = this.getClampedLensCenter();

    const hoveringCard =
      this.inputMode !== 'gamepad' &&
      (this.dragging || this.pointInRect(this.pointerX, this.pointerY, this.getLensCardRect()));

    // Picking up & dragging slightly lifts the card; pressing RT / Wide-Lens presses it flatter
    const dragLift = this.dragging ? 1.35 : 1.0;
    const lift = (1 - this.wideAmount * 0.5) * dragLift;
    const shadowOffX = 4 * lift;
    const shadowOffY = 6 * lift;

    ctx.save();
    ctx.translate(drawX, drawY);
    ctx.rotate(this.lensTilt);

    // 1. Cardboard sleeve drop shadow on the paper below
    ctx.fillStyle = this.dragging ? 'rgba(28, 6, 10, 0.42)' : 'rgba(28, 6, 10, 0.30)';
    this.traceRoundedRect(ctx, -chw + shadowOffX, -chh + shadowOffY, cardW, cardH, 6);
    ctx.fill();

    // 2. Optical Ruby Cellophane Window Pass (clipped strictly to the glass aperture)
    ctx.save();
    this.traceRoundedRect(ctx, -hw, -hh, winW, winH, 3);
    ctx.clip();

    // Translucent ruby cellophane tint over the cream paper
    ctx.fillStyle = 'rgba(204, 24, 46, 0.90)';
    ctx.fillRect(-hw, -hh, winW, winH);

    // Subtle warm inner ruby glow
    const rubyGrad = ctx.createRadialGradient(0, 0, 8, 0, 0, Math.max(hw, hh) * 1.15);
    rubyGrad.addColorStop(0, 'rgba(248, 66, 86, 0.20)');
    rubyGrad.addColorStop(1, 'rgba(110, 6, 18, 0.28)');
    ctx.fillStyle = rubyGrad;
    ctx.fillRect(-hw, -hh, winW, winH);

    // Transform back into book space so decoded text aligns 1:1 with the printed page
    ctx.rotate(-this.lensTilt);
    ctx.translate(-drawX, -drawY);

    let overlapsAnyBar = false;
    if (spread) {
      for (const q of spread.questions) {
        this.drawQuestionHeading(ctx, q, true);
      }

      const winRect = this.getLensWindowRect();
      ctx.font = HINT_FONT;
      ctx.textBaseline = 'top';
      for (const bar of spread.bars) {
        if (this.rectsOverlap(winRect, bar.rect)) overlapsAnyBar = true;
        const { x, y, w, h } = bar.rect;

        ctx.strokeStyle = 'rgba(72, 6, 16, 0.42)';
        ctx.lineWidth = 1;
        ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);

        if (this.isBarUnsealed(bar)) {
          drawPixelText(
            ctx,
            String(bar.tierIndex + 1),
            x + 4,
            y + Math.floor((h - 7) / 2),
            1,
            '#3a050c'
          );
          ctx.fillStyle = '#1b0206';
          let ty = y + 5;
          for (const line of bar.lines) {
            ctx.fillText(line, x + 15, ty);
            ty += 12;
          }
        } else {
          ctx.fillStyle = 'rgba(130, 14, 28, 0.55)';
          ctx.fillRect(x + 12, y + 3, w - 16, h - 6);
          const msg =
            this.inputMode === 'gamepad' ? 'PRESS [A] TO UNSEAL' : 'CLICK TO UNSEAL';
          const mw = measurePixelText(msg, 1);
          drawPixelText(
            ctx,
            msg,
            Math.round(x + 12 + (w - 16 - mw) / 2),
            y + Math.floor((h - 7) / 2),
            1,
            '#ffd6a6'
          );
        }
      }
    }

    // Return to card-local space for resting prompt & cellophane sheen
    ctx.translate(drawX, drawY);
    ctx.rotate(this.lensTilt);

    // When parked untouched over blank bottom paper, show a clear inviting prompt inside the glass
    if (!this.hasMovedLens && !overlapsAnyBar) {
      const invite = this.inputMode === 'gamepad' ? 'SLIDE ME!' : 'DRAG ME!';
      const sub = this.inputMode === 'gamepad' ? 'USE L-STICK OR D-PAD' : 'OVER ANY RED BAR';
      const iw = measurePixelText(invite, 2);
      const sw2 = measurePixelText(sub, 1);
      const pulse = 0.78 + 0.22 * Math.sin(elapsed * 3.5);
      ctx.save();
      ctx.globalAlpha = pulse;
      drawPixelText(ctx, invite, Math.round(-iw / 2), -12, 2, '#fff0d0', '#4d0812');
      drawPixelText(ctx, sub, Math.round(-sw2 / 2), 6, 1, '#ffd4b0', '#4d0812');
      ctx.restore();
    }

    // Shifting glossy specular streak across the ruby cellophane acetate
    const sheenShift = ((drawX * 0.35 + drawY * 0.25) % 90) - 45;
    const sheenGrad = ctx.createLinearGradient(-hw + sheenShift, -hh, hw * 0.5 + sheenShift, hh);
    sheenGrad.addColorStop(0, 'rgba(255, 220, 224, 0)');
    sheenGrad.addColorStop(0.45, 'rgba(255, 215, 220, 0.14)');
    sheenGrad.addColorStop(0.55, 'rgba(255, 235, 238, 0.20)');
    sheenGrad.addColorStop(0.65, 'rgba(255, 220, 224, 0)');
    ctx.fillStyle = sheenGrad;
    ctx.fillRect(-hw, -hh, winW, winH);

    // Inner recessed lip shadow around the cellophane aperture
    ctx.strokeStyle = 'rgba(58, 4, 12, 0.65)';
    ctx.lineWidth = 2;
    this.traceRoundedRect(ctx, -hw + 1, -hh + 1, winW - 2, winH - 2, 2);
    ctx.stroke();

    ctx.restore();

    // 3. Crimson Cardboard Decoder Frame (with punched-out center window)
    ctx.save();
    ctx.beginPath();
    this.traceRoundedRect(ctx, -chw, -chh, cardW, cardH, 6);
    this.traceRoundedRect(ctx, -hw, -hh, winW, winH, 3);
    ctx.fillStyle = this.dragging ? '#9d1c2f' : '#8b1728';
    ctx.fill('evenodd');

    // Outer bevel highlight (warms to gold when hovered or dragged)
    ctx.strokeStyle = hoveringCard ? '#f0cf7b' : '#c83b4f';
    ctx.lineWidth = hoveringCard ? 1.75 : 1.5;
    this.traceRoundedRect(ctx, -chw + 1, -chh + 1, cardW - 2, cardH - 2, 5);
    ctx.stroke();

    ctx.strokeStyle = '#4a0912';
    ctx.lineWidth = 1;
    this.traceRoundedRect(ctx, -chw + 0.5, -chh + 0.5, cardW - 1, cardH - 1, 6);
    ctx.stroke();

    // Inner gold aperture trim
    ctx.strokeStyle = '#e5be63';
    ctx.lineWidth = 1;
    this.traceRoundedRect(ctx, -hw - 0.5, -hh - 0.5, winW + 1, winH + 1, 3);
    ctx.stroke();

    // Vintage gold corner brackets
    ctx.fillStyle = '#f0cf7b';
    const corners: Array<[number, number]> = [
      [-chw + 4, -chh + 4],
      [chw - 7, -chh + 4],
      [-chw + 4, chh - 7],
      [chw - 7, chh - 7]
    ];
    for (const [cx, cy] of corners) {
      ctx.fillRect(cx, cy, 3, 3);
    }

    // Printed cardboard header label
    const label = (this.bookDef?.lensLabel || 'RED LENS').toUpperCase();
    const lw = measurePixelText(label, 1);
    drawPixelText(ctx, label, Math.round(-lw / 2), -chh + 3, 1, '#f7dfb0');

    // Printed bottom edge hint
    const subLabel =
      this.wideAmount > 0.45
        ? 'WIDE LENS'
        : this.dragging
        ? 'RELEASE TO SET DOWN'
        : this.inputMode === 'gamepad'
        ? 'HOLD RT: WIDE'
        : 'DRAG ME - R-CLICK: WIDE';
    const sw = measurePixelText(subLabel, 1);
    drawPixelText(ctx, subLabel, Math.round(-sw / 2), chh - 10, 1, '#e6b29a');

    // Subtle alignment notches on left/right frame edges
    const notchGlow = hoveringCard ? 1.0 : 0.7 + 0.3 * Math.sin(elapsed * 4);
    ctx.fillStyle = `rgba(246, 214, 128, ${notchGlow.toFixed(2)})`;
    ctx.fillRect(-chw + 3, -1, 5, 2);
    ctx.fillRect(chw - 8, -1, 5, 2);

    ctx.restore();
    ctx.restore();
  }

  // --- Helpers ---

  private isBarUnsealed(bar: LayoutBar): boolean {
    return bar.tierIndex === 0 || this.unsealed.has(bar.key);
  }

  private unsealBar(bar: LayoutBar, callbacks: HintBookCallbacks): void {
    this.unsealed.add(bar.key);
    this.decoded.add(bar.key);
    this.tearEffects.push({ rect: { ...bar.rect }, progress: 0 });
    callbacks.playSfx('click');
  }

  private turnPage(dir: -1 | 1, callbacks: HintBookCallbacks): void {
    const next = this.spreadIndex + dir;
    if (next < 0 || next >= this.spreads.length) return;
    this.spreadIndex = next;
    this.pageFlipDir = dir;
    this.pageFlipTimer = 1;
    callbacks.playSfx('click');
    if (this.inputMode === 'gamepad') {
      const firstBar = this.spreads[this.spreadIndex]?.bars[0];
      if (firstBar) {
        this.targetLensX = firstBar.rect.x + firstBar.rect.w / 2;
        this.targetLensY = firstBar.rect.y + firstBar.rect.h / 2;
      }
    }
  }

  private activateAtLens(callbacks: HintBookCallbacks): void {
    const spread = this.spreads[this.spreadIndex];
    if (!spread) return;
    let targetBar = spread.bars.find((b) => this.pointInRect(this.lensX, this.lensY, b.rect));
    if (!targetBar) {
      const win = this.getLensWindowRect();
      targetBar = spread.bars.find((b) => this.rectsOverlap(win, b.rect));
    }
    if (targetBar) {
      if (!this.isBarUnsealed(targetBar)) {
        this.unsealBar(targetBar, callbacks);
      } else {
        this.wheelZoom = this.wheelZoom > 0.5 ? 0 : 1;
        callbacks.playSfx('click');
      }
      return;
    }

    if (this.prevBtn && this.pointInRect(this.lensX, this.lensY, this.prevBtn)) {
      this.turnPage(-1, callbacks);
    } else if (this.nextBtn && this.pointInRect(this.lensX, this.lensY, this.nextBtn)) {
      this.turnPage(1, callbacks);
    } else if (this.pointInRect(this.lensX, this.lensY, this.closeBtn)) {
      callbacks.playSfx('click');
      this.close(callbacks);
    }
  }

  private snapToAdjacentBar(dirX: number, dirY: number, callbacks: HintBookCallbacks): boolean {
    const spread = this.spreads[this.spreadIndex];
    if (!spread || spread.bars.length === 0) return false;

    const bars = spread.bars;
    // If lens is still parked near the bottom, D-pad Up jumps straight to the first bar!
    if (!this.hasMovedLens) {
      this.hasMovedLens = true;
      const first = bars[0];
      this.targetLensX = first.rect.x + first.rect.w / 2;
      this.targetLensY = first.rect.y + first.rect.h / 2;
      callbacks.playSfx('click');
      return true;
    }

    let currentIdx = -1;
    let bestDist = Infinity;
    for (let i = 0; i < bars.length; i++) {
      const b = bars[i];
      const cx = b.rect.x + b.rect.w / 2;
      const cy = b.rect.y + b.rect.h / 2;
      const d = Math.hypot(cx - this.targetLensX, cy - this.targetLensY);
      if (d < bestDist) {
        bestDist = d;
        currentIdx = i;
      }
    }

    let nextBar: LayoutBar | null = null;
    if (dirY !== 0) {
      const nextIdx = Math.max(0, Math.min(bars.length - 1, currentIdx + (dirY > 0 ? 1 : -1)));
      if (nextIdx !== currentIdx) nextBar = bars[nextIdx];
    } else if (dirX !== 0) {
      const curSide = bars[currentIdx]?.pageSide ?? 'left';
      const targetSide = dirX > 0 ? 'right' : 'left';
      if (curSide !== targetSide) {
        const curY = bars[currentIdx]
          ? bars[currentIdx].rect.y + bars[currentIdx].rect.h / 2
          : this.targetLensY;
        const candidates = bars.filter((b) => b.pageSide === targetSide);
        if (candidates.length > 0) {
          candidates.sort(
            (a, b) =>
              Math.abs(a.rect.y + a.rect.h / 2 - curY) -
              Math.abs(b.rect.y + b.rect.h / 2 - curY)
          );
          nextBar = candidates[0];
        }
      }
    }

    if (!nextBar) return false;
    this.targetLensX = nextBar.rect.x + nextBar.rect.w / 2;
    this.targetLensY = nextBar.rect.y + nextBar.rect.h / 2;
    callbacks.playSfx('click');
    return true;
  }

  private rebuildSpreads(callbacks: HintBookCallbacks): void {
    this.spreads = [];
    if (!this.bookDef) return;
    const mctx = this.getMeasureCtx();

    for (const section of this.bookDef.sections) {
      if (section.condition && !callbacks.evalCondition(section.condition)) continue;
      const visibleEntries = section.entries.filter(
        (e) => !e.condition || callbacks.evalCondition(e.condition)
      );
      if (visibleEntries.length === 0) continue;

      const sectionSpreads: SpreadLayout[] = [];
      let pageSide: 'left' | 'right' = 'left';
      let cursorY = CONTENT_TOP;
      let questions: LayoutQuestion[] = [];
      let bars: LayoutBar[] = [];

      const flushSpread = () => {
        if (questions.length === 0) return;
        sectionSpreads.push({
          section,
          spreadIndexInSection: sectionSpreads.length,
          totalSpreadsInSection: 1,
          questions,
          bars
        });
        questions = [];
        bars = [];
        pageSide = 'left';
        cursorY = CONTENT_TOP;
      };

      for (const entry of visibleEntries) {
        const solved = entry.solvedWhen ? callbacks.evalCondition(entry.solvedWhen) : false;
        const qMaxW = solved ? TEXT_W - 50 : TEXT_W;
        const qLines = this.wrapText(mctx, entry.question, QUESTION_FONT, qMaxW);
        const tierLayouts = entry.hints.map((hint, idx) => {
          const lines = this.wrapText(mctx, hint, HINT_FONT, BAR_TEXT_W);
          const h = Math.max(24, lines.length * 12 + 9);
          return { idx, hint, lines, h };
        });

        const totalH =
          qLines.length * 13 +
          5 +
          tierLayouts.reduce((acc, t) => acc + t.h + 3, 0) +
          10;

        if (cursorY + totalH > CONTENT_BOTTOM) {
          if (pageSide === 'left') {
            pageSide = 'right';
            cursorY = CONTENT_TOP;
          } else {
            flushSpread();
          }
        }

        const pageX = pageSide === 'left' ? LEFT_PAGE_X : RIGHT_PAGE_X;
        const x = pageX + PAGE_PAD_X;
        const qY = cursorY;
        cursorY += qLines.length * 13 + 5;

        const entryBars: LayoutBar[] = [];
        for (const t of tierLayouts) {
          const key = `${entry.id}:${t.idx}`;
          const hash = this.hashStr(key);
          const bar: LayoutBar = {
            key,
            entryId: entry.id,
            tierIndex: t.idx,
            tierCount: entry.hints.length,
            text: t.hint,
            lines: t.lines,
            rect: { x, y: cursorY, w: TEXT_W, h: t.h },
            pageSide,
            patternOffsetX: hash % 96,
            patternOffsetY: (hash >> 7) % 48
          };
          entryBars.push(bar);
          bars.push(bar);
          cursorY += t.h + 3;
        }
        cursorY += 10;

        questions.push({
          entry,
          solved,
          pageSide,
          x,
          y: qY,
          lines: qLines,
          bars: entryBars
        });
      }

      flushSpread();
      for (const sp of sectionSpreads) {
        sp.totalSpreadsInSection = sectionSpreads.length;
        this.spreads.push(sp);
      }
    }
  }

  private getScramblePattern(ctx: CanvasRenderingContext2D): CanvasPattern | null {
    if (!this.scrambleTile && typeof document !== 'undefined') {
      const w = 128;
      const h = 64;
      const c = document.createElement('canvas');
      c.width = w;
      c.height = h;
      const g = c.getContext('2d');
      if (g) {
        let seed = 0x51e2a4;
        const rand = () => {
          seed = (seed * 1664525 + 1013904223) >>> 0;
          return seed / 0xffffffff;
        };

        g.fillStyle = 'rgba(222, 66, 86, 0.24)';
        g.fillRect(0, 0, w, h);

        const reds = ['#d63249', '#e24a5f', '#c7263d', '#de3f56'];
        for (let i = 0; i < 340; i++) {
          const x = rand() * w;
          const y = rand() * h;
          const r = 2 + rand() * 5.5;
          const a0 = rand() * Math.PI * 2;
          const a1 = a0 + 1.1 + rand() * 2.8;
          g.strokeStyle = reds[i % reds.length];
          g.lineWidth = 1.1 + rand() * 0.9;
          for (const ox of [-w, 0, w]) {
            for (const oy of [-h, 0, h]) {
              if (x + ox < -10 || x + ox > w + 10 || y + oy < -10 || y + oy > h + 10) continue;
              g.beginPath();
              if (i % 3 === 0) {
                g.moveTo(x + ox - r, y + oy + (rand() - 0.5) * 4);
                g.lineTo(x + ox + r, y + oy + (rand() - 0.5) * 4);
              } else {
                g.arc(x + ox, y + oy, r, a0, a1);
              }
              g.stroke();
            }
          }
        }

        for (let i = 0; i < 520; i++) {
          g.fillStyle = reds[i % reds.length];
          g.fillRect(Math.floor(rand() * w), Math.floor(rand() * h), 2, 1 + (i % 2));
        }

        this.scrambleTile = c;
      }
    }
    return this.scrambleTile ? ctx.createPattern(this.scrambleTile, 'repeat') : null;
  }

  private getMeasureCtx(): CanvasRenderingContext2D | null {
    if (!this.measureCanvas && typeof document !== 'undefined') {
      this.measureCanvas = document.createElement('canvas');
      this.measureCanvas.width = 16;
      this.measureCanvas.height = 16;
    }
    return this.measureCanvas?.getContext('2d') ?? null;
  }

  private wrapText(
    ctx: CanvasRenderingContext2D | null,
    text: string,
    font: string,
    maxWidth: number
  ): string[] {
    if (ctx) ctx.font = font;
    const words = text.trim().split(/\s+/);
    const lines: string[] = [];
    let current = '';
    for (const word of words) {
      const candidate = current ? `${current} ${word}` : word;
      const w = ctx ? ctx.measureText(candidate).width : candidate.length * 6;
      if (current && w > maxWidth) {
        lines.push(current);
        current = word;
      } else {
        current = candidate;
      }
    }
    if (current) lines.push(current);
    return lines.length > 0 ? lines : [''];
  }

  private traceRoundedRect(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    w: number,
    h: number,
    r: number
  ): void {
    const rr = Math.min(r, w / 2, h / 2);
    ctx.moveTo(x + rr, y);
    ctx.lineTo(x + w - rr, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + rr);
    ctx.lineTo(x + w, y + h - rr);
    ctx.quadraticCurveTo(x + w, y + h, x + w - rr, y + h);
    ctx.lineTo(x + rr, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - rr);
    ctx.lineTo(x, y + rr);
    ctx.quadraticCurveTo(x, y, x + rr, y);
    ctx.closePath();
  }

  private clampLensX(x: number): number {
    return Math.max(BOOK_X + 20, Math.min(BOOK_X + BOOK_W - 20, x));
  }

  private clampLensY(y: number): number {
    return Math.max(BOOK_Y + 14, Math.min(BOOK_Y + BOOK_H - 14, y));
  }

  private pointInRect(x: number, y: number, r: Rect): boolean {
    return x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h;
  }

  private rectsOverlap(a: Rect, b: Rect): boolean {
    return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
  }

  private hashStr(s: string): number {
    let h = 2166136261;
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }
}
