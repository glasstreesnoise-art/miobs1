export type AppTab = 'studio' | 'daw' | 'wizard' | 'streaming' | 'recordings' | 'diagnostics';

export type UsageGoal =
  | 'tutorials'      // Clases, tutoriales y escritorio
  | 'gaming'         // Videojuegos fluidos
  | 'meetings'       // Reuniones, presentaciones y webcam
  | 'low_spec';      // PC básica / prioridad fluidez

export type GpuVendor = 'nvidia' | 'amd' | 'intel' | 'software' | 'unknown';

export type AsioRoutingMode = 'dual_interface' | 'reastream_vst' | 'shared_asio';

export interface MediaDeviceOption {
  deviceId: string;
  label: string;
}

export type VideoEffectPreset =
  | 'none'
  | 'webcam_boost'
  | 'handycam_easycap'
  | 'cinema'
  | 'bw';

export interface VideoEffectsConfig {
  preset: VideoEffectPreset;
  brightness: number;       // 50..160 (%)
  contrast: number;         // 50..180 (%)
  saturation: number;       // 0..200 (%)
  warmth: number;           // -30..30
  blur: number;             // 0..10 (px)
  grayscale: number;        // 0..100 (%)
  cropOverscan: number;     // 0..15 (%) - removes analog EasyCap / Handycam border noise
  chromaKeyEnabled: boolean;
  chromaKeyColor: string;   // '#00b140' or '#0047bb'
  chromaSimilarity: number; // 15..95
}

export interface HardwareProbeResult {
  osLabel: string;
  isWindows10: boolean;
  browserLabel: string;
  cpuThreads: number;
  ramGbEstimate: number;
  ramCappedByBrowser: boolean;
  gpuRenderer: string;
  gpuVendor: GpuVendor;
  isHybridLaptopRisk: boolean;
  screenWidth: number;
  screenHeight: number;
  devicePixelRatio: number;
  downlinkMbps: number | null;
  supportedMimeTypes: string[];
  preferredMimeType: string;
  videoInputCount: number;
  audioInputCount: number;
  audioOutputCount: number;
  audioInputs: MediaDeviceOption[];
  videoInputs: MediaDeviceOption[];
}

export interface EnvironmentOverrides {
  goal: UsageGoal;
  gpuVendor: GpuVendor;
  ramGb: number;
  outputMode: 'local_recording' | 'streaming';
  uploadMbps: number;
  sampleRateHz: 44100 | 48000;
  asioMode: AsioRoutingMode;
  ecoMode: boolean;
  ecoResolution: '720p' | '540p';
  minimalUiWhileRecording: boolean;
}

export interface AdaptiveProfile {
  name: string;
  canvasWidth: number;
  canvasHeight: number;
  outputWidth: number;
  outputHeight: number;
  fps: 24 | 30 | 60;
  videoBitrateKbps: number;
  audioBitrateKbps: 128 | 160 | 192 | 256;
  sampleRateHz: 44100 | 48000;
  asioMode: AsioRoutingMode;
  ecoMode: boolean;
  encoderLabel: string;
  obsEncoderId: string;
  rateControl: 'CBR' | 'CQP';
  keyframeSec: number;
  downscaleFilter: 'Bicubic' | 'Lanczos' | 'Bilinear';
  mimeType: string;
  reasons: string[];
  win10Tips: string[];
}

export type SourceKind = 'screen' | 'camera' | 'text' | 'image' | 'color';

export interface SceneSource {
  id: string;
  name: string;
  kind: SourceKind;
  visible: boolean;
  locked: boolean;
  x: number;
  y: number;
  w: number;
  h: number;
  opacity: number;
  borderRadius: number;
  mirrored?: boolean;
  effects?: VideoEffectsConfig;
  textContent?: string;
  textSubtitle?: string;
  textColor?: string;
  bgColor?: string;
  imageUrl?: string;
  fillColor?: string;
}

export interface StudioScene {
  id: string;
  name: string;
  sources: SceneSource[];
}

export type AudioChannelId = 'mic' | 'daw' | 'desktop';

// Individual FX targets: live mic, line/interface, internal virtual synth, master bus, or any track ID
export type FxTargetId = 'mic' | 'daw' | 'synth' | 'master' | string;

export type VstSlotType =
  | 'none'
  | 'hpf_eq'
  | 'compressor'
  | 'drive'
  | 'delay'
  | 'reverb'
  | 'limiter';

export interface VstSlotState {
  id: string;
  type: VstSlotType;
  enabled: boolean;
  // Shared compact parameter fields used according to `type`
  highPassHz: number;   // 20..240 Hz (hpf_eq)
  eqLowDb: number;      // -12..12 dB (hpf_eq)
  eqMidDb: number;      // -12..12 dB (hpf_eq)
  eqHighDb: number;     // -12..12 dB (hpf_eq)
  thresholdDb: number;  // -40..-2 dB (compressor / limiter)
  ratio: number;        // 1.5..20 (compressor)
  amountPct: number;    // 0..100 % (drive / reverb / delay mix)
  timeMs: number;       // 60..550 ms (delay time)
  feedbackPct: number;  // 0..70 % (delay feedback)
}

export type VstChainPresetId =
  | 'empty'
  | 'vocal_broadcast'
  | 'vocal_room'
  | 'guitar_clean'
  | 'guitar_crunch'
  | 'master_broadcast';

export interface ChannelFxConfig {
  slots: [VstSlotState, VstSlotState, VstSlotState, VstSlotState];
  monitorEnabled: boolean;
}

export interface DawTrackMeta {
  id: string;
  name: string;
  kind: 'imported' | 'recorded';
  durationSec: number;
  volume: number;           // 0..1.4
  muted: boolean;
  solo: boolean;
  loop: boolean;
  peaks: number[];          // Normalized 0..1 amplitude bars
  blobUrl?: string;
}

export type SynthPresetId = 'epiano' | 'warm_pad' | 'analog_bass' | 'pluck';

export interface AudioChannelState {
  id: AudioChannelId;
  label: string;
  volume: number;
  muted: boolean;
  noiseSuppression: boolean;
  echoCancellation: boolean;
  dawRawMode: boolean;
  deviceId: string;
  active: boolean;
}

export interface RecordingItem {
  id: string;
  filename: string;
  url: string;
  blobSize: number;
  durationSec: number;
  width: number;
  height: number;
  fps: number;
  mimeType: string;
  createdAt: string;
}
