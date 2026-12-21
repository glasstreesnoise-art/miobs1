import assert from 'node:assert/strict';
import test from 'node:test';
import type { DawTrackMeta } from '../src/types/studio';
import {
  clampNonDestructiveClip,
  clampPan,
  constantPowerPanGains,
  encodeStereoPcmToWavBytes,
  getTimelineTotalDuration,
  mixTracksOffline,
  reorderTracks,
  sanitizeDawProjectForSave,
  type MixableBufferLike,
} from '../src/utils/dawEngine';
import {
  buildProjectPayload,
  validateProjectPayload,
} from '../src/utils/desktopBridge';
import {
  StudioAudioEngine,
  type AudioContextConstructor,
} from '../src/utils/audioEngine';

function makeFakeBuffer(
  sampleRate: number,
  left: number[],
  right?: number[]
): MixableBufferLike {
  const chL = new Float32Array(left);
  const chR = right ? new Float32Array(right) : chL;
  return {
    sampleRate,
    length: chL.length,
    numberOfChannels: right ? 2 : 1,
    duration: chL.length / sampleRate,
    getChannelData: (c: number) => (c === 0 ? chL : chR),
  };
}

function makeTrack(overrides: Partial<DawTrackMeta> = {}): DawTrackMeta {
  return {
    id: 't1',
    name: 'Pista 1',
    kind: 'imported',
    durationSec: 1,
    volume: 1,
    pan: 0,
    muted: false,
    solo: false,
    loop: false,
    startOffsetSec: 0,
    clipInSec: 0,
    clipOutSec: 1,
    peaks: [0.5],
    ...overrides,
  };
}

test('clampNonDestructiveClip and getTimelineTotalDuration preserve original duration and handle offsets', () => {
  const trk = makeTrack({
    durationSec: 10,
    startOffsetSec: 2.5,
    clipInSec: 1.5,
    clipOutSec: 6.5,
  });
  const clip = clampNonDestructiveClip(trk);
  assert.equal(clip.clipInSec, 1.5);
  assert.equal(clip.clipOutSec, 6.5);
  assert.equal(clip.effectiveDurationSec, 5);
  assert.equal(trk.durationSec, 10); // original untouched

  const inverted = clampNonDestructiveClip({ durationSec: 4, clipInSec: 3.5, clipOutSec: 1 });
  assert.ok(inverted.clipOutSec > inverted.clipInSec);

  assert.equal(getTimelineTotalDuration([trk]), 7.5);
});

test('reorderTracks moves items safely without mutating the source array', () => {
  const initial = [
    makeTrack({ id: 'a', name: 'A' }),
    makeTrack({ id: 'b', name: 'B' }),
    makeTrack({ id: 'c', name: 'C' }),
  ];
  const movedUp = reorderTracks(initial, 'b', 'up');
  assert.deepEqual(
    movedUp.map((t) => t.id),
    ['b', 'a', 'c']
  );
  assert.deepEqual(
    initial.map((t) => t.id),
    ['a', 'b', 'c']
  );
  const movedDown = reorderTracks(initial, 'a', 'down');
  assert.deepEqual(
    movedDown.map((t) => t.id),
    ['b', 'a', 'c']
  );
  assert.deepEqual(
    reorderTracks(initial, 'a', 'up').map((t) => t.id),
    ['a', 'b', 'c']
  );
});

test('constantPowerPanGains matches -3dB center constant-power law and clamps safely', () => {
  assert.equal(clampPan(-2), -1);
  assert.equal(clampPan(5), 1);

  const left = constantPowerPanGains(-1);
  assert.ok(left.left > 0.99 && left.right < 0.001);

  const center = constantPowerPanGains(0);
  assert.ok(Math.abs(center.left - Math.SQRT1_2) < 0.001);
  assert.ok(Math.abs(center.right - Math.SQRT1_2) < 0.001);

  const right = constantPowerPanGains(1);
  assert.ok(right.right > 0.99 && right.left < 0.001);
});

test('mixTracksOffline honors volume, pan, mute, solo, offset, non-destructive trim, and clipping guard', () => {
  const sr = 10; // tiny deterministic rate (10 samples/sec)
  const bufA = makeFakeBuffer(sr, [0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5]); // 1.0s
  const bufB = makeFakeBuffer(sr, [0.4, 0.4, 0.4, 0.4, 0.4]); // 0.5s
  const bufMuted = makeFakeBuffer(sr, [0.9, 0.9, 0.9, 0.9]);

  const buffers = new Map<string, MixableBufferLike>([
    ['a', bufA],
    ['b', bufB],
    ['m', bufMuted],
  ]);

  const trackA = makeTrack({
    id: 'a',
    durationSec: 1.0,
    volume: 1.0,
    pan: -1, // hard left
    startOffsetSec: 0,
    clipInSec: 0,
    clipOutSec: 0.4, // 4 samples
  });
  const trackB = makeTrack({
    id: 'b',
    durationSec: 0.5,
    volume: 1.0,
    pan: 1, // hard right
    startOffsetSec: 0.2, // starts at sample 2
    clipInSec: 0,
    clipOutSec: 0.3, // 3 samples (2,3,4)
  });
  const trackM = makeTrack({
    id: 'm',
    durationSec: 0.4,
    volume: 1.0,
    muted: true,
  });

  const mix = mixTracksOffline([trackA, trackB, trackM], buffers, 1.0, sr);
  assert.equal(mix.audibleTrackCount, 2);
  assert.equal(mix.clippingPrevented, false);
  assert.equal(mix.frames, 5); // 0.5s at 10Hz

  // Samples 0..1: only A (hard left)
  assert.ok(Math.abs(mix.left[0] - 0.5) < 0.001);
  assert.ok(Math.abs(mix.right[0]) < 0.001);
  // Samples 2..3: A left + B right
  assert.ok(Math.abs(mix.left[2] - 0.5) < 0.001);
  assert.ok(Math.abs(mix.right[2] - 0.4) < 0.001);
  // Sample 4: only B (hard right)
  assert.ok(Math.abs(mix.left[4]) < 0.001);
  assert.ok(Math.abs(mix.right[4] - 0.4) < 0.001);

  // Solo isolates track B only
  const soloMix = mixTracksOffline(
    [trackA, { ...trackB, solo: true }, trackM],
    buffers,
    1.0,
    sr
  );
  assert.equal(soloMix.audibleTrackCount, 1);
  assert.ok(Math.abs(soloMix.left[2]) < 0.001);
  assert.ok(Math.abs(soloMix.right[2] - 0.4) < 0.001);

  // Clipping guard scales down ONLY when peak > 1.0
  const hotMix = mixTracksOffline([trackA], buffers, 3.0, sr);
  assert.equal(hotMix.clippingPrevented, true);
  assert.ok(hotMix.peakBefore > 1.4);
  assert.ok(hotMix.peakAfter <= 0.99);
});

test('mixTracksOffline resamples mixed-rate track buffers cleanly and encodes valid 16-bit PCM WAV', () => {
  const sr44 = 44100;
  const data44 = new Float32Array(4410).fill(0.25);
  const buf = makeFakeBuffer(sr44, Array.from(data44));
  const mix = mixTracksOffline(
    [makeTrack({ id: 'r1', durationSec: 0.1, clipOutSec: 0.1 })],
    new Map([['r1', buf]]),
    1.0,
    48000
  );
  assert.equal(mix.sampleRate, 48000);
  assert.equal(mix.frames, 4800);

  const wav = encodeStereoPcmToWavBytes(mix.left, mix.right, mix.sampleRate);
  assert.equal(wav.byteLength, 44 + 4800 * 2 * 2);
  const view = new DataView(wav.buffer);
  assert.equal(String.fromCharCode(wav[0], wav[1], wav[2], wav[3]), 'RIFF');
  assert.equal(String.fromCharCode(wav[8], wav[9], wav[10], wav[11]), 'WAVE');
  assert.equal(view.getUint16(22, true), 2); // stereo
  assert.equal(view.getUint32(24, true), 48000);
  assert.equal(view.getUint16(34, true), 16); // 16-bit PCM
});

test('sanitizeDawProjectForSave and validateProjectPayload preserve DAW metadata without blobs or secrets', () => {
  const snapshot = sanitizeDawProjectForSave(
    { name: '  Ensayo Cubase  ', bpm: 124, masterVolume: 0.95, sampleRateHz: 48000 },
    [
      makeTrack({
        id: 'trk-1',
        name: 'Guitarra',
        blobUrl: 'blob:http://localhost:3000/temporary-uuid',
        sourceFileRef: 'C:\\Recordings\\guitarra.mkv',
        startOffsetSec: 1.25,
        clipInSec: 0.5,
        clipOutSec: 0.9,
        pan: -0.5,
      }),
    ]
  );
  assert.equal(snapshot.name, 'Ensayo Cubase');
  assert.equal('blobUrl' in snapshot.tracks[0], false);
  assert.equal(snapshot.tracks[0].sourceFileRef, 'C:\\Recordings\\guitarra.mkv');
  assert.equal(snapshot.tracks[0].pan, -0.5);

  const project = buildProjectPayload(
    {
      goal: 'tutorials',
      gpuVendor: 'intel',
      ramGb: 6,
      outputMode: 'local_recording',
      uploadMbps: 10,
      sampleRateHz: 48000,
      asioMode: 'dual_interface',
      ecoMode: true,
      ecoResolution: '720p',
      minimalUiWhileRecording: false,
    },
    [{ id: 'sc-1', name: 'Escena 1', sources: [] }],
    {},
    snapshot
  );
  const serialized = JSON.stringify(project);
  assert.equal(serialized.includes('blob:'), false);
  const parsed = validateProjectPayload(serialized);
  assert.equal(parsed.dawProject?.name, 'Ensayo Cubase');
  assert.equal(parsed.dawProject?.tracks[0].startOffsetSec, 1.25);

  // Rejects stray credential field inside project file
  const poisoned = JSON.stringify({ ...project, streamKey: 'secret-123' });
  assert.throws(() => validateProjectPayload(poisoned), /credenciales/);
});

test('StudioAudioEngine lazily creates StereoPannerNode only on panned tracks, honors offset/trim, and cleans up all resources', async () => {
  let panNodesCreated = 0;
  let lastStartArgs: [number, number | undefined, number | undefined] | null = null;

  const makeParam = (initial = 0) => ({
    value: initial,
    setValueAtTime(v: number) {
      this.value = v;
    },
    setTargetAtTime(v: number) {
      this.value = v;
    },
    linearRampToValueAtTime(v: number) {
      this.value = v;
    },
    exponentialRampToValueAtTime(v: number) {
      this.value = v;
    },
    cancelScheduledValues() {},
  });

  class MiniNode {
    outputs = new Set<MiniNode>();
    connect(t: MiniNode) {
      this.outputs.add(t);
      return t;
    }
    disconnect(t?: MiniNode) {
      if (t) this.outputs.delete(t);
      else this.outputs.clear();
    }
  }

  class FakeCtx {
    sampleRate = 48000;
    currentTime = 10;
    state = 'running';
    destination = new MiniNode();
    createGain() {
      return Object.assign(new MiniNode(), { gain: makeParam(1) });
    }
    createStereoPanner() {
      panNodesCreated += 1;
      return Object.assign(new MiniNode(), { pan: makeParam(0) });
    }
    createAnalyser() {
      return Object.assign(new MiniNode(), {
        fftSize: 128,
        smoothingTimeConstant: 0.65,
        getByteTimeDomainData(a: Uint8Array) {
          a.fill(128);
        },
      });
    }
    createMediaStreamDestination() {
      return Object.assign(new MiniNode(), {
        stream: { getAudioTracks: () => [] },
      });
    }
    createBuffer(channels: number, length: number, sr: number) {
      const chData = Array.from({ length: channels }, () => new Float32Array(length));
      return {
        numberOfChannels: channels,
        length,
        sampleRate: sr,
        duration: length / sr,
        getChannelData: (c: number) => chData[c],
      };
    }
    async decodeAudioData() {
      return this.createBuffer(2, 48000 * 4, 48000); // 4s stereo
    }
    createBufferSource() {
      return Object.assign(new MiniNode(), {
        buffer: null as unknown,
        loop: false,
        loopStart: 0,
        loopEnd: 0,
        onended: null as null | (() => void),
        start(when = 0, offset?: number, duration?: number) {
          lastStartArgs = [when, offset, duration];
        },
        stop() {},
      });
    }
    resume() {
      return Promise.resolve();
    }
    close() {
      this.state = 'closed';
      return Promise.resolve();
    }
  }

  const engine = new StudioAudioEngine({
    audioContextCtor: FakeCtx as unknown as AudioContextConstructor,
    initialSampleRateHz: 48000,
  });

  const dummyBlob = new Blob([new Uint8Array(64)], { type: 'audio/wav' });
  const trk = await engine.decodeAudioBlob('t-pan', 'Voz', 'imported', dummyBlob, undefined, 'voz.wav');
  assert.equal(engine.getTrackBufferCount(), 1);
  assert.equal(panNodesCreated, 0, 'Centered track should allocate 0 StereoPannerNodes');

  // Schedule offset + trim playback
  engine.playTracks(
    [{ ...trk, startOffsetSec: 2, clipInSec: 1, clipOutSec: 3, pan: 0 }],
    0
  );
  assert.ok(lastStartArgs !== null);
  assert.equal(lastStartArgs![0], 12); // ctx.currentTime (10) + offset (2)
  assert.equal(lastStartArgs![1], 1);  // clipInSec
  assert.equal(lastStartArgs![2], 2);  // clipOutSec - clipInSec
  assert.equal(panNodesCreated, 0);

  // Panning off-center allocates StereoPannerNode lazily
  engine.updateTrackMix([{ ...trk, pan: -0.6 }]);
  assert.equal(panNodesCreated, 1);

  // Export full mixdown produces valid WAV Blob
  const mix = engine.exportOfflineMixWav([{ ...trk, clipInSec: 0, clipOutSec: 1 }], 1.0);
  assert.equal(mix.stats.sampleRate, 48000);
  assert.equal(mix.stats.audibleTrackCount, 1);
  assert.ok(mix.blob.size > 44);

  // Clearing releases all buffers cleanly
  engine.clearAllTracks();
  assert.equal(engine.getTrackBufferCount(), 0);
  engine.dispose();
});
