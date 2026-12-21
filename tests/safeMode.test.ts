import assert from 'node:assert/strict';
import test from 'node:test';
import type { EnvironmentOverrides, HardwareProbeResult } from '../src/types/studio';
import { applySafeMode720p30, computeAdaptiveProfile } from '../src/utils/hardwareProbe';

const IDEAPAD_I3_PROBE: HardwareProbeResult = {
  osLabel: 'Windows 10 / 11 (NT 10.0)',
  isWindows10: true,
  browserLabel: 'Google Chrome',
  cpuThreads: 4,
  ramGbEstimate: 6,
  ramCappedByBrowser: false,
  gpuRenderer: 'Intel(R) HD Graphics 520',
  gpuVendor: 'intel',
  isHybridLaptopRisk: false,
  screenWidth: 1366,
  screenHeight: 768,
  devicePixelRatio: 1,
  downlinkMbps: 10,
  supportedMimeTypes: ['video/webm;codecs=vp8,opus'],
  preferredMimeType: 'video/webm;codecs=vp8,opus',
  videoInputCount: 1,
  audioInputCount: 2,
  audioOutputCount: 2,
  audioInputs: [],
  videoInputs: [],
};

test('Task 5: Modo seguro 720p30 sets 1280x720 @ 30fps without disabling hardware acceleration or faking RAM', () => {
  const prevOverrides: EnvironmentOverrides = {
    goal: 'tutorials',
    gpuVendor: 'intel',
    ramGb: 6,
    outputMode: 'local_recording',
    uploadMbps: 10,
    sampleRateHz: 48000,
    asioMode: 'dual_interface',
    ecoMode: true,
    ecoResolution: '540p',
    minimalUiWhileRecording: false,
  };

  const next = applySafeMode720p30(prevOverrides);
  const profile = computeAdaptiveProfile(IDEAPAD_I3_PROBE, next);

  assert.equal(profile.canvasWidth, 1280);
  assert.equal(profile.canvasHeight, 720);
  assert.equal(profile.outputWidth, 1280);
  assert.equal(profile.outputHeight, 720);
  assert.equal(profile.fps, 30);
  assert.equal(profile.downscaleFilter, 'Bilinear');
  assert.equal(next.ecoMode, true);
  assert.equal(next.minimalUiWhileRecording, true);

  // Hardware fields must NOT be falsified or disabled
  assert.equal(next.gpuVendor, 'intel');
  assert.equal(next.ramGb, 6);
  assert.equal(profile.obsEncoderId, 'obs_qsv11');
  assert.equal(next.sampleRateHz, 48000);
});

test('Task 5: Modo seguro 720p30 preserves NVIDIA/AMD encoders too', () => {
  const nvidiaOverrides: EnvironmentOverrides = {
    goal: 'gaming',
    gpuVendor: 'nvidia',
    ramGb: 16,
    outputMode: 'streaming',
    uploadMbps: 12,
    sampleRateHz: 44100,
    asioMode: 'shared_asio',
    ecoMode: false,
    ecoResolution: '540p',
    minimalUiWhileRecording: false,
  };

  const next = applySafeMode720p30(nvidiaOverrides);
  const profile = computeAdaptiveProfile(IDEAPAD_I3_PROBE, next);

  assert.equal(profile.outputWidth, 1280);
  assert.equal(profile.outputHeight, 720);
  assert.equal(profile.fps, 30);
  assert.equal(next.gpuVendor, 'nvidia');
  assert.equal(next.ramGb, 16);
  assert.equal(profile.obsEncoderId, 'ffmpeg_nvenc');
});

test('Eco 540p preset remains 960x540 @ 24fps when preferredFps is not set', () => {
  const eco540: EnvironmentOverrides = {
    goal: 'low_spec',
    gpuVendor: 'intel',
    ramGb: 6,
    outputMode: 'local_recording',
    uploadMbps: 10,
    sampleRateHz: 44100,
    asioMode: 'dual_interface',
    ecoMode: true,
    ecoResolution: '540p',
    minimalUiWhileRecording: true,
  };

  const profile = computeAdaptiveProfile(IDEAPAD_I3_PROBE, eco540);
  assert.equal(profile.outputWidth, 960);
  assert.equal(profile.outputHeight, 540);
  assert.equal(profile.fps, 24);
});
