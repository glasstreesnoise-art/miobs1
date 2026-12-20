import type { VideoEffectPreset, VideoEffectsConfig } from '../types/studio';

export const DEFAULT_VIDEO_EFFECTS: VideoEffectsConfig = {
  preset: 'none',
  brightness: 100,
  contrast: 100,
  saturation: 100,
  warmth: 0,
  blur: 0,
  grayscale: 0,
  cropOverscan: 0,
  chromaKeyEnabled: false,
  chromaKeyColor: '#00b140',
  chromaSimilarity: 45,
};

export const VIDEO_EFFECT_PRESETS: Record<
  VideoEffectPreset,
  { label: string; config: Partial<VideoEffectsConfig> }
> = {
  none: {
    label: 'Original',
    config: {
      preset: 'none',
      brightness: 100,
      contrast: 100,
      saturation: 100,
      warmth: 0,
      blur: 0,
      grayscale: 0,
      cropOverscan: 0,
    },
  },
  webcam_boost: {
    label: 'Mejorar Webcam PC',
    config: {
      preset: 'webcam_boost',
      brightness: 108,
      contrast: 114,
      saturation: 112,
      warmth: 5,
      blur: 0,
      grayscale: 0,
      cropOverscan: 0,
    },
  },
  handycam_easycap: {
    label: 'Sony Handycam / EasyCap',
    config: {
      preset: 'handycam_easycap',
      brightness: 104,
      contrast: 118,
      saturation: 115,
      warmth: 4,
      blur: 0,
      grayscale: 0,
      cropOverscan: 6,
    },
  },
  cinema: {
    label: 'Cinematográfico cálido',
    config: {
      preset: 'cinema',
      brightness: 98,
      contrast: 122,
      saturation: 92,
      warmth: 14,
      blur: 0,
      grayscale: 0,
      cropOverscan: 0,
    },
  },
  bw: {
    label: 'Blanco y negro',
    config: {
      preset: 'bw',
      brightness: 102,
      contrast: 118,
      saturation: 0,
      warmth: 0,
      blur: 0,
      grayscale: 100,
      cropOverscan: 0,
    },
  },
};

export function buildCanvasFilterString(effects?: VideoEffectsConfig): string {
  if (!effects) return 'none';
  const parts: string[] = [];
  if (effects.brightness !== 100) parts.push(`brightness(${effects.brightness}%)`);
  if (effects.contrast !== 100) parts.push(`contrast(${effects.contrast}%)`);
  if (effects.saturation !== 100) parts.push(`saturate(${effects.saturation}%)`);
  if (effects.grayscale > 0) parts.push(`grayscale(${effects.grayscale}%)`);
  if (effects.warmth > 0) parts.push(`sepia(${Math.min(40, effects.warmth)}%)`);
  if (effects.warmth < 0) parts.push(`hue-rotate(${effects.warmth}deg)`);
  if (effects.blur > 0) parts.push(`blur(${effects.blur}px)`);
  return parts.length > 0 ? parts.join(' ') : 'none';
}

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  const num = parseInt(clean, 16);
  return [(num >> 16) & 255, (num >> 8) & 255, num & 255];
}

// Fast low-CPU Chroma Key using 240px scratch buffer and squared-distance math (no Math.sqrt per pixel)
export function renderChromaKeyedFrame(
  video: HTMLVideoElement,
  scratchCanvas: HTMLCanvasElement,
  sx: number,
  sy: number,
  sw: number,
  sh: number,
  effects: VideoEffectsConfig
): HTMLCanvasElement {
  const targetW = Math.min(240, Math.max(120, Math.round(sw / 3)));
  const targetH = Math.max(68, Math.round((targetW * sh) / Math.max(1, sw)));

  if (scratchCanvas.width !== targetW || scratchCanvas.height !== targetH) {
    scratchCanvas.width = targetW;
    scratchCanvas.height = targetH;
  }

  const sctx = scratchCanvas.getContext('2d', { willReadFrequently: true });
  if (!sctx) return scratchCanvas;

  sctx.clearRect(0, 0, targetW, targetH);
  const filterStr = buildCanvasFilterString(effects);
  if (filterStr !== 'none') {
    sctx.filter = filterStr;
  }
  sctx.drawImage(video, sx, sy, sw, sh, 0, 0, targetW, targetH);
  if (filterStr !== 'none') {
    sctx.filter = 'none';
  }

  const imgData = sctx.getImageData(0, 0, targetW, targetH);
  const data = imgData.data;
  const [kr, kg, kb] = hexToRgb(effects.chromaKeyColor || '#00b140');
  const threshold = effects.chromaSimilarity * 2.2;
  const thresholdSq = threshold * threshold;
  const softEdge = threshold + 26;
  const softEdgeSq = softEdge * softEdge;
  const invRange = 1 / (softEdgeSq - thresholdSq);

  for (let i = 0; i < data.length; i += 4) {
    const dr = data[i] - kr;
    const dg = data[i + 1] - kg;
    const db = data[i + 2] - kb;
    const distSq = dr * dr * 0.6 + dg * dg + db * db * 0.6;

    if (distSq < thresholdSq) {
      data[i + 3] = 0;
    } else if (distSq < softEdgeSq) {
      const alphaFactor = (distSq - thresholdSq) * invRange;
      data[i + 3] = (data[i + 3] * alphaFactor) | 0;
    }
  }

  sctx.putImageData(imgData, 0, 0);
  return scratchCanvas;
}
