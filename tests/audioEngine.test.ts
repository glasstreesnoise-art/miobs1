import assert from 'node:assert/strict';
import test from 'node:test';
import type { ChannelFxConfig, DawTrackMeta } from '../src/types/studio';
import { createDefaultFxConfig, VST_CHAIN_PRESETS } from '../src/utils/audioEffects';
import {
  inspectAudioTrackCapabilities,
  StudioAudioEngine,
  type AudioContextConstructor,
} from '../src/utils/audioEngine';

// Minimal deterministic Web Audio graph spy for verifying exact node routing,
// gain states, FX mirroring, sample-rate rebuilds, and node disconnection.

interface FakeAudioParam {
  value: number;
  setValueAtTime: (v: number, t: number) => void;
  setTargetAtTime: (v: number, t: number, tc: number) => void;
  linearRampToValueAtTime: (v: number, t: number) => void;
  exponentialRampToValueAtTime: (v: number, t: number) => void;
  cancelScheduledValues: (t: number) => void;
}

function makeParam(initial = 0): FakeAudioParam {
  const param: FakeAudioParam = {
    value: initial,
    setValueAtTime(v: number) {
      param.value = v;
    },
    setTargetAtTime(v: number) {
      param.value = v;
    },
    linearRampToValueAtTime(v: number) {
      param.value = v;
    },
    exponentialRampToValueAtTime(v: number) {
      param.value = v;
    },
    cancelScheduledValues() {
      // no-op
    },
  };
  return param;
}

class FakeAudioNode {
  readonly kind: string;
  readonly id: number;
  readonly outputs = new Set<FakeAudioNode>();
  readonly inputs = new Set<FakeAudioNode>();
  disconnectCalls = 0;

  constructor(kind: string, id: number) {
    this.kind = kind;
    this.id = id;
  }

  connect(target: FakeAudioNode): FakeAudioNode {
    this.outputs.add(target);
    target.inputs.add(this);
    return target;
  }

  disconnect(target?: FakeAudioNode) {
    this.disconnectCalls += 1;
    if (target) {
      this.outputs.delete(target);
      target.inputs.delete(this);
      return;
    }
    for (const out of this.outputs) {
      out.inputs.delete(this);
    }
    this.outputs.clear();
  }
}

class FakeGainNode extends FakeAudioNode {
  readonly gain = makeParam(1);
  constructor(id: number) {
    super('Gain', id);
  }
}

class FakeAnalyserNode extends FakeAudioNode {
  fftSize = 128;
  smoothingTimeConstant = 0.65;
  constructor(id: number) {
    super('Analyser', id);
  }
  getByteTimeDomainData(arr: Uint8Array) {
    arr.fill(128);
  }
}

class FakeBiquadFilterNode extends FakeAudioNode {
  type = 'lowpass';
  readonly frequency = makeParam(350);
  readonly gain = makeParam(0);
  readonly Q = makeParam(1);
  constructor(id: number) {
    super('BiquadFilter', id);
  }
}

class FakeDynamicsCompressorNode extends FakeAudioNode {
  readonly threshold = makeParam(-24);
  readonly knee = makeParam(30);
  readonly ratio = makeParam(12);
  readonly attack = makeParam(0.003);
  readonly release = makeParam(0.25);
  constructor(id: number) {
    super('Compressor', id);
  }
}

class FakeWaveShaperNode extends FakeAudioNode {
  curve: Float32Array | null = null;
  oversample = 'none';
  constructor(id: number) {
    super('WaveShaper', id);
  }
}

class FakeDelayNode extends FakeAudioNode {
  readonly delayTime = makeParam(0);
  constructor(id: number) {
    super('Delay', id);
  }
}

class FakeConvolverNode extends FakeAudioNode {
  buffer: FakeAudioBuffer | null = null;
  constructor(id: number) {
    super('Convolver', id);
  }
}

class FakeAudioBuffer {
  readonly numberOfChannels: number;
  readonly length: number;
  readonly sampleRate: number;
  readonly duration: number;
  private readonly channels: Float32Array[];

  constructor(numberOfChannels: number, length: number, sampleRate: number) {
    this.numberOfChannels = numberOfChannels;
    this.length = length;
    this.sampleRate = sampleRate;
    this.duration = length / sampleRate;
    this.channels = Array.from({ length: numberOfChannels }, () => new Float32Array(length));
  }

  getChannelData(ch: number): Float32Array {
    return this.channels[ch];
  }
}

class FakeScheduledNode extends FakeAudioNode {
  onended: (() => void) | null = null;
  started = false;
  stopped = false;

  start() {
    this.started = true;
  }

  stop() {
    this.stopped = true;
  }

  triggerEnded() {
    this.onended?.();
  }
}

class FakeOscillatorNode extends FakeScheduledNode {
  type = 'sine';
  readonly frequency = makeParam(440);
  constructor(id: number) {
    super('Oscillator', id);
  }
}

class FakeBufferSourceNode extends FakeScheduledNode {
  buffer: FakeAudioBuffer | null = null;
  loop = false;
  constructor(id: number) {
    super('BufferSource', id);
  }
}

class FakeConstantSourceNode extends FakeScheduledNode {
  readonly offset = makeParam(0);
  constructor(id: number) {
    super('ConstantSource', id);
  }
}

class FakeTrack {
  readonly kind: 'audio' | 'video';
  stopped = false;
  private readonly settings: Record<string, unknown>;
  private readonly capabilities: Record<string, unknown>;

  constructor(
    kind: 'audio' | 'video' = 'audio',
    settings: Record<string, unknown> = {},
    capabilities: Record<string, unknown> = {}
  ) {
    this.kind = kind;
    this.settings = settings;
    this.capabilities = capabilities;
  }

  stop() {
    this.stopped = true;
  }

  getSettings() {
    return this.settings;
  }

  getCapabilities() {
    return this.capabilities;
  }
}

class FakeMediaStream {
  readonly tracks: FakeTrack[];
  constructor(tracks: FakeTrack[] = [new FakeTrack('audio')]) {
    this.tracks = tracks;
  }
  getAudioTracks() {
    return this.tracks.filter((t) => t.kind === 'audio');
  }
  getTracks() {
    return this.tracks;
  }
}

// Install minimal MediaStream shim for Node tests where absent
if (typeof globalThis.MediaStream === 'undefined') {
  (globalThis as unknown as { MediaStream: typeof FakeMediaStream }).MediaStream = FakeMediaStream;
}

class FakeMediaStreamDestNode extends FakeAudioNode {
  readonly stream = new FakeMediaStream([new FakeTrack('audio')]);
  constructor(id: number) {
    super('MediaStreamDestination', id);
  }
}

class FakeMediaStreamSourceNode extends FakeAudioNode {
  readonly stream: FakeMediaStream;
  constructor(id: number, stream: FakeMediaStream) {
    super('MediaStreamSource', id);
    this.stream = stream;
  }
}

function createFakeAudioContextRegistry(options?: {
  rejectRates?: number[];
  clampRateTo?: number;
}) {
  const contexts: FakeAudioContext[] = [];
  let nextId = 1;

  class FakeAudioContext {
    readonly sampleRate: number;
    state: AudioContextState = 'running';
    currentTime = 0;
    readonly destination = new FakeAudioNode('Destination', nextId++);
    readonly createdNodes: FakeAudioNode[] = [];
    closed = false;

    constructor(cfg?: AudioContextOptions) {
      if (cfg?.sampleRate && options?.rejectRates?.includes(cfg.sampleRate)) {
        const err = new Error(`Unsupported sampleRate: ${cfg.sampleRate}`);
        err.name = 'NotSupportedError';
        throw err;
      }
      this.sampleRate = options?.clampRateTo ?? cfg?.sampleRate ?? 48000;
      contexts.push(this);
    }

    private track<T extends FakeAudioNode>(node: T): T {
      this.createdNodes.push(node);
      return node;
    }

    createGain() {
      return this.track(new FakeGainNode(nextId++));
    }
    createAnalyser() {
      return this.track(new FakeAnalyserNode(nextId++));
    }
    createBiquadFilter() {
      return this.track(new FakeBiquadFilterNode(nextId++));
    }
    createDynamicsCompressor() {
      return this.track(new FakeDynamicsCompressorNode(nextId++));
    }
    createWaveShaper() {
      return this.track(new FakeWaveShaperNode(nextId++));
    }
    createDelay() {
      return this.track(new FakeDelayNode(nextId++));
    }
    createConvolver() {
      return this.track(new FakeConvolverNode(nextId++));
    }
    createOscillator() {
      return this.track(new FakeOscillatorNode(nextId++));
    }
    createBufferSource() {
      return this.track(new FakeBufferSourceNode(nextId++));
    }
    createConstantSource() {
      return this.track(new FakeConstantSourceNode(nextId++));
    }
    createMediaStreamDestination() {
      return this.track(new FakeMediaStreamDestNode(nextId++));
    }
    createMediaStreamSource(stream: FakeMediaStream) {
      return this.track(new FakeMediaStreamSourceNode(nextId++, stream));
    }
    createBuffer(channels: number, length: number, sampleRate: number) {
      return new FakeAudioBuffer(channels, length, sampleRate);
    }
    async decodeAudioData() {
      return new FakeAudioBuffer(2, this.sampleRate * 2, this.sampleRate);
    }
    async resume() {
      this.state = 'running';
    }
    async close() {
      this.closed = true;
      this.state = 'closed';
    }
  }

  return {
    contexts,
    ctor: FakeAudioContext as unknown as AudioContextConstructor,
  };
}

/**
 * Computes effective linear gain along all simple directed paths from `start` to `end`.
 * Returns array of path products so we can detect BOTH feedback leaks and duplicate signals.
 */
function findSignalPaths(
  start: FakeAudioNode,
  end: FakeAudioNode
): { nodes: FakeAudioNode[]; gain: number }[] {
  const results: { nodes: FakeAudioNode[]; gain: number }[] = [];

  const dfs = (node: FakeAudioNode, visited: Set<FakeAudioNode>, path: FakeAudioNode[], accGain: number) => {
    if (node === end) {
      results.push({ nodes: [...path], gain: accGain });
      return;
    }
    for (const next of node.outputs) {
      if (visited.has(next)) continue;
      const g = next instanceof FakeGainNode ? next.gain.value : 1;
      visited.add(next);
      path.push(next);
      dfs(next, visited, path, accGain * g);
      path.pop();
      visited.delete(next);
    }
  };

  dfs(start, new Set([start]), [start], 1);
  return results;
}

function sumAudibleGain(paths: { gain: number }[]): number {
  return paths.reduce((sum, p) => sum + p.gain, 0);
}

test('Task 1: Master monitoring isolates recording, prevents mic feedback, applies Master FX, and never duplicates signals', () => {
  const reg = createFakeAudioContextRegistry();
  const engine = new StudioAudioEngine({
    audioContextCtor: reg.ctor,
    initialSampleRateHz: 44100,
  });

  // Connect mic and desktop streams
  const micStream = new FakeMediaStream([new FakeTrack('audio')]) as unknown as MediaStream;
  const desktopStream = new FakeMediaStream([new FakeTrack('audio')]) as unknown as MediaStream;
  engine.attachStream('mic', micStream, 1, false, true);
  engine.attachStream('desktop', desktopStream, 0.9, false, false);

  const ctx = reg.contexts[0];
  const micSource = ctx.createdNodes.find(
    (n): n is FakeMediaStreamSourceNode =>
      n instanceof FakeMediaStreamSourceNode && (n.stream as unknown) === micStream
  )!;
  const dest = ctx.createdNodes.find(
    (n): n is FakeMediaStreamDestNode => n instanceof FakeMediaStreamDestNode
  )!;

  // Apply Master FX preset with monitoring OFF initially
  const masterFxOff: ChannelFxConfig = {
    slots: VST_CHAIN_PRESETS.master_broadcast.slots,
    monitorEnabled: false,
  };
  engine.applyChannelFx('master', masterFxOff);

  // 1. Mic reaches recording destination through Master
  assert.ok(sumAudibleGain(findSignalPaths(micSource, dest)) > 0.99);

  // 2. Mic MUST NOT reach speakers by default (monitorEnabled=false)
  assert.equal(sumAudibleGain(findSignalPaths(micSource, ctx.destination)), 0);

  // 3. Turn Master monitor ON while mic.monitorEnabled stays FALSE -> STILL ZERO speaker leak!
  const masterFxOn: ChannelFxConfig = {
    slots: VST_CHAIN_PRESETS.master_broadcast.slots,
    monitorEnabled: true,
  };
  engine.applyChannelFx('master', masterFxOn);
  const micPathsMasterOn = findSignalPaths(micSource, ctx.destination);
  assert.equal(sumAudibleGain(micPathsMasterOn), 0, 'Mic must never leak when Master monitor is enabled');

  // 4. Turn Mic individual monitor ON while Master monitor is ON -> heard ONCE through Master FX (BiquadFilter + Compressor + Limiter)
  engine.applyChannelFx('mic', createDefaultFxConfig(true));
  const micMonitoredMasterOn = findSignalPaths(micSource, ctx.destination);
  const activeMicPaths = micMonitoredMasterOn.filter((p) => p.gain > 0);
  assert.equal(activeMicPaths.length, 1, 'Must have exactly 1 active speaker path (no duplication)');
  assert.ok(
    activeMicPaths[0].nodes.some((n) => n instanceof FakeDynamicsCompressorNode),
    'Master monitoring path must pass through Master FX nodes'
  );
  assert.ok(Math.abs(activeMicPaths[0].gain - 1) < 1e-6);

  // 5. Turn Master monitor OFF while Mic individual monitor stays ON -> heard ONCE directly (no duplication)
  engine.applyChannelFx('master', masterFxOff);
  const micMonitoredMasterOff = findSignalPaths(micSource, ctx.destination);
  const activeDirectPaths = micMonitoredMasterOff.filter((p) => p.gain > 0);
  assert.equal(activeDirectPaths.length, 1, 'Must have exactly 1 active direct speaker path');
  assert.ok(Math.abs(activeDirectPaths[0].gain - 1) < 1e-6);

  // 6. Master volume controls BOTH recording and monitoring cleanly
  engine.setMasterVolume(0.5);
  assert.ok(Math.abs(sumAudibleGain(findSignalPaths(micSource, dest)) - 0.5) < 1e-6);
  assert.ok(Math.abs(sumAudibleGain(findSignalPaths(micSource, ctx.destination)) - 0.5) < 1e-6);

  // 7. Recording destination never feeds ctx.destination directly
  assert.equal(findSignalPaths(dest, ctx.destination).length, 0);

  engine.dispose();
});

test('Task 2: Desktop audio routes through Master bus (FX, limiter, volume, recording, feedback-safe monitoring)', () => {
  const reg = createFakeAudioContextRegistry();
  const engine = new StudioAudioEngine({
    audioContextCtor: reg.ctor,
    initialSampleRateHz: 48000,
  });

  const desktopStream = new FakeMediaStream([new FakeTrack('audio')]) as unknown as MediaStream;
  engine.attachStream('desktop', desktopStream, 0.8, false, false);
  engine.applyChannelFx('master', {
    slots: VST_CHAIN_PRESETS.master_broadcast.slots,
    monitorEnabled: false,
  });

  const ctx = reg.contexts[0];
  const desktopSource = ctx.createdNodes.find(
    (n): n is FakeMediaStreamSourceNode => n instanceof FakeMediaStreamSourceNode
  )!;
  const dest = ctx.createdNodes.find(
    (n): n is FakeMediaStreamDestNode => n instanceof FakeMediaStreamDestNode
  )!;

  // Must pass through Master FX nodes (BiquadFilter + DynamicsCompressor/Limiter) before dest
  const recPaths = findSignalPaths(desktopSource, dest);
  assert.equal(recPaths.length, 1);
  assert.ok(
    recPaths[0].nodes.some((n) => n instanceof FakeBiquadFilterNode),
    'Desktop audio must pass through Master EQ'
  );
  assert.ok(
    recPaths[0].nodes.some((n) => n instanceof FakeDynamicsCompressorNode),
    'Desktop audio must pass through Master Compressor/Limiter'
  );
  assert.ok(Math.abs(recPaths[0].gain - 0.8) < 1e-6);

  // Master volume affects desktop recording output
  engine.setMasterVolume(0.5);
  assert.ok(Math.abs(sumAudibleGain(findSignalPaths(desktopSource, dest)) - 0.4) < 1e-6);

  // Desktop monitorEnabled defaults to false (no doubling Windows speakers)
  assert.equal(sumAudibleGain(findSignalPaths(desktopSource, ctx.destination)), 0);

  // Enabling desktop monitor routes once to speakers respecting desktop gain * master volume
  engine.applyChannelFx('desktop', createDefaultFxConfig(true));
  assert.ok(Math.abs(sumAudibleGain(findSignalPaths(desktopSource, ctx.destination)) - 0.4) < 1e-6);

  engine.dispose();
});

test('Task 3: getMixedStream always provides an audio track with silent keep-alive even before any input is active', async () => {
  const reg = createFakeAudioContextRegistry();
  const engine = new StudioAudioEngine({ audioContextCtor: reg.ctor });

  assert.equal(engine.hasActiveBus(), false);
  const stream = await engine.ensureReadyForRecording();
  assert.ok(stream, 'Mixed stream must exist even with zero inputs');
  assert.equal(stream.getAudioTracks().length, 1, 'Recording stream must include an audio track');

  const ctx = reg.contexts[0];
  const keepAlive = ctx.createdNodes.find(
    (n): n is FakeConstantSourceNode => n instanceof FakeConstantSourceNode
  );
  assert.ok(keepAlive && keepAlive.started, 'Silent keep-alive source must be started');

  // Adding mic after recording starts feeds the EXACT same persistent stream
  const micStream = new FakeMediaStream([new FakeTrack('audio')]) as unknown as MediaStream;
  engine.attachStream('mic', micStream, 1, false, true);
  assert.equal(engine.getMixedStream(), stream);

  engine.dispose();
});

test('Task 4: Adaptable sample rate rebuilds AudioContext cleanly, preserves live streams/FX/tracks, and falls back on unsupported rate', async () => {
  const reg = createFakeAudioContextRegistry({ rejectRates: [192000] });
  const engine = new StudioAudioEngine({
    audioContextCtor: reg.ctor,
    initialSampleRateHz: 44100,
  });

  const micTrack = new FakeTrack('audio');
  const micStream = new FakeMediaStream([micTrack]) as unknown as MediaStream;
  engine.attachStream('mic', micStream, 0.75, false, true);
  engine.applyChannelFx('master', {
    slots: VST_CHAIN_PRESETS.master_broadcast.slots,
    monitorEnabled: false,
  });

  const trackMeta: DawTrackMeta = await engine.decodeAudioBlob(
    'trk-1',
    'Base',
    'imported',
    new Blob([new Uint8Array(64)], { type: 'audio/wav' })
  );
  assert.ok(engine.getTrackBuffer(trackMeta.id));
  assert.equal(engine.getActualSampleRate(), 44100);

  // Same sample rate -> NO unnecessary rebuild
  const sameRes = await engine.setSampleRate(44100);
  assert.equal(sameRes.rebuilt, false);
  assert.equal(reg.contexts.length, 1);

  // Change to 96000 Hz (not locked to 44.1 / 48 kHz!) -> rebuilds cleanly
  const res96 = await engine.setSampleRate(96000);
  assert.equal(res96.rebuilt, true);
  assert.equal(res96.matched, true);
  assert.equal(res96.actualSampleRateHz, 96000);
  assert.equal(reg.contexts.length, 2);
  assert.equal(reg.contexts[0].closed, true);
  assert.equal(micTrack.stopped, false, 'Live MediaStream track must NOT be stopped during rate rebuild');
  assert.ok(engine.getTrackBuffer(trackMeta.id), 'Track buffers must survive sample rate rebuild');

  // Verify mic still feeds the new context's dest through Master FX with preserved 0.75 gain
  const ctx2 = reg.contexts[1];
  const micSrc2 = ctx2.createdNodes.find(
    (n): n is FakeMediaStreamSourceNode => n instanceof FakeMediaStreamSourceNode
  )!;
  const dest2 = ctx2.createdNodes.find(
    (n): n is FakeMediaStreamDestNode => n instanceof FakeMediaStreamDestNode
  )!;
  assert.ok(Math.abs(sumAudibleGain(findSignalPaths(micSrc2, dest2)) - 0.75) < 1e-6);

  // Request unsupported rate 192000 -> graceful fallback + warning
  const resFallback = await engine.setSampleRate(192000);
  assert.equal(resFallback.rebuilt, true);
  assert.equal(resFallback.matched, false);
  assert.ok(resFallback.warning && resFallback.warning.includes('192000'));
  assert.equal(resFallback.fallbackSampleRateHz, resFallback.actualSampleRateHz);

  // Device capability mismatch helper
  const capTrack = new FakeTrack(
    'audio',
    { sampleRate: 48000 },
    { sampleRate: { min: 44100, max: 48000 } }
  ) as unknown as MediaStreamTrack;
  const mismatch = inspectAudioTrackCapabilities(capTrack, 96000);
  assert.ok(mismatch.warning && mismatch.warning.includes('96000'));
  const match = inspectAudioTrackCapabilities(capTrack, 48000);
  assert.equal(match.warning, null);

  engine.dispose();
});

test('Task 6: Drum/click nodes and track playback sources disconnect on ended; dispose closes context', async () => {
  const reg = createFakeAudioContextRegistry();
  const engine = new StudioAudioEngine({
    audioContextCtor: reg.ctor,
    initialSampleRateHz: 48000,
  });

  // Trigger drum/click one-shots and verify disconnection on ended
  engine.triggerDrumOrClick('kick');
  engine.triggerDrumOrClick('snare');
  engine.triggerDrumOrClick('hat');
  engine.triggerDrumOrClick('click_accent');
  engine.triggerDrumOrClick('click');

  const ctx = reg.contexts[0];
  const oscs = ctx.createdNodes.filter((n): n is FakeOscillatorNode => n instanceof FakeOscillatorNode);
  assert.equal(oscs.length, 5);
  for (const osc of oscs) {
    assert.ok(osc.onended, 'Each drum/click oscillator must attach an onended cleanup handler');
    osc.triggerEnded();
    assert.ok(osc.disconnectCalls > 0, 'Oscillator must disconnect on ended');
  }

  // Track playback source cleans up on ended
  const trk = await engine.decodeAudioBlob(
    'trk-clean',
    'Loop',
    'imported',
    new Blob([new Uint8Array(64)], { type: 'audio/wav' })
  );
  engine.playTracks([trk], 0);
  const bufSrc = ctx.createdNodes.find((n): n is FakeBufferSourceNode => n instanceof FakeBufferSourceNode)!;
  assert.ok(bufSrc.onended, 'Track BufferSourceNode must attach onended cleanup');
  bufSrc.triggerEnded();
  assert.ok(bufSrc.disconnectCalls > 0);

  // Removing track buffer clears strip & buffer
  engine.removeTrackBuffer(trk.id);
  assert.equal(engine.getTrackBuffer(trk.id), undefined);

  // Dispose stops keep-alive and closes AudioContext
  const keepAlive = ctx.createdNodes.find((n): n is FakeConstantSourceNode => n instanceof FakeConstantSourceNode)!;
  engine.dispose();
  assert.equal(keepAlive.stopped, true);
  assert.equal(ctx.closed, true);
});

test('Task 1 & 2: Playback tracks and synth are heard once in both Master monitor modes; desktop detach preserves caller tracks', async () => {
  const reg = createFakeAudioContextRegistry();
  const engine = new StudioAudioEngine({
    audioContextCtor: reg.ctor,
    initialSampleRateHz: 44100,
  });

  const desktopTrack = new FakeTrack('audio');
  const desktopStream = new FakeMediaStream([desktopTrack]) as unknown as MediaStream;
  engine.attachStream('desktop', desktopStream, 1, false, false);
  engine.detachChannel('desktop');
  assert.equal(desktopTrack.stopped, false, 'Non-owned desktop stream must not be stopped by detachChannel');

  const trk = await engine.decodeAudioBlob(
    'trk-play',
    'Guitar',
    'imported',
    new Blob([new Uint8Array(64)], { type: 'audio/wav' })
  );
  engine.playTracks([trk], 0);
  engine.applyChannelFx('master', {
    slots: VST_CHAIN_PRESETS.master_broadcast.slots,
    monitorEnabled: false,
  });

  const ctx = reg.contexts[0];
  const srcNode = ctx.createdNodes.find((n): n is FakeBufferSourceNode => n instanceof FakeBufferSourceNode)!;
  const dest = ctx.createdNodes.find((n): n is FakeMediaStreamDestNode => n instanceof FakeMediaStreamDestNode)!;

  // Recorded with Master FX and heard once directly (track default volume 0.9)
  assert.ok(Math.abs(sumAudibleGain(findSignalPaths(srcNode, dest)) - 0.9) < 1e-6);
  const directMonitorPaths = findSignalPaths(srcNode, ctx.destination).filter((p) => p.gain > 0);
  assert.equal(directMonitorPaths.length, 1);
  assert.ok(Math.abs(directMonitorPaths[0].gain - 0.9) < 1e-6);

  // Turn Master monitor ON -> still heard ONCE, now through Master FX!
  engine.applyChannelFx('master', {
    slots: VST_CHAIN_PRESETS.master_broadcast.slots,
    monitorEnabled: true,
  });
  const masterMonitorPaths = findSignalPaths(srcNode, ctx.destination).filter((p) => p.gain > 0);
  assert.equal(masterMonitorPaths.length, 1);
  assert.ok(masterMonitorPaths[0].nodes.some((n) => n instanceof FakeDynamicsCompressorNode));
  assert.ok(Math.abs(masterMonitorPaths[0].gain - 0.9) < 1e-6);

  // Auto mode (0 Hz) + concurrent sample rate changes serialize safely and resume playback
  const [r1, r2] = await Promise.all([engine.setSampleRate(48000), engine.setSampleRate(0)]);
  assert.equal(r1.rebuilt, true);
  assert.equal(r1.actualSampleRateHz, 48000);
  assert.equal(r2.rebuilt, true);
  assert.equal(r2.requestedSampleRateHz, null);

  const lastCtx = reg.contexts[reg.contexts.length - 1];
  const resumedSrc = lastCtx.createdNodes.find((n): n is FakeBufferSourceNode => n instanceof FakeBufferSourceNode);
  assert.ok(resumedSrc && resumedSrc.started, 'Active track playback must resume after sample rate rebuild');

  engine.dispose();
});

