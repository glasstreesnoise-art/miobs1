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

export type VideoFilterType =
  | 'gaussian_blur'
  | 'glow_bloom'
  | 'vhs'
  | 'crt'
  | 'film_grain'
  | 'chromatic_aberration'
  | 'glitch'
  | 'lut_grading';

export type VideoFilterParamValue = number | string | boolean;

export interface VideoFilterInstance {
  id: string;
  type: VideoFilterType;
  name: string;
  enabled: boolean;
  params: Record<string, VideoFilterParamValue>;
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

export interface AudioNegotiationResult {
  requestedSampleRateHz: number | null;
  actualSampleRateHz: number;
  matched: boolean;
  rebuilt: boolean;
  warning: string | null;
  fallbackSampleRateHz?: number;
  deviceCapabilities?: {
    sampleRate?: { min?: number; max?: number };
    channelCount?: { min?: number; max?: number };
    sampleSize?: { min?: number; max?: number };
  };
}

export interface EnvironmentOverrides {
  goal: UsageGoal;
  gpuVendor: GpuVendor;
  ramGb: number;
  outputMode: 'local_recording' | 'streaming';
  uploadMbps: number;
  sampleRateHz: number;
  asioMode: AsioRoutingMode;
  ecoMode: boolean;
  ecoResolution: '720p' | '540p';
  preferredFps?: 24 | 30;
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
  sampleRateHz: number;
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
  filters?: VideoFilterInstance[];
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
  pan?: number;             // -1 (L) .. 0 (C) .. 1 (R), default 0
  muted: boolean;
  solo: boolean;
  loop: boolean;
  startOffsetSec?: number;  // Non-destructive position on timeline (>= 0)
  clipInSec?: number;       // Non-destructive trim start inside original buffer
  clipOutSec?: number;      // Non-destructive trim end inside original buffer
  sourceFileRef?: string;   // Original filename or desktop path (never embeds raw audio)
  missingSource?: boolean;  // True when reloaded from project without audio buffer loaded
  peaks: number[];          // Normalized 0..1 amplitude bars
  blobUrl?: string;
}

export interface DawProjectSnapshot {
  name: string;
  bpm: number;
  masterVolume: number;
  sampleRateHz: number;
  tracks: Omit<DawTrackMeta, 'blobUrl'>[];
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
  container?: RecordingContainer;
  savedPath?: string;
  backend?: RecordingBackendKind;
  finalizedOk?: boolean;
  warning?: string | null;
}

export type RecordingContainer = 'mkv' | 'webm' | 'mp4';

export type RecordingBackendKind = 'tauri_disk' | 'web_fs_access' | 'web_ram_fallback';

export type PipelineStageState =
  | 'idle'
  | 'active'
  | 'paused'
  | 'finalizing'
  | 'error'
  | 'disconnected';

export interface EncoderCapability {
  id: string;
  label: string;
  kind: 'hardware' | 'software';
  vendor: 'intel' | 'nvidia' | 'amd' | 'windows' | 'cpu';
  listed: boolean;
  testedOk: boolean;
  reason: string;
}

export interface MediaCapabilitiesReport {
  ffmpegAvailable: boolean;
  ffprobeAvailable: boolean;
  ffmpegVersion: string;
  encoders: EncoderCapability[];
  recommendedEncoderId: string;
  qsvStatus: string;
  supportedContainers: string[];
  probeNote: string;
}

export interface DiskSpaceInfo {
  path: string;
  freeBytes: number;
  totalBytes: number;
  lowSpaceWarning: boolean;
  critical: boolean;
}

export interface IncompleteRecordingItem {
  manifestPath: string;
  partPath: string;
  targetPath: string;
  container: string;
  sizeBytes: number;
  startedAtMs: number;
  state: string;
}

export interface RecoverRecordingResult {
  recoveredPath: string;
  sizeBytes: number;
  method: string;
  note: string;
}

export interface RecordingEngineSnapshot {
  captureState: PipelineStageState;
  encodingState: PipelineStageState;
  recordingState: PipelineStageState;
  backend: RecordingBackendKind;
  container: RecordingContainer;
  encoderLabel: string;
  outputPath: string | null;
  bytesWritten: number;
  chunksWritten: number;
  freeBytes: number | null;
  lowSpaceWarning: boolean;
  isRamFallback: boolean;
  warning: string | null;
  error: string | null;
}
