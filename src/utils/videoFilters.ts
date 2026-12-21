import type {
  SourceKind,
  VideoFilterInstance,
  VideoFilterParamValue,
  VideoFilterType,
} from '../types/studio';

export type VideoFilterCategory = 'blur' | 'stylize' | 'retro' | 'color';

export interface FilterParamOption {
  value: string;
  label: string;
}

export interface FilterParamSchema {
  key: string;
  label: string;
  kind: 'range' | 'select';
  min?: number;
  max?: number;
  step?: number;
  unit?: string;
  options?: FilterParamOption[];
}

export interface VideoFilterDefinition {
  type: VideoFilterType;
  label: string;
  category: VideoFilterCategory;
  description: string;
  costHint: 'low' | 'medium' | 'high';
  defaultParams: Record<string, VideoFilterParamValue>;
  paramsSchema: FilterParamSchema[];
}

export type LutPresetId =
  | 'none'
  | 'cinematic_teal_orange'
  | 'vintage_film'
  | 'cool_night'
  | 'warm_sunset'
  | 'high_contrast_mono'
  | 'custom';

export const LUT_PRESET_LABELS: Record<LutPresetId, string> = {
  none: 'Ninguno (neutro)',
  cinematic_teal_orange: 'Cine Teal & Orange',
  vintage_film: 'Película Vintage',
  cool_night: 'Noche fría',
  warm_sunset: 'Atardecer cálido',
  high_contrast_mono: 'Monocromo alto contraste',
  custom: 'LUT .cube importada',
};

export const VIDEO_FILTER_REGISTRY: Record<VideoFilterType, VideoFilterDefinition> = {
  gaussian_blur: {
    type: 'gaussian_blur',
    label: 'Gaussian Blur',
    category: 'blur',
    description: 'Desenfoque gaussiano separable de 2 pasadas con mezcla por intensidad.',
    costHint: 'medium',
    defaultParams: {
      radius: 4,
      intensity: 100,
    },
    paramsSchema: [
      { key: 'radius', label: 'Radio', kind: 'range', min: 0, max: 24, step: 1, unit: 'px' },
      { key: 'intensity', label: 'Intensidad', kind: 'range', min: 0, max: 100, step: 1, unit: '%' },
    ],
  },
  glow_bloom: {
    type: 'glow_bloom',
    label: 'Glow / Bloom',
    category: 'stylize',
    description: 'Resplandor suave sobre altas luces con buffer reducido y mezcla real.',
    costHint: 'medium',
    defaultParams: {
      threshold: 65,
      intensity: 80,
      radius: 8,
      blend: 'screen',
    },
    paramsSchema: [
      { key: 'threshold', label: 'Umbral', kind: 'range', min: 0, max: 100, step: 1, unit: '%' },
      { key: 'intensity', label: 'Intensidad', kind: 'range', min: 0, max: 200, step: 2, unit: '%' },
      { key: 'radius', label: 'Radio', kind: 'range', min: 1, max: 24, step: 1, unit: 'px' },
      {
        key: 'blend',
        label: 'Mezcla',
        kind: 'select',
        options: [
          { value: 'screen', label: 'Trama (Screen)' },
          { value: 'add', label: 'Aditivo (Add)' },
        ],
      },
    ],
  },
  vhs: {
    type: 'vhs',
    label: 'VHS',
    category: 'retro',
    description: 'Simulación de cinta analógica con ruido, tracking, distorsión horizontal y desgaste.',
    costHint: 'medium',
    defaultParams: {
      noise: 30,
      tracking: 35,
      distortion: 25,
      jitter: 40,
      wear: 35,
    },
    paramsSchema: [
      { key: 'noise', label: 'Ruido de cinta', kind: 'range', min: 0, max: 100, step: 1, unit: '%' },
      { key: 'tracking', label: 'Tracking', kind: 'range', min: 0, max: 100, step: 1, unit: '%' },
      { key: 'distortion', label: 'Distorsión horizontal', kind: 'range', min: 0, max: 100, step: 1, unit: '%' },
      { key: 'jitter', label: 'Fluctuación temporal', kind: 'range', min: 0, max: 100, step: 1, unit: '%' },
      { key: 'wear', label: 'Desgaste', kind: 'range', min: 0, max: 100, step: 1, unit: '%' },
    ],
  },
  crt: {
    type: 'crt',
    label: 'CRT',
    category: 'retro',
    description: 'Monitor de tubo con scanlines, curvatura opcional, máscara RGB y aberración.',
    costHint: 'high',
    defaultParams: {
      scanlines: 45,
      curvature: 20,
      phosphorMask: 35,
      aberration: 20,
    },
    paramsSchema: [
      { key: 'scanlines', label: 'Scanlines', kind: 'range', min: 0, max: 100, step: 1, unit: '%' },
      { key: 'curvature', label: 'Curvatura', kind: 'range', min: 0, max: 100, step: 1, unit: '%' },
      { key: 'phosphorMask', label: 'Máscara de fósforo', kind: 'range', min: 0, max: 100, step: 1, unit: '%' },
      { key: 'aberration', label: 'Aberración cromática', kind: 'range', min: 0, max: 100, step: 1, unit: '%' },
    ],
  },
  film_grain: {
    type: 'film_grain',
    label: 'Film Grain',
    category: 'stylize',
    description: 'Grano fílmico determinista con tamaño de partícula y distribución en medios tonos.',
    costHint: 'low',
    defaultParams: {
      intensity: 28,
      size: 1,
      distribution: 'midtones',
      temporal: 60,
    },
    paramsSchema: [
      { key: 'intensity', label: 'Intensidad', kind: 'range', min: 0, max: 100, step: 1, unit: '%' },
      { key: 'size', label: 'Tamaño', kind: 'range', min: 1, max: 4, step: 1, unit: 'px' },
      {
        key: 'distribution',
        label: 'Distribución',
        kind: 'select',
        options: [
          { value: 'midtones', label: 'Medios tonos' },
          { value: 'uniform', label: 'Uniforme' },
        ],
      },
      { key: 'temporal', label: 'Variación temporal', kind: 'range', min: 0, max: 100, step: 1, unit: '%' },
    ],
  },
  chromatic_aberration: {
    type: 'chromatic_aberration',
    label: 'Chromatic Aberration',
    category: 'stylize',
    description: 'Separación real de canales R/B con desplazamiento horizontal y vertical.',
    costHint: 'low',
    defaultParams: {
      separation: 60,
      offsetX: 4,
      offsetY: 0,
    },
    paramsSchema: [
      { key: 'separation', label: 'Separación RGB', kind: 'range', min: 0, max: 100, step: 1, unit: '%' },
      { key: 'offsetX', label: 'Desplazamiento horizontal', kind: 'range', min: -20, max: 20, step: 1, unit: 'px' },
      { key: 'offsetY', label: 'Desplazamiento vertical', kind: 'range', min: -20, max: 20, step: 1, unit: 'px' },
    ],
  },
  glitch: {
    type: 'glitch',
    label: 'Glitch',
    category: 'stylize',
    description: 'Desplazamiento por franjas, bloques digitales e interferencias por ráfagas.',
    costHint: 'low',
    defaultParams: {
      shift: 40,
      blocks: 35,
      interference: 30,
      frequency: 45,
      intensity: 65,
    },
    paramsSchema: [
      { key: 'shift', label: 'Desplazamiento de imagen', kind: 'range', min: 0, max: 100, step: 1, unit: '%' },
      { key: 'blocks', label: 'Bloques digitales', kind: 'range', min: 0, max: 100, step: 1, unit: '%' },
      { key: 'interference', label: 'Interferencias', kind: 'range', min: 0, max: 100, step: 1, unit: '%' },
      { key: 'frequency', label: 'Frecuencia', kind: 'range', min: 0, max: 100, step: 1, unit: '%' },
      { key: 'intensity', label: 'Intensidad', kind: 'range', min: 0, max: 100, step: 1, unit: '%' },
    ],
  },
  lut_grading: {
    type: 'lut_grading',
    label: 'LUT / Color Grading',
    category: 'color',
    description: 'Etalonaje mediante LUT 3D (presets integrados o archivos .cube importados).',
    costHint: 'low',
    defaultParams: {
      preset: 'cinematic_teal_orange',
      intensity: 75,
      lutName: '',
      lutSize: 0,
      lutDataB64: '',
    },
    paramsSchema: [
      {
        key: 'preset',
        label: 'Preset de color',
        kind: 'select',
        options: (Object.keys(LUT_PRESET_LABELS) as LutPresetId[]).map((k) => ({
          value: k,
          label: LUT_PRESET_LABELS[k],
        })),
      },
      { key: 'intensity', label: 'Intensidad', kind: 'range', min: 0, max: 100, step: 1, unit: '%' },
    ],
  },
};

export const VIDEO_FILTER_LIST: VideoFilterDefinition[] = Object.values(VIDEO_FILTER_REGISTRY);

export const MAX_CUBE_FILE_BYTES = 6 * 1024 * 1024;
/**
 * Coherent upper bound for .cube input size relative to MAX_CUBE_FILE_BYTES (6 MB):
 * - 33³ = 35,937 entries (~0.9–1.5 MB typical), safely inside 6 MB.
 * - 65³ = 274,625 entries (~7.1–8.8 MB typical), exceeds 6 MB and is rejected coherently.
 * Accepted LUTs > 17³ are downsampled once on import to 17³ for compact storage on 6 GB RAM PCs.
 */
export const MAX_SUPPORTED_CUBE_SIZE = 33;
export const MAX_STORED_LUT_SIZE = 17;
export const MAX_STORED_LUT_B64_CHARS =
  Math.ceil((MAX_STORED_LUT_SIZE * MAX_STORED_LUT_SIZE * MAX_STORED_LUT_SIZE * 3) / 3) * 4;

const STRICT_BASE64_RE = /^[A-Za-z0-9+/]*={0,2}$/;

export type StoredLutValidationResult =
  | { ok: true; size: number; data: Uint8Array; dataB64: string }
  | { ok: false; reason: string };

export function validateStoredLutData(
  rawSize: unknown,
  rawDataB64: unknown
): StoredLutValidationResult {
  if (typeof rawSize !== 'number' || !Number.isFinite(rawSize) || !Number.isInteger(rawSize)) {
    return {
      ok: false,
      reason: 'tamaño lutSize ausente o no entero (debe ser un entero entre 2 y 17).',
    };
  }
  if (rawSize < 2 || rawSize > MAX_STORED_LUT_SIZE) {
    return {
      ok: false,
      reason: `tamaño lutSize (${rawSize}) fuera de rango permitido (2–${MAX_STORED_LUT_SIZE}); compactá o reimportá el archivo .cube.`,
    };
  }
  if (typeof rawDataB64 !== 'string' || rawDataB64.length === 0) {
    return {
      ok: false,
      reason: 'datos lutDataB64 vacíos o ausentes.',
    };
  }
  if (rawDataB64.length > MAX_STORED_LUT_B64_CHARS) {
    return {
      ok: false,
      reason: `datos lutDataB64 exceden el máximo permitido (${MAX_STORED_LUT_B64_CHARS} caracteres para ${MAX_STORED_LUT_SIZE}³).`,
    };
  }
  if (rawDataB64.length % 4 !== 0 || !STRICT_BASE64_RE.test(rawDataB64)) {
    return {
      ok: false,
      reason: 'codificación base64 corrupta o inválida en lutDataB64.',
    };
  }

  const expectedBytes = rawSize * rawSize * rawSize * 3;
  const expectedB64Len = Math.ceil(expectedBytes / 3) * 4;
  if (rawDataB64.length !== expectedB64Len) {
    return {
      ok: false,
      reason: `longitud base64 incompatible para LUT ${rawSize}³ (esperados ${expectedB64Len} caracteres, recibidos ${rawDataB64.length}).`,
    };
  }

  const cached = lutB64Cache.get(rawDataB64);
  if (cached) {
    if (cached.length === expectedBytes) {
      return { ok: true, size: rawSize, data: cached, dataB64: rawDataB64 };
    }
    lutB64Cache.delete(rawDataB64);
  }

  const decoded = base64ToUint8(rawDataB64);
  if (!decoded) {
    return {
      ok: false,
      reason: 'no se pudo decodificar lutDataB64.',
    };
  }
  if (decoded.length !== expectedBytes) {
    return {
      ok: false,
      reason: `datos RGB truncados o inconsistentes para LUT ${rawSize}³ (esperados ${expectedBytes} bytes, decodificados ${decoded.length}).`,
    };
  }

  if (lutB64Cache.size > 16) lutB64Cache.clear();
  lutB64Cache.set(rawDataB64, decoded);
  return { ok: true, size: rawSize, data: decoded, dataB64: rawDataB64 };
}

let idCounter = 0;

function nextFilterId(type: VideoFilterType): string {
  idCounter += 1;
  return `flt-${type}-${Date.now().toString(36)}-${idCounter}`;
}

function clamp(n: number, min: number, max: number): number {
  if (!Number.isFinite(n)) return min;
  return Math.max(min, Math.min(max, n));
}

export function isValidFilterType(type: unknown): type is VideoFilterType {
  return typeof type === 'string' && type in VIDEO_FILTER_REGISTRY;
}

export function validateFilterParamsWithReport(
  type: VideoFilterType,
  raw?: Record<string, VideoFilterParamValue>
): { params: Record<string, VideoFilterParamValue>; warnings: string[] } {
  const def = VIDEO_FILTER_REGISTRY[type];
  const out: Record<string, VideoFilterParamValue> = { ...def.defaultParams };
  const warnings: string[] = [];
  if (!raw || typeof raw !== 'object') return { params: out, warnings };

  for (const field of def.paramsSchema) {
    const val = raw[field.key];
    if (field.kind === 'range') {
      const num = typeof val === 'number' ? val : Number(val);
      if (Number.isFinite(num)) {
        out[field.key] = clamp(num, field.min ?? 0, field.max ?? 100);
      }
    } else if (field.kind === 'select' && field.options) {
      if (typeof val === 'string' && field.options.some((o) => o.value === val)) {
        out[field.key] = val;
      }
    }
  }

  // Extra persisted metadata for custom .cube LUT
  if (type === 'lut_grading') {
    const rawName = typeof raw.lutName === 'string' ? raw.lutName.trim().slice(0, 80) : '';
    const hasCustomAttempt =
      raw.preset === 'custom' ||
      rawName.length > 0 ||
      (typeof raw.lutDataB64 === 'string' && raw.lutDataB64.length > 0) ||
      (typeof raw.lutSize === 'number' && raw.lutSize !== 0) ||
      (raw.lutSize !== undefined && raw.lutSize !== 0);

    if (hasCustomAttempt) {
      const check = validateStoredLutData(raw.lutSize, raw.lutDataB64);
      if (check.ok) {
        out.lutName = rawName;
        out.lutSize = check.size;
        out.lutDataB64 = check.dataB64;
      } else {
        out.lutName = '';
        out.lutSize = 0;
        out.lutDataB64 = '';
        if (out.preset === 'custom') {
          out.preset = 'none';
        }
        const label = rawName ? `"${rawName}"` : 'sin nombre';
        warnings.push(
          `LUT personalizada ${label} inválida y restablecida a "Ninguno (neutro)": ${check.reason} Volvé a importarla o descartala.`
        );
      }
    } else {
      out.lutName = '';
      out.lutSize = 0;
      out.lutDataB64 = '';
    }
  }

  return { params: out, warnings };
}

export function validateFilterParams(
  type: VideoFilterType,
  raw?: Record<string, VideoFilterParamValue>
): Record<string, VideoFilterParamValue> {
  return validateFilterParamsWithReport(type, raw).params;
}

export function createFilterInstance(
  type: VideoFilterType,
  overrides?: Partial<Pick<VideoFilterInstance, 'id' | 'name' | 'enabled' | 'params'>>
): VideoFilterInstance {
  const def = VIDEO_FILTER_REGISTRY[type];
  return {
    id: overrides?.id && typeof overrides.id === 'string' ? overrides.id : nextFilterId(type),
    type,
    name: overrides?.name?.trim() || def.label,
    enabled: overrides?.enabled !== undefined ? Boolean(overrides.enabled) : true,
    params: validateFilterParams(type, overrides?.params),
  };
}

export function duplicateFilterInstance(
  chain: VideoFilterInstance[],
  id: string
): VideoFilterInstance[] {
  const idx = chain.findIndex((f) => f.id === id);
  if (idx === -1) return chain;
  const orig = chain[idx];
  const copy = createFilterInstance(orig.type, {
    name: `${orig.name} (copia)`,
    enabled: orig.enabled,
    params: { ...orig.params },
  });
  const next = [...chain];
  next.splice(idx + 1, 0, copy);
  return next;
}

export function removeFilterInstance(
  chain: VideoFilterInstance[],
  id: string
): VideoFilterInstance[] {
  return chain.filter((f) => f.id !== id);
}

export function toggleFilterEnabled(
  chain: VideoFilterInstance[],
  id: string
): VideoFilterInstance[] {
  return chain.map((f) => (f.id === id ? { ...f, enabled: !f.enabled } : f));
}

export function moveFilterInstance(
  chain: VideoFilterInstance[],
  id: string,
  delta: -1 | 1
): VideoFilterInstance[] {
  const idx = chain.findIndex((f) => f.id === id);
  if (idx === -1) return chain;
  const target = idx + delta;
  if (target < 0 || target >= chain.length) return chain;
  const next = [...chain];
  const [item] = next.splice(idx, 1);
  next.splice(target, 0, item);
  return next;
}

export function resetFilterInstance(
  chain: VideoFilterInstance[],
  id: string
): VideoFilterInstance[] {
  return chain.map((f) => {
    if (f.id !== id) return f;
    const def = VIDEO_FILTER_REGISTRY[f.type];
    return {
      ...f,
      params: { ...def.defaultParams },
    };
  });
}

export function updateFilterParams(
  chain: VideoFilterInstance[],
  id: string,
  patch: Record<string, VideoFilterParamValue>
): VideoFilterInstance[] {
  return chain.map((f) => {
    if (f.id !== id) return f;
    return {
      ...f,
      params: validateFilterParams(f.type, { ...f.params, ...patch }),
    };
  });
}

export interface NormalizeFilterChainReport {
  filters: VideoFilterInstance[];
  warnings: string[];
}

export function normalizeFilterChainWithReport(raw: unknown): NormalizeFilterChainReport {
  if (!Array.isArray(raw)) return { filters: [], warnings: [] };
  const seenIds = new Set<string>();
  const out: VideoFilterInstance[] = [];
  const warnings: string[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Partial<VideoFilterInstance>;
    if (!isValidFilterType(rec.type)) continue;
    let id = typeof rec.id === 'string' && rec.id.trim() ? rec.id.trim() : nextFilterId(rec.type);
    if (seenIds.has(id)) id = nextFilterId(rec.type);
    seenIds.add(id);
    const validated = validateFilterParamsWithReport(
      rec.type,
      rec.params && typeof rec.params === 'object' ? rec.params : undefined
    );
    if (validated.warnings.length > 0) {
      warnings.push(...validated.warnings);
    }
    out.push({
      id,
      type: rec.type,
      name:
        typeof rec.name === 'string' && rec.name.trim()
          ? rec.name.trim()
          : VIDEO_FILTER_REGISTRY[rec.type].label,
      enabled: rec.enabled !== false,
      params: validated.params,
    });
  }
  return { filters: out, warnings };
}

export function normalizeFilterChain(raw: unknown): VideoFilterInstance[] {
  return normalizeFilterChainWithReport(raw).filters;
}

export function hasActiveFilters(chain?: VideoFilterInstance[]): boolean {
  if (!chain || chain.length === 0) return false;
  for (let i = 0; i < chain.length; i += 1) {
    if (chain[i].enabled) return true;
  }
  return false;
}

/** Determines whether a source is ready to drive a temporal filter rAF loop. */
export function sourceCanAnimateTemporalFilters(
  kind: SourceKind,
  hasScreenStream: boolean,
  hasCameraStream: boolean,
  isImageLoaded: boolean
): boolean {
  if (kind === 'image') return isImageLoaded;
  if (kind === 'screen') return hasScreenStream;
  if (kind === 'camera') return hasCameraStream;
  return false;
}

/** Fast deterministic xorshift32 PRNG (no Math.random allocations). */
function hashSeed(n: number): number {
  let x = (n | 0) || 0x6d2b79f5;
  x ^= x << 13;
  x ^= x >>> 17;
  x ^= x << 5;
  return x >>> 0;
}

function nextRand(state: { s: number }): number {
  let x = state.s | 0;
  x ^= x << 13;
  x ^= x >>> 17;
  x ^= x << 5;
  state.s = x >>> 0;
  return state.s / 4294967296;
}

// ============================================================================
// 3D LUT (.cube) parser, validator, downsampler & preset cache
// ============================================================================

export interface ParsedCubeLut {
  title: string;
  size: number;        // 2..MAX_STORED_LUT_SIZE
  originalSize: number;
  data: Uint8Array;    // length = size^3 * 3 (0..255 RGB)
  dataB64: string;
}

const lutB64Cache = new Map<string, Uint8Array>();
const presetLutCache = new Map<LutPresetId, Uint8Array>();

function uint8ToBase64(bytes: Uint8Array): string {
  if (typeof btoa === 'function') {
    let bin = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
    }
    return btoa(bin);
  }
  return Buffer.from(bytes).toString('base64');
}

function base64ToUint8(b64: string): Uint8Array | null {
  try {
    if (typeof atob === 'function') {
      const bin = atob(b64);
      const out = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i += 1) {
        out[i] = bin.charCodeAt(i);
      }
      return out;
    }
    const buf = Buffer.from(b64, 'base64');
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength).slice();
  } catch {
    return null;
  }
}

function sampleCubeTrilinear(
  lut: ArrayLike<number>,
  size: number,
  rNorm: number,
  gNorm: number,
  bNorm: number,
  scale: number
): [number, number, number] {
  const maxIdx = size - 1;
  const rx = clamp(rNorm, 0, 1) * maxIdx;
  const gx = clamp(gNorm, 0, 1) * maxIdx;
  const bx = clamp(bNorm, 0, 1) * maxIdx;

  const r0 = Math.floor(rx);
  const g0 = Math.floor(gx);
  const b0 = Math.floor(bx);
  const r1 = r0 < maxIdx ? r0 + 1 : maxIdx;
  const g1 = g0 < maxIdx ? g0 + 1 : maxIdx;
  const b1 = b0 < maxIdx ? b0 + 1 : maxIdx;

  const dr = rx - r0;
  const dg = gx - g0;
  const db = bx - b0;

  const strideG = size;
  const strideB = size * size;

  const i000 = (b0 * strideB + g0 * strideG + r0) * 3;
  const i100 = (b0 * strideB + g0 * strideG + r1) * 3;
  const i010 = (b0 * strideB + g1 * strideG + r0) * 3;
  const i110 = (b0 * strideB + g1 * strideG + r1) * 3;
  const i001 = (b1 * strideB + g0 * strideG + r0) * 3;
  const i101 = (b1 * strideB + g0 * strideG + r1) * 3;
  const i011 = (b1 * strideB + g1 * strideG + r0) * 3;
  const i111 = (b1 * strideB + g1 * strideG + r1) * 3;

  const c00r = lut[i000] + (lut[i100] - lut[i000]) * dr;
  const c01r = lut[i001] + (lut[i101] - lut[i001]) * dr;
  const c10r = lut[i010] + (lut[i110] - lut[i010]) * dr;
  const c11r = lut[i011] + (lut[i111] - lut[i011]) * dr;
  const cr = (c00r + (c10r - c00r) * dg) * (1 - db) + (c01r + (c11r - c01r) * dg) * db;

  const c00g = lut[i000 + 1] + (lut[i100 + 1] - lut[i000 + 1]) * dr;
  const c01g = lut[i001 + 1] + (lut[i101 + 1] - lut[i001 + 1]) * dr;
  const c10g = lut[i010 + 1] + (lut[i110 + 1] - lut[i010 + 1]) * dr;
  const c11g = lut[i011 + 1] + (lut[i111 + 1] - lut[i011 + 1]) * dr;
  const cg = (c00g + (c10g - c00g) * dg) * (1 - db) + (c01g + (c11g - c01g) * dg) * db;

  const c00b = lut[i000 + 2] + (lut[i100 + 2] - lut[i000 + 2]) * dr;
  const c01b = lut[i001 + 2] + (lut[i101 + 2] - lut[i001 + 2]) * dr;
  const c10b = lut[i010 + 2] + (lut[i110 + 2] - lut[i010 + 2]) * dr;
  const c11b = lut[i011 + 2] + (lut[i111 + 2] - lut[i011 + 2]) * dr;
  const cb = (c00b + (c10b - c00b) * dg) * (1 - db) + (c01b + (c11b - c01b) * dg) * db;

  return [cr * scale, cg * scale, cb * scale];
}

export function parseCubeLut(rawText: string, fallbackName = 'LUT personalizada'): ParsedCubeLut {
  if (!rawText || typeof rawText !== 'string') {
    throw new Error('El archivo .cube está vacío.');
  }
  if (rawText.length > MAX_CUBE_FILE_BYTES) {
    throw new Error('El archivo .cube excede el límite permitido (6 MB).');
  }

  let title = fallbackName.replace(/\.cube$/i, '').slice(0, 80);
  let size = 0;
  let domainMin: [number, number, number] = [0, 0, 0];
  let domainMax: [number, number, number] = [1, 1, 1];
  const entries: number[] = [];

  const lines = rawText.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].trim();
    if (!line || line.startsWith('#')) continue;

    if (line.startsWith('TITLE')) {
      const m = line.match(/^TITLE\s+"?([^"]+)"?/i);
      if (m && m[1].trim()) title = m[1].trim().slice(0, 80);
      continue;
    }
    if (line.startsWith('LUT_1D_SIZE')) {
      throw new Error('Solo se admiten LUTs 3D en formato .cube (se detectó LUT_1D_SIZE).');
    }
    if (line.startsWith('LUT_3D_SIZE')) {
      const parts = line.split(/\s+/);
      const n = Number(parts[1]);
      if (!Number.isInteger(n) || n < 2 || n > MAX_SUPPORTED_CUBE_SIZE) {
        throw new Error(
          `Tamaño LUT_3D_SIZE inválido o no admitido (${parts[1] ?? ''}). Se admite entre 2 y ${MAX_SUPPORTED_CUBE_SIZE} (coherente con el límite de 6 MB y 6 GB RAM; exportá en 33³ o 17³).`
        );
      }
      size = n;
      continue;
    }
    if (line.startsWith('DOMAIN_MIN')) {
      const parts = line.split(/\s+/).slice(1).map(Number);
      if (parts.length !== 3 || parts.some((v) => !Number.isFinite(v))) {
        throw new Error(`DOMAIN_MIN inválido en la línea ${i + 1}.`);
      }
      domainMin = [parts[0], parts[1], parts[2]];
      continue;
    }
    if (line.startsWith('DOMAIN_MAX')) {
      const parts = line.split(/\s+/).slice(1).map(Number);
      if (parts.length !== 3 || parts.some((v) => !Number.isFinite(v))) {
        throw new Error(`DOMAIN_MAX inválido en la línea ${i + 1}.`);
      }
      domainMax = [parts[0], parts[1], parts[2]];
      continue;
    }
    if (line.startsWith('LUT_3D_INPUT_RANGE')) continue;

    const nums = line.split(/\s+/);
    if (nums.length !== 3) {
      throw new Error(`Formato de entrada RGB inválido en la línea ${i + 1}.`);
    }
    const r = Number(nums[0]);
    const g = Number(nums[1]);
    const b = Number(nums[2]);
    if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b)) {
      throw new Error(`Valores RGB no numéricos en la línea ${i + 1}.`);
    }
    entries.push(r, g, b);
  }

  if (size < 2) {
    throw new Error('Falta la directiva LUT_3D_SIZE válida en el archivo .cube.');
  }
  if (domainMax[0] <= domainMin[0] || domainMax[1] <= domainMin[1] || domainMax[2] <= domainMin[2]) {
    throw new Error('El rango DOMAIN_MIN / DOMAIN_MAX no es válido.');
  }

  const expected = size * size * size * 3;
  if (entries.length !== expected) {
    throw new Error(
      `Cantidad de datos incorrecta: se esperaban ${expected / 3} entradas RGB para ${size}³ y se encontraron ${entries.length / 3}.`
    );
  }

  const source = new Float32Array(expected);
  const invR = 1 / (domainMax[0] - domainMin[0]);
  const invG = 1 / (domainMax[1] - domainMin[1]);
  const invB = 1 / (domainMax[2] - domainMin[2]);
  for (let i = 0; i < expected; i += 3) {
    source[i] = clamp((entries[i] - domainMin[0]) * invR, 0, 1);
    source[i + 1] = clamp((entries[i + 1] - domainMin[1]) * invG, 0, 1);
    source[i + 2] = clamp((entries[i + 2] - domainMin[2]) * invB, 0, 1);
  }

  // Downsample > 17³ once at import time so persistence & RAM stay compact on 6 GB PCs
  const storedSize = Math.min(size, MAX_STORED_LUT_SIZE);
  const compact = new Uint8Array(storedSize * storedSize * storedSize * 3);
  if (storedSize === size) {
    for (let i = 0; i < expected; i += 1) {
      compact[i] = Math.round(source[i] * 255);
    }
  } else {
    let ptr = 0;
    const denom = storedSize - 1;
    for (let bi = 0; bi < storedSize; bi += 1) {
      const bN = bi / denom;
      for (let gi = 0; gi < storedSize; gi += 1) {
        const gN = gi / denom;
        for (let ri = 0; ri < storedSize; ri += 1) {
          const rN = ri / denom;
          const [sr, sg, sb] = sampleCubeTrilinear(source, size, rN, gN, bN, 255);
          compact[ptr++] = clamp(Math.round(sr), 0, 255);
          compact[ptr++] = clamp(Math.round(sg), 0, 255);
          compact[ptr++] = clamp(Math.round(sb), 0, 255);
        }
      }
    }
  }

  const dataB64 = uint8ToBase64(compact);
  lutB64Cache.set(dataB64, compact);
  return {
    title,
    size: storedSize,
    originalSize: size,
    data: compact,
    dataB64,
  };
}

const PRESET_LUT_SIZE = 9;

function buildPresetLut(preset: LutPresetId): Uint8Array {
  const existing = presetLutCache.get(preset);
  if (existing) return existing;

  const size = PRESET_LUT_SIZE;
  const out = new Uint8Array(size * size * size * 3);
  const denom = size - 1;
  let ptr = 0;

  for (let bi = 0; bi < size; bi += 1) {
    const b0 = bi / denom;
    for (let gi = 0; gi < size; gi += 1) {
      const g0 = gi / denom;
      for (let ri = 0; ri < size; ri += 1) {
        const r0 = ri / denom;
        let r = r0;
        let g = g0;
        let b = b0;
        const lum = 0.299 * r0 + 0.587 * g0 + 0.114 * b0;

        if (preset === 'cinematic_teal_orange') {
          const shadow = Math.max(0, 1 - lum * 1.6);
          const highlight = Math.max(0, (lum - 0.35) * 1.5);
          r = r0 + highlight * 0.11 - shadow * 0.06;
          g = g0 + highlight * 0.02 + shadow * 0.02;
          b = b0 + shadow * 0.12 - highlight * 0.07;
          // Gentle S-curve contrast
          r = 0.5 + (r - 0.5) * 1.12;
          g = 0.5 + (g - 0.5) * 1.1;
          b = 0.5 + (b - 0.5) * 1.08;
        } else if (preset === 'vintage_film') {
          r = 0.05 + r0 * 0.94 + 0.03;
          g = 0.04 + g0 * 0.9;
          b = 0.07 + b0 * 0.78;
          r = lum + (r - lum) * 0.85;
          g = lum + (g - lum) * 0.85;
          b = lum + (b - lum) * 0.85;
        } else if (preset === 'cool_night') {
          r = r0 * 0.82;
          g = g0 * 0.94;
          b = Math.min(1, b0 * 1.14 + 0.04);
          r = 0.5 + (r - 0.5) * 1.15;
          g = 0.5 + (g - 0.5) * 1.12;
          b = 0.5 + (b - 0.5) * 1.1;
        } else if (preset === 'warm_sunset') {
          r = Math.min(1, r0 * 1.12 + 0.04);
          g = g0 * 0.99 + 0.01;
          b = b0 * 0.78;
        } else if (preset === 'high_contrast_mono') {
          const c = clamp(0.5 + (lum - 0.5) * 1.42, 0, 1);
          r = c;
          g = c;
          b = c;
        }

        out[ptr++] = clamp(Math.round(r * 255), 0, 255);
        out[ptr++] = clamp(Math.round(g * 255), 0, 255);
        out[ptr++] = clamp(Math.round(b * 255), 0, 255);
      }
    }
  }

  presetLutCache.set(preset, out);
  return out;
}

function resolveLutForFilter(params: Record<string, VideoFilterParamValue>): {
  data: Uint8Array;
  size: number;
} | null {
  const preset = String(params.preset || 'none') as LutPresetId;
  if (preset === 'none') return null;

  if (preset === 'custom') {
    const check = validateStoredLutData(params.lutSize, params.lutDataB64);
    if (!check.ok) return null;
    return { data: check.data, size: check.size };
  }

  return { data: buildPresetLut(preset), size: PRESET_LUT_SIZE };
}

export function clearLutCaches(): void {
  lutB64Cache.clear();
  presetLutCache.clear();
}

// ============================================================================
// Reusable per-source pixel scratch buffers (zero per-frame allocations)
// ============================================================================

export interface FilterScratchBuffers {
  width: number;
  height: number;
  copyBuf: Uint8ClampedArray;
  tempBuf: Uint8ClampedArray;
  bloomW: number;
  bloomH: number;
  bloomA: Float32Array;
  bloomB: Float32Array;
}

export function ensureScratchBuffers(
  existing: FilterScratchBuffers | null,
  width: number,
  height: number
): FilterScratchBuffers {
  const pixelLen = width * height * 4;
  const bloomW = Math.max(8, width >> 2);
  const bloomH = Math.max(8, height >> 2);
  const bloomLen = bloomW * bloomH * 3;

  if (
    existing &&
    existing.width === width &&
    existing.height === height &&
    existing.copyBuf.length === pixelLen &&
    existing.bloomA.length === bloomLen
  ) {
    return existing;
  }

  return {
    width,
    height,
    copyBuf: new Uint8ClampedArray(pixelLen),
    tempBuf: new Uint8ClampedArray(pixelLen),
    bloomW,
    bloomH,
    bloomA: new Float32Array(bloomLen),
    bloomB: new Float32Array(bloomLen),
  };
}

/** Fast separable box blur on RGBA buffer (1 horizontal+vertical pass; applyGaussianBlur runs 2 passes). */
function applyBoxBlurRGBA(
  src: Uint8ClampedArray,
  dst: Uint8ClampedArray,
  w: number,
  h: number,
  radius: number
): void {
  const r = Math.max(1, Math.min(24, Math.round(radius)));
  const inv = 1 / (r * 2 + 1);

  // Horizontal pass src -> dst
  for (let y = 0; y < h; y += 1) {
    const rowOff = y * w * 4;
    let sumR = 0;
    let sumG = 0;
    let sumB = 0;
    let sumA = 0;
    for (let k = -r; k <= r; k += 1) {
      const cx = k < 0 ? 0 : k >= w ? w - 1 : k;
      const idx = rowOff + cx * 4;
      sumR += src[idx];
      sumG += src[idx + 1];
      sumB += src[idx + 2];
      sumA += src[idx + 3];
    }
    for (let x = 0; x < w; x += 1) {
      const outIdx = rowOff + x * 4;
      dst[outIdx] = (sumR * inv) | 0;
      dst[outIdx + 1] = (sumG * inv) | 0;
      dst[outIdx + 2] = (sumB * inv) | 0;
      dst[outIdx + 3] = (sumA * inv) | 0;

      const xOut = x - r;
      const xIn = x + r + 1;
      const iOut = rowOff + (xOut < 0 ? 0 : xOut) * 4;
      const iIn = rowOff + (xIn >= w ? w - 1 : xIn) * 4;
      sumR += src[iIn] - src[iOut];
      sumG += src[iIn + 1] - src[iOut + 1];
      sumB += src[iIn + 2] - src[iOut + 2];
      sumA += src[iIn + 3] - src[iOut + 3];
    }
  }

  // Vertical pass dst -> src
  for (let x = 0; x < w; x += 1) {
    let sumR = 0;
    let sumG = 0;
    let sumB = 0;
    let sumA = 0;
    for (let k = -r; k <= r; k += 1) {
      const cy = k < 0 ? 0 : k >= h ? h - 1 : k;
      const idx = (cy * w + x) * 4;
      sumR += dst[idx];
      sumG += dst[idx + 1];
      sumB += dst[idx + 2];
      sumA += dst[idx + 3];
    }
    for (let y = 0; y < h; y += 1) {
      const outIdx = (y * w + x) * 4;
      src[outIdx] = (sumR * inv) | 0;
      src[outIdx + 1] = (sumG * inv) | 0;
      src[outIdx + 2] = (sumB * inv) | 0;
      src[outIdx + 3] = (sumA * inv) | 0;

      const yOut = y - r;
      const yIn = y + r + 1;
      const iOut = ((yOut < 0 ? 0 : yOut) * w + x) * 4;
      const iIn = ((yIn >= h ? h - 1 : yIn) * w + x) * 4;
      sumR += dst[iIn] - dst[iOut];
      sumG += dst[iIn + 1] - dst[iOut + 1];
      sumB += dst[iIn + 2] - dst[iOut + 2];
      sumA += dst[iIn + 3] - dst[iOut + 3];
    }
  }
}

/** Fast separable blur on quarter-resolution RGB Float32Array for Glow/Bloom. */
function applyBoxBlurRGBFloat(
  src: Float32Array,
  dst: Float32Array,
  w: number,
  h: number,
  radius: number
): void {
  const r = Math.max(1, Math.min(8, Math.round(radius)));
  const inv = 1 / (r * 2 + 1);

  for (let y = 0; y < h; y += 1) {
    const rowOff = y * w * 3;
    let sumR = 0;
    let sumG = 0;
    let sumB = 0;
    for (let k = -r; k <= r; k += 1) {
      const cx = k < 0 ? 0 : k >= w ? w - 1 : k;
      const idx = rowOff + cx * 3;
      sumR += src[idx];
      sumG += src[idx + 1];
      sumB += src[idx + 2];
    }
    for (let x = 0; x < w; x += 1) {
      const outIdx = rowOff + x * 3;
      dst[outIdx] = sumR * inv;
      dst[outIdx + 1] = sumG * inv;
      dst[outIdx + 2] = sumB * inv;

      const xOut = x - r;
      const xIn = x + r + 1;
      const iOut = rowOff + (xOut < 0 ? 0 : xOut) * 3;
      const iIn = rowOff + (xIn >= w ? w - 1 : xIn) * 3;
      sumR += src[iIn] - src[iOut];
      sumG += src[iIn + 1] - src[iOut + 1];
      sumB += src[iIn + 2] - src[iOut + 2];
    }
  }

  for (let x = 0; x < w; x += 1) {
    let sumR = 0;
    let sumG = 0;
    let sumB = 0;
    for (let k = -r; k <= r; k += 1) {
      const cy = k < 0 ? 0 : k >= h ? h - 1 : k;
      const idx = (cy * w + x) * 3;
      sumR += dst[idx];
      sumG += dst[idx + 1];
      sumB += dst[idx + 2];
    }
    for (let y = 0; y < h; y += 1) {
      const outIdx = (y * w + x) * 3;
      src[outIdx] = sumR * inv;
      src[outIdx + 1] = sumG * inv;
      src[outIdx + 2] = sumB * inv;

      const yOut = y - r;
      const yIn = y + r + 1;
      const iOut = ((yOut < 0 ? 0 : yOut) * w + x) * 3;
      const iIn = ((yIn >= h ? h - 1 : yIn) * w + x) * 3;
      sumR += dst[iIn] - dst[iOut];
      sumG += dst[iIn + 1] - dst[iOut + 1];
      sumB += dst[iIn + 2] - dst[iOut + 2];
    }
  }
}

// ============================================================================
// Individual real filter implementations (operate directly on reused buffers)
// ============================================================================

function applyGaussianBlur(
  data: Uint8ClampedArray,
  w: number,
  h: number,
  params: Record<string, VideoFilterParamValue>,
  scratch: FilterScratchBuffers
): boolean {
  const radius = Number(params.radius ?? 0);
  const intensity = Number(params.intensity ?? 0) / 100;
  if (radius <= 0 || intensity <= 0) return false;

  const { copyBuf, tempBuf } = scratch;
  copyBuf.set(data);
  // 2-pass separable box blur (triangular/Gaussian approximation) in O(W*H)
  const passRadius = Math.max(1, Math.round(radius * 0.65));
  applyBoxBlurRGBA(copyBuf, tempBuf, w, h, passRadius);
  applyBoxBlurRGBA(copyBuf, tempBuf, w, h, Math.max(1, passRadius - (radius >= 4 ? 1 : 0)));

  if (intensity >= 0.999) {
    data.set(copyBuf);
  } else {
    const inv = 1 - intensity;
    for (let i = 0; i < data.length; i += 4) {
      data[i] = (data[i] * inv + copyBuf[i] * intensity) | 0;
      data[i + 1] = (data[i + 1] * inv + copyBuf[i + 1] * intensity) | 0;
      data[i + 2] = (data[i + 2] * inv + copyBuf[i + 2] * intensity) | 0;
    }
  }
  return true;
}

function applyGlowBloom(
  data: Uint8ClampedArray,
  w: number,
  h: number,
  params: Record<string, VideoFilterParamValue>,
  scratch: FilterScratchBuffers
): boolean {
  const intensity = Number(params.intensity ?? 0) / 100;
  if (intensity <= 0) return false;

  const threshold = (Number(params.threshold ?? 65) / 100) * 255;
  const softSpan = Math.max(12, 255 - threshold);
  const radius = Math.max(1, Math.round(Number(params.radius ?? 8) * 0.3));
  const isAdd = params.blend === 'add';

  const { bloomW, bloomH, bloomA, bloomB } = scratch;
  const sxStep = w / bloomW;
  const syStep = h / bloomH;

  // Bright-pass extract into quarter-resolution buffer
  for (let by = 0; by < bloomH; by += 1) {
    const sy = Math.min(h - 1, Math.floor((by + 0.5) * syStep));
    for (let bx = 0; bx < bloomW; bx += 1) {
      const sx = Math.min(w - 1, Math.floor((bx + 0.5) * sxStep));
      const pIdx = (sy * w + sx) * 4;
      const r = data[pIdx];
      const g = data[pIdx + 1];
      const b = data[pIdx + 2];
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      const bIdx = (by * bloomW + bx) * 3;
      if (lum > threshold) {
        const gain = Math.min(1, (lum - threshold) / softSpan);
        bloomA[bIdx] = r * gain;
        bloomA[bIdx + 1] = g * gain;
        bloomA[bIdx + 2] = b * gain;
      } else {
        bloomA[bIdx] = 0;
        bloomA[bIdx + 1] = 0;
        bloomA[bIdx + 2] = 0;
      }
    }
  }

  applyBoxBlurRGBFloat(bloomA, bloomB, bloomW, bloomH, radius);
  applyBoxBlurRGBFloat(bloomA, bloomB, bloomW, bloomH, radius);

  // Bilinear upsample + composite back into source buffer
  const scaleX = (bloomW - 1) / Math.max(1, w - 1);
  const scaleY = (bloomH - 1) / Math.max(1, h - 1);
  for (let y = 0; y < h; y += 1) {
    const gy = y * scaleY;
    const y0 = gy | 0;
    const y1 = y0 < bloomH - 1 ? y0 + 1 : bloomH - 1;
    const fy = gy - y0;
    for (let x = 0; x < w; x += 1) {
      const gx = x * scaleX;
      const x0 = gx | 0;
      const x1 = x0 < bloomW - 1 ? x0 + 1 : bloomW - 1;
      const fx = gx - x0;

      const i00 = (y0 * bloomW + x0) * 3;
      const i10 = (y0 * bloomW + x1) * 3;
      const i01 = (y1 * bloomW + x0) * 3;
      const i11 = (y1 * bloomW + x1) * 3;

      const w00 = (1 - fx) * (1 - fy);
      const w10 = fx * (1 - fy);
      const w01 = (1 - fx) * fy;
      const w11 = fx * fy;

      const gr = (bloomA[i00] * w00 + bloomA[i10] * w10 + bloomA[i01] * w01 + bloomA[i11] * w11) * intensity;
      const gg = (bloomA[i00 + 1] * w00 + bloomA[i10 + 1] * w10 + bloomA[i01 + 1] * w01 + bloomA[i11 + 1] * w11) * intensity;
      const gb = (bloomA[i00 + 2] * w00 + bloomA[i10 + 2] * w10 + bloomA[i01 + 2] * w01 + bloomA[i11 + 2] * w11) * intensity;

      const pIdx = (y * w + x) * 4;
      if (isAdd) {
        data[pIdx] = Math.min(255, data[pIdx] + gr);
        data[pIdx + 1] = Math.min(255, data[pIdx + 1] + gg);
        data[pIdx + 2] = Math.min(255, data[pIdx + 2] + gb);
      } else {
        // Screen blend: 1 - (1 - a)(1 - b)
        const br = Math.min(255, gr);
        const bg = Math.min(255, gg);
        const bb = Math.min(255, gb);
        data[pIdx] = (255 - ((255 - data[pIdx]) * (255 - br)) / 255) | 0;
        data[pIdx + 1] = (255 - ((255 - data[pIdx + 1]) * (255 - bg)) / 255) | 0;
        data[pIdx + 2] = (255 - ((255 - data[pIdx + 2]) * (255 - bb)) / 255) | 0;
      }
    }
  }
  return true;
}

function applyVhs(
  data: Uint8ClampedArray,
  w: number,
  h: number,
  params: Record<string, VideoFilterParamValue>,
  scratch: FilterScratchBuffers,
  timeSec: number
): boolean {
  const noise = Number(params.noise ?? 0) / 100;
  const tracking = Number(params.tracking ?? 0) / 100;
  const distortion = Number(params.distortion ?? 0) / 100;
  const jitter = Number(params.jitter ?? 0) / 100;
  const wear = Number(params.wear ?? 0) / 100;
  if (noise <= 0 && tracking <= 0 && distortion <= 0 && wear <= 0) return false;

  const { copyBuf } = scratch;
  copyBuf.set(data);

  const frameTick = jitter > 0 ? Math.floor(timeSec * (4 + jitter * 20)) : 1;
  const rng = { s: hashSeed(frameTick * 7919 + 31) };
  const bandCenter = ((frameTick * 0.07) % 1.2) - 0.1;
  const bandY = bandCenter * h;
  const bandHalf = Math.max(4, h * (0.04 + tracking * 0.08));
  const chromaShift = Math.max(1, Math.round(wear * Math.max(2, w * 0.008)));
  const maxDistortPx = distortion * Math.max(3, w * 0.035);
  const trackDistortPx = tracking * Math.max(4, w * 0.05);

  for (let y = 0; y < h; y += 1) {
    const dyBand = Math.abs(y - bandY);
    const inBand = tracking > 0 && dyBand < bandHalf ? 1 - dyBand / bandHalf : 0;
    const wave = distortion > 0 ? Math.sin(y * 0.14 + frameTick * 0.8) * maxDistortPx : 0;
    const trackShift = inBand > 0 ? (nextRand(rng) * 2 - 1) * trackDistortPx * inBand : 0;
    const rowShift = Math.round(wave + trackShift);
    const snowProb = noise * 0.08 + inBand * noise * 0.28;
    const hasNoiseLine = noise > 0 && nextRand(rng) < snowProb;

    const rowOff = y * w * 4;
    for (let x = 0; x < w; x += 1) {
      let sx = x + rowShift;
      if (sx < 0) sx = 0;
      else if (sx >= w) sx = w - 1;

      const srx = Math.min(w - 1, Math.max(0, sx + chromaShift));
      const sbx = Math.min(w - 1, Math.max(0, sx - chromaShift));

      let r = copyBuf[rowOff + srx * 4];
      let g = copyBuf[rowOff + sx * 4 + 1];
      let b = copyBuf[rowOff + sbx * 4 + 2];

      if (wear > 0) {
        const lum = 0.299 * r + 0.587 * g + 0.114 * b;
        const desat = wear * 0.45;
        r = r * (1 - desat) + lum * desat + wear * 10;
        g = g * (1 - desat) + lum * desat + wear * 4;
        b = b * (1 - desat) + lum * desat - wear * 6;
      }

      if (hasNoiseLine) {
        const speck = (nextRand(rng) - 0.15) * noise * 170;
        r += speck;
        g += speck;
        b += speck;
      } else if (noise > 0) {
        const grain = (nextRand(rng) - 0.5) * noise * 32;
        r += grain;
        g += grain;
        b += grain;
      }

      const outIdx = rowOff + x * 4;
      data[outIdx] = clamp(r, 0, 255);
      data[outIdx + 1] = clamp(g, 0, 255);
      data[outIdx + 2] = clamp(b, 0, 255);
    }
  }
  return true;
}

function applyCrt(
  data: Uint8ClampedArray,
  w: number,
  h: number,
  params: Record<string, VideoFilterParamValue>,
  scratch: FilterScratchBuffers
): boolean {
  const scanlines = Number(params.scanlines ?? 0) / 100;
  const curvature = Number(params.curvature ?? 0) / 100;
  const phosphorMask = Number(params.phosphorMask ?? 0) / 100;
  const aberration = Number(params.aberration ?? 0) / 100;
  if (scanlines <= 0 && curvature <= 0 && phosphorMask <= 0 && aberration <= 0) {
    return false;
  }

  const { copyBuf } = scratch;
  copyBuf.set(data);
  const halfW = w * 0.5;
  const halfH = h * 0.5;
  const k = curvature * 0.28;
  const abPx = aberration * Math.max(1.5, w * 0.008);

  for (let y = 0; y < h; y += 1) {
    const ny = (y - halfH) / halfH;
    const ny2 = ny * ny;
    const scanFactor = scanlines > 0 ? 1 - scanlines * 0.42 * (y & 1) : 1;
    const rowOff = y * w * 4;

    for (let x = 0; x < w; x += 1) {
      let sx: number;
      let sy: number;
      let edgeFade = 1;

      if (curvature > 0) {
        const nx = (x - halfW) / halfW;
        const r2 = nx * nx + ny2;
        const warp = 1 + k * r2;
        const ux = nx * warp;
        const uy = ny * warp;
        if (ux < -1 || ux > 1 || uy < -1 || uy > 1) {
          const outIdx = rowOff + x * 4;
          data[outIdx] = 0;
          data[outIdx + 1] = 0;
          data[outIdx + 2] = 0;
          continue;
        }
        const edgeDist = Math.max(Math.abs(ux), Math.abs(uy));
        if (edgeDist > 0.92) {
          edgeFade = clamp((1 - edgeDist) / 0.08, 0, 1);
        }
        sx = (ux * 0.5 + 0.5) * (w - 1);
        sy = (uy * 0.5 + 0.5) * (h - 1);
      } else {
        sx = x;
        sy = y;
      }

      const ix = sx | 0;
      const iy = sy | 0;
      const baseRow = iy * w * 4;

      let r: number;
      let g: number;
      let b: number;

      if (aberration > 0) {
        const rx = Math.min(w - 1, Math.max(0, Math.round(sx + abPx)));
        const bx = Math.min(w - 1, Math.max(0, Math.round(sx - abPx)));
        r = copyBuf[baseRow + rx * 4];
        g = copyBuf[baseRow + ix * 4 + 1];
        b = copyBuf[baseRow + bx * 4 + 2];
      } else {
        const p = baseRow + ix * 4;
        r = copyBuf[p];
        g = copyBuf[p + 1];
        b = copyBuf[p + 2];
      }

      if (phosphorMask > 0) {
        const triad = x % 3;
        const dim = 1 - phosphorMask * 0.38;
        const boost = 1 + phosphorMask * 0.14;
        if (triad === 0) {
          r *= boost;
          g *= dim;
          b *= dim;
        } else if (triad === 1) {
          r *= dim;
          g *= boost;
          b *= dim;
        } else {
          r *= dim;
          g *= dim;
          b *= boost;
        }
      }

      const mul = scanFactor * edgeFade;
      const outIdx = rowOff + x * 4;
      data[outIdx] = clamp(r * mul, 0, 255);
      data[outIdx + 1] = clamp(g * mul, 0, 255);
      data[outIdx + 2] = clamp(b * mul, 0, 255);
    }
  }
  return true;
}

function applyFilmGrain(
  data: Uint8ClampedArray,
  w: number,
  h: number,
  params: Record<string, VideoFilterParamValue>,
  timeSec: number
): boolean {
  const intensity = Number(params.intensity ?? 0) / 100;
  if (intensity <= 0) return false;

  const size = Math.max(1, Math.min(4, Math.round(Number(params.size ?? 1))));
  const midtones = params.distribution !== 'uniform';
  const temporal = Number(params.temporal ?? 0) / 100;
  const tick = temporal > 0 ? Math.floor(timeSec * (4 + temporal * 26)) : 0;
  const rng = { s: hashSeed(tick * 104729 + 17) };
  const amp = intensity * 68;

  for (let y = 0; y < h; y += size) {
    for (let x = 0; x < w; x += size) {
      const n = (nextRand(rng) * 2 - 1) * amp;
      const maxY = Math.min(h, y + size);
      const maxX = Math.min(w, x + size);
      for (let py = y; py < maxY; py += 1) {
        const rowOff = py * w * 4;
        for (let px = x; px < maxX; px += 1) {
          const i = rowOff + px * 4;
          let weight = 1;
          if (midtones) {
            const lum = (0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]) / 255;
            weight = 0.2 + 3.2 * lum * (1 - lum);
          }
          const delta = n * weight;
          data[i] = clamp(data[i] + delta, 0, 255);
          data[i + 1] = clamp(data[i + 1] + delta, 0, 255);
          data[i + 2] = clamp(data[i + 2] + delta, 0, 255);
        }
      }
    }
  }
  return true;
}

function applyChromaticAberration(
  data: Uint8ClampedArray,
  w: number,
  h: number,
  params: Record<string, VideoFilterParamValue>,
  scratch: FilterScratchBuffers
): boolean {
  const separation = Number(params.separation ?? 0) / 100;
  const dx = Math.round(Number(params.offsetX ?? 0) * separation);
  const dy = Math.round(Number(params.offsetY ?? 0) * separation);
  if (separation <= 0 || (dx === 0 && dy === 0)) return false;

  const { copyBuf } = scratch;
  copyBuf.set(data);

  for (let y = 0; y < h; y += 1) {
    const ry = y + dy < 0 ? 0 : y + dy >= h ? h - 1 : y + dy;
    const by = y - dy < 0 ? 0 : y - dy >= h ? h - 1 : y - dy;
    const rowOff = y * w * 4;
    const rRow = ry * w * 4;
    const bRow = by * w * 4;

    for (let x = 0; x < w; x += 1) {
      const rx = x + dx < 0 ? 0 : x + dx >= w ? w - 1 : x + dx;
      const bx = x - dx < 0 ? 0 : x - dx >= w ? w - 1 : x - dx;
      const outIdx = rowOff + x * 4;
      data[outIdx] = copyBuf[rRow + rx * 4];
      data[outIdx + 2] = copyBuf[bRow + bx * 4 + 2];
    }
  }
  return true;
}

function applyGlitch(
  data: Uint8ClampedArray,
  w: number,
  h: number,
  params: Record<string, VideoFilterParamValue>,
  scratch: FilterScratchBuffers,
  timeSec: number
): boolean {
  const shift = Number(params.shift ?? 0) / 100;
  const blocks = Number(params.blocks ?? 0) / 100;
  const interference = Number(params.interference ?? 0) / 100;
  const frequency = Number(params.frequency ?? 0) / 100;
  const intensity = Number(params.intensity ?? 0) / 100;
  if (intensity <= 0 || frequency <= 0 || (shift <= 0 && blocks <= 0 && interference <= 0)) {
    return false;
  }

  // Deterministic burst gate: skips pixel processing completely when idle between bursts.
  // Activation probability matches `frequency` directly (0% -> never, 10% -> ~10%, 100% -> always).
  const bucket = Math.floor(timeSec * (2 + frequency * 10));
  const gateRng = { s: hashSeed(bucket * 49999 + 911) };
  if (frequency < 1 && nextRand(gateRng) >= frequency) {
    return false;
  }

  const { copyBuf } = scratch;
  copyBuf.set(data);

  // Horizontal slice displacements
  if (shift > 0) {
    const sliceCount = Math.max(1, Math.round(2 + shift * 8 * intensity));
    const maxShiftPx = Math.max(2, Math.round(w * 0.14 * shift * intensity));
    for (let s = 0; s < sliceCount; s += 1) {
      const yStart = Math.floor(nextRand(gateRng) * h);
      const sliceH = Math.max(2, Math.floor((2 + nextRand(gateRng) * 18) * (h / 180)));
      const yEnd = Math.min(h, yStart + sliceH);
      const dx = Math.round((nextRand(gateRng) * 2 - 1) * maxShiftPx);
      const rgbSplit = Math.max(1, Math.round(dx * 0.25));
      for (let y = yStart; y < yEnd; y += 1) {
        const rowOff = y * w * 4;
        for (let x = 0; x < w; x += 1) {
          const sx = Math.min(w - 1, Math.max(0, x + dx));
          const srx = Math.min(w - 1, Math.max(0, sx + rgbSplit));
          const outIdx = rowOff + x * 4;
          data[outIdx] = copyBuf[rowOff + srx * 4];
          data[outIdx + 1] = copyBuf[rowOff + sx * 4 + 1];
          data[outIdx + 2] = copyBuf[rowOff + sx * 4 + 2];
        }
      }
    }
  }

  // Digital macroblocks
  if (blocks > 0) {
    const blockCount = Math.max(1, Math.round(1 + blocks * 10 * intensity));
    for (let b = 0; b < blockCount; b += 1) {
      const bw = Math.max(6, Math.floor((12 + nextRand(gateRng) * 44) * (w / 320)));
      const bh = Math.max(4, Math.floor((6 + nextRand(gateRng) * 20) * (h / 180)));
      const x0 = Math.floor(nextRand(gateRng) * Math.max(1, w - bw));
      const y0 = Math.floor(nextRand(gateRng) * Math.max(1, h - bh));
      const srcX0 = Math.floor(nextRand(gateRng) * Math.max(1, w - bw));
      const srcY0 = Math.floor(nextRand(gateRng) * Math.max(1, h - bh));
      const tintR = nextRand(gateRng) > 0.5 ? 24 : -18;
      const tintB = nextRand(gateRng) > 0.5 ? 32 : -12;

      for (let dy = 0; dy < bh; dy += 1) {
        const dstRow = (y0 + dy) * w * 4;
        const srcRow = (srcY0 + dy) * w * 4;
        for (let dx = 0; dx < bw; dx += 1) {
          const outIdx = dstRow + (x0 + dx) * 4;
          const inIdx = srcRow + (srcX0 + dx) * 4;
          data[outIdx] = clamp(copyBuf[inIdx] + tintR * intensity, 0, 255);
          data[outIdx + 1] = copyBuf[inIdx + 1];
          data[outIdx + 2] = clamp(copyBuf[inIdx + 2] + tintB * intensity, 0, 255);
        }
      }
    }
  }

  // Interference scanline bands
  if (interference > 0) {
    const bandCount = Math.max(1, Math.round(1 + interference * 6 * intensity));
    for (let k = 0; k < bandCount; k += 1) {
      const y = Math.floor(nextRand(gateRng) * h);
      const rowOff = y * w * 4;
      const boost = (nextRand(gateRng) > 0.4 ? 1 : -1) * interference * intensity * 95;
      for (let x = 0; x < w; x += 1) {
        const i = rowOff + x * 4;
        data[i] = clamp(data[i] + boost, 0, 255);
        data[i + 1] = clamp(data[i + 1] + boost * 0.85, 0, 255);
        data[i + 2] = clamp(data[i + 2] + boost * 1.15, 0, 255);
      }
    }
  }

  return true;
}

function applyLutGrading(
  data: Uint8ClampedArray,
  params: Record<string, VideoFilterParamValue>
): boolean {
  const intensity = Number(params.intensity ?? 0) / 100;
  if (intensity <= 0) return false;
  const lutInfo = resolveLutForFilter(params);
  if (!lutInfo) return false;

  const { data: lut, size } = lutInfo;
  const maxIdx = size - 1;
  const inv255Scale = maxIdx / 255;
  const invInt = 1 - intensity;
  const strideG = size;
  const strideB = size * size;

  // Inlined trilinear lookup: zero per-pixel array allocations for i3-6100U CPUs
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];

    const rx = r * inv255Scale;
    const gx = g * inv255Scale;
    const bx = b * inv255Scale;

    const r0 = rx | 0;
    const g0 = gx | 0;
    const b0 = bx | 0;
    const r1 = r0 < maxIdx ? r0 + 1 : maxIdx;
    const g1 = g0 < maxIdx ? g0 + 1 : maxIdx;
    const b1 = b0 < maxIdx ? b0 + 1 : maxIdx;

    const dr = rx - r0;
    const dg = gx - g0;
    const db = bx - b0;
    const oneMinusDb = 1 - db;

    const b0Off = b0 * strideB;
    const b1Off = b1 * strideB;
    const g0Off = g0 * strideG;
    const g1Off = g1 * strideG;

    const i000 = (b0Off + g0Off + r0) * 3;
    const i100 = (b0Off + g0Off + r1) * 3;
    const i010 = (b0Off + g1Off + r0) * 3;
    const i110 = (b0Off + g1Off + r1) * 3;
    const i001 = (b1Off + g0Off + r0) * 3;
    const i101 = (b1Off + g0Off + r1) * 3;
    const i011 = (b1Off + g1Off + r0) * 3;
    const i111 = (b1Off + g1Off + r1) * 3;

    const c00r = lut[i000] + (lut[i100] - lut[i000]) * dr;
    const c10r = lut[i010] + (lut[i110] - lut[i010]) * dr;
    const c01r = lut[i001] + (lut[i101] - lut[i001]) * dr;
    const c11r = lut[i011] + (lut[i111] - lut[i011]) * dr;
    const lr = (c00r + (c10r - c00r) * dg) * oneMinusDb + (c01r + (c11r - c01r) * dg) * db;

    const c00g = lut[i000 + 1] + (lut[i100 + 1] - lut[i000 + 1]) * dr;
    const c10g = lut[i010 + 1] + (lut[i110 + 1] - lut[i010 + 1]) * dr;
    const c01g = lut[i001 + 1] + (lut[i101 + 1] - lut[i001 + 1]) * dr;
    const c11g = lut[i011 + 1] + (lut[i111 + 1] - lut[i011 + 1]) * dr;
    const lg = (c00g + (c10g - c00g) * dg) * oneMinusDb + (c01g + (c11g - c01g) * dg) * db;

    const c00b = lut[i000 + 2] + (lut[i100 + 2] - lut[i000 + 2]) * dr;
    const c10b = lut[i010 + 2] + (lut[i110 + 2] - lut[i010 + 2]) * dr;
    const c01b = lut[i001 + 2] + (lut[i101 + 2] - lut[i001 + 2]) * dr;
    const c11b = lut[i011 + 2] + (lut[i111 + 2] - lut[i011 + 2]) * dr;
    const lb = (c00b + (c10b - c00b) * dg) * oneMinusDb + (c01b + (c11b - c01b) * dg) * db;

    data[i] = clamp(r * invInt + lr * intensity, 0, 255);
    data[i + 1] = clamp(g * invInt + lg * intensity, 0, 255);
    data[i + 2] = clamp(b * invInt + lb * intensity, 0, 255);
  }
  return true;
}

// ============================================================================
// Pure deterministic chain executor (directly unit-testable without DOM)
// ============================================================================

export interface FilterExecutionStats {
  appliedCount: number;
  skippedCount: number;
  appliedTypes: VideoFilterType[];
}

export function applyFilterChainToBuffer(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  chain: VideoFilterInstance[] | undefined,
  scratch: FilterScratchBuffers | null,
  timeSec = 0
): { scratch: FilterScratchBuffers | null; stats: FilterExecutionStats } {
  const stats: FilterExecutionStats = {
    appliedCount: 0,
    skippedCount: 0,
    appliedTypes: [],
  };

  if (!chain || chain.length === 0 || width <= 0 || height <= 0) {
    return { scratch, stats };
  }

  let hasAnyEnabled = false;
  for (let i = 0; i < chain.length; i += 1) {
    if (chain[i].enabled) {
      hasAnyEnabled = true;
      break;
    }
  }
  if (!hasAnyEnabled) {
    stats.skippedCount = chain.length;
    return { scratch, stats };
  }

  const buffers = ensureScratchBuffers(scratch, width, height);

  for (let i = 0; i < chain.length; i += 1) {
    const flt = chain[i];
    if (!flt.enabled) {
      stats.skippedCount += 1;
      continue;
    }

    let applied = false;
    switch (flt.type) {
      case 'gaussian_blur':
        applied = applyGaussianBlur(data, width, height, flt.params, buffers);
        break;
      case 'glow_bloom':
        applied = applyGlowBloom(data, width, height, flt.params, buffers);
        break;
      case 'vhs':
        applied = applyVhs(data, width, height, flt.params, buffers, timeSec);
        break;
      case 'crt':
        applied = applyCrt(data, width, height, flt.params, buffers);
        break;
      case 'film_grain':
        applied = applyFilmGrain(data, width, height, flt.params, timeSec);
        break;
      case 'chromatic_aberration':
        applied = applyChromaticAberration(data, width, height, flt.params, buffers);
        break;
      case 'glitch':
        applied = applyGlitch(data, width, height, flt.params, buffers, timeSec);
        break;
      case 'lut_grading':
        applied = applyLutGrading(data, flt.params);
        break;
    }

    if (applied) {
      stats.appliedCount += 1;
      stats.appliedTypes.push(flt.type);
    } else {
      stats.skippedCount += 1;
    }
  }

  return { scratch: buffers, stats };
}

// ============================================================================
// Per-source Canvas2D Buffer Pool (isolated per sourceId, pruned on cleanup)
// ============================================================================

interface SourcePoolEntry {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  scratch: FilterScratchBuffers | null;
}

export class FilterBufferPool {
  private entries = new Map<string, SourcePoolEntry>();

  getEntry(sourceId: string, width: number, height: number): SourcePoolEntry | null {
    let entry = this.entries.get(sourceId);
    if (!entry) {
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) return null;
      entry = { canvas, ctx, scratch: null };
      this.entries.set(sourceId, entry);
    } else if (entry.canvas.width !== width || entry.canvas.height !== height) {
      entry.canvas.width = width;
      entry.canvas.height = height;
      entry.scratch = null;
    }
    return entry;
  }

  /**
   * Draws source drawable into its reusable scratch canvas, runs the enabled filter chain
   * in deterministic order, and returns the filtered canvas to blit onto the main stage.
   */
  processDrawable(
    sourceId: string,
    drawable: CanvasImageSource,
    sx: number,
    sy: number,
    sw: number,
    sh: number,
    targetDrawW: number,
    targetDrawH: number,
    chain: VideoFilterInstance[],
    ecoMode: boolean,
    timeSec: number,
    preFilterCss = 'none',
    mirrored = false
  ): HTMLCanvasElement | null {
    if (!hasActiveFilters(chain)) return null;

    const maxW = ecoMode ? 384 : 480;
    const procW = Math.max(32, Math.min(maxW, Math.round(targetDrawW)));
    const procH = Math.max(
      24,
      Math.round((procW * Math.max(1, targetDrawH)) / Math.max(1, targetDrawW))
    );

    const entry = this.getEntry(sourceId, procW, procH);
    if (!entry) return null;

    const { ctx, canvas } = entry;
    ctx.clearRect(0, 0, procW, procH);
    ctx.save();
    if (preFilterCss !== 'none') ctx.filter = preFilterCss;
    if (mirrored) {
      ctx.translate(procW, 0);
      ctx.scale(-1, 1);
    }
    ctx.drawImage(drawable, sx, sy, sw, sh, 0, 0, procW, procH);
    ctx.restore();

    const imageData = ctx.getImageData(0, 0, procW, procH);
    const result = applyFilterChainToBuffer(
      imageData.data,
      procW,
      procH,
      chain,
      entry.scratch,
      timeSec
    );
    entry.scratch = result.scratch;

    if (result.stats.appliedCount > 0) {
      ctx.putImageData(imageData, 0, 0);
    }

    return canvas;
  }

  get activeCount(): number {
    return this.entries.size;
  }

  prune(keepIds: Set<string>): void {
    for (const [id, entry] of this.entries.entries()) {
      if (!keepIds.has(id)) {
        entry.canvas.width = 0;
        entry.canvas.height = 0;
        entry.scratch = null;
        this.entries.delete(id);
      }
    }
  }

  dispose(): void {
    for (const entry of this.entries.values()) {
      entry.canvas.width = 0;
      entry.canvas.height = 0;
      entry.scratch = null;
    }
    this.entries.clear();
  }
}
