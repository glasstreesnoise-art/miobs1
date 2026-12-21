import type { ChannelFxConfig, DawProjectSnapshot, DawTrackMeta, FxTargetId } from '../types/studio';

export const MIN_CLIP_DURATION_SEC = 0.05;
export const MAX_DAW_TRACK_COUNT = 64;

export interface OfflineMixResult {
  left: Float32Array;
  right: Float32Array;
  sampleRate: number;
  frames: number;
  durationSec: number;
  peakBefore: number;
  peakAfter: number;
  clippingPrevented: boolean;
  audibleTrackCount: number;
}

export interface OfflineExportOmissions {
  activeTrackFxNames: string[];
  masterFxCount: number;
  synthFxCount: number;
  hasLivePattern: boolean;
  hasOmissions: boolean;
  warningMessage: string | null;
}

/**
 * Inspects active real-time Web Audio insert FX and live synth/drum patterns
 * before offline PCM WAV mixdown so active processing is never silently omitted.
 */
export function inspectOfflineExportOmissions(
  tracks: readonly DawTrackMeta[],
  fxConfigs: Readonly<Partial<Record<FxTargetId, ChannelFxConfig>>>,
  hasLivePattern: boolean
): OfflineExportOmissions {
  const countEnabled = (cfg?: ChannelFxConfig): number =>
    cfg ? cfg.slots.filter((s) => s.enabled && s.type !== 'none').length : 0;

  const anySolo = tracks.some((t) => t.solo);
  const audibleTracks = tracks.filter((t) => !t.muted && (!anySolo || t.solo));

  const activeTrackFxNames: string[] = [];
  for (const t of audibleTracks) {
    const cnt = countEnabled(fxConfigs[t.id]);
    if (cnt > 0) {
      activeTrackFxNames.push(`${t.name} (${cnt})`);
    }
  }

  const masterFxCount = countEnabled(fxConfigs.master);
  const synthFxCount = countEnabled(fxConfigs.synth);
  const parts: string[] = [];

  if (activeTrackFxNames.length > 0) {
    parts.push(`insertos FX en pistas: ${activeTrackFxNames.join(', ')}`);
  }
  if (masterFxCount > 0) {
    parts.push(`FX Master (${masterFxCount} activos)`);
  }
  if (hasLivePattern) {
    parts.push(
      synthFxCount > 0
        ? `patrones en vivo de sinte/batería/metrónomo (${synthFxCount} FX)`
        : 'patrones en vivo de sinte/batería/metrónomo'
    );
  }

  const hasOmissions = parts.length > 0;
  return {
    activeTrackFxNames,
    masterFxCount,
    synthFxCount,
    hasLivePattern,
    hasOmissions,
    warningMessage: hasOmissions
      ? `Aviso: la mezcla offline WAV no renderiza en tiempo real ${parts.join(' ni ')}. Incluye volumen, paneo, mute/solo, offset y recorte no destructivo. Para imprimir efectos o ritmos, graba una toma de «Mezcla DAW» antes de exportar.`
      : null,
  };
}

export function clampPan(pan: number | undefined): number {
  if (typeof pan !== 'number' || !Number.isFinite(pan)) return 0;
  return Math.max(-1, Math.min(1, pan));
}

export function clampOffsetSec(offset: number | undefined): number {
  if (typeof offset !== 'number' || !Number.isFinite(offset)) return 0;
  return Math.max(0, Number(offset.toFixed(3)));
}

/**
 * Returns normalized non-destructive trim bounds inside the original recording/buffer.
 * Never modifies the underlying audio samples.
 */
export function clampNonDestructiveClip(track: Pick<DawTrackMeta, 'durationSec' | 'clipInSec' | 'clipOutSec'>): {
  clipInSec: number;
  clipOutSec: number;
  effectiveDurationSec: number;
} {
  const rawDur = Math.max(0, Number.isFinite(track.durationSec) ? track.durationSec : 0);
  if (rawDur <= 0) {
    return { clipInSec: 0, clipOutSec: 0, effectiveDurationSec: 0 };
  }
  const minDur = Math.min(MIN_CLIP_DURATION_SEC, rawDur);
  const clipIn = Math.max(
    0,
    Math.min(rawDur - minDur, typeof track.clipInSec === 'number' && Number.isFinite(track.clipInSec) ? track.clipInSec : 0)
  );
  const rawOut =
    typeof track.clipOutSec === 'number' && Number.isFinite(track.clipOutSec) && track.clipOutSec > 0
      ? track.clipOutSec
      : rawDur;
  const clipOut = Math.max(clipIn + minDur, Math.min(rawDur, rawOut));
  return {
    clipInSec: Number(clipIn.toFixed(3)),
    clipOutSec: Number(clipOut.toFixed(3)),
    effectiveDurationSec: Number((clipOut - clipIn).toFixed(3)),
  };
}

export function getTrackEndSec(track: DawTrackMeta): number {
  const start = clampOffsetSec(track.startOffsetSec);
  const { effectiveDurationSec } = clampNonDestructiveClip(track);
  return start + effectiveDurationSec;
}

export function getTimelineTotalDuration(tracks: readonly DawTrackMeta[]): number {
  let maxEnd = 0;
  for (const t of tracks) {
    const end = getTrackEndSec(t);
    if (end > maxEnd) maxEnd = end;
  }
  return maxEnd;
}

export function reorderTracks(
  tracks: readonly DawTrackMeta[],
  trackId: string,
  direction: 'up' | 'down'
): DawTrackMeta[] {
  const idx = tracks.findIndex((t) => t.id === trackId);
  if (idx === -1) return [...tracks];
  const nextIdx = direction === 'up' ? idx - 1 : idx + 1;
  if (nextIdx < 0 || nextIdx >= tracks.length) return [...tracks];
  const copy = [...tracks];
  const [item] = copy.splice(idx, 1);
  copy.splice(nextIdx, 0, item);
  return copy;
}

/**
 * Constant-power stereo pan law (-3 dB at center, smooth L/R energy).
 */
export function constantPowerPanGains(pan: number | undefined): { left: number; right: number } {
  const p = clampPan(pan);
  const angle = ((p + 1) * Math.PI) / 4;
  return {
    left: Math.cos(angle),
    right: Math.sin(angle),
  };
}

export interface MixableBufferLike {
  sampleRate: number;
  length: number;
  numberOfChannels: number;
  duration: number;
  getChannelData: (channel: number) => Float32Array;
}

/**
 * Pure offline multitrack mixdown engine matching Mini DAW playback rules:
 * respects mute, solo, volume, constant-power pan, timeline offset, non-destructive
 * clip trim (in/out), and Master volume. Applies peak scaling ONLY if peak > 1.0
 * to prevent digital clipping without altering mixes already below 0 dBFS.
 */
export function mixTracksOffline(
  tracks: readonly DawTrackMeta[],
  buffers: ReadonlyMap<string, MixableBufferLike>,
  masterVolume: number,
  targetSampleRateHz?: number
): OfflineMixResult {
  const anySolo = tracks.some((t) => t.solo);
  const audibleTracks = tracks.filter((t) => {
    const buf = buffers.get(t.id);
    if (!buf || buf.length === 0) return false;
    return !t.muted && (!anySolo || t.solo);
  });

  // Adapt sample rate from active context/target or first audible buffer — never hardcode universally
  const firstBuf = audibleTracks.length > 0 ? buffers.get(audibleTracks[0].id) : undefined;
  const sampleRate =
    targetSampleRateHz && targetSampleRateHz > 0
      ? Math.round(targetSampleRateHz)
      : firstBuf?.sampleRate || 48000;

  let maxDurationSec = 0;
  for (const t of audibleTracks) {
    const end = getTrackEndSec(t);
    if (end > maxDurationSec) maxDurationSec = end;
  }

  const frames = Math.max(0, Math.ceil(maxDurationSec * sampleRate));
  const left = new Float32Array(frames);
  const right = new Float32Array(frames);

  if (frames === 0 || audibleTracks.length === 0) {
    return {
      left,
      right,
      sampleRate,
      frames,
      durationSec: 0,
      peakBefore: 0,
      peakAfter: 0,
      clippingPrevented: false,
      audibleTrackCount: audibleTracks.length,
    };
  }

  const safeMaster = Number.isFinite(masterVolume) ? Math.max(0, masterVolume) : 1;

  for (const t of audibleTracks) {
    const buf = buffers.get(t.id)!;
    const { clipInSec, clipOutSec } = clampNonDestructiveClip(t);
    const startOffsetSec = clampOffsetSec(t.startOffsetSec);
    const srcStartIdx = Math.max(0, Math.floor(clipInSec * buf.sampleRate));
    const srcEndIdx = Math.min(buf.length, Math.floor(clipOutSec * buf.sampleRate));
    const srcLen = Math.max(0, srcEndIdx - srcStartIdx);
    if (srcLen === 0) continue;

    const srcL = buf.getChannelData(0);
    const srcR = buf.numberOfChannels > 1 ? buf.getChannelData(1) : srcL;
    const { left: panL, right: panR } = constantPowerPanGains(t.pan);
    const gainL = Math.max(0, t.volume) * safeMaster * panL;
    const gainR = Math.max(0, t.volume) * safeMaster * panR;
    const dstStart = Math.max(0, Math.floor(startOffsetSec * sampleRate));

    if (buf.sampleRate === sampleRate) {
      const count = Math.min(srcLen, frames - dstStart);
      for (let i = 0; i < count; i += 1) {
        left[dstStart + i] += srcL[srcStartIdx + i] * gainL;
        right[dstStart + i] += srcR[srcStartIdx + i] * gainR;
      }
    } else {
      // Linear resampling only when track buffer rate differs from target project rate
      const ratio = buf.sampleRate / sampleRate;
      const outLen = Math.min(Math.floor(srcLen / ratio), frames - dstStart);
      for (let i = 0; i < outLen; i += 1) {
        const pos = srcStartIdx + i * ratio;
        const idx0 = Math.min(buf.length - 1, Math.floor(pos));
        const idx1 = Math.min(buf.length - 1, idx0 + 1);
        const frac = pos - idx0;
        const sampleL = srcL[idx0] + (srcL[idx1] - srcL[idx0]) * frac;
        const sampleR = srcR[idx0] + (srcR[idx1] - srcR[idx0]) * frac;
        left[dstStart + i] += sampleL * gainL;
        right[dstStart + i] += sampleR * gainR;
      }
    }
  }

  let peakBefore = 0;
  for (let i = 0; i < frames; i += 1) {
    const aL = Math.abs(left[i]);
    const aR = Math.abs(right[i]);
    if (aL > peakBefore) peakBefore = aL;
    if (aR > peakBefore) peakBefore = aR;
  }

  let peakAfter = peakBefore;
  let clippingPrevented = false;
  if (peakBefore > 0.999) {
    const ceiling = 0.98;
    const scale = ceiling / peakBefore;
    for (let i = 0; i < frames; i += 1) {
      left[i] *= scale;
      right[i] *= scale;
    }
    peakAfter = ceiling;
    clippingPrevented = true;
  }

  return {
    left,
    right,
    sampleRate,
    frames,
    durationSec: frames / sampleRate,
    peakBefore,
    peakAfter,
    clippingPrevented,
    audibleTrackCount: audibleTracks.length,
  };
}

/**
 * Encodes stereo Float32Array channels into a standard 16-bit PCM RIFF WAV ArrayBuffer.
 */
export function encodeStereoPcmToWavBytes(
  left: Float32Array,
  right: Float32Array,
  sampleRate: number
): Uint8Array {
  const numChannels = 2;
  const numSamples = Math.min(left.length, right.length);
  const dataSize = numSamples * numChannels * 2;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  const writeStr = (offset: number, s: string) => {
    for (let i = 0; i < s.length; i += 1) {
      view.setUint8(offset + i, s.charCodeAt(i));
    }
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * numChannels * 2, true);
  view.setUint16(32, numChannels * 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, dataSize, true);

  let offset = 44;
  for (let i = 0; i < numSamples; i += 1) {
    const sL = Math.max(-1, Math.min(1, left[i]));
    const sR = Math.max(-1, Math.min(1, right[i]));
    view.setInt16(offset, sL < 0 ? sL * 0x8000 : sL * 0x7fff, true);
    view.setInt16(offset + 2, sR < 0 ? sR * 0x8000 : sR * 0x7fff, true);
    offset += 4;
  }

  return new Uint8Array(buffer);
}

/**
 * Strips transient object URLs (`blobUrl`) and normalizes DAW metadata before saving
 * into a `.kadro.json` project file. Never includes raw audio buffers or stream keys.
 */
export function sanitizeDawProjectForSave(
  meta: { name: string; bpm: number; masterVolume: number; sampleRateHz: number },
  tracks: readonly DawTrackMeta[]
): DawProjectSnapshot {
  const safeName = (meta.name || 'Sesión Kadro').trim().slice(0, 120) || 'Sesión Kadro';
  const safeBpm = Math.max(50, Math.min(200, Math.round(meta.bpm || 110)));
  const safeMaster = Math.max(0, Math.min(1.5, Number((meta.masterVolume ?? 1).toFixed(3))));
  const safeRate = Number.isFinite(meta.sampleRateHz) && meta.sampleRateHz >= 0
    ? Math.round(meta.sampleRateHz)
    : 0;

  const cleanTracks = tracks.slice(0, MAX_DAW_TRACK_COUNT).map((t) => {
    const { blobUrl: _drop, ...rest } = t;
    const { clipInSec, clipOutSec } = clampNonDestructiveClip(t);
    return {
      ...rest,
      volume: Math.max(0, Math.min(1.4, Number(t.volume.toFixed(3)))),
      pan: clampPan(t.pan),
      startOffsetSec: clampOffsetSec(t.startOffsetSec),
      clipInSec,
      clipOutSec,
      peaks: Array.isArray(t.peaks) ? t.peaks.slice(0, 64) : [],
    };
  });

  return {
    name: safeName,
    bpm: safeBpm,
    masterVolume: safeMaster,
    sampleRateHz: safeRate,
    tracks: cleanTracks,
  };
}
