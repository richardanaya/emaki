export type Verb = 'walk' | 'look' | 'hand' | 'talk' | 'flirt' | 'item';
export type InventoryVerb = 'point' | 'look' | 'use' | 'talk';
export type DebugLayer = 'none' | 'depth' | 'normals' | 'walkmask';
export type ScreenMode =
  | 'boot'
  | 'title'
  | 'intro'
  | 'playing'
  | 'cutscene'
  | 'victory'
  | 'death';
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

/**
 * One screen of the startup sequence shown before the main menu (`KQ6`-style
 * copyright page → maker screen → menu intro), each fading in and out.
 */
export interface BootScreenTextDef {
  text: string;
  /** Render-space X in 640x400; default is horizontally centred. */
  x?: number;
  /** Render-space Y in 640x400. */
  y?: number;
  scale?: number;
  color?: string;
  shadow?: string;
  align?: 'left' | 'center' | 'right';
  /** Seconds after the screen appears before this line fades in. */
  delay?: number;
  /** Scrim painted behind the line (e.g. "rgba(6,8,14,0.72)") so art stays readable. */
  backdrop?: string;
}

export interface BootScreenDef {
  id?: string;
  /** Full-frame artwork (usually `assets/boot/*.png`). */
  background?: string;
  /** Solid fill used when no background art is given. */
  color?: string;
  /** Manifest `audio.music` key to play while this screen is up. */
  music?: string;
  /** Manifest `audio.sfx` key fired when the screen appears. */
  sound?: string;
  /** Total seconds on screen. Ignored when `waitForClick` is set. */
  duration?: number;
  fadeIn?: number;
  fadeOut?: number;
  /** Seconds fully visible; defaults to `duration - fadeIn - fadeOut`. */
  hold?: number;
  /** Stay on this screen until the player clicks (used for the menu intro). */
  waitForClick?: boolean;
  /** Allow click/space to jump past this screen (default true). */
  skippable?: boolean;
  lines?: BootScreenTextDef[];
}

/** Optional engine features a game may switch off to fit its own tone. */
export interface GameFeatures {
  /** Show the Flirt tool and allow `onFlirt` interactions (default true). */
  flirt?: boolean;
  /** Render the first letter of a line as an illuminated scroll initial (default true). */
  illuminatedInitials?: boolean;
}

/** Chrome wording a game may rename (defaults are the classic Sierra labels). */
export type UiLabelKey =
  | 'newGame'
  | 'continueGame'
  | 'loadGame'
  | 'settings'
  | 'quit'
  | 'restart'
  | 'restore'
  | 'save'
  | 'close'
  | 'optionsTitle'
  | 'tabSettings'
  | 'tabSaves'
  | 'itemSlot'
  | 'loading'
  | 'skipIntro'
  | 'beginJourney'
  | 'nextSlide'
  | 'yes'
  | 'no';

export interface UiVoiceDef {
  /** Base pitch in Hz for the era-machine voice babble. */
  pitch: number;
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
  features?: GameFeatures;
  /** Optional sweet-talk before quitting to the main menu. */
  quitPrompt?: QuitPromptDef;
  introSlides?: IntroSlideDef[];
  /** Startup screens shown before the main menu, fade-in/fade-out, in order. */
  bootScreens?: BootScreenDef[];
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
    /** Per-speaker voice pitch for the OPL2/Covox babble fallback. */
    voices?: Record<string, UiVoiceDef>;
    /** Overrides for engine chrome (title menu, options, loading badge...). */
    labels?: Partial<Record<UiLabelKey, string>>;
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
  | { type: 'koi'; x: number; y: number; rangeX: number; rangeY: number; color: string };

export type CutsceneEase = 'linear' | 'in' | 'out' | 'inOut';

/**
 * A performer in a cutscene. `spriteId` may be the literal `player`, which resolves
 * to the manifest player sprite set (idle + walk frames + portrait).
 */
export interface CutsceneActorDef {
  id: string;
  spriteId: string;
  walkSprites?: string[];
  /** Which way the sprite art itself looks (default 'right'; mirrored for 'left'). */
  artFacing?: 'left' | 'right';
  portrait?: string;
  /** Ground-contact point in logical 320x200 space. */
  x: number;
  y: number;
  /** Drawn height in logical px (a standing nobleman is ~53 at the deepest). */
  height: number;
  facing?: 'left' | 'right';
  walkFps?: number;
  alpha?: number;
  hidden?: boolean;
  /** Draw over the whole scene (wave crests, splash FX) instead of Y-sorted. */
  overlay?: boolean;
  sortY?: number;
}

export interface CutsceneTweenDef {
  actor: string;
  x?: number;
  y?: number;
  height?: number;
  alpha?: number;
  facing?: 'left' | 'right';
  /** Swap the actor's sprite (bend, kneel, collapse...). */
  spriteId?: string;
  /** Seconds; 0 or omitted = instant. */
  duration?: number;
  ease?: CutsceneEase;
  /** Route walked in a → b order; overrides straight-line x/y interpolation. */
  lane?: Point[];
  /** Hide the actor when the tween completes. */
  hideAtEnd?: boolean;
}

export type CutsceneEffectDef =
  | { type: 'fade'; direction: 'in' | 'out'; duration?: number }
  | { type: 'flash'; color?: string; duration?: number }
  | { type: 'camera'; x?: number; y?: number; zoom?: number; duration?: number }
  | { type: 'music'; sceneId?: string; stop?: boolean }
  | { type: 'sound'; sound: string };

export interface CutsceneStepDef {
  /** Seconds from cutscene start. */
  at: number;
  tween?: CutsceneTweenDef[];
  say?: {
    speaker?: string;
    text: string;
    portrait?: string;
    audio?: string;
  };
  /** Ordinary actions (setFlag, playSound, giveItem...). `die`/`victory` belong in `then`. */
  actions?: ActionDef[];
  effects?: CutsceneEffectDef[];
}

export interface CutsceneDef {
  /** Perform on this scene's backdrop (loaded, never entered). Defaults to the current scene. */
  sceneId?: string;
  /** Or a one-off painted backdrop image, relative to the game folder. */
  background?: string;
  /** Cinema bars (default true). */
  letterbox?: boolean;
  /** Seconds to hold the final frame before handing over (default 0.8). */
  hold?: number;
  /** A click jumps to the end of the timeline. */
  skippable?: boolean;
  actors?: CutsceneActorDef[];
  steps: CutsceneStepDef[];
  then:
    | { type: 'die'; title?: string; message: string; portrait?: string; sound?: string }
    | {
        type: 'victory';
        title: string;
        subtitle: string;
        lines: string[];
        /** The cutscene already staged the keepsake, so the flourish is off unless asked. */
        showRose?: boolean;
        crest?: string;
      }
    | { type: 'resume' };
}

export interface ConditionDef {
  flag?: string;
  notFlag?: string;
  hasItem?: string;
  notHasItem?: string;
}

/**
 * Confirmation shown when the player chooses QUIT from a pause menu, so a game
 * can gently tease them (KQ6: "Taking off your adventurer's hat so soon?").
 */
export interface QuitPromptDef {
  speaker?: string;
  portrait?: string;
  text: string;
  /** Recorded voice-over, relative to the game folder. */
  audio?: string;
  yesLabel?: string;
  noLabel?: string;
  /** Show the full line immediately while the voice plays (default true). */
  instant?: boolean;
  /** Runs before quitting to the title screen (defaults to saving + quitting). */
  yesActions?: ActionDef[];
  noActions?: ActionDef[];
}

export interface DialogueChoiceDef {
  label: string;
  condition?: ConditionDef;
  actions: ActionDef[];
}

/**
 * One question the player can put to a person, offered from a conversation hub
 * that stays open until they are done (the KQ6 "ask about…" menu). Each choice
 * runs its actions, then the menu comes back with that topic spent, so a long
 * interrogation is a list of topics instead of a tree of nested `say` actions.
 */
export interface DialogueTopicDef {
  id: string;
  /** Text shown in the menu, e.g. "Ask about the lighthouse". */
  label: string;
  condition?: ConditionDef;
  /** Spend this topic after it is asked (default true). */
  once?: boolean;
  /** A shorter reply if the player asks twice; `once: false` topics use `actions`. */
  actions: ActionDef[];
  /** Overrides `label` in the hub once the topic has been asked (optional). */
  askedLabel?: string;
}

export type ActionDef =
  | {
      type: 'say';
      speaker?: string;
      portrait?: string;
      text: string;
      /** Recorded voice-over for this line, relative to the game folder. */
      audio?: string;
      /** Show the whole line at once instead of revealing it with the voice. */
      instant?: boolean;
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
      /** Play the engine's floating keepsake flourish over the ending art (default true). */
      showRose?: boolean;
      /** Sprite drawn as the plaque crest (game data decides, never the engine). */
      crest?: string;
    }
  | { type: 'closeDialogue' }
  /** Hold the script for a beat (seconds). Runs while the world keeps animating. */
  | { type: 'wait'; seconds: number }
  /** Start these actions alongside the rest of the list instead of before it. */
  | { type: 'parallel'; actions: ActionDef[] }
  | { type: 'cutscene'; cutscene: CutsceneDef }
  /** Leave the game for the main menu (optionally autosaving first). */
  | { type: 'quitToTitle'; save?: boolean };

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
  /** Display name and portrait of the person, for their talking head. */
  speaker?: string;
  portrait?: string;
  onHand?: ActionDef[];
  onTalk?: ActionDef[];
  onFlirt?: ActionDef[];
  onUseItem?: Record<string, ActionDef[]>;
  /**
   * Conversation hub for `kind: 'person'` hotspots. Talk opens the prompt, then the
   * topic menu, and returns to it after every answer until the player leaves.
   */
  topics?: DialogueTopicDef[];
  /** What the person says when the topic menu opens (default: "What would you like to ask about?"). */
  topicPrompt?: string;
  /** The line spoken when the player closes the topic menu. */
  topicsEnd?: string;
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
  /**
   * A pool of scene-specific shrugs ("The reeds have nothing to say.") used before
   * the game-wide default reply, so every room can have its own voice.
   */
  verbFallbacks?: Partial<Record<'look' | 'hand' | 'talk' | 'flirt' | 'useItem', string[]>>;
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
