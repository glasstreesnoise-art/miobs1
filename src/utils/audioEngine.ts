// Low-overhead Web Audio API engine with per-channel & per-track 4-slot DSP insert chains,
// separated Record Master / Monitor Master buses (feedback-safe), adaptable sample rate
// renegotiation, multitrack playback, and virtual instruments.

import type {
  AudioChannelId,
  AudioNegotiationResult,
  ChannelFxConfig,
  DawTrackMeta,
  FxTargetId,
  SynthPresetId,
  VstSlotState,
  VstSlotType,
} from '../types/studio';
import { createDefaultFxConfig, extractWaveformPeaks } from './audioEffects';
import {
  clampNonDestructiveClip,
  clampOffsetSec,
  clampPan,
  encodeStereoPcmToWavBytes,
  mixTracksOffline,
  type OfflineMixResult,
} from './dawEngine';

export type AudioContextConstructor = new (options?: AudioContextOptions) => AudioContext;

export interface AudioEngineOptions {
  audioContextCtor?: AudioContextConstructor;
  initialSampleRateHz?: number;
}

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
  panNode: StereoPannerNode | null;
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

function safeDisconnect(node: AudioNode | null | undefined) {
  if (!node) return;
  try {
    node.disconnect();
  } catch {
    // ignore already disconnected nodes
  }
}

function isLiveInputChannel(targetId: FxTargetId): boolean {
  return targetId === 'mic' || targetId === 'daw' || targetId === 'desktop';
}

function isPlaybackChannel(targetId: FxTargetId): boolean {
  return targetId !== 'master' && !isLiveInputChannel(targetId);
}

/**
 * Inspects a captured MediaStreamTrack to compare its real capabilities/settings
 * against the requested sample rate without assuming 44.1 / 48 kHz.
 */
export function inspectAudioTrackCapabilities(
  track: MediaStreamTrack,
  requestedSampleRateHz: number | null
): {
  actualSampleRateHz?: number;
  deviceCapabilities?: AudioNegotiationResult['deviceCapabilities'];
  warning: string | null;
} {
  const settings = typeof track.getSettings === 'function' ? track.getSettings() : {};
  const rawCaps =
    typeof track.getCapabilities === 'function'
      ? (track.getCapabilities() as {
          sampleRate?: { min?: number; max?: number };
          channelCount?: { min?: number; max?: number };
          sampleSize?: { min?: number; max?: number };
        })
      : undefined;

  const actualSampleRateHz =
    typeof settings.sampleRate === 'number' && settings.sampleRate > 0
      ? settings.sampleRate
      : undefined;

  const deviceCapabilities = rawCaps
    ? {
        sampleRate: rawCaps.sampleRate,
        channelCount: rawCaps.channelCount,
        sampleSize: rawCaps.sampleSize,
      }
    : undefined;

  if (requestedSampleRateHz && requestedSampleRateHz > 0) {
    const capMin = rawCaps?.sampleRate?.min;
    const capMax = rawCaps?.sampleRate?.max;
    if (
      (typeof capMin === 'number' && requestedSampleRateHz < capMin) ||
      (typeof capMax === 'number' && requestedSampleRateHz > capMax)
    ) {
      const suggestion = actualSampleRateHz
        ? `${actualSampleRateHz} Hz`
        : `${capMin ?? ''}–${capMax ?? ''} Hz`;
      return {
        actualSampleRateHz,
        deviceCapabilities,
        warning: `El dispositivo no admite ${requestedSampleRateHz} Hz (rango compatible: ${suggestion}).`,
      };
    }

    if (actualSampleRateHz && actualSampleRateHz !== requestedSampleRateHz) {
      return {
        actualSampleRateHz,
        deviceCapabilities,
        warning: `El dispositivo entregó ${actualSampleRateHz} Hz en lugar de ${requestedSampleRateHz} Hz. Puedes usar ${actualSampleRateHz} Hz o ajustar la placa en Windows (mmsys.cpl).`,
      };
    }
  }

  return {
    actualSampleRateHz,
    deviceCapabilities,
    warning: null,
  };
}

export class StudioAudioEngine {
  private ctx: AudioContext | null = null;
  private dest: MediaStreamAudioDestinationNode | null = null;

  // Separated monitoring graph (isolated from recording `dest` and live feedback-safe)
  private directMonitorBus: GainNode | null = null;
  private directMonitorGate: GainNode | null = null;
  private monitorMasterInput: GainNode | null = null;
  private monitorMasterFxOut: GainNode | null = null;
  private masterMonitorGate: GainNode | null = null;
  private monitorVolumeGain: GainNode | null = null;
  private monitorMasterCompiledSlots: CompiledSlot[] = [];
  private monitorMasterTopologyKey = 'off|off|off|off';

  // Silent keep-alive source ensures MediaStreamDestination emits valid frames even when idle
  private keepAliveSource: ConstantSourceNode | null = null;
  private keepAliveGain: GainNode | null = null;

  private sharedReverbBuffer: AudioBuffer | null = null;

  // null = automatic / native device sample rate
  private requestedSampleRateHz: number | null = 44100;
  private readonly audioContextCtor?: AudioContextConstructor;
  private rebuildPromise: Promise<AudioNegotiationResult> | null = null;

  private readonly fftSize = 128;
  private readonly levelBuffer = new Uint8Array(128);

  // Live stream sources
  private rawSources: Record<AudioChannelId, RawBusNodes> = {
    mic: { source: null, stream: null, ownsStream: false },
    daw: { source: null, stream: null, ownsStream: false },
    desktop: { source: null, stream: null, ownsStream: false },
  };

  // Individual 4-slot DSP strips keyed by FxTargetId ('mic', 'daw', 'desktop', 'synth', 'master', or track.id)
  private strips = new Map<FxTargetId, FxChannelStrip>();
  private fxConfigs = new Map<FxTargetId, ChannelFxConfig>();
  private busFaderLevels = new Map<FxTargetId, { volume: number; muted: boolean }>();

  // Multitrack buffers & playback instances
  private trackBuffers = new Map<string, AudioBuffer>();
  private playingSources = new Map<string, PlayingTrackInstance>();
  private lastTracksSnapshot: DawTrackMeta[] = [];
  private isPlayingTracks = false;
  private playbackStartCtxTime = 0;
  private playbackOffsetSec = 0;

  // Active synth voices (capped to 6 for Intel Core i3 safety) & pending cleanup timers
  private activeVoices: { stop: () => void }[] = [];
  private cleanupTimers = new Set<ReturnType<typeof setTimeout>>();

  constructor(options?: AudioEngineOptions) {
    this.audioContextCtor = options?.audioContextCtor;
    if (options?.initialSampleRateHz !== undefined) {
      this.requestedSampleRateHz =
        options.initialSampleRateHz > 0 ? options.initialSampleRateHz : null;
    }

    // Live inputs & desktop default to monitorEnabled=false to prevent feedback/echo
    this.fxConfigs.set('mic', createDefaultFxConfig(false));
    this.fxConfigs.set('daw', createDefaultFxConfig(false));
    this.fxConfigs.set('desktop', createDefaultFxConfig(false));
    this.fxConfigs.set('synth', createDefaultFxConfig(true));
    this.fxConfigs.set('master', createDefaultFxConfig(false));
  }

  private resolveAudioContextCtor(): AudioContextConstructor {
    if (this.audioContextCtor) return this.audioContextCtor;
    if (typeof window !== 'undefined') {
      const ctor =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: AudioContextConstructor }).webkitAudioContext;
      if (ctor) return ctor;
    }
    throw new Error('AudioContext no está disponible en este entorno.');
  }

  public getActualSampleRate(): number | null {
    return this.ctx ? this.ctx.sampleRate : null;
  }

  public getRequestedSampleRate(): number | null {
    return this.requestedSampleRateHz;
  }

  public hasContext(): boolean {
    return this.ctx !== null;
  }

  /**
   * Adapts the audio engine sample rate. Pass 0 (or <= 0) for automatic/device native rate.
   * Rebuilds the Web Audio graph cleanly if an AudioContext is already active, without
   * stopping live MediaStream tracks or losing FX / fader / track buffer state.
   */
  public async setSampleRate(sampleRateHz: number): Promise<AudioNegotiationResult> {
    const normalizedRequested =
      Number.isFinite(sampleRateHz) && sampleRateHz > 0 ? Math.round(sampleRateHz) : null;

    if (this.rebuildPromise) {
      await this.rebuildPromise;
    }

    // Lazy: if context has not been created yet, simply store preference
    if (!this.ctx) {
      this.requestedSampleRateHz = normalizedRequested;
      return {
        requestedSampleRateHz: normalizedRequested,
        actualSampleRateHz: normalizedRequested ?? 0,
        matched: true,
        rebuilt: false,
        warning: null,
      };
    }

    // No rebuild needed if active context already matches requested explicit rate
    if (normalizedRequested !== null && this.ctx.sampleRate === normalizedRequested) {
      this.requestedSampleRateHz = normalizedRequested;
      return {
        requestedSampleRateHz: normalizedRequested,
        actualSampleRateHz: this.ctx.sampleRate,
        matched: true,
        rebuilt: false,
        warning: null,
      };
    }

    // If auto mode requested and context already exists with same preference, keep running
    if (normalizedRequested === null && this.requestedSampleRateHz === null) {
      return {
        requestedSampleRateHz: null,
        actualSampleRateHz: this.ctx.sampleRate,
        matched: true,
        rebuilt: false,
        warning: null,
      };
    }

    this.requestedSampleRateHz = normalizedRequested;
    const task = this.rebuildContext(normalizedRequested);
    this.rebuildPromise = task;
    try {
      return await task;
    } finally {
      this.rebuildPromise = null;
    }
  }

  private async rebuildContext(
    requestedHz: number | null
  ): Promise<AudioNegotiationResult> {
    // 1. Snapshot runtime state without stopping live hardware streams
    const wasPlaying = this.isPlayingTracks;
    const resumePos = this.getTransportPosition();
    const tracksSnapshot = [...this.lastTracksSnapshot];
    const savedStreams: Partial<
      Record<
        AudioChannelId,
        { stream: MediaStream; ownsStream: boolean; volume: number; muted: boolean }
      >
    > = {};

    (['mic', 'daw', 'desktop'] as AudioChannelId[]).forEach((ch) => {
      const bus = this.rawSources[ch];
      if (bus.stream && bus.source) {
        const level = this.busFaderLevels.get(ch) || { volume: 1, muted: false };
        savedStreams[ch] = {
          stream: bus.stream,
          ownsStream: bus.ownsStream,
          volume: level.volume,
          muted: level.muted,
        };
      }
      safeDisconnect(bus.source);
      this.rawSources[ch] = { source: null, stream: null, ownsStream: false };
    });

    // 2. Stop playback sources, synth voices, and timers cleanly
    this.stopAllTrackSources();
    this.isPlayingTracks = false;
    this.stopAllVoicesAndTimers();

    // 3. Tear down old graph nodes & close previous AudioContext
    this.teardownGraphNodes();
    const oldCtx = this.ctx;
    this.ctx = null;
    if (oldCtx && oldCtx.state !== 'closed') {
      try {
        await oldCtx.close();
      } catch {
        // ignore close error
      }
    }

    // 4. Create new AudioContext with fallback if requested sample rate is unsupported
    const AudioCtx = this.resolveAudioContextCtor();
    let newCtx: AudioContext;
    let fallbackUsed = false;
    let warning: string | null = null;

    if (requestedHz !== null) {
      try {
        newCtx = new AudioCtx({
          sampleRate: requestedHz,
          latencyHint: 'playback',
        });
      } catch {
        fallbackUsed = true;
        newCtx = new AudioCtx({ latencyHint: 'playback' });
        warning = `El dispositivo o navegador no admite ${requestedHz} Hz. Se usó la frecuencia compatible ${newCtx.sampleRate} Hz.`;
      }
    } else {
      newCtx = new AudioCtx({ latencyHint: 'playback' });
    }

    this.initContextGraph(newCtx);

    const actualHz = newCtx.sampleRate;
    const matched = requestedHz === null ? true : !fallbackUsed && actualHz === requestedHz;
    if (!matched && !warning && requestedHz !== null) {
      warning = `Se solicitó ${requestedHz} Hz, pero el sistema negoció ${actualHz} Hz. Ajusta la frecuencia en Windows (mmsys.cpl) o usa ${actualHz} Hz.`;
    }

    // 5. Ensure master strip and re-create strips for active tracks & saved streams
    this.ensureStrip('master');
    if (this.fxConfigs.get('synth')) {
      this.ensureStrip('synth');
    }
    this.trackBuffers.forEach((_buf, trackId) => {
      this.ensureStrip(trackId);
    });

    (['mic', 'daw', 'desktop'] as AudioChannelId[]).forEach((ch) => {
      const saved = savedStreams[ch];
      if (!saved) return;
      const attached = this.attachStream(ch, saved.stream, saved.volume, saved.muted, saved.ownsStream);
      if (!attached && saved.ownsStream) {
        saved.stream.getTracks().forEach((t) => t.stop());
      }
    });

    // 6. Resume multitrack playback if it was running
    if (wasPlaying && tracksSnapshot.length > 0) {
      this.playTracks(tracksSnapshot, resumePos);
    }

    return {
      requestedSampleRateHz: requestedHz,
      actualSampleRateHz: actualHz,
      matched,
      rebuilt: true,
      warning,
      fallbackSampleRateHz: matched ? undefined : actualHz,
    };
  }

  private initContextGraph(ctx: AudioContext) {
    this.ctx = ctx;
    this.sharedReverbBuffer = null;

    this.dest = ctx.createMediaStreamDestination();

    // Separated monitoring bus: direct (bypass Master FX) vs mirrored Master FX
    const masterCfg = this.fxConfigs.get('master');
    const masterMonitorOn = Boolean(masterCfg?.monitorEnabled);
    const masterVolState = this.busFaderLevels.get('master') || { volume: 1, muted: false };

    this.directMonitorBus = ctx.createGain();
    this.directMonitorGate = ctx.createGain();
    this.monitorMasterInput = ctx.createGain();
    this.monitorMasterFxOut = ctx.createGain();
    this.masterMonitorGate = ctx.createGain();
    this.monitorVolumeGain = ctx.createGain();

    this.directMonitorGate.gain.value = masterMonitorOn ? 0 : 1;
    this.masterMonitorGate.gain.value = masterMonitorOn ? 1 : 0;
    this.monitorVolumeGain.gain.value = masterVolState.muted ? 0 : masterVolState.volume;

    this.directMonitorBus.connect(this.directMonitorGate);
    this.directMonitorGate.connect(this.monitorVolumeGain);

    this.monitorMasterInput.connect(this.monitorMasterFxOut);
    this.monitorMasterFxOut.connect(this.masterMonitorGate);
    this.masterMonitorGate.connect(this.monitorVolumeGain);

    this.monitorVolumeGain.connect(ctx.destination);
    this.monitorMasterCompiledSlots = [];
    this.monitorMasterTopologyKey = 'off|off|off|off';

    // Zero-amplitude keep-alive so recording MediaStream stays clocked even with no active inputs
    if (typeof ctx.createConstantSource === 'function') {
      try {
        const keepAlive = ctx.createConstantSource();
        keepAlive.offset.value = 0;
        const keepGain = ctx.createGain();
        keepGain.gain.value = 0;
        keepAlive.connect(keepGain);
        keepGain.connect(this.dest);
        keepAlive.start(0);
        this.keepAliveSource = keepAlive;
        this.keepAliveGain = keepGain;
      } catch {
        // ignore if unsupported in mock/legacy context
      }
    }
  }

  private ensureContext(): AudioContext {
    if (!this.ctx) {
      const AudioCtx = this.resolveAudioContextCtor();
      let newCtx: AudioContext;
      if (this.requestedSampleRateHz !== null) {
        try {
          newCtx = new AudioCtx({
            sampleRate: this.requestedSampleRateHz,
            latencyHint: 'playback',
          });
        } catch {
          newCtx = new AudioCtx({ latencyHint: 'playback' });
        }
      } else {
        newCtx = new AudioCtx({ latencyHint: 'playback' });
      }
      this.initContextGraph(newCtx);
    }
    if (this.ctx && this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
    return this.ctx!;
  }

  public async ensureReadyForRecording(): Promise<MediaStream | null> {
    const ctx = this.ensureContext();
    this.ensureStrip('master');
    if (ctx.state === 'suspended') {
      try {
        await ctx.resume();
      } catch {
        // ignore autoplay restrictions
      }
    }
    return this.dest ? this.dest.stream : null;
  }

  private ensureReverbBuffer(ctx: AudioContext): AudioBuffer {
    if (this.sharedReverbBuffer && this.sharedReverbBuffer.sampleRate === ctx.sampleRate) {
      return this.sharedReverbBuffer;
    }
    const duration = 1.05;
    const len = Math.max(1, Math.floor(ctx.sampleRate * duration));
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
          safeDisconnect(hpf);
          safeDisconnect(low);
          safeDisconnect(mid);
          safeDisconnect(high);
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
          safeDisconnect(comp);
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
          safeDisconnect(shaper);
          safeDisconnect(tone);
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
          safeDisconnect(splitIn);
          safeDisconnect(dry);
          safeDisconnect(delay);
          safeDisconnect(fb);
          safeDisconnect(wet);
          safeDisconnect(mergeOut);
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
          safeDisconnect(splitIn);
          safeDisconnect(dry);
          safeDisconnect(conv);
          safeDisconnect(wet);
          safeDisconnect(mergeOut);
        },
      };
      compiled.update(slot, ctx.currentTime);
      return compiled;
    }

    return null;
  }

  private wireNodeChain(
    ctx: AudioContext,
    inputNode: AudioNode,
    outputNode: AudioNode,
    prevSlots: CompiledSlot[],
    prevKey: string,
    cfgSlots: VstSlotState[]
  ): { compiledSlots: CompiledSlot[]; topologyKey: string } {
    const newKey = slotTopologyKey(cfgSlots);
    const now = ctx.currentTime;

    if (prevKey === newKey) {
      let activeIdx = 0;
      for (const s of cfgSlots) {
        if (s.enabled && s.type !== 'none') {
          prevSlots[activeIdx]?.update(s, now);
          activeIdx += 1;
        }
      }
      return { compiledSlots: prevSlots, topologyKey: newKey };
    }

    safeDisconnect(inputNode);
    prevSlots.forEach((c) => c.dispose());
    const nextSlots: CompiledSlot[] = [];

    let prevNode: AudioNode = inputNode;
    for (const slot of cfgSlots) {
      const compiled = this.buildCompiledSlot(ctx, slot);
      if (compiled) {
        prevNode.connect(compiled.input);
        prevNode = compiled.output;
        nextSlots.push(compiled);
      }
    }
    prevNode.connect(outputNode);
    return { compiledSlots: nextSlots, topologyKey: newKey };
  }

  private wireStripSlots(ctx: AudioContext, strip: FxChannelStrip, cfg: ChannelFxConfig) {
    const result = this.wireNodeChain(
      ctx,
      strip.input,
      strip.fxOut,
      strip.compiledSlots,
      strip.topologyKey,
      cfg.slots
    );
    strip.compiledSlots = result.compiledSlots;
    strip.topologyKey = result.topologyKey;
  }

  private syncMonitorMasterSlots(ctx: AudioContext, masterCfg: ChannelFxConfig) {
    if (!this.monitorMasterInput || !this.monitorMasterFxOut) return;

    if (!masterCfg.monitorEnabled) {
      // Bypass and dispose mirrored slots while Master monitoring is off (0 extra CPU)
      if (this.monitorMasterTopologyKey !== 'off|off|off|off' || this.monitorMasterCompiledSlots.length > 0) {
        safeDisconnect(this.monitorMasterInput);
        this.monitorMasterCompiledSlots.forEach((c) => c.dispose());
        this.monitorMasterCompiledSlots = [];
        this.monitorMasterInput.connect(this.monitorMasterFxOut);
        this.monitorMasterTopologyKey = 'off|off|off|off';
      }
      return;
    }

    const result = this.wireNodeChain(
      ctx,
      this.monitorMasterInput,
      this.monitorMasterFxOut,
      this.monitorMasterCompiledSlots,
      this.monitorMasterTopologyKey,
      masterCfg.slots
    );
    this.monitorMasterCompiledSlots = result.compiledSlots;
    this.monitorMasterTopologyKey = result.topologyKey;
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
      this.fxConfigs.get(targetId) || createDefaultFxConfig(isPlaybackChannel(targetId));
    this.fxConfigs.set(targetId, cfg);

    const volState = this.busFaderLevels.get(targetId) || { volume: 1, muted: false };
    faderGain.gain.value = volState.muted ? 0 : volState.volume;

    // Default initial bypass wire
    input.connect(fxOut);
    fxOut.connect(faderGain);
    faderGain.connect(analyser);

    if (targetId === 'master') {
      // RECORDING ONLY: Record Master feeds this.dest and NEVER ctx.destination directly.
      // This guarantees unmonitored live inputs (mic/daw/desktop) can never leak to speakers.
      if (this.dest) {
        faderGain.connect(this.dest);
      }
      monitorGain.gain.value = cfg.monitorEnabled ? 1 : 0;
      this.syncMonitorMasterSlots(ctx, cfg);
    } else {
      // Always feed Record Master so recording captures all active sources with Master FX
      const masterStrip = this.strips.get('master');
      if (masterStrip) {
        faderGain.connect(masterStrip.input);
      }

      // Monitoring respects each channel's own monitorEnabled flag.
      // Live inputs ('mic', 'daw', 'desktop') stay muted on speakers unless explicitly enabled.
      const allowMonitor = isPlaybackChannel(targetId)
        ? cfg.monitorEnabled !== false
        : Boolean(cfg.monitorEnabled);
      monitorGain.gain.value = allowMonitor ? 1 : 0;

      faderGain.connect(monitorGain);
      if (this.directMonitorBus) {
        monitorGain.connect(this.directMonitorBus);
      }
      if (this.monitorMasterInput) {
        monitorGain.connect(this.monitorMasterInput);
      }
    }

    const strip: FxChannelStrip = {
      input,
      fxOut,
      panNode: null,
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
      const masterOn = Boolean(cfg.monitorEnabled);
      strip.monitorGain.gain.setTargetAtTime(masterOn ? 1 : 0, now, 0.015);
      this.syncMonitorMasterSlots(this.ctx, cfg);
      if (this.directMonitorGate) {
        this.directMonitorGate.gain.setTargetAtTime(masterOn ? 0 : 1, now, 0.015);
      }
      if (this.masterMonitorGate) {
        this.masterMonitorGate.gain.setTargetAtTime(masterOn ? 1 : 0, now, 0.015);
      }
    } else {
      const allowMonitor = isPlaybackChannel(targetId)
        ? cfg.monitorEnabled !== false
        : Boolean(cfg.monitorEnabled);
      strip.monitorGain.gain.setTargetAtTime(allowMonitor ? 1 : 0, now, 0.015);
    }
  }

  public setMasterVolume(volume: number) {
    const val = Math.max(0, Math.min(1.4, volume));
    this.busFaderLevels.set('master', { volume: val, muted: false });
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const strip = this.strips.get('master');
    if (strip) {
      strip.faderGain.gain.setTargetAtTime(val, now, 0.015);
    }
    if (this.monitorVolumeGain) {
      this.monitorVolumeGain.gain.setTargetAtTime(val, now, 0.015);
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

    // All channels — including 'desktop' (system/screen audio) — enter their own
    // FxChannelStrip and route into Record Master so volume, Master FX, Limiter,
    // recording, and feedback-safe monitoring all work consistently.
    this.busFaderLevels.set(channel, { volume: initialVolume, muted });
    const strip = this.ensureStrip(channel);
    strip.faderGain.gain.value = muted ? 0 : initialVolume;
    source.connect(strip.input);

    this.rawSources[channel] = {
      source,
      stream: busStream,
      ownsStream,
    };

    return true;
  }

  public detachChannel(channel: AudioChannelId) {
    const bus = this.rawSources[channel];
    safeDisconnect(bus.source);
    if (bus.ownsStream && bus.stream) {
      bus.stream.getTracks().forEach((t) => t.stop());
    }
    this.rawSources[channel] = { source: null, stream: null, ownsStream: false };
  }

  public setChannelGain(channel: AudioChannelId, volume: number, muted: boolean) {
    this.busFaderLevels.set(channel, { volume, muted });
    if (!this.ctx) return;
    const value = muted ? 0 : Math.max(0, Math.min(1.5, volume));
    const strip = this.strips.get(channel);
    if (strip) {
      strip.faderGain.gain.setTargetAtTime(value, this.ctx.currentTime, 0.015);
    }
  }

  public readChannelDb(target: FxTargetId | 'desktop'): number {
    const analyser = this.strips.get(target)?.analyser ?? null;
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
    blobUrl?: string,
    sourceFileRef?: string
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
      pan: 0,
      muted: false,
      solo: false,
      loop: false,
      startOffsetSec: 0,
      clipInSec: 0,
      clipOutSec: Number(decoded.duration.toFixed(3)),
      sourceFileRef,
      missingSource: false,
      peaks: extractWaveformPeaks(decoded, 64),
      blobUrl,
    };
  }

  public getTrackBuffer(id: string): AudioBuffer | undefined {
    return this.trackBuffers.get(id);
  }

  public getTrackBufferCount(): number {
    return this.trackBuffers.size;
  }

  private applyStripPan(strip: FxChannelStrip, panValue: number | undefined, now: number) {
    if (!this.ctx) return;
    const pan = clampPan(panValue);
    if (!strip.panNode) {
      // Lazy: allocate StereoPannerNode only when a track pans off center (0% extra overhead centered)
      if (Math.abs(pan) < 0.005 || typeof this.ctx.createStereoPanner !== 'function') {
        return;
      }
      const panner = this.ctx.createStereoPanner();
      panner.pan.value = pan;
      try {
        strip.fxOut.disconnect(strip.faderGain);
      } catch {
        // ignore if topology changed
      }
      strip.fxOut.connect(panner);
      panner.connect(strip.faderGain);
      strip.panNode = panner;
      return;
    }
    strip.panNode.pan.setTargetAtTime(pan, now, 0.015);
  }

  private disposeStrip(strip: FxChannelStrip) {
    strip.compiledSlots.forEach((c) => c.dispose());
    strip.compiledSlots = [];
    safeDisconnect(strip.input);
    safeDisconnect(strip.fxOut);
    safeDisconnect(strip.panNode);
    strip.panNode = null;
    safeDisconnect(strip.faderGain);
    safeDisconnect(strip.monitorGain);
    safeDisconnect(strip.analyser);
    safeDisconnect(strip.tapDest);
    strip.tapDest = null;
  }

  public removeTrackBuffer(id: string) {
    this.stopSingleTrackSource(id);
    this.trackBuffers.delete(id);
    const strip = this.strips.get(id);
    if (strip) {
      this.disposeStrip(strip);
      this.strips.delete(id);
    }
    this.fxConfigs.delete(id);
    this.busFaderLevels.delete(id);
  }

  /** Releases all DAW track buffers and strips (e.g. when switching or closing a project). */
  public clearAllTracks() {
    this.stopTracks();
    for (const id of Array.from(this.trackBuffers.keys())) {
      this.removeTrackBuffer(id);
    }
    this.lastTracksSnapshot = [];
  }

  /**
   * Renders a full stereo offline mixdown WAV matching audible tracks, volume,
   * constant-power pan, mute/solo, timeline offset, non-destructive trim, and Master volume.
   */
  public exportOfflineMixWav(
    tracks: readonly DawTrackMeta[],
    masterVolume: number
  ): { blob: Blob; stats: Omit<OfflineMixResult, 'left' | 'right'> } {
    const result = mixTracksOffline(
      tracks,
      this.trackBuffers,
      masterVolume,
      this.ctx?.sampleRate
    );
    const wavBytes = encodeStereoPcmToWavBytes(result.left, result.right, result.sampleRate);
    const copy = new Uint8Array(wavBytes.byteLength);
    copy.set(wavBytes);
    const { left: _l, right: _r, ...stats } = result;
    return {
      blob: new Blob([copy], { type: 'audio/wav' }),
      stats,
    };
  }

  private stopSingleTrackSource(id: string) {
    const inst = this.playingSources.get(id);
    if (inst) {
      inst.source.onended = null;
      try {
        inst.source.stop();
      } catch {
        // already stopped
      }
      safeDisconnect(inst.source);
      safeDisconnect(inst.gain);
      this.playingSources.delete(id);
    }
  }

  public updateTrackMix(tracks: DawTrackMeta[]) {
    this.lastTracksSnapshot = tracks;
    if (!this.ctx) return;
    const anySolo = tracks.some((t) => t.solo);
    const now = this.ctx.currentTime;
    for (const t of tracks) {
      const audible = !t.muted && (!anySolo || t.solo);
      this.busFaderLevels.set(t.id, { volume: t.volume, muted: !audible });
      const strip = this.strips.get(t.id);
      if (strip) {
        strip.faderGain.gain.setTargetAtTime(audible ? t.volume : 0, now, 0.015);
        this.applyStripPan(strip, t.pan, now);
      }
      const inst = this.playingSources.get(t.id);
      if (inst) {
        inst.source.loop = t.loop;
      }
    }
  }

  public playTracks(tracks: DawTrackMeta[], fromSec: number) {
    const ctx = this.ensureContext();
    this.lastTracksSnapshot = tracks;
    this.stopAllTrackSources();

    const anySolo = tracks.some((t) => t.solo);
    this.playbackOffsetSec = Math.max(0, fromSec);
    this.playbackStartCtxTime = ctx.currentTime;
    this.isPlayingTracks = true;

    for (const track of tracks) {
      const buffer = this.trackBuffers.get(track.id);
      if (!buffer) continue;

      const clipStartOnTimeline = clampOffsetSec(track.startOffsetSec);
      const { clipInSec, clipOutSec, effectiveDurationSec } = clampNonDestructiveClip({
        durationSec: buffer.duration,
        clipInSec: track.clipInSec,
        clipOutSec: track.clipOutSec,
      });
      if (effectiveDurationSec <= 0) continue;

      let scheduleDelaySec = 0;
      let startOffset = clipInSec;
      let playDuration: number | undefined;

      if (track.loop) {
        if (this.playbackOffsetSec < clipStartOnTimeline) {
          scheduleDelaySec = clipStartOnTimeline - this.playbackOffsetSec;
          startOffset = clipInSec;
        } else {
          const elapsedInClip = (this.playbackOffsetSec - clipStartOnTimeline) % effectiveDurationSec;
          startOffset = clipInSec + elapsedInClip;
        }
      } else {
        const clipEndOnTimeline = clipStartOnTimeline + effectiveDurationSec;
        if (this.playbackOffsetSec >= clipEndOnTimeline) {
          continue;
        }
        if (this.playbackOffsetSec < clipStartOnTimeline) {
          scheduleDelaySec = clipStartOnTimeline - this.playbackOffsetSec;
          startOffset = clipInSec;
          playDuration = effectiveDurationSec;
        } else {
          const elapsedInClip = this.playbackOffsetSec - clipStartOnTimeline;
          startOffset = clipInSec + elapsedInClip;
          playDuration = Math.max(0.01, effectiveDurationSec - elapsedInClip);
        }
      }

      const audible = !track.muted && (!anySolo || track.solo);
      this.busFaderLevels.set(track.id, { volume: track.volume, muted: !audible });
      const strip = this.ensureStrip(track.id);
      strip.faderGain.gain.value = audible ? track.volume : 0;
      this.applyStripPan(strip, track.pan, ctx.currentTime);

      const src = ctx.createBufferSource();
      src.buffer = buffer;
      src.loop = track.loop;
      if (track.loop) {
        src.loopStart = clipInSec;
        src.loopEnd = clipOutSec;
      }
      const unityGain = ctx.createGain();
      unityGain.gain.value = 1;

      src.connect(unityGain);
      unityGain.connect(strip.input);
      src.onended = () => {
        safeDisconnect(src);
        safeDisconnect(unityGain);
        if (this.playingSources.get(track.id)?.source === src) {
          this.playingSources.delete(track.id);
        }
      };

      const startWhen = ctx.currentTime + scheduleDelaySec;
      if (!track.loop && playDuration !== undefined) {
        src.start(startWhen, startOffset, playDuration);
      } else {
        src.start(startWhen, startOffset);
      }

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

  private stopAllVoicesAndTimers() {
    this.cleanupTimers.forEach((timerId) => clearTimeout(timerId));
    this.cleanupTimers.clear();
    const voices = [...this.activeVoices];
    this.activeVoices = [];
    voices.forEach((v) => v.stop());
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
    const handle = {
      stop: () => {
        if (stopped) return;
        stopped = true;
        this.activeVoices = this.activeVoices.filter((v) => v !== handle);

        if (ctx.state === 'closed') {
          safeDisconnect(osc1);
          safeDisconnect(osc2);
          safeDisconnect(filter);
          safeDisconnect(env);
          return;
        }

        const t = ctx.currentTime;
        env.gain.cancelScheduledValues(t);
        env.gain.setValueAtTime(Math.max(0.001, env.gain.value), t);
        env.gain.exponentialRampToValueAtTime(0.0001, t + release);
        try {
          osc1.stop(t + release + 0.03);
          osc2.stop(t + release + 0.03);
        } catch {
          // ignore if already stopped
        }
        const timerId = setTimeout(() => {
          this.cleanupTimers.delete(timerId);
          safeDisconnect(osc1);
          safeDisconnect(osc2);
          safeDisconnect(filter);
          safeDisconnect(env);
        }, (release + 0.08) * 1000);
        this.cleanupTimers.add(timerId);
      },
    };

    this.activeVoices.push(handle);
    return () => {
      handle.stop();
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
      osc.onended = () => {
        safeDisconnect(osc);
        safeDisconnect(gain);
      };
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
      osc.onended = () => {
        safeDisconnect(osc);
        safeDisconnect(gain);
      };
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
      osc.onended = () => {
        safeDisconnect(osc);
        safeDisconnect(hp);
        safeDisconnect(gain);
      };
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
      osc.onended = () => {
        safeDisconnect(osc);
        safeDisconnect(gain);
      };
      osc.start(now);
      osc.stop(now + 0.05);
    }
  }

  private teardownGraphNodes() {
    if (this.keepAliveSource) {
      try {
        this.keepAliveSource.stop();
      } catch {
        // ignore
      }
      safeDisconnect(this.keepAliveSource);
      this.keepAliveSource = null;
    }
    safeDisconnect(this.keepAliveGain);
    this.keepAliveGain = null;

    this.monitorMasterCompiledSlots.forEach((c) => c.dispose());
    this.monitorMasterCompiledSlots = [];
    this.monitorMasterTopologyKey = 'off|off|off|off';

    safeDisconnect(this.directMonitorBus);
    safeDisconnect(this.directMonitorGate);
    safeDisconnect(this.monitorMasterInput);
    safeDisconnect(this.monitorMasterFxOut);
    safeDisconnect(this.masterMonitorGate);
    safeDisconnect(this.monitorVolumeGain);
    safeDisconnect(this.dest);

    this.directMonitorBus = null;
    this.directMonitorGate = null;
    this.monitorMasterInput = null;
    this.monitorMasterFxOut = null;
    this.masterMonitorGate = null;
    this.monitorVolumeGain = null;
    this.dest = null;

    this.strips.forEach((s) => this.disposeStrip(s));
    this.strips.clear();
    this.sharedReverbBuffer = null;
  }

  public dispose() {
    this.stopAllTrackSources();
    this.isPlayingTracks = false;
    this.stopAllVoicesAndTimers();
    this.detachChannel('mic');
    this.detachChannel('daw');
    this.detachChannel('desktop');
    this.teardownGraphNodes();
    this.trackBuffers.clear();
    this.lastTracksSnapshot = [];
    if (this.ctx) {
      const ctx = this.ctx;
      this.ctx = null;
      if (ctx.state !== 'closed') {
        void ctx.close();
      }
    }
  }
}
