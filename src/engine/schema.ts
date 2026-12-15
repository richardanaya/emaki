export type Verb = 'walk' | 'look' | 'hand' | 'talk' | 'flirt' | 'item';
export type InventoryVerb = 'point' | 'look' | 'use' | 'talk';
export type DebugLayer = 'none' | 'depth' | 'normals' | 'walkmask';
export type Facing = 'left' | 'right' | 'up' | 'down';
export type TransitionKind = 'fade' | 'cut' | 'iris' | 'wipeLeft' | 'wipeRight';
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
  /** Custom scripted response when inspecting this item in inventory (LOOK). */
  onLook?: ActionDef[];
  onUse?: ActionDef[];
  onTalk?: ActionDef[];
  /** Item-on-item combining inside inventory (KQ6-style: click item A onto item B). */
  onUseItem?: Record<string, ActionDef[]>;
}

export interface NamedAnimationDef {
  frames: string[];
  fps?: number;
  loop?: boolean;
}

export interface PlayerDef {
  name: string;
  baseHeight: number;
  speed: number;
  frameInterval: number;
  walkFps?: number;
  idleSprite: string;
  walkSprites: string[];
  /** Optional 4-directional sprites for walking away from (up) or toward (down) the camera. */
  idleUpSprite?: string;
  idleDownSprite?: string;
  walkUpSprites?: string[];
  walkDownSprites?: string[];
  /** Optional crouch-to-pick-up frames, played when using a hand on an object. */
  bendSprites?: string[];
  /** Named one-shot/looping character animations triggered via `playAnim` (reach, knock, drink...). */
  animations?: Record<string, NamedAnimationDef>;
  /** Optional SFX key played softly on walk stride steps. */
  footstepSound?: string;
  portraitSprite: string;
  /** Optional KQ6 self-interaction hooks when the player clicks on the protagonist. */
  onLook?: ActionDef[];
  onHand?: ActionDef[];
  onTalk?: ActionDef[];
  onFlirt?: ActionDef[];
  onUseItem?: Record<string, ActionDef[]>;
}

export interface IntroSlideDef {
  backgroundUrl: string;
  chapterTitle: string;
  portrait?: string;
  text: string;
  /** Optional recorded narration clip for this prologue slide. */
  audio?: string;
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
  /** Pause behind a CLICK TO BEGIN gate if autoplay blocks this screen's music (default true). */
  audioGate?: boolean;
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
  | 'tabJournal'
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
  /** Optional initial numeric counters/variables for multi-step puzzles. */
  initialVars?: Record<string, number>;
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
    /** Optional looping environmental soundscapes (surf, wind, hearth, crowd). */
    ambient?: Record<string, string>;
  };
  items: Record<string, ItemDef>;
  /** Optional KQ6-style modal close-ups, readable books, and Magic Map overlays. */
  insets?: Record<string, InsetDef>;
  /** Optional Sierra-style red-lens tiered Hint Book accessible from the top bar, H, or Gamepad X. */
  hintBook?: HintBookDef;
  scenes: Record<string, string>;
  sceneNames?: Record<string, string>;
  progressBadges?: Array<{ flag: string; label: string }>;
}

export interface HintEntryDef {
  id: string;
  question: string;
  /** Progressive hint tiers (typically 2-3: subtle nudge -> clear pointer -> direct answer). */
  hints: string[];
  /** Optional condition for when this question is shown. */
  condition?: ConditionDef;
  /** Optional condition marking this question as already solved in-game. */
  solvedWhen?: ConditionDef;
}

export interface HintSectionDef {
  id: string;
  title: string;
  /** Optional scene id: opening the Hint Book jumps straight to the matching room chapter. */
  sceneId?: string;
  /** Optional condition for showing this section. */
  condition?: ConditionDef;
  entries: HintEntryDef[];
}

export interface HintBookDef {
  title?: string;
  subtitle?: string;
  /** Text printed on the physical crimson decoder card (default "RED LENS"). */
  lensLabel?: string;
  sections: HintSectionDef[];
}

export interface InsetHotspotDef {
  id: string;
  name: string;
  /** Bounds in inset local coordinates (0..448 × 0..248 render space). */
  bounds: Rect;
  condition?: ConditionDef;
  onLook?: ActionDef[];
  onHand?: ActionDef[];
  onTalk?: ActionDef[];
  onUseItem?: Record<string, ActionDef[]>;
}

export interface InsetBookPageDef {
  title?: string;
  /** Optional sprite id or game-relative image URL shown beside/above the text. */
  image?: string;
  text: string;
  audio?: string;
}

export interface InsetMapPinDef {
  id: string;
  label: string;
  /** Coordinates inside the map image (0..448 × 0..248 render space). */
  x: number;
  y: number;
  sceneId: string;
  spawnX?: number;
  spawnY?: number;
  facing?: Facing;
  condition?: ConditionDef;
  /** Optional custom actions instead of direct scene jump. */
  actions?: ActionDef[];
}

export type InsetDef =
  | {
      kind: 'closeup';
      title?: string;
      /** Game-relative image URL or sprite id drawn inside the inset frame. */
      background: string;
      hotspots?: InsetHotspotDef[];
      onClose?: ActionDef[];
    }
  | {
      kind: 'book';
      title: string;
      pages: InsetBookPageDef[];
      onClose?: ActionDef[];
    }
  | {
      kind: 'map';
      title: string;
      /** Game-relative image URL drawn as the world/island map backdrop. */
      background: string;
      pins: InsetMapPinDef[];
      onClose?: ActionDef[];
    };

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

export interface EntityStateDef {
  spriteId?: string;
  frames?: string[];
  frameInterval?: number;
  /** When false, holds on the last frame once played (default true). */
  loop?: boolean;
}

export interface SceneEntityDef {
  id: string;
  spriteId: string;
  frames?: string[];
  frameInterval?: number;
  /** Named animation states switchable at runtime via `setEntityState`. */
  states?: Record<string, EntityStateDef>;
  initialState?: string;
  facing?: 'left' | 'right';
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
  condition?: ConditionDef;
}

export type AmbientEffectDef =
  | { type: 'koi'; x: number; y: number; rangeX: number; rangeY: number; color: string }
  | {
      type: 'particles';
      style: 'petals' | 'fireflies' | 'snow' | 'rain' | 'embers' | 'dust';
      count?: number;
      color?: string;
      bounds?: Rect;
      sortY?: number;
    }
  | {
      type: 'waterShimmer';
      bounds: Rect;
      color?: string;
      speed?: number;
      sortY?: number;
    };

export interface TriggerZoneDef {
  id: string;
  /** Logical 320x200 rect; fires when the player's feet step inside it. */
  bounds: Rect;
  /** Optional screen-edge shorthand ('left'|'right'|'top'|'bottom'). */
  edge?: 'left' | 'right' | 'top' | 'bottom';
  /** If true, fires only once per playthrough (tracked via flag `trigger_<scene>_<id>`). */
  once?: boolean;
  condition?: ConditionDef;
  onEnter: ActionDef[];
}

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
  | { type: 'shake'; intensity?: number; duration?: number }
  | { type: 'camera'; x?: number; y?: number; zoom?: number; duration?: number }
  | { type: 'music'; sceneId?: string; musicId?: string; stop?: boolean }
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

export interface VarCompareDef {
  key: string;
  value: number;
}

export interface ConditionDef {
  flag?: string;
  notFlag?: string;
  hasItem?: string;
  notHasItem?: string;
  /** True when the scene has been visited at least once. */
  visited?: string;
  notVisited?: string;
  /** Numeric counter comparisons. */
  varEq?: VarCompareDef;
  varNeq?: VarCompareDef;
  varGt?: VarCompareDef;
  varGte?: VarCompareDef;
  varLt?: VarCompareDef;
  varLte?: VarCompareDef;
  /** Compound boolean combinators. */
  all?: ConditionDef[];
  any?: ConditionDef[];
  not?: ConditionDef;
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
      /** Optional portrait expression suffix (tries `<portrait>_<expression>` first). */
      expression?: string;
      text: string;
      /** Recorded voice-over for this line, relative to the game folder. */
      audio?: string;
      /** Show the whole line at once instead of revealing it with the voice. */
      instant?: boolean;
      /** Override auto-advance behavior for this voiced line. */
      autoAdvance?: boolean;
      choices?: DialogueChoiceDef[];
    }
  | { type: 'addScore'; points: number; onceFlag?: string }
  | { type: 'giveItem'; itemId: string }
  | { type: 'removeItem'; itemId: string }
  | { type: 'setFlag'; key: string; value?: boolean }
  | { type: 'setVar'; key: string; value: number }
  | { type: 'incVar'; key: string; by?: number }
  | { type: 'playSound'; sound: string }
  | { type: 'playMusic'; musicId?: string; fade?: number }
  | { type: 'playAmbient'; ambientId?: string; volume?: number }
  | { type: 'shake'; intensity?: number; duration?: number }
  | { type: 'playAnim'; anim: string; facing?: Facing }
  | { type: 'setEntityState'; entityId: string; state: string }
  | {
      type: 'moveEntity';
      entityId: string;
      x: number;
      y: number;
      duration?: number;
      facing?: 'left' | 'right';
      sortY?: number;
    }
  | { type: 'openInset'; insetId: string }
  | { type: 'closeInset' }
  | { type: 'cycle'; key: string; choices: ActionDef[][] }
  | { type: 'random'; choices: ActionDef[][] }
  | {
      type: 'changeScene';
      sceneId: string;
      spawnX?: number;
      spawnY?: number;
      facing?: Facing;
      transition?: TransitionKind;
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
      facing?: Facing;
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
  facing?: Facing;
  visibleIfFlag?: string;
  hiddenIfFlag?: string;
  condition?: ConditionDef;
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
  topicPromptAudio?: string;
  /** The line spoken when the player closes the topic menu. */
  topicsEnd?: string;
  topicsEndAudio?: string;
}

export interface SceneDefinition {
  id: string;
  name: string;
  musicId?: string;
  musicSynth?: SynthMusicConfig;
  /** Looping ambient soundscape key (`audio.ambient` or `audio.sfx`). */
  ambientAudio?: string;
  ambientVolume?: number;
  /** Default scene-entry transition style (default 'fade'). */
  transition?: TransitionKind;
  scaleMode?: 'perspective' | 'fixed';
  fixedScale?: number;
  /** Scale player walk velocity by perspective depth so distant movement feels natural (default true). */
  walkSpeedScaleByDepth?: boolean;
  playerStart: { x: number; y: number; facing?: Facing };
  /** Optional scene-local sprites loaded on demand when entering this scene. */
  sprites?: Record<string, SpriteDef>;
  ambientEffects?: AmbientEffectDef[];
  /** Walk-triggered regions and screen-edge exits. */
  triggers?: TriggerZoneDef[];
  /**
   * A pool of scene-specific shrugs ("The reeds have nothing to say.") used before
   * the game-wide default reply, so every room can have its own voice.
   */
  verbFallbacks?: Partial<Record<'look' | 'hand' | 'talk' | 'flirt' | 'useItem', string[]>>;
  /** Authored passages walked automatically from either end. */
  autoWalk?: AutoWalkPassageDef[];
  assets: SceneAssetsDef;
  entities?: SceneEntityDef[];
  /** Runs ONLY the very first time the player enters this scene. */
  onFirstEnter?: ActionDef[];
  /** Runs on every normal entry to this scene (not on save restore). */
  onEnter?: ActionDef[];
  /** Optional actions run when restoring a save inside this scene. */
  onRestore?: ActionDef[];
  hotspots: HotspotDef[];
}

export interface DialogueLogEntry {
  speaker: string;
  text: string;
  sceneName: string;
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
  /** Smoothly auto-advance voiced lines when speech ends (KQ6 CD pacing). */
  autoAdvanceVoice?: boolean;
  /** Independent channel volumes (0..1). */
  musicVolume?: number;
  voiceVolume?: number;
  sfxVolume?: number;
  ambientVolume?: number;
}

export interface SaveFile {
  gameId: string;
  version: string;
  savedAt: string;
  /** Optional user-friendly slot title (e.g. "Shipwrecked Shore — 45 pts"). */
  label?: string;
  sceneId: string;
  sceneName: string;
  score: number;
  maxScore: number;
  inventory: string[];
  flags: Record<string, boolean>;
  vars?: Record<string, number>;
  visitedScenes?: string[];
  fallbackTurns?: Record<string, number>;
  cycleTurns?: Record<string, number>;
  entityStates?: Record<string, Record<string, string>>;
  journal?: DialogueLogEntry[];
  player: {
    x: number;
    y: number;
    facing: Facing;
  };
}
