// Low-overhead Web Audio API engine with per-channel & per-track 4-slot DSP insert chains,
// dedicated Master bus with 4 insert slots, multitrack playback, and virtual instruments

import type {
  AudioChannelId,
  ChannelFxConfig,
  DawTrackMeta,
  FxTargetId,
  SynthPresetId,
  VstSlotState,
  VstSlotType,
} from '../types/studio';
import { createDefaultFxConfig, extractWaveformPeaks } from './audioEffects';

interface RawBusNodes {
  source: MediaStreamAudioSourceNode | null;
  stream: MediaStream | null;
  ownsStream: boolean;
}

interface CompiledSlot {
  type: VstSlotType;
  enabled: boolean;
  input: AudioNode;
  output: AudioNode;
  update: (slot: VstSlotState, now: number) => void;
  dispose: () => void;
}

interface FxChannelStrip {
  input: GainNode;
  fxOut: GainNode;
  faderGain: GainNode;
  monitorGain: GainNode;
  analyser: AnalyserNode;
  tapDest: MediaStreamAudioDestinationNode | null;
  compiledSlots: CompiledSlot[];
  topologyKey: string;
}

interface PlayingTrackInstance {
  source: AudioBufferSourceNode;
  gain: GainNode;
}

function makeDriveCurve(amountPct: number): Float32Array<ArrayBuffer> {
  const n = 256;
  const buf = new ArrayBuffer(n * 4);
  const curve = new Float32Array(buf);
  const k = Math.max(0, amountPct) * 0.55;
  for (let i = 0; i < n; i++) {
    const x = (i * 2) / n - 1;
    curve[i] = k < 0.5 ? x : ((1 + k) * x) / (1 + k * Math.abs(x));
  }
  return curve;
}

function slotTopologyKey(slots: VstSlotState[]): string {
  return slots.map((s) => (s.enabled ? s.type : 'off')).join('|');
}

export class StudioAudioEngine {
  private ctx: AudioContext | null = null;
  private dest: MediaStreamAudioDestinationNode | null = null;
  private safeSpeakerBus: GainNode | null = null;
  private sharedReverbBuffer: AudioBuffer | null = null;

  private currentSampleRate: number = 44100;
  private readonly fftSize = 128;
  private readonly levelBuffer = new Uint8Array(128);

  // Live stream sources
  private rawSources: Record<AudioChannelId, RawBusNodes> = {
    mic: { source: null, stream: null, ownsStream: false },
    daw: { source: null, stream: null, ownsStream: false },
    desktop: { source: null, stream: null, ownsStream: false },
  };

  // Desktop clean bus (screen capture audio)
  private desktopGain: GainNode | null = null;
  private desktopAnalyser: AnalyserNode | null = null;

  // Individual 4-slot DSP strips keyed by FxTargetId ('mic', 'daw', 'synth', 'master', or track.id)
  private strips = new Map<FxTargetId, FxChannelStrip>();
  private fxConfigs = new Map<FxTargetId, ChannelFxConfig>();
  private busFaderLevels = new Map<FxTargetId, { volume: number; muted: boolean }>();

  // Multitrack buffers & playback instances
  private trackBuffers = new Map<string, AudioBuffer>();
  private playingSources = new Map<string, PlayingTrackInstance>();
  private isPlayingTracks = false;
  private playbackStartCtxTime = 0;
  private playbackOffsetSec = 0;

  // Active synth voices (capped to 6 for Intel Core i3 safety)
  private activeVoices: { stop: () => void }[] = [];

  constructor() {
    this.fxConfigs.set('mic', createDefaultFxConfig(false));
    this.fxConfigs.set('daw', createDefaultFxConfig(false));
    this.fxConfigs.set('synth', createDefaultFxConfig(true));
    this.fxConfigs.set('master', createDefaultFxConfig(false));
  }

  public setSampleRate(sampleRateHz: 44100 | 48000) {
    this.currentSampleRate = sampleRateHz;
  }

  private ensureContext(): AudioContext {
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new AudioCtx({
        sampleRate: this.currentSampleRate,
        latencyHint: 'playback',
      });
      this.dest = this.ctx.createMediaStreamDestination();
      this.safeSpeakerBus = this.ctx.createGain();
      const masterCfg = this.fxConfigs.get('master');
      this.safeSpeakerBus.gain.value = masterCfg?.monitorEnabled ? 0 : 1;
      this.safeSpeakerBus.connect(this.ctx.destination);
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
    return this.ctx;
  }

  private ensureReverbBuffer(ctx: AudioContext): AudioBuffer {
    if (this.sharedReverbBuffer) return this.sharedReverbBuffer;
    const duration = 1.05;
    const len = Math.floor(ctx.sampleRate * duration);
    const ir = ctx.createBuffer(2, len, ctx.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const data = ir.getChannelData(ch);
      for (let i = 0; i < len; i++) {
        const decay = Math.pow(1 - i / len, 2.8);
        data[i] = (Math.random() * 2 - 1) * decay * 0.42;
      }
    }
    this.sharedReverbBuffer = ir;
    return ir;
  }

  private buildCompiledSlot(ctx: AudioContext, slot: VstSlotState): CompiledSlot | null {
    if (!slot.enabled || slot.type === 'none') return null;

    if (slot.type === 'hpf_eq') {
      const hpf = ctx.createBiquadFilter();
      hpf.type = 'highpass';
      const low = ctx.createBiquadFilter();
      low.type = 'lowshelf';
      low.frequency.value = 120;
      const mid = ctx.createBiquadFilter();
      mid.type = 'peaking';
      mid.frequency.value = 2400;
      mid.Q.value = 1.1;
      const high = ctx.createBiquadFilter();
      high.type = 'highshelf';
      high.frequency.value = 7500;

      hpf.connect(low);
      low.connect(mid);
      mid.connect(high);

      const compiled: CompiledSlot = {
        type: 'hpf_eq',
        enabled: true,
        input: hpf,
        output: high,
        update: (s, now) => {
          hpf.frequency.setTargetAtTime(s.highPassHz, now, 0.015);
          low.gain.setTargetAtTime(s.eqLowDb, now, 0.015);
          mid.gain.setTargetAtTime(s.eqMidDb, now, 0.015);
          high.gain.setTargetAtTime(s.eqHighDb, now, 0.015);
        },
        dispose: () => {
          try {
            hpf.disconnect();
            low.disconnect();
            mid.disconnect();
            high.disconnect();
          } catch {
            // ignore
          }
        },
      };
      compiled.update(slot, ctx.currentTime);
      return compiled;
    }

    if (slot.type === 'compressor' || slot.type === 'limiter') {
      const comp = ctx.createDynamicsCompressor();
      comp.attack.value = slot.type === 'limiter' ? 0.002 : 0.01;
      comp.release.value = slot.type === 'limiter' ? 0.09 : 0.16;
      const compiled: CompiledSlot = {
        type: slot.type,
        enabled: true,
        input: comp,
        output: comp,
        update: (s, now) => {
          comp.threshold.setTargetAtTime(s.thresholdDb, now, 0.015);
          comp.ratio.setTargetAtTime(
            slot.type === 'limiter' ? 20 : Math.max(1.2, s.ratio),
            now,
            0.015
          );
          comp.knee.setTargetAtTime(slot.type === 'limiter' ? 1 : 8, now, 0.015);
        },
        dispose: () => {
          try {
            comp.disconnect();
          } catch {
            // ignore
          }
        },
      };
      compiled.update(slot, ctx.currentTime);
      return compiled;
    }

    if (slot.type === 'drive') {
      const shaper = ctx.createWaveShaper();
      shaper.oversample = 'none';
      const tone = ctx.createBiquadFilter();
      tone.type = 'highshelf';
      tone.frequency.value = 4800;
      shaper.connect(tone);

      const compiled: CompiledSlot = {
        type: 'drive',
        enabled: true,
        input: shaper,
        output: tone,
        update: (s, now) => {
          shaper.curve = makeDriveCurve(s.amountPct);
          tone.gain.setTargetAtTime(s.eqHighDb, now, 0.015);
        },
        dispose: () => {
          try {
            shaper.disconnect();
            tone.disconnect();
          } catch {
            // ignore
          }
        },
      };
      compiled.update(slot, ctx.currentTime);
      return compiled;
    }

    if (slot.type === 'delay') {
      const splitIn = ctx.createGain();
      const dry = ctx.createGain();
      const delay = ctx.createDelay(1.0);
      const fb = ctx.createGain();
      const wet = ctx.createGain();
      const mergeOut = ctx.createGain();

      splitIn.connect(dry);
      dry.connect(mergeOut);

      splitIn.connect(delay);
      delay.connect(fb);
      fb.connect(delay);
      delay.connect(wet);
      wet.connect(mergeOut);

      const compiled: CompiledSlot = {
        type: 'delay',
        enabled: true,
        input: splitIn,
        output: mergeOut,
        update: (s, now) => {
          const mix = Math.max(0, Math.min(0.75, s.amountPct / 100));
          dry.gain.setTargetAtTime(1, now, 0.02);
          wet.gain.setTargetAtTime(mix, now, 0.02);
          delay.delayTime.setTargetAtTime(Math.max(0.04, Math.min(0.8, s.timeMs / 1000)), now, 0.02);
          fb.gain.setTargetAtTime(Math.max(0, Math.min(0.7, s.feedbackPct / 100)), now, 0.02);
        },
        dispose: () => {
          try {
            splitIn.disconnect();
            dry.disconnect();
            delay.disconnect();
            fb.disconnect();
            wet.disconnect();
            mergeOut.disconnect();
          } catch {
            // ignore
          }
        },
      };
      compiled.update(slot, ctx.currentTime);
      return compiled;
    }

    if (slot.type === 'reverb') {
      const splitIn = ctx.createGain();
      const dry = ctx.createGain();
      const conv = ctx.createConvolver();
      conv.buffer = this.ensureReverbBuffer(ctx);
      const wet = ctx.createGain();
      const mergeOut = ctx.createGain();

      splitIn.connect(dry);
      dry.connect(mergeOut);
      splitIn.connect(conv);
      conv.connect(wet);
      wet.connect(mergeOut);

      const compiled: CompiledSlot = {
        type: 'reverb',
        enabled: true,
        input: splitIn,
        output: mergeOut,
        update: (s, now) => {
          dry.gain.setTargetAtTime(1, now, 0.02);
          wet.gain.setTargetAtTime(Math.max(0, Math.min(0.75, s.amountPct / 100)), now, 0.02);
        },
        dispose: () => {
          try {
            splitIn.disconnect();
            dry.disconnect();
            conv.disconnect();
            wet.disconnect();
            mergeOut.disconnect();
          } catch {
            // ignore
          }
        },
      };
      compiled.update(slot, ctx.currentTime);
      return compiled;
    }

    return null;
  }

  private wireStripSlots(ctx: AudioContext, strip: FxChannelStrip, cfg: ChannelFxConfig) {
    const newKey = slotTopologyKey(cfg.slots);
    const now = ctx.currentTime;

    if (strip.topologyKey === newKey) {
      // Same node topology -> smooth param update without audio glitch
      let activeIdx = 0;
      for (const s of cfg.slots) {
        if (s.enabled && s.type !== 'none') {
          strip.compiledSlots[activeIdx]?.update(s, now);
          activeIdx += 1;
        }
      }
      return;
    }

    // Topology changed: cleanly disconnect old slots and rewire active ones
    try {
      strip.input.disconnect();
    } catch {
      // ignore
    }
    strip.compiledSlots.forEach((c) => c.dispose());
    strip.compiledSlots = [];

    let prevNode: AudioNode = strip.input;
    for (const slot of cfg.slots) {
      const compiled = this.buildCompiledSlot(ctx, slot);
      if (compiled) {
        prevNode.connect(compiled.input);
        prevNode = compiled.output;
        strip.compiledSlots.push(compiled);
      }
    }
    prevNode.connect(strip.fxOut);
    strip.topologyKey = newKey;
  }

  private ensureStrip(targetId: FxTargetId): FxChannelStrip {
    const ctx = this.ensureContext();
    const existing = this.strips.get(targetId);
    if (existing) return existing;

    if (targetId !== 'master' && !this.strips.has('master')) {
      this.ensureStrip('master');
    }

    const input = ctx.createGain();
    const fxOut = ctx.createGain();
    const faderGain = ctx.createGain();
    const monitorGain = ctx.createGain();
    const analyser = ctx.createAnalyser();
    analyser.fftSize = this.fftSize;
    analyser.smoothingTimeConstant = 0.65;

    const cfg =
      this.fxConfigs.get(targetId) ||
      createDefaultFxConfig(targetId === 'synth' || (targetId !== 'mic' && targetId !== 'daw' && targetId !== 'master'));
    this.fxConfigs.set(targetId, cfg);

    const volState = this.busFaderLevels.get(targetId) || { volume: 1, muted: false };
    faderGain.gain.value = volState.muted ? 0 : volState.volume;

    // Default initial bypass wire
    input.connect(fxOut);
    fxOut.connect(faderGain);
    faderGain.connect(analyser);

    if (targetId === 'master') {
      if (this.dest) {
        faderGain.connect(this.dest);
      }
      monitorGain.gain.value = cfg.monitorEnabled ? 1 : 0;
      faderGain.connect(monitorGain);
      monitorGain.connect(ctx.destination);
    } else {
      const masterStrip = this.strips.get('master');
      if (masterStrip) {
        faderGain.connect(masterStrip.input);
      }
      const isTrackOrSynth = targetId !== 'mic' && targetId !== 'daw';
      monitorGain.gain.value = isTrackOrSynth || cfg.monitorEnabled ? 1 : 0;
      if (this.safeSpeakerBus) {
        faderGain.connect(monitorGain);
        monitorGain.connect(this.safeSpeakerBus);
      }
    }

    const strip: FxChannelStrip = {
      input,
      fxOut,
      faderGain,
      monitorGain,
      analyser,
      tapDest: null,
      compiledSlots: [],
      topologyKey: 'off|off|off|off',
    };

    this.strips.set(targetId, strip);
    this.wireStripSlots(ctx, strip, cfg);
    return strip;
  }

  public applyChannelFx(targetId: FxTargetId, cfg: ChannelFxConfig) {
    this.fxConfigs.set(targetId, cfg);
    const strip = this.strips.get(targetId);
    if (!strip || !this.ctx) return;

    const now = this.ctx.currentTime;
    this.wireStripSlots(this.ctx, strip, cfg);

    if (targetId === 'master') {
      strip.monitorGain.gain.setTargetAtTime(cfg.monitorEnabled ? 1 : 0, now, 0.015);
      if (this.safeSpeakerBus) {
        this.safeSpeakerBus.gain.setTargetAtTime(cfg.monitorEnabled ? 0 : 1, now, 0.015);
      }
    } else {
      const isTrackOrSynth = targetId !== 'mic' && targetId !== 'daw';
      strip.monitorGain.gain.setTargetAtTime(
        isTrackOrSynth || cfg.monitorEnabled ? 1 : 0,
        now,
        0.015
      );
    }
  }

  public setMasterVolume(volume: number) {
    const val = Math.max(0, Math.min(1.4, volume));
    this.busFaderLevels.set('master', { volume: val, muted: false });
    const strip = this.strips.get('master');
    if (strip && this.ctx) {
      strip.faderGain.gain.setTargetAtTime(val, this.ctx.currentTime, 0.015);
    }
  }

  public getMixedStream(): MediaStream | null {
    this.ensureContext();
    this.ensureStrip('master');
    return this.dest ? this.dest.stream : null;
  }

  public getBusTapStream(source: 'mic' | 'daw' | 'mix'): MediaStream | null {
    const ctx = this.ensureContext();
    if (source === 'mix') {
      return this.getMixedStream();
    }
    const strip = this.ensureStrip(source);
    if (!strip.tapDest) {
      strip.tapDest = ctx.createMediaStreamDestination();
      strip.faderGain.connect(strip.tapDest);
    }
    return strip.tapDest.stream;
  }

  public hasActiveBus(): boolean {
    return Boolean(
      this.rawSources.mic.source ||
        this.rawSources.daw.source ||
        this.rawSources.desktop.source ||
        this.trackBuffers.size > 0
    );
  }

  public attachStream(
    channel: AudioChannelId,
    stream: MediaStream,
    initialVolume: number,
    muted: boolean,
    ownsStream = true
  ): boolean {
    const audioTracks = stream.getAudioTracks();
    if (audioTracks.length === 0) {
      this.detachChannel(channel);
      return false;
    }

    const ctx = this.ensureContext();
    this.detachChannel(channel);

    const busStream = ownsStream ? stream : new MediaStream(audioTracks);
    const source = ctx.createMediaStreamSource(busStream);

    if (channel === 'desktop') {
      const gain = ctx.createGain();
      const analyser = ctx.createAnalyser();
      analyser.fftSize = this.fftSize;
      analyser.smoothingTimeConstant = 0.65;
      gain.gain.value = muted ? 0 : initialVolume;
      source.connect(gain);
      gain.connect(analyser);
      if (this.dest) {
        gain.connect(this.dest);
      }
      this.desktopGain = gain;
      this.desktopAnalyser = analyser;
    } else {
      this.busFaderLevels.set(channel, { volume: initialVolume, muted });
      const strip = this.ensureStrip(channel);
      strip.faderGain.gain.value = muted ? 0 : initialVolume;
      source.connect(strip.input);
    }

    this.rawSources[channel] = {
      source,
      stream: busStream,
      ownsStream,
    };

    return true;
  }

  public detachChannel(channel: AudioChannelId) {
    const bus = this.rawSources[channel];
    if (bus.source) {
      try {
        bus.source.disconnect();
      } catch {
        // ignore
      }
    }
    if (bus.ownsStream && bus.stream) {
      bus.stream.getTracks().forEach((t) => t.stop());
    }
    this.rawSources[channel] = { source: null, stream: null, ownsStream: false };

    if (channel === 'desktop') {
      this.desktopGain = null;
      this.desktopAnalyser = null;
    }
  }

  public setChannelGain(channel: AudioChannelId, volume: number, muted: boolean) {
    if (!this.ctx) return;
    const value = muted ? 0 : Math.max(0, Math.min(1.5, volume));
    if (channel === 'desktop') {
      if (this.desktopGain) {
        this.desktopGain.gain.setTargetAtTime(value, this.ctx.currentTime, 0.015);
      }
    } else {
      this.busFaderLevels.set(channel, { volume, muted });
      const strip = this.strips.get(channel);
      if (strip) {
        strip.faderGain.gain.setTargetAtTime(value, this.ctx.currentTime, 0.015);
      }
    }
  }

  public readChannelDb(target: FxTargetId | 'desktop'): number {
    const analyser =
      target === 'desktop'
        ? this.desktopAnalyser
        : this.strips.get(target)?.analyser ?? null;
    if (!analyser) return -60;

    analyser.getByteTimeDomainData(this.levelBuffer);
    let sumSq = 0;
    const len = this.levelBuffer.length;
    for (let i = 0; i < len; i++) {
      const norm = (this.levelBuffer[i] - 128) / 128;
      sumSq += norm * norm;
    }
    const rms = Math.sqrt(sumSq / len);
    if (rms <= 0.0008) return -60;
    const db = 20 * Math.log10(rms);
    return Math.max(-60, Math.min(0, db));
  }

  // --- Mini DAW Per-Track Buffers & Transport ---

  public async decodeAudioBlob(
    id: string,
    name: string,
    kind: 'imported' | 'recorded',
    blob: Blob,
    blobUrl?: string
  ): Promise<DawTrackMeta> {
    const ctx = this.ensureContext();
    const arrayBuffer = await blob.arrayBuffer();
    const decoded = await ctx.decodeAudioData(arrayBuffer);
    this.trackBuffers.set(id, decoded);
    this.ensureStrip(id);

    return {
      id,
      name,
      kind,
      durationSec: decoded.duration,
      volume: 0.9,
      muted: false,
      solo: false,
      loop: false,
      peaks: extractWaveformPeaks(decoded, 64),
      blobUrl,
    };
  }

  public getTrackBuffer(id: string): AudioBuffer | undefined {
    return this.trackBuffers.get(id);
  }

  public removeTrackBuffer(id: string) {
    this.stopSingleTrackSource(id);
    this.trackBuffers.delete(id);
    const strip = this.strips.get(id);
    if (strip) {
      strip.compiledSlots.forEach((c) => c.dispose());
      try {
        strip.input.disconnect();
        strip.fxOut.disconnect();
        strip.faderGain.disconnect();
        strip.monitorGain.disconnect();
      } catch {
        // ignore
      }
      this.strips.delete(id);
    }
    this.fxConfigs.delete(id);
  }

  private stopSingleTrackSource(id: string) {
    const inst = this.playingSources.get(id);
    if (inst) {
      try {
        inst.source.stop();
        inst.source.disconnect();
        inst.gain.disconnect();
      } catch {
        // already stopped
      }
      this.playingSources.delete(id);
    }
  }

  public updateTrackMix(tracks: DawTrackMeta[]) {
    if (!this.ctx) return;
    const anySolo = tracks.some((t) => t.solo);
    const now = this.ctx.currentTime;
    for (const t of tracks) {
      const audible = !t.muted && (!anySolo || t.solo);
      const strip = this.strips.get(t.id);
      if (strip) {
        strip.faderGain.gain.setTargetAtTime(audible ? t.volume : 0, now, 0.015);
      }
      const inst = this.playingSources.get(t.id);
      if (inst) {
        inst.source.loop = t.loop;
      }
    }
  }

  public playTracks(tracks: DawTrackMeta[], fromSec: number) {
    const ctx = this.ensureContext();
    this.stopAllTrackSources();

    const anySolo = tracks.some((t) => t.solo);
    this.playbackOffsetSec = Math.max(0, fromSec);
    this.playbackStartCtxTime = ctx.currentTime;
    this.isPlayingTracks = true;

    for (const track of tracks) {
      const buffer = this.trackBuffers.get(track.id);
      if (!buffer) continue;

      let startOffset = this.playbackOffsetSec;
      if (track.loop && buffer.duration > 0) {
        startOffset = startOffset % buffer.duration;
      } else if (startOffset >= buffer.duration) {
        continue;
      }

      const strip = this.ensureStrip(track.id);
      const audible = !track.muted && (!anySolo || track.solo);
      strip.faderGain.gain.value = audible ? track.volume : 0;

      const src = ctx.createBufferSource();
      src.buffer = buffer;
      src.loop = track.loop;
      const unityGain = ctx.createGain();
      unityGain.gain.value = 1;

      src.connect(unityGain);
      unityGain.connect(strip.input);
      src.start(0, startOffset);

      this.playingSources.set(track.id, { source: src, gain: unityGain });
    }
  }

  public pauseTracks(): number {
    const pos = this.getTransportPosition();
    this.stopAllTrackSources();
    this.isPlayingTracks = false;
    this.playbackOffsetSec = pos;
    return pos;
  }

  public stopTracks(): number {
    this.stopAllTrackSources();
    this.isPlayingTracks = false;
    this.playbackOffsetSec = 0;
    return 0;
  }

  public getTransportPosition(): number {
    if (!this.isPlayingTracks || !this.ctx) {
      return this.playbackOffsetSec;
    }
    return this.playbackOffsetSec + Math.max(0, this.ctx.currentTime - this.playbackStartCtxTime);
  }

  private stopAllTrackSources() {
    for (const id of Array.from(this.playingSources.keys())) {
      this.stopSingleTrackSource(id);
    }
  }

  // --- Internal Virtual Synth & Beat ---

  public triggerSynthNote(freq: number, preset: SynthPresetId): () => void {
    const ctx = this.ensureContext();
    const synthStrip = this.ensureStrip('synth');

    if (this.activeVoices.length >= 6) {
      const oldest = this.activeVoices.shift();
      oldest?.stop();
    }

    const now = ctx.currentTime;
    const osc1 = ctx.createOscillator();
    const osc2 = ctx.createOscillator();
    const filter = ctx.createBiquadFilter();
    const env = ctx.createGain();

    let attack = 0.015;
    let release = 0.25;
    let sustainLevel = 0.28;

    if (preset === 'epiano') {
      osc1.type = 'sine';
      osc2.type = 'triangle';
      osc1.frequency.value = freq;
      osc2.frequency.value = freq * 2;
      filter.type = 'lowpass';
      filter.frequency.setValueAtTime(2800, now);
      filter.frequency.exponentialRampToValueAtTime(900, now + 0.45);
      attack = 0.008;
      release = 0.35;
      sustainLevel = 0.24;
    } else if (preset === 'warm_pad') {
      osc1.type = 'sawtooth';
      osc2.type = 'triangle';
      osc1.frequency.value = freq;
      osc2.frequency.value = freq * 1.005;
      filter.type = 'lowpass';
      filter.frequency.value = 1150;
      attack = 0.14;
      release = 0.55;
      sustainLevel = 0.18;
    } else if (preset === 'analog_bass') {
      osc1.type = 'sawtooth';
      osc2.type = 'square';
      osc1.frequency.value = freq * 0.5;
      osc2.frequency.value = freq * 0.5;
      filter.type = 'lowpass';
      filter.frequency.setValueAtTime(950, now);
      filter.frequency.exponentialRampToValueAtTime(320, now + 0.25);
      attack = 0.006;
      release = 0.16;
      sustainLevel = 0.3;
    } else {
      osc1.type = 'triangle';
      osc2.type = 'sawtooth';
      osc1.frequency.value = freq;
      osc2.frequency.value = freq * 1.003;
      filter.type = 'lowpass';
      filter.frequency.setValueAtTime(3400, now);
      filter.frequency.exponentialRampToValueAtTime(600, now + 0.28);
      attack = 0.004;
      release = 0.18;
      sustainLevel = 0.16;
    }

    env.gain.setValueAtTime(0.0001, now);
    env.gain.linearRampToValueAtTime(sustainLevel, now + attack);

    osc1.connect(filter);
    osc2.connect(filter);
    filter.connect(env);
    env.connect(synthStrip.input);

    osc1.start(now);
    osc2.start(now);

    let stopped = false;
    const stop = () => {
      if (stopped) return;
      stopped = true;
      const t = ctx.currentTime;
      env.gain.cancelScheduledValues(t);
      env.gain.setValueAtTime(Math.max(0.001, env.gain.value), t);
      env.gain.exponentialRampToValueAtTime(0.0001, t + release);
      osc1.stop(t + release + 0.03);
      osc2.stop(t + release + 0.03);
      window.setTimeout(() => {
        try {
          osc1.disconnect();
          osc2.disconnect();
          filter.disconnect();
          env.disconnect();
        } catch {
          // ignore
        }
      }, (release + 0.08) * 1000);
    };

    const handle = { stop };
    this.activeVoices.push(handle);
    return () => {
      this.activeVoices = this.activeVoices.filter((v) => v !== handle);
      stop();
    };
  }

  public triggerDrumOrClick(kind: 'kick' | 'snare' | 'hat' | 'click_accent' | 'click') {
    const ctx = this.ensureContext();
    const synthStrip = this.ensureStrip('synth');
    const now = ctx.currentTime;

    if (kind === 'kick') {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(145, now);
      osc.frequency.exponentialRampToValueAtTime(46, now + 0.12);
      gain.gain.setValueAtTime(0.65, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.18);
      osc.connect(gain);
      gain.connect(synthStrip.input);
      osc.start(now);
      osc.stop(now + 0.2);
    } else if (kind === 'snare') {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(210, now);
      osc.frequency.exponentialRampToValueAtTime(110, now + 0.08);
      gain.gain.setValueAtTime(0.38, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.13);
      osc.connect(gain);
      gain.connect(synthStrip.input);
      osc.start(now);
      osc.stop(now + 0.15);
    } else if (kind === 'hat') {
      const osc = ctx.createOscillator();
      const hp = ctx.createBiquadFilter();
      const gain = ctx.createGain();
      osc.type = 'square';
      osc.frequency.value = 6200;
      hp.type = 'highpass';
      hp.frequency.value = 5000;
      gain.gain.setValueAtTime(0.14, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.05);
      osc.connect(hp);
      hp.connect(gain);
      gain.connect(synthStrip.input);
      osc.start(now);
      osc.stop(now + 0.06);
    } else {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = kind === 'click_accent' ? 1320 : 880;
      gain.gain.setValueAtTime(0.22, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.045);
      osc.connect(gain);
      gain.connect(synthStrip.input);
      osc.start(now);
      osc.stop(now + 0.05);
    }
  }

  public dispose() {
    this.stopAllTrackSources();
    this.activeVoices.forEach((v) => v.stop());
    this.activeVoices = [];
    this.detachChannel('mic');
    this.detachChannel('daw');
    this.detachChannel('desktop');
    this.strips.forEach((s) => s.compiledSlots.forEach((c) => c.dispose()));
    this.strips.clear();
    if (this.ctx) {
      void this.ctx.close();
      this.ctx = null;
    }
  }
}
