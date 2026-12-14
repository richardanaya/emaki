import { AudioManager } from './AudioManager';
import { drawPixelText, measurePixelText } from './PixelFont';
import { drawUiIcon, hasUiIcon } from './UiIcons';
import { SaveManager } from './SaveManager';
import { planPassageRoute, RH, RW, SceneMaps } from './SceneMaps';
import { SpriteBank } from './SpriteBank';
import {
  ActionDef,
  ConditionDef,
  DebugLayer,
  DialogueChoiceDef,
  EngineSettings,
  GameManifest,
  HotspotDef,
  InventoryVerb,
  ItemDef,
  ModalTab,
  Point,
  Rect,
  SaveFile,
  SceneDefinition,
  ScreenMode,
  SynthEra,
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
  revealedChars: number;
  voiceTimer: number;
  isSpeaking: boolean;
  /** Recorded line (resolved URL) played through the era-machine chain. */
  audioUrl?: string;
  usingClip: boolean;
  voiceDuration: number;
  /** 0 = closed, 1 = mid, 2 = open mouth frame. */
  mouthFrame: number;
  mouthHold: number;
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
  private inventoryVerb: InventoryVerb = 'point';
  private inventoryPage = 0;
  private inventoryStatusText = '';
  private topBarSlide = 0;
  private isSceneLoading = false;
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
  private deathData: { title: string; message: string; portrait?: string } | null = null;
  private deathAnim = 0;
  private victoryAnim = 0;
  private dialogueIdleTimer = 0;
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
    pendingAction: undefined as (() => void) | undefined,
    bendTimer: 0,
    bendFrame: 0,
    bendAction: undefined as (() => void) | undefined,
    bendFired: true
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
      debugLayer: 'none',
      talkingHeads: true,
      showDialogueText: false,
      synthEra: 'adlib',
      autoHideTopBar: true
    });
    this.applySettings();

    this.worldCanvas = document.createElement('canvas');
    this.worldCanvas.width = RW;
    this.worldCanvas.height = RH;
    this.worldCtx = this.worldCanvas.getContext('2d')!;
    this.worldCtx.imageSmoothingEnabled = false;

    this.bindEvents();

    // Dev-only handle so headless checks can inspect dialogue/voice state.
    if (
      (import.meta as unknown as { env: { DEV: boolean } }).env.DEV &&
      typeof window !== 'undefined'
    ) {
      (window as unknown as { __emaki?: EmakiEngine }).__emaki = this;
    }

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
    this.audio.setVoiceEnabled(this.settings.talkingHeads);
    this.audio.setSynthEra(this.settings.synthEra);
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
    this.isSceneLoading = true;
    try {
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
        await maps.load(def.assets, def.scaleMode ?? 'perspective', def.fixedScale ?? 1.0);
        this.sceneMaps.set(sceneId, maps);
        // Warm the recorded dialogue so lines start the moment they are triggered
        for (const url of this.collectVoiceUrls(def)) this.audio.preloadVoice(url);
      }

      return { def, maps };
    } finally {
      this.isSceneLoading = false;
    }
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
    this.deathData = null;
    this.visitedScenes.clear();
    this.inventoryOpen = false;
    this.inventoryPage = 0;
    this.inventoryVerb = 'point';
    this.inventoryStatusText = '';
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

    // Every scene has its own quiet era-machine background music synth
    this.audio.playSceneMusic(sceneId, def.musicId, def.musicSynth);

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
        const resolvedPortrait =
          act.portrait ??
          (act.speaker &&
          act.speaker.toLowerCase() === this.manifest.player.name.toLowerCase()
            ? this.manifest.player.portraitSprite
            : undefined);
        const useVoice = this.voiceActive();
        const audioUrl = act.audio ? this.resolveGameUrl(act.audio) : undefined;
        this.dialogue = {
          speaker: act.speaker,
          portrait: resolvedPortrait,
          text: act.text,
          choices: visibleChoices,
          revealedChars: useVoice ? 0 : act.text.length,
          voiceTimer: 0,
          isSpeaking: useVoice,
          audioUrl,
          usingClip: Boolean(audioUrl) && useVoice,
          voiceDuration: audioUrl ? this.audio.getVoiceDuration(audioUrl) ?? 0 : 0,
          mouthFrame: 0,
          mouthHold: 0
        };
        if (audioUrl && useVoice) this.startDialogueVoice(this.dialogue);
      } else if (act.type === 'closeDialogue') {
        this.stopDialogueVoice();
        this.dialogue = null;
      } else if (act.type === 'walkTo') {
        this.walkTo({ x: act.x, y: act.y }, () => {
          if (act.facing) this.player.facing = act.facing;
        });
      } else if (act.type === 'die') {
        this.dialogue = null;
        this.inventoryOpen = false;
        this.settingsOpen = false;
        this.pathQueue = [];
        this.player.walking = false;
        this.player.pendingAction = undefined;
        if (act.sound) {
          this.audio.playSfx(act.sound);
        } else {
          this.audio.playDeathFanfare();
        }
        this.deathData = {
          title: act.title ?? 'YOU HAVE DIED',
          message: act.message,
          portrait: act.portrait ?? this.manifest.player.portraitSprite
        };
        this.deathAnim = 0;
        this.mode = 'death';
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
        this.pathQueue = [];
        this.player.walking = false;
        this.victoryData = {
          title: act.title,
          subtitle: act.subtitle,
          lines: act.lines
        };
        this.victoryAnim = 0;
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

      if (this.mode === 'death') {
        if (this.deathAnim < 2.2) {
          this.deathAnim = 2.6;
        }
        return;
      }

      if (this.mode === 'victory') {
        if (this.victoryAnim < 5.2) {
          this.victoryAnim = 5.8;
        }
        return;
      }

      if (this.dialogue?.choices && ['1', '2', '3'].includes(e.key)) {
        const choice = this.dialogue.choices[Number(e.key) - 1];
        if (choice) {
          this.audio.playSfx('click');
          this.stopDialogueVoice();
          this.dialogue = null;
          this.runActions(choice.actions);
          return;
        }
      }

      if (e.key === 'Escape') {
        if (this.dialogue) {
          this.stopDialogueVoice();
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
      else if (e.key === '2' || k === 'h') this.setVerb('hand');
      else if (e.key === '3' || k === 'l') this.setVerb('look');
      else if (e.key === '4' || k === 't') this.setVerb('talk');
      else if (e.key === '5' && this.selectedItemId) this.setVerb('item');
      else if (e.key === '7' || k === 'f') this.setVerb('flirt');
      else if (e.key === '6' || k === 'i') {
        if (this.dialogue) return;
        this.inventoryOpen = !this.inventoryOpen;
        this.inventoryStatusText = '';
        this.audio.playSfx('click');
      } else if (k === 'o') {
        this.settingsOpen = true;
        this.modalTab = 'settings';
        this.audio.playSfx('click');
      } else if (e.key === ' ' || e.key === 'Enter') {
        if (this.dialogue) {
          if (
            this.dialogue.isSpeaking ||
            this.dialogue.revealedChars < this.dialogue.text.length
          ) {
            this.stopDialogueVoice();
            this.dialogue.revealedChars = this.dialogue.text.length;
            this.dialogue.isSpeaking = false;
            this.audio.playSfx('click');
          } else if (!this.dialogue.choices) {
            this.dialogue = null;
            this.audio.playSfx('click');
          }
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

  private setVerb(verb: Verb, silent = false): void {
    this.currentVerb = verb;
    if (!silent) this.audio.playSfx('click');
    this.updateHoverText();
    this.notifyState();
  }

  private cycleVerb(): void {
    const order: Verb[] = ['walk', 'hand', 'look', 'talk', 'flirt'];
    if (this.selectedItemId) order.push('item');
    const idx = order.indexOf(this.currentVerb);
    // Cycling tools with the right mouse button is silent
    this.setVerb(order[(idx + 1) % order.length], true);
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
    if (this.topBarSlide > 0.5 && this.mouse.y < TOP_BAR_LH) {
      const rx = this.mouse.x * 2;
      if (rx >= RW - 54 && rx <= RW - 10) {
        this.hoverText = this.manifest.ui.verbLabels.settings ?? 'Settings';
        return;
      }
      const keys = ['walk', 'hand', 'look', 'talk', 'flirt', 'item', 'bag'];
      const idx = Math.floor((this.mouse.x - 5) / 25);
      if (idx === 5) {
        const item = this.selectedItemId ? this.manifest.items[this.selectedItemId] : null;
        this.hoverText = item ? `Use ${item.name}` : 'No Item Equipped';
      } else {
        this.hoverText =
          idx >= 0 && idx < keys.length
            ? this.manifest.ui.verbLabels[keys[idx]] ?? ''
            : '';
      }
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
    // 1. Settings / Save-Load modal, Title screen, Intro cutscene, Victory, or Death screen buttons
    if (
      this.settingsOpen ||
      this.mode === 'title' ||
      this.mode === 'intro' ||
      this.mode === 'victory' ||
      this.mode === 'death'
    ) {
      if (this.mode === 'death' && !this.settingsOpen && this.deathAnim < 1.9) {
        this.deathAnim = 2.6;
        return;
      }
      if (this.mode === 'victory' && !this.settingsOpen && this.victoryAnim < 5.0) {
        this.victoryAnim = 5.8;
        return;
      }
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
      if (d.revealedChars < d.text.length || d.isSpeaking) {
        this.stopDialogueVoice();
        d.revealedChars = d.text.length;
        d.isSpeaking = false;
        this.audio.playSfx('click');
        return;
      }
      if (d.choices && d.choices.length > 0) {
        const rx = pt.x * 2;
        const ry = pt.y * 2;
        for (const item of this.dialogueChoiceButtons) {
          const r = item.rect;
          if (rx >= r.x && rx <= r.x + r.w && ry >= r.y && ry <= r.y + r.h) {
            this.audio.playSfx('click');
            this.stopDialogueVoice();
            this.dialogue = null;
            this.runActions(item.choice.actions);
            return;
          }
        }
        return;
      }
      this.stopDialogueVoice();
      this.dialogue = null;
      this.audio.playSfx('click');
      return;
    }

    // 3. Inventory modal open (KQ6-style: LOOK, USE, POINT, TALK, SCROLL, OK)
    if (this.inventoryOpen) {
      if (this.checkUiButtonClick(pt)) return;

      const rx = pt.x * 2;
      const ry = pt.y * 2;
      const winX = 96;
      const winY = 66;
      const winW = 448;
      const winH = 268;
      if (rx < winX || rx > winX + winW || ry < winY || ry > winY + winH) {
        this.inventoryOpen = false;
        this.audio.playSfx('click');
        return;
      }

      const gridX = winX + 36;
      const gridY = winY + 72;
      const pageOffset = this.inventoryPage * 8;
      for (let slot = 0; slot < 8; slot++) {
        const itemIdx = pageOffset + slot;
        if (itemIdx >= this.inventory.length) break;
        const col = slot % 4;
        const row = Math.floor(slot / 4);
        const ix = gridX + col * 98;
        const iy = gridY + row * 56;
        if (rx >= ix && rx <= ix + 84 && ry >= iy && ry <= iy + 48) {
          const itemId = this.inventory[itemIdx];
          const item = this.manifest.items[itemId];
          this.audio.playSfx('click');
          if (!item) return;

          if (this.inventoryVerb === 'point') {
            this.selectedItemId = itemId;
            this.currentVerb = 'item';
            this.inventoryOpen = false;
          } else if (this.inventoryVerb === 'look') {
            this.inventoryStatusText = `${item.name}: ${item.description}`;
          } else if (this.inventoryVerb === 'use') {
            if (item.onUse) {
              this.inventoryOpen = false;
              this.runActions(item.onUse);
            } else {
              this.inventoryStatusText = `Use ${item.name}: Select POINT to take it out and use it in the world.`;
            }
          } else if (this.inventoryVerb === 'talk') {
            if (item.onTalk) {
              this.inventoryOpen = false;
              this.runActions(item.onTalk);
            } else {
              this.inventoryStatusText = `You address the ${item.name}, but it offers no reply.`;
            }
          }
          return;
        }
      }
      return;
    }

    // 4. Top Bar clicks (Walk, Use, Eye, Talk, Flirt, <Item>, Inventory + Settings Gear)
    if (this.topBarSlide > 0.5 && pt.y < TOP_BAR_LH) {
      const rx = pt.x * 2;
      if (rx >= RW - 54 && rx <= RW - 10) {
        this.settingsOpen = true;
        this.modalTab = 'settings';
        this.audio.playSfx('click');
        return;
      }
      const idx = Math.floor((pt.x - 5) / 25);
      if (idx === 0) this.setVerb('walk');
      else if (idx === 1) this.setVerb('hand');
      else if (idx === 2) this.setVerb('look');
      else if (idx === 3) this.setVerb('talk');
      else if (idx === 4) this.setVerb('flirt');
      else if (idx === 5) {
        if (this.selectedItemId) {
          this.setVerb('item');
        } else {
          this.inventoryOpen = true;
          this.inventoryStatusText = '';
          this.audio.playSfx('click');
        }
      } else if (idx === 6) {
        this.inventoryOpen = true;
        this.inventoryStatusText = '';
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

      // Picking a ground object up: crouch down first
      const takesItem = (hotspot.onHand ?? []).some((a) => a.type === 'giveItem');
      if (v === 'hand' && takesItem && this.manifest.player.bendSprites?.length) {
        this.startBend(() => this.executeHotspotVerb(hotspot, 'hand'));
        return;
      }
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

  /**
   * Talking heads are the default way to deliver a line. Text is only printed when
   * the player asks for it in Options, or when no voice can be produced at all.
   */
  private voiceActive(): boolean {
    if (!this.settings.talkingHeads) return false;
    this.audio.resume();
    return this.audio.isVoiceAudible;
  }

  private get dialogueTextVisible(): boolean {
    return this.settings.showDialogueText || !this.voiceActive();
  }

  private showNarratorLine(text: string, audioPath?: string): void {
    const useVoice = this.voiceActive();
    const audioUrl = audioPath ? this.resolveGameUrl(audioPath) : undefined;
    // Without a recorded clip the line is simply read as text — the engine never
    // substitutes synth babble for a voice the game was supposed to have.
    const usingClip = Boolean(audioUrl) && useVoice;
    this.dialogue = {
      speaker: 'Narrator',
      portrait: undefined,
      text,
      revealedChars: usingClip ? 0 : text.length,
      voiceTimer: 0,
      isSpeaking: usingClip,
      usingClip,
      audioUrl,
      voiceDuration: audioUrl ? this.audio.getVoiceDuration(audioUrl) ?? 0 : 0,
      mouthFrame: 0,
      mouthHold: 0
    };
    if (usingClip) this.startDialogueVoice(this.dialogue);
  }

  /** Lip-sync: pick a mouth frame from the live voice level (or the babble). */
  private updateMouth(d: ActiveDialogue, dt: number): void {
    d.mouthHold = Math.max(0, d.mouthHold - dt);
    let target = 0;
    if (d.isSpeaking) {
      if (d.usingClip) {
        const lvl = this.audio.getVoiceLevel();
        target = lvl > 0.55 ? 2 : lvl > 0.22 ? 1 : 0;
      } else {
        target = Math.floor(d.revealedChars / 2) % 2 === 0 ? 1 : 0;
      }
    }
    if (target !== d.mouthFrame && d.mouthHold <= 0) {
      d.mouthFrame = target;
      d.mouthHold = 0.05;
    }
  }

  /** Play a recorded line; the mouth and text cursor follow its real duration. */
  private startDialogueVoice(d: ActiveDialogue): void {
    if (!d.audioUrl) return;
    const url = d.audioUrl;
    void this.audio.playVoiceLine(url, () => {
      if (this.dialogue !== d) return;
      d.isSpeaking = false;
      d.revealedChars = d.text.length;
    }).then((duration) => {
      if (this.dialogue !== d) return;
      if (duration) {
        d.voiceDuration = duration;
        d.usingClip = true;
      } else {
        // Clip unavailable: fall back to the synthesized era babble
        d.usingClip = false;
      }
    });
  }

  private stopDialogueVoice(): void {
    this.audio.stopVoiceLine();
  }

  /** Collect every recorded line in a scene so playback starts instantly. */
  private collectVoiceUrls(def: SceneDefinition): string[] {
    const urls = new Set<string>();
    const walk = (actions?: ActionDef[]) => {
      for (const a of actions ?? []) {
        if (a.type === 'say') {
          if (a.audio) urls.add(this.resolveGameUrl(a.audio));
          for (const c of a.choices ?? []) walk(c.actions);
        } else if (a.type === 'if') {
          walk(a.then);
          walk(a.else);
        }
      }
    };
    walk(def.onEnter);
    for (const h of def.hotspots) {
      walk(h.onLook);
      walk(h.onHand);
      walk(h.onTalk);
      walk(h.onFlirt);
      walk(h.onWalk);
      for (const actions of Object.values(h.onUseItem ?? {})) walk(actions);
    }
    return Array.from(urls);
  }

  private executeHotspotVerb(hotspot: HotspotDef, verb: Verb): void {
    const msgs = this.manifest.ui.defaultMessages;
    const voice = this.manifest.ui.defaultVoice;
    const fmt = (tpl: string, item?: ItemDef) =>
      tpl
        .replace('{name}', hotspot.name)
        .replace('{item}', item?.name ?? 'that');

    if (verb === 'look') {
      if (hotspot.onLook) this.runActions(hotspot.onLook);
      else this.showNarratorLine(fmt(msgs.look), voice?.look);
    } else if (verb === 'hand') {
      if (hotspot.onHand) this.runActions(hotspot.onHand);
      else this.showNarratorLine(fmt(msgs.hand), voice?.hand);
    } else if (verb === 'talk') {
      if (hotspot.onTalk) this.runActions(hotspot.onTalk);
      else this.showNarratorLine(fmt(msgs.talk), voice?.talk);
    } else if (verb === 'flirt') {
      if (hotspot.onFlirt) this.runActions(hotspot.onFlirt);
      else this.showNarratorLine(fmt(msgs.flirt), voice?.flirt);
    } else if (verb === 'item' && this.selectedItemId) {
      const actions = hotspot.onUseItem?.[this.selectedItemId];
      if (actions) {
        this.runActions(actions);
      } else {
        const item = this.manifest.items[this.selectedItemId];
        this.showNarratorLine(fmt(msgs.useItem, item), voice?.useItem);
      }
    }
  }

  /** Crouch-to-pick-up animation; the action fires once he reaches the ground. */
  private startBend(onPickUp: () => void): void {
    this.pathQueue = [];
    this.player.walking = false;
    this.player.bendTimer = 0.58;
    this.player.bendFrame = 0;
    this.player.bendAction = onPickUp;
    this.player.bendFired = false;
  }

  private walkTo(dest: Point, onArrive?: () => void): void {
    if (!this.currentMaps) return;
    const from = { x: this.player.x, y: this.player.y };
    const passage = planPassageRoute(this.currentScene?.autoWalk, from, dest);

    let path: Point[];
    if (passage && passage.length > 0) {
      // Authored passage: BFS to the near mouth, walk the lane, then BFS to the click.
      path = [];
      const entry = passage[0];
      if (Math.hypot(entry.x - from.x, entry.y - from.y) > 6) {
        path.push(...this.currentMaps.findPath(from.x, from.y, entry.x, entry.y));
      }
      path.push(...passage);
      const exit = passage[passage.length - 1];
      if (Math.hypot(dest.x - exit.x, dest.y - exit.y) > 6) {
        path.push(...this.currentMaps.findPath(exit.x, exit.y, dest.x, dest.y));
      }
      path = this.dedupePath(path, from);
    } else {
      path = this.currentMaps.findPath(from.x, from.y, dest.x, dest.y);
    }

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

  /** Drop duplicate / zero-length waypoints so stitched routes don't stall. */
  private dedupePath(path: Point[], from: Point): Point[] {
    const out: Point[] = [];
    for (const p of path) {
      const prev = out.length > 0 ? out[out.length - 1] : from;
      if (Math.hypot(p.x - prev.x, p.y - prev.y) < 2) continue;
      out.push(p);
    }
    return out;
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

    if (this.mode === 'death') {
      this.deathAnim += dt;
      return;
    }
    if (this.mode === 'victory') {
      this.victoryAnim += dt;
      return;
    }

    if (this.mode !== 'playing' || !this.currentMaps) return;

    // Auto-hiding top bar (KQ6-style: hidden until mouse moves near top)
    // The bar stays out of the way while a talking head is on screen
    const wantTopBar =
      !this.dialogue &&
      (!this.settings.autoHideTopBar ||
        this.inventoryOpen ||
        this.settingsOpen ||
        this.mouse.y < 14 ||
        (this.topBarSlide > 0.05 && this.mouse.y < TOP_BAR_LH + 4));
    const targetSlide = wantTopBar ? 1 : 0;
    this.topBarSlide += (targetSlide - this.topBarSlide) * Math.min(1, dt * 12);

    // Keep the hover label honest: scene changes, modals and walking all move what
    // is under a stationary mouse.
    this.updateHoverText();

    // Talking head speech. A recorded line drives the pacing from its real
    // duration; otherwise the synthesized babble paces the reveal cursor.
    if (this.dialogue && this.dialogue.isSpeaking) {
      const d = this.dialogue;
      if (d.revealedChars < d.text.length) {
        const rate =
          d.voiceDuration > 0
            ? d.text.length / Math.max(0.6, d.voiceDuration * 0.92)
            : 26;
        d.revealedChars = Math.min(d.text.length, d.revealedChars + dt * rate);
        if (!d.usingClip && d.audioUrl) {
          d.voiceTimer += dt;
          if (d.voiceTimer >= 0.078) {
            d.voiceTimer = 0;
            const idx = Math.min(d.text.length - 1, Math.floor(d.revealedChars));
            const ch = d.text[idx];
            if (ch && /[a-z0-9]/i.test(ch)) {
              this.audio.playVoiceSyllable(d.speaker, ch.charCodeAt(0));
            }
          }
        }
      } else if (!d.usingClip) {
        d.isSpeaking = false;
      }
    }

    if (this.dialogue) this.updateMouth(this.dialogue, dt);

    // A delivered recorded line closes itself instead of waiting for a click
    if (this.dialogue && !this.dialogue.isSpeaking && this.dialogue.usingClip) {
      const hasChoices = (this.dialogue.choices?.length ?? 0) > 0;
      if (hasChoices) {
        this.dialogueIdleTimer = 0;
      } else {
        this.dialogueIdleTimer += dt;
        const wait = this.dialogueTextVisible ? 2.2 : 0.3;
        if (this.dialogueIdleTimer >= wait) {
          this.stopDialogueVoice();
          this.dialogue = null;
          this.dialogueIdleTimer = 0;
        }
      }
    } else {
      this.dialogueIdleTimer = 0;
    }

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

    // Pick-up crouch: lean, reach the ground, rise
    if (pl.bendTimer > 0) {
      pl.bendTimer = Math.max(0, pl.bendTimer - dt);
      pl.bendFrame = pl.bendTimer > 0.4 ? 0 : pl.bendTimer > 0.18 ? 1 : 2;
      if (!pl.bendFired && pl.bendTimer <= 0.34) {
        pl.bendFired = true;
        const act = pl.bendAction;
        pl.bendAction = undefined;
        act?.();
      }
      if (pl.bendTimer === 0) pl.bendFrame = 0;
    }

    const walkSpeed = this.manifest.player.speed;
    const frameInterval = this.manifest.player.walkFps
      ? 1 / Math.max(1, this.manifest.player.walkFps)
      : this.manifest.player.frameInterval;
    const numFrames = Math.max(1, this.manifest.player.walkSprites.length);

    // Movement is click-driven only: no keyboard walking.
    if (
      !this.dialogue &&
      !this.inventoryOpen &&
      !this.settingsOpen &&
      this.pathQueue.length === 0
    ) {
      pl.walking = false;
      pl.walkFrame = 0;
      pl.walkTimer = 0;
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
      this.renderCursor(ctx, 'arrow');
      return;
    }

    if (this.mode === 'intro') {
      this.renderIntroScreen(ctx);
      this.renderCursor(ctx, 'arrow');
      return;
    }

    if (this.mode === 'victory') {
      this.renderVictoryScreen(ctx);
      this.renderCursor(ctx, 'arrow');
      return;
    }

    if (this.mode === 'death') {
      this.renderDeathScreen(ctx);
      if (this.settingsOpen) {
        this.renderSettingsModal(ctx);
      }
      this.renderCursor(ctx, 'arrow');
      return;
    }

    this.renderSceneWorld(ctx);
    if (this.topBarSlide > 0.02) {
      this.renderTopBar(ctx);
    }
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

    const isAutoMoving =
      this.isSceneLoading ||
      this.fadeDir !== 'none' ||
      (this.player.walking && (Boolean(this.player.pendingAction) || this.pathQueue.length > 0));

    let cursorKind: Verb | 'exit' | 'busy' | 'arrow' = isAutoMoving
      ? 'busy'
      : this.settingsOpen || this.dialogue
      ? 'arrow'
      : this.inventoryOpen
      ? this.inventoryVerb === 'point'
        ? 'walk'
        : this.inventoryVerb === 'use'
        ? 'hand'
        : this.inventoryVerb
      : this.currentVerb;

    // Smart contextual cursor in Walk mode: show the default action icon when hovering a hotspot!
    if (
      cursorKind === 'walk' &&
      !this.settingsOpen &&
      !this.inventoryOpen &&
      !this.dialogue &&
      (this.topBarSlide < 0.5 || this.mouse.y >= TOP_BAR_LH)
    ) {
      const hovered = this.getHotspotAt(this.mouse);
      if (hovered) {
        if (hovered.kind === 'exit') cursorKind = 'exit';
        else if (hovered.kind === 'person') cursorKind = 'talk';
        else cursorKind = 'look';
      }
    }

    if (this.isSceneLoading) {
      this.renderLoadingBadge(ctx);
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

    this.drawScrollDropCapText(
      ctx,
      slide.text,
      textX,
      boxY + 14,
      boxW - (textX - boxX) - 20,
      19,
      '#f4efe0'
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
            // Legacy soft glow (older scenes only) — saltwind uses `glint` instead.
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

          // Occasional hard-edged pixel sparkle: a flash frame or two, then dark again.
          const glint = ent.glint;
          if (glint && glint.sprites.length > 0) {
            const period = Math.max(0.5, glint.period ?? 3.4);
            const frameInterval = Math.max(0.04, glint.frameInterval ?? 0.12);
            const delay = Math.max(0, glint.delay ?? 0.5);
            // Desynchronise items so a scene full of them never blinks in unison.
            const phase = ((ent.x * 7 + ent.y * 13) % 100) / 100;
            const cycle = (this.elapsed + phase * period) % period - delay;
            const window = frameInterval * glint.sprites.length;
            if (cycle >= 0 && cycle < window) {
              const frame = Math.min(
                glint.sprites.length - 1,
                Math.floor(cycle / frameInterval)
              );
              const g = this.sprites.get(glint.sprites[frame]);
              if (g) {
                const size = glint.size ?? g.w;
                const gw = Math.max(1, Math.round((g.w / g.h) * size));
                const gx = rx + Math.round((glint.x ?? 0) * 2) - Math.round(gw / 2);
                const gy =
                  ry - th + Math.round((glint.y ?? 0) * 2) - Math.round(size / 2);
                c.drawImage(g.canvas, Math.round(gx), Math.round(gy), gw, size);
              }
            }
          }
        }
      });
    }

    // 4. Player actor (data-driven sprites, height, head-centroid pivot, smoothed scale)
    const pl = this.player;
    renderList.push({
      sortY: pl.y,
      draw: (c) => {
        const pDef = this.manifest.player;
        const bend = pDef.bendSprites;
        const spriteId =
          pl.bendTimer > 0 && bend && bend.length > 0
            ? bend[Math.min(pl.bendFrame, bend.length - 1)]
            : pl.walking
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
    const offsetY = Math.round((this.topBarSlide - 1) * TOP_BAR_RH);
    ctx.save();
    ctx.translate(0, offsetY);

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

    // KQ6-style verb slots: Walk, Use (Hand), Eye (Look), Talk, Flirt, <Item>, Inventory
    const verbSlots: Array<{
      kind: 'walk' | 'hand' | 'look' | 'talk' | 'flirt';
      key: string;
    }> = [
      { kind: 'walk', key: '1' },
      { kind: 'hand', key: '2' },
      { kind: 'look', key: '3' },
      { kind: 'talk', key: '4' },
      { kind: 'flirt', key: '7' }
    ];
    verbSlots.forEach((slot, i) => {
      const bx = 10 + i * 50;
      const by = 7;
      const bw = 42;
      const bh = 34;
      const active = !this.inventoryOpen && this.currentVerb === slot.kind;
      this.drawIconTile(ctx, bx, by, bw, bh, active, `icon_${slot.kind}`);
    });

    // Next slot: <Item> (equipped item slot), right after the verb slots
    const itemBx = 10 + verbSlots.length * 50;
    const itemBy = 7;
    const itemActive = !this.inventoryOpen && this.currentVerb === 'item' && Boolean(this.selectedItemId);
    this.drawIconTile(ctx, itemBx, itemBy, 42, 34, itemActive, '');
    if (this.selectedItemId) {
      const item = this.manifest.items[this.selectedItemId];
      if (item) {
        this.sprites.drawCentered(ctx, item.spriteId, itemBx, itemBy, 42, 34, 26);
      }
    } else {
      drawPixelText(ctx, 'ITEM', itemBx + 9, itemBy + 14, 1, '#585858');
    }

    // Inventory Bag, right after the item slot
    const bagBx = 10 + (verbSlots.length + 1) * 50;
    this.drawIconTile(ctx, bagBx, 7, 42, 34, this.inventoryOpen, 'icon_bag');

    // Settings Gear button on far right
    const gearX = RW - 50;
    const gearY = 7;
    this.drawIconTile(ctx, gearX, gearY, 40, 34, this.settingsOpen, 'icon_settings');

    // Crisp 5x7 Pixel Font SCORE left of the Settings Gear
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

    ctx.restore();
  }

  private drawIconTile(
    ctx: CanvasRenderingContext2D,
    bx: number,
    by: number,
    bw: number,
    bh: number,
    active: boolean,
    spriteId: string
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
    const kind = spriteId.replace(/^icon_/, '');
    if (spriteId && this.sprites.has(spriteId)) {
      const maxIcon = kind === 'flirt' ? 22 : 26;
      this.sprites.drawCentered(ctx, spriteId, bx, by, bw, bh, maxIcon);
    } else if (hasUiIcon(kind)) {
      drawUiIcon(ctx, kind, bx + bw / 2, by + bh / 2, bh - 8, {
        outline: active ? '#4a3c1c' : '#3a3a3a',
        body: active ? '#8a7642' : '#7c7c7c',
        light: active ? '#f6e8b8' : '#e8e8e8'
      });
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
    ctx.fillStyle = 'rgba(0,0,0,0.58)';
    ctx.fillRect(0, 0, RW, RH);

    const x = 96;
    const y = 66;
    const w = 448;
    const h = 268;

    ctx.fillStyle = '#8e8e8e';
    ctx.fillRect(x, y, w, h);
    ctx.strokeStyle = '#e8c454';
    ctx.lineWidth = 2;
    ctx.strokeRect(x + 3, y + 3, w - 6, h - 6);

    ctx.fillStyle = '#5c1f2c';
    ctx.fillRect(x + 6, y + 6, w - 12, 24);
    drawPixelText(ctx, this.manifest.ui.inventoryTitle, x + 14, y + 11, 2, '#fce07a', '#240b10');

    // KQ6 Inventory Action Buttons: LOOK, USE, POINT, TALK, SCROLL, OK
    const btnY = y + 36;
    const btnH = 24;
    this.drawBevelButton(
      ctx,
      { x: x + 14, y: btnY, w: 62, h: btnH },
      'LOOK',
      false,
      () => {
        this.inventoryVerb = 'look';
        this.audio.playSfx('click');
      },
      this.inventoryVerb === 'look'
    );
    this.drawBevelButton(
      ctx,
      { x: x + 82, y: btnY, w: 58, h: btnH },
      'USE',
      false,
      () => {
        this.inventoryVerb = 'use';
        this.audio.playSfx('click');
      },
      this.inventoryVerb === 'use'
    );
    this.drawBevelButton(
      ctx,
      { x: x + 146, y: btnY, w: 68, h: btnH },
      'POINT',
      false,
      () => {
        this.inventoryVerb = 'point';
        this.audio.playSfx('click');
      },
      this.inventoryVerb === 'point'
    );
    this.drawBevelButton(
      ctx,
      { x: x + 220, y: btnY, w: 62, h: btnH },
      'TALK',
      false,
      () => {
        this.inventoryVerb = 'talk';
        this.audio.playSfx('click');
      },
      this.inventoryVerb === 'talk'
    );

    const totalPages = Math.max(1, Math.ceil(this.inventory.length / 8));
    this.drawBevelButton(
      ctx,
      { x: x + 288, y: btnY, w: 82, h: btnH },
      `SCROLL`,
      totalPages <= 1,
      () => {
        this.inventoryPage = (this.inventoryPage + 1) % totalPages;
        this.audio.playSfx('click');
      }
    );
    this.drawBevelButton(
      ctx,
      { x: x + 376, y: btnY, w: 58, h: btnH },
      'OK',
      false,
      () => {
        this.inventoryOpen = false;
        this.audio.playSfx('click');
      }
    );

    let hoveredItem: ItemDef | null = null;
    const gridX = x + 36;
    const gridY = y + 72;
    const pageOffset = this.inventoryPage * 8;
    for (let slot = 0; slot < 8; slot++) {
      const col = slot % 4;
      const row = Math.floor(slot / 4);
      const ix = gridX + col * 98;
      const iy = gridY + row * 56;
      ctx.fillStyle = '#585858';
      ctx.fillRect(ix, iy, 84, 48);
      ctx.strokeStyle = '#323232';
      ctx.lineWidth = 2;
      ctx.strokeRect(ix + 1, iy + 1, 82, 46);

      const itemId = this.inventory[pageOffset + slot];
      const item = itemId ? this.manifest.items[itemId] : undefined;
      if (item) {
        this.sprites.drawCentered(ctx, item.spriteId, ix, iy, 84, 48, 36);
        const rx = this.mouse.x * 2;
        const ry = this.mouse.y * 2;
        if (rx >= ix && rx <= ix + 84 && ry >= iy && ry <= iy + 48) {
          hoveredItem = item;
          ctx.strokeStyle = '#ffe58f';
          ctx.strokeRect(ix + 1, iy + 1, 82, 46);
        } else if (this.selectedItemId === itemId) {
          ctx.strokeStyle = '#9cc0ff';
          ctx.strokeRect(ix + 1, iy + 1, 82, 46);
        }
      }
    }

    // Parchment / scroll description panel
    ctx.fillStyle = '#e6dec4';
    ctx.fillRect(x + 14, y + 190, w - 28, 66);
    ctx.strokeStyle = '#8b7444';
    ctx.lineWidth = 2;
    ctx.strokeRect(x + 14, y + 190, w - 28, 66);

    const desc = hoveredItem
      ? `${hoveredItem.name}: ${hoveredItem.description}`
      : this.inventoryStatusText ||
        (this.inventoryVerb === 'point'
          ? 'POINT: Click an item to take it out into the world.'
          : `${this.inventoryVerb.toUpperCase()}: Click an item, or press OK to close.`);
    this.drawScrollDropCapText(ctx, desc, x + 22, y + 198, w - 44, 17, '#1e1a16');
  }

  /**
   * King's Quest VI-style talking head: a framed portrait at the TOP of the screen
   * with a name plaque and an animated mouth while the line is spoken.
   */
  private renderTalkingHead(
    ctx: CanvasRenderingContext2D,
    d: ActiveDialogue,
    showName: boolean
  ): number {
    const size = 104;
    const pad = 7;
    const px = Math.round((RW - size) / 2);
    const py = 14;
    const speaking = d.isSpeaking && d.revealedChars < d.text.length;

    // Drop shadow
    ctx.fillStyle = 'rgba(0, 0, 0, 0.45)';
    ctx.fillRect(px - pad + 4, py - pad + 4, size + pad * 2, size + pad * 2);

    // Plaque
    ctx.fillStyle = '#101c33';
    ctx.fillRect(px - pad, py - pad, size + pad * 2, size + pad * 2);
    ctx.strokeStyle = '#e8c454';
    ctx.lineWidth = 2;
    ctx.strokeRect(px - pad + 1, py - pad + 1, size + pad * 2 - 2, size + pad * 2 - 2);
    ctx.strokeStyle = '#7d6120';
    ctx.lineWidth = 1;
    ctx.strokeRect(px - pad + 4, py - pad + 4, size + pad * 2 - 8, size + pad * 2 - 8);

    if (d.portrait) {
      // Pick the mouth frame that exists for this portrait
      let spriteId = d.portrait;
      if (d.mouthFrame >= 1 && this.sprites.has(`${d.portrait}_t1`)) {
        spriteId = `${d.portrait}_t1`;
      }
      if (
        d.mouthFrame >= 2 &&
        this.sprites.has(`${d.portrait}_t2`)
      ) {
        spriteId = `${d.portrait}_t2`;
      }
      this.sprites.drawPortrait(ctx, spriteId, px, py, size);
    }

    // Name plaque beneath the portrait (only when printed text is enabled)
    let bottom = py + size + pad;
    if (showName && d.speaker) {
      const label = d.speaker.toUpperCase();
      const lw = measurePixelText(label, 1);
      const lx = Math.round((RW - (lw + 20)) / 2);
      const ly = py + size + pad + 6;
      ctx.fillStyle = 'rgba(12, 20, 36, 0.96)';
      ctx.fillRect(lx, ly, lw + 20, 17);
      ctx.strokeStyle = '#e8c454';
      ctx.lineWidth = 1;
      ctx.strokeRect(lx + 0.5, ly + 0.5, lw + 19, 16);
      drawPixelText(ctx, label, lx + 10, ly + 5, 1, '#fce07a');
      bottom = ly + 17;
    }

    // Silent lines (no recording) still need a nudge to click on
    const choices = d.choices ?? [];
    if (
      !d.usingClip &&
      !speaking &&
      choices.length === 0 &&
      Math.floor(this.elapsed * 2) % 2 === 0
    ) {
      const ax = px + size + pad - 10;
      const ay = py + size - 6;
      ctx.fillStyle = '#fce07a';
      for (let i = 0; i < 4; i++) {
        ctx.fillRect(ax - i, ay + i, 2, 2);
        ctx.fillRect(ax + i, ay + i, 2, 2);
      }
    }

    return bottom;
  }

  private renderDialogue(ctx: CanvasRenderingContext2D): void {
    this.dialogueChoiceButtons = [];
    const d = this.dialogue;
    if (!d) return;

    const showText = this.dialogueTextVisible;
    const speaking = d.isSpeaking && d.revealedChars < d.text.length;
    const visibleText = d.text.slice(0, Math.floor(d.revealedChars));
    const choices = d.choices ?? [];
    const choicesReady = d.revealedChars >= d.text.length;

    // The talking head lives at the top of the screen, above the scene.
    // Narration has no face, so it never gets a frame.
    if (this.settings.talkingHeads && d.portrait) {
      this.renderTalkingHead(ctx, d, showText);
    }

    if (!showText && !(choices.length > 0 && choicesReady)) return;

    const boxX = 20;
    const boxW = RW - 40;
    const textX = boxX + 18;
    const maxTextW = boxW - 36;
    const lineH = 19;

    ctx.font = '14px monospace';
    const textLinesCount = showText
      ? Math.max(2, this.measureScrollDropCapLines(ctx, d.text, maxTextW))
      : 0;
    const headerH = showText && d.speaker ? 30 : 16;
    const textBlockH = textLinesCount * lineH;
    const choicesBlockH = choices.length > 0 ? 8 + choices.length * 22 : 0;
    const minH = showText ? 82 : 44;
    const boxH = Math.min(
      RH - 24,
      Math.max(minH, headerH + textBlockH + choicesBlockH + 20)
    );
    const boxY = RH - boxH - 14;

    ctx.fillStyle = '#142442';
    ctx.fillRect(boxX, boxY, boxW, boxH);
    ctx.strokeStyle = '#e8c454';
    ctx.lineWidth = 2;
    ctx.strokeRect(boxX + 3, boxY + 3, boxW - 6, boxH - 6);

    let curY = boxY + 18;

    if (showText) {
      if (d.speaker) {
        ctx.font = 'bold 15px monospace';
        ctx.fillStyle = '#fce07a';
        ctx.fillText(d.speaker.toUpperCase(), textX, boxY + 25);
        curY = boxY + 34;
      }
      curY = this.drawScrollDropCapText(
        ctx,
        visibleText || d.text.slice(0, 1),
        textX,
        curY,
        maxTextW,
        lineH,
        '#f2eee0'
      );
    }

    if (choices.length > 0 && choicesReady) {
      const startY = curY + (showText ? 6 : 4);
      choices.forEach((c, i) => {
        const cy = startY + i * 22;
        const hitRect: Rect = {
          x: textX - 4,
          y: cy - 15,
          w: boxW - 24,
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
        ctx.font = '14px monospace';
        ctx.fillText(c.label, textX, cy);
      });
    } else if (showText && speaking) {
      // nothing: text is still being printed
    }
  }

  private measureScrollDropCapLines(
    ctx: CanvasRenderingContext2D,
    text: string,
    maxWidth: number
  ): number {
    if (!text) return 0;
    const rest = text.slice(1);
    const dropW = 40;
    const words = rest.split(' ');
    let line = '';
    let lineIdx = 0;
    for (const word of words) {
      const limit = lineIdx < 2 ? maxWidth - dropW : maxWidth;
      const test = line ? `${line}${line.endsWith(' ') || line === '' ? '' : ' '}${word}` : word;
      if (ctx.measureText(test).width > limit && line) {
        lineIdx++;
        line = word;
      } else {
        line = test;
      }
    }
    if (line) lineIdx++;
    return Math.max(2, lineIdx);
  }

  private drawScrollDropCapText(
    ctx: CanvasRenderingContext2D,
    text: string,
    x: number,
    y: number,
    maxWidth: number,
    lineHeight: number,
    textColor = '#f2eee0'
  ): number {
    if (!text) return y;
    const firstChar = text[0].toUpperCase();
    const rest = text.slice(1);

    // Ornate illuminated scroll initial box
    const capSize = 34;
    ctx.fillStyle = '#5c1824';
    ctx.fillRect(x, y, capSize, capSize);
    ctx.strokeStyle = '#e8c454';
    ctx.lineWidth = 2;
    ctx.strokeRect(x + 1, y + 1, capSize - 2, capSize - 2);
    ctx.fillStyle = '#fce07a';
    ctx.font = 'bold 24px Georgia, serif';
    const cw = ctx.measureText(firstChar).width;
    ctx.fillText(firstChar, Math.round(x + (capSize - cw) / 2), y + 26);

    // Wrap remaining text around the drop-cap for the first 2 lines
    const dropW = capSize + 8;
    ctx.font = '14px monospace';
    ctx.fillStyle = textColor;

    const words = rest.split(' ');
    let line = '';
    let lineIdx = 0;
    let curY = y + 15;

    for (let i = 0; i < words.length; i++) {
      const word = words[i];
      const limit = lineIdx < 2 ? maxWidth - dropW : maxWidth;
      const sep = line === '' ? '' : ' ';
      const test = `${line}${sep}${word}`;
      if (ctx.measureText(test).width > limit && line !== '') {
        const drawX = lineIdx < 2 ? x + dropW : x;
        ctx.fillText(line, drawX, curY);
        curY += lineHeight;
        lineIdx++;
        line = word;
      } else {
        line = test;
      }
    }
    if (line !== '') {
      const drawX = lineIdx < 2 ? x + dropW : x;
      ctx.fillText(line, drawX, curY);
      curY += lineHeight;
    }

    return Math.max(curY, y + capSize + 4);
  }

  private renderLoadingBadge(ctx: CanvasRenderingContext2D): void {
    const bx = RW - 128;
    const by = RH - 34;
    ctx.fillStyle = 'rgba(16, 24, 44, 0.9)';
    ctx.fillRect(bx, by, 114, 24);
    ctx.strokeStyle = '#e8c454';
    ctx.lineWidth = 2;
    ctx.strokeRect(bx, by, 114, 24);
    drawPixelText(ctx, 'LOADING...', bx + 12, by + 7, 1, '#fce07a');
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
    ctx.fillRect(x + 16, y + 76, w - 32, 172);
    ctx.strokeStyle = '#6c748a';
    ctx.lineWidth = 2;
    ctx.strokeRect(x + 16, y + 76, w - 32, 172);

    if (this.modalTab === 'settings') {
      const col1 = x + 32;
      const col2 = x + 244;
      const bw = 180;
      const bh = 24;

      this.drawBevelButton(
        ctx,
        { x: col1, y: y + 86, w: bw, h: bh },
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
        { x: col2, y: y + 86, w: bw, h: bh },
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
        { x: col1, y: y + 114, w: bw, h: bh },
        `TALKING HEADS: ${this.settings.talkingHeads ? 'ON' : 'OFF'}`,
        false,
        () => {
          this.settings.talkingHeads = !this.settings.talkingHeads;
          this.applySettings();
          this.audio.playSfx('click');
        }
      );

      this.drawBevelButton(
        ctx,
        { x: col2, y: y + 114, w: bw, h: bh },
        `TEXT: ${this.settings.showDialogueText ? 'ON' : 'OFF'}`,
        false,
        () => {
          this.settings.showDialogueText = !this.settings.showDialogueText;
          this.applySettings();
          this.audio.playSfx('click');
        }
      );

      const eraOrder: SynthEra[] = ['adlib', 'mt32', 'pc98'];
      this.drawBevelButton(
        ctx,
        { x: col1, y: y + 142, w: bw, h: bh },
        `SYNTH: ${this.settings.synthEra.toUpperCase()}`,
        false,
        () => {
          const i = eraOrder.indexOf(this.settings.synthEra);
          this.settings.synthEra = eraOrder[(i + 1) % eraOrder.length];
          this.applySettings();
          this.audio.playSfx('click');
        }
      );

      this.drawBevelButton(
        ctx,
        { x: col2, y: y + 142, w: bw, h: bh },
        `TOP BAR: ${this.settings.autoHideTopBar ? 'AUTO-HIDE' : 'PINNED'}`,
        false,
        () => {
          this.settings.autoHideTopBar = !this.settings.autoHideTopBar;
          this.applySettings();
          this.audio.playSfx('click');
        }
      );

      this.drawBevelButton(
        ctx,
        { x: col1, y: y + 170, w: bw, h: bh },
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
        { x: col2, y: y + 170, w: bw, h: bh },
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
        { x: col1, y: y + 198, w: bw, h: bh },
        `LAYER: ${debugName}`,
        false,
        () => {
          const i = debugOrder.indexOf(this.settings.debugLayer);
          this.settings.debugLayer = debugOrder[(i + 1) % debugOrder.length];
          this.applySettings();
          this.audio.playSfx('click');
        }
      );

      this.drawBevelButton(
        ctx,
        { x: col2, y: y + 198, w: bw, h: bh },
        'RESTORE SAVED GAME',
        !this.saves.hasAnySave(),
        () => {
          this.modalTab = 'saves';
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

    // Bottom modal actions: QUIT (Main Menu), RESTART, CLOSE
    if (this.mode === 'playing' || this.mode === 'death') {
      this.drawBevelButton(
        ctx,
        { x: x + 16, y: y + h - 38, w: 120, h: 26 },
        'QUIT',
        false,
        () => {
          this.audio.playSfx('click');
          this.audio.stopMusic();
          if (this.mode === 'playing') {
            this.saves.saveAutosave(this.createSaveSnapshot());
          }
          this.settingsOpen = false;
          this.mode = 'title';
        }
      );

      this.drawBevelButton(
        ctx,
        { x: x + 146, y: y + h - 38, w: 120, h: 26 },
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

  private renderDeathScreen(ctx: CanvasRenderingContext2D): void {
    const t = this.deathAnim;
    const easeOut = (v: number) => 1 - Math.pow(1 - Math.max(0, Math.min(1, v)), 3);

    // 1. Live scene push-in + brief impact tremor + progressive twilight wash
    const zoom = 1 + 0.08 * easeOut(t / 1.4);
    const shakeAmt = t < 0.38 ? (1 - t / 0.38) * 5 : 0;
    const sx = shakeAmt ? Math.sin(t * 78) * shakeAmt : 0;
    const sy = shakeAmt ? Math.cos(t * 64) * shakeAmt * 0.7 : 0;

    ctx.save();
    ctx.translate(RW / 2 + sx, RH / 2 + sy);
    ctx.scale(zoom, zoom);
    ctx.translate(-RW / 2, -RH / 2);
    if (this.currentMaps) {
      ctx.drawImage(this.worldCanvas, 0, 0, RW, RH);
    } else if (this.titleBgCanvas) {
      ctx.drawImage(this.titleBgCanvas, 0, 0, RW, RH);
    }
    ctx.restore();

    // Colour drain & crimson-black vignette tightening
    const wash = easeOut(t / 1.15);
    ctx.fillStyle = `rgba(18, 6, 10, ${(0.18 + 0.64 * wash).toFixed(3)})`;
    ctx.fillRect(0, 0, RW, RH);

    const vig = ctx.createRadialGradient(
      RW / 2,
      RH / 2,
      Math.max(40, 220 - 110 * wash),
      RW / 2,
      RH / 2,
      RW * 0.68
    );
    vig.addColorStop(0, 'rgba(0,0,0,0)');
    vig.addColorStop(1, `rgba(6,0,2,${(0.85 * wash).toFixed(3)})`);
    ctx.fillStyle = vig;
    ctx.fillRect(0, 0, RW, RH);

    // Subtle drifting crimson embers
    for (let i = 0; i < 16; i++) {
      const seed = i * 97.3;
      const px = ((seed * 3.7 + Math.sin(t * 0.7 + i) * 18) % RW + RW) % RW;
      const py = ((RH - ((t * (14 + (i % 5) * 4) + seed * 5) % (RH + 20))) + RH) % RH;
      ctx.fillStyle = `rgba(220, 96, 68, ${(0.28 * wash).toFixed(3)})`;
      ctx.fillRect(Math.round(px), Math.round(py), 2, 2);
    }

    // 2. Plaque glides up & fades in (0.65s -> 1.25s)
    const panelP = easeOut((t - 0.65) / 0.6);
    if (panelP <= 0.01) return;

    const x = 68;
    const y = Math.round(62 + (1 - panelP) * 24);
    const w = RW - 136;
    const h = 276;

    ctx.save();
    ctx.globalAlpha = panelP;

    ctx.fillStyle = '#241418';
    ctx.fillRect(x, y, w, h);
    ctx.strokeStyle = '#e8c454';
    ctx.lineWidth = 3;
    ctx.strokeRect(x + 4, y + 4, w - 8, h - 8);

    ctx.fillStyle = '#5c141c';
    ctx.fillRect(x + 8, y + 8, w - 16, 36);

    const d = this.deathData ?? {
      title: 'YOU HAVE DIED',
      message: 'Your journey has come to an untimely end.'
    };
    const tw = measurePixelText(d.title, 2);
    drawPixelText(ctx, d.title, Math.round((RW - tw) / 2), y + 18, 2, '#fce07a', '#1a0608');

    let textX = x + 26;
    if (d.portrait) {
      ctx.strokeStyle = '#e8c454';
      ctx.lineWidth = 2;
      ctx.strokeRect(x + 21, y + 61, 72, 72);
      this.sprites.drawPortrait(ctx, d.portrait, x + 22, y + 62, 70);
      textX = x + 108;
    }

    // 3. Typewriter reveal of the death epitaph (1.05s -> 2.15s)
    const msgP = Math.max(0, Math.min(1, (t - 1.05) / 1.1));
    const shownChars = Math.max(1, Math.floor(d.message.length * msgP));
    const visibleMsg = d.message.slice(0, shownChars);
    if (msgP > 0) {
      this.drawScrollDropCapText(
        ctx,
        visibleMsg,
        textX,
        y + 64,
        w - (textX - x) - 24,
        19,
        '#f4e6d2'
      );
    }

    // 4. Score fades in
    const scoreP = easeOut((t - 1.55) / 0.4);
    if (scoreP > 0.01) {
      ctx.save();
      ctx.globalAlpha = panelP * scoreP;
      const scoreStr = `SCORE: ${this.score} OF ${this.manifest.maxScore}`;
      const sw = measurePixelText(scoreStr, 2);
      drawPixelText(ctx, scoreStr, Math.round((RW - sw) / 2), y + h - 82, 2, '#d8c07a');
      ctx.restore();
    }

    // 5. Classic Sierra 3 buttons stagger in: RESTORE, RESTART, QUIT
    const btnW = 124;
    const gap = 18;
    const startX = Math.round((RW - (btnW * 3 + gap * 2)) / 2);
    const btnY = y + h - 46;

    const buttons: Array<{ label: string; disabled: boolean; delay: number; onClick: () => void }> = [
      {
        label: 'RESTORE',
        disabled: !this.saves.hasAnySave(),
        delay: 1.7,
        onClick: () => {
          this.audio.playSfx('click');
          this.settingsOpen = true;
          this.modalTab = 'saves';
        }
      },
      {
        label: 'RESTART',
        disabled: false,
        delay: 1.84,
        onClick: () => void this.startNewGame(true)
      },
      {
        label: 'QUIT',
        disabled: false,
        delay: 1.98,
        onClick: () => {
          this.audio.playSfx('click');
          this.audio.stopMusic();
          this.mode = 'title';
        }
      }
    ];

    for (let i = 0; i < buttons.length; i++) {
      const b = buttons[i];
      const bp = easeOut((t - b.delay) / 0.32);
      if (bp <= 0.01) continue;
      ctx.save();
      ctx.globalAlpha = panelP * bp;
      const by = Math.round(btnY + (1 - bp) * 10);
      this.drawBevelButton(
        ctx,
        { x: startX + i * (btnW + gap), y: by, w: btnW, h: 30 },
        b.label,
        b.disabled,
        b.onClick
      );
      ctx.restore();
    }

    ctx.restore();
  }

  private renderVictoryScreen(ctx: CanvasRenderingContext2D): void {
    const t = this.victoryAnim;
    const easeOut = (v: number) => 1 - Math.pow(1 - Math.max(0, Math.min(1, v)), 3);

    // Beat 1 (0.0s -> 2.4s): Live antechamber slowly zooms toward Alexander & Aurelia
    const zoomP = easeOut(t / 2.6);
    const zoom = 1 + 0.12 * zoomP;
    const focusX = RW * 0.57;
    const focusY = RH * 0.56;

    ctx.save();
    ctx.translate(RW / 2, RH / 2);
    ctx.scale(zoom, zoom);
    ctx.translate(-(RW / 2 + (focusX - RW / 2) * zoomP), -(RH / 2 + (focusY - RH / 2) * zoomP));
    if (this.currentMaps) {
      ctx.drawImage(this.worldCanvas, 0, 0, RW, RH);
    } else if (this.titleBgCanvas) {
      ctx.drawImage(this.titleBgCanvas, 0, 0, RW, RH);
    }
    ctx.restore();

    // Warm stained-glass golden sunbeams swaying from above
    const beamAlpha = 0.18 + 0.08 * Math.sin(t * 2.1);
    ctx.save();
    for (let b = 0; b < 3; b++) {
      const bx = RW * (0.34 + b * 0.16) + Math.sin(t * 0.8 + b) * 14;
      const grad = ctx.createLinearGradient(bx, 0, bx + 40, RH);
      grad.addColorStop(0, `rgba(255, 228, 132, ${beamAlpha.toFixed(3)})`);
      grad.addColorStop(1, 'rgba(255, 228, 132, 0)');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.moveTo(bx - 26, 0);
      ctx.lineTo(bx + 26, 0);
      ctx.lineTo(bx + 90, RH);
      ctx.lineTo(bx - 10, RH);
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();

    // Beat 1 centerpiece: the Crystal Glass Rose rises with a rotating golden star glint
    const roseAppear = easeOut(t / 0.85);
    const roseFade = 1 - easeOut((t - 2.2) / 0.75);
    const roseVis = roseAppear * roseFade;
    if (roseVis > 0.02) {
      const rx = Math.round(RW * 0.5);
      const ry = Math.round(RH * 0.52 - 26 * roseAppear + Math.sin(t * 3.2) * 3);
      ctx.save();
      ctx.globalAlpha = roseVis;

      // Radial golden bloom
      const halo = ctx.createRadialGradient(rx, ry, 4, rx, ry, 68 + Math.sin(t * 4) * 6);
      halo.addColorStop(0, 'rgba(255, 245, 190, 0.72)');
      halo.addColorStop(0.45, 'rgba(244, 198, 92, 0.28)');
      halo.addColorStop(1, 'rgba(244, 198, 92, 0)');
      ctx.fillStyle = halo;
      ctx.beginPath();
      ctx.arc(rx, ry, 74, 0, Math.PI * 2);
      ctx.fill();

      // Rotating 4-point star glint
      ctx.save();
      ctx.translate(rx, ry);
      ctx.rotate(t * 0.7);
      ctx.fillStyle = 'rgba(255, 250, 220, 0.82)';
      for (let k = 0; k < 2; k++) {
        ctx.rotate(Math.PI / 2);
        ctx.fillRect(-2, -40, 4, 80);
      }
      ctx.restore();

      if (this.sprites.has('item_rose')) {
        this.sprites.drawCentered(ctx, 'item_rose', rx - 28, ry - 28, 56, 56, 52);
      }
      ctx.restore();
    }

    // Beat 2 (1.8s -> 3.0s): Midnight royal wash settles gently
    const wash = easeOut((t - 1.8) / 1.1);
    if (wash > 0.01) {
      ctx.fillStyle = `rgba(10, 14, 32, ${(0.76 * wash).toFixed(3)})`;
      ctx.fillRect(0, 0, RW, RH);
    }

    // Rising golden rose petals / sparkles throughout the celebration
    for (let i = 0; i < 28; i++) {
      const seed = i * 73.1;
      const px = ((seed * 5.3 + Math.sin(t * 1.1 + i) * 26) % RW + RW) % RW;
      const py = ((RH - ((t * (22 + (i % 6) * 6) + seed * 7) % (RH + 24))) + RH) % RH;
      const twinkle = 0.45 + 0.55 * Math.sin(t * 4.5 + i * 1.7);
      ctx.fillStyle =
        i % 3 === 0
          ? `rgba(255, 240, 170, ${(0.85 * twinkle).toFixed(3)})`
          : `rgba(232, 188, 86, ${(0.65 * twinkle).toFixed(3)})`;
      const sz = i % 4 === 0 ? 3 : 2;
      ctx.fillRect(Math.round(px), Math.round(py), sz, sz);
    }

    // Beat 2/3: Ornate royal victory plaque unfolds vertically (2.2s -> 3.0s)
    const plaqueP = easeOut((t - 2.2) / 0.8);
    if (plaqueP <= 0.01) return;

    const x = 64;
    const y = 34;
    const w = RW - 128;
    const h = RH - 68;
    const curH = Math.max(24, Math.round(h * plaqueP));
    const curY = Math.round(y + (h - curH) / 2);

    ctx.save();
    ctx.globalAlpha = Math.min(1, plaqueP * 1.25);
    ctx.fillStyle = '#14223d';
    ctx.fillRect(x, curY, w, curH);
    ctx.strokeStyle = '#e8c454';
    ctx.lineWidth = 3;
    ctx.strokeRect(x + 4, curY + 4, w - 8, curH - 8);
    ctx.strokeStyle = '#8b6a24';
    ctx.lineWidth = 1;
    ctx.strokeRect(x + 9, curY + 9, w - 18, curH - 18);
    ctx.restore();

    if (plaqueP < 0.72) return;

    const v = this.victoryData ?? {
      title: 'FINIS',
      subtitle: 'A TALE REMEMBERED',
      lines: []
    };

    // Crown crest (Crystal Glass Rose) + Title & Subtitle shimmer in (2.7s -> 3.5s)
    const titleP = easeOut((t - 2.7) / 0.75);
    if (titleP > 0.01) {
      ctx.save();
      ctx.globalAlpha = titleP;
      if (this.sprites.has('item_rose')) {
        this.sprites.drawCentered(ctx, 'item_rose', Math.round(RW / 2) - 18, y + 12, 36, 30, 28);
      }
      const tw = measurePixelText(v.title, 3);
      drawPixelText(ctx, v.title, Math.round((RW - tw) / 2), y + 44, 3, '#fce07a', '#2a1608');

      const sw = measurePixelText(v.subtitle, 2);
      drawPixelText(ctx, v.subtitle, Math.round((RW - sw) / 2), y + 74, 2, '#d8cba4', '#14101a');
      ctx.restore();
    }

    // Epilogue paragraphs reveal sequentially (3.25s, 3.85s, ...)
    ctx.font = '14px monospace';
    let curTextY = y + 108;
    for (let i = 0; i < v.lines.length; i++) {
      const lineP = easeOut((t - (3.25 + i * 0.65)) / 0.65);
      if (lineP <= 0.01) continue;
      ctx.save();
      ctx.globalAlpha = lineP;
      ctx.fillStyle = '#f4efe0';
      const offsetY = Math.round((1 - lineP) * 8);
      curTextY = this.drawWrappedText(ctx, v.lines[i], x + 32, curTextY + offsetY, w - 64, 19) - offsetY + 8;
      ctx.restore();
    }

    // Beat 4 (4.2s -> 5.1s): Score counts up from 0 to final score
    const scoreP = easeOut((t - 4.2) / 0.9);
    if (scoreP > 0.01) {
      const shownScore = Math.round(this.score * scoreP);
      const scoreStr = `FINAL SCORE: ${shownScore} OF ${this.manifest.maxScore}`;
      const scW = measurePixelText(scoreStr, 2);
      const pulse = scoreP >= 0.98 ? 0.5 + 0.5 * Math.sin(t * 5) : 0;
      ctx.save();
      ctx.globalAlpha = Math.min(1, scoreP * 2);
      drawPixelText(
        ctx,
        scoreStr,
        Math.round((RW - scW) / 2),
        y + h - 82,
        2,
        pulse > 0.6 ? '#fff3b8' : '#fce07a',
        '#2a1608'
      );
      ctx.restore();
    }

    // Beat 5 (4.9s+): PLAY AGAIN / MAIN MENU buttons glide in
    const btnP = easeOut((t - 4.9) / 0.45);
    if (btnP > 0.01) {
      ctx.save();
      ctx.globalAlpha = btnP;
      const by = Math.round(y + h - 48 + (1 - btnP) * 10);
      this.drawBevelButton(
        ctx,
        { x: Math.round(RW / 2) - 150, y: by, w: 140, h: 30 },
        'PLAY AGAIN',
        false,
        () => void this.startNewGame()
      );
      this.drawBevelButton(
        ctx,
        { x: Math.round(RW / 2) + 10, y: by, w: 140, h: 30 },
        'MAIN MENU',
        false,
        () => {
          this.audio.playSfx('click');
          this.mode = 'title';
        }
      );
      ctx.restore();
    }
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

  private renderCursor(
    ctx: CanvasRenderingContext2D,
    verb: Verb | 'exit' | 'busy' | 'arrow'
  ): void {
    // On touchscreens, hide the floating desktop cursor so there's no lingering arrow after tapping
    if (this.isTouchPointer) return;
    const cx = Math.round(this.mouse.x * 2);
    const cy = Math.round(this.mouse.y * 2);

    if (verb === 'busy') {
      // Classic Sierra animated hourglass loading cursor
      const phase = Math.floor(this.elapsed * 4) % 4;
      const hx = cx - 8;
      const hy = cy - 11;
      ctx.fillStyle = '#14100c';
      ctx.fillRect(hx - 1, hy - 1, 18, 24);
      ctx.fillStyle = '#e8c454';
      ctx.fillRect(hx, hy, 16, 3);
      ctx.fillRect(hx, hy + 19, 16, 3);
      ctx.fillStyle = '#a8cce8';
      ctx.fillRect(hx + 2, hy + 3, 12, 7);
      ctx.fillRect(hx + 5, hy + 10, 6, 2);
      ctx.fillRect(hx + 2, hy + 12, 12, 7);
      // Animated falling sand
      ctx.fillStyle = '#fce07a';
      const topSand = Math.max(1, 5 - phase);
      const botSand = Math.min(5, 1 + phase);
      ctx.fillRect(hx + 4, hy + 10 - topSand, 8, topSand);
      ctx.fillRect(hx + 7, hy + 10 + (phase % 2) * 2, 2, 4);
      ctx.fillRect(hx + 4, hy + 19 - botSand, 8, botSand);
      return;
    }

    if (verb === 'arrow') {
      // Ordinary desktop pointer, for menus, cutscenes and dialogs
      const pointer = this.sprites.get('cursor_pointer');
      if (pointer) {
        const target = 30;
        const ratio = Math.min(target / pointer.w, target / pointer.h);
        ctx.drawImage(
          pointer.canvas,
          Math.round(cx - 3),
          Math.round(cy - 3),
          Math.round(pointer.w * ratio),
          Math.round(pointer.h * ratio)
        );
        return;
      }
      const ARROW = [
        '#........',
        '##.......',
        '#O#......',
        '#OO#.....',
        '#OOO#....',
        '#OOOO#...',
        '#OOOOO#..',
        '#OOOOOO#.',
        '#OOOOOOO#',
        '#OOOOO###',
        '#OOO#....',
        '#OO#.....',
        '#O#......',
        '##.......'
      ];
      const s = 2;
      for (let r = 0; r < ARROW.length; r++) {
        for (let c = 0; c < ARROW[r].length; c++) {
          const ch = ARROW[r][c];
          if (ch === '#') ctx.fillStyle = '#000000';
          else if (ch === 'O') ctx.fillStyle = '#ffffff';
          else continue;
          ctx.fillRect(cx + c * s, cy + r * s, s, s);
        }
      }
      return;
    }

    if (verb === 'walk' || verb === 'exit') {
      // Walking cursor is the boot icon itself — never a pointer arrow.
      this.drawCursorIcon(ctx, 'walk', cx, cy, verb === 'walk' ? 32 : 26);
    } else if (verb === 'item') {
      const item = this.selectedItemId
        ? this.manifest.items[this.selectedItemId]
        : undefined;
      const s = item ? this.sprites.get(item.spriteId) : undefined;
      if (s) {
        // Never let a held item swamp the scene: cap the cursor art at ~30 render px
        const cap = 30;
        const ratio = Math.min(cap / s.w, cap / s.h);
        const cw = Math.max(1, Math.round(s.w * ratio));
        const ch = Math.max(1, Math.round(s.h * ratio));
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
      this.drawCursorIcon(ctx, verb, cx, cy, 26);
    }
  }

  /** Cursor art: the game's icon sprite when it has one, else the engine glyph. */
  private drawCursorIcon(
    ctx: CanvasRenderingContext2D,
    kind: 'walk' | 'hand' | 'look' | 'talk' | 'flirt',
    cx: number,
    cy: number,
    size: number
  ): void {
    const sprite = this.sprites.get(`icon_${kind}`);
    if (sprite) {
      const ratio = Math.min(size / sprite.w, size / sprite.h);
      const w = Math.max(1, Math.round(sprite.w * ratio));
      const h = Math.max(1, Math.round(sprite.h * ratio));
      ctx.save();
      ctx.globalAlpha = 0.35;
      ctx.drawImage(sprite.canvas, cx - w / 2 + 2, cy - h / 2 + 2, w, h);
      ctx.restore();
      ctx.drawImage(sprite.canvas, Math.round(cx - w / 2), Math.round(cy - h / 2), w, h);
      return;
    }
    this.drawCursorGlyph(ctx, kind, cx, cy, size + 2);
  }

  /** Cursor glyph with a drop shadow so it reads over bright scenery. */
  private drawCursorGlyph(
    ctx: CanvasRenderingContext2D,
    kind: 'walk' | 'hand' | 'look' | 'talk' | 'flirt',
    cx: number,
    cy: number,
    size: number
  ): void {
    const shadow = { outline: '#000000', body: '#000000', light: '#000000' };
    drawUiIcon(ctx, kind, cx + 2, cy + 2, size, shadow);
    drawUiIcon(ctx, kind, cx, cy, size, {
      outline: '#141414',
      body: '#f2f2f2',
      light: '#ffffff'
    });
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
