import { isTauriDesktop } from './desktopBridge';

export type StreamPlatform = 'youtube' | 'rtmp_custom' | 'rtmps_custom';

export type StreamState =
  | 'disconnected'
  | 'preparing'
  | 'connecting'
  | 'streaming'
  | 'reconnecting'
  | 'stopping'
  | 'error';

export type StreamOutputMode = 'stream_only' | 'stream_and_record';

export interface StreamConfig {
  platform: StreamPlatform;
  serverUrl: string;
  streamKey?: string;
  credentialId?: string;
  encoderId?: string;
  width: number;
  height: number;
  fps: number;
  videoBitrateKbps: number;
  audioBitrateKbps: number;
  sampleRateHz: number;
  outputMode: StreamOutputMode;
  recordingDir?: string;
  recordingFilename?: string;
  autoReconnect?: boolean;
}

export interface StreamMetrics {
  elapsedSec: number;
  effectiveBitrateKbps: number | null;
  effectiveFps: number | null;
  framesSent: number;
  droppedFrames: number;
  duplicateFrames: number;
  bytesSent: number;
  speed: number | null;
  cpuPercent: number | null;
  memoryBytes: number | null;
  reconnectCount: number;
  metricsOrigin: 'ffmpeg_real' | 'idle';
}

export interface StreamStatusSnapshot {
  state: StreamState;
  platform: StreamPlatform | null;
  serverHostMasked: string | null;
  activeEncoder: string | null;
  encoderNote: string | null;
  outputMode: StreamOutputMode | null;
  recordingPartPath: string | null;
  audioSourceNote: string;
  metrics: StreamMetrics;
  lastError: string | null;
  lastLogLine: string | null;
}

export interface CredentialSummary {
  keyId: string;
  exists: boolean;
  masked: string;
  backend: string;
  persistent: boolean;
}

export interface StreamUrlValidation {
  valid: boolean;
  scheme: 'rtmp' | 'rtmps' | null;
  normalizedUrl: string;
  host: string;
  error: string | null;
}

export const STREAM_STATE_LABELS: Record<StreamState, string> = {
  disconnected: 'Desconectado',
  preparing: 'Preparando',
  connecting: 'Conectando',
  streaming: 'Transmitiendo',
  reconnecting: 'Reconectando',
  stopping: 'Deteniendo',
  error: 'Error',
};

export const STREAM_PLATFORM_DEFAULTS: Record<
  StreamPlatform,
  { label: string; credentialId: string; defaultUrl: string; note: string }
> = {
  youtube: {
    label: 'YouTube Live (RTMPS)',
    credentialId: 'stream_youtube',
    defaultUrl: 'rtmps://a.rtmps.youtube.com/live2',
    note: 'YouTube recomienda RTMPS, CBR, keyframe cada 2 s y AAC estéreo. Pega únicamente tu clave de YouTube Studio.',
  },
  rtmp_custom: {
    label: 'RTMP personalizado',
    credentialId: 'stream_rtmp_custom',
    defaultUrl: '',
    note: 'Para servidores RTMP estándar o retransmisores locales (ej. rtmp://127.0.0.1:1935/live).',
  },
  rtmps_custom: {
    label: 'RTMPS personalizado',
    credentialId: 'stream_rtmps_custom',
    defaultUrl: '',
    note: 'Para plataformas o servidores compatibles con RTMP sobre TLS (rtmps://).',
  },
};

type InvokeFn = <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>;

interface StreamingAdapters {
  invoke?: InvokeFn;
  isDesktopOverride?: boolean;
}

let testAdapters: StreamingAdapters | null = null;

/** Test-only seam to exercise streaming IPC without a physical Tauri window. */
export function setStreamingAdaptersForTesting(adapters: StreamingAdapters | null): void {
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

export function maskStreamKey(key: string): string {
  const trimmed = key.trim();
  if (!trimmed) return '';
  if (trimmed.length <= 6) return '••••••••';
  return `••••••••${trimmed.slice(-4)}`;
}

export function redactStreamKey(text: string, key: string): string {
  if (!key) return text;
  let out = text.split(key).join('[REDACTADO]');
  const encoded = encodeURIComponent(key);
  if (encoded !== key) {
    out = out.split(encoded).join('[REDACTADO]');
  }
  return out;
}

/**
 * Escapes special characters required by FFmpeg's `tee` muxer slave syntax
 * (mirrors `escape_tee_path` in `src-tauri/src/streaming_engine.rs`).
 * Prevents Windows backslashes (`\`) and drive colons (`:`) from being stripped
 * or misinterpreted by FFmpeg's `av_get_token` parser.
 */
export function escapeFfmpegTeePath(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/:/g, '\\:')
    .replace(/\|/g, '\\|')
    .replace(/\[/g, '\\[')
    .replace(/\]/g, '\\]');
}

export function validateStreamUrl(raw: string): StreamUrlValidation {
  const trimmed = raw.trim();
  if (!trimmed) {
    return {
      valid: false,
      scheme: null,
      normalizedUrl: '',
      host: '',
      error: 'La URL del servidor de transmisión no puede estar vacía.',
    };
  }
  if (trimmed.length > 512) {
    return {
      valid: false,
      scheme: null,
      normalizedUrl: '',
      host: '',
      error: 'La URL del servidor es demasiado larga.',
    };
  }
  if (/[\s\u0000-\u001f\u007f|;]/.test(trimmed)) {
    return {
      valid: false,
      scheme: null,
      normalizedUrl: '',
      host: '',
      error: 'La URL contiene espacios o caracteres no permitidos.',
    };
  }

  let scheme: 'rtmp' | 'rtmps' | null = null;
  let rest = '';
  if (trimmed.startsWith('rtmps://')) {
    scheme = 'rtmps';
    rest = trimmed.slice('rtmps://'.length);
  } else if (trimmed.startsWith('rtmp://')) {
    scheme = 'rtmp';
    rest = trimmed.slice('rtmp://'.length);
  } else {
    return {
      valid: false,
      scheme: null,
      normalizedUrl: '',
      host: '',
      error: 'Solo se admiten direcciones rtmp:// o rtmps://.',
    };
  }

  const slashIdx = rest.indexOf('/');
  const authority = slashIdx === -1 ? rest : rest.slice(0, slashIdx);
  if (!authority) {
    return {
      valid: false,
      scheme,
      normalizedUrl: '',
      host: '',
      error: 'La URL debe incluir el nombre del servidor.',
    };
  }
  if (authority.includes('@')) {
    return {
      valid: false,
      scheme,
      normalizedUrl: '',
      host: '',
      error: 'No incluyas usuario/contraseña en la URL del servidor.',
    };
  }

  const colonIdx = authority.lastIndexOf(':');
  const host = colonIdx === -1 ? authority : authority.slice(0, colonIdx);
  const portStr = colonIdx === -1 ? null : authority.slice(colonIdx + 1);
  if (!host || host.toLowerCase() === '169.254.169.254') {
    return {
      valid: false,
      scheme,
      normalizedUrl: '',
      host: '',
      error: 'El servidor indicado no es válido.',
    };
  }
  if (portStr !== null) {
    const port = Number(portStr);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      return {
        valid: false,
        scheme,
        normalizedUrl: '',
        host: '',
        error: 'El puerto debe estar entre 1 y 65535.',
      };
    }
  }

  return {
    valid: true,
    scheme,
    normalizedUrl: trimmed.replace(/\/+$/, ''),
    host,
    error: null,
  };
}

export function validateStreamConfig(
  cfg: StreamConfig,
  hasSavedCredential: boolean
): { valid: boolean; errors: string[]; warnings: string[] } {
  const errors: string[] = [];
  const warnings: string[] = [];

  const urlCheck = validateStreamUrl(cfg.serverUrl);
  if (!urlCheck.valid && urlCheck.error) {
    errors.push(urlCheck.error);
  }

  const rawKey = (cfg.streamKey ?? '').trim();
  if (!rawKey && !hasSavedCredential) {
    errors.push('Ingresa una clave de transmisión antes de iniciar.');
  } else if (rawKey && /[\s\u0000-\u001f\u007f]/.test(rawKey)) {
    errors.push('La clave de transmisión no puede contener espacios ni saltos de línea.');
  }

  if (cfg.width < 320 || cfg.width > 3840 || cfg.height < 180 || cfg.height > 2160) {
    errors.push('Resolución fuera de rango válido.');
  }
  if (cfg.fps < 15 || cfg.fps > 60) {
    errors.push('FPS fuera de rango válido (15–60).');
  }
  if (cfg.videoBitrateKbps < 400 || cfg.videoBitrateKbps > 25000) {
    errors.push('Bitrate de video fuera de rango (400–25000 kbps).');
  }
  if (cfg.audioBitrateKbps < 64 || cfg.audioBitrateKbps > 320) {
    errors.push('Bitrate de audio fuera de rango (64–320 kbps).');
  }

  if (cfg.outputMode === 'stream_and_record' && !cfg.recordingDir) {
    errors.push('Selecciona una carpeta de destino para la grabación simultánea.');
  }

  if (cfg.height >= 1080 && cfg.fps >= 60) {
    warnings.push(
      '1080p60 puede saturar un Intel Core i3-6100U (6 GB RAM). Se recomienda probar 720p30 primero.'
    );
  }

  if (urlCheck.valid && urlCheck.scheme === 'rtmp' && cfg.platform === 'youtube') {
    warnings.push('Para YouTube Live se recomienda usar rtmps:// (conexión cifrada).');
  }

  return { valid: errors.length === 0, errors, warnings };
}

export function buildIdleStreamStatus(): StreamStatusSnapshot {
  return {
    state: 'disconnected',
    platform: null,
    serverHostMasked: null,
    activeEncoder: null,
    encoderNote: null,
    outputMode: null,
    recordingPartPath: null,
    audioSourceNote:
      'Audio proveniente del bus Master de Kadro Studio (Etapa 1). El backend nativo WASAPI/ASIO de Etapa 4 sigue pendiente de compilación y pruebas físicas en Windows 10.',
    metrics: {
      elapsedSec: 0,
      effectiveBitrateKbps: null,
      effectiveFps: null,
      framesSent: 0,
      droppedFrames: 0,
      duplicateFrames: 0,
      bytesSent: 0,
      speed: null,
      cpuPercent: null,
      memoryBytes: null,
      reconnectCount: 0,
      metricsOrigin: 'idle',
    },
    lastError: null,
    lastLogLine: null,
  };
}

export async function saveStreamCredentialIpc(
  keyId: string,
  secretValue: string
): Promise<CredentialSummary> {
  if (!isDesktop()) {
    throw new Error(
      'El almacenamiento cifrado (Windows DPAPI) solo está disponible en la app de escritorio Windows 10. En modo navegador la clave no se guarda en disco.'
    );
  }
  const invoke = await getInvoke();
  return invoke<CredentialSummary>('save_stream_credential', { keyId, secretValue });
}

export async function getStreamCredentialSummaryIpc(
  keyId: string
): Promise<CredentialSummary> {
  if (!isDesktop()) {
    return {
      keyId,
      exists: false,
      masked: '',
      backend: 'web_not_supported',
      persistent: false,
    };
  }
  const invoke = await getInvoke();
  return invoke<CredentialSummary>('get_stream_credential_summary', { keyId });
}

export async function deleteStreamCredentialIpc(keyId: string): Promise<void> {
  if (!isDesktop()) return;
  const invoke = await getInvoke();
  await invoke<void>('delete_stream_credential', { keyId });
}

export async function startLiveStreamIpc(
  config: StreamConfig
): Promise<StreamStatusSnapshot> {
  if (!isDesktop()) {
    throw new Error(
      'Los navegadores web no permiten conexiones RTMP/RTMPS directas. Abre la app de escritorio Windows 10 (Tauri + FFmpeg) para transmitir en vivo.'
    );
  }
  const invoke = await getInvoke();
  return invoke<StreamStatusSnapshot>('start_live_stream', { config });
}

export async function appendStreamChunkIpc(chunk: Uint8Array): Promise<void> {
  if (!isDesktop()) return;
  const invoke = await getInvoke();
  await invoke<void>('append_stream_chunk', { chunk: Array.from(chunk) });
}

export async function stopLiveStreamIpc(): Promise<StreamStatusSnapshot> {
  if (!isDesktop()) return buildIdleStreamStatus();
  const invoke = await getInvoke();
  return invoke<StreamStatusSnapshot>('stop_live_stream');
}

export async function getLiveStreamStatusIpc(): Promise<StreamStatusSnapshot> {
  if (!isDesktop()) return buildIdleStreamStatus();
  const invoke = await getInvoke();
  return invoke<StreamStatusSnapshot>('get_live_stream_status');
}

/**
 * Feeds composed Studio chunks from a single MediaStream (Canvas + Stage 1 Master bus)
 * into the native FFmpeg RTMP/RTMPS backend using bounded sequential chunk writes.
 */
export class LiveStreamSessionController {
  private recorder: MediaRecorder | null = null;
  private capturedVideoTracks: MediaStreamTrack[] = [];
  private queue: Promise<void> = Promise.resolve();
  private accepting = false;
  private stopped = false;

  constructor(
    private readonly onError?: (err: string) => void,
    private readonly onStatus?: (status: StreamStatusSnapshot) => void
  ) {}

  private releaseVideoTracks(): void {
    for (const track of this.capturedVideoTracks) {
      try {
        track.stop();
      } catch {
        // already stopped
      }
    }
    this.capturedVideoTracks = [];
  }

  async start(
    stream: MediaStream,
    config: StreamConfig,
    mimeType?: string
  ): Promise<StreamStatusSnapshot> {
    this.capturedVideoTracks = stream.getVideoTracks();
    let status: StreamStatusSnapshot;
    try {
      status = await startLiveStreamIpc(config);
    } catch (err) {
      this.releaseVideoTracks();
      throw err;
    }

    const chosenMime =
      mimeType && typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(mimeType)
        ? mimeType
        : typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported('video/webm;codecs=vp8,opus')
          ? 'video/webm;codecs=vp8,opus'
          : 'video/webm';

    this.accepting = true;
    this.stopped = false;
    this.queue = Promise.resolve();

    let recorder: MediaRecorder;
    try {
      recorder = new MediaRecorder(stream, {
        mimeType: chosenMime,
        videoBitsPerSecond: config.videoBitrateKbps * 1000,
        audioBitsPerSecond: config.audioBitrateKbps * 1000,
      });
    } catch (err) {
      this.releaseVideoTracks();
      await stopLiveStreamIpc().catch(() => {});
      throw err;
    }
    this.recorder = recorder;

    recorder.ondataavailable = (ev) => {
      if (!this.accepting || !ev.data || ev.data.size === 0) return;
      this.queue = this.queue
        .then(async () => {
          if (!this.accepting) return;
          const bytes = new Uint8Array(await ev.data.arrayBuffer());
          await appendStreamChunkIpc(bytes);
        })
        .catch(async (err: unknown) => {
          const msg = redactStreamKey(
            err instanceof Error ? err.message : String(err),
            config.streamKey ?? ''
          );
          try {
            const latest = await getLiveStreamStatusIpc();
            this.onStatus?.(latest);
            if (latest.state === 'reconnecting') {
              // Keep pipeline open so subsequent chunks reach the reopened FFmpeg process
              this.onError?.(msg);
              return;
            }
          } catch {
            // Fall through and halt chunk forwarding
          }
          this.accepting = false;
          this.onError?.(msg);
        });
    };

    recorder.start(500);
    return status;
  }

  async stop(): Promise<StreamStatusSnapshot> {
    if (this.stopped) return getLiveStreamStatusIpc();
    this.stopped = true;
    const rec = this.recorder;
    this.recorder = null;

    if (rec && rec.state !== 'inactive') {
      await new Promise<void>((resolve) => {
        rec.addEventListener('stop', () => resolve(), { once: true });
        rec.stop();
      });
    }
    this.accepting = false;
    await this.queue;
    this.releaseVideoTracks();
    return stopLiveStreamIpc();
  }
}
