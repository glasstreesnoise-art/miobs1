import type {
  ChannelFxConfig,
  VstChainPresetId,
  VstSlotState,
  VstSlotType,
} from '../types/studio';

export const VST_SLOT_LABELS: Record<VstSlotType, string> = {
  none: 'Slot vacío (0% CPU)',
  hpf_eq: 'EQ 3 Bandas + Pasa-Altos',
  compressor: 'Compresor Dinámico',
  drive: 'Drive / Ampli Saturación',
  delay: 'Delay / Eco',
  reverb: 'Reverb de Sala',
  limiter: 'Limitador Master (-1 dB)',
};

export function createVstSlot(
  index: number,
  type: VstSlotType = 'none',
  overrides: Partial<VstSlotState> = {}
): VstSlotState {
  const defaultsByType: Record<VstSlotType, Partial<VstSlotState>> = {
    none: {},
    hpf_eq: { highPassHz: 85, eqLowDb: 0, eqMidDb: 1.5, eqHighDb: 2 },
    compressor: { thresholdDb: -20, ratio: 4 },
    drive: { amountPct: 45, eqHighDb: -1 },
    delay: { amountPct: 22, timeMs: 260, feedbackPct: 28 },
    reverb: { amountPct: 22 },
    limiter: { thresholdDb: -2, ratio: 20 },
  };

  return {
    id: `slot-${index + 1}`,
    type,
    enabled: type !== 'none',
    highPassHz: 85,
    eqLowDb: 0,
    eqMidDb: 0,
    eqHighDb: 0,
    thresholdDb: -18,
    ratio: 4,
    amountPct: 25,
    timeMs: 260,
    feedbackPct: 28,
    ...defaultsByType[type],
    ...overrides,
  };
}

export function createEmptyFourSlots(): [
  VstSlotState,
  VstSlotState,
  VstSlotState,
  VstSlotState,
] {
  return [
    createVstSlot(0, 'none'),
    createVstSlot(1, 'none'),
    createVstSlot(2, 'none'),
    createVstSlot(3, 'none'),
  ];
}

export function createDefaultFxConfig(monitorEnabled = false): ChannelFxConfig {
  return {
    slots: createEmptyFourSlots(),
    monitorEnabled,
  };
}

export const VST_CHAIN_PRESETS: Record<
  VstChainPresetId,
  {
    label: string;
    slots: [VstSlotState, VstSlotState, VstSlotState, VstSlotState];
  }
> = {
  empty: {
    label: 'Vaciar 4 slots (0% CPU)',
    slots: createEmptyFourSlots(),
  },
  vocal_broadcast: {
    label: 'Voz Locución (EQ + Comp)',
    slots: [
      createVstSlot(0, 'hpf_eq', { highPassHz: 95, eqLowDb: -2, eqMidDb: 2.5, eqHighDb: 3 }),
      createVstSlot(1, 'compressor', { thresholdDb: -22, ratio: 4.5 }),
      createVstSlot(2, 'none'),
      createVstSlot(3, 'none'),
    ],
  },
  vocal_room: {
    label: 'Voz Cantada (+ Delay/Reverb)',
    slots: [
      createVstSlot(0, 'hpf_eq', { highPassHz: 90, eqLowDb: -1, eqMidDb: 2, eqHighDb: 3.5 }),
      createVstSlot(1, 'compressor', { thresholdDb: -20, ratio: 4 }),
      createVstSlot(2, 'delay', { amountPct: 16, timeMs: 270, feedbackPct: 24 }),
      createVstSlot(3, 'reverb', { amountPct: 24 }),
    ],
  },
  guitar_clean: {
    label: 'Guitarra / Teclado Limpio',
    slots: [
      createVstSlot(0, 'hpf_eq', { highPassHz: 75, eqLowDb: 2, eqMidDb: 1, eqHighDb: 2.5 }),
      createVstSlot(1, 'compressor', { thresholdDb: -18, ratio: 3.5 }),
      createVstSlot(2, 'delay', { amountPct: 20, timeMs: 320, feedbackPct: 30 }),
      createVstSlot(3, 'reverb', { amountPct: 22 }),
    ],
  },
  guitar_crunch: {
    label: 'Guitarra Crunch / Overdrive',
    slots: [
      createVstSlot(0, 'drive', { amountPct: 58, eqHighDb: -2 }),
      createVstSlot(1, 'hpf_eq', { highPassHz: 95, eqLowDb: 2.5, eqMidDb: 3.5, eqHighDb: -2.5 }),
      createVstSlot(2, 'compressor', { thresholdDb: -20, ratio: 5 }),
      createVstSlot(3, 'reverb', { amountPct: 14 }),
    ],
  },
  master_broadcast: {
    label: 'Master Vivo (EQ + Comp + Limit)',
    slots: [
      createVstSlot(0, 'hpf_eq', { highPassHz: 35, eqLowDb: 1.5, eqMidDb: 0.5, eqHighDb: 1.5 }),
      createVstSlot(1, 'compressor', { thresholdDb: -16, ratio: 2.5 }),
      createVstSlot(2, 'limiter', { thresholdDb: -1.5, ratio: 20 }),
      createVstSlot(3, 'none'),
    ],
  },
};

export function extractWaveformPeaks(buffer: AudioBuffer, bars = 64): number[] {
  const channel = buffer.getChannelData(0);
  const blockSize = Math.max(1, Math.floor(channel.length / bars));
  const peaks: number[] = [];
  for (let i = 0; i < bars; i++) {
    const start = i * blockSize;
    const end = Math.min(channel.length, start + blockSize);
    let maxVal = 0;
    const step = Math.max(1, Math.floor((end - start) / 64));
    for (let j = start; j < end; j += step) {
      const abs = Math.abs(channel[j]);
      if (abs > maxVal) maxVal = abs;
    }
    peaks.push(Math.min(1, Number(maxVal.toFixed(3))));
  }
  return peaks;
}

export function encodeAudioBufferToWavBlob(buffer: AudioBuffer): Blob {
  const numChannels = Math.min(2, buffer.numberOfChannels);
  const sampleRate = buffer.sampleRate;
  const numSamples = buffer.length;
  const dataSize = numSamples * numChannels * 2;
  const arrayBuffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(arrayBuffer);

  const writeString = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeString(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeString(8, 'WAVE');
  writeString(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * numChannels * 2, true);
  view.setUint16(32, numChannels * 2, true);
  view.setUint16(34, 16, true);
  writeString(36, 'data');
  view.setUint32(40, dataSize, true);

  const channels: Float32Array[] = [];
  for (let c = 0; c < numChannels; c++) {
    channels.push(buffer.getChannelData(c));
  }

  let offset = 44;
  for (let i = 0; i < numSamples; i++) {
    for (let c = 0; c < numChannels; c++) {
      const sample = Math.max(-1, Math.min(1, channels[c][i]));
      view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
      offset += 2;
    }
  }

  return new Blob([arrayBuffer], { type: 'audio/wav' });
}
