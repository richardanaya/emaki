import { SynthEra, SynthMusicConfig } from './schema';

const SCALES: Record<string, number[]> = {
  pentatonic: [0, 2, 4, 7, 9],
  dorian: [0, 2, 3, 5, 7, 9, 10],
  minor: [0, 2, 3, 5, 7, 8, 10],
  major: [0, 2, 4, 5, 7, 9, 11],
  phrygian: [0, 1, 3, 5, 7, 8, 10]
};

function hashString(str: string): number {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function midiToFreq(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

export class RetroSynth {
  private ctx: AudioContext | null = null;
  private masterMusicGain: GainNode | null = null;
  private masterVoiceGain: GainNode | null = null;
  private masterSfxGain: GainNode | null = null;

  private timerId: number | null = null;
  private currentSceneKey: string | null = null;
  private stepIndex = 0;
  private nextNoteTime = 0;

  private era: SynthEra = 'adlib';
  private musicEnabled = true;
  private sfxEnabled = true;
  private voiceEnabled = true;
  private musicVolume = 0.13; // Quiet, atmospheric 1992 background music
  private musicDuck = 1.0; // Multiplier when voice-over is speaking
  private voiceVolume = 0.62; // Talking-head speech must be clearly audible
  private sfxVolume = 0.5;
  private sfxBuffers = new Map<string, AudioBuffer>();
  private sfxLoading = new Set<string>();

  // --- Voice-over playback (real TTS, processed through a 1992-era DAC chain) ---
  private voiceBuffers = new Map<string, AudioBuffer>();
  private voiceInput: GainNode | null = null;
  private voiceCrush: AudioNode | null = null;
  private voiceAnalyser: AnalyserNode | null = null;
  private voiceLevelBuf: Float32Array<ArrayBuffer> | null = null;
  private activeVoice: AudioBufferSourceNode | null = null;
  private crushLoading = false;

  private activeConfig: {
    scale: number[];
    rootMidi: number;
    tempo: number;
    seed: number;
    preset: SynthEra;
    mood: string;
    /** Chord root (scale index) per bar — the track's own harmony. */
    progression: number[];
    stepsPerBar: number;
    /** Melody offset per step of a bar, -1 = rest. */
    melodyPattern: number[];
    /** Bass offset per step of a bar, -1 = rest. */
    bassPattern: number[];
    /** Harmony offsets per step of a bar, [] = none. */
    harmonyPattern: number[];
    texture: 'arp' | 'block' | 'lead';
  } | null = null;

  private ensureContext(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    if (!this.ctx) {
      const AC =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext })
          .webkitAudioContext;
      if (!AC) return null;
      this.ctx = new AC();

      this.masterMusicGain = this.ctx.createGain();
      this.masterMusicGain.gain.value = this.musicEnabled ? this.musicVolume : 0;
      this.masterMusicGain.connect(this.ctx.destination);

      this.masterVoiceGain = this.ctx.createGain();
      this.masterVoiceGain.gain.value = this.voiceEnabled ? this.voiceVolume : 0;
      this.masterVoiceGain.connect(this.ctx.destination);

      this.masterSfxGain = this.ctx.createGain();
      this.masterSfxGain.gain.value = this.sfxEnabled ? this.sfxVolume : 0;
      this.masterSfxGain.connect(this.ctx.destination);

      this.buildVoiceChain(this.ctx);
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume().catch(() => undefined);
    }
    return this.ctx;
  }

  /**
   * A 1992 digitized-speech chain: band-limit like an 11 kHz Sound Blaster DAC,
   * then sample-and-hold decimate and quantize in an AudioWorklet.
   */
  private buildVoiceChain(ctx: AudioContext): void {
    const input = ctx.createGain();
    input.gain.value = 1.0;

    const highpass = ctx.createBiquadFilter();
    highpass.type = 'highpass';
    highpass.frequency.value = 190;
    highpass.Q.value = 0.7;

    const lowpass = ctx.createBiquadFilter();
    lowpass.type = 'lowpass';
    lowpass.frequency.value = 4900;
    lowpass.Q.value = 0.9;

    const analyser = ctx.createAnalyser();
    analyser.fftSize = 256;
    analyser.smoothingTimeConstant = 0.25;

    input.connect(highpass);
    highpass.connect(lowpass);
    lowpass.connect(analyser);
    analyser.connect(this.masterVoiceGain!);
    this.voiceInput = input;
    this.voiceAnalyser = analyser;
    this.voiceLevelBuf = new Float32Array(new ArrayBuffer(analyser.fftSize * 4));

    // Insert the crusher once the worklet module is registered; until then the
    // band-limited signal simply passes through.
    const workletCode = `
      class EraCrush extends AudioWorkletProcessor {
        constructor() { super(); this.phase = 0; this.hold = 0; }
        process(inputs, outputs) {
          const inp = inputs[0];
          const out = outputs[0];
          if (!inp || inp.length === 0) return true;
          const step = 4;
          for (let ch = 0; ch < out.length; ch++) {
            const src = inp[ch] || inp[0];
            const dst = out[ch];
            for (let n = 0; n < dst.length; n++) {
              if (this.phase % step === 0) {
                this.hold = Math.round(src[n] * 28) / 28;
              }
              dst[n] = this.hold;
              this.phase++;
            }
          }
          return true;
        }
      }
      registerProcessor('era-crush', EraCrush);
    `;

    if (!ctx.audioWorklet || this.crushLoading) return;
    this.crushLoading = true;
    const url = URL.createObjectURL(
      new Blob([workletCode], { type: 'application/javascript' })
    );
    ctx.audioWorklet
      .addModule(url)
      .then(() => {
        const crush = new AudioWorkletNode(ctx, 'era-crush', {
          numberOfInputs: 1,
          numberOfOutputs: 1,
          outputChannelCount: [1]
        });
        lowpass.disconnect();
        lowpass.connect(crush);
        crush.connect(this.voiceAnalyser!);
        this.voiceCrush = crush;
      })
      .catch(() => undefined)
      .finally(() => URL.revokeObjectURL(url));
  }

  public async preloadVoice(url: string): Promise<void> {
    if (this.voiceBuffers.has(url)) return;
    const ctx = this.ensureContext();
    if (!ctx) return;
    try {
      const res = await fetch(url);
      if (!res.ok) return;
      const data = await res.arrayBuffer();
      const buffer = await ctx.decodeAudioData(data);
      this.voiceBuffers.set(url, buffer);
    } catch {
      // A missing clip simply falls back to the synthesized voice
    }
  }

  public getVoiceDuration(url: string): number | null {
    return this.voiceBuffers.get(url)?.duration ?? null;
  }

  /** Live RMS of the voice bus, 0..1, for lip-sync. */
  public getVoiceLevel(): number {
    const analyser = this.voiceAnalyser;
    const buf = this.voiceLevelBuf;
    if (!analyser || !buf) return 0;
    analyser.getFloatTimeDomainData(buf);
    let sum = 0;
    for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
    const rms = Math.sqrt(sum / buf.length);
    return Math.min(1, rms * 4.5);
  }

  public stopVoice(): void {
    if (this.activeVoice) {
      try {
        this.activeVoice.onended = null;
        this.activeVoice.stop();
      } catch {
        // already stopped
      }
      this.activeVoice = null;
    }
  }

  /** Plays a real recorded line through the era chain. Resolves with its duration. */
  public async playVoice(url: string, onEnded?: () => void): Promise<number | null> {
    this.stopVoice();
    if (!this.voiceBuffers.has(url)) await this.preloadVoice(url);
    const buffer = this.voiceBuffers.get(url);
    const ctx = this.ctx;
    if (!buffer || !ctx || !this.voiceInput) return null;

    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.connect(this.voiceInput);
    this.activeVoice = src;
    src.onended = () => {
      if (this.activeVoice === src) this.activeVoice = null;
      onEnded?.();
    };
    src.start();
    return buffer.duration;
  }

  public get isVoiceReady(): boolean {
    return Boolean(this.ctx && this.ctx.state === 'running' && this.voiceEnabled);
  }

  public setVoiceEnabled(enabled: boolean): void {
    this.voiceEnabled = enabled;
    if (this.masterVoiceGain && this.ctx) {
      this.masterVoiceGain.gain.setTargetAtTime(
        enabled ? this.voiceVolume : 0,
        this.ctx.currentTime,
        0.02
      );
    }
  }

  public unlock(): void {
    this.ensureContext();
  }

  public setEra(era: SynthEra): void {
    this.era = era;
    if (this.activeConfig) {
      this.activeConfig.preset = era;
    }
  }

  public setMusicEnabled(enabled: boolean): void {
    this.musicEnabled = enabled;
    this.syncMusicGain();
  }

  public setMusicVolume(volume: number): void {
    this.musicVolume = Math.max(0, Math.min(1, volume)) * 0.22;
    this.syncMusicGain();
  }

  public setMusicDuck(factor: number): void {
    this.musicDuck = Math.max(0.15, Math.min(1, factor));
    this.syncMusicGain();
  }

  private syncMusicGain(): void {
    if (this.masterMusicGain && this.ctx) {
      this.masterMusicGain.gain.setTargetAtTime(
        this.musicEnabled ? this.musicVolume * this.musicDuck : 0,
        this.ctx.currentTime,
        0.06
      );
    }
  }

  public setVoiceVolume(volume: number): void {
    this.voiceVolume = Math.max(0, Math.min(1, volume)) * 0.85;
    if (this.masterVoiceGain && this.ctx) {
      this.masterVoiceGain.gain.setTargetAtTime(
        this.voiceEnabled ? this.voiceVolume : 0,
        this.ctx.currentTime,
        0.03
      );
    }
  }

  public setSfxEnabled(enabled: boolean): void {
    this.sfxEnabled = enabled;
    if (this.masterSfxGain && this.ctx) {
      this.masterSfxGain.gain.setTargetAtTime(
        enabled ? this.sfxVolume : 0,
        this.ctx.currentTime,
        0.02
      );
    }
  }

  public setSfxVolume(volume: number): void {
    this.sfxVolume = Math.max(0, Math.min(1, volume)) * 0.8;
    if (this.masterSfxGain && this.ctx) {
      this.masterSfxGain.gain.setTargetAtTime(
        this.sfxEnabled ? this.sfxVolume : 0,
        this.ctx.currentTime,
        0.02
      );
    }
  }

  public async preloadSfx(url: string): Promise<void> {
    if (this.sfxBuffers.has(url) || this.sfxLoading.has(url)) return;
    const ctx = this.ctx;
    if (!ctx) return;
    this.sfxLoading.add(url);
    try {
      const res = await fetch(url);
      if (!res.ok) return;
      const data = await res.arrayBuffer();
      const buffer = await ctx.decodeAudioData(data);
      this.sfxBuffers.set(url, buffer);
    } catch {
      // Fallback HTMLAudio playback handles undecodable or uncached clips
    } finally {
      this.sfxLoading.delete(url);
    }
  }

  /** Play a decoded SFX buffer with zero latency through the WebAudio SFX bus. */
  public playSfxBuffer(url: string, gainScale = 1.0): boolean {
    if (!this.sfxEnabled) return true;
    const ctx = this.ctx;
    const buffer = this.sfxBuffers.get(url);
    if (!ctx || ctx.state !== 'running' || !this.masterSfxGain) return false;
    if (!buffer) {
      void this.preloadSfx(url);
      return false;
    }
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    if (gainScale !== 1.0) {
      const g = ctx.createGain();
      g.gain.value = Math.max(0, Math.min(2, gainScale));
      src.connect(g);
      g.connect(this.masterSfxGain);
    } else {
      src.connect(this.masterSfxGain);
    }
    src.start();
    return true;
  }

  public startSceneMusic(sceneId: string, config?: SynthMusicConfig): void {
    const key = `${sceneId}:${JSON.stringify(config ?? {})}`;
    if (this.currentSceneKey === key && this.timerId !== null) return;
    this.currentSceneKey = key;

    const seed = config?.seed ?? hashString(sceneId);
    const scaleNames = Object.keys(SCALES);
    const scaleName = config?.scale ?? scaleNames[seed % scaleNames.length];
    const scale = SCALES[scaleName] ?? SCALES.dorian;
    const rootMidi = config?.rootMidi ?? 50 + (seed % 12); // D3..C#4
    const tempo = config?.tempo ?? 68 + (seed % 34); // 68..101 BPM
    const preset = config?.preset ?? this.era;
    const mood = config?.mood ?? 'serene';
    const meter = config?.meter ?? 4;
    const rhythm = config?.rhythm ?? 'sparse';
    const texture = config?.texture ?? 'lead';
    const stepsPerBar = meter === 3 ? 6 : 8;

    // Each scene gets its own harmonic journey; a random walk of scale degrees
    // made every scene sound like the same tune with different notes.
    const defaultProgressions: Record<string, number[]> = {
      serene: [0, 0, 5, 6],
      court: [0, 3, 4, 0],
      mystery: [0, 5, 3, 4],
      tense: [0, 0, 1, 0],
      somber: [0, 5, 3, 4]
    };
    const progression =
      config?.progression && config.progression.length > 0
        ? config.progression
        : defaultProgressions[mood] ?? [0, 3, 4, 0];

    let rng = seed || 1;
    const nextRand = () => {
      rng = (Math.imul(rng, 1664525) + 1013904223) >>> 0;
      return rng / 4294967296;
    };

    // Motif is one bar long and repeats over the changing progression, so the
    // tune stays recognisable while the harmony carries the scene.
    const melodyPattern: number[] = [];
    const bassPattern: number[] = [];
    const harmonyPattern: number[] = [];
    // Melody notes are chord-relative: 0 root, 1 third, 2 fifth, 3 root+octave
    const CHORD_TONES = [0, 2, 4, 7];

    for (let step = 0; step < stepsPerBar; step++) {
      const beat = step / 2;
      let play: boolean;
      if (rhythm === 'sparse') {
        play = beat % 4 === 0 || (beat % 2 === 0 && nextRand() > 0.3);
      } else if (rhythm === 'flow') {
        play = nextRand() > 0.22;
      } else if (rhythm === 'waltz') {
        play = beat % 1 === 0 || (beat % 0.5 === 0 && nextRand() > 0.55);
      } else {
        play = beat % 1 === 0 || (beat % 0.5 === 0 && nextRand() > 0.45);
      }
      if (play) {
        melodyPattern.push(Math.floor(nextRand() * CHORD_TONES.length));
      } else {
        melodyPattern.push(-1);
      }

      // Bass keeps the harmony honest: root on the downbeat, fifth mid-bar
      if (step === 0) bassPattern.push(-12);
      else if (meter === 4 && step === 4) bassPattern.push(-12 + (nextRand() > 0.6 ? 7 : 0));
      else if (meter === 3 && step === 3) bassPattern.push(-12 + 7);
      else bassPattern.push(-1);

      if (texture === 'arp') {
        const arp = [0, 2, 4][(step + Math.floor(nextRand() * 2)) % 3];
        harmonyPattern.push(arp);
      } else {
        harmonyPattern.push(-1);
      }
    }

    this.activeConfig = {
      scale,
      rootMidi,
      tempo,
      seed,
      preset,
      mood,
      progression,
      stepsPerBar,
      melodyPattern,
      bassPattern,
      harmonyPattern,
      texture
    };
    this.stepIndex = 0;

    if (this.timerId !== null) {
      window.clearInterval(this.timerId);
      this.timerId = null;
    }

    const ctx = this.ensureContext();
    if (ctx) {
      this.nextNoteTime = ctx.currentTime + 0.05;
    }

    this.timerId = window.setInterval(() => this.schedulerTick(), 50);
  }

  public stopMusic(): void {
    if (this.timerId !== null) {
      window.clearInterval(this.timerId);
      this.timerId = null;
    }
    this.currentSceneKey = null;
    this.activeConfig = null;
  }

  private schedulerTick(): void {
    if (!this.musicEnabled || !this.activeConfig) return;
    const ctx = this.ctx;
    if (!ctx || ctx.state !== 'running') return;

    const cfg = this.activeConfig;
    const stepDur = 60 / cfg.tempo / 2; // eighth-note steps
    while (this.nextNoteTime < ctx.currentTime + 0.16) {
      this.scheduleStep(ctx, this.nextNoteTime, stepDur, this.stepIndex);
      this.nextNoteTime += stepDur;
      this.stepIndex =
        (this.stepIndex + 1) % (cfg.stepsPerBar * cfg.progression.length);
    }
  }

  private scheduleStep(
    ctx: AudioContext,
    time: number,
    stepDur: number,
    step: number
  ): void {
    const cfg = this.activeConfig;
    if (!cfg || !this.masterMusicGain) return;

    const bar = Math.floor(step / cfg.stepsPerBar);
    const inBar = step % cfg.stepsPerBar;
    const n = cfg.scale.length;
    const chordDegree = cfg.progression[bar % cfg.progression.length];
    // Turn any scale degree into semitones, wrapping whole octaves
    const semis = (deg: number) =>
      cfg.scale[((deg % n) + n) % n] + 12 * Math.floor(deg / n);

    // Melody outlines the current chord, so the repeated motif follows the harmony
    const melTone = cfg.melodyPattern[inBar];
    if (melTone >= 0) {
      const tone = [0, 2, 4, 7][melTone % 4];
      const freq = midiToFreq(cfg.rootMidi + 12 + semis(chordDegree + tone));
      this.playEraNote(ctx, time, freq, stepDur * 1.55, 0.22, cfg.preset, 'lead');
    }

    const bassOffset = cfg.bassPattern[inBar];
    if (bassOffset !== -1) {
      const freq = midiToFreq(cfg.rootMidi - 12 + semis(chordDegree));
      this.playEraNote(ctx, time, freq, stepDur * 2.4, 0.26, cfg.preset, 'bass');
    }

    // Harmony: arpeggiated texture, or a sustained chord on the downbeat
    if (cfg.texture === 'arp') {
      const harm = cfg.harmonyPattern[inBar];
      if (harm >= 0) {
        this.playEraNote(
          ctx,
          time,
          midiToFreq(cfg.rootMidi + semis(chordDegree + harm)),
          stepDur * 0.9,
          0.075,
          cfg.preset,
          'pad'
        );
      }
    } else if (inBar === 0 || (cfg.stepsPerBar === 6 && inBar === 3)) {
      const len = stepDur * (cfg.stepsPerBar === 6 ? 2.6 : 3.4);
      this.playEraNote(
        ctx, time, midiToFreq(cfg.rootMidi + semis(chordDegree + 4)), len, 0.07, cfg.preset, 'pad'
      );
      this.playEraNote(
        ctx, time, midiToFreq(cfg.rootMidi + semis(chordDegree + 7)), len, 0.05, cfg.preset, 'pad'
      );
    }
  }

  private playEraNote(
    ctx: AudioContext,
    time: number,
    freq: number,
    dur: number,
    amp: number,
    era: SynthEra,
    role: 'lead' | 'bass' | 'pad'
  ): void {
    if (!this.masterMusicGain) return;

    // 2-operator FM synthesis (authentic AdLib OPL2 / MT-32 / PC-98 character)
    const carrier = ctx.createOscillator();
    const mod = ctx.createOscillator();
    const modGain = ctx.createGain();
    const env = ctx.createGain();
    const filter = ctx.createBiquadFilter();

    if (era === 'adlib') {
      carrier.type = role === 'bass' ? 'triangle' : 'sine';
      mod.type = 'sine';
      mod.frequency.setValueAtTime(freq * (role === 'lead' ? 2 : 1), time);
      const modIdx = role === 'lead' ? freq * 0.85 : role === 'bass' ? freq * 0.45 : freq * 0.2;
      modGain.gain.setValueAtTime(modIdx, time);
      modGain.gain.exponentialRampToValueAtTime(Math.max(1, modIdx * 0.15), time + dur);
      filter.type = 'lowpass';
      filter.frequency.setValueAtTime(role === 'bass' ? 900 : 2200, time);
    } else if (era === 'mt32') {
      carrier.type = role === 'pad' ? 'sine' : 'triangle';
      mod.type = 'triangle';
      mod.frequency.setValueAtTime(freq * 3, time);
      const modIdx = role === 'lead' ? freq * 0.4 : freq * 0.15;
      modGain.gain.setValueAtTime(modIdx, time);
      modGain.gain.exponentialRampToValueAtTime(1, time + dur);
      filter.type = 'lowpass';
      filter.frequency.setValueAtTime(2600, time);
    } else {
      // pc98 OPNA
      carrier.type = role === 'lead' ? 'square' : 'triangle';
      mod.type = 'sine';
      mod.frequency.setValueAtTime(freq * 2, time);
      modGain.gain.setValueAtTime(freq * 0.6, time);
      modGain.gain.exponentialRampToValueAtTime(1, time + dur);
      filter.type = 'lowpass';
      filter.frequency.setValueAtTime(1800, time);
    }

    carrier.frequency.setValueAtTime(freq, time);
    mod.connect(modGain);
    modGain.connect(carrier.frequency);

    const attack = role === 'pad' ? 0.08 : 0.012;
    env.gain.setValueAtTime(0.0001, time);
    env.gain.linearRampToValueAtTime(amp, time + attack);
    env.gain.exponentialRampToValueAtTime(0.0001, time + dur);

    carrier.connect(filter);
    filter.connect(env);
    env.connect(this.masterMusicGain);

    carrier.start(time);
    mod.start(time);
    carrier.stop(time + dur + 0.03);
    mod.stop(time + dur + 0.03);
  }

  /**
   * Era-machine talking head voice syllable (1992 Sound Blaster / Covox / OPL2 formant blip)
   */
  /**
   * 1992 talking-head speech: a two-formant OPL2/Covox style babble syllable.
   * Deliberately vowel-shaped so long lines read as speech rather than beeps.
   */
  public playVoiceSyllable(speaker = 'Narrator', charCode = 65, pitchHz?: number): void {
    if (!this.voiceEnabled) return;
    const ctx = this.ensureContext();
    if (!ctx || !this.masterVoiceGain) return;

    const now = ctx.currentTime;
    const lower = speaker.toLowerCase();

    // Pitch is authored per game (`ui.voices`); unknown speakers get a stable
    // hash of their name so each character still sounds like themselves.
    const baseHz = pitchHz ?? 126 + (hashString(lower) % 54);

    const pitchJitter = ((charCode % 11) - 5) * 4.5;
    const freq = Math.max(72, baseHz + pitchJitter);
    const dur = 0.075;

    // Vowel formant pairs (F1, F2) chosen per syllable for natural inflection
    const VOWELS: Array<[number, number]> = [
      [700, 1150],
      [420, 1980],
      [330, 2250],
      [520, 880],
      [390, 760]
    ];
    const [f1, f2] = VOWELS[charCode % VOWELS.length];
    const scale = baseHz / 130;

    const out = ctx.createGain();
    out.gain.setValueAtTime(0.0001, now);
    out.gain.linearRampToValueAtTime(2.6, now + 0.012);
    out.gain.setValueAtTime(2.6, now + dur * 0.62);
    out.gain.exponentialRampToValueAtTime(0.0001, now + dur);
    out.connect(this.masterVoiceGain);

    // Glottal source: sawtooth with a tiny pitch glide
    const osc = ctx.createOscillator();
    osc.type = this.era === 'pc98' ? 'square' : 'sawtooth';
    osc.frequency.setValueAtTime(freq, now);
    osc.frequency.linearRampToValueAtTime(
      freq * (charCode % 2 === 0 ? 1.09 : 0.93),
      now + dur
    );

    // F1 resonance
    const band1 = ctx.createBiquadFilter();
    band1.type = 'bandpass';
    band1.frequency.setValueAtTime(Math.min(4000, f1 * scale), now);
    band1.Q.setValueAtTime(7, now);

    // F2 resonance
    const band2 = ctx.createBiquadFilter();
    band2.type = 'bandpass';
    band2.frequency.setValueAtTime(Math.min(6000, f2 * scale), now);
    band2.Q.setValueAtTime(9, now);

    // A little unfiltered body keeps it from sounding thin on laptop speakers
    const body = ctx.createBiquadFilter();
    body.type = 'lowpass';
    body.frequency.setValueAtTime(900 * scale, now);
    const bodyGain = ctx.createGain();
    bodyGain.gain.setValueAtTime(0.55, now);

    osc.connect(band1);
    osc.connect(band2);
    osc.connect(body);
    band1.connect(out);
    band2.connect(out);
    body.connect(bodyGain);
    bodyGain.connect(out);

    osc.start(now);
    osc.stop(now + dur + 0.02);
  }

  /**
   * Classic Sierra descending minor-key death fanfare
   */
  public playDeathFanfare(): void {
    if (!this.sfxEnabled) return;
    const ctx = this.ensureContext();
    if (!ctx || !this.masterSfxGain) return;

    const now = ctx.currentTime;
    const notes = [329.63, 311.13, 293.66, 261.63, 196.0]; // E4 Eb4 D4 C4 G3
    notes.forEach((freq, i) => {
      const t = now + i * 0.18;
      const dur = i === notes.length - 1 ? 0.75 : 0.17;
      const osc = ctx.createOscillator();
      const env = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freq, t);
      env.gain.setValueAtTime(0.0001, t);
      env.gain.linearRampToValueAtTime(0.45, t + 0.015);
      env.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      osc.connect(env);
      env.connect(this.masterSfxGain!);
      osc.start(t);
      osc.stop(t + dur + 0.02);
    });
  }
}
