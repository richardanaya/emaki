import { AudioManager } from './AudioManager';
import { drawPixelText, measurePixelText } from './PixelFont';
import { SaveManager } from './SaveManager';
import { RH, RW, SceneMaps } from './SceneMaps';
import { SpriteBank } from './SpriteBank';
import {
  ActionDef,
  ConditionDef,
  DebugLayer,
  DialogueChoiceDef,
  EngineSettings,
  GameManifest,
  HotspotDef,
  ItemDef,
  ModalTab,
  Point,
  Rect,
  SaveFile,
  SceneDefinition,
  ScreenMode,
  Verb
} from './schema';

const LW = 320;
const LH = 200;
const TOP_BAR_LH = 24;
const TOP_BAR_RH = 48;

interface ActiveDialogue {
  speaker?: string;
  portrait?: string;
  text: string;
  choices?: DialogueChoiceDef[];
}

interface Petal {
  x: number;
  y: number;
  vx: number;
  vy: number;
  color: string;
}

interface UiButton {
  rect: Rect; // Render coords (640x400)
  label: string;
  disabled?: boolean;
  onClick: () => void;
}

interface SortableDraw {
  sortY: number;
  draw: (ctx: CanvasRenderingContext2D) => void;
}

export class EmakiEngine {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private crtOverlay: HTMLElement | null;

  private manifest: GameManifest;
  private gameBase: string;
  private sprites = new SpriteBank();
  private audio = new AudioManager();
  private saves: SaveManager;

  // Multi-scene cache
  private sceneDefs = new Map<string, SceneDefinition>();
  private sceneMaps = new Map<string, SceneMaps>();
  private currentScene: SceneDefinition | null = null;
  private currentMaps: SceneMaps | null = null;

  // Title & intro slide images (quantized to 320x200 for authentic VGA feel)
  private titleBgCanvas: HTMLCanvasElement | null = null;
  private introBgCanvases = new Map<string, HTMLCanvasElement>();
  private introIndex = 0;

  // World offscreen canvas for twilight normal-mapped lighting
  private worldCanvas: HTMLCanvasElement;
  private worldCtx: CanvasRenderingContext2D;

  // Engine mode & modals
  private mode: ScreenMode = 'title';
  private settingsOpen = false;
  private modalTab: ModalTab = 'settings';
  private inventoryOpen = false;
  private toastText = '';
  private toastTimer = 0;
  private fadeAlpha = 0;
  private fadeDir: 'in' | 'out' | 'none' = 'none';
  private onFadeMidpoint?: () => void;

  // Interactive UI buttons built during render (title menu + modals + dialogue choices)
  private uiButtons: UiButton[] = [];
  private dialogueChoiceButtons: Array<{ rect: Rect; choice: DialogueChoiceDef }> = [];

  // Runtime game state
  private score = 0;
  private inventory: string[] = [];
  private flags: Record<string, boolean> = {};
  private currentVerb: Verb = 'walk';
  private selectedItemId: string | null = null;
  private dialogue: ActiveDialogue | null = null;
  private victoryData: { title: string; subtitle: string; lines: string[] } | null = null;
  private visitedScenes = new Set<string>();
  private hoverText = '';

  private player = {
    x: 42,
    y: 176,
    targetX: 42,
    targetY: 176,
    facing: 'right' as 'left' | 'right',
    walking: false,
    walkFrame: 0,
    walkTimer: 0,
    scale: 0.95,
    pendingAction: undefined as (() => void) | undefined
  };

  private pathQueue: Point[] = [];
  private keysDown = new Set<string>();
  private mouse: Point = { x: 160, y: 120 };
  private isTouchPointer = false;
  private petals: Petal[] = [];
  private lastTime = 0;
  private elapsed = 0;
  private onStateChange?: (verb: Verb, bagOpen: boolean, settingsOpen: boolean) => void;

  private settings: EngineSettings;

  constructor(
    canvas: HTMLCanvasElement,
    manifest: GameManifest,
    crtOverlay: HTMLElement | null = null,
    gameBase = ''
  ) {
    this.canvas = canvas;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Could not initialize 2D context');
    this.ctx = ctx;
    this.ctx.imageSmoothingEnabled = false;
    this.crtOverlay = crtOverlay;

    this.manifest = manifest;
    this.gameBase = gameBase;
    this.saves = new SaveManager(manifest.storagePrefix);
    this.audio.configure(manifest.audio.sfx, manifest.audio.music);

    this.settings = this.saves.loadSettings({
      musicEnabled: true,
      sfxEnabled: true,
      twilightMode: false,
      crtEnabled: false,
      debugLayer: 'none'
    });
    this.applySettings();

    this.worldCanvas = document.createElement('canvas');
    this.worldCanvas.width = RW;
    this.worldCanvas.height = RH;
    this.worldCtx = this.worldCanvas.getContext('2d')!;
    this.worldCtx.imageSmoothingEnabled = false;

    this.bindEvents();
    void this.bootstrap();
    requestAnimationFrame((t) => this.loop(t));
  }

  private async bootstrap(): Promise<void> {
    const slideUrls = new Set(
      (this.manifest.introSlides ?? []).map((s) => s.backgroundUrl)
    );
    await Promise.all([
      this.sprites.loadAll(this.manifest.sprites),
      this.loadTitleImage(this.manifest.titleScreen.backgroundUrl),
      ...Array.from(slideUrls).map((url) => this.loadIntroImage(url))
    ]);
    // Preload start scene in background while user views Main Menu
    void this.ensureSceneLoaded(this.manifest.startSceneId);
  }

  private loadIntroImage(url: string): Promise<void> {
    if (this.introBgCanvases.has(url)) return Promise.resolve();
    return new Promise((resolve) => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => {
        const low = document.createElement('canvas');
        low.width = LW;
        low.height = LH;
        const lctx = low.getContext('2d')!;
        lctx.imageSmoothingEnabled = true;
        lctx.drawImage(img, 0, 0, LW, LH);

        const hi = document.createElement('canvas');
        hi.width = RW;
        hi.height = RH;
        const hctx = hi.getContext('2d')!;
        hctx.imageSmoothingEnabled = false;
        hctx.drawImage(low, 0, 0, RW, RH);
        this.introBgCanvases.set(url, hi);
        resolve();
      };
      img.onerror = () => resolve();
      img.src = url;
    });
  }

  private loadTitleImage(url: string): Promise<void> {
    return new Promise((resolve) => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => {
        // Quantize to 320x200 first then scale to 640x400 for crisp VGA pixel texture
        const low = document.createElement('canvas');
        low.width = LW;
        low.height = LH;
        const lctx = low.getContext('2d')!;
        lctx.imageSmoothingEnabled = true;
        lctx.drawImage(img, 0, 0, LW, LH);

        const hi = document.createElement('canvas');
        hi.width = RW;
        hi.height = RH;
        const hctx = hi.getContext('2d')!;
        hctx.imageSmoothingEnabled = false;
        hctx.drawImage(low, 0, 0, RW, RH);
        this.titleBgCanvas = hi;
        resolve();
      };
      img.onerror = () => resolve();
      img.src = url;
    });
  }

  private applySettings(): void {
    this.audio.setMusicEnabled(this.settings.musicEnabled);
    this.audio.setSfxEnabled(this.settings.sfxEnabled);
    if (this.crtOverlay) {
      this.crtOverlay.classList.toggle('hidden', !this.settings.crtEnabled);
    }
    this.saves.saveSettings(this.settings);
  }

  private showToast(msg: string): void {
    this.toastText = msg;
    this.toastTimer = 2.4;
  }

  // --- Multi-Scene Loading ---

  private resolveGameUrl(path: string): string {
    if (!this.gameBase || /^(https?:|\/|data:)/.test(path)) return path;
    return `${this.gameBase.replace(/\/$/, '')}/${path.replace(/^\.\//, '')}`;
  }

  private async ensureSceneLoaded(sceneId: string): Promise<{
    def: SceneDefinition;
    maps: SceneMaps;
  }> {
    let def = this.sceneDefs.get(sceneId);
    if (!def) {
      const url = this.manifest.scenes[sceneId];
      if (!url) throw new Error(`Unknown scene: ${sceneId}`);
      const resp = await fetch(url);
      def = (await resp.json()) as SceneDefinition;
      // Resolve any relative asset URLs inside scene JSON against gameBase
      def.assets.baseBg = this.resolveGameUrl(def.assets.baseBg);
      if (def.assets.depth) def.assets.depth = this.resolveGameUrl(def.assets.depth);
      if (def.assets.normals) def.assets.normals = this.resolveGameUrl(def.assets.normals);
      if (def.assets.walkmask) def.assets.walkmask = this.resolveGameUrl(def.assets.walkmask);
      if (def.assets.layers) {
        def.assets.layers = def.assets.layers.map((l) => ({
          ...l,
          url: this.resolveGameUrl(l.url)
        }));
      }
      this.sceneDefs.set(sceneId, def);
    }

    let maps = this.sceneMaps.get(sceneId);
    if (!maps) {
      maps = new SceneMaps();
      await maps.load(def.assets);
      this.sceneMaps.set(sceneId, maps);
    }

    return { def, maps };
  }

  private async startNewGame(skipIntro = false): Promise<void> {
    this.audio.unlock();
    this.audio.playSfx('click');
    this.score = 0;
    this.inventory = [...this.manifest.initialInventory];
    this.flags = { ...this.manifest.initialFlags };
    this.currentVerb = 'walk';
    this.selectedItemId = null;
    this.dialogue = null;
    this.victoryData = null;
    this.visitedScenes.clear();
    this.inventoryOpen = false;
    this.settingsOpen = false;

    const firstMusic = Object.keys(this.manifest.audio.music)[0];
    if (firstMusic) this.audio.playMusic(firstMusic);

    if (!skipIntro && this.manifest.introSlides && this.manifest.introSlides.length > 0) {
      this.introIndex = 0;
      this.mode = 'intro';
      void this.ensureSceneLoaded(this.manifest.startSceneId);
      return;
    }

    await this.enterScene(this.manifest.startSceneId);
    this.mode = 'playing';
  }

  private async advanceIntro(): Promise<void> {
    const slides = this.manifest.introSlides ?? [];
    this.audio.playSfx('click');
    if (this.introIndex + 1 < slides.length) {
      this.introIndex++;
    } else {
      await this.enterScene(this.manifest.startSceneId);
      this.mode = 'playing';
    }
  }

  private async applySaveFile(save: SaveFile): Promise<void> {
    this.audio.unlock();
    this.audio.playSfx('click');
    this.score = save.score;
    this.inventory = [...save.inventory];
    this.flags = { ...save.flags };
    this.currentVerb = 'walk';
    this.selectedItemId = null;
    this.dialogue = null;
    this.inventoryOpen = false;
    this.settingsOpen = false;

    await this.enterScene(save.sceneId, {
      x: save.player.x,
      y: save.player.y,
      facing: save.player.facing
    });
    this.mode = 'playing';
    this.showToast(`Loaded: ${save.sceneName}`);
  }

  private createSaveSnapshot(): SaveFile {
    return {
      gameId: this.manifest.id,
      version: this.manifest.version,
      savedAt: new Date().toISOString(),
      sceneId: this.currentScene?.id ?? this.manifest.startSceneId,
      sceneName: this.currentScene?.name ?? 'Unknown',
      score: this.score,
      maxScore: this.manifest.maxScore,
      inventory: [...this.inventory],
      flags: { ...this.flags },
      player: {
        x: Math.round(this.player.x),
        y: Math.round(this.player.y),
        facing: this.player.facing
      }
    };
  }

  private async enterScene(
    sceneId: string,
    spawn?: { x: number; y: number; facing?: 'left' | 'right' }
  ): Promise<void> {
    const { def, maps } = await this.ensureSceneLoaded(sceneId);
    this.visitedScenes.add(sceneId);
    this.flags[`visited_${sceneId}`] = true;
    this.currentScene = def;
    this.currentMaps = maps;
    this.pathQueue = [];
    this.player.pendingAction = undefined;
    this.player.walking = false;
    this.player.walkFrame = 0;

    const sx = spawn?.x ?? def.playerStart.x;
    const sy = spawn?.y ?? def.playerStart.y;
    this.player.x = sx;
    this.player.y = sy;
    this.player.targetX = sx;
    this.player.targetY = sy;
    this.player.facing = spawn?.facing ?? def.playerStart.facing ?? 'right';
    this.player.scale = maps.getScaleAt(sx, sy);

    // Rebuild ambient particles for this scene
    this.petals = [];
    for (const eff of def.ambientEffects ?? []) {
      if (eff.type === 'petals') {
        for (let i = 0; i < eff.count; i++) {
          this.petals.push({
            x: Math.random() * LW,
            y: TOP_BAR_LH + Math.random() * (LH - TOP_BAR_LH),
            vx: -6 - Math.random() * 6,
            vy: 5 + Math.random() * 6,
            color: eff.color
          });
        }
      }
    }

    if (def.musicId) {
      this.audio.playMusic(def.musicId);
    }

    if (def.onEnter) {
      this.runActions(def.onEnter);
    }
  }

  private transitionToScene(
    sceneId: string,
    spawn?: { x: number; y: number; facing?: 'left' | 'right' }
  ): void {
    this.fadeDir = 'out';
    this.onFadeMidpoint = () => {
      void this.enterScene(sceneId, spawn).then(() => {
        this.fadeDir = 'in';
      });
    };
  }

  // --- Declarative JSON Action & Condition Runner ---

  private evalCondition(cond?: ConditionDef): boolean {
    if (!cond) return true;
    if (cond.flag && !this.flags[cond.flag]) return false;
    if (cond.notFlag && this.flags[cond.notFlag]) return false;
    if (cond.hasItem && !this.inventory.includes(cond.hasItem)) return false;
    if (cond.notHasItem && this.inventory.includes(cond.notHasItem)) return false;
    return true;
  }

  private runActions(actions?: ActionDef[]): void {
    if (!actions) return;
    for (const act of actions) {
      if (act.type === 'say') {
        const visibleChoices = act.choices?.filter((c) =>
          this.evalCondition(c.condition)
        );
        this.dialogue = {
          speaker: act.speaker,
          portrait: act.portrait,
          text: act.text,
          choices: visibleChoices
        };
      } else if (act.type === 'closeDialogue') {
        this.dialogue = null;
      } else if (act.type === 'addScore') {
        if (act.onceFlag) {
          if (this.flags[act.onceFlag]) continue;
          this.flags[act.onceFlag] = true;
        }
        this.score = Math.min(this.manifest.maxScore, this.score + act.points);
        this.audio.playSfx('score');
        this.saves.saveAutosave(this.createSaveSnapshot());
      } else if (act.type === 'giveItem') {
        if (!this.inventory.includes(act.itemId)) {
          this.inventory.push(act.itemId);
          this.saves.saveAutosave(this.createSaveSnapshot());
        }
      } else if (act.type === 'removeItem') {
        this.inventory = this.inventory.filter((id) => id !== act.itemId);
        if (this.selectedItemId === act.itemId) {
          this.selectedItemId = null;
          this.currentVerb = 'walk';
        }
        this.saves.saveAutosave(this.createSaveSnapshot());
      } else if (act.type === 'setFlag') {
        this.flags[act.key] = act.value ?? true;
        this.saves.saveAutosave(this.createSaveSnapshot());
      } else if (act.type === 'playSound') {
        this.audio.playSfx(act.sound);
      } else if (act.type === 'changeScene') {
        this.dialogue = null;
        this.transitionToScene(act.sceneId, {
          x: act.spawnX ?? 42,
          y: act.spawnY ?? 176,
          facing: act.facing
        });
      } else if (act.type === 'if') {
        if (this.evalCondition(act.condition)) {
          this.runActions(act.then);
        } else if (act.else) {
          this.runActions(act.else);
        }
      } else if (act.type === 'victory') {
        this.dialogue = null;
        this.victoryData = {
          title: act.title,
          subtitle: act.subtitle,
          lines: act.lines
        };
        this.mode = 'victory';
        this.audio.playSfx('score');
        this.saves.saveAutosave(this.createSaveSnapshot());
      }
    }
  }

  // --- Input Handling ---

  // Public hooks for external / mobile touch controls
  public setStateListener(
    cb: (verb: Verb, bagOpen: boolean, settingsOpen: boolean) => void
  ): void {
    this.onStateChange = cb;
    this.notifyState();
  }

  private notifyState(): void {
    this.onStateChange?.(this.currentVerb, this.inventoryOpen, this.settingsOpen);
  }

  public selectVerb(verb: Verb): void {
    this.audio.unlock();
    if (this.mode !== 'playing') return;
    this.inventoryOpen = false;
    this.settingsOpen = false;
    this.setVerb(verb);
    this.notifyState();
  }

  public toggleBag(): void {
    this.audio.unlock();
    if (this.mode !== 'playing') return;
    this.settingsOpen = false;
    this.inventoryOpen = !this.inventoryOpen;
    this.audio.playSfx('click');
    this.notifyState();
  }

  public toggleSettings(): void {
    this.audio.unlock();
    this.inventoryOpen = false;
    this.settingsOpen = !this.settingsOpen;
    this.modalTab = 'settings';
    this.audio.playSfx('click');
    this.notifyState();
  }

  public setVirtualKey(key: 'w' | 'a' | 's' | 'd', pressed: boolean): void {
    this.audio.unlock();
    if (pressed) this.keysDown.add(key);
    else this.keysDown.delete(key);
  }

  private toLogicalCoords(e: { clientX: number; clientY: number }): Point {
    const rect = this.canvas.getBoundingClientRect();
    return {
      x: Math.max(0, Math.min(LW - 1, ((e.clientX - rect.left) / rect.width) * LW)),
      y: Math.max(0, Math.min(LH - 1, ((e.clientY - rect.top) / rect.height) * LH))
    };
  }

  private bindEvents(): void {
    this.canvas.addEventListener('pointermove', (e) => {
      this.isTouchPointer = e.pointerType === 'touch';
      this.mouse = this.toLogicalCoords(e);
      this.updateHoverText();
    });

    this.canvas.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'touch') {
        e.preventDefault();
        this.isTouchPointer = true;
      } else {
        this.isTouchPointer = false;
      }
      this.audio.unlock();
      const pt = this.toLogicalCoords(e);
      this.mouse = pt;
      if (e.button === 2 && this.mode === 'playing' && !this.settingsOpen) {
        this.cycleVerb();
        this.notifyState();
        return;
      }
      if (e.button === 0 || e.pointerType === 'touch') {
        this.handleLeftClick(pt);
        this.notifyState();
      }
    });

    this.canvas.addEventListener('contextmenu', (e) => e.preventDefault());

    window.addEventListener('keydown', (e) => {
      this.audio.unlock();
      const k = e.key.toLowerCase();
      if (['arrowup', 'arrowdown', 'arrowleft', 'arrowright', ' '].includes(k)) {
        e.preventDefault();
      }

      if (this.mode === 'title') {
        if (e.key === 'Escape' && this.settingsOpen) {
          this.settingsOpen = false;
          this.audio.playSfx('click');
        } else if (e.key === 'Enter' && !this.settingsOpen) {
          const latest = this.saves.loadLatest();
          if (latest) void this.applySaveFile(latest);
          else void this.startNewGame();
        }
        return;
      }

      if (this.mode === 'intro') {
        if (e.key === 'Escape') {
          void this.startNewGame(true);
        } else if (e.key === ' ' || e.key === 'Enter') {
          void this.advanceIntro();
        }
        return;
      }

      if (['w', 'a', 's', 'd', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright'].includes(k)) {
        this.keysDown.add(k);
        return;
      }

      if (this.dialogue?.choices && ['1', '2', '3'].includes(e.key)) {
        const choice = this.dialogue.choices[Number(e.key) - 1];
        if (choice) {
          this.audio.playSfx('click');
          this.dialogue = null;
          this.runActions(choice.actions);
          return;
        }
      }

      if (e.key === 'Escape') {
        if (this.dialogue) {
          this.dialogue = null;
        } else if (this.inventoryOpen) {
          this.inventoryOpen = false;
        } else {
          this.settingsOpen = !this.settingsOpen;
          this.modalTab = 'settings';
        }
        this.audio.playSfx('click');
        return;
      }

      if (this.settingsOpen) return;

      if (e.key === '1') this.setVerb('walk');
      else if (e.key === '2' || k === 'l') this.setVerb('look');
      else if (e.key === '3' || k === 'h') this.setVerb('hand');
      else if (e.key === '4' || k === 't') this.setVerb('talk');
      else if (e.key === '5' || k === 'f') this.setVerb('flirt');
      else if (e.key === '6' || k === 'i') {
        this.inventoryOpen = !this.inventoryOpen;
        this.audio.playSfx('click');
      } else if (k === 'o') {
        this.settingsOpen = true;
        this.modalTab = 'settings';
        this.audio.playSfx('click');
      } else if (e.key === ' ' || e.key === 'Enter') {
        if (this.dialogue && !this.dialogue.choices) {
          this.dialogue = null;
          this.audio.playSfx('click');
        }
      }
    });

    window.addEventListener('keyup', (e) => {
      this.keysDown.delete(e.key.toLowerCase());
    });

    window.addEventListener('blur', () => {
      this.keysDown.clear();
    });
  }

  private setVerb(verb: Verb): void {
    this.currentVerb = verb;
    if (verb !== 'item') this.selectedItemId = null;
    this.audio.playSfx('click');
    this.updateHoverText();
    this.notifyState();
  }

  private cycleVerb(): void {
    const order: Verb[] = ['walk', 'look', 'hand', 'talk', 'flirt'];
    const idx = order.indexOf(this.currentVerb);
    this.setVerb(order[(idx + 1) % order.length]);
  }

  private isHotspotVisible(h: HotspotDef): boolean {
    if (h.visibleIfFlag && !this.flags[h.visibleIfFlag]) return false;
    if (h.hiddenIfFlag && this.flags[h.hiddenIfFlag]) return false;
    return true;
  }

  private getHotspotAt(pt: Point): HotspotDef | null {
    if (!this.currentScene) return null;
    for (const h of this.currentScene.hotspots) {
      if (!this.isHotspotVisible(h)) continue;
      const b = h.bounds;
      if (pt.x >= b.x && pt.x <= b.x + b.w && pt.y >= b.y && pt.y <= b.y + b.h) {
        return h;
      }
    }
    return null;
  }

  private updateHoverText(): void {
    if (this.mode !== 'playing' || this.dialogue || this.inventoryOpen || this.settingsOpen) {
      this.hoverText = '';
      return;
    }
    if (this.mouse.y < TOP_BAR_LH) {
      const rx = this.mouse.x * 2;
      if (rx >= RW - 54 && rx <= RW - 10) {
        this.hoverText = this.manifest.ui.verbLabels.settings ?? 'Settings';
        return;
      }
      const keys = ['walk', 'look', 'hand', 'talk', 'flirt', 'bag'];
      const idx = Math.floor((this.mouse.x - 5) / 25);
      this.hoverText =
        idx >= 0 && idx < 6 ? this.manifest.ui.verbLabels[keys[idx]] ?? '' : '';
      return;
    }
    const h = this.getHotspotAt(this.mouse);
    this.hoverText = h ? h.name : '';
  }

  private checkUiButtonClick(pt: Point): boolean {
    const rx = pt.x * 2;
    const ry = pt.y * 2;
    for (let i = this.uiButtons.length - 1; i >= 0; i--) {
      const btn = this.uiButtons[i];
      if (btn.disabled) continue;
      const r = btn.rect;
      if (rx >= r.x && rx <= r.x + r.w && ry >= r.y && ry <= r.y + r.h) {
        btn.onClick();
        return true;
      }
    }
    return false;
  }

  private handleLeftClick(pt: Point): void {
    // 1. Settings / Save-Load modal, Title screen, Intro cutscene, or Victory screen buttons
    if (
      this.settingsOpen ||
      this.mode === 'title' ||
      this.mode === 'intro' ||
      this.mode === 'victory'
    ) {
      if (this.checkUiButtonClick(pt)) return;
      if (this.mode === 'intro') {
        void this.advanceIntro();
        return;
      }
      if (this.settingsOpen) {
        const rx = pt.x * 2;
        const ry = pt.y * 2;
        if (rx < 92 || rx > 548 || ry < 64 || ry > 356) {
          this.settingsOpen = false;
          this.audio.playSfx('click');
        }
      }
      return;
    }

    // 2. Dialogue active
    if (this.dialogue) {
      const d = this.dialogue;
      if (d.choices && d.choices.length > 0) {
        const rx = pt.x * 2;
        const ry = pt.y * 2;
        for (const item of this.dialogueChoiceButtons) {
          const r = item.rect;
          if (rx >= r.x && rx <= r.x + r.w && ry >= r.y && ry <= r.y + r.h) {
            this.audio.playSfx('click');
            this.dialogue = null;
            this.runActions(item.choice.actions);
            return;
          }
        }
        return;
      }
      this.dialogue = null;
      this.audio.playSfx('click');
      return;
    }

    // 3. Inventory modal open
    if (this.inventoryOpen) {
      const winX = 56;
      const winY = 44;
      const winW = 208;
      const winH = 118;
      if (pt.x < winX || pt.x > winX + winW || pt.y < winY || pt.y > winY + winH) {
        this.inventoryOpen = false;
        this.audio.playSfx('click');
        return;
      }
      if (pt.x >= winX + winW - 14 && pt.y <= winY + 14) {
        this.inventoryOpen = false;
        this.audio.playSfx('click');
        return;
      }
      const gridX = winX + 14;
      const gridY = winY + 20;
      for (let i = 0; i < this.inventory.length; i++) {
        const col = i % 4;
        const row = Math.floor(i / 4);
        const ix = gridX + col * 28;
        const iy = gridY + row * 24;
        if (pt.x >= ix && pt.x <= ix + 22 && pt.y >= iy && pt.y <= iy + 20) {
          this.selectedItemId = this.inventory[i];
          this.currentVerb = 'item';
          this.inventoryOpen = false;
          this.audio.playSfx('click');
          return;
        }
      }
      return;
    }

    // 4. Top Bar clicks (6 verb/bag buttons + Settings Gear on far right)
    if (pt.y < TOP_BAR_LH) {
      const rx = pt.x * 2;
      if (rx >= RW - 54 && rx <= RW - 10) {
        this.settingsOpen = true;
        this.modalTab = 'settings';
        this.audio.playSfx('click');
        return;
      }
      const idx = Math.floor((pt.x - 5) / 25);
      const verbs: Verb[] = ['walk', 'look', 'hand', 'talk', 'flirt'];
      if (idx >= 0 && idx < 5) {
        this.setVerb(verbs[idx]);
      } else if (idx === 5) {
        this.inventoryOpen = true;
        this.audio.playSfx('click');
      }
      return;
    }

    // 5. Scene interaction
    const hotspot = this.getHotspotAt(pt);
    if (!hotspot) {
      this.walkTo(pt);
      this.player.pendingAction = undefined;
      return;
    }

    const walkTarget = hotspot.walkTo ?? {
      x: hotspot.bounds.x + hotspot.bounds.w / 2,
      y: hotspot.bounds.y + hotspot.bounds.h
    };

    const runAction = () => {
      if (hotspot.facing) {
        this.player.facing = hotspot.facing;
      } else {
        this.player.facing =
          hotspot.bounds.x + hotspot.bounds.w / 2 >= this.player.x ? 'right' : 'left';
      }
      const v = this.currentVerb;
      // Default click action when in Walk mode:
      // Exit -> onWalk transition; Person -> Talk; Object/Item -> Look!
      if (v === 'walk' && hotspot.onWalk) {
        this.runActions(hotspot.onWalk);
        return;
      }
      const effectiveVerb: Verb =
        v === 'walk' ? (hotspot.kind === 'person' ? 'talk' : 'look') : v;
      this.executeHotspotVerb(hotspot, effectiveVerb);
    };

    const dist = Math.hypot(this.player.x - walkTarget.x, this.player.y - walkTarget.y);
    if (dist < 14) {
      runAction();
    } else {
      this.walkTo(walkTarget, runAction);
    }
  }

  private executeHotspotVerb(hotspot: HotspotDef, verb: Verb): void {
    const msgs = this.manifest.ui.defaultMessages;
    const fmt = (tpl: string, item?: ItemDef) =>
      tpl
        .replace('{name}', hotspot.name)
        .replace('{item}', item?.name ?? 'that');

    if (verb === 'look') {
      if (hotspot.onLook) this.runActions(hotspot.onLook);
      else this.dialogue = { speaker: 'Narrator', text: fmt(msgs.look) };
    } else if (verb === 'hand') {
      if (hotspot.onHand) this.runActions(hotspot.onHand);
      else this.dialogue = { speaker: 'Narrator', text: fmt(msgs.hand) };
    } else if (verb === 'talk') {
      if (hotspot.onTalk) this.runActions(hotspot.onTalk);
      else this.dialogue = { speaker: 'Narrator', text: fmt(msgs.talk) };
    } else if (verb === 'flirt') {
      if (hotspot.onFlirt) this.runActions(hotspot.onFlirt);
      else this.dialogue = { speaker: 'Narrator', text: fmt(msgs.flirt) };
    } else if (verb === 'item' && this.selectedItemId) {
      const actions = hotspot.onUseItem?.[this.selectedItemId];
      if (actions) {
        this.runActions(actions);
      } else {
        const item = this.manifest.items[this.selectedItemId];
        this.dialogue = { speaker: 'Narrator', text: fmt(msgs.useItem, item) };
      }
    }
  }

  private walkTo(dest: Point, onArrive?: () => void): void {
    if (!this.currentMaps) return;
    const path = this.currentMaps.findPath(this.player.x, this.player.y, dest.x, dest.y);
    this.pathQueue = path;
    if (path.length > 0) {
      this.player.targetX = path[0].x;
      this.player.targetY = path[0].y;
      this.player.walking = true;
      this.player.pendingAction = onArrive;
    } else {
      onArrive?.();
    }
  }

  private getNearestHotspot(maxDist = 34): HotspotDef | null {
    if (!this.currentScene) return null;
    let best: HotspotDef | null = null;
    let bestDist = maxDist;
    for (const h of this.currentScene.hotspots) {
      if (!this.isHotspotVisible(h)) continue;
      const anchor = h.walkTo ?? {
        x: h.bounds.x + h.bounds.w / 2,
        y: h.bounds.y + h.bounds.h
      };
      const d = Math.hypot(this.player.x - anchor.x, this.player.y - anchor.y);
      if (d < bestDist) {
        bestDist = d;
        best = h;
      }
    }
    return best;
  }

  private triggerNearestHotspot(): void {
    const h = this.getNearestHotspot();
    if (!h) return;
    if (h.facing) {
      this.player.facing = h.facing;
    } else {
      this.player.facing =
        h.bounds.x + h.bounds.w / 2 >= this.player.x ? 'right' : 'left';
    }
    if (h.kind === 'exit' && h.onWalk) {
      this.runActions(h.onWalk);
    } else {
      this.executeHotspotVerb(h, h.kind === 'person' ? 'talk' : 'look');
    }
  }

  // --- Update Loop ---

  private update(dt: number): void {
    this.elapsed += dt;

    if (this.toastTimer > 0) {
      this.toastTimer = Math.max(0, this.toastTimer - dt);
    }

    if (this.fadeDir === 'out') {
      this.fadeAlpha = Math.min(1, this.fadeAlpha + dt * 3.2);
      if (this.fadeAlpha >= 1) {
        this.fadeDir = 'none';
        const cb = this.onFadeMidpoint;
        this.onFadeMidpoint = undefined;
        cb?.();
      }
    } else if (this.fadeDir === 'in') {
      this.fadeAlpha = Math.max(0, this.fadeAlpha - dt * 3.2);
      if (this.fadeAlpha <= 0) this.fadeDir = 'none';
    }

    if (this.mode !== 'playing' || !this.currentMaps) return;

    for (const p of this.petals) {
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      if (p.x < 0) p.x = LW;
      if (p.y > LH) {
        p.y = TOP_BAR_LH;
        p.x = Math.random() * LW;
      }
    }

    const pl = this.player;
    const targetScale = this.currentMaps.getScaleAt(pl.x, pl.y);
    pl.scale += (targetScale - pl.scale) * Math.min(1, dt * 8);

    const walkSpeed = this.manifest.player.speed;
    const frameInterval = this.manifest.player.frameInterval;
    const numFrames = Math.max(1, this.manifest.player.walkSprites.length);

    if (!this.dialogue && !this.inventoryOpen && !this.settingsOpen) {
      let kx = 0;
      let ky = 0;
      if (this.keysDown.has('a') || this.keysDown.has('arrowleft')) kx -= 1;
      if (this.keysDown.has('d') || this.keysDown.has('arrowright')) kx += 1;
      if (this.keysDown.has('w') || this.keysDown.has('arrowup')) ky -= 1;
      if (this.keysDown.has('s') || this.keysDown.has('arrowdown')) ky += 1;

      if (kx !== 0 || ky !== 0) {
        this.pathQueue = [];
        pl.pendingAction = undefined;

        const baseAngle = Math.atan2(ky, kx);
        const dirX = Math.cos(baseAngle);
        const dirY = Math.sin(baseAngle);
        const step = walkSpeed * dt;
        let moved = false;

        const fanDeg = [0, -15, 15, -30, 30, -45, 45, -60, 60, -75, 75];
        for (const deg of fanDeg) {
          const ang = baseAngle + (deg * Math.PI) / 180;
          const dx = Math.cos(ang);
          const dy = Math.sin(ang);
          const nx = pl.x + dx * step;
          const ny = pl.y + dy * step;
          if (
            this.currentMaps.isWalkable(nx, ny) &&
            this.currentMaps.isWalkable(pl.x + dx * 3, pl.y + dy * 3)
          ) {
            pl.x = nx;
            pl.y = ny;
            if (Math.abs(dx) > 0.12) pl.facing = dx > 0 ? 'right' : 'left';
            moved = true;
            break;
          }
        }

        if (!moved) {
          const nearest = this.currentMaps.findNearestWalkable(
            pl.x + dirX * 14,
            pl.y + dirY * 14
          );
          const pdx = nearest.x - pl.x;
          const pdy = nearest.y - pl.y;
          const pDist = Math.hypot(pdx, pdy);
          if (pDist > 2 && (pdx * dirX + pdy * dirY) / pDist > 0.2) {
            const subPath = this.currentMaps.findPath(pl.x, pl.y, nearest.x, nearest.y);
            if (subPath.length > 0) {
              const wp = subPath[0];
              const wdx = wp.x - pl.x;
              const wdy = wp.y - pl.y;
              const wDist = Math.hypot(wdx, wdy);
              if (wDist > 0.01) {
                pl.x += (wdx / wDist) * Math.min(step, wDist);
                pl.y += (wdy / wDist) * Math.min(step, wDist);
                if (Math.abs(wdx) > 0.12) pl.facing = wdx > 0 ? 'right' : 'left';
                moved = true;
              }
            }
          }
        }

        pl.targetX = pl.x;
        pl.targetY = pl.y;
        pl.walking = moved;
        if (moved) {
          pl.walkTimer += dt;
          if (pl.walkTimer >= frameInterval) {
            pl.walkTimer -= frameInterval;
            pl.walkFrame = (pl.walkFrame + 1) % numFrames;
          }
        }
        return;
      } else if (this.pathQueue.length === 0) {
        pl.walking = false;
        pl.walkFrame = 0;
        pl.walkTimer = 0;
      }
    }

    if (pl.walking && this.pathQueue.length > 0) {
      const dx = pl.targetX - pl.x;
      const dy = pl.targetY - pl.y;
      const dist = Math.hypot(dx, dy);

      if (Math.abs(dx) > 0.5) pl.facing = dx >= 0 ? 'right' : 'left';

      if (dist <= walkSpeed * dt) {
        pl.x = pl.targetX;
        pl.y = pl.targetY;
        this.pathQueue.shift();
        if (this.pathQueue.length > 0) {
          pl.targetX = this.pathQueue[0].x;
          pl.targetY = this.pathQueue[0].y;
        } else {
          pl.walking = false;
          pl.walkFrame = 0;
          pl.walkTimer = 0;
          const act = pl.pendingAction;
          pl.pendingAction = undefined;
          act?.();
        }
      } else {
        pl.x += (dx / dist) * walkSpeed * dt;
        pl.y += (dy / dist) * walkSpeed * dt;
        pl.walkTimer += dt;
        if (pl.walkTimer >= frameInterval) {
          pl.walkTimer -= frameInterval;
          pl.walkFrame = (pl.walkFrame + 1) % numFrames;
        }
      }
    }
  }

  // --- Rendering ---

  private render(): void {
    const ctx = this.ctx;
    this.uiButtons = [];
    ctx.clearRect(0, 0, RW, RH);

    if (this.mode === 'title') {
      this.renderTitleScreen(ctx);
      if (this.settingsOpen) {
        this.renderSettingsModal(ctx);
      }
      this.renderCursor(ctx, 'walk');
      return;
    }

    if (this.mode === 'intro') {
      this.renderIntroScreen(ctx);
      this.renderCursor(ctx, 'walk');
      return;
    }

    if (this.mode === 'victory') {
      this.renderVictoryScreen(ctx);
      this.renderCursor(ctx, 'walk');
      return;
    }

    this.renderSceneWorld(ctx);
    this.renderTopBar(ctx);
    this.renderHoverAndPrompt(ctx);

    if (this.inventoryOpen) this.renderInventory(ctx);
    if (this.dialogue) this.renderDialogue(ctx);
    if (this.settingsOpen) this.renderSettingsModal(ctx);

    if (this.toastTimer > 0 && this.toastText) {
      ctx.font = 'bold 13px monospace';
      const tw = ctx.measureText(this.toastText).width;
      const tx = Math.round((RW - tw) / 2);
      ctx.fillStyle = 'rgba(20, 36, 66, 0.94)';
      ctx.fillRect(tx - 10, 58, tw + 20, 24);
      ctx.strokeStyle = '#e8c454';
      ctx.lineWidth = 2;
      ctx.strokeRect(tx - 10, 58, tw + 20, 24);
      ctx.fillStyle = '#fce07a';
      ctx.fillText(this.toastText, tx, 74);
    }

    if (this.fadeAlpha > 0) {
      ctx.fillStyle = `rgba(0,0,0,${this.fadeAlpha})`;
      ctx.fillRect(0, 0, RW, RH);
    }

    let cursorKind: Verb | 'exit' =
      this.settingsOpen || this.inventoryOpen || this.dialogue
        ? 'walk'
        : this.currentVerb;

    // Smart contextual cursor in Walk mode: show the default action icon when hovering a hotspot!
    if (
      cursorKind === 'walk' &&
      !this.settingsOpen &&
      !this.inventoryOpen &&
      !this.dialogue &&
      this.mouse.y >= TOP_BAR_LH
    ) {
      const hovered = this.getHotspotAt(this.mouse);
      if (hovered) {
        if (hovered.kind === 'exit') cursorKind = 'exit';
        else if (hovered.kind === 'person') cursorKind = 'talk';
        else cursorKind = 'look';
      }
    }

    this.renderCursor(ctx, cursorKind);
  }

  private renderTitleScreen(ctx: CanvasRenderingContext2D): void {
    if (this.titleBgCanvas) {
      ctx.drawImage(this.titleBgCanvas, 0, 0, RW, RH);
    } else {
      ctx.fillStyle = '#12182b';
      ctx.fillRect(0, 0, RW, RH);
    }

    // Subtle dark gradient top & bottom for crisp title and menu legibility
    ctx.fillStyle = 'rgba(8, 10, 22, 0.45)';
    ctx.fillRect(0, 0, RW, 96);
    ctx.fillStyle = 'rgba(8, 10, 22, 0.62)';
    ctx.fillRect(0, RH - 68, RW, 68);

    // Ornate Gold Title Banner
    const title = this.manifest.title;
    const titleW = measurePixelText(title, 5);
    drawPixelText(
      ctx,
      title,
      Math.round((RW - titleW) / 2),
      18,
      5,
      '#fce07a',
      '#2a1608'
    );

    const sub = this.manifest.subtitle;
    const subW = measurePixelText(sub, 2);
    drawPixelText(
      ctx,
      sub,
      Math.round((RW - subW) / 2),
      64,
      2,
      '#e4d8b4',
      '#14101a'
    );

    // 4 Classic Sierra Main Menu Buttons along bottom bar
    const hasSave = this.saves.hasAnySave();
    const btnW = 136;
    const btnH = 30;
    const gap = 14;
    const totalW = btnW * 4 + gap * 3;
    const startX = Math.round((RW - totalW) / 2);
    const btnY = RH - 52;

    this.drawBevelButton(
      ctx,
      { x: startX, y: btnY, w: btnW, h: btnH },
      'NEW GAME',
      false,
      () => void this.startNewGame()
    );

    this.drawBevelButton(
      ctx,
      { x: startX + (btnW + gap), y: btnY, w: btnW, h: btnH },
      'CONTINUE',
      !hasSave,
      () => {
        const latest = this.saves.loadLatest();
        if (latest) void this.applySaveFile(latest);
      }
    );

    this.drawBevelButton(
      ctx,
      { x: startX + (btnW + gap) * 2, y: btnY, w: btnW, h: btnH },
      'LOAD GAME',
      false,
      () => {
        this.audio.playSfx('click');
        this.settingsOpen = true;
        this.modalTab = 'saves';
      }
    );

    this.drawBevelButton(
      ctx,
      { x: startX + (btnW + gap) * 3, y: btnY, w: btnW, h: btnH },
      'SETTINGS',
      false,
      () => {
        this.audio.playSfx('click');
        this.settingsOpen = true;
        this.modalTab = 'settings';
      }
    );

    if (this.manifest.titleScreen.creditText) {
      const credit = this.manifest.titleScreen.creditText;
      const cw = measurePixelText(credit, 1);
      drawPixelText(ctx, credit, Math.round((RW - cw) / 2), RH - 14, 1, '#9b9078');
    }
  }

  private renderIntroScreen(ctx: CanvasRenderingContext2D): void {
    const slides = this.manifest.introSlides ?? [];
    const slide = slides[this.introIndex];
    if (!slide) return;

    const bg = this.introBgCanvases.get(slide.backgroundUrl) ?? this.titleBgCanvas;
    if (bg) {
      ctx.drawImage(bg, 0, 0, RW, RH);
    } else {
      ctx.fillStyle = '#0e1424';
      ctx.fillRect(0, 0, RW, RH);
    }

    // Subtle letterbox & storybook title banner at top
    ctx.fillStyle = 'rgba(10, 12, 24, 0.72)';
    ctx.fillRect(0, 0, RW, 46);
    ctx.fillStyle = '#e8c454';
    ctx.fillRect(0, 46, RW, 2);

    const header = slide.chapterTitle;
    const hw = measurePixelText(header, 2);
    drawPixelText(ctx, header, Math.round((RW - hw) / 2), 16, 2, '#fce07a', '#241406');

    const pageStr = `${this.introIndex + 1} / ${slides.length}`;
    const pw = measurePixelText(pageStr, 1);
    drawPixelText(ctx, pageStr, RW - pw - 16, 20, 1, '#c8be9e');

    // Bottom classic Sierra narration panel
    const boxX = 24;
    const boxY = 236;
    const boxW = RW - 48;
    const boxH = 148;

    ctx.fillStyle = 'rgba(16, 30, 56, 0.94)';
    ctx.fillRect(boxX, boxY, boxW, boxH);
    ctx.strokeStyle = '#e8c454';
    ctx.lineWidth = 2;
    ctx.strokeRect(boxX + 3, boxY + 3, boxW - 6, boxH - 6);

    let textX = boxX + 20;
    if (slide.portrait) {
      ctx.strokeStyle = '#e8c454';
      ctx.strokeRect(boxX + 15, boxY + 17, 74, 74);
      this.sprites.drawPortrait(ctx, slide.portrait, boxX + 16, boxY + 18, 72);
      textX = boxX + 104;
    }

    ctx.font = '14px monospace';
    ctx.fillStyle = '#f4efe0';
    this.drawWrappedText(
      ctx,
      slide.text,
      textX,
      boxY + 28,
      boxW - (textX - boxX) - 20,
      19
    );

    const isLast = this.introIndex + 1 >= slides.length;
    this.drawBevelButton(
      ctx,
      { x: boxX + 16, y: boxY + boxH - 36, w: 120, h: 24 },
      'SKIP INTRO',
      false,
      () => void this.startNewGame(true)
    );
    this.drawBevelButton(
      ctx,
      { x: boxX + boxW - 156, y: boxY + boxH - 36, w: 140, h: 24 },
      isLast ? 'BEGIN JOURNEY' : 'CONTINUE ->',
      false,
      () => void this.advanceIntro()
    );
  }

  private renderSceneWorld(ctx: CanvasRenderingContext2D): void {
    const maps = this.currentMaps;
    const scene = this.currentScene;

    if (!maps || !scene || !maps.ready || !maps.baseBgCanvas) {
      ctx.fillStyle = '#141c24';
      ctx.fillRect(0, 0, RW, RH);
      return;
    }

    if (this.settings.debugLayer === 'depth' && maps.depthImg) {
      ctx.drawImage(maps.depthImg, 0, 0, RW, RH);
      return;
    }
    if (this.settings.debugLayer === 'normals' && maps.normalImg) {
      ctx.drawImage(maps.normalImg, 0, 0, RW, RH);
      return;
    }
    if (this.settings.debugLayer === 'walkmask' && maps.walkImg) {
      ctx.drawImage(maps.walkImg, 0, 0, RW, RH);
      return;
    }

    const wctx = this.worldCtx;
    wctx.clearRect(0, 0, RW, RH);
    wctx.drawImage(maps.baseBgCanvas, 0, 0);

    const renderList: SortableDraw[] = [];

    // 1. Ambient koi shimmer
    for (const eff of scene.ambientEffects ?? []) {
      if (eff.type === 'koi') {
        renderList.push({
          sortY: 10,
          draw: (c) => {
            const kx = eff.x * 2 + Math.sin(this.elapsed * 0.7) * eff.rangeX * 2;
            const ky = eff.y * 2 + Math.cos(this.elapsed * 0.5) * eff.rangeY * 2;
            c.fillStyle = eff.color;
            c.fillRect(Math.round(kx), Math.round(ky), 10, 4);
            c.fillStyle = '#ffffff';
            c.fillRect(Math.round(kx) + 2, Math.round(ky), 4, 2);
          }
        });
      }
    }

    // 2. Decomposed transparent occluder layers
    for (const occ of maps.occluders) {
      renderList.push({
        sortY: occ.sortY,
        draw: (c) => c.drawImage(occ.canvas, 0, 0)
      });
    }

    // 3. Declarative JSON scene entities (NPCs, animated props & pickable world items)
    for (const ent of scene.entities ?? []) {
      if (ent.visibleIfFlag && !this.flags[ent.visibleIfFlag]) continue;
      if (ent.hiddenIfFlag && this.flags[ent.hiddenIfFlag]) continue;
      renderList.push({
        sortY: ent.sortY,
        draw: (c) => {
          const activeSpriteId =
            ent.frames && ent.frames.length > 0
              ? ent.frames[
                  Math.floor(this.elapsed / (ent.frameInterval ?? 0.35)) %
                    ent.frames.length
                ]
              : ent.spriteId;
          const s = this.sprites.get(activeSpriteId) ?? this.sprites.get(ent.spriteId);
          if (!s) return;
          const th = ent.height;
          const tw = Math.round((s.w / s.h) * th);
          const rx = Math.round(ent.x * 2);
          const ry = Math.round(ent.y * 2);
          if (ent.pulseGlow) {
            const pulse =
              0.72 + 0.28 * Math.sin(this.elapsed * (ent.pulseGlow.speed ?? 2.4));
            const r = Math.round(ent.pulseGlow.radius * 2 * pulse);
            const grad = c.createRadialGradient(
              rx,
              ry - Math.round(th * 0.5),
              2,
              rx,
              ry - Math.round(th * 0.5),
              r
            );
            grad.addColorStop(0, ent.pulseGlow.color);
            grad.addColorStop(1, 'rgba(0,0,0,0)');
            c.fillStyle = grad;
            c.fillRect(rx - r, ry - Math.round(th * 0.5) - r, r * 2, r * 2);
          }
          if (ent.shadow) {
            c.fillStyle = 'rgba(0,0,0,0.3)';
            c.fillRect(rx - Math.round(tw * 0.42), ry - 3, Math.round(tw * 0.84), 4);
          }
          c.drawImage(s.canvas, Math.round(rx - tw / 2), Math.round(ry - th), tw, th);
        }
      });
    }

    // 4. Player actor (data-driven sprites, height, head-centroid pivot, smoothed scale)
    const pl = this.player;
    renderList.push({
      sortY: pl.y,
      draw: (c) => {
        const pDef = this.manifest.player;
        const spriteId = pl.walking
          ? pDef.walkSprites[pl.walkFrame % pDef.walkSprites.length]
          : pDef.idleSprite;
        const s = this.sprites.get(spriteId) ?? this.sprites.get(pDef.idleSprite);
        const sc = pl.scale;
        const bob = pl.walking && pl.walkFrame % 2 === 1 ? -1 : 0;

        c.save();
        c.translate(Math.round(pl.x * 2), Math.round(pl.y * 2));
        c.fillStyle = 'rgba(0,0,0,0.32)';
        c.fillRect(Math.round(-13 * sc), -3, Math.round(26 * sc), 5);
        c.scale(pl.facing === 'left' ? -sc : sc, sc);

        if (s) {
          const th = pDef.baseHeight;
          const ratio = th / s.h;
          const tw = Math.round(s.w * ratio);
          const pivotX = Math.round(s.headCenterX * ratio);
          c.drawImage(s.canvas, -pivotX, -th + bob, tw, th);
        }
        c.restore();
      }
    });

    const keyed = renderList.map((item, idx) => ({ item, idx }));
    keyed.sort((a, b) => a.item.sortY - b.item.sortY || a.idx - b.idx);
    for (const entry of keyed) {
      entry.item.draw(wctx);
    }

    // 5. Ambient petals
    for (const p of this.petals) {
      wctx.fillStyle = p.color;
      wctx.fillRect(Math.round(p.x * 2), Math.round(p.y * 2), 4, 2);
    }

    // 6. Optional normal-mapped Twilight lighting pass
    if (this.settings.twilightMode) {
      const frame = wctx.getImageData(0, 0, RW, RH);
      maps.applyTwilightLighting(frame.data, this.mouse.x, this.mouse.y);
      wctx.putImageData(frame, 0, 0);
    }

    ctx.drawImage(this.worldCanvas, 0, 0);
  }

  private renderTopBar(ctx: CanvasRenderingContext2D): void {
    ctx.fillStyle = '#9e9e9e';
    ctx.fillRect(0, 0, RW, TOP_BAR_RH);
    ctx.fillStyle = '#bdbdbd';
    ctx.fillRect(0, 0, RW, 2);
    ctx.fillStyle = '#4a4a4a';
    ctx.fillRect(0, TOP_BAR_RH - 2, RW, 2);

    // Double gold pixel trim + 4 corner ornaments
    ctx.fillStyle = '#806220';
    ctx.fillRect(2, 2, RW - 4, 2);
    ctx.fillRect(2, TOP_BAR_RH - 4, RW - 4, 2);
    ctx.fillRect(2, 2, 2, TOP_BAR_RH - 4);
    ctx.fillRect(RW - 4, 2, 2, TOP_BAR_RH - 4);

    ctx.fillStyle = '#e8c454';
    ctx.fillRect(4, 3, RW - 8, 2);
    ctx.fillRect(4, TOP_BAR_RH - 5, RW - 8, 2);
    ctx.fillRect(3, 4, 2, TOP_BAR_RH - 8);
    ctx.fillRect(RW - 5, 4, 2, TOP_BAR_RH - 8);

    for (const [cx, cy] of [
      [2, 2],
      [RW - 8, 2],
      [2, TOP_BAR_RH - 8],
      [RW - 8, TOP_BAR_RH - 8]
    ]) {
      ctx.fillStyle = '#f8df7c';
      ctx.fillRect(cx, cy, 6, 6);
      ctx.fillStyle = '#6c4e14';
      ctx.fillRect(cx + 2, cy + 2, 2, 2);
    }

    // 6 verb + inventory buttons on the left
    const icons: Array<'walk' | 'look' | 'hand' | 'talk' | 'flirt' | 'bag'> = [
      'walk',
      'look',
      'hand',
      'talk',
      'flirt',
      'bag'
    ];
    icons.forEach((kind, i) => {
      const bx = 10 + i * 50;
      const by = 7;
      const bw = 42;
      const bh = 34;
      const active =
        (kind === 'bag' && this.inventoryOpen) ||
        (kind !== 'bag' && this.currentVerb === kind);
      this.drawIconTile(ctx, bx, by, bw, bh, active, `icon_${kind}`, String(i + 1));
    });

    // Equipped item recess
    if (this.currentVerb === 'item' && this.selectedItemId) {
      const item = this.manifest.items[this.selectedItemId];
      if (item) {
        const bx = 312;
        const by = 7;
        ctx.fillStyle = '#383838';
        ctx.fillRect(bx - 1, by - 1, 38, 36);
        ctx.fillStyle = '#5c4b28';
        ctx.fillRect(bx, by, 36, 34);
        ctx.strokeStyle = '#f8d264';
        ctx.lineWidth = 2;
        ctx.strokeRect(bx + 1, by + 1, 34, 32);
        this.sprites.drawCentered(ctx, item.spriteId, bx, by, 36, 34, 28);
      }
    }

    // Settings Gear button on far right
    const gearX = RW - 50;
    const gearY = 7;
    this.drawIconTile(ctx, gearX, gearY, 40, 34, this.settingsOpen, 'icon_settings');

    // Crisp 5x7 Pixel Font SCORE left of the Settings Gear (no leading zeros!)
    const scoreStr = `${this.manifest.ui.scoreLabel}: ${this.score} OF ${this.manifest.maxScore}`;
    const scoreW = measurePixelText(scoreStr, 2);
    drawPixelText(
      ctx,
      scoreStr,
      gearX - scoreW - 14,
      Math.round((TOP_BAR_RH - 14) / 2),
      2,
      '#fce07a',
      '#3a2a0e'
    );
  }

  private drawIconTile(
    ctx: CanvasRenderingContext2D,
    bx: number,
    by: number,
    bw: number,
    bh: number,
    active: boolean,
    spriteId: string,
    hotkey?: string
  ): void {
    ctx.fillStyle = '#383838';
    ctx.fillRect(bx - 1, by - 1, bw + 2, bh + 2);
    ctx.fillStyle = active ? '#cfc39b' : '#b6b6b6';
    ctx.fillRect(bx, by, bw, bh);
    ctx.fillStyle = active ? '#635738' : '#e8e8e8';
    ctx.fillRect(bx, by, bw, 2);
    ctx.fillRect(bx, by, 2, bh);
    ctx.fillStyle = active ? '#f6e8b8' : '#666666';
    ctx.fillRect(bx, by + bh - 2, bw, 2);
    ctx.fillRect(bx + bw - 2, by, 2, bh);
    if (active) {
      ctx.strokeStyle = '#e8be4a';
      ctx.lineWidth = 2;
      ctx.strokeRect(bx + 2, by + 2, bw - 4, bh - 4);
    }
    this.sprites.drawCentered(ctx, spriteId, bx, by, bw, bh);
    if (hotkey) {
      drawPixelText(
        ctx,
        hotkey,
        bx + 4,
        by + 4,
        1,
        active ? '#5a4920' : '#636363'
      );
    }
  }

  private renderHoverAndPrompt(ctx: CanvasRenderingContext2D): void {
    if (this.dialogue || this.inventoryOpen || this.settingsOpen) return;

    if (this.hoverText) {
      ctx.font = 'bold 14px monospace';
      const tw = ctx.measureText(this.hoverText).width;
      const tx = Math.min(RW - tw - 16, Math.max(8, Math.round(this.mouse.x * 2 - tw / 2)));
      const ty = Math.max(TOP_BAR_RH + 20, Math.round(this.mouse.y * 2 - 14));
      ctx.fillStyle = 'rgba(16, 14, 18, 0.88)';
      ctx.fillRect(tx - 6, ty - 14, tw + 12, 20);
      ctx.strokeStyle = '#c8a24a';
      ctx.lineWidth = 2;
      ctx.strokeRect(tx - 6, ty - 14, tw + 12, 20);
      ctx.fillStyle = '#ffe58f';
      ctx.fillText(this.hoverText, tx, ty);
    }
  }

  private renderInventory(ctx: CanvasRenderingContext2D): void {
    ctx.fillStyle = 'rgba(0,0,0,0.55)';
    ctx.fillRect(0, TOP_BAR_RH, RW, RH - TOP_BAR_RH);

    const x = 112;
    const y = 88;
    const w = 416;
    const h = 236;

    ctx.fillStyle = '#8e8e8e';
    ctx.fillRect(x, y, w, h);
    ctx.strokeStyle = '#e8c454';
    ctx.lineWidth = 2;
    ctx.strokeRect(x + 3, y + 3, w - 6, h - 6);

    ctx.fillStyle = '#5c1f2c';
    ctx.fillRect(x + 6, y + 6, w - 12, 24);
    ctx.font = 'bold 15px monospace';
    ctx.fillStyle = '#fce07a';
    ctx.fillText(this.manifest.ui.inventoryTitle, x + 16, y + 23);
    ctx.fillText('[X]', x + w - 40, y + 23);

    let hoveredItem: ItemDef | null = null;
    const gridX = x + 28;
    const gridY = y + 40;
    for (let i = 0; i < 8; i++) {
      const col = i % 4;
      const row = Math.floor(i / 4);
      const ix = gridX + col * 56;
      const iy = gridY + row * 48;
      ctx.fillStyle = '#626262';
      ctx.fillRect(ix, iy, 44, 40);
      ctx.strokeStyle = '#383838';
      ctx.lineWidth = 2;
      ctx.strokeRect(ix + 1, iy + 1, 42, 38);

      const itemId = this.inventory[i];
      const item = itemId ? this.manifest.items[itemId] : undefined;
      if (item) {
        this.sprites.drawCentered(ctx, item.spriteId, ix, iy, 44, 40, 30);
        if (
          this.mouse.x * 2 >= ix &&
          this.mouse.x * 2 <= ix + 44 &&
          this.mouse.y * 2 >= iy &&
          this.mouse.y * 2 <= iy + 40
        ) {
          hoveredItem = item;
          ctx.strokeStyle = '#ffe58f';
          ctx.strokeRect(ix + 1, iy + 1, 42, 38);
        }
      }
    }

    ctx.fillStyle = '#d6ceb8';
    ctx.fillRect(x + 16, y + 144, w - 32, 76);
    ctx.fillStyle = '#1e1a16';
    ctx.font = '14px monospace';
    const desc = hoveredItem
      ? `${hoveredItem.name}: ${hoveredItem.description}`
      : 'Click an item to equip it, or click outside to close.';
    this.drawWrappedText(ctx, desc, x + 24, y + 164, w - 48, 18);
  }

  private renderDialogue(ctx: CanvasRenderingContext2D): void {
    this.dialogueChoiceButtons = [];
    const d = this.dialogue;
    if (!d) return;

    const boxX = 20;
    const boxW = RW - 40;
    const textX = d.portrait ? boxX + 94 : boxX + 16;
    const maxTextW = boxW - (textX - boxX) - 18;
    const lineH = 19;

    ctx.font = '14px monospace';
    const textLines = this.wrapLines(ctx, d.text, maxTextW);
    const choices = d.choices ?? [];
    const headerH = d.speaker ? 30 : 16;
    const textBlockH = textLines.length * lineH;
    const choicesBlockH = choices.length > 0 ? 10 + choices.length * 22 : 0;
    const minH = d.portrait ? 98 : 74;
    const boxH = Math.min(
      RH - TOP_BAR_RH - 24,
      Math.max(minH, headerH + textBlockH + choicesBlockH + 18)
    );
    const boxY = RH - boxH - 14;

    ctx.fillStyle = '#142442';
    ctx.fillRect(boxX, boxY, boxW, boxH);
    ctx.strokeStyle = '#e8c454';
    ctx.lineWidth = 2;
    ctx.strokeRect(boxX + 3, boxY + 3, boxW - 6, boxH - 6);

    if (d.portrait) {
      ctx.strokeStyle = '#e8c454';
      ctx.strokeRect(boxX + 13, boxY + 13, 70, 70);
      this.sprites.drawPortrait(ctx, d.portrait, boxX + 14, boxY + 14, 68);
    }

    if (d.speaker) {
      ctx.font = 'bold 15px monospace';
      ctx.fillStyle = '#fce07a';
      ctx.fillText(d.speaker.toUpperCase(), textX, boxY + 25);
    }

    ctx.font = '14px monospace';
    ctx.fillStyle = '#f2eee0';
    let curY = boxY + (d.speaker ? 46 : 30);
    for (const line of textLines) {
      ctx.fillText(line, textX, curY);
      curY += lineH;
    }

    if (choices.length > 0) {
      const startY = curY + 8;
      choices.forEach((c, i) => {
        const cy = startY + i * 22;
        const hitRect: Rect = {
          x: textX - 4,
          y: cy - 15,
          w: boxX + boxW - textX - 10,
          h: 21
        };
        this.dialogueChoiceButtons.push({ rect: hitRect, choice: c });
        const rx = this.mouse.x * 2;
        const ry = this.mouse.y * 2;
        const hovered =
          rx >= hitRect.x &&
          rx <= hitRect.x + hitRect.w &&
          ry >= hitRect.y &&
          ry <= hitRect.y + hitRect.h;
        ctx.fillStyle = hovered ? '#ffe58f' : '#9cc0ff';
        ctx.fillText(c.label, textX, cy);
      });
    }
  }

  private wrapLines(
    ctx: CanvasRenderingContext2D,
    text: string,
    maxWidth: number
  ): string[] {
    const words = text.split(' ');
    const lines: string[] = [];
    let line = '';
    for (const word of words) {
      const test = line ? `${line} ${word}` : word;
      if (ctx.measureText(test).width > maxWidth && line) {
        lines.push(line);
        line = word;
      } else {
        line = test;
      }
    }
    if (line) lines.push(line);
    return lines;
  }

  // --- Classic Sierra Settings & Multi-Slot Save/Load Modal ---

  private renderSettingsModal(ctx: CanvasRenderingContext2D): void {
    ctx.fillStyle = 'rgba(0, 0, 0, 0.62)';
    ctx.fillRect(0, 0, RW, RH);

    const x = 92;
    const y = 64;
    const w = 456;
    const h = 292;

    // Stone-grey bevelled Sierra window
    ctx.fillStyle = '#9a9a9a';
    ctx.fillRect(x, y, w, h);
    ctx.fillStyle = '#d4d4d4';
    ctx.fillRect(x, y, w, 2);
    ctx.fillRect(x, y, 2, h);
    ctx.fillStyle = '#4a4a4a';
    ctx.fillRect(x, y + h - 2, w, 2);
    ctx.fillRect(x + w - 2, y, 2, h);

    ctx.strokeStyle = '#e8c454';
    ctx.lineWidth = 2;
    ctx.strokeRect(x + 4, y + 4, w - 8, h - 8);

    // Header bar
    ctx.fillStyle = '#5c1f2c';
    ctx.fillRect(x + 6, y + 6, w - 12, 26);
    drawPixelText(ctx, 'OPTIONS & SAVE FILES', x + 16, y + 12, 2, '#fce07a', '#2a0e14');

    this.drawBevelButton(
      ctx,
      { x: x + w - 38, y: y + 8, w: 28, h: 22 },
      'X',
      false,
      () => {
        this.settingsOpen = false;
        this.audio.playSfx('click');
      }
    );

    // Three Tabs: SETTINGS | SAVE / LOAD | JOURNAL
    this.drawBevelButton(
      ctx,
      { x: x + 16, y: y + 42, w: 128, h: 26 },
      'SETTINGS',
      false,
      () => {
        this.modalTab = 'settings';
        this.audio.playSfx('click');
      },
      this.modalTab === 'settings'
    );

    this.drawBevelButton(
      ctx,
      { x: x + 152, y: y + 42, w: 136, h: 26 },
      'SAVE / LOAD',
      false,
      () => {
        this.modalTab = 'saves';
        this.audio.playSfx('click');
      },
      this.modalTab === 'saves'
    );

    this.drawBevelButton(
      ctx,
      { x: x + 296, y: y + 42, w: 144, h: 26 },
      'JOURNAL / MAP',
      this.mode !== 'playing',
      () => {
        this.modalTab = 'journal';
        this.audio.playSfx('click');
      },
      this.modalTab === 'journal'
    );

    // Inner panel
    ctx.fillStyle = '#202636';
    ctx.fillRect(x + 16, y + 76, w - 32, 166);
    ctx.strokeStyle = '#6c748a';
    ctx.lineWidth = 2;
    ctx.strokeRect(x + 16, y + 76, w - 32, 166);

    if (this.modalTab === 'settings') {
      const col1 = x + 32;
      const col2 = x + 244;
      const bw = 180;
      const bh = 28;

      this.drawBevelButton(
        ctx,
        { x: col1, y: y + 92, w: bw, h: bh },
        `MUSIC: ${this.settings.musicEnabled ? 'ON' : 'OFF'}`,
        false,
        () => {
          this.settings.musicEnabled = !this.settings.musicEnabled;
          this.applySettings();
          this.audio.playSfx('click');
        }
      );

      this.drawBevelButton(
        ctx,
        { x: col2, y: y + 92, w: bw, h: bh },
        `SFX: ${this.settings.sfxEnabled ? 'ON' : 'OFF'}`,
        false,
        () => {
          this.settings.sfxEnabled = !this.settings.sfxEnabled;
          this.applySettings();
          if (this.settings.sfxEnabled) this.audio.playSfx('click');
        }
      );

      this.drawBevelButton(
        ctx,
        { x: col1, y: y + 132, w: bw, h: bh },
        `LIGHT: ${this.settings.twilightMode ? 'TWILIGHT' : 'DAY'}`,
        false,
        () => {
          this.settings.twilightMode = !this.settings.twilightMode;
          this.applySettings();
          this.audio.playSfx('click');
        }
      );

      this.drawBevelButton(
        ctx,
        { x: col2, y: y + 132, w: bw, h: bh },
        `CRT: ${this.settings.crtEnabled ? 'ON' : 'OFF'}`,
        false,
        () => {
          this.settings.crtEnabled = !this.settings.crtEnabled;
          this.applySettings();
          this.audio.playSfx('click');
        }
      );

      const debugOrder: DebugLayer[] = ['none', 'depth', 'normals', 'walkmask'];
      const debugName =
        this.settings.debugLayer === 'none'
          ? 'GAME'
          : this.settings.debugLayer.toUpperCase();
      this.drawBevelButton(
        ctx,
        { x: col1, y: y + 172, w: bw * 2 + 32, h: bh },
        `VIEW LAYER: ${debugName}`,
        false,
        () => {
          const i = debugOrder.indexOf(this.settings.debugLayer);
          this.settings.debugLayer = debugOrder[(i + 1) % debugOrder.length];
          this.applySettings();
          this.audio.playSfx('click');
        }
      );
    } else if (this.modalTab === 'saves') {
      // SAVE / LOAD TAB — 3 persistent slots + JSON Export/Import
      const slots = this.saves.listSlots();
      for (let i = 0; i < slots.length; i++) {
        const slotNum = i + 1;
        const rowY = y + 86 + i * 38;
        const data = slots[i];

        ctx.fillStyle = '#2d364d';
        ctx.fillRect(x + 24, rowY, w - 48, 32);
        ctx.strokeStyle = '#566280';
        ctx.lineWidth = 1;
        ctx.strokeRect(x + 24, rowY, w - 48, 32);

        ctx.font = 'bold 12px monospace';
        ctx.fillStyle = '#fce07a';
        ctx.fillText(`SLOT ${slotNum}`, x + 32, rowY + 14);

        ctx.font = '11px monospace';
        ctx.fillStyle = data ? '#e2e6f0' : '#8590a8';
        const summary = data
          ? `${data.sceneName} (${data.score}/${data.maxScore})`
          : 'Empty Slot';
        ctx.fillText(summary, x + 32, rowY + 27);

        this.drawBevelButton(
          ctx,
          { x: x + w - 166, y: rowY + 4, w: 64, h: 24 },
          'SAVE',
          this.mode !== 'playing',
          () => {
            const snap = this.createSaveSnapshot();
            this.saves.saveSlot(slotNum, snap);
            this.audio.playSfx('score');
            this.showToast(`Saved to Slot ${slotNum}`);
          }
        );

        this.drawBevelButton(
          ctx,
          { x: x + w - 96, y: rowY + 4, w: 64, h: 24 },
          'LOAD',
          !data,
          () => {
            if (data) void this.applySaveFile(data);
          }
        );
      }

      // Export / Import portable .JSON save file buttons
      this.drawBevelButton(
        ctx,
        { x: x + 24, y: y + 204, w: 196, h: 28 },
        'EXPORT SAVE .JSON',
        this.mode !== 'playing',
        () => {
          this.audio.playSfx('click');
          this.saves.exportToJsonFile(this.createSaveSnapshot());
          this.showToast('Exported JSON save file');
        }
      );

      this.drawBevelButton(
        ctx,
        { x: x + 236, y: y + 204, w: 196, h: 28 },
        'IMPORT SAVE .JSON',
        false,
        () => {
          this.audio.playSfx('click');
          void this.saves.importFromJsonFile().then((loaded) => {
            if (loaded) {
              this.saves.saveSlot(1, loaded);
              void this.applySaveFile(loaded);
            } else {
              this.showToast('Invalid save file');
            }
          });
        }
      );
    } else if (this.modalTab === 'journal') {
      // Data-driven Progress Badges + Visited Scene Fast Travel!
      ctx.font = 'bold 12px monospace';
      ctx.fillStyle = '#fce07a';
      ctx.fillText(
        `CURRENT LOCATION: ${this.currentScene?.name ?? 'Unknown'}`,
        x + 26,
        y + 96
      );

      if (this.manifest.progressBadges && this.manifest.progressBadges.length > 0) {
        ctx.fillStyle = '#c8d2e8';
        ctx.fillText(
          this.manifest.ui.progressLabel ?? 'PROGRESS:',
          x + 26,
          y + 116
        );
        this.manifest.progressBadges.forEach((b, idx) => {
          const earned = Boolean(this.flags[b.flag]);
          const bx = x + 26 + idx * 100;
          const by = y + 124;
          ctx.fillStyle = earned ? '#5c4b22' : '#2a3142';
          ctx.fillRect(bx, by, 92, 24);
          ctx.strokeStyle = earned ? '#fce07a' : '#4a546e';
          ctx.lineWidth = 2;
          ctx.strokeRect(bx, by, 92, 24);
          ctx.font = 'bold 11px monospace';
          ctx.fillStyle = earned ? '#fce07a' : '#6e7894';
          const lbl = earned ? `* ${b.label}` : b.label;
          ctx.fillText(lbl, bx + 8, by + 16);
        });
      }

      ctx.font = 'bold 11px monospace';
      ctx.fillStyle = '#c8d2e8';
      ctx.fillText('FAST TRAVEL (VISITED LOCATIONS):', x + 26, y + 168);

      const allSceneIds = Object.keys(this.manifest.scenes);
      const visited = allSceneIds.filter(
        (id) => this.visitedScenes.has(id) || Boolean(this.flags[`visited_${id}`])
      );
      visited.slice(0, 8).forEach((sid, idx) => {
        const col = idx % 2;
        const row = Math.floor(idx / 2);
        const label = this.manifest.sceneNames?.[sid] ?? sid;
        this.drawBevelButton(
          ctx,
          { x: x + 26 + col * 204, y: y + 174 + row * 17, w: 196, h: 15 },
          label.slice(0, 24),
          sid === this.currentScene?.id,
          () => {
            this.settingsOpen = false;
            this.audio.playSfx('click');
            this.transitionToScene(sid);
          }
        );
      });
    }

    // Bottom modal actions
    if (this.mode === 'playing') {
      this.drawBevelButton(
        ctx,
        { x: x + 16, y: y + h - 38, w: 148, h: 26 },
        'MAIN MENU',
        false,
        () => {
          this.audio.playSfx('click');
          this.saves.saveAutosave(this.createSaveSnapshot());
          this.settingsOpen = false;
          this.mode = 'title';
        }
      );

      this.drawBevelButton(
        ctx,
        { x: x + 174, y: y + h - 38, w: 120, h: 26 },
        'RESTART',
        false,
        () => void this.startNewGame()
      );
    }

    this.drawBevelButton(
      ctx,
      { x: x + w - 136, y: y + h - 38, w: 120, h: 26 },
      'CLOSE',
      false,
      () => {
        this.settingsOpen = false;
        this.audio.playSfx('click');
      }
    );
  }

  private renderVictoryScreen(ctx: CanvasRenderingContext2D): void {
    if (this.currentMaps?.baseBgCanvas) {
      ctx.drawImage(this.currentMaps.baseBgCanvas, 0, 0, RW, RH);
    } else if (this.titleBgCanvas) {
      ctx.drawImage(this.titleBgCanvas, 0, 0, RW, RH);
    }
    ctx.fillStyle = 'rgba(10, 12, 26, 0.72)';
    ctx.fillRect(0, 0, RW, RH);

    const x = 64;
    const y = 38;
    const w = RW - 128;
    const h = RH - 76;

    ctx.fillStyle = '#14223d';
    ctx.fillRect(x, y, w, h);
    ctx.strokeStyle = '#e8c454';
    ctx.lineWidth = 3;
    ctx.strokeRect(x + 4, y + 4, w - 8, h - 8);

    const v = this.victoryData ?? {
      title: 'FINIS',
      subtitle: 'A TALE REMEMBERED',
      lines: []
    };

    const tw = measurePixelText(v.title, 3);
    drawPixelText(ctx, v.title, Math.round((RW - tw) / 2), y + 22, 3, '#fce07a', '#2a1608');

    const sw = measurePixelText(v.subtitle, 2);
    drawPixelText(ctx, v.subtitle, Math.round((RW - sw) / 2), y + 54, 2, '#d8cba4', '#14101a');

    ctx.font = '14px monospace';
    ctx.fillStyle = '#f4efe0';
    let curY = y + 96;
    for (const line of v.lines) {
      curY = this.drawWrappedText(ctx, line, x + 32, curY, w - 64, 19) + 6;
    }

    const scoreStr = `FINAL SCORE: ${this.score} OF ${this.manifest.maxScore}`;
    const scW = measurePixelText(scoreStr, 2);
    drawPixelText(ctx, scoreStr, Math.round((RW - scW) / 2), y + h - 86, 2, '#fce07a', '#2a1608');

    this.drawBevelButton(
      ctx,
      { x: Math.round(RW / 2) - 150, y: y + h - 50, w: 140, h: 30 },
      'PLAY AGAIN',
      false,
      () => void this.startNewGame()
    );
    this.drawBevelButton(
      ctx,
      { x: Math.round(RW / 2) + 10, y: y + h - 50, w: 140, h: 30 },
      'MAIN MENU',
      false,
      () => {
        this.audio.playSfx('click');
        this.mode = 'title';
      }
    );
  }

  private drawBevelButton(
    ctx: CanvasRenderingContext2D,
    rect: Rect,
    label: string,
    disabled: boolean,
    onClick: () => void,
    active = false
  ): void {
    this.uiButtons.push({ rect, label, disabled, onClick });

    const rx = this.mouse.x * 2;
    const ry = this.mouse.y * 2;
    const hovered =
      !disabled &&
      rx >= rect.x &&
      rx <= rect.x + rect.w &&
      ry >= rect.y &&
      ry <= rect.y + rect.h;

    ctx.fillStyle = '#2e2e2e';
    ctx.fillRect(rect.x - 1, rect.y - 1, rect.w + 2, rect.h + 2);

    ctx.fillStyle = disabled
      ? '#747474'
      : active
      ? '#cfc08e'
      : hovered
      ? '#d8cca0'
      : '#b2b2b2';
    ctx.fillRect(rect.x, rect.y, rect.w, rect.h);

    ctx.fillStyle = active ? '#5c5234' : '#e8e8e8';
    ctx.fillRect(rect.x, rect.y, rect.w, 2);
    ctx.fillRect(rect.x, rect.y, 2, rect.h);
    ctx.fillStyle = active ? '#f6e8b8' : '#565656';
    ctx.fillRect(rect.x, rect.y + rect.h - 2, rect.w, 2);
    ctx.fillRect(rect.x + rect.w - 2, rect.y, 2, rect.h);

    ctx.font = 'bold 12px monospace';
    const tw = ctx.measureText(label).width;
    ctx.fillStyle = disabled ? '#4c4c4c' : '#1b1814';
    ctx.fillText(
      label,
      Math.round(rect.x + (rect.w - tw) / 2),
      Math.round(rect.y + rect.h / 2 + 4)
    );
  }

  private renderCursor(ctx: CanvasRenderingContext2D, verb: Verb | 'exit'): void {
    // On touchscreens, hide the floating desktop cursor so there's no lingering arrow after tapping
    if (this.isTouchPointer) return;
    const cx = Math.round(this.mouse.x * 2);
    const cy = Math.round(this.mouse.y * 2);

    if (verb === 'walk') {
      const px = (x: number, y: number, w: number, h: number, color: string) => {
        ctx.fillStyle = color;
        ctx.fillRect(x, y, w, h);
      };
      px(cx, cy, 3, 18, '#000000');
      px(cx + 3, cy + 3, 3, 13, '#000000');
      px(cx + 6, cy + 6, 3, 9, '#000000');
      px(cx + 9, cy + 9, 3, 5, '#000000');
      px(cx + 2, cy + 2, 2, 13, '#ffffff');
      px(cx + 4, cy + 4, 2, 10, '#ffffff');
      px(cx + 6, cy + 6, 2, 7, '#ffffff');
      px(cx + 8, cy + 8, 2, 4, '#ffffff');
      px(cx + 5, cy + 14, 3, 6, '#ffffff');
    } else if (verb === 'exit') {
      const s = this.sprites.get('icon_walk');
      if (s) {
        const cw = Math.round(s.w * 0.85);
        const ch = Math.round(s.h * 0.85);
        ctx.drawImage(s.canvas, cx - Math.round(cw / 2), cy - Math.round(ch / 2), cw, ch);
      }
    } else if (verb === 'item') {
      const item = this.selectedItemId
        ? this.manifest.items[this.selectedItemId]
        : undefined;
      const s = item ? this.sprites.get(item.spriteId) : undefined;
      if (s) {
        const cw = Math.round(s.w * 0.9);
        const ch = Math.round(s.h * 0.9);
        const dx = cx - Math.round(cw / 2);
        const dy = cy - Math.round(ch / 2);
        ctx.drawImage(s.canvas, dx, dy, cw, ch);
        // Tiny golden aiming pip at the exact hotspot center
        ctx.fillStyle = '#000000';
        ctx.fillRect(cx - 2, cy - 2, 5, 5);
        ctx.fillStyle = '#fce07a';
        ctx.fillRect(cx - 1, cy - 1, 3, 3);
      } else {
        ctx.fillStyle = '#000000';
        ctx.fillRect(cx - 8, cy - 2, 17, 5);
        ctx.fillRect(cx - 2, cy - 8, 5, 17);
        ctx.fillStyle = '#ffd866';
        ctx.fillRect(cx - 6, cy - 1, 13, 3);
        ctx.fillRect(cx - 1, cy - 6, 3, 13);
      }
    } else {
      const s = this.sprites.get(`icon_${verb}`);
      if (s) {
        const cw = Math.round(s.w * 0.85);
        const ch = Math.round(s.h * 0.85);
        ctx.drawImage(s.canvas, cx - Math.round(cw / 2), cy - Math.round(ch / 2), cw, ch);
      }
    }
  }

  private drawWrappedText(
    ctx: CanvasRenderingContext2D,
    text: string,
    x: number,
    y: number,
    maxWidth: number,
    lineHeight: number
  ): number {
    const words = text.split(' ');
    let line = '';
    let curY = y;
    for (const word of words) {
      const test = line ? `${line} ${word}` : word;
      if (ctx.measureText(test).width > maxWidth && line) {
        ctx.fillText(line, x, curY);
        line = word;
        curY += lineHeight;
      } else {
        line = test;
      }
    }
    if (line) {
      ctx.fillText(line, x, curY);
      curY += lineHeight;
    }
    return curY;
  }

  private loop(timestamp: number): void {
    const dt = Math.min(0.05, (timestamp - (this.lastTime || timestamp)) / 1000);
    this.lastTime = timestamp;
    this.update(dt);
    this.render();
    requestAnimationFrame((t) => this.loop(t));
  }
}
