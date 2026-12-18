import type { EffectsConfig, RollNote, TrackConfig } from "./types";

const INSTRUMENT_COLORS: string[] = [
  "#ff5b7a", "#4ad295", "#38bdf8", "#f5b942", "#c084fc", "#fb923c",
  "#2dd4bf", "#f472b6", "#a3e635", "#60a5fa", "#fbbf24", "#e879f9",
];

export function colorForInstrument(instrument: string, allInstruments: string[]): string {
  const idx = allInstruments.indexOf(instrument);
  if (idx >= 0) return INSTRUMENT_COLORS[idx % INSTRUMENT_COLORS.length];
  let hash = 0;
  for (let i = 0; i < instrument.length; i++) hash = (hash * 31 + instrument.charCodeAt(i)) | 0;
  return INSTRUMENT_COLORS[Math.abs(hash) % INSTRUMENT_COLORS.length];
}

function midiToFreq(pitch: number): number {
  return 440 * Math.pow(2, (pitch - 69) / 12);
}

export class StudioAudioEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private analyser: AnalyserNode | null = null;
  private lowEq: BiquadFilterNode | null = null;
  private highEq: BiquadFilterNode | null = null;
  private compressor: DynamicsCompressorNode | null = null;
  private streamDest: MediaStreamAudioDestinationNode | null = null;
  private activeNodes: AudioNode[] = [];
  private schedulerTimer: number | null = null;
  private playing = false;
  private startWallTime = 0;
  private startOffsetSec = 0;
  private scheduledUntil = 0;
  private loopEndSec = 16;
  private loopEnabled = false;
  private notes: RollNote[] = [];
  private trackMap: Record<string, TrackConfig> = {};
  private metronomeEnabled = false;
  private bpm = 120;
  private beatsPerBar = 4;
  private lastMetronomeBeat = -1;
  private noiseBuffer: AudioBuffer | null = null;

  private ensureContext(): AudioContext {
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new AudioCtx();
      this.lowEq = this.ctx.createBiquadFilter();
      this.lowEq.type = "lowshelf";
      this.lowEq.frequency.value = 220;

      this.highEq = this.ctx.createBiquadFilter();
      this.highEq.type = "highshelf";
      this.highEq.frequency.value = 4500;

      this.compressor = this.ctx.createDynamicsCompressor();
      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = 0.85;

      this.analyser = this.ctx.createAnalyser();
      this.analyser.fftSize = 256;

      this.lowEq.connect(this.highEq);
      this.highEq.connect(this.compressor);
      this.compressor.connect(this.masterGain);
      this.masterGain.connect(this.analyser);
      this.analyser.connect(this.ctx.destination);

      // Pre-build noise buffer for drum synthesis
      const buf = this.ctx.createBuffer(1, this.ctx.sampleRate * 0.5, this.ctx.sampleRate);
      const data = buf.getChannelData(0);
      for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
      this.noiseBuffer = buf;
    }
    if (this.ctx.state === "suspended") {
      void this.ctx.resume();
    }
    return this.ctx;
  }

  public applyEffects(eff: EffectsConfig) {
    if (!this.lowEq || !this.highEq) return;
    this.lowEq.gain.value = eff.eq_low_db;
    this.highEq.gain.value = eff.eq_high_db;
  }

  public getAnalyser(): AnalyserNode | null {
    return this.analyser;
  }

  /** Expose live AudioContext media stream so MediaRecorder captures real Web Audio output. */
  public getMediaStream(): MediaStream {
    const ctx = this.ensureContext();
    if (!this.streamDest && this.masterGain) {
      this.streamDest = ctx.createMediaStreamDestination();
      this.masterGain.connect(this.streamDest);
    }
    return this.streamDest!.stream;
  }

  public get isPlaying(): boolean {
    return this.playing;
  }

  public get currentTime(): number {
    if (!this.playing || !this.ctx) return this.startOffsetSec;
    const elapsed = this.ctx.currentTime - this.startWallTime;
    const pos = this.startOffsetSec + elapsed;
    if (this.loopEnabled && this.loopEndSec > 0.5) {
      return pos % this.loopEndSec;
    }
    return pos;
  }

  public setTransportConfig(opts: {
    bpm: number;
    beatsPerBar: number;
    loopEnabled: boolean;
    loopEndSec: number;
    metronomeEnabled: boolean;
  }) {
    this.bpm = opts.bpm;
    this.beatsPerBar = opts.beatsPerBar;
    this.loopEnabled = opts.loopEnabled;
    this.loopEndSec = Math.max(1, opts.loopEndSec);
    this.metronomeEnabled = opts.metronomeEnabled;
  }

  public updateData(notes: RollNote[], tracks: TrackConfig[]) {
    this.notes = notes;
    const map: Record<string, TrackConfig> = {};
    for (const t of tracks) map[t.instrument] = t;
    this.trackMap = map;
  }

  public playNotePreview(instrument: string, pitch: number, durationSec = 0.28, velocity = 96) {
    const ctx = this.ensureContext();
    this.triggerVoice(ctx, ctx.currentTime + 0.01, instrument, pitch, durationSec, velocity, 0.85, 0);
  }

  public seek(sec: number) {
    const wasPlaying = this.playing;
    if (wasPlaying) this.pause();
    this.startOffsetSec = Math.max(0, sec);
    if (wasPlaying) this.play();
  }

  public play() {
    const ctx = this.ensureContext();
    if (this.playing) return;
    this.playing = true;
    this.startWallTime = ctx.currentTime;
    this.scheduledUntil = this.startOffsetSec;
    this.lastMetronomeBeat = Math.floor((this.startOffsetSec * this.bpm) / 60) - 1;

    this.schedulerTimer = window.setInterval(() => this.tick(), 40);
    this.tick();
  }

  public pause() {
    if (!this.playing) return;
    this.startOffsetSec = this.currentTime;
    this.playing = false;
    this.clearScheduled();
  }

  public stop() {
    this.playing = false;
    this.startOffsetSec = 0;
    this.clearScheduled();
  }

  private clearScheduled() {
    if (this.schedulerTimer !== null) {
      window.clearInterval(this.schedulerTimer);
      this.schedulerTimer = null;
    }
    for (const node of this.activeNodes) {
      try {
        if ("stop" in node && typeof (node as OscillatorNode).stop === "function") {
          (node as OscillatorNode).stop();
        }
        node.disconnect();
      } catch {
        // already stopped
      }
    }
    this.activeNodes = [];
  }

  private tick() {
    if (!this.playing || !this.ctx) return;
    const nowPos = this.currentTime;
    const lookaheadSec = 0.18;
    const windowEnd = nowPos + lookaheadSec;

    if (!this.loopEnabled && nowPos >= this.loopEndSec + 0.35) {
      this.stop();
      return;
    }

    // Handle loop wrap cleanly
    if (windowEnd < this.scheduledUntil) {
      this.scheduledUntil = Math.max(0, nowPos - 0.02);
      this.lastMetronomeBeat = -1;
    }

    const anySolo = Object.values(this.trackMap).some((t) => t.solo);
    const baseWall = this.ctx.currentTime - nowPos;

    for (const n of this.notes) {
      if (n.start >= this.scheduledUntil && n.start < windowEnd) {
        const cfg = this.trackMap[n.instrument];
        if (cfg?.muted) continue;
        if (anySolo && !cfg?.solo) continue;
        const vol = cfg?.volume ?? 0.9;
        const pan = cfg?.pan ?? 0;
        const when = Math.max(this.ctx.currentTime, baseWall + n.start);
        const dur = Math.max(0.05, n.end - n.start);
        this.triggerVoice(this.ctx, when, n.instrument, n.pitch, dur, n.velocity, vol, pan);
      }
    }

    // Metronome click
    if (this.metronomeEnabled) {
      const beatSec = 60 / Math.max(20, this.bpm);
      const currentBeatIdx = Math.floor(windowEnd / beatSec);
      for (let b = this.lastMetronomeBeat + 1; b <= currentBeatIdx; b++) {
        const bt = b * beatSec;
        if (bt >= nowPos && bt < windowEnd) {
          const when = Math.max(this.ctx.currentTime, baseWall + bt);
          const isDownbeat = b % Math.max(1, this.beatsPerBar) === 0;
          this.triggerMetronome(this.ctx, when, isDownbeat);
        }
        this.lastMetronomeBeat = b;
      }
    }

    this.scheduledUntil = windowEnd;
  }

  private triggerMetronome(ctx: AudioContext, when: number, accent: boolean) {
    if (!this.lowEq) return;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "triangle";
    osc.frequency.setValueAtTime(accent ? 1320 : 880, when);
    gain.gain.setValueAtTime(accent ? 0.22 : 0.12, when);
    gain.gain.exponentialRampToValueAtTime(0.001, when + 0.045);
    osc.connect(gain);
    gain.connect(this.lowEq);
    osc.start(when);
    osc.stop(when + 0.05);
  }

  private triggerVoice(
    ctx: AudioContext,
    when: number,
    instrument: string,
    pitch: number,
    dur: number,
    velocity: number,
    trackVol: number,
    pan: number,
  ) {
    if (!this.lowEq) return;
    const gainLevel = Math.min(0.6, (velocity / 127) * trackVol * 0.24);
    const panner = ctx.createStereoPanner();
    panner.pan.setValueAtTime(Math.max(-1, Math.min(1, pan)), when);
    panner.connect(this.lowEq);

    if (instrument === "drums") {
      this.triggerDrum(ctx, when, pitch, gainLevel * 1.4, panner);
      return;
    }

    const osc = ctx.createOscillator();
    const osc2 = ctx.createOscillator();
    const filter = ctx.createBiquadFilter();
    const env = ctx.createGain();

    const freq = midiToFreq(pitch);
    const isBass = instrument.includes("bass") || instrument === "contrabass" || instrument === "tuba";
    const isPad = instrument.includes("pad") || instrument.includes("strings") || instrument === "string_ensemble" || instrument === "voice";
    const isBrass = instrument.includes("brass") || instrument === "trumpet" || instrument === "trombone" || instrument === "french_horn" || instrument.includes("sax");
    const isDist = instrument === "distorted_electric_guitar";

    if (isBass) {
      osc.type = "triangle";
      osc2.type = "sine";
      osc2.frequency.setValueAtTime(freq, when);
      filter.type = "lowpass";
      filter.frequency.setValueAtTime(900, when);
    } else if (isPad) {
      osc.type = "sawtooth";
      osc2.type = "sawtooth";
      osc2.frequency.setValueAtTime(freq * 1.004, when);
      filter.type = "lowpass";
      filter.frequency.setValueAtTime(1900, when);
    } else if (isBrass || isDist) {
      osc.type = "sawtooth";
      osc2.type = "square";
      osc2.frequency.setValueAtTime(freq * 0.998, when);
      filter.type = "lowpass";
      filter.frequency.setValueAtTime(isDist ? 2600 : 2200, when);
    } else {
      osc.type = "triangle";
      osc2.type = "sine";
      osc2.frequency.setValueAtTime(freq * 2, when);
      filter.type = "lowpass";
      filter.frequency.setValueAtTime(3400, when);
    }

    osc.frequency.setValueAtTime(freq, when);
    const attack = isPad ? 0.06 : 0.008;
    const release = isPad ? 0.22 : 0.12;
    const stopAt = when + dur + release;

    env.gain.setValueAtTime(0.0001, when);
    env.gain.linearRampToValueAtTime(gainLevel, when + attack);
    env.gain.exponentialRampToValueAtTime(Math.max(0.001, gainLevel * 0.55), when + dur);
    env.gain.exponentialRampToValueAtTime(0.0001, stopAt);

    const osc2Gain = ctx.createGain();
    osc2Gain.gain.value = isPad ? 0.5 : 0.28;

    osc.connect(filter);
    osc2.connect(osc2Gain);
    osc2Gain.connect(filter);
    filter.connect(env);
    env.connect(panner);

    osc.start(when);
    osc2.start(when);
    osc.stop(stopAt + 0.02);
    osc2.stop(stopAt + 0.02);
    this.activeNodes.push(osc, osc2);
  }

  private triggerDrum(
    ctx: AudioContext,
    when: number,
    pitch: number,
    level: number,
    dest: AudioNode,
  ) {
    if (pitch === 35 || pitch === 36) {
      // Kick
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(145, when);
      osc.frequency.exponentialRampToValueAtTime(46, when + 0.09);
      gain.gain.setValueAtTime(level * 1.4, when);
      gain.gain.exponentialRampToValueAtTime(0.001, when + 0.24);
      osc.connect(gain);
      gain.connect(dest);
      osc.start(when);
      osc.stop(when + 0.25);
      this.activeNodes.push(osc);
    } else if (pitch === 38 || pitch === 40) {
      // Snare
      if (this.noiseBuffer) {
        const src = ctx.createBufferSource();
        src.buffer = this.noiseBuffer;
        const hp = ctx.createBiquadFilter();
        hp.type = "highpass";
        hp.frequency.setValueAtTime(1200, when);
        const gain = ctx.createGain();
        gain.gain.setValueAtTime(level, when);
        gain.gain.exponentialRampToValueAtTime(0.001, when + 0.16);
        src.connect(hp);
        hp.connect(gain);
        gain.connect(dest);
        src.start(when);
        src.stop(when + 0.18);
        this.activeNodes.push(src);
      }
    } else {
      // Hi-hat / cymbal
      if (this.noiseBuffer) {
        const src = ctx.createBufferSource();
        src.buffer = this.noiseBuffer;
        const hp = ctx.createBiquadFilter();
        hp.type = "highpass";
        hp.frequency.setValueAtTime(5500, when);
        const gain = ctx.createGain();
        gain.gain.setValueAtTime(level * 0.55, when);
        gain.gain.exponentialRampToValueAtTime(0.001, when + (pitch === 49 ? 0.4 : 0.07));
        src.connect(hp);
        hp.connect(gain);
        gain.connect(dest);
        src.start(when);
        src.stop(when + 0.42);
        this.activeNodes.push(src);
      }
    }
  }
}
