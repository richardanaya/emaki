import { RetroSynth } from './RetroSynth';
import { SynthEra, SynthMusicConfig } from './schema';

export class AudioManager {
  private sfxUrls: Record<string, string> = {};
  private musicUrls: Record<string, string> = {};
  private bgmEl: HTMLAudioElement | null = null;
  private currentMusicId: string | null = null;
  private unlocked = false;
  private synth = new RetroSynth();

  public sfxEnabled = true;
  public musicEnabled = true;
  public sfxVolume = 0.55;
  public musicVolume = 0.15; // Quiet era-appropriate background music

  public configure(sfx: Record<string, string>, music: Record<string, string>): void {
    this.sfxUrls = { ...sfx };
    this.musicUrls = { ...music };
  }

  public unlock(): void {
    this.synth.unlock();
    if (this.unlocked) return;
    this.unlocked = true;
    if (this.musicEnabled && this.currentMusicId && this.bgmEl && this.bgmEl.paused) {
      void this.bgmEl.play().catch(() => undefined);
    }
  }

  public setSynthEra(era: SynthEra): void {
    this.synth.setEra(era);
  }

  public setMusicEnabled(enabled: boolean): void {
    this.musicEnabled = enabled;
    this.synth.setMusicEnabled(enabled);
    if (!this.bgmEl) return;
    if (enabled) {
      this.bgmEl.volume = this.musicVolume;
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
  }

  public setVoiceEnabled(enabled: boolean): void {
    this.synth.setVoiceEnabled(enabled);
  }

  /** True when the era-machine talking heads can actually be heard right now. */
  public get isVoiceAudible(): boolean {
    return this.synth.isVoiceReady;
  }

  /**
   * Every scene gets its own quiet era-machine background music synth!
   */
  public playSceneMusic(
    sceneId: string,
    _musicId?: string,
    synthConfig?: SynthMusicConfig
  ): void {
    if (this.bgmEl) {
      this.bgmEl.pause();
      this.bgmEl = null;
    }
    this.currentMusicId = null;
    this.synth.startSceneMusic(sceneId, synthConfig);
  }

  public playMusic(musicId?: string): void {
    if (!musicId) {
      this.stopMusic();
      return;
    }
    if (this.currentMusicId === musicId && this.bgmEl) {
      if (this.musicEnabled && this.unlocked && this.bgmEl.paused) {
        void this.bgmEl.play().catch(() => undefined);
      }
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

    const el = new Audio(url);
    el.loop = true;
    el.volume = this.musicVolume;
    this.bgmEl = el;
    this.currentMusicId = musicId;

    if (this.musicEnabled && this.unlocked) {
      void el.play().catch(() => undefined);
    }
  }

  public stopMusic(): void {
    this.synth.stopMusic();
    if (this.bgmEl) {
      this.bgmEl.pause();
      this.bgmEl.currentTime = 0;
    }
    this.currentMusicId = null;
  }

  public playSfx(soundId: string): void {
    if (!this.sfxEnabled) return;
    const url = this.sfxUrls[soundId];
    if (!url) return;
    try {
      const el = new Audio(url);
      el.volume = this.sfxVolume;
      void el.play().catch(() => undefined);
    } catch {
      // ignore playback failures
    }
  }

  public playVoiceSyllable(speaker?: string, charCode?: number): void {
    this.synth.playVoiceSyllable(speaker, charCode);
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
    return this.synth.playVoice(url, onEnded);
  }

  public stopVoiceLine(): void {
    this.synth.stopVoice();
  }

  public resume(): void {
    this.synth.unlock();
  }

  public playDeathFanfare(): void {
    this.synth.playDeathFanfare();
  }
}
