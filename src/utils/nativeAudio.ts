import type { MediaDeviceOption } from '../types/studio';
import { isTauriDesktop } from './desktopBridge';

export type NativeDriverKind =
  | 'wasapi_shared'
  | 'wasapi_exclusive'
  | 'asio'
  | 'web_audio_fallback';

export type DeviceDirection = 'input' | 'output' | 'duplex';

export type CapabilityOrigin = 'advertised' | 'verified_on_open' | 'browser_limited';

export type AudioProfilePreset = 'performance' | 'balanced' | 'low_latency' | 'stability';

export type BitDepth = 'int16' | 'int24' | 'float32';

export type ChannelMode = 'mono' | 'stereo_pair' | 'multi';

export interface ChannelAssignment {
  role: 'main_in' | 'aux_in' | 'main_out' | 'monitor_out';
  mode: ChannelMode;
  channels: number[]; // 1-based physical indices
}

export interface FormatLayers {
  physicalDeviceFormat: string;
  driverTransportFormat: string;
  internalProcessingFormat: string;
  recordingFormat: string;
}

export interface AudioDeviceDescriptor {
  id: string;
  name: string;
  manufacturer: string;
  driver: NativeDriverKind;
  direction: DeviceDirection;
  isUsb: boolean;
  isDefault: boolean;
  supportedSampleRatesHz: number[];
  supportedBitDepths: BitDepth[];
  supportedBufferSizesFrames: number[];
  inputChannels: number;
  outputChannels: number;
  supportedModes: NativeDriverKind[];
  advertisedInputLatencyMs: number | null;
  advertisedOutputLatencyMs: number | null;
  capabilityOrigin: CapabilityOrigin;
  statusNote: string;
}

export interface NativeAudioEnumeration {
  platform: string;
  nativeBackendAvailable: boolean;
  asioRegistryDriversFound: number;
  devices: AudioDeviceDescriptor[];
  note: string;
}

export interface NativeAudioConfig {
  driver: NativeDriverKind;
  inputDeviceId: string | null;
  outputDeviceId: string | null;
  sampleRateHz: number;
  bitDepth: BitDepth;
  bufferSizeFrames: number;
  profile: AudioProfilePreset;
  inputRoutes: ChannelAssignment[];
  outputRoutes: ChannelAssignment[];
}

export interface AudioConfigValidationResult {
  valid: boolean;
  errors: string[];
  warnings: string[];
  suggestedSampleRatesHz: number[];
  suggestedBitDepths: BitDepth[];
  suggestedBufferSizesFrames: number[];
  estimatedInputLatencyMs: number | null;
  estimatedOutputLatencyMs: number | null;
  estimatedRoundtripLatencyMs: number | null;
  formatLayers: FormatLayers;
  cubaseCoexistenceNote: string;
}

export interface NativeAudioStatus {
  state: 'idle' | 'configured' | 'active' | 'conflict' | 'disconnected' | 'error';
  activeDriver: NativeDriverKind;
  activeConfig: NativeAudioConfig | null;
  inputLatencyMs: number | null;
  outputLatencyMs: number | null;
  roundtripLatencyMs: number | null;
  underrunCount: number;
  overrunCount: number;
  formatLayers: FormatLayers | null;
  cubaseConflictHint: string | null;
  lastError: string | null;
  capabilityVerifiedOnOpen: boolean;
}

export const DRIVER_LABELS: Record<NativeDriverKind, string> = {
  wasapi_shared: 'WASAPI Compartido',
  wasapi_exclusive: 'WASAPI Exclusivo',
  asio: 'ASIO (controlador del fabricante)',
  web_audio_fallback: 'Web Audio (navegador)',
};

export const PROFILE_LABELS: Record<AudioProfilePreset, string> = {
  performance: 'Rendimiento',
  balanced: 'Equilibrado',
  low_latency: 'Baja latencia',
  stability: 'Estabilidad',
};

export const BIT_DEPTH_LABELS: Record<BitDepth, string> = {
  int16: '16-bit PCM',
  int24: '24-bit PCM',
  float32: '32-bit float',
};

export const ORIGIN_LABELS: Record<CapabilityOrigin, string> = {
  advertised: 'Anunciado por controlador',
  verified_on_open: 'Verificado al abrir',
  browser_limited: 'Limitado por navegador',
};

type InvokeFn = <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>;

interface NativeAudioAdapters {
  invoke?: InvokeFn;
  isDesktopOverride?: boolean;
}

let testAdapters: NativeAudioAdapters | null = null;

/** Test-only seam to exercise Tauri native audio IPC without physical Windows interfaces. */
export function setNativeAudioAdaptersForTesting(adapters: NativeAudioAdapters | null): void {
  testAdapters = adapters;
}

function isDesktop(): boolean {
  if (testAdapters?.isDesktopOverride !== undefined) return testAdapters.isDesktopOverride;
  return isTauriDesktop();
}

async function getInvoke(): Promise<InvokeFn> {
  if (testAdapters?.invoke) return testAdapters.invoke;
  const mod = await import('@tauri-apps/api/core');
  return mod.invoke as InvokeFn;
}

export function computeBufferLatencyMs(
  bufferFrames: number,
  sampleRateHz: number
): number | null {
  if (bufferFrames <= 0 || sampleRateHz <= 0) return null;
  return (bufferFrames / sampleRateHz) * 1000;
}

export function buildFormatLayers(config: NativeAudioConfig): FormatLayers {
  const bitLabel = BIT_DEPTH_LABELS[config.bitDepth];
  const rateLabel = config.sampleRateHz > 0 ? `${config.sampleRateHz} Hz` : 'Auto (nativa)';

  let transport = `Web Audio (${rateLabel} · float32 navegador)`;
  if (config.driver === 'wasapi_shared') {
    transport = `WASAPI Shared (${rateLabel} · float32 mezclador SO)`;
  } else if (config.driver === 'wasapi_exclusive') {
    transport = `WASAPI Exclusive (${rateLabel} · ${bitLabel})`;
  } else if (config.driver === 'asio') {
    transport = `ASIO (${rateLabel} · ${bitLabel})`;
  }

  return {
    physicalDeviceFormat: `${rateLabel} · ${bitLabel} (verificar al abrir el dispositivo)`,
    driverTransportFormat: transport,
    internalProcessingFormat: '32-bit float (DSP interno — no equivale a profundidad física)',
    recordingFormat: `${rateLabel} · salida de grabación Etapa 3 (sin conversión oculta)`,
  };
}

export function getCubaseCoexistenceNote(driver: NativeDriverKind): string {
  switch (driver) {
    case 'wasapi_shared':
      return 'WASAPI Compartido permite convivencia con Windows cuando la frecuencia coincide. Con Cubase 5 en ASIO sobre la misma placa depende de si el driver del fabricante es multi-cliente.';
    case 'wasapi_exclusive':
      return 'WASAPI Exclusivo bloquea la placa para otras aplicaciones (Windows y Cubase 5) mientras la sesión esté abierta.';
    case 'asio':
      return 'ASIO suele ser de cliente único: Cubase 5 y Kadro Studio NO pueden usar la misma interfaz por ASIO simultáneamente salvo driver multi-cliente real. Usar iCON Utrack Pro + PreSonus AudioBox GO evita el conflicto.';
    default:
      return 'Modo navegador (Web Audio): usa el mezclador compartido de Windows. No expone búfer ASIO ni profundidades físicas reales.';
  }
}

export function resolveProfileBuffer(
  supportedBuffers: readonly number[],
  profile: AudioProfilePreset
): number | null {
  if (supportedBuffers.length === 0) return null;
  const sorted = [...supportedBuffers].sort((a, b) => a - b);
  const len = sorted.length;
  switch (profile) {
    case 'low_latency':
      return sorted[0];
    case 'performance':
      return sorted[Math.floor(len / 3)];
    case 'balanced':
      return sorted[Math.floor(len / 2)];
    case 'stability':
      return sorted[len - 1];
  }
}

function validateChannelRoutes(
  routes: ChannelAssignment[],
  maxChannels: number,
  label: string,
  errors: string[]
): void {
  const seen = new Set<number>();
  for (const route of routes) {
    const modeOk =
      (route.mode === 'mono' && route.channels.length === 1) ||
      (route.mode === 'stereo_pair' && route.channels.length === 2) ||
      (route.mode === 'multi' && route.channels.length >= 1);

    if (!modeOk) {
      errors.push(
        `Asignación de ${label} '${route.role}' incompatible con modo ${route.mode} (${route.channels.length} canales).`
      );
    }

    for (const ch of route.channels) {
      if (ch <= 0 || (maxChannels > 0 && ch > maxChannels)) {
        errors.push(
          `Canal ${ch} fuera de rango en ${label} '${route.role}' (máximo: ${maxChannels}).`
        );
      }
      if (seen.has(ch)) {
        errors.push(
          `El canal ${ch} está duplicado en ${label}. Evita señales duplicadas o acoples.`
        );
      }
      seen.add(ch);
    }
  }
}

export function validateAudioConfig(
  config: NativeAudioConfig,
  inputDevice: AudioDeviceDescriptor | null,
  outputDevice: AudioDeviceDescriptor | null
): AudioConfigValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const suggestedRates: number[] = [];
  const suggestedBits: BitDepth[] = [];
  const suggestedBuffers: number[] = [];

  if (!inputDevice && !outputDevice) {
    errors.push('Selecciona al menos un dispositivo de entrada o salida válido.');
  }

  const pairs: Array<[string, AudioDeviceDescriptor | null]> = [
    ['entrada', inputDevice],
    ['salida', outputDevice],
  ];

  for (const [role, dev] of pairs) {
    if (!dev) continue;

    if (dev.supportedModes.length > 0 && !dev.supportedModes.includes(config.driver)) {
      errors.push(
        `El dispositivo de ${role} '${dev.name}' no anuncia soporte para ${DRIVER_LABELS[config.driver]}.`
      );
    }

    if (
      dev.supportedSampleRatesHz.length > 0 &&
      !dev.supportedSampleRatesHz.includes(config.sampleRateHz)
    ) {
      errors.push(
        `Frecuencia ${config.sampleRateHz} Hz no admitida por '${dev.name}' (${role}). No se aplica conversión silenciosa.`
      );
      for (const r of dev.supportedSampleRatesHz) {
        if (!suggestedRates.includes(r)) suggestedRates.push(r);
      }
    }

    if (
      dev.supportedBitDepths.length > 0 &&
      !dev.supportedBitDepths.includes(config.bitDepth)
    ) {
      errors.push(
        `Profundidad ${BIT_DEPTH_LABELS[config.bitDepth]} no admitida por '${dev.name}' (${role}).`
      );
      for (const b of dev.supportedBitDepths) {
        if (!suggestedBits.includes(b)) suggestedBits.push(b);
      }
    }

    if (
      dev.supportedBufferSizesFrames.length > 0 &&
      !dev.supportedBufferSizesFrames.includes(config.bufferSizeFrames)
    ) {
      errors.push(
        `Búfer de ${config.bufferSizeFrames} muestras no admitido por '${dev.name}' (${role}).`
      );
      for (const buf of dev.supportedBufferSizesFrames) {
        if (!suggestedBuffers.includes(buf)) suggestedBuffers.push(buf);
      }
    }
  }

  if (
    inputDevice &&
    outputDevice &&
    inputDevice.id !== outputDevice.id &&
    inputDevice.supportedSampleRatesHz.length > 0 &&
    outputDevice.supportedSampleRatesHz.length > 0 &&
    !inputDevice.supportedSampleRatesHz.some((r) =>
      outputDevice.supportedSampleRatesHz.includes(r)
    )
  ) {
    warnings.push(
      'La entrada y salida no comparten una frecuencia anunciada común; puede ocurrir deriva de sincronización.'
    );
  }

  if (inputDevice) {
    validateChannelRoutes(config.inputRoutes, inputDevice.inputChannels, 'entrada', errors);
  }
  if (outputDevice) {
    validateChannelRoutes(config.outputRoutes, outputDevice.outputChannels, 'salida', errors);
  }

  const coexistence = getCubaseCoexistenceNote(config.driver);
  if (config.driver === 'wasapi_exclusive' || config.driver === 'asio') {
    warnings.push(coexistence);
  }

  const baseMs = computeBufferLatencyMs(config.bufferSizeFrames, config.sampleRateHz);
  const inLat = inputDevice?.advertisedInputLatencyMs ?? baseMs;
  const outLat = outputDevice?.advertisedOutputLatencyMs ?? baseMs;
  const roundtrip =
    inLat !== null && outLat !== null ? inLat + outLat : inLat ?? outLat ?? null;

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    suggestedSampleRatesHz: suggestedRates,
    suggestedBitDepths: suggestedBits,
    suggestedBufferSizesFrames: suggestedBuffers,
    estimatedInputLatencyMs: inLat,
    estimatedOutputLatencyMs: outLat,
    estimatedRoundtripLatencyMs: roundtrip,
    formatLayers: buildFormatLayers(config),
    cubaseCoexistenceNote: coexistence,
  };
}

/**
 * Converts real browser-exposed audio inputs into honest `browser_limited` descriptors
 * without inventing sample rates, bit depths, buffer sizes, or ASIO availability.
 */
export function mapBrowserAudioInputs(
  audioInputs: MediaDeviceOption[]
): AudioDeviceDescriptor[] {
  return audioInputs.map((d, idx) => ({
    id: d.deviceId || `browser-in-${idx}`,
    name: d.label,
    manufacturer: 'No expuesto por el navegador',
    driver: 'web_audio_fallback',
    direction: 'input',
    isUsb: d.label.toLowerCase().includes('usb'),
    isDefault: d.deviceId === 'default' || idx === 0,
    supportedSampleRatesHz: [],
    supportedBitDepths: [],
    supportedBufferSizesFrames: [],
    inputChannels: 2,
    outputChannels: 0,
    supportedModes: ['web_audio_fallback'],
    advertisedInputLatencyMs: null,
    advertisedOutputLatencyMs: null,
    capabilityOrigin: 'browser_limited',
    statusNote:
      'Detectado vía navegador. Frecuencias exactas, profundidad física, búfer y ASIO solo se exponen en Windows 10 nativo.',
  }));
}

export async function enumerateNativeAudioDevices(
  browserFallbackInputs: MediaDeviceOption[] = []
): Promise<NativeAudioEnumeration> {
  if (!isDesktop()) {
    return {
      platform: 'web',
      nativeBackendAvailable: false,
      asioRegistryDriversFound: 0,
      devices: mapBrowserAudioInputs(browserFallbackInputs),
      note: 'Modo navegador: no hay acceso directo a WASAPI/ASIO. Solo se muestran entradas visibles para el navegador sin simular placas conectadas.',
    };
  }
  const invoke = await getInvoke();
  return invoke<NativeAudioEnumeration>('enumerate_native_audio_devices');
}

export async function validateNativeAudioConfigIpc(
  config: NativeAudioConfig,
  inputDevice: AudioDeviceDescriptor | null,
  outputDevice: AudioDeviceDescriptor | null
): Promise<AudioConfigValidationResult> {
  if (!isDesktop()) {
    return validateAudioConfig(config, inputDevice, outputDevice);
  }
  const invoke = await getInvoke();
  return invoke<AudioConfigValidationResult>('validate_native_audio_config', { config });
}

export async function applyNativeAudioConfigIpc(
  config: NativeAudioConfig
): Promise<NativeAudioStatus> {
  if (!isDesktop()) {
    throw new Error(
      'La apertura directa de controladores WASAPI/ASIO solo está disponible en la app de escritorio Windows 10.'
    );
  }
  const invoke = await getInvoke();
  return invoke<NativeAudioStatus>('apply_native_audio_config', { config });
}

export async function getNativeAudioStatusIpc(): Promise<NativeAudioStatus> {
  if (!isDesktop()) {
    return {
      state: 'idle',
      activeDriver: 'web_audio_fallback',
      activeConfig: null,
      inputLatencyMs: null,
      outputLatencyMs: null,
      roundtripLatencyMs: null,
      underrunCount: 0,
      overrunCount: 0,
      formatLayers: null,
      cubaseConflictHint: getCubaseCoexistenceNote('web_audio_fallback'),
      lastError: null,
      capabilityVerifiedOnOpen: false,
    };
  }
  const invoke = await getInvoke();
  return invoke<NativeAudioStatus>('get_native_audio_status');
}

export async function resetNativeAudioCountersIpc(): Promise<void> {
  if (!isDesktop()) return;
  const invoke = await getInvoke();
  await invoke<void>('reset_native_audio_counters');
}
