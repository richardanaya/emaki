export type Verb = 'walk' | 'look' | 'hand' | 'talk' | 'flirt' | 'item';
export type InventoryVerb = 'point' | 'look' | 'use' | 'talk';
export type DebugLayer = 'none' | 'depth' | 'normals' | 'walkmask';
export type ScreenMode = 'title' | 'intro' | 'playing' | 'victory' | 'death';
export type ModalTab = 'settings' | 'saves' | 'journal';
export type SynthEra = 'adlib' | 'mt32' | 'pc98';

export interface SynthMusicConfig {
  preset?: SynthEra;
  scale?: 'pentatonic' | 'dorian' | 'minor' | 'major' | 'phrygian';
  tempo?: number;
  rootMidi?: number;
  mood?: 'serene' | 'mystery' | 'court' | 'tense' | 'somber';
  seed?: number;
  /** Scale degree of each bar's chord root — the harmony that makes a track its own. */
  progression?: number[];
  /** Beats per bar: 4 for common time, 3 for a waltz. */
  meter?: 3 | 4;
  /** Melodic character. */
  rhythm?: 'sparse' | 'flow' | 'waltz' | 'march';
  /** How the chord is voiced under the melody. */
  texture?: 'arp' | 'block' | 'lead';
}

export interface Point {
  x: number;
  y: number;
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface SpriteDef {
  url: string;
  targetSize?: number;
  /** Already-cropped talking-head bust: draw as-is instead of cropping a face. */
  bust?: boolean;
  /** Animation frames that share one canvas (keeps poses at a constant scale). */
  noTrim?: boolean;
}

export interface ItemDef {
  id: string;
  name: string;
  description: string;
  spriteId: string;
  onUse?: ActionDef[];
  onTalk?: ActionDef[];
}

export interface PlayerDef {
  name: string;
  baseHeight: number;
  speed: number;
  frameInterval: number;
  walkFps?: number;
  idleSprite: string;
  walkSprites: string[];
  /** Optional crouch-to-pick-up frames, played when using a hand on an object. */
  bendSprites?: string[];
  portraitSprite: string;
}

export interface IntroSlideDef {
  backgroundUrl: string;
  chapterTitle: string;
  portrait?: string;
  text: string;
}

export interface GameManifest {
  id: string;
  storagePrefix: string;
  title: string;
  subtitle: string;
  version: string;
  maxScore: number;
  startSceneId: string;
  initialInventory: string[];
  initialFlags: Record<string, boolean>;
  titleScreen: {
    backgroundUrl: string;
    creditText?: string;
  };
  faviconUrl?: string;
  introSlides?: IntroSlideDef[];
  ui: {
    inventoryTitle: string;
    scoreLabel: string;
    progressLabel?: string;
    verbLabels: Record<string, string>;
    mobileVerbLabels?: Record<string, string>;
    defaultMessages: {
      look: string;
      hand: string;
      talk: string;
      flirt: string;
      useItem: string;
    };
    /** Recorded narrator clips for the generic replies above (no more synth babble). */
    defaultVoice?: {
      look?: string;
      hand?: string;
      talk?: string;
      flirt?: string;
      useItem?: string;
    };
  };
  player: PlayerDef;
  sprites: Record<string, SpriteDef>;
  audio: {
    sfx: Record<string, string>;
    music: Record<string, string>;
  };
  items: Record<string, ItemDef>;
  scenes: Record<string, string>;
  sceneNames?: Record<string, string>;
  progressBadges?: Array<{ flag: string; label: string }>;
}

export interface PointLightDef {
  x: number;
  y: number;
  r: number;
  g: number;
  b: number;
  radius: number;
  power: number;
}

export interface LayerDef {
  id: string;
  url: string;
  sortY: number;
  splitY?: {
    threshold: number;
    topSortY: number;
    bottomSortY: number;
  };
}

export interface WalkmaskTweaks {
  cyanBridgeTrimStartX?: number;
  cyanBridgeTrimBottomPx?: number;
  walkablePatches?: Rect[];
}

export interface SceneAssetsDef {
  baseBg: string;
  depth?: string;
  normals?: string;
  walkmask?: string;
  walkmaskTweaks?: WalkmaskTweaks;
  lights?: PointLightDef[];
  layers?: LayerDef[];
}

/**
 * A hand-authored passage the player walks as a lane instead of trusting the walk
 * grid: stairs, gatehouses, and any spot split by a narrow gap. `a` and `b` are the
 * two mouths of the passage and `lane` is the route between them (a → b order), so
 * the same route works in either direction.
 */
export interface AutoWalkPassageDef {
  id?: string;
  /** One mouth of the passage (the beach end of the cliff stairs). */
  a: Point;
  /** The other mouth (the castle end of the cliff stairs). */
  b: Point;
  /** Waypoints walked between `a` and `b`, in a → b order. */
  lane: Point[];
  /** A click within this many px of a mouth uses the passage (default 20). */
  radius?: number;
  /** The player counts as standing on the lane within this many px (default 16). */
  onLane?: number;
}

export interface SceneEntityDef {
  id: string;
  spriteId: string;
  frames?: string[];
  frameInterval?: number;
  /**
   * Legacy soft radial glow. Prefer `glint`: a blurred sphere is not 1992 VGA art.
   * Kept only so older scenes keep loading.
   */
  pulseGlow?: {
    color: string;
    radius: number;
    speed?: number;
  };
  /**
   * Occasional hard-edged pixel sparkle drawn over the sprite — a signet ring
   * catching the light. Frames flash in order once per cycle, then the item sits
   * dark again. No gradients, no scaling glow.
   */
  glint?: {
    /** Sparkle frames, shown one after another (usually 2: a bright flash, then a fade). */
    sprites: string[];
    /** Offset from the entity's x, in logical 320x200 px. */
    x?: number;
    /** Offset from the sprite's top edge, in logical 320x200 px. */
    y?: number;
    /** Drawn size in 640x400 render px (default: the sprite's own width). */
    size?: number;
    /** Seconds per full cycle, including the dark pause (default 3.4). */
    period?: number;
    /** Seconds each glint frame stays on screen (default 0.12). */
    frameInterval?: number;
    /** Dark pause at the start of every cycle (default 0.5). */
    delay?: number;
  };
  x: number;
  y: number;
  height: number;
  sortY: number;
  shadow?: boolean;
  visibleIfFlag?: string;
  hiddenIfFlag?: string;
}

export type AmbientEffectDef =
  | { type: 'petals'; count: number; color: string }
  | { type: 'koi'; x: number; y: number; rangeX: number; rangeY: number; color: string };

export interface ConditionDef {
  flag?: string;
  notFlag?: string;
  hasItem?: string;
  notHasItem?: string;
}

export interface DialogueChoiceDef {
  label: string;
  condition?: ConditionDef;
  actions: ActionDef[];
}

export type ActionDef =
  | {
      type: 'say';
      speaker?: string;
      portrait?: string;
      text: string;
      /** Recorded voice-over for this line, relative to the game folder. */
      audio?: string;
      choices?: DialogueChoiceDef[];
    }
  | { type: 'addScore'; points: number; onceFlag?: string }
  | { type: 'giveItem'; itemId: string }
  | { type: 'removeItem'; itemId: string }
  | { type: 'setFlag'; key: string; value?: boolean }
  | { type: 'playSound'; sound: string }
  | {
      type: 'changeScene';
      sceneId: string;
      spawnX?: number;
      spawnY?: number;
      facing?: 'left' | 'right';
    }
  | {
      type: 'if';
      condition: ConditionDef;
      then: ActionDef[];
      else?: ActionDef[];
    }
  | {
      type: 'walkTo';
      x: number;
      y: number;
      facing?: 'left' | 'right';
    }
  | {
      type: 'die';
      title?: string;
      message: string;
      portrait?: string;
      sound?: string;
    }
  | {
      type: 'victory';
      title: string;
      subtitle: string;
      lines: string[];
    }
  | { type: 'closeDialogue' };

export interface HotspotDef {
  id: string;
  name: string;
  kind?: 'person' | 'object' | 'exit';
  bounds: Rect;
  walkTo?: Point;
  facing?: 'left' | 'right';
  visibleIfFlag?: string;
  hiddenIfFlag?: string;
  onWalk?: ActionDef[];
  onLook?: ActionDef[];
  onHand?: ActionDef[];
  onTalk?: ActionDef[];
  onFlirt?: ActionDef[];
  onUseItem?: Record<string, ActionDef[]>;
}

export interface SceneDefinition {
  id: string;
  name: string;
  musicId?: string;
  musicSynth?: SynthMusicConfig;
  scaleMode?: 'perspective' | 'fixed';
  fixedScale?: number;
  playerStart: { x: number; y: number; facing?: 'left' | 'right' };
  ambientEffects?: AmbientEffectDef[];
  /** Authored passages walked automatically from either end. */
  autoWalk?: AutoWalkPassageDef[];
  assets: SceneAssetsDef;
  entities?: SceneEntityDef[];
  onEnter?: ActionDef[];
  hotspots: HotspotDef[];
}

export interface EngineSettings {
  musicEnabled: boolean;
  sfxEnabled: boolean;
  twilightMode: boolean;
  crtEnabled: boolean;
  debugLayer: DebugLayer;
  /** Era-machine talking heads speak dialogue lines out loud. */
  talkingHeads: boolean;
  /** Print dialogue as on-screen text as well (off = voice only). */
  showDialogueText: boolean;
  synthEra: SynthEra;
  autoHideTopBar: boolean;
}

export interface SaveFile {
  gameId: string;
  version: string;
  savedAt: string;
  sceneId: string;
  sceneName: string;
  score: number;
  maxScore: number;
  inventory: string[];
  flags: Record<string, boolean>;
  player: {
    x: number;
    y: number;
    facing: 'left' | 'right';
  };
}
