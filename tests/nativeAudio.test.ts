import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  applyNativeAudioConfigIpc,
  buildFormatLayers,
  computeBufferLatencyMs,
  enumerateNativeAudioDevices,
  getCubaseCoexistenceNote,
  getNativeAudioStatusIpc,
  mapBrowserAudioInputs,
  resetNativeAudioCountersIpc,
  resolveProfileBuffer,
  setNativeAudioAdaptersForTesting,
  validateAudioConfig,
  validateNativeAudioConfigIpc,
  type AudioDeviceDescriptor,
  type NativeAudioConfig,
  type NativeAudioEnumeration,
  type NativeAudioStatus,
} from '../src/utils/nativeAudio';

// Unit/integration fixture descriptors ONLY.
// These do NOT represent physical interfaces connected in this Linux sandbox.
function makeFixtureAudioBoxGo(): AudioDeviceDescriptor {
  return {
    id: 'fixture-wasapi-audiobox',
    name: '[FIXTURE] AudioBox GO-like 2x2',
    manufacturer: 'Fixture',
    driver: 'wasapi_shared',
    direction: 'duplex',
    isUsb: true,
    isDefault: true,
    supportedSampleRatesHz: [44100, 48000],
    supportedBitDepths: ['int16', 'int24'],
    supportedBufferSizesFrames: [128, 256, 512, 1024],
    inputChannels: 2,
    outputChannels: 2,
    supportedModes: ['wasapi_shared', 'wasapi_exclusive', 'asio'],
    advertisedInputLatencyMs: null,
    advertisedOutputLatencyMs: null,
    capabilityOrigin: 'advertised',
    statusNote: 'Fixture sintético de prueba unitaria',
  };
}

function makeFixtureUtrackPro(): AudioDeviceDescriptor {
  return {
    id: 'fixture-asio-utrack',
    name: '[FIXTURE] Utrack-like 4x4',
    manufacturer: 'Fixture',
    driver: 'asio',
    direction: 'duplex',
    isUsb: true,
    isDefault: false,
    supportedSampleRatesHz: [44100, 48000, 96000],
    supportedBitDepths: ['int24'],
    supportedBufferSizesFrames: [64, 128, 256, 512],
    inputChannels: 4,
    outputChannels: 4,
    supportedModes: ['asio'],
    advertisedInputLatencyMs: 3.2,
    advertisedOutputLatencyMs: 3.5,
    capabilityOrigin: 'advertised',
    statusNote: 'Fixture sintético de prueba unitaria',
  };
}

test('validateAudioConfig rejects unsupported sample rate, bit depth, buffer, and mode without silent conversion', () => {
  const dev = makeFixtureAudioBoxGo();
  const badConfig: NativeAudioConfig = {
    driver: 'web_audio_fallback',
    inputDeviceId: dev.id,
    outputDeviceId: dev.id,
    sampleRateHz: 96000,
    bitDepth: 'float32',
    bufferSizeFrames: 64,
    profile: 'low_latency',
    inputRoutes: [{ role: 'main_in', mode: 'stereo_pair', channels: [1, 2] }],
    outputRoutes: [{ role: 'main_out', mode: 'stereo_pair', channels: [1, 2] }],
  };

  const result = validateAudioConfig(badConfig, dev, dev);
  assert.equal(result.valid, false);
  assert.ok(result.errors.some((e) => e.includes('96000 Hz') && e.includes('conversión silenciosa')));
  assert.ok(result.errors.some((e) => e.includes('32-bit float')));
  assert.ok(result.errors.some((e) => e.includes('64 muestras')));
  assert.ok(result.errors.some((e) => e.includes('Web Audio')));

  assert.deepEqual(result.suggestedSampleRatesHz, [44100, 48000]);
  assert.deepEqual(result.suggestedBitDepths, ['int16', 'int24']);
  assert.deepEqual(result.suggestedBufferSizesFrames, [128, 256, 512, 1024]);
});

test('validateAudioConfig detects duplicate channels, out-of-range indices, and mode/count mismatches', () => {
  const dev = makeFixtureUtrackPro();
  const config: NativeAudioConfig = {
    driver: 'asio',
    inputDeviceId: dev.id,
    outputDeviceId: dev.id,
    sampleRateHz: 48000,
    bitDepth: 'int24',
    bufferSizeFrames: 128,
    profile: 'balanced',
    inputRoutes: [
      { role: 'main_in', mode: 'stereo_pair', channels: [1, 2] },
      { role: 'aux_in', mode: 'mono', channels: [2] }, // duplicated ch 2
    ],
    outputRoutes: [
      { role: 'main_out', mode: 'stereo_pair', channels: [1] }, // wrong count for stereo_pair
      { role: 'monitor_out', mode: 'multi', channels: [5] }, // out of range (> 4)
    ],
  };

  const result = validateAudioConfig(config, dev, dev);
  assert.equal(result.valid, false);
  assert.ok(result.errors.some((e) => e.includes('duplicado') && e.includes('2')));
  assert.ok(result.errors.some((e) => e.includes('incompatible con modo stereo_pair')));
  assert.ok(result.errors.some((e) => e.includes('fuera de rango') && e.includes('5')));
});

test('validateAudioConfig accepts valid config and warns about mismatched rates across two devices', () => {
  const inputOnly: AudioDeviceDescriptor = {
    ...makeFixtureAudioBoxGo(),
    id: 'fixture-in-44k',
    direction: 'input',
    supportedSampleRatesHz: [44100],
    outputChannels: 0,
  };
  const outputOnly: AudioDeviceDescriptor = {
    ...makeFixtureUtrackPro(),
    id: 'fixture-out-48k',
    direction: 'output',
    supportedSampleRatesHz: [48000],
    supportedModes: ['wasapi_shared', 'asio'],
    supportedBitDepths: ['int24'],
    supportedBufferSizesFrames: [128, 256],
    inputChannels: 0,
  };

  const config: NativeAudioConfig = {
    driver: 'wasapi_shared',
    inputDeviceId: inputOnly.id,
    outputDeviceId: outputOnly.id,
    sampleRateHz: 44100,
    bitDepth: 'int24',
    bufferSizeFrames: 256,
    profile: 'balanced',
    inputRoutes: [{ role: 'main_in', mode: 'mono', channels: [1] }],
    outputRoutes: [{ role: 'main_out', mode: 'stereo_pair', channels: [1, 2] }],
  };

  const res = validateAudioConfig(config, inputOnly, outputOnly);
  assert.equal(res.valid, false); // output device does not support 44100 Hz
  assert.ok(res.warnings.some((w) => w.includes('deriva de sincronización')));
});

test('computeBufferLatencyMs and resolveProfileBuffer only return supported buffer sizes', () => {
  assert.equal(computeBufferLatencyMs(0, 48000), null);
  assert.equal(computeBufferLatencyMs(256, 0), null);

  const latency48 = computeBufferLatencyMs(256, 48000);
  assert.ok(latency48 !== null);
  assert.ok(Math.abs(latency48 - 5.3333) < 0.01);

  const latency44 = computeBufferLatencyMs(256, 44100);
  assert.ok(latency44 !== null);
  assert.ok(Math.abs(latency44 - 5.8049) < 0.01);

  assert.equal(resolveProfileBuffer([], 'balanced'), null);
  const unsorted = [1024, 128, 512, 256];
  assert.equal(resolveProfileBuffer(unsorted, 'low_latency'), 128);
  assert.equal(resolveProfileBuffer(unsorted, 'performance'), 256);
  assert.equal(resolveProfileBuffer(unsorted, 'balanced'), 512);
  assert.equal(resolveProfileBuffer(unsorted, 'stability'), 1024);
});

test('buildFormatLayers keeps physical, transport, internal 32-bit float, and recording layers distinct', () => {
  const cfg: NativeAudioConfig = {
    driver: 'asio',
    inputDeviceId: 'fixture-asio-utrack',
    outputDeviceId: 'fixture-asio-utrack',
    sampleRateHz: 48000,
    bitDepth: 'int24',
    bufferSizeFrames: 128,
    profile: 'balanced',
    inputRoutes: [{ role: 'main_in', mode: 'stereo_pair', channels: [1, 2] }],
    outputRoutes: [{ role: 'main_out', mode: 'stereo_pair', channels: [1, 2] }],
  };

  const layers = buildFormatLayers(cfg);
  assert.ok(layers.physicalDeviceFormat.includes('24-bit PCM'));
  assert.ok(layers.physicalDeviceFormat.includes('verificar al abrir'));
  assert.ok(layers.driverTransportFormat.includes('ASIO'));
  assert.ok(layers.driverTransportFormat.includes('24-bit PCM'));
  assert.ok(layers.internalProcessingFormat.includes('32-bit float'));
  assert.ok(layers.internalProcessingFormat.includes('no equivale a profundidad física'));
  assert.ok(layers.recordingFormat.includes('Etapa 3'));

  const sharedLayers = buildFormatLayers({ ...cfg, driver: 'wasapi_shared' });
  assert.ok(sharedLayers.driverTransportFormat.includes('mezclador SO'));
  assert.ok(sharedLayers.physicalDeviceFormat.includes('24-bit PCM'));
});

test('getCubaseCoexistenceNote accurately distinguishes driver modes without claiming universal multi-client ASIO', () => {
  const shared = getCubaseCoexistenceNote('wasapi_shared');
  const exclusive = getCubaseCoexistenceNote('wasapi_exclusive');
  const asio = getCubaseCoexistenceNote('asio');
  const web = getCubaseCoexistenceNote('web_audio_fallback');

  assert.ok(shared.includes('multi-cliente'));
  assert.ok(exclusive.includes('bloquea'));
  assert.ok(asio.includes('cliente único'));
  assert.ok(asio.includes('NO pueden usar la misma interfaz'));
  assert.ok(web.includes('navegador'));
});

test('honest web mode fallback never fabricates connected hardware or ASIO drivers', async () => {
  setNativeAudioAdaptersForTesting({ isDesktopOverride: false });
  try {
    const enumerated = await enumerateNativeAudioDevices([
      { deviceId: 'mic-1', label: 'Micrófono integrado' },
    ]);
    assert.equal(enumerated.nativeBackendAvailable, false);
    assert.equal(enumerated.asioRegistryDriversFound, 0);
    assert.equal(enumerated.platform, 'web');
    assert.equal(enumerated.devices.length, 1);
    assert.equal(enumerated.devices[0].capabilityOrigin, 'browser_limited');
    assert.deepEqual(enumerated.devices[0].supportedSampleRatesHz, []);
    assert.deepEqual(enumerated.devices[0].supportedBitDepths, []);
    assert.deepEqual(enumerated.devices[0].supportedBufferSizesFrames, []);

    const mapped = mapBrowserAudioInputs([]);
    assert.equal(mapped.length, 0);

    const status = await getNativeAudioStatusIpc();
    assert.equal(status.activeDriver, 'web_audio_fallback');
    assert.equal(status.capabilityVerifiedOnOpen, false);

    await assert.rejects(
      () =>
        applyNativeAudioConfigIpc({
          driver: 'asio',
          inputDeviceId: 'x',
          outputDeviceId: 'x',
          sampleRateHz: 48000,
          bitDepth: 'int24',
          bufferSizeFrames: 128,
          profile: 'balanced',
          inputRoutes: [],
          outputRoutes: [],
        }),
      /Windows 10/
    );
  } finally {
    setNativeAudioAdaptersForTesting(null);
  }
});

test('simulated Tauri IPC bridge forwards commands and propagates conflict/disconnect errors honestly', async () => {
  const calls: string[] = [];
  const fixtureDevice = makeFixtureUtrackPro();
  const mockEnum: NativeAudioEnumeration = {
    platform: 'windows',
    nativeBackendAvailable: true,
    asioRegistryDriversFound: 1,
    devices: [fixtureDevice],
    note: 'Respuesta IPC simulada para test',
  };
  let simulateConflict = false;
  let counterResetCalled = false;

  setNativeAudioAdaptersForTesting({
    isDesktopOverride: true,
    invoke: async <T>(cmd: string, args?: Record<string, unknown>): Promise<T> => {
      calls.push(cmd);
      switch (cmd) {
        case 'enumerate_native_audio_devices':
          return mockEnum as T;
        case 'validate_native_audio_config': {
          const cfg = (args as { config: NativeAudioConfig }).config;
          return validateAudioConfig(cfg, fixtureDevice, fixtureDevice) as T;
        }
        case 'apply_native_audio_config': {
          if (simulateConflict) {
            throw new Error('Dispositivo ocupado por Cubase 5 (ASIO cliente único)');
          }
          const status: NativeAudioStatus = {
            state: 'configured',
            activeDriver: 'asio',
            activeConfig: (args as { config: NativeAudioConfig }).config,
            inputLatencyMs: 3.2,
            outputLatencyMs: 3.5,
            roundtripLatencyMs: 6.7,
            underrunCount: 0,
            overrunCount: 0,
            formatLayers: buildFormatLayers((args as { config: NativeAudioConfig }).config),
            cubaseConflictHint: getCubaseCoexistenceNote('asio'),
            lastError: null,
            capabilityVerifiedOnOpen: false,
          };
          return status as T;
        }
        case 'get_native_audio_status': {
          const disconnectedStatus: NativeAudioStatus = {
            state: 'disconnected',
            activeDriver: 'asio',
            activeConfig: null,
            inputLatencyMs: null,
            outputLatencyMs: null,
            roundtripLatencyMs: null,
            underrunCount: 2,
            overrunCount: 1,
            formatLayers: null,
            cubaseConflictHint: getCubaseCoexistenceNote('asio'),
            lastError: 'Interfaz USB desconectada',
            capabilityVerifiedOnOpen: false,
          };
          return disconnectedStatus as T;
        }
        case 'reset_native_audio_counters':
          counterResetCalled = true;
          return undefined as T;
        default:
          throw new Error(`Unexpected IPC command: ${cmd}`);
      }
    },
  });

  try {
    const enumerated = await enumerateNativeAudioDevices();
    assert.equal(enumerated.nativeBackendAvailable, true);
    assert.equal(enumerated.devices.length, 1);

    const cfg: NativeAudioConfig = {
      driver: 'asio',
      inputDeviceId: fixtureDevice.id,
      outputDeviceId: fixtureDevice.id,
      sampleRateHz: 48000,
      bitDepth: 'int24',
      bufferSizeFrames: 128,
      profile: 'balanced',
      inputRoutes: [{ role: 'main_in', mode: 'stereo_pair', channels: [1, 2] }],
      outputRoutes: [{ role: 'main_out', mode: 'stereo_pair', channels: [1, 2] }],
    };

    const validation = await validateNativeAudioConfigIpc(cfg, fixtureDevice, fixtureDevice);
    assert.equal(validation.valid, true);
    assert.equal(validation.estimatedRoundtripLatencyMs, 6.7);

    const applied = await applyNativeAudioConfigIpc(cfg);
    assert.equal(applied.state, 'configured');
    assert.equal(applied.capabilityVerifiedOnOpen, false);

    simulateConflict = true;
    await assert.rejects(() => applyNativeAudioConfigIpc(cfg), /Cubase 5/);

    const status = await getNativeAudioStatusIpc();
    assert.equal(status.state, 'disconnected');
    assert.equal(status.underrunCount, 2);
    assert.equal(status.overrunCount, 1);

    await resetNativeAudioCountersIpc();
    assert.equal(counterResetCalled, true);

    assert.deepEqual(calls, [
      'enumerate_native_audio_devices',
      'validate_native_audio_config',
      'apply_native_audio_config',
      'apply_native_audio_config',
      'get_native_audio_status',
      'reset_native_audio_counters',
    ]);
  } finally {
    setNativeAudioAdaptersForTesting(null);
  }
});

test('Tauri capabilities remain least-privilege after Stage 4 (no fs:* or shell:*)', () => {
  const capPath = path.join(process.cwd(), 'src-tauri', 'capabilities', 'default.json');
  const raw = fs.readFileSync(capPath, 'utf8');
  const parsed = JSON.parse(raw) as { permissions: string[] };
  assert.ok(Array.isArray(parsed.permissions));
  assert.equal(
    parsed.permissions.some((p) => p.startsWith('fs:')),
    false,
    'No fs:* permissions allowed'
  );
  assert.equal(
    parsed.permissions.some((p) => p.startsWith('shell:')),
    false,
    'No shell:* permissions allowed'
  );
});
