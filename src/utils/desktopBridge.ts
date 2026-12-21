import type {
  ChannelFxConfig,
  DawProjectSnapshot,
  EnvironmentOverrides,
  StudioScene,
} from '../types/studio';

export const MAX_SETTINGS_BYTES = 2 * 1024 * 1024; // 2 MB
export const MAX_PROJECT_BYTES = 10 * 1024 * 1024; // 10 MB
export const MAX_EXPORT_BYTES = 250 * 1024 * 1024; // 250 MB

export const PROJECT_EXTENSIONS = ['json'] as const;
export const EXPORT_EXTENSIONS = ['ini', 'json', 'wav', 'webm', 'mp4'] as const;

const WINDOWS_RESERVED_NAMES = new Set([
  'CON',
  'PRN',
  'AUX',
  'NUL',
  'COM1',
  'COM2',
  'COM3',
  'COM4',
  'COM5',
  'COM6',
  'COM7',
  'COM8',
  'COM9',
  'LPT1',
  'LPT2',
  'LPT3',
  'LPT4',
  'LPT5',
  'LPT6',
  'LPT7',
  'LPT8',
  'LPT9',
]);

export interface DesktopPaths {
  configDir: string;
  settingsFile: string;
  defaultRecordingsDir: string;
  defaultProjectsDir: string;
}

export interface DirectoryFileInfo {
  name: string;
  path: string;
  sizeBytes: number;
  modifiedMs: number;
}

export interface SecretStorageStatus {
  available: boolean;
  backend: string;
  note: string;
}

export interface DesktopSettings {
  version: 1;
  updatedAt: string;
  recordingsDir?: string;
  overrides?: Partial<EnvironmentOverrides>;
  scenes?: StudioScene[];
  fxConfigs?: Record<string, ChannelFxConfig>;
}

export interface KadroProjectFile {
  format: 'kadro-studio-project';
  version: 1;
  savedAt: string;
  overrides: EnvironmentOverrides;
  scenes: StudioScene[];
  fxConfigs: Record<string, ChannelFxConfig>;
  dawProject?: DawProjectSnapshot;
}

type InvokeFn = <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>;

interface DialogAdapter {
  open: (options: Record<string, unknown>) => Promise<string | string[] | null>;
  save: (options: Record<string, unknown>) => Promise<string | null>;
}

interface DesktopAdapters {
  invoke?: InvokeFn;
  dialog?: DialogAdapter;
  isDesktopOverride?: boolean;
}

let customAdapters: DesktopAdapters | null = null;

/** Test-only seam for verifying IPC commands without a running Tauri runtime. */
export function setDesktopAdaptersForTesting(adapters: DesktopAdapters | null): void {
  customAdapters = adapters;
}

export function isTauriDesktop(win?: unknown): boolean {
  if (customAdapters?.isDesktopOverride !== undefined) {
    return customAdapters.isDesktopOverride;
  }
  const target =
    win !== undefined
      ? win
      : typeof globalThis !== 'undefined' && 'window' in globalThis
        ? globalThis.window
        : undefined;
  return typeof target === 'object' && target !== null && '__TAURI_INTERNALS__' in target;
}

async function getInvoke(): Promise<InvokeFn> {
  if (customAdapters?.invoke) return customAdapters.invoke;
  const mod = await import('@tauri-apps/api/core');
  return mod.invoke as InvokeFn;
}

async function getDialog(): Promise<DialogAdapter> {
  if (customAdapters?.dialog) return customAdapters.dialog;
  const mod = await import('@tauri-apps/plugin-dialog');
  return {
    open: (options) => mod.open(options) as Promise<string | string[] | null>,
    save: (options) => mod.save(options),
  };
}

function utf8ByteLength(text: string): number {
  return new TextEncoder().encode(text).byteLength;
}

/**
 * Mirrors src-tauri/src/security.rs so both desktop and web modes reject unsafe
 * filenames, Windows reserved device names, traversal, and disallowed extensions.
 */
export function sanitizeFilename(
  name: string,
  allowedExtensions: readonly string[]
): string {
  const trimmed = name.trim();
  if (!trimmed) {
    throw new Error('El nombre de archivo no puede estar vacío.');
  }
  if (trimmed.length > 160) {
    throw new Error('El nombre de archivo es demasiado largo.');
  }
  if (trimmed.endsWith('.') || trimmed.endsWith(' ')) {
    throw new Error('El nombre de archivo no puede terminar en punto ni espacio.');
  }
  if (trimmed.includes('/') || trimmed.includes('\\') || trimmed.includes('..')) {
    throw new Error('El nombre de archivo contiene caracteres de ruta no permitidos.');
  }
  for (let i = 0; i < trimmed.length; i += 1) {
    const code = trimmed.charCodeAt(i);
    const ch = trimmed[i];
    if (code < 0x20 || code === 0x7f || '<>:"|?*'.includes(ch)) {
      throw new Error('El nombre de archivo contiene caracteres no válidos para Windows.');
    }
  }

  const dotIdx = trimmed.indexOf('.');
  if (dotIdx <= 0 || dotIdx === trimmed.length - 1) {
    throw new Error('El archivo debe incluir una extensión válida.');
  }

  const stem = trimmed.slice(0, dotIdx).toUpperCase();
  if (WINDOWS_RESERVED_NAMES.has(stem)) {
    throw new Error('El nombre de archivo está reservado por Windows.');
  }

  const lastDot = trimmed.lastIndexOf('.');
  const ext = trimmed.slice(lastDot + 1).toLowerCase();
  if (!allowedExtensions.includes(ext)) {
    throw new Error(`Extensión .${ext} no permitida en esta operación.`);
  }

  return trimmed;
}

export function stripBlobSceneSources(scenes: StudioScene[]): StudioScene[] {
  return scenes.map((sc) => ({
    ...sc,
    sources: sc.sources.filter(
      (src) => !(src.kind === 'image' && src.imageUrl?.startsWith('blob:'))
    ),
  }));
}

export function buildProjectPayload(
  overrides: EnvironmentOverrides,
  scenes: StudioScene[],
  fxConfigs: Record<string, ChannelFxConfig>,
  dawProject?: DawProjectSnapshot
): KadroProjectFile {
  const payload: KadroProjectFile = {
    format: 'kadro-studio-project',
    version: 1,
    savedAt: new Date().toISOString(),
    overrides,
    scenes: stripBlobSceneSources(scenes),
    fxConfigs,
  };
  if (dawProject) {
    payload.dawProject = dawProject;
  }
  return payload;
}

export function validateProjectPayload(raw: string): KadroProjectFile {
  if (utf8ByteLength(raw) > MAX_PROJECT_BYTES) {
    throw new Error('El archivo de proyecto excede el límite permitido (10 MB).');
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('El archivo no contiene un JSON válido.');
  }

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error('La estructura del proyecto no es válida.');
  }

  const obj = parsed as Record<string, unknown>;
  if (obj.format !== 'kadro-studio-project' || obj.version !== 1) {
    throw new Error('El archivo no corresponde a un proyecto compatible de Kadro Studio (v1).');
  }

  if (typeof obj.overrides !== 'object' || obj.overrides === null || Array.isArray(obj.overrides)) {
    throw new Error('El proyecto no contiene configuración de perfil válida.');
  }

  if (!Array.isArray(obj.scenes) || obj.scenes.length === 0) {
    throw new Error('El proyecto debe incluir al menos una escena.');
  }

  const validScenes = obj.scenes.every((sc) => {
    if (typeof sc !== 'object' || sc === null) return false;
    const rec = sc as Record<string, unknown>;
    return (
      typeof rec.id === 'string' &&
      typeof rec.name === 'string' &&
      Array.isArray(rec.sources)
    );
  });
  if (!validScenes) {
    throw new Error('Una o más escenas del proyecto están dañadas o incompletas.');
  }

  if (typeof obj.fxConfigs !== 'object' || obj.fxConfigs === null || Array.isArray(obj.fxConfigs)) {
    throw new Error('El proyecto no contiene configuración de efectos válida.');
  }

  if ('streamKey' in obj || 'secretValue' in obj) {
    throw new Error('El proyecto contiene campos de credenciales no permitidos.');
  }

  if (obj.dawProject !== undefined) {
    if (typeof obj.dawProject !== 'object' || obj.dawProject === null || Array.isArray(obj.dawProject)) {
      throw new Error('La sección dawProject del archivo no es válida.');
    }
    const daw = obj.dawProject as Record<string, unknown>;
    if (typeof daw.name !== 'string' || !Array.isArray(daw.tracks)) {
      throw new Error('La sección dawProject está dañada o incompleta.');
    }
    const validTracks = daw.tracks.every((t) => {
      if (typeof t !== 'object' || t === null) return false;
      const tr = t as Record<string, unknown>;
      return (
        typeof tr.id === 'string' &&
        typeof tr.name === 'string' &&
        (tr.kind === 'imported' || tr.kind === 'recorded') &&
        typeof tr.durationSec === 'number' &&
        typeof tr.volume === 'number'
      );
    });
    if (!validTracks) {
      throw new Error('Una o más pistas del proyecto Mini DAW están dañadas.');
    }
  }

  return parsed as KadroProjectFile;
}

export async function getDesktopPaths(): Promise<DesktopPaths | null> {
  if (!isTauriDesktop()) return null;
  const invoke = await getInvoke();
  return invoke<DesktopPaths>('get_desktop_paths');
}

export async function loadDesktopSettings(): Promise<DesktopSettings | null> {
  if (!isTauriDesktop()) return null;
  const invoke = await getInvoke();
  const raw = await invoke<string | null>('load_desktop_settings');
  if (!raw) return null;
  if (utf8ByteLength(raw) > MAX_SETTINGS_BYTES) {
    throw new Error('La configuración de escritorio excede el tamaño máximo permitido (2 MB).');
  }
  const parsed = JSON.parse(raw) as unknown;
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return null;
  }
  const obj = parsed as Partial<DesktopSettings>;
  if (obj.version !== 1) return null;
  return obj as DesktopSettings;
}

export async function saveDesktopSettings(settings: DesktopSettings): Promise<string | null> {
  if (!isTauriDesktop()) return null;
  const jsonPayload = JSON.stringify(settings, null, 2);
  if (utf8ByteLength(jsonPayload) > MAX_SETTINGS_BYTES) {
    throw new Error('La configuración excede el límite permitido (2 MB).');
  }
  const invoke = await getInvoke();
  return invoke<string>('save_desktop_settings', { jsonPayload });
}

export async function ensureDirectory(path: string): Promise<string> {
  if (!isTauriDesktop()) {
    throw new Error('La gestión directa de carpetas solo está disponible en la aplicación de escritorio.');
  }
  const invoke = await getInvoke();
  return invoke<string>('ensure_directory', { path });
}

export async function pickDirectoryDialog(defaultPath?: string): Promise<string | null> {
  if (!isTauriDesktop()) return null;
  const dialog = await getDialog();
  const result = await dialog.open({
    directory: true,
    multiple: false,
    title: 'Seleccionar carpeta de grabaciones — Kadro Studio',
    ...(defaultPath ? { defaultPath } : {}),
  });
  return typeof result === 'string' ? result : null;
}

export async function pickProjectFileDialog(defaultPath?: string): Promise<string | null> {
  if (!isTauriDesktop()) return null;
  const dialog = await getDialog();
  const result = await dialog.open({
    directory: false,
    multiple: false,
    title: 'Abrir proyecto de Kadro Studio',
    filters: [{ name: 'Proyecto Kadro Studio', extensions: ['json'] }],
    ...(defaultPath ? { defaultPath } : {}),
  });
  return typeof result === 'string' ? result : null;
}

export async function saveProjectFileDialog(
  defaultName = 'sesion.kadro.json',
  defaultPath?: string
): Promise<string | null> {
  if (!isTauriDesktop()) return null;
  const safeName = sanitizeFilename(defaultName, PROJECT_EXTENSIONS);
  const dialog = await getDialog();
  const result = await dialog.save({
    title: 'Guardar proyecto de Kadro Studio',
    defaultPath: defaultPath ? `${defaultPath}/${safeName}` : safeName,
    filters: [{ name: 'Proyecto Kadro Studio', extensions: ['json'] }],
  });
  return typeof result === 'string' ? result : null;
}

export async function saveProjectFile(
  path: string,
  project: KadroProjectFile
): Promise<string> {
  const jsonPayload = JSON.stringify(project, null, 2);
  if (utf8ByteLength(jsonPayload) > MAX_PROJECT_BYTES) {
    throw new Error('El proyecto excede el límite permitido (10 MB).');
  }

  if (!isTauriDesktop()) {
    const filename = sanitizeFilename(path || 'sesion.kadro.json', PROJECT_EXTENSIONS);
    triggerBrowserDownload(
      new Blob([jsonPayload], { type: 'application/json;charset=utf-8' }),
      filename
    );
    return filename;
  }

  const invoke = await getInvoke();
  return invoke<string>('save_project_file', { path, jsonPayload });
}

export async function loadProjectFile(path: string): Promise<KadroProjectFile> {
  if (!isTauriDesktop()) {
    throw new Error('La lectura por ruta solo está disponible en la aplicación de escritorio.');
  }
  const invoke = await getInvoke();
  const raw = await invoke<string>('load_project_file', { path });
  return validateProjectPayload(raw);
}

export async function saveExportedFile(
  directory: string | null,
  filename: string,
  bytes: Uint8Array,
  mimeType = 'application/octet-stream'
): Promise<string> {
  const safeName = sanitizeFilename(filename, EXPORT_EXTENSIONS);
  if (bytes.byteLength > MAX_EXPORT_BYTES) {
    throw new Error('El archivo excede el tamaño máximo permitido (250 MB).');
  }

  if (!isTauriDesktop() || !directory) {
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    triggerBrowserDownload(new Blob([copy], { type: mimeType }), safeName);
    return safeName;
  }

  const invoke = await getInvoke();
  return invoke<string>('save_exported_file', {
    directory,
    filename: safeName,
    bytes: Array.from(bytes),
  });
}

export async function listDirectoryFiles(directory: string): Promise<DirectoryFileInfo[]> {
  if (!isTauriDesktop()) return [];
  const invoke = await getInvoke();
  return invoke<DirectoryFileInfo[]>('list_directory_files', { directory });
}

export async function getSecretStorageStatus(): Promise<SecretStorageStatus> {
  if (!isTauriDesktop()) {
    return {
      available: false,
      backend: 'web_not_supported',
      note: 'En modo navegador no hay almacenamiento protegido del sistema. Las claves de transmisión se integrarán con Windows DPAPI en la versión de escritorio.',
    };
  }
  const invoke = await getInvoke();
  return invoke<SecretStorageStatus>('get_secret_storage_status');
}

function triggerBrowserDownload(blob: Blob, filename: string): void {
  if (typeof document === 'undefined' || typeof URL === 'undefined') {
    throw new Error('No hay contexto de navegador disponible para descargar el archivo.');
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
