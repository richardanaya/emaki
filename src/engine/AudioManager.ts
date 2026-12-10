export class AudioManager {
  private sfxUrls: Record<string, string> = {};
  private musicUrls: Record<string, string> = {};
  private bgmEl: HTMLAudioElement | null = null;
  private currentMusicId: string | null = null;
  private unlocked = false;

  public sfxEnabled = true;
  public musicEnabled = true;
  public sfxVolume = 0.6;
  public musicVolume = 0.35;

  public configure(sfx: Record<string, string>, music: Record<string, string>): void {
    this.sfxUrls = { ...sfx };
    this.musicUrls = { ...music };
  }

  public unlock(): void {
    if (this.unlocked) return;
    this.unlocked = true;
    if (this.musicEnabled && this.currentMusicId && this.bgmEl && this.bgmEl.paused) {
      void this.bgmEl.play().catch(() => undefined);
    }
  }

  public setMusicEnabled(enabled: boolean): void {
    this.musicEnabled = enabled;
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
    if (!url) return;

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
}
