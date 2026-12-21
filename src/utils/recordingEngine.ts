import type {
  DiskSpaceInfo,
  EncoderCapability,
  GpuVendor,
  IncompleteRecordingItem,
  MediaCapabilitiesReport,
  RecoverRecordingResult,
  RecordingBackendKind,
  RecordingContainer,
} from '../types/studio';
import { isTauriDesktop, sanitizeFilename } from './desktopBridge';

export const RECORDING_EXTENSIONS = ['mkv', 'webm', 'mp4'] as const;

export interface ContainerDescriptor {
  id: RecordingContainer;
  label: string;
  extension: RecordingContainer;
  crashResilient: boolean;
  supportsPause: boolean;
  note: string;
}

export const CONTAINER_OPTIONS: Record<RecordingContainer, ContainerDescriptor> = {
  mkv: {
    id: 'mkv',
    label: 'MKV (Matroska — recomendado, recuperable)',
    extension: 'mkv',
    crashResilient: true,
    supportsPause: true,
    note: 'Recomendado: conserva datos legibles incluso ante cierres inesperados o cortes de energía.',
  },
  webm: {
    id: 'webm',
    label: 'WebM (ligero y compatible con navegador)',
    extension: 'webm',
    crashResilient: true,
    supportsPause: true,
    note: 'Compatible con reproducción directa en navegador; ideal cuando no se remuxea con ffmpeg.',
  },
  mp4: {
    id: 'mp4',
    label: 'MP4 (fragmentado / compatible con editores)',
    extension: 'mp4',
    crashResilient: false,
    supportsPause: true,
    note: 'Con ffmpeg usa fragmentos fMP4; sin ffmpeg un cierre brusco puede impedir abrir el archivo.',
  },
};

export interface StartDiskRecordingOptions {
  directory: string;
  filename: string;
  container: RecordingContainer;
  mode: 'stream_append' | 'ffmpeg_pipe';
  encoderId?: string;
  width: number;
  height: number;
  fps: number;
  videoBitrateKbps: number;
  audioBitrateKbps: number;
  sampleRateHz: number;
}

export interface StartDiskRecordingResult {
  id: string;
  targetPath: string;
  partPath: string;
  manifestPath: string;
  container: string;
  mode: string;
  freeBytes: number;
  lowSpaceWarning: boolean;
  warning?: string | null;
}

export interface AppendChunkResult {
  bytesWritten: number;
  chunksWritten: number;
  freeBytes: number;
  lowSpaceWarning: boolean;
  warning?: string | null;
}

export interface StopDiskRecordingResult {
  id: string;
  finalPath: string;
  container: string;
  bytesWritten: number;
  chunksWritten: number;
  durationSec: number;
  mode: string;
  finalizedOk: boolean;
  warning?: string | null;
}

export interface WritableStreamLike {
  write: (data: Uint8Array) => Promise<void>;
  close: () => Promise<void>;
  abort?: () => Promise<void>;
}

type InvokeFn = <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>;

interface RecordingAdapters {
  invoke?: InvokeFn;
  isDesktopOverride?: boolean;
  writableFactory?: (filename: string, container: RecordingContainer) => Promise<WritableStreamLike | null>;
}

let testAdapters: RecordingAdapters | null = null;

/** Test-only seam to exercise progressive recording backends without hardware/Tauri runtime. */
export function setRecordingAdaptersForTesting(adapters: RecordingAdapters | null): void {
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

export function buildRecordingFilename(baseName: string | undefined, container: RecordingContainer): string {
  const now = new Date();
  const stamp = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(
    now.getDate()
  ).padStart(2, '0')}_${String(now.getHours()).padStart(2, '0')}-${String(
    now.getMinutes()
  ).padStart(2, '0')}-${String(now.getSeconds()).padStart(2, '0')}`;

  const rawStem = (baseName || `Kadro_${stamp}`).trim();
  const stripped = rawStem.replace(/\.(mkv|webm|mp4)$/i, '').replace(/[^\p{L}\p{N}_\- ]/gu, '_').trim();
  const safeStem = stripped.length > 0 ? stripped.slice(0, 80) : `Kadro_${stamp}`;
  return sanitizeFilename(`${safeStem}.${container}`, RECORDING_EXTENSIONS);
}

export function detectWebDiskWriterSupport(): boolean {
  if (testAdapters?.writableFactory) return true;
  return (
    typeof globalThis !== 'undefined' &&
    'window' in globalThis &&
    typeof (globalThis.window as unknown as { showSaveFilePicker?: unknown }).showSaveFilePicker ===
      'function'
  );
}

/**
 * Selects the safest usable encoder from real probe results.
 * Never forces Intel Quick Sync or any GPU encoder unless its real self-test passed.
 */
export function selectBestEncoder(
  report: MediaCapabilitiesReport | null,
  preferredVendor: GpuVendor
): { id: string; label: string; isHardware: boolean; note: string } {
  if (!report || !report.ffmpegAvailable) {
    return {
      id: 'webview_mediarecorder',
      label: 'MediaRecorder del sistema (sin ffmpeg)',
      isHardware: false,
      note: 'No se detectó ffmpeg en el equipo; se utiliza el codificador disponible en WebView2 / navegador.',
    };
  }

  const tested = report.encoders.filter((e) => e.testedOk);
  const findBy = (pred: (e: EncoderCapability) => boolean) => tested.find(pred);

  const vendorMatch =
    preferredVendor !== 'software' && preferredVendor !== 'unknown'
      ? findBy((e) => e.kind === 'hardware' && e.vendor === preferredVendor)
      : undefined;

  if (vendorMatch) {
    return {
      id: vendorMatch.id,
      label: `${vendorMatch.label} (verificado)`,
      isHardware: true,
      note: vendorMatch.reason,
    };
  }

  const anyHw = findBy((e) => e.kind === 'hardware');
  if (anyHw) {
    return {
      id: anyHw.id,
      label: `${anyHw.label} (verificado)`,
      isHardware: true,
      note:
        preferredVendor === 'intel'
          ? 'Intel Quick Sync no pasó la autoprueba; se seleccionó otro codificador por hardware verificado.'
          : anyHw.reason,
    };
  }

  const x264 = findBy((e) => e.id === 'libx264');
  if (x264) {
    const qsvCandidate = report.encoders.find((e) => e.id === 'h264_qsv');
    const qsvFallbackNote =
      preferredVendor === 'intel' && qsvCandidate && !qsvCandidate.testedOk
        ? `Quick Sync no disponible (${qsvCandidate.reason}). Se usa x264 por software sin forzar GPU.`
        : 'Codificador por software x264 verificado.';
    return {
      id: x264.id,
      label: `${x264.label} (CPU)`,
      isHardware: false,
      note: qsvFallbackNote,
    };
  }

  const anySw = tested[0];
  if (anySw) {
    return {
      id: anySw.id,
      label: anySw.label,
      isHardware: false,
      note: anySw.reason,
    };
  }

  return {
    id: 'webview_mediarecorder',
    label: 'MediaRecorder del sistema',
    isHardware: false,
    note: 'Ningún codificador de ffmpeg superó la autoprueba; se usa MediaRecorder.',
  };
}

export async function probeMediaCapabilities(): Promise<MediaCapabilitiesReport> {
  if (!isDesktop()) {
    return {
      ffmpegAvailable: false,
      ffprobeAvailable: false,
      ffmpegVersion: 'No disponible en navegador',
      encoders: [],
      recommendedEncoderId: 'webview_mediarecorder',
      qsvStatus:
        'En modo navegador no es posible comprobar Intel Quick Sync ni controladores de Windows directamente.',
      supportedContainers: ['webm', 'mp4'],
      probeNote: detectWebDiskWriterSupport()
        ? 'Tu navegador admite escritura directa progresiva a disco (File System Access API).'
        : 'Tu navegador no expone escritura progresiva directa; se usará respaldo en memoria RAM.',
    };
  }
  const invoke = await getInvoke();
  return invoke<MediaCapabilitiesReport>('probe_media_capabilities');
}

export async function getDiskSpace(directory: string): Promise<DiskSpaceInfo | null> {
  if (!isDesktop()) {
    if (
      typeof navigator !== 'undefined' &&
      navigator.storage &&
      typeof navigator.storage.estimate === 'function'
    ) {
      try {
        const est = await navigator.storage.estimate();
        const total = est.quota ?? 0;
        const used = est.usage ?? 0;
        const free = Math.max(0, total - used);
        return {
          path: 'Cuota del navegador',
          freeBytes: free,
          totalBytes: total,
          lowSpaceWarning: total > 0 && free < 1024 * 1024 * 1024,
          critical: total > 0 && free < 200 * 1024 * 1024,
        };
      } catch {
        return null;
      }
    }
    return null;
  }
  const invoke = await getInvoke();
  return invoke<DiskSpaceInfo>('get_disk_space', { directory });
}

export async function listIncompleteRecordings(
  directory: string
): Promise<IncompleteRecordingItem[]> {
  if (!isDesktop() || !directory) return [];
  const invoke = await getInvoke();
  return invoke<IncompleteRecordingItem[]>('list_incomplete_recordings', { directory });
}

export async function recoverIncompleteRecording(
  manifestPath: string
): Promise<RecoverRecordingResult> {
  if (!isDesktop()) {
    throw new Error('La recuperación de archivos incompletos solo está disponible en escritorio.');
  }
  const invoke = await getInvoke();
  return invoke<RecoverRecordingResult>('recover_incomplete_recording', { manifestPath });
}

async function openBrowserWritable(
  filename: string,
  container: RecordingContainer
): Promise<WritableStreamLike | null> {
  if (testAdapters?.writableFactory) {
    return testAdapters.writableFactory(filename, container);
  }
  if (!detectWebDiskWriterSupport()) return null;

  const picker = (
    globalThis.window as unknown as {
      showSaveFilePicker: (opts: Record<string, unknown>) => Promise<{
        createWritable: () => Promise<WritableStreamLike>;
        name?: string;
      }>;
    }
  ).showSaveFilePicker;

  const mimeByContainer: Record<RecordingContainer, string> = {
    mkv: 'video/x-matroska',
    webm: 'video/webm',
    mp4: 'video/mp4',
  };

  try {
    const handle = await picker({
      suggestedName: filename,
      types: [
        {
          description: `Video ${container.toUpperCase()}`,
          accept: { [mimeByContainer[container]]: [`.${container}`] },
        },
      ],
    });
    return await handle.createWritable();
  } catch (err) {
    // User cancellation should propagate cleanly so caller doesn't start recording unexpectedly
    const name = err instanceof Error ? err.name : '';
    if (name === 'AbortError') {
      throw new Error('RECORDING_CANCELLED_BY_USER');
    }
    return null;
  }
}

export interface ProgressiveSessionConfig {
  directory: string | null;
  filename: string;
  container: RecordingContainer;
  mimeType: string;
  encoderId: string;
  ffmpegAvailable: boolean;
  width: number;
  height: number;
  fps: number;
  videoBitrateKbps: number;
  audioBitrateKbps: number;
  sampleRateHz: number;
  onProgress?: (update: {
    bytesWritten: number;
    chunksWritten: number;
    freeBytes: number | null;
    lowSpaceWarning: boolean;
    warning: string | null;
  }) => void;
  onFatalError?: (message: string) => void;
}

export interface ProgressiveFinalizeResult {
  backend: RecordingBackendKind;
  filename: string;
  savedPath: string | null;
  blob: Blob | null;
  bytesWritten: number;
  chunksWritten: number;
  finalizedOk: boolean;
  isRamFallback: boolean;
  warning: string | null;
}

/**
 * Coordinates progressive chunk streaming with a strictly serialized write queue.
 * - `tauri_disk`: streams every chunk straight to Rust (O(1) RAM, `.part` + manifest).
 * - `web_fs_access`: streams every chunk straight to `FileSystemWritableFileStream` (O(1) RAM).
 * - `web_ram_fallback`: only used when neither disk API exists; warns user explicitly.
 */
export class ProgressiveRecorderController {
  public backend: RecordingBackendKind = 'web_ram_fallback';
  public outputPath: string | null = null;
  public bytesWritten = 0;
  public chunksWritten = 0;
  public freeBytes: number | null = null;
  public lowSpaceWarning = false;
  public warning: string | null = null;

  private config: ProgressiveSessionConfig;
  private writable: WritableStreamLike | null = null;
  private ramChunks: Blob[] = [];
  private queue: Promise<void> = Promise.resolve();
  private paused = false;
  private acceptingChunks = true;
  private closed = false;
  private fatalError: string | null = null;

  constructor(config: ProgressiveSessionConfig) {
    this.config = config;
  }

  public get isRamFallback(): boolean {
    return this.backend === 'web_ram_fallback';
  }

  async start(): Promise<void> {
    if (isDesktop() && this.config.directory) {
      const invoke = await getInvoke();
      const useFfmpegPipe =
        this.config.ffmpegAvailable &&
        (this.config.container === 'mkv' || this.config.container === 'mp4');
      const needsMp4Transcode =
        this.config.container === 'mp4' &&
        this.config.mimeType.includes('webm') &&
        this.config.encoderId !== 'webview_mediarecorder';
      const result = await invoke<StartDiskRecordingResult>('start_disk_recording', {
        options: {
          directory: this.config.directory,
          filename: this.config.filename,
          container: this.config.container,
          mode: useFfmpegPipe ? 'ffmpeg_pipe' : 'stream_append',
          encoderId: needsMp4Transcode ? this.config.encoderId : 'copy',
          width: this.config.width,
          height: this.config.height,
          fps: this.config.fps,
          videoBitrateKbps: this.config.videoBitrateKbps,
          audioBitrateKbps: this.config.audioBitrateKbps,
          sampleRateHz: this.config.sampleRateHz,
        },
      });
      this.backend = 'tauri_disk';
      this.outputPath = result.targetPath;
      this.freeBytes = result.freeBytes;
      this.lowSpaceWarning = result.lowSpaceWarning;
      this.warning = result.warning ?? null;
      return;
    }

    const writable = await openBrowserWritable(this.config.filename, this.config.container);
    if (writable) {
      this.writable = writable;
      this.backend = 'web_fs_access';
      this.outputPath = this.config.filename;
      this.warning = null;
      return;
    }

    this.backend = 'web_ram_fallback';
    this.outputPath = null;
    this.warning =
      'Este navegador no admite escritura directa a disco; la grabación se acumula temporalmente en RAM.';
  }

  enqueueChunk(chunk: Blob): void {
    if (!this.acceptingChunks || this.closed || this.paused || this.fatalError || chunk.size === 0) {
      return;
    }

    this.queue = this.queue.then(async () => {
      if (this.closed || this.fatalError) return;
      try {
        if (this.backend === 'tauri_disk') {
          const bytes = new Uint8Array(await chunk.arrayBuffer());
          const invoke = await getInvoke();
          const res = await invoke<AppendChunkResult>('append_recording_chunk', {
            bytes: Array.from(bytes),
          });
          this.bytesWritten = res.bytesWritten;
          this.chunksWritten = res.chunksWritten;
          this.freeBytes = res.freeBytes;
          this.lowSpaceWarning = res.lowSpaceWarning;
          if (res.warning) this.warning = res.warning;
        } else if (this.backend === 'web_fs_access' && this.writable) {
          const bytes = new Uint8Array(await chunk.arrayBuffer());
          await this.writable.write(bytes);
          this.bytesWritten += bytes.byteLength;
          this.chunksWritten += 1;
        } else {
          this.ramChunks.push(chunk);
          this.bytesWritten += chunk.size;
          this.chunksWritten += 1;
        }

        this.config.onProgress?.({
          bytesWritten: this.bytesWritten,
          chunksWritten: this.chunksWritten,
          freeBytes: this.freeBytes,
          lowSpaceWarning: this.lowSpaceWarning,
          warning: this.warning,
        });
      } catch (err) {
        const msg =
          err instanceof Error ? err.message : 'Error al escribir el fragmento de grabación.';
        this.fatalError = msg;
        this.config.onFatalError?.(msg);
      }
    });
  }

  async setPaused(paused: boolean): Promise<void> {
    this.paused = paused;
    if (this.backend === 'tauri_disk' && !this.closed) {
      this.queue = this.queue.then(async () => {
        if (this.closed) return;
        const invoke = await getInvoke();
        await invoke<string>('set_recording_paused', { paused });
      });
      await this.queue;
    }
  }

  async finish(): Promise<ProgressiveFinalizeResult> {
    this.acceptingChunks = false;
    await this.queue;
    this.closed = true;

    if (this.backend === 'tauri_disk') {
      const invoke = await getInvoke();
      const res = await invoke<StopDiskRecordingResult>('stop_disk_recording');
      return {
        backend: 'tauri_disk',
        filename: this.config.filename,
        savedPath: res.finalPath,
        blob: null,
        bytesWritten: res.bytesWritten,
        chunksWritten: res.chunksWritten,
        finalizedOk: res.finalizedOk && !this.fatalError,
        isRamFallback: false,
        warning: this.fatalError || res.warning || this.warning,
      };
    }

    if (this.backend === 'web_fs_access' && this.writable) {
      let finalizedOk = !this.fatalError;
      let finishWarning = this.fatalError || this.warning;
      try {
        await this.writable.close();
      } catch (err) {
        finalizedOk = false;
        finishWarning =
          err instanceof Error ? err.message : 'Error al cerrar el archivo en disco.';
      }
      this.writable = null;
      return {
        backend: 'web_fs_access',
        filename: this.config.filename,
        savedPath: this.config.filename,
        blob: null,
        bytesWritten: this.bytesWritten,
        chunksWritten: this.chunksWritten,
        finalizedOk,
        isRamFallback: false,
        warning: finishWarning,
      };
    }

    const blob = new Blob(this.ramChunks, { type: this.config.mimeType });
    this.ramChunks = [];
    return {
      backend: 'web_ram_fallback',
      filename: this.config.filename,
      savedPath: null,
      blob,
      bytesWritten: blob.size,
      chunksWritten: this.chunksWritten,
      finalizedOk: !this.fatalError,
      isRamFallback: true,
      warning: this.fatalError || this.warning,
    };
  }

  async abort(): Promise<void> {
    this.closed = true;
    await this.queue;
    this.ramChunks = [];

    if (this.backend === 'tauri_disk') {
      try {
        const invoke = await getInvoke();
        await invoke<StopDiskRecordingResult>('stop_disk_recording');
      } catch {
        // ignore if already stopped
      }
    } else if (this.writable) {
      try {
        if (this.writable.abort) {
          await this.writable.abort();
        } else {
          await this.writable.close();
        }
      } catch {
        // ignore cleanup error
      }
      this.writable = null;
    }
  }
}
