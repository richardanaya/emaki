import { RetroSynth } from './RetroSynth';
import { SynthEra, SynthMusicConfig } from './schema';

interface VolumeRamp {
  from: number;
  to: number;
  t: number;
  dur: number;
  stopAtEnd: boolean;
}

export class AudioManager {
  private sfxUrls: Record<string, string> = {};
  private musicUrls: Record<string, string> = {};
  private ambientUrls: Record<string, string> = {};
  private bgmEl: HTMLAudioElement | null = null;
  private ambientEl: HTMLAudioElement | null = null;
  public currentMusicId: string | null = null;
  public currentAmbientId: string | null = null;
  public unlocked = false;
  private synth = new RetroSynth();

  public sfxEnabled = true;
  public musicEnabled = true;
  public sfxVolume = 0.65;
  public musicVolume = 0.25; // Quiet era-appropriate background music
  public voiceVolume = 0.85;
  public ambientVolume = 0.35;
  private ambientSceneScale = 1.0;

  private musicDuck = 1.0;
  private musicDuckTarget = 1.0;
  private musicFade: VolumeRamp | null = null;
  private ambientFade: VolumeRamp | null = null;

  public configure(
    sfx: Record<string, string>,
    music: Record<string, string>,
    ambient?: Record<string, string>
  ): void {
    this.sfxUrls = { ...sfx };
    this.musicUrls = { ...music };
    this.ambientUrls = { ...(ambient ?? {}) };
  }

  /** True while the browser is refusing to start music without a gesture. */
  public musicBlocked = false;

  /** Try to (re)start the current track; sets musicBlocked when refused. */
  public resumeMusic(): void {
    const el = this.bgmEl;
    if (el && this.musicEnabled) {
      void el
        .play()
        .then(() => {
          this.musicBlocked = false;
          this.unlocked = true;
        })
        .catch(() => {
          this.musicBlocked = true;
        });
    }
    if (this.ambientEl && this.sfxEnabled && this.ambientEl.paused) {
      void this.ambientEl.play().catch(() => undefined);
    }
  }

  public unlock(): void {
    this.synth.unlock();
    this.unlocked = true;
    // Warm the WebAudio SFX cache in the background once unlocked.
    for (const url of Object.values(this.sfxUrls)) {
      void this.synth.preloadSfx(url);
    }
    if (this.musicEnabled && this.currentMusicId && this.bgmEl && this.bgmEl.paused) {
      this.resumeMusic();
    }
    if (this.sfxEnabled && this.currentAmbientId && this.ambientEl && this.ambientEl.paused) {
      void this.ambientEl.play().catch(() => undefined);
    }
  }

  public setSynthEra(era: SynthEra): void {
    this.synth.setEra(era);
  }

  public setVolumes(v: {
    music?: number;
    voice?: number;
    sfx?: number;
    ambient?: number;
  }): void {
    if (typeof v.music === 'number') {
      this.musicVolume = Math.max(0, Math.min(1, v.music)) * 0.45;
      this.synth.setMusicVolume(v.music);
      if (this.bgmEl && !this.musicFade) {
        this.bgmEl.volume = this.effectiveBgmVolume();
      }
    }
    if (typeof v.voice === 'number') {
      this.voiceVolume = Math.max(0, Math.min(1, v.voice));
      this.synth.setVoiceVolume(v.voice);
    }
    if (typeof v.sfx === 'number') {
      this.sfxVolume = Math.max(0, Math.min(1, v.sfx));
      this.synth.setSfxVolume(v.sfx);
    }
    if (typeof v.ambient === 'number') {
      this.ambientVolume = Math.max(0, Math.min(1, v.ambient)) * 0.55;
      if (this.ambientEl && !this.ambientFade) {
        this.ambientEl.volume = this.effectiveAmbientVolume();
      }
    }
  }

  /** Smoothly duck background music while a talking head or narrator is speaking. */
  public setVoiceDucking(speaking: boolean): void {
    const target = speaking ? 0.35 : 1.0;
    if (this.musicDuckTarget === target) return;
    this.musicDuckTarget = target;
    this.synth.setMusicDuck(target);
  }

  private effectiveBgmVolume(): number {
    return Math.max(0, Math.min(1, this.musicVolume * this.musicDuck));
  }

  private effectiveAmbientVolume(): number {
    const duck = this.musicDuck < 1 ? 0.65 : 1.0;
    return Math.max(0, Math.min(1, this.ambientVolume * this.ambientSceneScale * duck));
  }

  public setMusicEnabled(enabled: boolean): void {
    this.musicEnabled = enabled;
    this.synth.setMusicEnabled(enabled);
    if (!this.bgmEl) return;
    if (enabled) {
      this.bgmEl.volume = this.effectiveBgmVolume();
      if (this.unlocked) {
        void this.bgmEl.play().catch(() => undefined);
      }
    } else {
      this.bgmEl.pause();
    }
  }

  public setSfxEnabled(enabled: boolean): void {
    this.sfxEnabled = enabled;
    this.synth.setSfxEnabled(enabled);
    if (!this.ambientEl) return;
    if (enabled) {
      this.ambientEl.volume = this.effectiveAmbientVolume();
      if (this.unlocked) {
        void this.ambientEl.play().catch(() => undefined);
      }
    } else {
      this.ambientEl.pause();
    }
  }

  public setVoiceEnabled(enabled: boolean): void {
    this.synth.setVoiceEnabled(enabled);
  }

  /** True when the era-machine talking heads can actually be heard right now. */
  public get isVoiceAudible(): boolean {
    return this.synth.isVoiceReady;
  }

  /**
   * Play a room's soundtrack: honors a composed track (`musicId` in manifest `audio.music`)
   * with smooth crossfade; falls back to the era-machine `RetroSynth` when none is defined.
   */
  public playSceneMusic(
    sceneId: string,
    musicId?: string,
    synthConfig?: SynthMusicConfig
  ): void {
    if (musicId && this.musicUrls[musicId]) {
      this.playMusic(musicId, 0.8);
      return;
    }
    // No recorded track for this room: bow out any HTMLAudio theme under the synth.
    if (this.bgmEl) {
      this.fadeMusicTo(0, 1.2, true);
    } else {
      this.currentMusicId = null;
    }
    this.synth.startSceneMusic(sceneId, synthConfig);
  }

  /** Loop a quiet environmental soundscape (surf, wind, hearth) underneath the music. */
  public playAmbient(ambientId?: string, volumeScale = 1.0): void {
    if (!ambientId) {
      this.stopAmbient(0.7);
      return;
    }
    this.ambientSceneScale = Math.max(0, Math.min(1.5, volumeScale));
    if (this.currentAmbientId === ambientId && this.ambientEl) {
      this.ambientFade = {
        from: this.ambientEl.volume,
        to: this.effectiveAmbientVolume(),
        t: 0,
        dur: 0.6,
        stopAtEnd: false
      };
      if (this.sfxEnabled && this.ambientEl.paused) {
        void this.ambientEl.play().catch(() => undefined);
      }
      return;
    }
    const url = this.ambientUrls[ambientId] ?? this.sfxUrls[ambientId];
    if (!url) {
      this.stopAmbient(0.5);
      return;
    }
    if (this.ambientEl) {
      this.ambientEl.pause();
      this.ambientEl = null;
    }
    const el = new Audio(url);
    el.loop = true;
    el.volume = 0;
    this.ambientEl = el;
    this.currentAmbientId = ambientId;
    this.ambientFade = {
      from: 0,
      to: this.effectiveAmbientVolume(),
      t: 0,
      dur: 0.9,
      stopAtEnd: false
    };
    if (this.sfxEnabled) {
      void el.play().catch(() => undefined);
    }
  }

  public stopAmbient(fadeSeconds = 0.5): void {
    if (!this.ambientEl) {
      this.currentAmbientId = null;
      return;
    }
    if (fadeSeconds <= 0.02) {
      this.ambientEl.pause();
      this.ambientEl = null;
      this.currentAmbientId = null;
      this.ambientFade = null;
      return;
    }
    this.ambientFade = {
      from: this.ambientEl.volume,
      to: 0,
      t: 0,
      dur: fadeSeconds,
      stopAtEnd: true
    };
  }

  /** Jump the current background track to an exact volume (used for fade-ins). */
  public setMusicVolume(v: number): void {
    this.musicFade = null;
    if (!this.bgmEl) return;
    this.bgmEl.volume = Math.max(0, Math.min(1, v));
  }

  /** Ramp the current background track toward `to` over `seconds`. */
  public fadeMusicTo(to: number, seconds: number, stopAtEnd = false): void {
    if (!this.bgmEl) {
      if (stopAtEnd) this.stopMusic();
      return;
    }
    this.musicFade = {
      from: this.bgmEl.volume,
      to,
      t: 0,
      dur: Math.max(0.01, seconds),
      stopAtEnd
    };
  }

  /** Advance music ducking & fade ramps; called once per frame by the engine. */
  public tick(dt: number): void {
    // Smooth voice ducking
    if (Math.abs(this.musicDuck - this.musicDuckTarget) > 0.002) {
      const rate = this.musicDuckTarget < this.musicDuck ? 8.0 : 3.2;
      this.musicDuck += (this.musicDuckTarget - this.musicDuck) * Math.min(1, dt * rate);
      if (this.bgmEl && !this.musicFade) {
        this.bgmEl.volume = this.effectiveBgmVolume();
      }
      if (this.ambientEl && !this.ambientFade) {
        this.ambientEl.volume = this.effectiveAmbientVolume();
      }
    }

    const f = this.musicFade;
    if (f && this.bgmEl) {
      f.t = Math.min(f.dur, f.t + dt);
      const k = f.dur > 0 ? f.t / f.dur : 1;
      const vol = (f.from + (f.to - f.from) * k) * (f.stopAtEnd ? 1 : this.musicDuck);
      this.bgmEl.volume = Math.max(0, Math.min(1, vol));
      if (f.t >= f.dur) {
        this.musicFade = null;
        if (f.stopAtEnd) {
          this.bgmEl.pause();
          this.bgmEl = null;
          this.currentMusicId = null;
        }
      }
    }

    const af = this.ambientFade;
    if (af && this.ambientEl) {
      af.t = Math.min(af.dur, af.t + dt);
      const k = af.dur > 0 ? af.t / af.dur : 1;
      const vol = af.from + (af.to - af.from) * k;
      this.ambientEl.volume = Math.max(0, Math.min(1, vol));
      if (af.t >= af.dur) {
        this.ambientFade = null;
        if (af.stopAtEnd) {
          this.ambientEl.pause();
          this.ambientEl = null;
          this.currentAmbientId = null;
        }
      }
    }
  }

  public playMusic(musicId?: string, fadeInSeconds = 0): void {
    if (!musicId) {
      this.stopMusic();
      return;
    }
    if (this.currentMusicId === musicId && this.bgmEl) {
      if (this.musicEnabled && this.bgmEl.paused) this.resumeMusic();
      return;
    }

    const url = this.musicUrls[musicId];
    if (!url) {
      this.synth.startSceneMusic(musicId);
      return;
    }

    this.synth.stopMusic();
    if (this.bgmEl) {
      this.bgmEl.pause();
      this.bgmEl = null;
    }

    this.musicFade = null;
    const el = new Audio(url);
    el.addEventListener('error', () => {
      console.warn(`[emaki] music "${musicId}" failed to load: ${url}`);
    });
    el.loop = true;
    const targetVol = this.effectiveBgmVolume();
    el.volume = fadeInSeconds > 0 ? 0 : targetVol;
    this.bgmEl = el;
    this.currentMusicId = musicId;

    if (fadeInSeconds > 0) {
      this.musicFade = {
        from: 0,
        to: this.musicVolume,
        t: 0,
        dur: fadeInSeconds,
        stopAtEnd: false
      };
    }

    if (this.musicEnabled) {
      void el
        .play()
        .then(() => {
          this.musicBlocked = false;
        })
        .catch(() => {
          this.musicBlocked = true;
        });
    }
  }

  public stopMusic(): void {
    this.musicFade = null;
    this.synth.stopMusic();
    if (this.bgmEl) {
      this.bgmEl.pause();
      this.bgmEl.currentTime = 0;
    }
    this.currentMusicId = null;
  }

  public playSfx(soundId: string, volumeScale = 1.0): void {
    if (!this.sfxEnabled) return;
    const url = this.sfxUrls[soundId];
    if (!url) return;
    if (this.synth.playSfxBuffer(url, volumeScale)) return;
    try {
      const el = new Audio(url);
      el.volume = Math.max(0, Math.min(1, this.sfxVolume * volumeScale));
      void el.play().catch(() => undefined);
    } catch {
      // ignore playback failures
    }
  }

  /** Per-speaker pitch table, authored in the manifest (`ui.voices`). */
  private voicePitches = new Map<string, number>();

  public setVoicePitches(voices?: Record<string, { pitch: number }>): void {
    this.voicePitches.clear();
    for (const [name, def] of Object.entries(voices ?? {})) {
      if (typeof def?.pitch === 'number') this.voicePitches.set(name.toLowerCase(), def.pitch);
    }
  }

  public playVoiceSyllable(speaker?: string, charCode?: number): void {
    const pitch = speaker ? this.voicePitches.get(speaker.toLowerCase()) : undefined;
    this.synth.playVoiceSyllable(speaker, charCode, pitch);
  }

  // --- Recorded voice-overs (TTS lines) piped through the era-machine chain ---

  public preloadVoice(url: string): void {
    void this.synth.preloadVoice(url);
  }

  public getVoiceDuration(url: string): number | null {
    return this.synth.getVoiceDuration(url);
  }

  public getVoiceLevel(): number {
    return this.synth.getVoiceLevel();
  }

  public playVoiceLine(url: string, onEnded?: () => void): Promise<number | null> {
    this.setVoiceDucking(true);
    return this.synth.playVoice(url, () => {
      this.setVoiceDucking(false);
      onEnded?.();
    });
  }

  public stopVoiceLine(): void {
    this.setVoiceDucking(false);
    this.synth.stopVoice();
  }

  public resume(): void {
    this.synth.unlock();
  }

  public playDeathFanfare(): void {
    this.synth.playDeathFanfare();
  }
}
