import { AudioManager } from './AudioManager';
import { GameState } from './GameState';
import { HintBookCallbacks, HintBookOverlay } from './HintBookOverlay';
import { InsetCallbacks, InsetOverlay } from './InsetOverlay';
import { drawPixelText, formatDisplayText, measurePixelText } from './PixelFont';
import { drawUiIcon, hasUiIcon } from './UiIcons';
import { SaveManager } from './SaveManager';
import { loadBackdropCanvas, planPassageRoute, RH, RW, SceneMaps } from './SceneMaps';
import { SpriteBank } from './SpriteBank';
import { ScriptContext, Sequencer } from './Sequencer';
import { drawAmbientEffect, renderTransitionOverlay } from './WorldEffects';
import {
  ActionDef,
  BootScreenDef,
  ConditionDef,
  CutsceneActorDef,
  CutsceneDef,
  CutsceneEffectDef,
  CutsceneEase,
  CutsceneStepDef,
  CutsceneTweenDef,
  DebugLayer,
  DialogueChoiceDef,
  EngineSettings,
  Facing,
  GameManifest,
  HotspotDef,
  InventoryVerb,
  ItemDef,
  ModalTab,
  UiLabelKey,
  Point,
  Rect,
  SaveFile,
  SceneDefinition,
  ScreenMode,
  SynthEra,
  TransitionKind,
  Verb
} from './schema';

const LW = 320;
const LH = 200;
const TOP_BAR_LH = 24;
const TOP_BAR_RH = 48;
/** Seconds a stationary pointer keeps the game cursor visible before it fades. */
const CURSOR_IDLE_DELAY = 2.2;
/** Seconds the cursor takes to dissolve once the idle delay has elapsed. */
const CURSOR_FADE_DURATION = 0.85;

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
  /** Cutscene narration advances itself after this many seconds (no click needed). */
  cutsceneAutoAfter?: number;
  /** A scripted beat is waiting for this line to end; it stays until it is answered. */
  awaited?: boolean;
  /** Override whether a recorded line auto-advances when speech ends. */
  autoAdvance?: boolean;
  /** Resolves the waiting beat with the chosen reply (or null when simply dismissed). */
  resolve?: (choice: DialogueChoiceDef | null) => void;
}

interface RuntimeEntity {
  id: string;
  x: number;
  y: number;
  sortY: number;
  facing: 'left' | 'right';
  state?: string;
  stateTime: number;
  tween?: {
    fromX: number;
    fromY: number;
    fromSortY: number;
    toX: number;
    toY: number;
    toSortY: number;
    t: number;
    dur: number;
    done?: () => void;
  };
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

/** Live state of one cutscene performer. */
interface CutsceneActor {
  def: CutsceneActorDef;
  x: number;
  y: number;
  height: number;
  alpha: number;
  facing: 'left' | 'right';
  spriteId: string;
  /** A scripted pose (kneel, collapse) that survives after its tween finishes. */
  poseSprite?: string;
  walkSprites?: string[];
  walking: boolean;
  walkFrame: number;
  walkTimer: number;
  visible: boolean;
  tween?: {
    t0: number;
    dur: number;
    ease: CutsceneEase;
    fromX: number;
    fromY: number;
    fromHeight: number;
    fromAlpha: number;
    toX: number;
    toY: number;
    toHeight: number;
    toAlpha: number;
    lane?: Point[];
    laneLen: number;
    hideAtEnd?: boolean;
  };
}

/** Everything a running cutscene needs to draw and advance itself. */
interface CutsceneState {
  def: CutsceneDef;
  t: number;
  ready: boolean;
  actors: Map<string, CutsceneActor>;
  nextStep: number;
  scene: SceneDefinition | null;
  maps: SceneMaps | null;
  backdrop: HTMLCanvasElement | null;
  endTime: number;
  holder: number;
  fade: number;
  fadeTarget: number;
  fadeSpeed: number;
  flash: number;
  flashDuration: number;
  flashColor: string;
  camX: number;
  camY: number;
  camZoom: number;
  camTargetX: number;
  camTargetY: number;
  camTargetZoom: number;
  camDuration: number;
  camElapsed: number;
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

  // Multi-scene cache (bounded LRU so KQ6-scale 60-room games stay light in RAM)
  private static readonly MAX_CACHED_MAPS = 12;
  private sceneDefs = new Map<string, SceneDefinition>();
  private sceneMaps = new Map<string, SceneMaps>();
  private sceneMapsLru: string[] = [];
  private currentScene: SceneDefinition | null = null;
  private currentMaps: SceneMaps | null = null;
  private runtimeEntities = new Map<string, RuntimeEntity>();
  private activeTriggerIds = new Set<string>();

  // Title & intro slide images (quantized to 320x200 for authentic VGA feel)
  private titleBgCanvas: HTMLCanvasElement | null = null;
  private introBgCanvases = new Map<string, HTMLCanvasElement>();
  private introIndex = 0;
  private quitConfirm = false;
  private assetsReady = false;
  private boot: {
    index: number;
    t: number;
    skipping: boolean;
    black: number;
    done: boolean;
    /** 'probe' → deciding, 'gate' → waiting for the click that unlocks sound, 'play' → running. */
    phase: 'probe' | 'gate' | 'play';
    gateText: string;
  } | null = null;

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
  /** Item picked up inside the bag while combining two items (KQ6-style). */
  private inventoryCombineId: string | null = null;
  private savePage = 0;
  private journalSubTab: 'map' | 'log' = 'map';
  private journalScroll = 0;
  private inset = new InsetOverlay();
  private hintBook = new HintBookOverlay();
  private topBarSlide = 0;
  private isSceneLoading = false;
  private toastText = '';
  private toastTimer = 0;
  private fadeAlpha = 0;
  private fadeDir: 'in' | 'out' | 'none' = 'none';
  private transitionKind: TransitionKind = 'fade';
  private onFadeMidpoint?: () => void;
  private shakeTimer = 0;
  private shakeDuration = 0;
  private shakeIntensity = 0;
  private hotspotPeek = false;

  // Interactive UI buttons built during render (title menu + modals + dialogue choices)
  private uiButtons: UiButton[] = [];
  private dialogueChoiceButtons: Array<{ rect: Rect; choice: DialogueChoiceDef }> = [];

  // Runtime game state (delegated to GameState for clean persistence & compound conditions)
  private state = new GameState();
  private get score(): number {
    return this.state.score;
  }
  private set score(v: number) {
    this.state.score = v;
  }
  private get inventory(): string[] {
    return this.state.inventory;
  }
  private set inventory(v: string[]) {
    this.state.inventory = v;
  }
  private get flags(): Record<string, boolean> {
    return this.state.flags;
  }
  private set flags(v: Record<string, boolean>) {
    this.state.flags = v;
  }
  private get visitedScenes(): Set<string> {
    return this.state.visitedScenes;
  }
  private get fallbackTurns(): Record<string, number> {
    return this.state.fallbackTurns;
  }
  private currentVerb: Verb = 'walk';
  private selectedItemId: string | null = null;
  private dialogue: ActiveDialogue | null = null;
  private victoryData: {
    title: string;
    subtitle: string;
    lines: string[];
    showRose?: boolean;
    /** Optional sprite shown as the plaque crest. */
    crest?: string;
  } | null = null;
  private deathData: { title: string; message: string; portrait?: string } | null = null;
  private deathAnim = 0;
  private victoryAnim = 0;
  private dialogueIdleTimer = 0;
  private hoverText = '';

  private player = {
    x: 42,
    y: 176,
    targetX: 42,
    targetY: 176,
    facing: 'right' as Facing,
    walking: false,
    walkFrame: 0,
    walkTimer: 0,
    scale: 0.95,
    pendingAction: undefined as (() => void) | undefined,
    bendTimer: 0,
    bendFrame: 0,
    bendAction: undefined as (() => void) | undefined,
    bendFired: true,
    anim: null as {
      name: string;
      frames: string[];
      fps: number;
      loop: boolean;
      frame: number;
      timer: number;
      done?: () => void;
    } | null
  };

  /** Running scripted cutscene (death plays, endings), or null. */
  private cutscene: CutsceneState | null = null;

  /** Running action scripts (dialogue beats, walks, waits). */
  private scripts = new Sequencer();
  /** Resolves the beat that is waiting for a cutscene to end. */
  private cutsceneResolve?: () => void;

  private pathQueue: Point[] = [];
  private keysDown = new Set<string>();
  private mouse: Point = { x: 160, y: 120 };
  private isTouchPointer = false;
  /** Seconds since the last pointer movement/click; drives the idle cursor fade. */
  private cursorIdle = 0;
  /** Previous frame's pressed-button bitmap for edge-triggered gamepad input. */
  private padPrevButtons: boolean[] = [];
  /** Previous quantized left-stick direction, for RT spot-lighting and UI nav. */
  private padPrevStickDirX = 0;
  private padPrevStickDirY = 0;
  /** Focus the first sensible button once a gamepad-opened modal has rendered. */
  private padUiFocusPending = false;
  private padUiRepeatDirX = 0;
  private padUiRepeatDirY = 0;
  private padUiRepeatTimer = 0;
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
    this.audio.configure(
      manifest.audio.sfx,
      manifest.audio.music,
      manifest.audio.ambient
    );
    this.audio.setVoicePitches(manifest.ui.voices);

    this.settings = this.saves.loadSettings({
      musicEnabled: true,
      sfxEnabled: true,
      twilightMode: false,
      crtEnabled: false,
      debugLayer: 'none',
      talkingHeads: true,
      showDialogueText: false,
      synthEra: 'adlib',
      autoHideTopBar: true,
      autoAdvanceVoice: true,
      musicVolume: 0.6,
      voiceVolume: 0.85,
      sfxVolume: 0.7,
      ambientVolume: 0.6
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
    for (const screen of this.manifest.bootScreens ?? []) {
      if (screen.background) slideUrls.add(screen.background);
    }
    await Promise.all([
      this.sprites.loadAll(this.manifest.sprites),
      this.loadTitleImage(this.manifest.titleScreen.backgroundUrl),
      ...Array.from(slideUrls).map((url) => this.loadIntroImage(url))
    ]);
    // Preload start scene in background while user views Main Menu
    void this.ensureSceneLoaded(this.manifest.startSceneId);
    this.assetsReady = true;
    // Dev/QA deep link (?scene=...) boots straight into play, no menus.
    if (this.devParams()) {
      await this.startNewGame(true);
      return;
    }
    this.startBootScreens();
  }

  /** Startup sequence: copyright page, maker plate, menu intro (see GameManifest.bootScreens). */
  private startBootScreens(): void {
    const screens = this.manifest.bootScreens ?? [];
    if (screens.length === 0) return;
    // Plays on every page load (like the KQ6 startup plates). `?boot=0` skips it
    // for quick iteration; returning to the menu inside a session never replays it.
    if (
      typeof location !== 'undefined' &&
      /[?&](boot=0|scene=)/.test(location.search)
    ) {
      return;
    }
    this.boot = {
      index: 0,
      t: 0,
      skipping: false,
      black: 1,
      done: false,
      phase: 'play',
      gateText: 'CLICK TO BEGIN'
    };
    this.mode = 'boot';
    this.playBootMusic(screens[0]);
  }

  /** The gesture that unlocks audio: start (or resume) the plates with sound. */
  private startBootPlayback(): void {
    const screens = this.manifest.bootScreens ?? [];
    if (!this.boot) return;
    const screen = screens[this.boot.index];
    this.audio.unlock();
    this.boot.phase = 'play';
    this.boot.t = Math.min(this.boot.t, 0.01);
    this.boot.black = 0;
    this.playBootMusic(screen);
  }

  private playBootMusic(screen: BootScreenDef): void {
    if (!screen.music) return;
    if (this.audio.currentMusicId === screen.music) {
      this.audio.setMusicVolume(this.audio.musicVolume);
      return;
    }
    this.audio.playMusic(screen.music);
    this.audio.setMusicVolume(0);
    this.audio.fadeMusicTo(this.audio.musicVolume, 1.1);
  }

  private advanceBootScreens(skipped = false): void {
    const screens = this.manifest.bootScreens ?? [];
    if (!this.boot) return;
    const current = screens[this.boot.index];
    const next = screens[this.boot.index + 1];
    if (!next || (skipped && current?.waitForClick)) {
      this.finishBootScreens();
      return;
    }
    this.boot.index++;
    this.boot.t = 0;
    this.boot.skipping = false;
    this.boot.phase = 'play';

    // One track can ride through several plates; only changes cross-fade.
    const sameTrack = Boolean(next.music) && next.music === current?.music;
    if (current?.music && !sameTrack) {
      this.audio.fadeMusicTo(0, skipped ? 0.24 : Math.max(0.2, next.fadeIn ?? 0.8), true);
    }
    if (next.music) {
      if (sameTrack) {
        // Undo any fade-out started by the skip and keep it playing.
        this.audio.setMusicVolume(this.audio.musicVolume);
        if (this.audio.currentMusicId !== next.music) this.playBootMusic(next);
      } else {
        window.setTimeout(() => this.playBootMusic(next), skipped ? 60 : 300);
      }
    }
    if (next.sound) this.audio.playSfx(next.sound);
  }

  private skipBootScreen(force = false): void {
    if (!this.boot || this.boot.done) return;
    if (this.boot.phase !== 'play' && !force) {
      this.startBootPlayback();
      return;
    }
    // A second click during the fade jumps straight to the next plate.
    if (this.boot.skipping) {
      this.boot.black = 1;
      this.advanceBootScreens(true);
      return;
    }
    const screens = this.manifest.bootScreens ?? [];
    const screen = screens[this.boot.index];
    if (screen && screen.skippable === false) return;
    // Try the music one more time on this gesture, then move on regardless.
    this.audio.unlock();
    if (force && this.boot.phase !== 'play') this.boot.phase = 'play';
    this.audio.playSfx('click');
    this.boot.skipping = true;
    this.boot.t = 0;
    // Skipping cuts the plate's music, unless the next plate shares the same track.
    const next = screens[this.boot.index + 1];
    if (next && next.music !== screen.music) this.audio.fadeMusicTo(0, 0.24, true);
  }

  private finishBootScreens(): void {
    if (!this.boot) return;
    this.boot.done = true;
    this.mode = 'title';
    this.boot = null;
  }

  private updateBootScreens(dt: number): void {
    const screens = this.manifest.bootScreens ?? [];
    const boot = this.boot;
    if (!boot) return;
    const screen = screens[boot.index];
    if (!screen) {
      this.finishBootScreens();
      return;
    }
    const fadeIn = screen.fadeIn ?? 0.8;
    const fadeOut = screen.fadeOut ?? 0.8;
    const hold = screen.hold ?? Math.max(0.2, (screen.duration ?? 4) - fadeIn - fadeOut);

    if (boot.phase !== 'play') return;

    // The browser refused to start this plate's music: wait for one click.
    // A skip that is already under way (e.g. from a gamepad, which does not
    // count as a user gesture) must never get trapped behind the music gate.
    // Screens with audioGate === false or waitForClick roll without an extra gate.
    if (
      screen.music &&
      screen.audioGate !== false &&
      !screen.waitForClick &&
      this.audio.musicBlocked &&
      !boot.skipping
    ) {
      boot.phase = 'gate';
      return;
    }

    boot.t += dt;

    if (boot.skipping) {
      boot.black = Math.min(1, boot.black + dt / 0.14);
      if (boot.black >= 1) this.advanceBootScreens(true);
      return;
    }

    // Black overlay: fades from 1 -> 0 -> 1 across the screen's life.
    if (boot.t < fadeIn) {
      boot.black = 1 - boot.t / fadeIn;
    } else if (boot.t > fadeIn + hold) {
      boot.black = fadeOut > 0 ? Math.min(1, (boot.t - fadeIn - hold) / fadeOut) : 0;
    } else {
      boot.black = 0;
    }

    if (!screen.waitForClick && boot.t >= fadeIn + hold + fadeOut) {
      this.advanceBootScreens(false);
    }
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
    this.audio.setVolumes({
      music: this.settings.musicVolume ?? 0.6,
      voice: this.settings.voiceVolume ?? 0.85,
      sfx: this.settings.sfxVolume ?? 0.7,
      ambient: this.settings.ambientVolume ?? 0.6
    });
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
        if (def.sprites) {
          const resolved: Record<string, { url: string; targetSize?: number; bust?: boolean; noTrim?: boolean }> = {};
          for (const [k, s] of Object.entries(def.sprites)) {
            resolved[k] = { ...s, url: this.resolveGameUrl(s.url) };
          }
          await this.sprites.loadAdditional(resolved);
        }
        maps = new SceneMaps();
        await maps.load(def.assets, def.scaleMode ?? 'perspective', def.fixedScale ?? 1.0);
        this.sceneMaps.set(sceneId, maps);
        // Warm the recorded dialogue so lines start the moment they are triggered
        for (const url of this.collectVoiceUrls(def)) this.audio.preloadVoice(url);
      }

      // Maintain LRU order and evict oldest off-screen scene maps to bound RAM
      this.sceneMapsLru = this.sceneMapsLru.filter((id) => id !== sceneId);
      this.sceneMapsLru.push(sceneId);
      while (this.sceneMapsLru.length > EmakiEngine.MAX_CACHED_MAPS) {
        const oldest = this.sceneMapsLru[0];
        if (!oldest || oldest === this.currentScene?.id || oldest === sceneId) break;
        this.sceneMapsLru.shift();
        this.sceneMaps.delete(oldest);
      }

      return { def, maps };
    } finally {
      this.isSceneLoading = false;
    }
  }

  /** Warm adjacent rooms referenced by exit hotspots/triggers in the background. */
  private prefetchAdjacentScenes(def: SceneDefinition): void {
    const targets = new Set<string>();
    const scan = (actions?: ActionDef[]) => {
      for (const a of actions ?? []) {
        if (a.type === 'changeScene') targets.add(a.sceneId);
        if (a.type === 'if') {
          scan(a.then);
          scan(a.else);
        }
      }
    };
    for (const h of def.hotspots) {
      if (h.kind === 'exit') scan(h.onWalk);
    }
    for (const t of def.triggers ?? []) scan(t.onEnter);
    let count = 0;
    for (const sid of targets) {
      if (sid === def.id || this.sceneMaps.has(sid) || !this.manifest.scenes[sid]) continue;
      if (++count > 2) break;
      void this.ensureSceneLoaded(sid).catch(() => undefined);
    }
  }

  private async startNewGame(skipIntro = false): Promise<void> {
    this.audio.unlock();
    this.audio.playSfx('click');
    this.state.reset(
      this.manifest.initialInventory,
      this.manifest.initialFlags,
      this.manifest.initialVars
    );
    this.currentVerb = 'walk';
    this.selectedItemId = null;
    this.inventoryCombineId = null;
    this.inset.close();
    this.hintBook.close();
    this.hintBook.resetProgress();
    this.closeDialogue();
    this.victoryData = null;
    this.deathData = null;
    this.cutscene = null;
    this.inventoryOpen = false;
    this.inventoryPage = 0;
    this.inventoryVerb = 'point';
    this.inventoryStatusText = '';
    this.settingsOpen = false;

    const firstMusic = Object.keys(this.manifest.audio.music)[0];
    if (firstMusic) this.audio.playMusic(firstMusic);

    const dev = this.devParams();
    if (dev) {
      for (const flag of dev.flags) this.flags[flag] = true;
      if (dev.inventory.length > 0) this.inventory.push(...dev.inventory);
      if (dev.debugLayer) this.settings.debugLayer = dev.debugLayer;
      await this.enterScene(dev.scene ?? this.manifest.startSceneId, {
        x: dev.x,
        y: dev.y
      });
      this.mode = 'playing';
      return;
    }

    if (!skipIntro && this.manifest.introSlides && this.manifest.introSlides.length > 0) {
      this.introIndex = 0;
      this.mode = 'intro';
      const slideAudio = this.manifest.introSlides[0]?.audio;
      if (slideAudio && this.settings.talkingHeads) {
        void this.audio.playVoiceLine(slideAudio);
      }
      void this.ensureSceneLoaded(this.manifest.startSceneId);
      return;
    }

    await this.enterScene(this.manifest.startSceneId);
    this.mode = 'playing';
  }

  private async advanceIntro(): Promise<void> {
    const slides = this.manifest.introSlides ?? [];
    this.audio.stopVoiceLine();
    this.audio.playSfx('click');
    if (this.introIndex + 1 < slides.length) {
      this.introIndex++;
      const slideAudio = slides[this.introIndex]?.audio;
      if (slideAudio && this.settings.talkingHeads) {
        void this.audio.playVoiceLine(slideAudio);
      }
    } else {
      await this.enterScene(this.manifest.startSceneId);
      this.mode = 'playing';
    }
  }

  private async applySaveFile(save: SaveFile): Promise<void> {
    this.audio.unlock();
    this.audio.playSfx('click');
    this.state.reset(save.inventory, save.flags, save.vars);
    this.state.score = save.score;
    for (const sid of save.visitedScenes ?? []) this.state.visitedScenes.add(sid);
    for (const k of Object.keys(save.flags)) {
      if (k.startsWith('visited_') && save.flags[k]) {
        this.state.visitedScenes.add(k.slice('visited_'.length));
      }
    }
    this.state.fallbackTurns = { ...(save.fallbackTurns ?? {}) };
    this.state.cycleTurns = { ...(save.cycleTurns ?? {}) };
    this.state.entityStates = structuredClone(save.entityStates ?? {});
    this.state.journal = [...(save.journal ?? [])];
    this.currentVerb = 'walk';
    this.selectedItemId = null;
    this.inventoryCombineId = null;
    this.inset.close();
    this.hintBook.close();
    this.closeDialogue();
    this.cutscene = null;
    this.deathData = null;
    this.victoryData = null;
    this.inventoryOpen = false;
    this.settingsOpen = false;

    await this.enterScene(
      save.sceneId,
      {
        x: save.player.x,
        y: save.player.y,
        facing: save.player.facing
      },
      true
    );
    this.mode = 'playing';
    this.showToast(`Loaded: ${save.label ?? save.sceneName}`);
  }

  private createSaveSnapshot(label?: string): SaveFile {
    const sceneName = this.currentScene?.name ?? 'Unknown';
    return {
      gameId: this.manifest.id,
      version: this.manifest.version,
      savedAt: new Date().toISOString(),
      label: label ?? `${sceneName} (${this.score}/${this.manifest.maxScore})`,
      sceneId: this.currentScene?.id ?? this.manifest.startSceneId,
      sceneName,
      score: this.score,
      maxScore: this.manifest.maxScore,
      inventory: [...this.inventory],
      flags: { ...this.flags },
      vars: { ...this.state.vars },
      visitedScenes: Array.from(this.visitedScenes),
      fallbackTurns: { ...this.state.fallbackTurns },
      cycleTurns: { ...this.state.cycleTurns },
      entityStates: structuredClone(this.state.entityStates),
      journal: [...this.state.journal],
      player: {
        x: Math.round(this.player.x),
        y: Math.round(this.player.y),
        facing: this.player.facing
      }
    };
  }

  private initRuntimeEntities(def: SceneDefinition): void {
    this.runtimeEntities.clear();
    for (const ent of def.entities ?? []) {
      const savedState = this.state.getEntityState(def.id, ent.id);
      this.runtimeEntities.set(ent.id, {
        id: ent.id,
        x: ent.x,
        y: ent.y,
        sortY: ent.sortY,
        facing: ent.facing ?? 'right',
        state: savedState ?? ent.initialState,
        stateTime: 0
      });
    }
  }

  private async enterScene(
    sceneId: string,
    spawn?: { x?: number; y?: number; facing?: Facing },
    isRestore = false
  ): Promise<void> {
    const { def, maps } = await this.ensureSceneLoaded(sceneId);
    const wasVisited =
      this.visitedScenes.has(sceneId) || Boolean(this.flags[`visited_${sceneId}`]);

    this.currentScene = def;
    this.currentMaps = maps;
    this.initRuntimeEntities(def);
    this.activeTriggerIds.clear();
    this.inset.close();
    this.hintBook.close();
    this.pathQueue = [];
    this.player.pendingAction = undefined;
    this.player.walking = false;
    this.player.walkFrame = 0;
    this.player.anim = null;

    const sx = spawn?.x ?? def.playerStart.x;
    const sy = spawn?.y ?? def.playerStart.y;
    this.player.x = sx;
    this.player.y = sy;
    this.player.targetX = sx;
    this.player.targetY = sy;
    this.player.facing = spawn?.facing ?? def.playerStart.facing ?? 'right';
    this.player.scale = maps.getScaleAt(sx, sy);

    // Mark any trigger zone the player spawns directly inside so we don't bounce right back out
    for (const tr of def.triggers ?? []) {
      if (this.pointInTrigger(sx, sy, tr)) this.activeTriggerIds.add(tr.id);
    }

    // Play composed scene track if configured (`musicId`), else era-machine synth
    this.audio.playSceneMusic(sceneId, def.musicId, def.musicSynth);
    this.audio.playAmbient(def.ambientAudio, def.ambientVolume ?? 1.0);

    // Mark visited AFTER inspecting `wasVisited`, so `onFirstEnter` works reliably
    this.visitedScenes.add(sceneId);
    this.flags[`visited_${sceneId}`] = true;

    if (isRestore) {
      if (def.onRestore) this.runActions(def.onRestore);
    } else {
      const entryActions: ActionDef[] = [];
      if (!wasVisited && def.onFirstEnter) entryActions.push(...def.onFirstEnter);
      if (def.onEnter) entryActions.push(...def.onEnter);
      if (entryActions.length > 0) this.runActions(entryActions);
    }

    // Prefetch adjacent rooms quietly in the background
    this.prefetchAdjacentScenes(def);
  }


  // --- Declarative JSON Action & Condition Runner ---

  private evalCondition(cond?: ConditionDef): boolean {
    return this.state.evalCondition(cond);
  }

  /**
   * Start a list of actions as the engine's current script.
   *
   * A script runs one beat at a time (see execAction) and a new script cancels the
   * one before it, so clicking the world always wins over whatever was being said.
   */
  private runActions(actions?: ActionDef[]): void {
    if (!actions || actions.length === 0) return;
    const ctx = this.scripts.begin();
    void this.execActions(actions, ctx);
  }

  /** Continue the current script with more actions, without interrupting it. */
  private execActions(
    actions: ActionDef[] | undefined,
    ctx: ScriptContext
  ): Promise<void> {
    if (!actions || actions.length === 0) return Promise.resolve();
    return this.scripts.each(ctx, actions, (act) => this.execAction(act, ctx));
  }

  /** One beat of a script. Resolves when the beat is over (or the script dies). */
  private async execAction(act: ActionDef, ctx: ScriptContext): Promise<void> {
    if (ctx.cancelled) return;
    switch (act.type) {
      case 'say': {
        const choices = act.choices?.filter((c) => this.evalCondition(c.condition));
        const basePortrait =
          act.portrait ??
          (act.speaker &&
          act.speaker.toLowerCase() === this.manifest.player.name.toLowerCase()
            ? this.manifest.player.portraitSprite
            : undefined);
        const exprPortrait =
          basePortrait && act.expression && this.sprites.has(`${basePortrait}_${act.expression}`)
            ? `${basePortrait}_${act.expression}`
            : basePortrait;
        const choice = await this.displayLine(
          {
            speaker: act.speaker,
            portrait: exprPortrait,
            text: act.text,
            choices,
            audioPath: act.audio,
            instant: act.instant,
            autoAdvance: act.autoAdvance
          },
          ctx
        );
        if (choice) await this.execActions(choice.actions, ctx);
        return;
      }

      case 'wait': {
        // A beat of silence: the world keeps animating while the script holds still.
        await this.scripts.sleep(ctx, Math.max(0, act.seconds));
        return;
      }

      case 'parallel': {
        // Kick off alongside the rest of the list instead of blocking it.
        void this.execActions(act.actions, ctx);
        return;
      }

      case 'if': {
        const branch = this.evalCondition(act.condition) ? act.then : act.else;
        await this.execActions(branch, ctx);
        return;
      }

      case 'walkTo': {
        await this.scripts.guard(ctx, this.walkToAsync({ x: act.x, y: act.y }));
        if (act.facing && !ctx.cancelled) this.player.facing = act.facing;
        return;
      }

      case 'cutscene': {
        await this.scripts.guard(ctx, this.runCutsceneAsync(act.cutscene));
        // Deaths and endings own the screen from here; the script is over.
        if (this.mode !== 'playing' && this.mode !== 'cutscene') this.scripts.cancel(ctx);
        return;
      }

      case 'changeScene': {
        await this.transitionToSceneAsync(
          act.sceneId,
          {
            x: act.spawnX ?? 42,
            y: act.spawnY ?? 176,
            facing: act.facing
          },
          act.transition
        );
        // The arriving scene runs its own onEnter script; this one stops here.
        this.scripts.cancel(ctx);
        return;
      }

      case 'closeDialogue': {
        this.closeDialogue();
        return;
      }

      case 'quitToTitle': {
        this.scripts.cancel(ctx);
        if (act.save !== false && this.mode === 'playing') {
          this.saves.saveAutosave(this.createSaveSnapshot());
        }
        this.audio.stopMusic();
        this.settingsOpen = false;
        this.inventoryOpen = false;
        this.closeDialogue();
        this.mode = 'title';
        return;
      }

      case 'die': {
        this.scripts.cancel(ctx);
        this.closeDialogue();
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
        return;
      }

      case 'victory': {
        this.scripts.cancel(ctx);
        this.closeDialogue();
        this.pathQueue = [];
        this.player.walking = false;
        this.victoryData = {
          title: act.title,
          subtitle: act.subtitle,
          lines: act.lines,
          showRose: act.showRose ?? true,
          crest: act.crest
        };
        this.victoryAnim = 0;
        this.mode = 'victory';
        this.audio.playSfx('score');
        this.saves.saveAutosave(this.createSaveSnapshot());
        return;
      }

      case 'addScore': {
        if (act.onceFlag) {
          if (this.flags[act.onceFlag]) return;
          this.flags[act.onceFlag] = true;
        }
        this.score = Math.min(this.manifest.maxScore, this.score + act.points);
        this.audio.playSfx('score');
        this.saves.saveAutosave(this.createSaveSnapshot());
        return;
      }

      case 'giveItem': {
        if (!this.inventory.includes(act.itemId)) {
          this.inventory.push(act.itemId);
          this.saves.saveAutosave(this.createSaveSnapshot());
        }
        return;
      }

      case 'removeItem': {
        this.inventory = this.inventory.filter((id) => id !== act.itemId);
        if (this.selectedItemId === act.itemId) {
          this.selectedItemId = null;
          this.currentVerb = 'walk';
        }
        this.saves.saveAutosave(this.createSaveSnapshot());
        return;
      }

      case 'setFlag': {
        this.flags[act.key] = act.value ?? true;
        this.saves.saveAutosave(this.createSaveSnapshot());
        return;
      }

      case 'setVar': {
        this.state.setVar(act.key, act.value);
        this.saves.saveAutosave(this.createSaveSnapshot());
        return;
      }

      case 'incVar': {
        this.state.incVar(act.key, act.by ?? 1);
        this.saves.saveAutosave(this.createSaveSnapshot());
        return;
      }

      case 'playSound': {
        this.audio.playSfx(act.sound);
        return;
      }

      case 'playMusic': {
        if (!act.musicId) {
          if (act.fade && act.fade > 0) this.audio.fadeMusicTo(0, act.fade, true);
          else this.audio.stopMusic();
        } else {
          this.audio.playMusic(act.musicId, act.fade ?? 0.6);
        }
        return;
      }

      case 'playAmbient': {
        this.audio.playAmbient(act.ambientId, act.volume ?? 1.0);
        return;
      }

      case 'shake': {
        this.triggerShake(act.intensity ?? 4, act.duration ?? 0.45);
        return;
      }

      case 'playAnim': {
        if (act.facing) this.player.facing = act.facing;
        await this.scripts.guard(ctx, this.playPlayerAnimAsync(act.anim));
        return;
      }

      case 'setEntityState': {
        if (this.currentScene) {
          this.state.setEntityState(this.currentScene.id, act.entityId, act.state);
          const rt = this.runtimeEntities.get(act.entityId);
          if (rt) {
            rt.state = act.state;
            rt.stateTime = 0;
          }
          this.saves.saveAutosave(this.createSaveSnapshot());
        }
        return;
      }

      case 'moveEntity': {
        await this.scripts.guard(
          ctx,
          this.moveEntityAsync(
            act.entityId,
            act.x,
            act.y,
            act.duration ?? 0.8,
            act.facing,
            act.sortY
          )
        );
        return;
      }

      case 'openInset': {
        const def = this.manifest.insets?.[act.insetId];
        if (def) {
          this.inventoryOpen = false;
          this.inset.open(act.insetId, def, (p) => this.resolveGameUrl(p));
        }
        return;
      }

      case 'closeInset': {
        this.inset.close();
        return;
      }

      case 'cycle': {
        if (act.choices.length > 0) {
          const idx = this.state.nextCycleIndex(act.key, act.choices.length);
          await this.execActions(act.choices[idx], ctx);
        }
        return;
      }

      case 'random': {
        if (act.choices.length > 0) {
          const idx = Math.floor(Math.random() * act.choices.length);
          await this.execActions(act.choices[idx], ctx);
        }
        return;
      }
    }
  }

  private triggerShake(intensity: number, duration: number): void {
    this.shakeIntensity = Math.max(0.5, intensity);
    this.shakeDuration = Math.max(0.05, duration);
    this.shakeTimer = this.shakeDuration;
  }

  private playPlayerAnimAsync(animName: string): Promise<void> {
    const def = this.manifest.player.animations?.[animName];
    if (!def || def.frames.length === 0) {
      if (animName === 'bend' && this.manifest.player.bendSprites?.length) {
        return new Promise((resolve) => this.startBend(resolve));
      }
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      this.pathQueue = [];
      this.player.walking = false;
      this.player.anim = {
        name: animName,
        frames: def.frames,
        fps: Math.max(1, def.fps ?? 6),
        loop: Boolean(def.loop),
        frame: 0,
        timer: 0,
        done: def.loop ? undefined : resolve
      };
      if (def.loop) resolve();
    });
  }

  private moveEntityAsync(
    entityId: string,
    x: number,
    y: number,
    duration: number,
    facing?: 'left' | 'right',
    sortY?: number
  ): Promise<void> {
    const rt = this.runtimeEntities.get(entityId);
    if (!rt) return Promise.resolve();
    if (facing) rt.facing = facing;
    else if (Math.abs(x - rt.x) > 0.5) rt.facing = x >= rt.x ? 'right' : 'left';
    const targetSortY = sortY ?? y;
    if (duration <= 0.01) {
      rt.x = x;
      rt.y = y;
      rt.sortY = targetSortY;
      rt.tween = undefined;
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      rt.tween = {
        fromX: rt.x,
        fromY: rt.y,
        fromSortY: rt.sortY,
        toX: x,
        toY: y,
        toSortY: targetSortY,
        t: 0,
        dur: duration,
        done: resolve
      };
    });
  }

  private getInsetCallbacks(): InsetCallbacks {
    return {
      resolveUrl: (p) => this.resolveGameUrl(p),
      evalCondition: (c) => this.evalCondition(c),
      runActions: (actions) => this.runActions(actions),
      showNarrator: (text, audio) => this.showNarratorLine(text, audio),
      changeScene: (sceneId, spawn) => void this.transitionToSceneAsync(sceneId, spawn),
      playSfx: (id) => this.audio.playSfx(id),
      onCloseComplete: (onClose) => {
        if (onClose && onClose.length > 0) this.runActions(onClose);
      }
    };
  }

  private getHintBookCallbacks(): HintBookCallbacks {
    return {
      evalCondition: (c) => this.evalCondition(c),
      playSfx: (id) => this.audio.playSfx(id)
    };
  }

  public toggleHintBook(): void {
    const def = this.manifest.hintBook;
    if (!def) return;
    if (this.hintBook.isOpen) {
      this.hintBook.close(this.getHintBookCallbacks());
    } else {
      this.inventoryOpen = false;
      this.inventoryCombineId = null;
      this.settingsOpen = false;
      this.hintBook.open(
        def,
        this.manifest.title,
        this.currentScene?.id ?? null,
        this.getHintBookCallbacks(),
        this.mouse
      );
    }
    this.audio.playSfx('click');
    this.notifyState();
  }

  // --- Dialogue beats ---

  /**
   * Show one line and hand back the player's reply.
   *
   * Resolves when the line is dismissed (null) or a choice is taken. A beat that is
   * waiting on a line never auto-expires: the head stays up with its continue arrow
   * until the player answers, which is what makes a written exchange readable.
   */
  private displayLine(
    spec: {
      speaker?: string;
      portrait?: string;
      text: string;
      choices?: DialogueChoiceDef[];
      audioPath?: string;
      instant?: boolean;
      autoAdvance?: boolean;
      cutsceneAutoAfter?: number;
    },
    ctx: ScriptContext
  ): Promise<DialogueChoiceDef | null> {
    const useVoice = this.voiceActive();
    const audioUrl = spec.audioPath ? this.resolveGameUrl(spec.audioPath) : undefined;
    this.state.recordDialogue(spec.speaker, spec.text, this.currentScene?.name ?? 'Story');
    return new Promise<DialogueChoiceDef | null>((resolve) => {
      const wake = () => {
        this.closeDialogue();
        resolve(null);
      };
      const displayText = formatDisplayText(spec.text);
      this.dialogue = {
        speaker: spec.speaker,
        portrait: spec.portrait,
        text: displayText,
        choices: spec.choices,
        revealedChars: spec.instant || !useVoice ? displayText.length : 0,
        voiceTimer: 0,
        isSpeaking: useVoice,
        audioUrl,
        usingClip: Boolean(audioUrl) && useVoice,
        voiceDuration: audioUrl ? this.audio.getVoiceDuration(audioUrl) ?? 0 : 0,
        mouthFrame: 0,
        mouthHold: 0,
        cutsceneAutoAfter: spec.cutsceneAutoAfter,
        awaited: true,
        autoAdvance: spec.autoAdvance,
        resolve: (choice) => {
          ctx.wakers.delete(wake);
          resolve(choice);
        }
      };
      ctx.wakers.add(wake);
      if (audioUrl && useVoice) this.startDialogueVoice(this.dialogue);
    });
  }

  /** Dismiss the line on screen, resolving whichever beat is waiting for it. */
  private closeDialogue(choice?: DialogueChoiceDef | null): void {
    const d = this.dialogue;
    this.dialogue = null;
    this.dialogueIdleTimer = 0;
    if (d) this.stopDialogueVoice();
    d?.resolve?.(choice ?? null);
  }

  // --- Conversations (topic hubs) ---

  /**
   * A person with topics behaves like a KQ6 interlocutor: their onTalk plays once as
   * an introduction, then a menu of questions stays open until the player leaves,
   * and asking a question spends it.
   */
  private async runConversation(hotspot: HotspotDef, ctx: ScriptContext): Promise<void> {
    if (hotspot.onTalk) await this.execActions(hotspot.onTalk, ctx);
    if (ctx.cancelled) return;

    const topics = hotspot.topics ?? [];
    const askedFlag = (t: { id: string }) => `topic_${hotspot.id}_${t.id}`;
    const prompt = hotspot.topicPrompt ?? 'What would you like to ask about?';

    for (;;) {
      if (ctx.cancelled) return;
      const open = topics.filter(
        (t) =>
          this.evalCondition(t.condition) &&
          !(t.once !== false && this.flags[askedFlag(t)])
      );
      if (open.length === 0) {
        if (topics.length > 0) {
          await this.displayLine(
            {
              speaker: hotspot.speaker ?? hotspot.name,
              portrait: hotspot.portrait,
              text: hotspot.topicsEnd ?? 'There is nothing more to ask.',
              audioPath: hotspot.topicsEndAudio
            },
            ctx
          );
        }
        return;
      }
      const choices: DialogueChoiceDef[] = open.map((t) => ({
        label: this.flags[askedFlag(t)] ? (t.askedLabel ?? t.label) : t.label,
        actions: []
      }));
      // Always provide an explicit mouse/gamepad exit choice so repeatable topics never trap the player
      choices.push({ label: 'Farewell.', actions: [] });
      const choice = await this.displayLine(
        {
          speaker: hotspot.speaker ?? hotspot.name,
          portrait: hotspot.portrait,
          text: prompt,
          audioPath: hotspot.topicPromptAudio,
          choices
        },
        ctx
      );
      if (!choice || ctx.cancelled) return;
      const pickedIdx = choices.indexOf(choice);
      if (pickedIdx < 0 || pickedIdx >= open.length) return;
      const picked = open[pickedIdx];
      if (!picked) return;
      this.flags[askedFlag(picked)] = true;
      await this.execActions(picked.actions, ctx);
    }
  }

  // --- Scene transitions & walking, awaited ---

  /** Walk to a point and resolve when the feet arrive (or the script is cut). */
  private walkToAsync(dest: Point): Promise<void> {
    return new Promise<void>((resolve) => {
      this.walkTo(dest, () => resolve());
    });
  }

  /** Resolve the beat that is waiting on a cutscene. */
  private runCutsceneAsync(def: CutsceneDef): Promise<void> {
    return new Promise<void>((resolve) => {
      this.cutsceneResolve = resolve;
      void this.startCutscene(def);
    });
  }

  /** Scene-change beat: transition out, load, transition in, then resolve. */
  private transitionToSceneAsync(
    sceneId: string,
    spawn?: { x?: number; y?: number; facing?: Facing },
    transition?: TransitionKind
  ): Promise<void> {
    const kind: TransitionKind =
      transition ?? this.sceneDefs.get(sceneId)?.transition ?? 'fade';
    this.transitionKind = kind;
    if (kind === 'cut') {
      return this.enterScene(sceneId, spawn);
    }
    return new Promise<void>((resolve) => {
      this.fadeDir = 'out';
      this.onFadeMidpoint = () => {
        void this.enterScene(sceneId, spawn).then(() => {
          this.fadeDir = 'in';
          resolve();
        });
      };
    });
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
    if (this.inventoryOpen) {
      this.inventoryOpen = false;
    } else {
      this.openInventory();
    }
    this.audio.playSfx('click');
    this.notifyState();
  }

  /**
   * Opening the bag is the universal "stop" gesture: cancel any cancelable
   * player motion (a click-to-walk route, queued interaction or crouch pickup)
   * before the inventory dialog appears. Scene transitions and cutscenes are
   * not cancelable and never reach here.
   */
  private openInventory(): void {
    const pl = this.player;
    if (
      pl.walking ||
      this.pathQueue.length > 0 ||
      pl.pendingAction ||
      pl.bendTimer > 0 ||
      pl.bendAction
    ) {
      this.pathQueue = [];
      pl.walking = false;
      pl.walkFrame = 0;
      pl.walkTimer = 0;
      pl.pendingAction = undefined;
      pl.targetX = pl.x;
      pl.targetY = pl.y;
      pl.bendTimer = 0;
      pl.bendFrame = 0;
      pl.bendAction = undefined;
      pl.bendFired = true;
    }
    this.inventoryOpen = true;
    this.inventoryStatusText = '';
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
      this.cursorIdle = 0;
      if (this.hintBook.isOpen) {
        this.hintBook.handlePointerMove(this.mouse, this.isTouchPointer);
        return;
      }
      this.updateHoverText();
    });

    this.canvas.addEventListener('pointerdown', (e) => {
      this.cursorIdle = 0;
      if (e.pointerType === 'touch') {
        e.preventDefault();
        this.isTouchPointer = true;
      } else {
        this.isTouchPointer = false;
      }
      this.audio.unlock();
      const pt = this.toLogicalCoords(e);
      this.mouse = pt;
      if (this.hintBook.isOpen) {
        this.hintBook.handlePointerDown(
          pt,
          e.button,
          this.isTouchPointer,
          this.getHintBookCallbacks()
        );
        this.notifyState();
        return;
      }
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

    window.addEventListener('pointerup', (e) => {
      if (this.hintBook.isOpen) {
        this.hintBook.handlePointerUp(e.button, this.getHintBookCallbacks());
        this.notifyState();
      }
    });

    this.canvas.addEventListener(
      'wheel',
      (e) => {
        if (this.hintBook.isOpen) {
          e.preventDefault();
          this.hintBook.handleWheel(e.deltaY);
        }
      },
      { passive: false }
    );

    this.canvas.addEventListener('contextmenu', (e) => e.preventDefault());

    window.addEventListener('keydown', (e) => {
      this.audio.unlock();
      const k = e.key.toLowerCase();
      if (['arrowup', 'arrowdown', 'arrowleft', 'arrowright', ' ', 'tab'].includes(k)) {
        e.preventDefault();
      }
      if (k === 'tab' && this.mode === 'playing') {
        this.hotspotPeek = true;
        return;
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

      if (this.quitConfirm) {
        if (e.key === 'Escape' || k === 'n') {
          this.audio.playSfx('click');
          this.closeQuitPrompt();
        } else if (e.key === 'Enter' || k === 'y') {
          this.confirmQuit();
        }
        return;
      }

      if (this.mode === 'boot') {
        if (e.key === 'Escape') {
          this.audio.fadeMusicTo(0, 0.24, true);
          this.finishBootScreens();
        } else if (e.key === ' ' || e.key === 'Enter') {
          this.skipBootScreen();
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

      if (this.mode === 'cutscene') {
        if (e.key === 'Escape') {
          if (this.settingsOpen) {
            this.settingsOpen = false;
          } else if (this.dialogue) {
            this.closeDialogue();
          } else if (this.cutscene?.def.skippable !== false) {
            this.skipCutscene();
          }
          this.audio.playSfx('click');
          return;
        }
        if (e.key === ' ' || e.key === 'Enter') {
          if (this.dialogue) {
            this.closeDialogue();
          } else if (this.cutscene?.def.skippable !== false) {
            this.skipCutscene();
          }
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

      if (this.dialogue?.choices && /^[1-9]$/.test(e.key)) {
        const choice = this.dialogue.choices[Number(e.key) - 1];
        if (choice) {
          this.audio.playSfx('click');
          this.closeDialogue(choice);
          return;
        }
      }

      if (this.hintBook.isOpen && !this.settingsOpen) {
        if (e.key === 'F1') e.preventDefault();
        if (this.hintBook.handleKeyDown(e.key, e.repeat, this.getHintBookCallbacks())) return;
      }

      if (this.inset.isOpen && !this.dialogue && !this.settingsOpen) {
        if (this.inset.handleKey(e.key, this.getInsetCallbacks())) return;
      }

      if (e.key === 'Escape') {
        if (this.dialogue) {
          this.closeDialogue();
        } else if (this.hintBook.isOpen) {
          this.hintBook.close(this.getHintBookCallbacks());
        } else if (this.inset.isOpen) {
          this.inset.close(this.getInsetCallbacks());
        } else if (this.inventoryOpen) {
          this.inventoryOpen = false;
          this.inventoryCombineId = null;
        } else {
          this.settingsOpen = !this.settingsOpen;
          this.modalTab = 'settings';
        }
        this.audio.playSfx('click');
        return;
      }

      if (this.settingsOpen) return;

      if (
        (e.key === 'F1' || e.key === '?' || e.key === '/') &&
        this.manifest.hintBook &&
        !this.dialogue
      ) {
        e.preventDefault();
        this.toggleHintBook();
        return;
      }

      if (e.key === '1') this.setVerb('walk');
      else if (e.key === '2' || k === 'h') this.setVerb('hand');
      else if (e.key === '3' || k === 'l') this.setVerb('look');
      else if (e.key === '4' || k === 't') this.setVerb('talk');
      else if (e.key === '5' && this.selectedItemId) this.setVerb('item');
      else if ((e.key === '7' || k === 'f') && this.flirtEnabled) this.setVerb('flirt');
      else if (e.key === '6' || k === 'i') {
        if (this.dialogue) return;
        if (this.inventoryOpen) {
          this.inventoryOpen = false;
          this.inventoryCombineId = null;
        } else {
          this.openInventory();
        }
        this.audio.playSfx('click');
        this.notifyState();
      } else if (k === 'j') {
        this.settingsOpen = true;
        this.modalTab = 'journal';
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
            this.closeDialogue();
            this.audio.playSfx('click');
          }
        }
      }
    });

    window.addEventListener('keyup', (e) => {
      const k = e.key.toLowerCase();
      this.keysDown.delete(k);
      if (this.hintBook.isOpen) {
        this.hintBook.handleKeyUp(e.key);
      }
      if (k === 'tab') this.hotspotPeek = false;
    });

    window.addEventListener('blur', () => {
      this.keysDown.clear();
      this.hotspotPeek = false;
    });
  }

  private setVerb(verb: Verb, silent = false): void {
    this.currentVerb = verb;
    if (!silent) this.audio.playSfx('click');
    this.updateHoverText();
    this.notifyState();
  }

  /** Engine chrome wording, overridable per game via `ui.labels`. */
  private uiLabel(key: UiLabelKey, fallback: string): string {
    return this.manifest.ui.labels?.[key] ?? fallback;
  }

  /** Optional game features (data-driven, see GameManifest.features). */
  private get flirtEnabled(): boolean {
    return this.manifest.features?.flirt !== false;
  }

  private get illuminatedInitials(): boolean {
    return this.manifest.features?.illuminatedInitials !== false;
  }

  /** Top-bar tool slots, in draw order. Flirting is omitted when the game has none. */
  private topBarSlots(): Array<'walk' | 'hand' | 'look' | 'talk' | 'flirt' | 'item' | 'bag'> {
    const slots: Array<'walk' | 'hand' | 'look' | 'talk' | 'flirt' | 'item' | 'bag'> = [
      'walk',
      'hand',
      'look',
      'talk'
    ];
    if (this.flirtEnabled) slots.push('flirt');
    slots.push('item', 'bag');
    return slots;
  }

  private cycleVerb(step = 1): void {
    const order: Verb[] = ['walk', 'hand', 'look', 'talk'];
    if (this.flirtEnabled) order.push('flirt');
    if (this.selectedItemId) order.push('item');
    const idx = order.indexOf(this.currentVerb);
    const start = idx < 0 ? 0 : idx;
    const next = (((start + step) % order.length) + order.length) % order.length;
    // Cycling tools with the right mouse button is silent
    this.setVerb(order[next], true);
  }

  // --- Experimental gamepad support ---
  // LB/RB swap the active action; Y opens/closes inventory; RT + left stick
  // jumps the cursor to the nearest visible hotspot in that direction. D-pad
  // moves the cursor in the world and focus between dialog buttons / items;
  // A confirms, B backs out, Start opens/closes Options.

  private pollGamepad(dt: number): void {
    if (typeof navigator === 'undefined' || typeof navigator.getGamepads !== 'function') {
      if (this.padPrevButtons.length > 0) this.padPrevButtons = [];
      return;
    }

    const pads = navigator.getGamepads();
    let pad: Gamepad | null = null;
    for (const candidate of pads) {
      if (candidate && candidate.connected) {
        pad = candidate;
        break;
      }
    }

    const pressed: boolean[] = [];
    if (pad) {
      const count = Math.min(16, pad.buttons.length);
      for (let i = 0; i < count; i++) {
        const button = pad.buttons[i];
        pressed[i] = Boolean(button && (button.pressed || button.value > 0.5));
      }
    }

    const prev = this.padPrevButtons;
    const isDown = (i: number): boolean => Boolean(pressed[i]);
    const justPressed = (i: number): boolean => Boolean(pressed[i]) && !prev[i];
    this.padPrevButtons = pressed;

    if (!pad) {
      this.padPrevStickDirX = 0;
      this.padPrevStickDirY = 0;
      this.padUiRepeatDirX = 0;
      this.padUiRepeatDirY = 0;
      this.padUiRepeatTimer = 0;
      return;
    }

    const anyNewPress = pressed.some((down, i) => down && !prev[i]);
    if (anyNewPress) {
      this.isTouchPointer = false;
      this.audio.unlock();
    }

    // Left stick is reserved for RT spot-lighting; D-pad drives the cursor
    // and menu focus, so the stick can never nudge the cursor by accident.
    const ax = pad.axes[0] ?? 0;
    const ay = pad.axes[1] ?? 0;
    const stickMag = Math.hypot(ax, ay);
    const stickQx =
      stickMag > 0.55 && Math.abs(ax) > 0.55 ? Math.sign(ax) : 0;
    const stickQy =
      stickMag > 0.55 && Math.abs(ay) > 0.55 ? Math.sign(ay) : 0;
    const prevStickX = this.padPrevStickDirX;
    const prevStickY = this.padPrevStickDirY;
    this.padPrevStickDirX = stickQx;
    this.padPrevStickDirY = stickQy;

    const dpadDx = (isDown(15) ? 1 : 0) - (isDown(14) ? 1 : 0);
    const dpadDy = (isDown(13) ? 1 : 0) - (isDown(12) ? 1 : 0);
    const prevDpadDx = (prev[15] ? 1 : 0) - (prev[14] ? 1 : 0);
    const prevDpadDy = (prev[13] ? 1 : 0) - (prev[12] ? 1 : 0);
    const navDx = dpadDx;
    const navDy = dpadDy;
    const prevNavDx = prevDpadDx;
    const prevNavDy = prevDpadDy;
    const rt = isDown(7);

    // Finish a pending gamepad modal focus now that the buttons exist on screen.
    if (this.padUiFocusPending) {
      const rects = this.gamepadNavRects();
      if (rects.length > 0) {
        this.focusDefaultGamepadButton(rects);
        this.padUiFocusPending = false;
      }
    }

    // Boot plates: gamepad input must bypass the browser music-autoplay gate.
    if (this.mode === 'boot') {
      if (justPressed(0)) {
        this.cursorIdle = 0;
        this.skipBootScreen(true);
        if ((this.mode as ScreenMode) === 'title') this.padUiFocusPending = true;
      } else if (justPressed(9)) {
        this.cursorIdle = 0;
        this.audio.fadeMusicTo(0, 0.24, true);
        this.finishBootScreens();
        this.padUiFocusPending = true;
      } else if (justPressed(1)) {
        this.cursorIdle = 0;
        this.handleGamepadBack();
        if ((this.mode as ScreenMode) === 'title') this.padUiFocusPending = true;
      }
      return;
    }

    // Red-Lens Hint Book gets dedicated smooth analog-stick & RT magnifier gamepad control.
    if (this.hintBook.isOpen && !this.settingsOpen && !this.quitConfirm) {
      this.cursorIdle = 0;
      const rtValue = pad.buttons[7]?.value ?? (isDown(7) ? 1 : 0);
      this.hintBook.handleGamepad(
        dt,
        ax,
        ay,
        dpadDx,
        dpadDy,
        prevDpadDx,
        prevDpadDy,
        rtValue,
        justPressed,
        this.getHintBookCallbacks()
      );
      return;
    }

    // Bumpers: RB advances the action ring, LB steps back.
    if (justPressed(4) || justPressed(5)) {
      this.cursorIdle = 0;
      const canSwap =
        this.mode === 'playing' &&
        !this.dialogue &&
        !this.inventoryOpen &&
        !this.settingsOpen &&
        !this.quitConfirm;
      if (canSwap) this.cycleVerb(justPressed(5) ? 1 : -1);
    }

    // Start: open / close Options (pause menu).
    if (justPressed(9)) {
      this.cursorIdle = 0;
      const canOpenSettings =
        !this.quitConfirm &&
        (this.mode === 'title' ||
          this.mode === 'playing' ||
          this.mode === 'cutscene' ||
          this.mode === 'death');
      if (canOpenSettings) {
        const wasOpen = this.settingsOpen;
        this.toggleSettings();
        if (!wasOpen && this.settingsOpen) {
          this.padUiFocusPending = true;
          this.padUiRepeatDirX = 0;
          this.padUiRepeatDirY = 0;
          this.padUiRepeatTimer = 0;
        }
      }
    }

    // Y: open / close the inventory dialog during play.
    if (justPressed(3)) {
      this.cursorIdle = 0;
      if (
        this.mode === 'playing' &&
        !this.dialogue &&
        !this.settingsOpen &&
        !this.quitConfirm
      ) {
        const opening = !this.inventoryOpen;
        this.toggleBag();
        if (opening) {
          this.padUiFocusPending = true;
          this.padUiRepeatDirX = 0;
          this.padUiRepeatDirY = 0;
          this.padUiRepeatTimer = 0;
        }
      }
    }

    // X (2) or Select/View (8): open the Sierra Red-Lens Hint Book during play.
    if ((justPressed(2) || justPressed(8)) && this.manifest.hintBook) {
      this.cursorIdle = 0;
      if (
        this.mode === 'playing' &&
        !this.dialogue &&
        !this.settingsOpen &&
        !this.inventoryOpen &&
        !this.inset.isOpen &&
        !this.quitConfirm
      ) {
        this.toggleHintBook();
        return;
      }
    }

    // B: back / cancel, following the same paths as Escape.
    if (justPressed(1)) {
      this.cursorIdle = 0;
      this.handleGamepadBack();
      this.padUiFocusPending = false;
      this.padUiRepeatDirX = 0;
      this.padUiRepeatDirY = 0;
      this.padUiRepeatTimer = 0;
      return;
    }

    // A: select / confirm at the focused button or game cursor.
    if (justPressed(0)) {
      this.cursorIdle = 0;
      if (this.gamepadUiContext()) {
        const rects = this.gamepadNavRects();
        const rx = this.mouse.x * 2;
        const ry = this.mouse.y * 2;
        const focused = rects.some(
          (r) => rx >= r.x && rx <= r.x + r.w && ry >= r.y && ry <= r.y + r.h
        );
        if (!focused && rects.length > 0) {
          this.focusDefaultGamepadButton(rects);
          // Dialogue choices need a deliberate second press, so A never
          // accidentally picks the first option before the player aims.
          if (!this.dialogue) {
            this.handleLeftClick({ x: this.mouse.x, y: this.mouse.y });
            this.notifyState();
          }
        } else {
          this.handleLeftClick({ x: this.mouse.x, y: this.mouse.y });
          this.notifyState();
        }
      } else {
        this.handleLeftClick({ x: this.mouse.x, y: this.mouse.y });
        this.notifyState();
      }
    }

    if (this.gamepadUiContext()) {
      // Directional / left-stick navigation between menu buttons.
      if (navDx !== 0 || navDy !== 0) {
        this.isTouchPointer = false;
        this.cursorIdle = 0;
        const changed = navDx !== prevNavDx || navDy !== prevNavDy;
        if (changed) {
          this.snapGamepadUiFocus(navDx, navDy);
          this.padUiRepeatDirX = navDx;
          this.padUiRepeatDirY = navDy;
          this.padUiRepeatTimer = 0.38;
        } else if (
          this.padUiRepeatDirX === navDx &&
          this.padUiRepeatDirY === navDy
        ) {
          this.padUiRepeatTimer -= dt;
          if (this.padUiRepeatTimer <= 0) {
            this.snapGamepadUiFocus(navDx, navDy);
            this.padUiRepeatTimer = 0.14;
          }
        }
      } else {
        this.padUiRepeatDirX = 0;
        this.padUiRepeatDirY = 0;
        this.padUiRepeatTimer = 0;
      }
      return;
    }

    this.padUiRepeatDirX = 0;
    this.padUiRepeatDirY = 0;
    this.padUiRepeatTimer = 0;

    // RT + left stick: jump the cursor to the nearest hotspot in that direction.
    if (rt && (stickQx !== 0 || stickQy !== 0)) {
      const stickDirChanged =
        stickQx !== prevStickX || stickQy !== prevStickY;
      if (stickDirChanged || justPressed(7)) {
        this.cursorIdle = 0;
        const ux = stickMag > 0 ? ax / stickMag : stickQx;
        const uy = stickMag > 0 ? ay / stickMag : stickQy;
        this.snapCursorToNearestHotspot(ux, uy);
      }
    }

    // Free cursor movement: D-pad only. The left stick only aims with RT.
    let moveX = 0;
    let moveY = 0;
    if (dpadDx !== 0 || dpadDy !== 0) {
      const len = Math.hypot(dpadDx, dpadDy) || 1;
      moveX = (dpadDx / len) * 110;
      moveY = (dpadDy / len) * 110;
    }
    if (moveX !== 0 || moveY !== 0) {
      this.cursorIdle = 0;
      this.isTouchPointer = false;
      this.mouse = {
        x: Math.max(0, Math.min(LW - 1, this.mouse.x + moveX * dt)),
        y: Math.max(0, Math.min(LH - 1, this.mouse.y + moveY * dt))
      };
      this.updateHoverText();
    }
  }

  /** True while the D-pad should move focus between buttons / items. */
  private gamepadUiContext(): boolean {
    if (this.quitConfirm || this.settingsOpen || this.inventoryOpen) return true;
    if (
      this.dialogue?.choices &&
      this.dialogue.choices.length > 0 &&
      this.dialogue.revealedChars >= this.dialogue.text.length
    ) {
      return true;
    }
    return (
      this.mode === 'title' ||
      this.mode === 'intro' ||
      this.mode === 'death' ||
      this.mode === 'victory'
    );
  }

  /** Enabled button rectangles that can receive gamepad focus right now. */
  private gamepadNavRects(): Rect[] {
    if (
      this.dialogue?.choices &&
      this.dialogue.choices.length > 0 &&
      this.dialogue.revealedChars >= this.dialogue.text.length &&
      this.dialogueChoiceButtons.length > 0
    ) {
      return this.dialogueChoiceButtons.map((c) => c.rect);
    }
    if (!this.gamepadUiContext()) return [];
    const rects = this.uiButtons.filter((b) => !b.disabled).map((b) => b.rect);
    if (this.inventoryOpen) {
      // The inventory item grid is hit-tested by coordinates, not drawBevelButton,
      // so add the occupied slots on the current page as focusable targets.
      const gridX = 96 + 36;
      const gridY = 66 + 72;
      const pageOffset = this.inventoryPage * 8;
      for (let slot = 0; slot < 8; slot++) {
        if (pageOffset + slot >= this.inventory.length) break;
        const col = slot % 4;
        const row = Math.floor(slot / 4);
        rects.push({
          x: gridX + col * 98,
          y: gridY + row * 56,
          w: 84,
          h: 48
        });
      }
    }
    return rects;
  }

  private moveCursorToUiRect(rect: Rect): void {
    this.mouse = {
      x: Math.max(0, Math.min(LW - 1, (rect.x + rect.w / 2) / 2)),
      y: Math.max(0, Math.min(LH - 1, (rect.y + rect.h / 2) / 2))
    };
    this.isTouchPointer = false;
    this.cursorIdle = 0;
    this.updateHoverText();
  }

  private focusDefaultGamepadButton(rects: Rect[]): void {
    if (rects.length === 0) return;
    let target = rects[0];
    if (this.settingsOpen) {
      // Prefer the first control inside the modal panel over its X / tab chrome.
      target = rects.find((r) => r.y >= 140 && r.y < 300) ?? rects[0];
    } else if (this.inventoryOpen) {
      // Start on the first carried item (48px-tall grid slot) when there is one.
      target = rects.find((r) => r.h === 48 && r.y >= 138) ?? rects[0];
    }
    this.moveCursorToUiRect(target);
  }

  /** Snap cursor focus to the nearest enabled button ahead in a direction. */
  private snapGamepadUiFocus(dirX: number, dirY: number): void {
    const rects = this.gamepadNavRects();
    if (rects.length === 0) return;
    const rx = this.mouse.x * 2;
    const ry = this.mouse.y * 2;
    const current = rects.find(
      (r) => rx >= r.x && rx <= r.x + r.w && ry >= r.y && ry <= r.y + r.h
    );
    const pool = current ? rects.filter((r) => r !== current) : rects;
    const len = Math.hypot(dirX, dirY) || 1;
    const ux = dirX / len;
    const uy = dirY / len;

    let best: Rect | null = null;
    let bestScore = Infinity;
    for (const rect of pool) {
      const cx = rect.x + rect.w / 2;
      const cy = rect.y + rect.h / 2;
      const vx = cx - rx;
      const vy = cy - ry;
      const along = vx * ux + vy * uy;
      if (along <= 2) continue;
      const across = Math.abs(vx * uy - vy * ux);
      const score = along + across * 1.75;
      if (score < bestScore) {
        bestScore = score;
        best = rect;
      }
    }

    if (!best) {
      if (!current) this.focusDefaultGamepadButton(rects);
      return;
    }
    this.moveCursorToUiRect(best);
  }

  /** B button: close the topmost overlay, or step back one screen. */
  private handleGamepadBack(): void {
    if (this.quitConfirm) {
      this.audio.playSfx('click');
      this.closeQuitPrompt();
      return;
    }

    if (this.mode === 'boot') {
      this.audio.fadeMusicTo(0, 0.24, true);
      this.finishBootScreens();
      return;
    }

    if (this.mode === 'intro') {
      void this.startNewGame(true);
      return;
    }

    if (this.mode === 'cutscene') {
      if (this.settingsOpen) {
        this.settingsOpen = false;
      } else if (this.dialogue) {
        this.closeDialogue();
      } else if (this.cutscene?.def.skippable !== false) {
        this.skipCutscene();
      }
      this.audio.playSfx('click');
      this.notifyState();
      return;
    }

    if (this.mode === 'death' || this.mode === 'victory') {
      if (this.settingsOpen) {
        this.settingsOpen = false;
        this.audio.playSfx('click');
        this.notifyState();
      }
      return;
    }

    if (this.mode !== 'playing') {
      if (this.settingsOpen) {
        this.settingsOpen = false;
        this.audio.playSfx('click');
        this.notifyState();
      }
      return;
    }

    if (this.settingsOpen) {
      this.settingsOpen = false;
    } else if (this.hintBook.isOpen) {
      this.hintBook.close(this.getHintBookCallbacks());
    } else if (this.dialogue) {
      this.closeDialogue();
    } else if (this.inventoryOpen) {
      this.inventoryOpen = false;
    } else {
      return;
    }
    this.audio.playSfx('click');
    this.notifyState();
  }

  /** Jump the cursor onto the nearest visible hotspot ahead in a D-pad direction. */
  private snapCursorToNearestHotspot(dirX: number, dirY: number): void {
    const scene = this.currentScene;
    if (!scene || this.settingsOpen || this.inventoryOpen || this.dialogue || this.quitConfirm) {
      return;
    }

    const len = Math.hypot(dirX, dirY) || 1;
    const ux = dirX / len;
    const uy = dirY / len;
    const cx = this.mouse.x;
    const cy = this.mouse.y;
    const current = this.getHotspotAt(this.mouse);

    let best: HotspotDef | null = null;
    let bestScore = Infinity;
    for (const hotspot of scene.hotspots) {
      if (!this.isHotspotVisible(hotspot) || hotspot === current) continue;
      const b = hotspot.bounds;
      const tx = b.x + b.w / 2;
      const ty = b.y + b.h / 2;
      const vx = tx - cx;
      const vy = ty - cy;
      const along = vx * ux + vy * uy;
      if (along <= 2) continue;
      const across = Math.abs(vx * uy - vy * ux);
      // Favor objects straight ahead, then closeness.
      const score = along + across * 1.75;
      if (score < bestScore) {
        bestScore = score;
        best = hotspot;
      }
    }

    if (!best) return;
    const b = best.bounds;
    this.mouse = {
      x: Math.max(0, Math.min(LW - 1, b.x + b.w / 2)),
      y: Math.max(0, Math.min(LH - 1, b.y + b.h / 2))
    };
    this.cursorIdle = 0;
    this.updateHoverText();
  }

  private isHotspotVisible(h: HotspotDef): boolean {
    if (h.visibleIfFlag && !this.flags[h.visibleIfFlag]) return false;
    if (h.hiddenIfFlag && this.flags[h.hiddenIfFlag]) return false;
    if (h.condition && !this.evalCondition(h.condition)) return false;
    return true;
  }

  /** Hit-test the player sprite (logical 320x200) for KQ6 self-interactions. */
  private isPointOnPlayer(pt: Point): boolean {
    const pl = this.player;
    const h = (this.manifest.player.baseHeight * pl.scale) / 2;
    const w = Math.max(12, h * 0.42);
    return (
      pt.x >= pl.x - w / 2 &&
      pt.x <= pl.x + w / 2 &&
      pt.y >= pl.y - h &&
      pt.y <= pl.y + 3
    );
  }

  private executePlayerVerb(verb: Verb): void {
    const p = this.manifest.player;
    if (verb === 'look') {
      if (p.onLook) this.runActions(p.onLook);
      else this.showNarratorLine(`It is ${p.name}, poised and ready for the quest ahead.`);
    } else if (verb === 'hand') {
      if (p.onHand) this.runActions(p.onHand);
      else this.showNarratorLine(`${p.name} straightens his attire.`);
    } else if (verb === 'talk') {
      if (p.onTalk) this.runActions(p.onTalk);
      else this.showNarratorLine(`Talking to oneself rarely solves a riddle.`);
    } else if (verb === 'flirt') {
      if (p.onFlirt) this.runActions(p.onFlirt);
      else this.showNarratorLine(`A quiet moment of self-admiration.`);
    } else if (verb === 'item' && this.selectedItemId) {
      const actions = p.onUseItem?.[this.selectedItemId];
      if (actions) {
        this.runActions(actions);
      } else {
        const item = this.manifest.items[this.selectedItemId];
        if (item?.onUse) {
          this.runActions(item.onUse);
        } else {
          this.showNarratorLine(
            `${p.name} sees no reason to use ${item?.name ?? 'that'} on himself right now.`
          );
        }
      }
    }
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
    if (
      this.mode !== 'playing' ||
      this.dialogue ||
      this.inventoryOpen ||
      this.settingsOpen ||
      this.hintBook.isOpen
    ) {
      this.hoverText = '';
      return;
    }
    if (this.topBarSlide > 0.5 && this.mouse.y < TOP_BAR_LH) {
      const rx = this.mouse.x * 2;
      if (rx >= RW - 54 && rx <= RW - 10) {
        this.hoverText = this.manifest.ui.verbLabels.settings ?? 'Settings';
        return;
      }
      if (this.manifest.hintBook && rx >= RW - 96 && rx <= RW - 56) {
        this.hoverText = 'Red-Lens Hint Book (?)';
        return;
      }
      const slots = this.topBarSlots();
      const idx = Math.floor((this.mouse.x - 5) / 25);
      const slot = slots[idx];
      if (slot === 'item') {
        const item = this.selectedItemId ? this.manifest.items[this.selectedItemId] : null;
        this.hoverText = item ? `Use ${item.name}` : 'No Item Equipped';
      } else if (slot) {
        this.hoverText = this.manifest.ui.verbLabels[slot] ?? '';
      } else {
        this.hoverText = '';
      }
      return;
    }
    const h = this.getHotspotAt(this.mouse);
    if (h) {
      this.hoverText = h.name;
    } else if (this.currentVerb !== 'walk' && this.isPointOnPlayer(this.mouse)) {
      this.hoverText = this.manifest.player.name;
    } else {
      this.hoverText = '';
    }
  }

  /** QUIT opens the manifest's quitPrompt (voice + Yes/No), styled like the options window. */
  private askQuit(): void {
    this.audio.playSfx('click');
    const prompt = this.manifest.quitPrompt;
    if (!prompt) {
      this.runActions([{ type: 'quitToTitle' }]);
      return;
    }
    if (this.mode !== 'playing' && this.mode !== 'cutscene') {
      this.runActions([{ type: 'quitToTitle' }]);
      return;
    }
    this.settingsOpen = false;
    this.quitConfirm = true;
    this.closeDialogue();
    if (prompt.audio && this.voiceActive()) {
      void this.audio.playVoiceLine(this.resolveGameUrl(prompt.audio));
    }
  }

  private closeQuitPrompt(): void {
    this.audio.stopVoiceLine();
    this.quitConfirm = false;
  }

  private confirmQuit(): void {
    this.closeQuitPrompt();
    const prompt = this.manifest.quitPrompt;
    this.runActions(prompt?.yesActions ?? [{ type: 'quitToTitle' }]);
  }

  private renderQuitModal(ctx: CanvasRenderingContext2D): void {
    const prompt = this.manifest.quitPrompt;
    if (!prompt) return;

    ctx.fillStyle = 'rgba(0, 0, 0, 0.62)';
    ctx.fillRect(0, 0, RW, RH);

    const w = 456;
    const h = 224;
    const x = Math.round((RW - w) / 2);
    const y = Math.round((RH - h) / 2);

    // Same stone-grey bevelled Sierra window as the options panel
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

    ctx.fillStyle = '#5c1f2c';
    ctx.fillRect(x + 6, y + 6, w - 12, 26);
    drawPixelText(ctx, 'QUIT TO MAIN MENU', x + 16, y + 12, 2, '#fce07a', '#2a0e14');

    // Recorded voice still playing? Show a small speaking pip next to the header.
    if (prompt.audio && this.audio.getVoiceLevel() > 0.01) {
      ctx.fillStyle = '#fce07a';
      ctx.fillRect(x + w - 22, y + 14, 3, 10);
    }

    const bodyX = x + 22;
    const bodyY = y + 46;
    const bodyW = w - 44;
    if (prompt.speaker) {
      drawPixelText(ctx, prompt.speaker.toUpperCase(), bodyX, bodyY, 1, '#8a1f2e');
    }
    ctx.font = '15px monospace';
    ctx.fillStyle = '#1c1c1c';
    const words = formatDisplayText(prompt.text).split(' ');
    let line = '';
    let cy = bodyY + (prompt.speaker ? 20 : 6);
    for (const word of words) {
      const test = line ? `${line} ${word}` : word;
      if (ctx.measureText(test).width > bodyW && line) {
        ctx.fillText(line, bodyX, cy);
        cy += 20;
        line = word;
      } else {
        line = test;
      }
    }
    if (line) ctx.fillText(line, bodyX, cy);

    const btnW = 132;
    const btnY = y + h - 42;
    this.drawBevelButton(
      ctx,
      { x: x + 44, y: btnY, w: btnW, h: 28 },
      prompt.yesLabel ?? this.uiLabel('yes', 'Yes'),
      false,
      () => this.confirmQuit()
    );
    this.drawBevelButton(
      ctx,
      { x: x + w - 44 - btnW, y: btnY, w: btnW, h: 28 },
      prompt.noLabel ?? this.uiLabel('no', 'No'),
      false,
      () => {
        this.audio.playSfx('click');
        this.closeQuitPrompt();
      }
    );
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
    // 0a. Quit confirmation: only its Yes / No buttons answer.
    if (this.quitConfirm) {
      this.checkUiButtonClick(pt);
      return;
    }

    // 0. Scripted cutscene: click advances narration, then skips ahead if allowed.
    if (this.mode === 'cutscene') {
      if (this.checkUiButtonClick(pt)) return;
      if (this.settingsOpen) {
        const rx = pt.x * 2;
        const ry = pt.y * 2;
        if (rx < 92 || rx > 548 || ry < 64 || ry > 356) {
          this.settingsOpen = false;
          this.audio.playSfx('click');
        }
        return;
      }
      if (this.dialogue) {
        this.closeDialogue();
        this.dialogueIdleTimer = 0;
        return;
      }
      if (this.cutscene?.def.skippable !== false) this.skipCutscene();
      return;
    }

    if (this.mode === 'boot') {
      this.skipBootScreen();
      return;
    }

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
      // A ready Yes/No (or any choice) answers on the first click, voice or not.
      if (d.choices && d.choices.length > 0 && d.revealedChars >= d.text.length) {
        const rx = pt.x * 2;
        const ry = pt.y * 2;
        for (const item of this.dialogueChoiceButtons) {
          const r = item.rect;
          if (rx >= r.x && rx <= r.x + r.w && ry >= r.y && ry <= r.y + r.h) {
            this.audio.playSfx('click');
            this.closeDialogue(item.choice);
            return;
          }
        }
        return;
      }
      if (d.revealedChars < d.text.length || d.isSpeaking) {
        this.stopDialogueVoice();
        d.revealedChars = d.text.length;
        d.isSpeaking = false;
        this.audio.playSfx('click');
        return;
      }
      this.closeDialogue();
      this.audio.playSfx('click');
      return;
    }

    // 2a. Red-Lens Hint Book overlay
    if (this.hintBook.isOpen) {
      const cb = this.getHintBookCallbacks();
      this.hintBook.handlePointerDown(pt, 0, false, cb);
      this.hintBook.handlePointerUp(0, cb);
      return;
    }

    // 2b. Modal Close-Up / Book / Map inset active
    if (this.inset.isOpen) {
      this.inset.handleClick(
        pt,
        this.currentVerb,
        this.selectedItemId,
        this.getInsetCallbacks()
      );
      return;
    }

    // 3. Inventory modal open (KQ6-style: LOOK, USE, POINT, TALK, SCROLL, OK + item combining)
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
        this.inventoryCombineId = null;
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
            this.inventoryCombineId = null;
            this.selectedItemId = itemId;
            this.currentVerb = 'item';
            this.inventoryOpen = false;
          } else if (this.inventoryVerb === 'look') {
            this.inventoryCombineId = null;
            if (item.onLook && item.onLook.length > 0) {
              this.inventoryOpen = false;
              this.runActions(item.onLook);
            } else {
              this.inventoryStatusText = `${item.name}: ${item.description}`;
            }
          } else if (this.inventoryVerb === 'use') {
            // KQ6 item-on-item combining: if another item is held for combine, try both orders
            if (this.inventoryCombineId && this.inventoryCombineId !== itemId) {
              const firstId = this.inventoryCombineId;
              const first = this.manifest.items[firstId];
              this.inventoryCombineId = null;
              const actions =
                item.onUseItem?.[firstId] ?? first?.onUseItem?.[itemId];
              if (actions && actions.length > 0) {
                this.inventoryOpen = false;
                this.runActions(actions);
              } else {
                this.inventoryStatusText = `Combining ${first?.name ?? firstId} with ${item.name} has no effect.`;
              }
            } else if (item.onUse) {
              this.inventoryCombineId = null;
              this.inventoryOpen = false;
              this.runActions(item.onUse);
            } else if (this.inventoryCombineId === itemId) {
              this.inventoryCombineId = null;
              this.inventoryStatusText = '';
            } else {
              this.inventoryCombineId = itemId;
              this.inventoryStatusText = `COMBINE ${item.name} WITH: Click another item in your bag (or POINT to use in the world).`;
            }
          } else if (this.inventoryVerb === 'talk') {
            this.inventoryCombineId = null;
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

    // 4. Top Bar clicks (Walk, Use, Eye, Talk, Flirt, <Item>, Inventory + Hint Book + Settings Gear)
    if (this.topBarSlide > 0.5 && pt.y < TOP_BAR_LH) {
      const rx = pt.x * 2;
      if (rx >= RW - 54 && rx <= RW - 10) {
        this.settingsOpen = true;
        this.modalTab = 'settings';
        this.audio.playSfx('click');
        return;
      }
      if (this.manifest.hintBook && rx >= RW - 96 && rx <= RW - 56) {
        this.toggleHintBook();
        return;
      }
      const idx = Math.floor((pt.x - 5) / 25);
      const slot = this.topBarSlots()[idx];
      if (!slot) return;
      if (slot === 'item') {
        if (this.selectedItemId) {
          this.setVerb('item');
        } else {
          this.openInventory();
          this.audio.playSfx('click');
          this.notifyState();
        }
      } else if (slot === 'bag') {
        this.openInventory();
        this.audio.playSfx('click');
        this.notifyState();
      } else {
        this.setVerb(slot);
      }
      return;
    }

    // 5. Scene interaction
    // Clicking the world always wins over a running script (classic interrupt).
    this.scripts.cancelAll();
    const hotspot = this.getHotspotAt(pt);
    if (!hotspot) {
      if (this.currentVerb !== 'walk' && this.isPointOnPlayer(pt)) {
        this.executePlayerVerb(this.currentVerb);
        return;
      }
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

      // Picking a ground object up: crouch down first (checks nested `if` branches too)
      const takesItem = this.actionsContain(hotspot.onHand, 'giveItem');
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

  private actionsContain(actions: ActionDef[] | undefined, type: ActionDef['type']): boolean {
    for (const a of actions ?? []) {
      if (a.type === type) return true;
      if (a.type === 'if') {
        if (this.actionsContain(a.then, type) || this.actionsContain(a.else, type)) return true;
      } else if (a.type === 'parallel') {
        if (this.actionsContain(a.actions, type)) return true;
      } else if (a.type === 'cycle' || a.type === 'random') {
        if (a.choices.some((c) => this.actionsContain(c, type))) return true;
      }
    }
    return false;
  }

  private showNarratorLine(text: string, audioPath?: string): void {
    const displayText = formatDisplayText(text);
    const useVoice = this.voiceActive();
    const audioUrl = audioPath ? this.resolveGameUrl(audioPath) : undefined;
    this.state.recordDialogue('Narrator', displayText, this.currentScene?.name ?? 'Story');
    // Without a recorded clip the line is simply read as text — the engine never
    // substitutes synth babble for a voice the game was supposed to have.
    const usingClip = Boolean(audioUrl) && useVoice;
    this.dialogue = {
      speaker: 'Narrator',
      portrait: undefined,
      text: displayText,
      revealedChars: usingClip ? 0 : displayText.length,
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
        } else if (a.type === 'parallel') {
          walk(a.actions);
        } else if (a.type === 'cycle' || a.type === 'random') {
          for (const branch of a.choices) walk(branch);
        } else if (a.type === 'cutscene') {
          for (const st of a.cutscene.steps) {
            if (st.say?.audio) urls.add(this.resolveGameUrl(st.say.audio));
            walk(st.actions);
          }
        }
      }
    };
    walk(def.onFirstEnter);
    walk(def.onEnter);
    walk(def.onRestore);
    for (const tr of def.triggers ?? []) walk(tr.onEnter);
    for (const h of def.hotspots) {
      walk(h.onLook);
      walk(h.onHand);
      walk(h.onTalk);
      walk(h.onFlirt);
      walk(h.onWalk);
      for (const topic of h.topics ?? []) walk(topic.actions);
      for (const actions of Object.values(h.onUseItem ?? {})) walk(actions);
    }
    return Array.from(urls);
  }

  private executeHotspotVerb(hotspot: HotspotDef, verb: Verb): void {
    const msgs = this.manifest.ui.defaultMessages;
    const voice = this.manifest.ui.defaultVoice;

    // A person with topics holds a conversation, not a single flat reply.
    if (verb === 'talk' && hotspot.topics && hotspot.topics.length > 0) {
      const ctx = this.scripts.begin();
      void this.runConversation(hotspot, ctx);
      return;
    }

    const fmt = (tpl: string, item?: ItemDef) =>
      tpl
        .replace('{name}', hotspot.name)
        .replace('{item}', item?.name ?? 'that');

    if (verb === 'look') {
      if (hotspot.onLook) this.runActions(hotspot.onLook);
      else this.showNarratorLine(this.fallbackReply('look', fmt(msgs.look)), voice?.look);
    } else if (verb === 'hand') {
      if (hotspot.onHand) this.runActions(hotspot.onHand);
      else this.showNarratorLine(this.fallbackReply('hand', fmt(msgs.hand)), voice?.hand);
    } else if (verb === 'talk') {
      if (hotspot.onTalk) this.runActions(hotspot.onTalk);
      else this.showNarratorLine(this.fallbackReply('talk', fmt(msgs.talk)), voice?.talk);
    } else if (verb === 'flirt') {
      if (hotspot.onFlirt) this.runActions(hotspot.onFlirt);
      else this.showNarratorLine(this.fallbackReply('flirt', fmt(msgs.flirt)), voice?.flirt);
    } else if (verb === 'item' && this.selectedItemId) {
      const actions = hotspot.onUseItem?.[this.selectedItemId];
      if (actions) {
        this.runActions(actions);
      } else {
        const item = this.manifest.items[this.selectedItemId];
        this.showNarratorLine(this.fallbackReply('useItem', fmt(msgs.useItem, item)), voice?.useItem);
      }
    }
  }

  /**
   * A room's own shrug before the game-wide default, rotating on repeat so a scene
   * can have a voice of its own ("The reeds have nothing to say.").
   */
  private fallbackReply(
    kind: 'look' | 'hand' | 'talk' | 'flirt' | 'useItem',
    fallback: string
  ): string {
    const pool = this.currentScene?.verbFallbacks?.[kind] ?? [];
    if (pool.length === 0) return fallback;
    const turn = this.fallbackTurns[kind] ?? 0;
    this.fallbackTurns[kind] = turn + 1;
    return pool[turn % pool.length];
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
    this.cursorIdle += dt;
    this.pollGamepad(dt);
    this.scripts.tick(dt);

    if (this.toastTimer > 0) {
      this.toastTimer = Math.max(0, this.toastTimer - dt);
    }
    if (this.shakeTimer > 0) {
      this.shakeTimer = Math.max(0, this.shakeTimer - dt);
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

    this.audio.tick(dt);

    if (this.mode === 'boot') {
      this.updateBootScreens(dt);
      return;
    }
    if (this.mode === 'death') {
      this.deathAnim += dt;
      return;
    }
    if (this.mode === 'victory') {
      this.victoryAnim += dt;
      return;
    }
    if (this.mode === 'cutscene') {
      this.updateCutscene(dt);
      // Narration in a cutscene advances on its own timing, never by a click.
      if (this.dialogue && this.dialogue.cutsceneAutoAfter !== undefined) {
        this.dialogueIdleTimer += dt;
        const d = this.dialogue;
        const finished = d.usingClip
          ? !d.isSpeaking
          : d.revealedChars >= d.text.length;
        if (finished && this.dialogueIdleTimer >= (d.cutsceneAutoAfter ?? 0)) {
          this.closeDialogue();
          this.dialogueIdleTimer = 0;
        }
      }
      return;
    }

    if (this.mode !== 'playing' || !this.currentMaps) return;

    if (this.hintBook.isOpen) {
      this.hintBook.update(dt, this.getHintBookCallbacks());
      this.topBarSlide += (0 - this.topBarSlide) * Math.min(1, dt * 12);
      return;
    }

    // Auto-hiding top bar (KQ6-style: hidden until mouse moves near top)
    // The bar stays out of the way while a talking head or Hint Book is on screen
    // Touch devices have no hover, so the bar is permanently pinned there.
    const wantTopBar =
      !this.hintBook.isOpen &&
      (this.isTouchPointer ||
        (!this.dialogue &&
          (!this.settings.autoHideTopBar ||
            this.inventoryOpen ||
            this.settingsOpen ||
            this.mouse.y < 14 ||
            (this.topBarSlide > 0.05 && this.mouse.y < TOP_BAR_LH + 4))));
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

    // Advance living scene entity states and smooth in-room movement tweens
    for (const rt of this.runtimeEntities.values()) {
      rt.stateTime += dt;
      if (rt.tween) {
        rt.tween.t = Math.min(rt.tween.dur, rt.tween.t + dt);
        const k = rt.tween.dur > 0 ? rt.tween.t / rt.tween.dur : 1;
        const ease = k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2;
        rt.x = rt.tween.fromX + (rt.tween.toX - rt.tween.fromX) * ease;
        rt.y = rt.tween.fromY + (rt.tween.toY - rt.tween.fromY) * ease;
        rt.sortY = rt.tween.fromSortY + (rt.tween.toSortY - rt.tween.fromSortY) * ease;
        if (rt.tween.t >= rt.tween.dur) {
          const done = rt.tween.done;
          rt.tween = undefined;
          done?.();
        }
      }
    }

    // A delivered recorded line closes itself smoothly (KQ6 CD pacing: back-and-forth
    // voiced lines flow naturally when autoAdvanceVoice is enabled; click still skips)
    const allowAutoAdvance =
      this.dialogue &&
      !this.dialogue.isSpeaking &&
      this.dialogue.usingClip &&
      (this.dialogue.autoAdvance ??
        (!this.dialogue.awaited || (this.settings.autoAdvanceVoice !== false)));
    if (allowAutoAdvance && this.dialogue) {
      const hasChoices = (this.dialogue.choices?.length ?? 0) > 0;
      if (hasChoices) {
        this.dialogueIdleTimer = 0;
      } else {
        this.dialogueIdleTimer += dt;
        const wait = this.dialogueTextVisible ? 1.8 : 0.35;
        if (this.dialogueIdleTimer >= wait) {
          this.closeDialogue();
          this.dialogueIdleTimer = 0;
        }
      }
    } else {
      this.dialogueIdleTimer = 0;
    }

    const pl = this.player;
    const targetScale = this.currentMaps.getScaleAt(pl.x, pl.y);
    pl.scale += (targetScale - pl.scale) * Math.min(1, dt * 8);

    // Named one-shot/looping player animation (`playAnim`)
    if (pl.anim) {
      pl.anim.timer += dt;
      const stepDur = 1 / Math.max(1, pl.anim.fps);
      if (pl.anim.timer >= stepDur) {
        pl.anim.timer -= stepDur;
        pl.anim.frame++;
        if (pl.anim.frame >= pl.anim.frames.length) {
          if (pl.anim.loop) {
            pl.anim.frame = 0;
          } else {
            const done = pl.anim.done;
            pl.anim = null;
            done?.();
          }
        }
      }
    }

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

    const baseWalkSpeed = this.manifest.player.speed;
    const depthSpeedMult =
      this.currentScene?.walkSpeedScaleByDepth === false
        ? 1.0
        : Math.max(0.45, Math.min(1.12, pl.scale));
    const walkSpeed = baseWalkSpeed * depthSpeedMult;
    const frameInterval = this.manifest.player.walkFps
      ? 1 / Math.max(1, this.manifest.player.walkFps)
      : this.manifest.player.frameInterval;
    const has4Way = Boolean(
      this.manifest.player.walkUpSprites?.length ||
        this.manifest.player.walkDownSprites?.length
    );
    const activeWalkSprites = this.getWalkSpritesForFacing(pl.facing);
    const numFrames = Math.max(1, activeWalkSprites.length);

    // Movement is click-driven only: no keyboard walking.
    if (
      !this.dialogue &&
      !this.inventoryOpen &&
      !this.settingsOpen &&
      !this.inset.isOpen &&
      !this.hintBook.isOpen &&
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

      if (has4Way && Math.abs(dy) > Math.abs(dx) * 1.15 && Math.abs(dy) > 0.5) {
        pl.facing = dy < 0 ? 'up' : 'down';
      } else if (Math.abs(dx) > 0.5) {
        pl.facing = dx >= 0 ? 'right' : 'left';
      }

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
          if (
            this.manifest.player.footstepSound &&
            (pl.walkFrame === 0 || pl.walkFrame === Math.floor(numFrames / 2))
          ) {
            this.audio.playSfx(
              this.manifest.player.footstepSound,
              0.28 * Math.max(0.4, pl.scale)
            );
          }
        }
      }

      this.checkTriggers();
    }
  }

  private getWalkSpritesForFacing(facing: Facing): string[] {
    const p = this.manifest.player;
    if (facing === 'up' && p.walkUpSprites && p.walkUpSprites.length > 0) {
      return p.walkUpSprites;
    }
    if (facing === 'down' && p.walkDownSprites && p.walkDownSprites.length > 0) {
      return p.walkDownSprites;
    }
    return p.walkSprites;
  }

  private getIdleSpriteForFacing(facing: Facing): string {
    const p = this.manifest.player;
    if (facing === 'up' && p.idleUpSprite) return p.idleUpSprite;
    if (facing === 'down' && p.idleDownSprite) return p.idleDownSprite;
    return p.idleSprite;
  }

  private pointInTrigger(
    x: number,
    y: number,
    tr: { bounds: Rect; edge?: 'left' | 'right' | 'top' | 'bottom' }
  ): boolean {
    if (tr.edge === 'left' && x <= 8) return true;
    if (tr.edge === 'right' && x >= LW - 8) return true;
    if (tr.edge === 'top' && y <= TOP_BAR_LH + 6) return true;
    if (tr.edge === 'bottom' && y >= LH - 6) return true;
    const b = tr.bounds;
    return x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h;
  }

  private checkTriggers(): void {
    const scene = this.currentScene;
    if (!scene || !scene.triggers || scene.triggers.length === 0) return;
    if (
      this.dialogue ||
      this.inset.isOpen ||
      this.hintBook.isOpen ||
      this.inventoryOpen ||
      this.settingsOpen
    )
      return;
    const px = this.player.x;
    const py = this.player.y;
    for (const tr of scene.triggers) {
      const inside = this.pointInTrigger(px, py, tr);
      if (!inside) {
        this.activeTriggerIds.delete(tr.id);
        continue;
      }
      if (this.activeTriggerIds.has(tr.id)) continue;
      const onceKey = `trigger_${scene.id}_${tr.id}`;
      if (tr.once && this.flags[onceKey]) continue;
      if (!this.evalCondition(tr.condition)) continue;
      this.activeTriggerIds.add(tr.id);
      if (tr.once) this.flags[onceKey] = true;
      this.pathQueue = [];
      this.player.walking = false;
      this.player.pendingAction = undefined;
      this.runActions(tr.onEnter);
      return;
    }
  }

  // --- Scripted cutscenes (death plays, endings, multi-character vignettes) ---

  private static easeCurve(ease: CutsceneEase, p: number): number {
    const c = Math.max(0, Math.min(1, p));
    if (ease === 'in') return c * c * c;
    if (ease === 'out') return 1 - Math.pow(1 - c, 3);
    if (ease === 'inOut') return c < 0.5 ? 4 * c * c * c : 1 - Math.pow(-2 * c + 2, 3) / 2;
    return c;
  }

  /** Arc-length lookup along an authored lane, so walking speed stays even. */
  private static lanePoint(lane: Point[], length: number, p: number): Point {
    if (lane.length === 0) return { x: 0, y: 0 };
    if (lane.length === 1) return lane[0];
    const target = length * Math.max(0, Math.min(1, p));
    let walked = 0;
    for (let i = 1; i < lane.length; i++) {
      const a = lane[i - 1];
      const b = lane[i];
      const seg = Math.hypot(b.x - a.x, b.y - a.y);
      if (walked + seg >= target) {
        const k = seg === 0 ? 0 : (target - walked) / seg;
        return { x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k };
      }
      walked += seg;
    }
    return lane[lane.length - 1];
  }

  private makeCutsceneActor(def: CutsceneActorDef): CutsceneActor {
    const isPlayer = def.spriteId === 'player';
    const pDef = this.manifest.player;
    return {
      def,
      x: def.x,
      y: def.y,
      height: def.height,
      alpha: def.alpha ?? 1,
      facing: def.facing ?? 'right',
      spriteId: isPlayer ? pDef.idleSprite : def.spriteId,
      poseSprite: undefined,
      walkSprites: def.walkSprites ?? (isPlayer ? pDef.walkSprites : undefined),
      walking: false,
      walkFrame: 0,
      walkTimer: 0,
      visible: !def.hidden
    };
  }

  private async startCutscene(def: CutsceneDef): Promise<void> {
    this.closeDialogue();
    this.inventoryOpen = false;
    this.settingsOpen = false;
    this.pathQueue = [];
    this.player.walking = false;
    this.player.pendingAction = undefined;

    const actors = new Map<string, CutsceneActor>();
    for (const a of def.actors ?? []) actors.set(a.id, this.makeCutsceneActor(a));

    let lastAt = 0;
    for (const step of def.steps) if (step.at > lastAt) lastAt = step.at;

    const state: CutsceneState = {
      def,
      t: 0,
      ready: false,
      actors,
      nextStep: 0,
      scene: null,
      maps: null,
      backdrop: null,
      endTime: lastAt,
      holder: 0,
      fade: 0,
      fadeTarget: 0,
      fadeSpeed: 0,
      flash: 0,
      flashDuration: 0,
      flashColor: 'rgba(255,255,255,0.8)',
      camX: 0,
      camY: 0,
      camZoom: 1,
      camTargetX: 0,
      camTargetY: 0,
      camTargetZoom: 1,
      camDuration: 0,
      camElapsed: 0
    };
    this.cutscene = state;
    this.mode = 'cutscene';

    try {
      if (def.background) {
        state.backdrop = await loadBackdropCanvas(this.resolveGameUrl(def.background));
      } else {
        const sceneId = def.sceneId ?? this.currentScene?.id;
        if (sceneId) {
          const { def: sceneDef, maps } = await this.ensureSceneLoaded(sceneId);
          state.scene = sceneDef;
          state.maps = maps;
        }
      }
    } catch {
      // A missing backdrop should not strand the player: fall through to black.
    }
    state.ready = true;
  }

  private applyCutsceneEffect(effect: CutsceneEffectDef): void {
    const cs = this.cutscene;
    if (!cs) return;
    switch (effect.type) {
      case 'fade': {
        const duration = Math.max(0.01, effect.duration ?? 0.6);
        cs.fadeTarget = effect.direction === 'out' ? 1 : 0;
        cs.fadeSpeed = 1 / duration;
        break;
      }
      case 'flash':
        cs.flash = 1;
        cs.flashDuration = Math.max(0.05, effect.duration ?? 0.35);
        cs.flashColor = effect.color ?? 'rgba(255,255,255,0.8)';
        break;
      case 'shake':
        this.triggerShake(effect.intensity ?? 4, effect.duration ?? 0.5);
        break;
      case 'camera':
        cs.camTargetX = effect.x ?? cs.camTargetX;
        cs.camTargetY = effect.y ?? cs.camTargetY;
        cs.camTargetZoom = effect.zoom ?? cs.camTargetZoom;
        cs.camDuration = Math.max(0.01, effect.duration ?? 1);
        cs.camElapsed = 0;
        break;
      case 'sound':
        this.audio.playSfx(effect.sound);
        break;
      case 'music':
        if (effect.stop) {
          this.audio.stopMusic();
        } else if (effect.musicId) {
          this.audio.playMusic(effect.musicId, 0.5);
        } else if (effect.sceneId && this.sceneDefs.has(effect.sceneId)) {
          const sceneDef = this.sceneDefs.get(effect.sceneId)!;
          this.audio.playSceneMusic(effect.sceneId, sceneDef.musicId, sceneDef.musicSynth);
        }
        break;
    }
  }

  private runCutsceneStep(step: CutsceneStepDef): void {
    const cs = this.cutscene;
    if (!cs) return;
    for (const effect of step.effects ?? []) this.applyCutsceneEffect(effect);

    for (const tw of step.tween ?? []) {
      const actor = cs.actors.get(tw.actor);
      if (!actor) continue;
      if (tw.spriteId) {
        actor.spriteId = tw.spriteId;
        actor.poseSprite = tw.spriteId === 'player' ? undefined : tw.spriteId;
      }
      if (tw.facing) actor.facing = tw.facing;
      const fromX = actor.x;
      const fromY = actor.y;
      const fromHeight = actor.height;
      const fromAlpha = actor.alpha;
      let toX = tw.x ?? actor.x;
      let toY = tw.y ?? actor.y;
      const toHeight = tw.height ?? actor.height;
      const toAlpha = tw.alpha ?? actor.alpha;
      let lane = tw.lane;
      if (lane && lane.length > 0) {
        const start = lane[0];
        toX = start.x;
        toY = start.y;
      }
      let laneLen = 0;
      if (lane) {
        for (let i = 1; i < lane.length; i++) {
          laneLen += Math.hypot(lane[i].x - lane[i - 1].x, lane[i].y - lane[i - 1].y);
        }
      }
      const duration = tw.duration ?? 0;
      actor.visible = true;
      if (duration <= 0) {
        actor.x = toX;
        actor.y = toY;
        actor.height = toHeight;
        actor.alpha = toAlpha;
        actor.walking = false;
        if (tw.hideAtEnd) actor.visible = false;
        continue;
      }
      if (lane) {
        actor.x = lane[0].x;
        actor.y = lane[0].y;
        actor.height = fromHeight;
      }
      actor.tween = {
        t0: cs.t,
        dur: duration,
        ease: tw.ease ?? 'inOut',
        fromX,
        fromY,
        fromHeight,
        fromAlpha,
        toX,
        toY,
        toHeight,
        toAlpha,
        lane,
        laneLen,
        hideAtEnd: tw.hideAtEnd
      };
      actor.walking = Boolean(actor.walkSprites && actor.walkSprites.length > 0);
    }

    if (step.say) {
      const line = step.say;
      const isPlayerSpeaker =
        line.speaker &&
        line.speaker.toLowerCase() === this.manifest.player.name.toLowerCase();
      const portrait =
        line.portrait ??
        (isPlayerSpeaker ? this.manifest.player.portraitSprite : this.cutscenePortrait(line.speaker));
      const audioUrl = line.audio ? this.resolveGameUrl(line.audio) : undefined;
      const useVoice = this.voiceActive();
      const usingClip = Boolean(audioUrl) && useVoice;
      const voiceDuration = audioUrl ? this.audio.getVoiceDuration(audioUrl) ?? 0 : 0;
      const displayText = formatDisplayText(line.text);
      this.dialogue = {
        speaker: line.speaker,
        portrait,
        text: displayText,
        revealedChars: usingClip ? 0 : displayText.length,
        voiceTimer: 0,
        isSpeaking: usingClip,
        audioUrl,
        usingClip,
        voiceDuration,
        mouthFrame: 0,
        mouthHold: 0,
        cutsceneAutoAfter:
          (usingClip ? voiceDuration : Math.min(9, displayText.length / 15)) + 1.1
      };
      if (audioUrl && useVoice) this.startDialogueVoice(this.dialogue);
    }

    if (step.actions && step.actions.length > 0) {
      this.runActions(step.actions);
    }
  }

  /** Resolve a speaker's talking-head portrait from the cutscene cast. */
  /** The sprite an actor rests in when no tween or pose is driving it. */
  private cutsceneBaseSprite(actor: CutsceneActor): string {
    return actor.def.spriteId === 'player'
      ? this.manifest.player.idleSprite
      : actor.def.spriteId;
  }

  private cutscenePortrait(speaker?: string): string | undefined {
    if (!speaker || !this.cutscene) return undefined;
    const wanted = speaker.toLowerCase();
    for (const actor of this.cutscene.actors.values()) {
      const name = actor.def.id.toLowerCase();
      if (name === wanted) return actor.def.portrait ?? actor.def.spriteId;
    }
    return undefined;
  }

  private updateCutscene(dt: number): void {
    const cs = this.cutscene;
    if (!cs) return;
    if (!cs.ready) return;
    // Options / save screens pause the performance.
    if (this.settingsOpen) return;
    cs.t += dt;

    // Fire every step whose time has come, in authored order.
    const steps = cs.def.steps;
    while (cs.nextStep < steps.length && steps[cs.nextStep].at <= cs.t) {
      this.runCutsceneStep(steps[cs.nextStep]);
      cs.nextStep++;
    }

    // Actor tweens (movement, fades, pose swaps along authored lanes)
    for (const actor of cs.actors.values()) {
      const tw = actor.tween;
      if (tw) {
        const raw = (cs.t - tw.t0) / tw.dur;
        const p = EmakiEngine.easeCurve(tw.ease, raw);
        if (tw.lane && tw.lane.length > 0) {
          const pt = EmakiEngine.lanePoint(tw.lane, tw.laneLen, p);
          actor.x = pt.x;
          actor.y = pt.y;
        } else {
          actor.x = tw.fromX + (tw.toX - tw.fromX) * p;
          actor.y = tw.fromY + (tw.toY - tw.fromY) * p;
        }
        actor.height = tw.fromHeight + (tw.toHeight - tw.fromHeight) * p;
        actor.alpha = tw.fromAlpha + (tw.toAlpha - tw.fromAlpha) * p;
        if (raw >= 1) {
          actor.walking = false;
          actor.tween = undefined;
          if (tw.hideAtEnd) actor.visible = false;
          // Back to the actor's resting pose unless a scripted pose is locked in.
          if (!actor.poseSprite) actor.spriteId = this.cutsceneBaseSprite(actor);
        }
      }
      if (actor.walking && actor.walkSprites && actor.walkSprites.length > 0) {
        actor.walkTimer += dt;
        const interval = 1 / Math.max(1, actor.def.walkFps ?? 7);
        if (actor.walkTimer >= interval) {
          actor.walkTimer -= interval;
          actor.walkFrame = (actor.walkFrame + 1) % actor.walkSprites.length;
        }
        actor.spriteId = actor.walkSprites[actor.walkFrame];
      }
    }

    // Effects: fade, flash, camera
    if (cs.fade !== cs.fadeTarget) {
      const step = cs.fadeSpeed * dt;
      cs.fade = cs.fadeTarget > cs.fade ? Math.min(cs.fadeTarget, cs.fade + step) : Math.max(cs.fadeTarget, cs.fade - step);
    }
    if (cs.flash > 0) cs.flash = Math.max(0, cs.flash - dt / cs.flashDuration);
    if (cs.camDuration > 0) {
      cs.camElapsed = Math.min(cs.camDuration, cs.camElapsed + dt);
      const p = EmakiEngine.easeCurve('inOut', cs.camElapsed / cs.camDuration);
      const prevX = cs.camX;
      const prevY = cs.camY;
      const prevZoom = cs.camZoom;
      cs.camX = prevX + (cs.camTargetX - prevX) * Math.min(1, p * 0.18 + dt * 2.4);
      cs.camY = prevY + (cs.camTargetY - prevY) * Math.min(1, p * 0.18 + dt * 2.4);
      cs.camZoom = prevZoom + (cs.camTargetZoom - prevZoom) * Math.min(1, p * 0.18 + dt * 2.4);
    }

    if (cs.nextStep >= steps.length && cs.t >= cs.endTime) {
      cs.holder += dt;
      if (cs.holder >= (cs.def.hold ?? 0.8)) this.finishCutscene();
    }
  }

  private finishCutscene(): void {
    const cs = this.cutscene;
    if (!cs) return;

    // Freeze the final frame into the world buffer so the death/victory plaque
    // still has a painted backdrop to zoom into.
    this.composeCutsceneFrame(this.worldCtx, cs);
    this.cutscene = null;
    const cutsceneDone = this.cutsceneResolve;
    this.cutsceneResolve = undefined;
    cutsceneDone?.();

    const then = cs.def.then;
    if (then.type === 'die') {
      this.deathData = {
        title: then.title ?? 'YOU HAVE DIED',
        message: then.message,
        portrait: then.portrait ?? this.manifest.player.portraitSprite
      };
      this.deathAnim = 0;
      this.mode = 'death';
      if (then.sound) this.audio.playSfx(then.sound);
      else this.audio.playDeathFanfare();
      return;
    }
    if (then.type === 'victory') {
      this.victoryData = {
        title: then.title,
        subtitle: then.subtitle,
        lines: then.lines,
        showRose: then.showRose ?? false,
        crest: then.crest
      };
      this.victoryAnim = 0;
      this.mode = 'victory';
      this.audio.playSfx('score');
      this.saves.saveAutosave(this.createSaveSnapshot());
      return;
    }
    this.mode = 'playing';
  }

  /** A click (or Escape) fast-forwards a skippable cutscene to its ending. */
  private skipCutscene(): void {
    const cs = this.cutscene;
    if (!cs) return;
    const steps = cs.def.steps;
    while (cs.nextStep < steps.length) {
      this.runCutsceneStep(steps[cs.nextStep]);
      cs.nextStep++;
    }
    for (const actor of cs.actors.values()) {
      if (actor.tween) {
        if (actor.tween.lane) {
          const end = actor.tween.lane[actor.tween.lane.length - 1];
          actor.x = end.x;
          actor.y = end.y;
        } else {
          actor.x = actor.tween.toX;
          actor.y = actor.tween.toY;
        }
        actor.height = actor.tween.toHeight;
        actor.alpha = actor.tween.toAlpha;
        if (actor.tween.hideAtEnd) actor.visible = false;
        actor.tween = undefined;
        actor.walking = false;
      }
    }
    cs.t = Math.max(cs.t, cs.endTime);
    cs.holder = 0;
    this.closeDialogue();
  }

  private renderCutscene(ctx: CanvasRenderingContext2D): void {
    this.composeCutsceneFrame(ctx, this.cutscene);
    const cs = this.cutscene;
    if (!cs) return;

    // Cinema bars
    const bars = cs.def.letterbox !== false ? 26 : 0;
    if (bars > 0) {
      ctx.fillStyle = '#07070b';
      ctx.fillRect(0, 0, RW, bars);
      ctx.fillRect(0, RH - bars, RW, bars);
    }

    if (cs.fade > 0) {
      ctx.fillStyle = `rgba(0,0,0,${cs.fade.toFixed(3)})`;
      ctx.fillRect(0, 0, RW, RH);
    }
    if (cs.flash > 0) {
      ctx.save();
      ctx.globalAlpha = cs.flash;
      ctx.fillStyle = cs.flashColor;
      ctx.fillRect(0, 0, RW, RH);
      ctx.restore();
    }

    if (this.dialogue) this.renderCutsceneCaption(ctx, bars);
    if (this.settingsOpen) this.renderSettingsModal(ctx);
    this.renderCursor(ctx, 'arrow');
  }

  /**
   * King's Quest VI-style cutscene narration: the talking head does the acting, and
   * the words sit in a slim subtitle strip so the staged scene stays visible.
   */
  private renderCutsceneCaption(ctx: CanvasRenderingContext2D, bars: number): void {
    const d = this.dialogue;
    if (!d) return;

    if (this.settings.talkingHeads && d.portrait) {
      this.renderTalkingHead(ctx, d, false);
    }
    if (!this.dialogueTextVisible) return;

    const visible = d.text.slice(0, Math.floor(d.revealedChars)) || d.text.slice(0, 1);
    const padX = 44;
    const maxW = RW - padX * 2;
    const speaker = d.speaker ? d.speaker.toUpperCase() : '';

    ctx.font = 'bold 13px monospace';
    const speakerW = speaker ? ctx.measureText(speaker).width : 0;
    const prefixW = speakerW ? speakerW + 18 : 0;

    // Wrap the line, leaving room for the speaker plaque on the first line only
    const lines: string[] = [];
    let line = '';
    for (const word of visible.split(' ')) {
      const limit = lines.length === 0 ? maxW - prefixW : maxW;
      const test = line ? `${line} ${word}` : word;
      if (ctx.measureText(test).width > limit && line) {
        lines.push(line);
        line = word;
        if (lines.length === 2) break;
      } else {
        line = test;
      }
    }
    if (line) lines.push(line);

    const shown = lines.slice(0, 3);
    const lineH = 18;
    const stripH = 12 + shown.length * lineH;
    const stripY = RH - bars - stripH - 6;

    ctx.fillStyle = 'rgba(6, 8, 16, 0.78)';
    ctx.fillRect(padX - 14, stripY, RW - (padX - 14) * 2, stripH);
    ctx.fillStyle = 'rgba(232, 196, 84, 0.5)';
    ctx.fillRect(padX - 14, stripY, RW - (padX - 14) * 2, 1);

    let y = stripY + 14;
    if (speaker) {
      ctx.font = 'bold 13px monospace';
      ctx.fillStyle = '#fce07a';
      ctx.fillText(speaker, padX, y + 2);
    }
    ctx.font = '14px monospace';
    ctx.fillStyle = '#ece6d6';
    for (let i = 0; i < shown.length; i++) {
      const x = i === 0 && speaker ? padX + prefixW : padX;
      ctx.fillText(shown[i], x, y + 2);
      y += lineH;
    }
  }

  /** Compose (backdrop + cast) exactly as it appears on screen, without overlays. */
  private composeCutsceneFrame(
    ctx: CanvasRenderingContext2D,
    cs: CutsceneState | null
  ): void {
    if (!cs) return;
    if (!cs.ready) {
      ctx.fillStyle = '#07070b';
      ctx.fillRect(0, 0, RW, RH);
      return;
    }

    // Keep the camera inside the painted frame: at zoom z only ±RW*(z-1)/2z is safe.
    const zoom = Math.max(1, cs.camZoom);
    const maxPanX = (RW * (zoom - 1)) / (2 * zoom);
    const maxPanY = (RH * (zoom - 1)) / (2 * zoom);
    const camX = Math.max(-maxPanX, Math.min(maxPanX, cs.camX));
    const camY = Math.max(-maxPanY, Math.min(maxPanY, cs.camY));

    ctx.save();
    ctx.translate(RW / 2, RH / 2);
    ctx.scale(zoom, zoom);
    ctx.translate(-(RW / 2 + camX), -(RH / 2 + camY));

    if (cs.backdrop) {
      ctx.drawImage(cs.backdrop, 0, 0, RW, RH);
      const keyed = this.cutsceneActorDraws(cs.actors, cs.maps).map((item, idx) => ({ item, idx }));
      keyed.sort((a, b) => a.item.sortY - b.item.sortY || a.idx - b.idx);
      for (const entry of keyed) entry.item.draw(ctx);
    } else if (cs.scene && cs.maps?.ready) {
      this.drawWorldInto(ctx, cs.scene, cs.maps, cs.actors);
    } else {
      ctx.fillStyle = '#07070b';
      ctx.fillRect(0, 0, RW, RH);
    }
    ctx.restore();
  }

  // --- Rendering ---

  private render(): void {
    const ctx = this.ctx;
    this.uiButtons = [];
    ctx.clearRect(0, 0, RW, RH);

    // Hold a black screen until the startup plates (or the menu) are loaded,
    // so the first thing a player sees is never a half-painted frame.
    if (!this.assetsReady) {
      ctx.fillStyle = '#000000';
      ctx.fillRect(0, 0, RW, RH);
      this.renderCursor(ctx, 'arrow');
      return;
    }

    if (this.mode === 'title') {
      this.renderTitleScreen(ctx);
      if (this.settingsOpen) {
        this.renderSettingsModal(ctx);
      }
      if (this.quitConfirm) {
        this.renderQuitModal(ctx);
      }
      this.renderCursor(ctx, 'arrow');
      return;
    }

    if (this.mode === 'boot') {
      this.renderBootScreen(ctx);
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
      if (this.quitConfirm) {
        this.renderQuitModal(ctx);
      }
      this.renderCursor(ctx, 'arrow');
      return;
    }

    if (this.mode === 'cutscene') {
      this.renderCutscene(ctx);
      if (this.quitConfirm) this.renderQuitModal(ctx);
      return;
    }

    ctx.save();
    if (this.shakeTimer > 0 && this.shakeDuration > 0) {
      const decay = this.shakeTimer / this.shakeDuration;
      const amp = this.shakeIntensity * 2 * decay;
      const sx = Math.round(Math.sin(this.elapsed * 58) * amp);
      const sy = Math.round(Math.cos(this.elapsed * 73) * amp * 0.75);
      ctx.translate(sx, sy);
    }
    this.renderSceneWorld(ctx);
    ctx.restore();

    if (
      this.hotspotPeek &&
      !this.inventoryOpen &&
      !this.settingsOpen &&
      !this.inset.isOpen &&
      !this.hintBook.isOpen &&
      !this.dialogue
    ) {
      this.renderHotspotPeek(ctx);
    }

    if (this.topBarSlide > 0.02) {
      this.renderTopBar(ctx);
    }
    this.renderHoverAndPrompt(ctx);

    if (this.inset.isOpen) {
      this.inset.render(ctx, this.mouse, this.sprites, this.getInsetCallbacks(), this.elapsed);
    }
    if (this.inventoryOpen) this.renderInventory(ctx);
    if (this.hintBook.isOpen) this.hintBook.render(ctx, this.elapsed);
    if (this.dialogue) this.renderDialogue(ctx);
    if (this.settingsOpen) this.renderSettingsModal(ctx);
    if (this.quitConfirm) this.renderQuitModal(ctx);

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
      renderTransitionOverlay(ctx, this.transitionKind, this.fadeAlpha);
    }

    // The hourglass cursor means "you cannot act right now" — only real loading or
    // a screen transition qualifies. A scripted walk can always be interrupted.
    const isAutoMoving = this.isSceneLoading || this.fadeDir !== 'none';

    let cursorKind: Verb | 'exit' | 'busy' | 'arrow' = isAutoMoving
      ? 'busy'
      : this.settingsOpen || this.dialogue
      ? 'arrow'
      : this.inset.isOpen
      ? this.inset.activeDef?.kind === 'closeup'
        ? this.currentVerb === 'walk'
          ? 'look'
          : this.currentVerb
        : 'arrow'
      : this.inventoryOpen
      ? // The inventory has its own action set (POINT / LOOK / USE / TALK):
        // the cursor mirrors that selection until the dialog closes.
        this.inventoryVerb === 'point'
        ? 'arrow'
        : this.inventoryVerb === 'use'
        ? 'hand'
        : this.inventoryVerb
      : this.currentVerb;

    // Smart contextual cursor in Walk mode: show the default action icon when hovering a hotspot!
    if (
      cursorKind === 'walk' &&
      !this.settingsOpen &&
      !this.inventoryOpen &&
      !this.inset.isOpen &&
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

    if (this.hintBook.isOpen && !this.settingsOpen && !this.quitConfirm) {
      const hintCursor = this.hintBook.getCursorKind(this.mouse);
      if (hintCursor !== 'none') {
        this.renderCursor(ctx, hintCursor);
      }
    } else {
      this.renderCursor(ctx, cursorKind);
    }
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
      this.uiLabel('newGame', 'NEW GAME'),
      false,
      () => void this.startNewGame()
    );

    this.drawBevelButton(
      ctx,
      { x: startX + (btnW + gap), y: btnY, w: btnW, h: btnH },
      this.uiLabel('continueGame', 'CONTINUE'),
      !hasSave,
      () => {
        const latest = this.saves.loadLatest();
        if (latest) void this.applySaveFile(latest);
      }
    );

    this.drawBevelButton(
      ctx,
      { x: startX + (btnW + gap) * 2, y: btnY, w: btnW, h: btnH },
      this.uiLabel('loadGame', 'LOAD GAME'),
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
      this.uiLabel('settings', 'SETTINGS'),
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

  private renderBootScreen(ctx: CanvasRenderingContext2D): void {
    const boot = this.boot;
    const screens = this.manifest.bootScreens ?? [];
    const screen = boot ? screens[boot.index] : undefined;
    if (!boot || !screen) return;

    if (boot.phase === 'gate') {
      const art = screen.background ? this.introBgCanvases.get(screen.background) : undefined;
      if (art) ctx.drawImage(art, 0, 0, RW, RH);
      else {
        ctx.fillStyle = screen.color ?? '#000000';
        ctx.fillRect(0, 0, RW, RH);
      }
      ctx.fillStyle = 'rgba(0, 0, 0, 0.55)';
      ctx.fillRect(0, 0, RW, RH);
      const w = measurePixelText(boot.gateText, 2);
      drawPixelText(ctx, boot.gateText, Math.round((RW - w) / 2), 190, 2, '#f2eee0', '#0a0810');
      return;
    }

    const bg = screen.background ? this.introBgCanvases.get(screen.background) : undefined;
    if (bg) {
      ctx.drawImage(bg, 0, 0, RW, RH);
    } else {
      ctx.fillStyle = screen.color ?? '#0a0c14';
      ctx.fillRect(0, 0, RW, RH);
    }

    // Authored pixel lines fade in on their own delays
    for (const line of screen.lines ?? []) {
      const delay = line.delay ?? 0.2;
      const alpha = Math.max(0, Math.min(1, (boot.t - delay) / 0.45));
      if (alpha <= 0) continue;
      const scale = line.scale ?? 2;
      const w = measurePixelText(line.text, scale);
      const align = line.align ?? 'center';
      const x =
        line.x !== undefined
          ? align === 'center'
            ? Math.round(line.x - w / 2)
            : align === 'right'
              ? Math.round(line.x - w)
              : Math.round(line.x)
          : Math.round((RW - w) / 2);
      const y = line.y ?? 200;
      ctx.save();
      ctx.globalAlpha = alpha;
      if (line.backdrop) {
        ctx.fillStyle = line.backdrop;
        const pad = 6;
        const h = scale * 7 + 6;
        ctx.fillRect(x - pad, y - 5, w + pad * 2, h);
      }
      drawPixelText(
        ctx,
        line.text,
        x,
        y,
        scale,
        line.color ?? '#f2eee0',
        line.shadow ?? '#0a0810'
      );
      ctx.restore();
    }

    // Fade in / fade out veil
    if (boot.black > 0) {
      ctx.fillStyle = `rgba(0,0,0,${Math.min(1, boot.black)})`;
      ctx.fillRect(0, 0, RW, RH);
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
      this.uiLabel('skipIntro', 'SKIP INTRO'),
      false,
      () => void this.startNewGame(true)
    );
    this.drawBevelButton(
      ctx,
      { x: boxX + boxW - 156, y: boxY + boxH - 36, w: 140, h: 24 },
      isLast
        ? this.uiLabel('beginJourney', 'BEGIN JOURNEY')
        : this.uiLabel('nextSlide', 'CONTINUE ->'),
      false,
      () => void this.advanceIntro()
    );
  }

  /**
   * Fit a sprite so its *visible figure* is `targetH` tall, whatever transparent
   * padding the frame carries. Returns draw offsets that put the figure's feet
   * on the actor's ground point.
   */
  private spriteFit(
    s: {
      w: number;
      h: number;
      headCenterX: number;
      contentBottom: number;
      contentH: number;
      noTrim?: boolean;
    },
    targetH: number,
    refContentH?: number
  ): { tw: number; dh: number; dx: number; dy: number } {
    const srcH =
      refContentH && refContentH > 0 ? refContentH : s.contentH > 0 ? s.contentH : s.h;
    const ratio = targetH / srcH;
    const pivotX = s.noTrim && refContentH ? s.w / 2 : s.headCenterX;
    return {
      tw: Math.round(s.w * ratio),
      dh: Math.round(s.h * ratio),
      dx: -Math.round(pivotX * ratio),
      dy: -Math.round((s.contentBottom + 1) * ratio)
    };
  }

  /** Draw-list entries for scripted performers (shared by scene and backdrop cutscenes). */
  private cutsceneActorDraws(
    actors: Map<string, CutsceneActor>,
    maps: SceneMaps | null = null
  ): SortableDraw[] {
    const out: SortableDraw[] = [];
    for (const actor of actors.values()) {
        if (!actor.visible) continue;
        out.push({
          sortY: actor.def.overlay ? 100000 : actor.def.sortY ?? actor.y,
          draw: (c: CanvasRenderingContext2D) => {
            const s = this.sprites.get(actor.spriteId) ?? this.sprites.get(actor.def.spriteId);
            if (!s || actor.alpha <= 0.004) return;
            // Same perspective scale field the player uses, so a scripted
            // performer never pops bigger or smaller than the walkable world.
            const depth = maps ? maps.getScaleAt(actor.x, actor.y) : 1;
            const th = Math.max(2, Math.round(actor.height * 2 * depth));
            const fit = this.spriteFit(s, th);
            const rx = Math.round(actor.x * 2);
            const ry = Math.round(actor.y * 2);
            c.save();
            c.globalAlpha = Math.max(0, Math.min(1, actor.alpha));
            if (!actor.def.overlay) {
              c.fillStyle = 'rgba(0,0,0,0.30)';
              c.fillRect(rx - Math.round(fit.tw * 0.32), ry - 3, Math.round(fit.tw * 0.64), 4);
            }
            c.translate(rx, ry);
            // Mirror only when the pose we need differs from the way the art looks.
            const flip = (actor.def.artFacing ?? 'right') !== actor.facing;
            c.scale(flip ? -1 : 1, 1);
            c.drawImage(s.canvas, fit.dx, fit.dy, fit.tw, fit.dh);
            c.restore();
          }
        });
      }
    return out;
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

    this.drawWorldInto(this.worldCtx, scene, maps, null);

    // 6. Optional normal-mapped Twilight lighting pass (logical-res 320x200 + torch flicker)
    if (this.settings.twilightMode) {
      const frame = this.worldCtx.getImageData(0, 0, RW, RH);
      maps.applyTwilightLighting(frame.data, this.mouse.x, this.mouse.y, this.elapsed);
      this.worldCtx.putImageData(frame, 0, 0);
    }

    ctx.drawImage(this.worldCanvas, 0, 0);
  }

  /** Subtle golden corner glints while holding Tab (modern QoL without breaking 1992 feel). */
  private renderHotspotPeek(ctx: CanvasRenderingContext2D): void {
    const scene = this.currentScene;
    if (!scene) return;
    for (const h of scene.hotspots) {
      if (!this.isHotspotVisible(h)) continue;
      const bx = h.bounds.x * 2;
      const by = h.bounds.y * 2;
      const bw = h.bounds.w * 2;
      const bh = h.bounds.h * 2;
      const corner = Math.min(10, Math.floor(Math.min(bw, bh) / 3));
      ctx.fillStyle = '#ffe58f';
      // 4 crisp corner brackets
      ctx.fillRect(bx, by, corner, 2);
      ctx.fillRect(bx, by, 2, corner);
      ctx.fillRect(bx + bw - corner, by, corner, 2);
      ctx.fillRect(bx + bw - 2, by, 2, corner);
      ctx.fillRect(bx, by + bh - 2, corner, 2);
      ctx.fillRect(bx, by + bh - corner, 2, corner);
      ctx.fillRect(bx + bw - corner, by + bh - 2, corner, 2);
      ctx.fillRect(bx + bw - 2, by + bh - corner, 2, corner);

      const label = h.name.toUpperCase();
      const lw = measurePixelText(label, 1);
      const lx = Math.max(4, Math.min(RW - lw - 12, Math.round(bx + (bw - lw) / 2) - 4));
      const ly = Math.max(4, by - 14);
      ctx.fillStyle = 'rgba(14, 24, 44, 0.88)';
      ctx.fillRect(lx, ly, lw + 8, 12);
      drawPixelText(ctx, label, lx + 4, ly + 3, 1, '#fce07a');
    }
  }

  /**
   * Paint a scene (background, occluders, entities, actors) into a context. The same
   * routine drives normal play and cutscenes, so scripted performers sort against
   * pillars and lanterns exactly like the player does.
   */
  private drawWorldInto(
    wctx: CanvasRenderingContext2D,
    scene: SceneDefinition,
    maps: SceneMaps,
    cutsceneActors: Map<string, CutsceneActor> | null
  ): void {
    wctx.clearRect(0, 0, RW, RH);
    if (maps.baseBgCanvas) wctx.drawImage(maps.baseBgCanvas, 0, 0);

    const renderList: SortableDraw[] = [];

    // 1. Ambient VGA effects (koi, petals, snow, rain, fireflies, embers, dust, water shimmer)
    for (const eff of scene.ambientEffects ?? []) {
      const sortY =
        eff.type === 'koi'
          ? 10
          : eff.sortY ?? (eff.type === 'waterShimmer' ? 12 : 196);
      renderList.push({
        sortY,
        draw: (c) => drawAmbientEffect(c, eff, this.elapsed)
      });
    }

    // 2. Decomposed transparent occluder layers
    for (const occ of maps.occluders) {
      renderList.push({
        sortY: occ.sortY,
        draw: (c) => c.drawImage(occ.canvas, 0, 0)
      });
    }

    // 3. Declarative JSON scene entities (NPCs, stateful animated props & pickable world items)
    // During a cutscene, skip any room entity whose id or spriteId is being performed by a cutscene actor.
    const cutsceneActorIds = cutsceneActors ? new Set(cutsceneActors.keys()) : null;
    const cutsceneActorSprites = cutsceneActors
      ? new Set(Array.from(cutsceneActors.values()).map((a) => a.def.spriteId))
      : null;
    for (const ent of scene.entities ?? []) {
      if (ent.visibleIfFlag && !this.flags[ent.visibleIfFlag]) continue;
      if (ent.hiddenIfFlag && this.flags[ent.hiddenIfFlag]) continue;
      if (ent.condition && !this.evalCondition(ent.condition)) continue;
      if (
        cutsceneActors &&
        (cutsceneActorIds?.has(ent.id) || cutsceneActorSprites?.has(ent.spriteId))
      ) {
        continue;
      }
      const rt = this.runtimeEntities.get(ent.id);
      const ex = rt ? rt.x : ent.x;
      const ey = rt ? rt.y : ent.y;
      const esortY = rt ? rt.sortY : ent.sortY;
      const efacing = rt ? rt.facing : ent.facing ?? 'right';
      const stateDef = rt?.state ? ent.states?.[rt.state] : undefined;
      renderList.push({
        sortY: esortY,
        draw: (c) => {
          const frames = stateDef?.frames ?? ent.frames;
          const interval = stateDef?.frameInterval ?? ent.frameInterval ?? 0.35;
          const loop = stateDef?.loop ?? true;
          const clock = stateDef ? rt?.stateTime ?? this.elapsed : this.elapsed;
          let activeSpriteId = stateDef?.spriteId ?? ent.spriteId;
          if (frames && frames.length > 0) {
            const rawIdx = Math.floor(clock / Math.max(0.03, interval));
            const idx = loop
              ? rawIdx % frames.length
              : Math.min(frames.length - 1, rawIdx);
            activeSpriteId = frames[idx];
          }
          const s = this.sprites.get(activeSpriteId) ?? this.sprites.get(ent.spriteId);
          if (!s) return;
          const th = ent.height;
          const tw = Math.round((s.w / s.h) * th);
          const rx = Math.round(ex * 2);
          const ry = Math.round(ey * 2);
          if (ent.shadow) {
            c.fillStyle = 'rgba(0,0,0,0.3)';
            c.fillRect(rx - Math.round(tw * 0.42), ry - 3, Math.round(tw * 0.84), 4);
          }
          if (efacing === 'left') {
            c.save();
            c.translate(rx, ry);
            c.scale(-1, 1);
            c.drawImage(s.canvas, Math.round(-tw / 2), Math.round(-th), tw, th);
            c.restore();
          } else {
            c.drawImage(s.canvas, Math.round(rx - tw / 2), Math.round(ry - th), tw, th);
          }

          // Occasional hard-edged pixel sparkle: a flash frame or two, then dark again.
          const glint = ent.glint;
          if (glint && glint.sprites.length > 0) {
            const period = Math.max(0.5, glint.period ?? 3.4);
            const frameInterval = Math.max(0.04, glint.frameInterval ?? 0.12);
            const delay = Math.max(0, glint.delay ?? 0.5);
            // Desynchronise items so a scene full of them never blinks in unison.
            const phase = ((ex * 7 + ey * 13) % 100) / 100;
            const cycle = ((this.elapsed + phase * period) % period) - delay;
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

    // 3b. Cutscene performers, sorted by their own ground contact
    if (cutsceneActors) {
      for (const entry of this.cutsceneActorDraws(cutsceneActors, maps)) renderList.push(entry);
    }

    // 4. Player actor (data-driven sprites, 4-way facing, named animations, head-centroid pivot, smoothed scale)
    const pl = this.player;
    if (!cutsceneActors) renderList.push({
      sortY: pl.y,
      draw: (c) => {
        const pDef = this.manifest.player;
        const bend = pDef.bendSprites;
        let spriteId: string;
        let poseFrames: string[] | undefined;
        if (pl.anim && pl.anim.frames.length > 0) {
          poseFrames = pl.anim.frames;
          spriteId = pl.anim.frames[Math.min(pl.anim.frame, pl.anim.frames.length - 1)];
        } else if (pl.bendTimer > 0 && bend && bend.length > 0) {
          poseFrames = bend;
          spriteId = bend[Math.min(pl.bendFrame, bend.length - 1)];
        } else if (pl.walking) {
          const walkSet = this.getWalkSpritesForFacing(pl.facing);
          spriteId = walkSet[pl.walkFrame % walkSet.length];
        } else {
          spriteId = this.getIdleSpriteForFacing(pl.facing);
        }
        const s = this.sprites.get(spriteId) ?? this.sprites.get(pDef.idleSprite);
        const sc = pl.scale;
        const bob = pl.walking && pl.walkFrame % 2 === 1 ? -1 : 0;
        const mirrorX = pl.facing === 'left';

        c.save();
        c.translate(Math.round(pl.x * 2), Math.round(pl.y * 2));
        c.fillStyle = 'rgba(0,0,0,0.32)';
        c.fillRect(Math.round(-13 * sc), -3, Math.round(26 * sc), 5);
        c.scale(mirrorX ? -sc : sc, sc);

        if (s) {
          // For noTrim pose sheets (crouch/bend/interact), scale by the sheet's
          // standing reference height rather than the crouched bbox height so the
          // character shrinks naturally when bending down instead of blowing up!
          let refContentH: number | undefined;
          if (s.noTrim && poseFrames) {
            let maxH = Math.round(s.h * 0.88);
            for (const fid of poseFrames) {
              const fs = this.sprites.get(fid);
              if (fs && fs.contentH > maxH) maxH = fs.contentH;
            }
            refContentH = maxH;
          }
          const fit = this.spriteFit(s, pDef.baseHeight, refContentH);
          c.drawImage(s.canvas, fit.dx, fit.dy + bob, fit.tw, fit.dh);
        }
        c.restore();
      }
    });

    const keyed = renderList.map((item, idx) => ({ item, idx }));
    keyed.sort((a, b) => a.item.sortY - b.item.sortY || a.idx - b.idx);
    for (const entry of keyed) {
      entry.item.draw(wctx);
    }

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
    const slots = this.topBarSlots();
    slots.forEach((slot, i) => {
      const bx = 10 + i * 50;
      const by = 7;
      if (slot === 'item') {
        const itemActive =
          !this.inventoryOpen && this.currentVerb === 'item' && Boolean(this.selectedItemId);
        this.drawIconTile(ctx, bx, by, 42, 34, itemActive, '');
        if (this.selectedItemId) {
          const item = this.manifest.items[this.selectedItemId];
          if (item) this.sprites.drawCentered(ctx, item.spriteId, bx, by, 42, 34, 26);
        } else {
          drawPixelText(ctx, this.uiLabel('itemSlot', 'ITEM'), bx + 9, by + 14, 1, '#585858');
        }
        return;
      }
      if (slot === 'bag') {
        this.drawIconTile(ctx, bx, by, 42, 34, this.inventoryOpen, 'icon_bag');
        return;
      }
      const active = !this.inventoryOpen && this.currentVerb === slot;
      this.drawIconTile(ctx, bx, by, 42, 34, active, `icon_${slot}`);
    });

    // Settings Gear button on far right
    const gearX = RW - 50;
    const gearY = 7;
    this.drawIconTile(ctx, gearX, gearY, 40, 34, this.settingsOpen, 'icon_settings');

    // Optional Sierra Red-Lens Hint Book [?] button just left of Settings Gear
    let scoreRightEdge = gearX;
    if (this.manifest.hintBook) {
      const hintX = gearX - 44;
      this.drawIconTile(ctx, hintX, gearY, 38, 34, this.hintBook.isOpen, 'icon_hint');
      scoreRightEdge = hintX;
    }

    // Crisp 5x7 Pixel Font SCORE left of the right-side icons (auto-compacts when needed)
    const slotsEnd = 10 + slots.length * 50;
    const availW = scoreRightEdge - slotsEnd - 12;
    let scoreStr = `${this.manifest.ui.scoreLabel}: ${this.score} OF ${this.manifest.maxScore}`;
    let scoreW = measurePixelText(scoreStr, 2);
    if (scoreW > availW) {
      scoreStr = `${this.manifest.ui.scoreLabel}: ${this.score}/${this.manifest.maxScore}`;
      scoreW = measurePixelText(scoreStr, 2);
    }
    drawPixelText(
      ctx,
      scoreStr,
      scoreRightEdge - scoreW - 10,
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
        if (this.inventoryCombineId === itemId) {
          ctx.strokeStyle = '#6cf098';
          ctx.lineWidth = 2;
          ctx.strokeRect(ix + 1, iy + 1, 82, 46);
        } else if (rx >= ix && rx <= ix + 84 && ry >= iy && ry <= iy + 48) {
          hoveredItem = item;
          ctx.strokeStyle = '#ffe58f';
          ctx.strokeRect(ix + 1, iy + 1, 82, 46);
        } else if (this.selectedItemId === itemId) {
          ctx.strokeStyle = '#9cc0ff';
          ctx.strokeRect(ix + 1, iy + 1, 82, 46);
        }
      }
    }

    // Parchment / scroll description panel (auto-fits longer descriptions cleanly inside bounds)
    const boxX = x + 14;
    const boxY = y + 184;
    const boxW = w - 28;
    const boxH = 74;
    ctx.fillStyle = '#e6dec4';
    ctx.fillRect(boxX, boxY, boxW, boxH);
    ctx.strokeStyle = '#8b7444';
    ctx.lineWidth = 2;
    ctx.strokeRect(boxX, boxY, boxW, boxH);

    const desc = hoveredItem
      ? `${hoveredItem.name}: ${hoveredItem.description}`
      : this.inventoryStatusText ||
        (this.inventoryVerb === 'point'
          ? 'POINT: Click an item to take it out into the world.'
          : `${this.inventoryVerb.toUpperCase()}: Click an item, or press OK to close.`);
    this.drawFittedInventoryText(ctx, desc, boxX + 8, boxY + 6, boxW - 16, boxH - 12, '#1e1a16');
  }

  /**
   * Renders inventory descriptions inside the parchment panel, automatically stepping
   * down font/drop-cap size when a description is long so text never clips or overflows.
   */
  private drawFittedInventoryText(
    ctx: CanvasRenderingContext2D,
    text: string,
    x: number,
    y: number,
    maxWidth: number,
    maxHeight: number,
    textColor: string
  ): void {
    if (!text) return;
    text = formatDisplayText(text);

    const countLines = (font: string, dropW: number, body: string): number => {
      ctx.font = font;
      const words = body.split(' ');
      let line = '';
      let lines = 0;
      for (const word of words) {
        const limit = dropW > 0 && lines < 2 ? maxWidth - dropW : maxWidth;
        const test = line ? `${line} ${word}` : word;
        if (ctx.measureText(test).width > limit && line) {
          lines++;
          line = word;
        } else {
          line = test;
        }
      }
      if (line) lines++;
      return lines;
    };

    ctx.save();
    ctx.beginPath();
    ctx.rect(x - 2, y - 2, maxWidth + 4, maxHeight + 4);
    ctx.clip();

    // 1. Standard ornate 14px drop-cap when it fits comfortably in <= 3 lines
    if (this.illuminatedInitials && countLines('14px monospace', 42, text.slice(1)) * 17 <= maxHeight) {
      this.drawScrollDropCapText(ctx, text, x, y + 2, maxWidth, 17, textColor);
      ctx.restore();
      return;
    }

    // 2. Compact 12px drop-cap (fits up to 4 crisp lines cleanly inside 62px)
    if (this.illuminatedInitials && countLines('12px monospace', 34, text.slice(1)) * 14 <= maxHeight) {
      const firstChar = text[0].toUpperCase();
      const rest = text.slice(1);
      const capSize = 27;
      ctx.fillStyle = '#5c1824';
      ctx.fillRect(x, y + 1, capSize, capSize);
      ctx.strokeStyle = '#e8c454';
      ctx.lineWidth = 1.5;
      ctx.strokeRect(x + 1, y + 2, capSize - 2, capSize - 2);
      ctx.fillStyle = '#fce07a';
      ctx.font = 'bold 19px Georgia, serif';
      const cw = ctx.measureText(firstChar).width;
      ctx.fillText(firstChar, Math.round(x + (capSize - cw) / 2), y + 21);

      const dropW = capSize + 7;
      ctx.font = '12px monospace';
      ctx.fillStyle = textColor;
      const words = rest.split(' ');
      let line = '';
      let lineIdx = 0;
      let curY = y + 12;
      for (const word of words) {
        const limit = lineIdx < 2 ? maxWidth - dropW : maxWidth;
        const test = line ? `${line} ${word}` : word;
        if (ctx.measureText(test).width > limit && line) {
          ctx.fillText(line, lineIdx < 2 ? x + dropW : x, curY);
          curY += 14;
          lineIdx++;
          line = word;
        } else {
          line = test;
        }
      }
      if (line) ctx.fillText(line, lineIdx < 2 ? x + dropW : x, curY);
      ctx.restore();
      return;
    }

    // 3. Fallback plain compact wrap (11.5px / 13px leading) for very long descriptions
    ctx.font = '11.5px monospace';
    ctx.fillStyle = textColor;
    const words = text.split(' ');
    let line = '';
    let curY = y + 12;
    for (const word of words) {
      const test = line ? `${line} ${word}` : word;
      if (ctx.measureText(test).width > maxWidth && line) {
        ctx.fillText(line, x, curY);
        curY += 13;
        line = word;
      } else {
        line = test;
      }
    }
    if (line) ctx.fillText(line, x, curY);
    ctx.restore();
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
      // Pick the mouth frame (or periodic eye blink when idle/between syllables)
      let spriteId = d.portrait;
      const blinkCycle = this.elapsed % 4.2;
      const isBlinking =
        d.mouthFrame === 0 &&
        blinkCycle > 4.04 &&
        this.sprites.has(`${d.portrait}_blink`);
      if (isBlinking) {
        spriteId = `${d.portrait}_blink`;
      } else {
        if (d.mouthFrame >= 1 && this.sprites.has(`${d.portrait}_t1`)) {
          spriteId = `${d.portrait}_t1`;
        }
        if (d.mouthFrame >= 2 && this.sprites.has(`${d.portrait}_t2`)) {
          spriteId = `${d.portrait}_t2`;
        }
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

    // Text is mandatory unless this exact line has a recorded clip to carry it:
    // a face alone cannot deliver a line that was never recorded.
    const showText = this.dialogueTextVisible || !d.usingClip || !d.portrait;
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
        const numW = 22;
        ctx.font = '14px monospace';
        if (hovered) {
          ctx.fillStyle = 'rgba(60, 92, 150, 0.55)';
          ctx.fillRect(hitRect.x, hitRect.y, hitRect.w, hitRect.h);
        }
        // Numbered so 1..3 on the keyboard matches what is on screen.
        ctx.fillStyle = '#fce07a';
        ctx.fillText(`${i + 1}.`, textX, cy);
        ctx.fillStyle = hovered ? '#ffe58f' : '#9cc0ff';
        ctx.fillText(formatDisplayText(c.label), textX + numW, cy);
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
    text = formatDisplayText(text);
    if (!this.illuminatedInitials) {
      const words = text.split(' ');
      let line = '';
      let count = 0;
      for (const word of words) {
        const test = line ? `${line} ${word}` : word;
        if (ctx.measureText(test).width > maxWidth && line) {
          count++;
          line = word;
        } else {
          line = test;
        }
      }
      if (line) count++;
      return Math.max(2, count);
    }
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
    text = formatDisplayText(text);

    // Games that do not want the old-timey illuminated initial get plain wrap.
    if (!this.illuminatedInitials) {
      ctx.font = '14px monospace';
      ctx.fillStyle = textColor;
      const words = text.split(' ');
      let line = '';
      let curY = y + 15;
      for (const word of words) {
        const test = line ? `${line} ${word}` : word;
        if (ctx.measureText(test).width > maxWidth && line) {
          ctx.fillText(line, x, curY);
          curY += lineHeight;
          line = word;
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
    drawPixelText(ctx, this.uiLabel('loading', 'LOADING...'), bx + 12, by + 7, 1, '#fce07a');
  }

  private wrapLines(
    ctx: CanvasRenderingContext2D,
    text: string,
    maxWidth: number
  ): string[] {
    const words = formatDisplayText(text).split(' ');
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
    drawPixelText(
      ctx,
      this.uiLabel('optionsTitle', 'OPTIONS & SAVE FILES'),
      x + 16,
      y + 12,
      2,
      '#fce07a',
      '#2a0e14'
    );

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
      this.uiLabel('settings', 'SETTINGS'),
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
      this.uiLabel('tabSaves', 'SAVE / LOAD'),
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
      const col1 = x + 28;
      const col2 = x + 240;
      const bw = 188;
      const bh = 22;

      this.drawBevelButton(
        ctx,
        { x: col1, y: y + 84, w: bw, h: bh },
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
        { x: col2, y: y + 84, w: bw, h: bh },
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
        { x: col1, y: y + 110, w: bw, h: bh },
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
        { x: col2, y: y + 110, w: bw, h: bh },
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
        { x: col1, y: y + 136, w: bw, h: bh },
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
        { x: col2, y: y + 136, w: bw, h: bh },
        `VOICE FLOW: ${this.settings.autoAdvanceVoice !== false ? 'AUTO' : 'CLICK'}`,
        false,
        () => {
          this.settings.autoAdvanceVoice = this.settings.autoAdvanceVoice === false;
          this.applySettings();
          this.audio.playSfx('click');
        }
      );

      this.drawBevelButton(
        ctx,
        { x: col1, y: y + 162, w: bw, h: bh },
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
        { x: col2, y: y + 162, w: bw, h: bh },
        `BAR: ${this.settings.autoHideTopBar ? 'AUTO-HIDE' : 'PINNED'}`,
        false,
        () => {
          this.settings.autoHideTopBar = !this.settings.autoHideTopBar;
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
        { x: col1, y: y + 188, w: bw, h: bh },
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
        { x: col2, y: y + 188, w: bw, h: bh },
        `CRT: ${this.settings.crtEnabled ? 'ON' : 'OFF'}`,
        false,
        () => {
          this.settings.crtEnabled = !this.settings.crtEnabled;
          this.applySettings();
          this.audio.playSfx('click');
        }
      );

      // Channel volume steppers (0% -> 25% -> 50% -> 75% -> 100%)
      const stepVol = (cur: number | undefined, def: number): number => {
        const pct = Math.round((cur ?? def) * 4);
        return ((pct + 1) % 5) / 4;
      };
      const volRowY = y + 216;
      const vw = 95;
      const vols: Array<{
        lbl: string;
        val: number;
        onStep: () => void;
      }> = [
        {
          lbl: 'MUS',
          val: this.settings.musicVolume ?? 0.6,
          onStep: () => {
            this.settings.musicVolume = stepVol(this.settings.musicVolume, 0.6);
            this.applySettings();
          }
        },
        {
          lbl: 'VOX',
          val: this.settings.voiceVolume ?? 0.85,
          onStep: () => {
            this.settings.voiceVolume = stepVol(this.settings.voiceVolume, 0.85);
            this.applySettings();
          }
        },
        {
          lbl: 'SFX',
          val: this.settings.sfxVolume ?? 0.7,
          onStep: () => {
            this.settings.sfxVolume = stepVol(this.settings.sfxVolume, 0.7);
            this.applySettings();
          }
        },
        {
          lbl: 'AMB',
          val: this.settings.ambientVolume ?? 0.6,
          onStep: () => {
            this.settings.ambientVolume = stepVol(this.settings.ambientVolume, 0.6);
            this.applySettings();
          }
        }
      ];
      vols.forEach((v, idx) => {
        this.drawBevelButton(
          ctx,
          { x: col1 + idx * (vw + 6), y: volRowY, w: vw, h: 22 },
          `${v.lbl} ${Math.round(v.val * 100)}%`,
          false,
          () => {
            v.onStep();
            this.audio.playSfx('click');
          }
        );
      });
    } else if (this.modalTab === 'saves') {
      // SAVE / LOAD TAB — 12 persistent named slots (paginated 3/page) + JSON Export/Import
      const slots = this.saves.listSlots();
      const perPage = 3;
      const totalPages = Math.max(1, Math.ceil(slots.length / perPage));
      this.savePage = Math.max(0, Math.min(totalPages - 1, this.savePage));
      const start = this.savePage * perPage;

      for (let i = 0; i < perPage && start + i < slots.length; i++) {
        const slotNum = start + i + 1;
        const rowY = y + 84 + i * 36;
        const data = slots[start + i];

        ctx.fillStyle = '#2d364d';
        ctx.fillRect(x + 24, rowY, w - 48, 30);
        ctx.strokeStyle = '#566280';
        ctx.lineWidth = 1;
        ctx.strokeRect(x + 24, rowY, w - 48, 30);

        ctx.font = 'bold 12px monospace';
        ctx.fillStyle = '#fce07a';
        ctx.fillText(`SLOT ${slotNum}`, x + 32, rowY + 13);

        ctx.font = '11px monospace';
        ctx.fillStyle = data ? '#e2e6f0' : '#8590a8';
        const summary = data
          ? (data.label ?? `${data.sceneName} (${data.score}/${data.maxScore})`).slice(0, 32)
          : 'Empty Slot';
        ctx.fillText(summary, x + 32, rowY + 25);

        this.drawBevelButton(
          ctx,
          { x: x + w - 166, y: rowY + 3, w: 64, h: 24 },
          this.uiLabel('save', 'SAVE'),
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
          { x: x + w - 96, y: rowY + 3, w: 64, h: 24 },
          'LOAD',
          !data,
          () => {
            if (data) void this.applySaveFile(data);
          }
        );
      }

      // Page navigation + Export / Import portable .JSON save file
      const navY = y + 194;
      this.drawBevelButton(
        ctx,
        { x: x + 24, y: navY, w: 64, h: 22 },
        '< PREV',
        this.savePage <= 0,
        () => {
          this.savePage = Math.max(0, this.savePage - 1);
          this.audio.playSfx('click');
        }
      );
      const pgLabel = `PAGE ${this.savePage + 1}/${totalPages}`;
      drawPixelText(ctx, pgLabel, x + 98, navY + 7, 1, '#fce07a');
      this.drawBevelButton(
        ctx,
        { x: x + 162, y: navY, w: 64, h: 22 },
        'NEXT >',
        this.savePage >= totalPages - 1,
        () => {
          this.savePage = Math.min(totalPages - 1, this.savePage + 1);
          this.audio.playSfx('click');
        }
      );

      this.drawBevelButton(
        ctx,
        { x: x + 24, y: y + 220, w: 196, h: 22 },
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
        { x: x + 236, y: y + 220, w: 196, h: 22 },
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
      // Sub-tabs: QUEST & MAP | DIALOGUE LOG (KQ6 clue recall)
      this.drawBevelButton(
        ctx,
        { x: x + 24, y: y + 82, w: 120, h: 20 },
        'QUEST & MAP',
        false,
        () => {
          this.journalSubTab = 'map';
          this.audio.playSfx('click');
        },
        this.journalSubTab === 'map'
      );
      this.drawBevelButton(
        ctx,
        { x: x + 150, y: y + 82, w: 132, h: 20 },
        `DIALOGUE (${this.state.journal.length})`,
        false,
        () => {
          this.journalSubTab = 'log';
          this.journalScroll = Math.max(0, this.state.journal.length - 4);
          this.audio.playSfx('click');
        },
        this.journalSubTab === 'log'
      );

      if (this.journalSubTab === 'log') {
        const entries = this.state.journal;
        const perView = 4;
        const maxScroll = Math.max(0, entries.length - perView);
        this.journalScroll = Math.max(0, Math.min(maxScroll, this.journalScroll));
        if (entries.length === 0) {
          ctx.font = '12px monospace';
          ctx.fillStyle = '#9aa8c4';
          ctx.fillText('No dialogue recorded yet.', x + 28, y + 128);
        } else {
          const slice = entries.slice(this.journalScroll, this.journalScroll + perView);
          slice.forEach((entry, idx) => {
            const ey = y + 112 + idx * 28;
            ctx.font = 'bold 11px monospace';
            ctx.fillStyle = '#fce07a';
            ctx.fillText(`${entry.speaker.toUpperCase()} (${entry.sceneName}):`, x + 26, ey);
            ctx.font = '11px monospace';
            ctx.fillStyle = '#e8e4d4';
            const entryText = formatDisplayText(entry.text);
            const clipped =
              entryText.length > 56 ? entryText.slice(0, 55) + '...' : entryText;
            ctx.fillText(clipped, x + 26, ey + 13);
          });
        }
        if (entries.length > perView) {
          this.drawBevelButton(
            ctx,
            { x: x + 26, y: y + 222, w: 66, h: 20 },
            'OLDER',
            this.journalScroll <= 0,
            () => {
              this.journalScroll = Math.max(0, this.journalScroll - 2);
              this.audio.playSfx('click');
            }
          );
          this.drawBevelButton(
            ctx,
            { x: x + 100, y: y + 222, w: 66, h: 20 },
            'NEWER',
            this.journalScroll >= maxScroll,
            () => {
              this.journalScroll = Math.min(maxScroll, this.journalScroll + 2);
              this.audio.playSfx('click');
            }
          );
        }
      } else {
        // Data-driven Progress Badges + Visited Scene Fast Travel!
        ctx.font = 'bold 11px monospace';
        ctx.fillStyle = '#fce07a';
        ctx.fillText(
          `LOCATION: ${this.currentScene?.name ?? 'Unknown'}`,
          x + 26,
          y + 116
        );

        if (this.manifest.progressBadges && this.manifest.progressBadges.length > 0) {
          this.manifest.progressBadges.forEach((b, idx) => {
            const earned = Boolean(this.flags[b.flag]);
            const bx = x + 26 + idx * 100;
            const by = y + 124;
            ctx.fillStyle = earned ? '#5c4b22' : '#2a3142';
            ctx.fillRect(bx, by, 92, 22);
            ctx.strokeStyle = earned ? '#fce07a' : '#4a546e';
            ctx.lineWidth = 2;
            ctx.strokeRect(bx, by, 92, 22);
            ctx.font = 'bold 11px monospace';
            ctx.fillStyle = earned ? '#fce07a' : '#6e7894';
            const lbl = earned ? `* ${b.label}` : b.label;
            ctx.fillText(lbl, bx + 8, by + 15);
          });
        }

        ctx.font = 'bold 11px monospace';
        ctx.fillStyle = '#c8d2e8';
        ctx.fillText('FAST TRAVEL (VISITED LOCATIONS):', x + 26, y + 164);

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
            { x: x + 26 + col * 204, y: y + 172 + row * 18, w: 196, h: 16 },
            label.slice(0, 24),
            sid === this.currentScene?.id,
            () => {
              this.settingsOpen = false;
              this.audio.playSfx('click');
              void this.transitionToSceneAsync(sid);
            }
          );
        });
      }
    }

    // Bottom modal actions: QUIT (Main Menu), RESTART, CLOSE
    if (this.mode === 'playing' || this.mode === 'death') {
      this.drawBevelButton(
        ctx,
        { x: x + 16, y: y + h - 38, w: 120, h: 26 },
        this.uiLabel('quit', 'QUIT'),
        false,
        () => this.askQuit()
      );

      this.drawBevelButton(
        ctx,
        { x: x + 146, y: y + h - 38, w: 120, h: 26 },
        this.uiLabel('restart', 'RESTART'),
        false,
        () => void this.startNewGame()
      );
    }

    this.drawBevelButton(
      ctx,
      { x: x + w - 136, y: y + h - 38, w: 120, h: 26 },
      this.uiLabel('close', 'CLOSE'),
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

    // 1. Live scene push-in + progressive crimson wash (no tremor, no gore)
    const zoom = 1 + 0.08 * easeOut(t / 1.4);

    ctx.save();
    ctx.translate(RW / 2, RH / 2);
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
        label: this.uiLabel('restore', 'RESTORE'),
        disabled: !this.saves.hasAnySave(),
        delay: 1.7,
        onClick: () => {
          this.audio.playSfx('click');
          this.settingsOpen = true;
          this.modalTab = 'saves';
        }
      },
      {
        label: this.uiLabel('restart', 'RESTART'),
        disabled: false,
        delay: 1.84,
        onClick: () => void this.startNewGame(true)
      },
      {
        label: this.uiLabel('quit', 'QUIT'),
        disabled: false,
        delay: 1.98,
        onClick: () => {
          if (this.mode === 'playing' || this.mode === 'death') {
            this.askQuit();
          } else {
            this.audio.playSfx('click');
            this.audio.stopMusic();
            this.mode = 'title';
          }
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

    // Beat 1 (0.0s -> 2.4s): slow push-in on the ending art left by the cutscene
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

    // Beat 1 centerpiece: an optional rising crest with a rotating golden star glint.
    // Endings that already staged their keepsake in a cutscene switch this off.
    const showRose = this.victoryData?.showRose !== false;
    const roseAppear = showRose ? easeOut(t / 0.85) : 0;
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

    // Optional data-driven crest + Title & Subtitle shimmer in (2.7s -> 3.5s)
    const titleP = easeOut((t - 2.7) / 0.75);
    if (titleP > 0.01) {
      ctx.save();
      ctx.globalAlpha = titleP;
      if (v.crest && this.sprites.has(v.crest)) {
        this.sprites.drawCentered(ctx, v.crest, Math.round(RW / 2) - 18, y + 12, 36, 30, 28);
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

  /** Smooth 1 → 0 fade once the pointer has rested in one spot. */
  private cursorOpacity(): number {
    const t = (this.cursorIdle - CURSOR_IDLE_DELAY) / CURSOR_FADE_DURATION;
    if (t <= 0) return 1;
    if (t >= 1) return 0;
    // Smoothstep so the dissolve eases in and out instead of dropping linearly.
    return 1 - t * t * (3 - 2 * t);
  }

  private renderCursor(
    ctx: CanvasRenderingContext2D,
    verb: Verb | 'exit' | 'busy' | 'arrow'
  ): void {
    // On touchscreens, hide the floating desktop cursor so there's no lingering arrow after tapping
    if (this.isTouchPointer) return;
    const opacity = this.cursorOpacity();
    if (opacity <= 0.004) return;
    const cx = Math.round(this.mouse.x * 2);
    const cy = Math.round(this.mouse.y * 2);

    ctx.save();
    ctx.globalAlpha *= opacity;
    this.drawCursor(ctx, verb, cx, cy);
    ctx.restore();
  }

  private drawCursor(
    ctx: CanvasRenderingContext2D,
    verb: Verb | 'exit' | 'busy' | 'arrow',
    cx: number,
    cy: number
  ): void {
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
    const words = formatDisplayText(text).split(' ');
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

  // --- Dev & QA surface -------------------------------------------------------
  // These never appear in a shipped build's UI: they exist so a headless browser
  // (or the authoring page) can drive the engine deterministically.

  /** URL overrides: ?scene=, ?x=, ?y=, ?flags=a,b, ?items=c, ?debug=walkmask */
  private devParams(): {
    scene?: string;
    x?: number;
    y?: number;
    flags: string[];
    inventory: string[];
    debugLayer?: DebugLayer;
  } | null {
    if (typeof location === 'undefined') return null;
    const q = new URLSearchParams(location.search);
    const has = q.has('scene') || q.has('flags') || q.has('x') || q.has('items');
    if (!has) return null;
    const num = (key: string): number | undefined => {
      const raw = q.get(key);
      if (raw === null) return undefined;
      const value = Number(raw);
      return Number.isFinite(value) ? value : undefined;
    };
    const list = (key: string): string[] =>
      (q.get(key) ?? '')
        .split(',')
        .map((v) => v.trim())
        .filter(Boolean);
    const layer = q.get('debug') as DebugLayer | null;
    return {
      scene: q.get('scene') ?? undefined,
      x: num('x'),
      y: num('y'),
      flags: list('flags'),
      inventory: list('items'),
      debugLayer:
        layer && ['depth', 'normals', 'walkmask'].includes(layer) ? layer : undefined
    };
  }

  /** One JSON-safe view of the running game, for tests and the authoring page. */
  public debugSnapshot(): {
    mode: ScreenMode;
    sceneId: string | null;
    score: number;
    maxScore: number;
    inventory: string[];
    flags: Record<string, boolean>;
    vars: Record<string, number>;
    verb: Verb;
    inset: string | null;
    journalCount: number;
    player: { x: number; y: number; facing: string; walking: boolean; scale: number };
    dialogue: { speaker?: string; text: string; choices: string[]; awaiting: boolean } | null;
    scriptRunning: boolean;
    visited: string[];
  } {
    const d = this.dialogue;
    return {
      mode: this.mode,
      sceneId: this.currentScene?.id ?? null,
      score: this.score,
      maxScore: this.manifest.maxScore,
      inventory: [...this.inventory],
      flags: { ...this.flags },
      vars: { ...this.state.vars },
      verb: this.currentVerb,
      inset: this.inset.activeId,
      journalCount: this.state.journal.length,
      player: {
        x: Math.round(this.player.x * 10) / 10,
        y: Math.round(this.player.y * 10) / 10,
        facing: this.player.facing,
        walking: this.player.walking,
        scale: Math.round(this.player.scale * 100) / 100
      },
      dialogue: d
        ? {
            speaker: d.speaker,
            text: d.text,
            choices: (d.choices ?? []).map((c) => c.label),
            awaiting: Boolean(d.awaited)
          }
        : null,
      scriptRunning: this.scripts.active,
      visited: Array.from(this.visitedScenes)
    };
  }

  /** Run declarative actions directly (QA / automated feature tests). */
  public debugRunActions(actions: ActionDef[]): void {
    this.runActions(actions);
  }

  /** Trigger a verb directly on the protagonist (QA). */
  public debugSelfVerb(verb: Verb, itemId?: string): void {
    if (itemId) this.selectedItemId = itemId;
    this.executePlayerVerb(verb);
  }

  /** Test item-on-item combining directly (QA). */
  public debugCombine(firstId: string, secondId: string): boolean {
    const a = this.manifest.items[firstId];
    const b = this.manifest.items[secondId];
    const actions = b?.onUseItem?.[firstId] ?? a?.onUseItem?.[secondId];
    if (!actions || actions.length === 0) return false;
    this.runActions(actions);
    return true;
  }

  /** Open or close an inset modal (QA). */
  public debugInset(insetId: string | null): void {
    if (!insetId) {
      this.inset.close();
      return;
    }
    const def = this.manifest.insets?.[insetId];
    if (def) this.inset.open(insetId, def, (p) => this.resolveGameUrl(p));
  }

  /** Open, close, or inspect the Red-Lens Hint Book (QA). */
  public debugHintBook(action?: 'open' | 'close'): ReturnType<HintBookOverlay['getDebugInfo']> {
    if (action === 'open' && !this.hintBook.isOpen) {
      this.toggleHintBook();
    } else if (action === 'close' && this.hintBook.isOpen) {
      this.hintBook.close(this.getHintBookCallbacks());
    }
    return this.hintBook.getDebugInfo();
  }

  /** Jump into a scene at an exact spot (QA / authoring). */
  public debugScene(sceneId: string, x?: number, y?: number): void {
    void this.enterScene(sceneId, { x, y }).then(() => {
      this.mode = 'playing';
    });
  }

  /** Seed flags without replaying the story (QA). */
  public debugFlags(flags: Record<string, boolean>): void {
    this.flags = { ...this.flags, ...flags };
  }

  /** Walk to a point exactly as a click would. */
  public debugWalk(x: number, y: number): void {
    this.scripts.cancelAll();
    this.walkTo({ x, y });
  }

  /** Visible hotspots in the current scene (QA / authoring). */
  public debugHotspots(): Array<{ id: string; name: string; kind: string }> {
    return (this.currentScene?.hotspots ?? [])
      .filter((h) => this.isHotspotVisible(h))
      .map((h) => ({ id: h.id, name: h.name, kind: h.kind ?? "object" }));
  }

  /** Trigger a hotspot's verb by id, walking there first (QA). */
  public debugHotspot(id: string, verb: Verb = 'walk'): boolean {
    const hotspot = this.currentScene?.hotspots.find((h) => h.id === id);
    if (!hotspot) return false;
    this.setVerb(verb, true);
    this.scripts.cancelAll();
    const target = hotspot.walkTo ?? {
      x: hotspot.bounds.x + hotspot.bounds.w / 2,
      y: hotspot.bounds.y + hotspot.bounds.h
    };
    this.walkTo(target, () => {
      if (hotspot.facing) this.player.facing = hotspot.facing;
      const v = verb === 'walk' ? (hotspot.kind === 'person' ? 'talk' : 'look') : verb;
      this.executeHotspotVerb(hotspot, v);
    });
    return true;
  }

  /** Answer the line on screen, or pick choice `index` (QA). */
  public debugAnswer(index?: number): void {
    if (!this.dialogue) return;
    const choices = this.dialogue.choices ?? [];
    if (index !== undefined && choices[index]) {
      this.closeDialogue(choices[index]);
    } else {
      this.closeDialogue();
    }
  }

  private loop(timestamp: number): void {
    const dt = Math.min(0.05, (timestamp - (this.lastTime || timestamp)) / 1000);
    this.lastTime = timestamp;
    this.update(dt);
    this.render();
    requestAnimationFrame((t) => this.loop(t));
  }
}
