export type Verb = 'walk' | 'look' | 'hand' | 'talk' | 'flirt' | 'item';
export type DebugLayer = 'none' | 'depth' | 'normals' | 'walkmask';
export type ScreenMode = 'title' | 'intro' | 'playing' | 'victory';
export type ModalTab = 'settings' | 'saves' | 'journal';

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
}

export interface ItemDef {
  id: string;
  name: string;
  description: string;
  spriteId: string;
}

export interface PlayerDef {
  name: string;
  baseHeight: number;
  speed: number;
  frameInterval: number;
  idleSprite: string;
  walkSprites: string[];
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

export interface SceneEntityDef {
  id: string;
  spriteId: string;
  frames?: string[];
  frameInterval?: number;
  pulseGlow?: {
    color: string;
    radius: number;
    speed?: number;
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
  playerStart: { x: number; y: number; facing?: 'left' | 'right' };
  ambientEffects?: AmbientEffectDef[];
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
