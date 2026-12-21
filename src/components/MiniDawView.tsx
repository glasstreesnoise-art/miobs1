import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  AudioWaveform,
  Circle,
  Download,
  FolderOpen,
  Mic,
  Pause,
  Piano,
  Play,
  Repeat,
  RotateCcw,
  Save,
  Sliders,
  Square,
  Trash2,
  Upload,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type {
  ChannelFxConfig,
  DawTrackMeta,
  FxTargetId,
  MediaCapabilitiesReport,
  SynthPresetId,
  VstChainPresetId,
  VstSlotState,
  VstSlotType,
} from '../types/studio';
import {
  VST_CHAIN_PRESETS,
  VST_SLOT_LABELS,
  createDefaultFxConfig,
  createVstSlot,
  encodeAudioBufferToWavBlob,
} from '../utils/audioEffects';
import type { StudioAudioEngine } from '../utils/audioEngine';
import {
  clampNonDestructiveClip,
  clampOffsetSec,
  clampPan,
  getTimelineTotalDuration,
  inspectOfflineExportOmissions,
} from '../utils/dawEngine';
import {
  buildRecordingFilename,
  ProgressiveRecorderController,
} from '../utils/recordingEngine';

interface MiniDawViewProps {
  audioEngine: StudioAudioEngine;
  isDawVisible: boolean;
  micActive: boolean;
  dawActive: boolean;
  onToggleMic: () => void;
  onToggleDaw: () => void;
  fxConfigs: Record<FxTargetId, ChannelFxConfig>;
  onChangeFxConfig: (targetId: FxTargetId, next: ChannelFxConfig) => void;
  masterVolume: number;
  onChangeMasterVolume: (vol: number) => void;
  tracks: DawTrackMeta[];
  onAddTrack: (track: DawTrackMeta) => void;
  onUpdateTrack: (id: string, patch: Partial<DawTrackMeta>) => void;
  onReorderTrack?: (id: string, direction: 'up' | 'down') => void;
  onDeleteTrack: (id: string) => void;
  isGlobalVideoRecording: boolean;
  minimalUiWhileRecording: boolean;
  projectName?: string;
  onChangeProjectName?: (name: string) => void;
  bpm?: number;
  onChangeBpm?: (bpm: number) => void;
  isDesktop?: boolean;
  recordingsDir?: string;
  mediaCaps?: MediaCapabilitiesReport | null;
  onSaveProject?: () => void;
  onOpenProject?: () => void;
}

const SYNTH_KEYS: {
  note: string;
  freq: number;
  isBlack: boolean;
  hotkey: string;
}[] = [
  { note: 'C4', freq: 261.63, isBlack: false, hotkey: 'Z' },
  { note: 'C#4', freq: 277.18, isBlack: true, hotkey: 'S' },
  { note: 'D4', freq: 293.66, isBlack: false, hotkey: 'X' },
  { note: 'D#4', freq: 311.13, isBlack: true, hotkey: 'D' },
  { note: 'E4', freq: 329.63, isBlack: false, hotkey: 'C' },
  { note: 'F4', freq: 349.23, isBlack: false, hotkey: 'V' },
  { note: 'F#4', freq: 369.99, isBlack: true, hotkey: 'G' },
  { note: 'G4', freq: 392.0, isBlack: false, hotkey: 'B' },
  { note: 'G#4', freq: 415.3, isBlack: true, hotkey: 'H' },
  { note: 'A4', freq: 440.0, isBlack: false, hotkey: 'N' },
  { note: 'A#4', freq: 466.16, isBlack: true, hotkey: 'J' },
  { note: 'B4', freq: 493.88, isBlack: false, hotkey: 'M' },
  { note: 'C5', freq: 523.25, isBlack: false, hotkey: 'Q' },
  { note: 'C#5', freq: 554.37, isBlack: true, hotkey: '2' },
  { note: 'D5', freq: 587.33, isBlack: false, hotkey: 'W' },
  { note: 'D#5', freq: 622.25, isBlack: true, hotkey: '3' },
  { note: 'E5', freq: 659.25, isBlack: false, hotkey: 'E' },
];

const SYNTH_PRESETS: { id: SynthPresetId; label: string }[] = [
  { id: 'epiano', label: 'Piano Eléctrico' },
  { id: 'warm_pad', label: 'Pad Cálido' },
  { id: 'analog_bass', label: 'Bajo Analógico' },
  { id: 'pluck', label: 'Sinte Pluck' },
];

function formatTimeTenths(sec: number): string {
  const safe = Math.max(0, sec);
  const mins = Math.floor(safe / 60);
  const rem = safe - mins * 60;
  const whole = Math.floor(rem);
  const tenth = Math.floor((rem - whole) * 10);
  return `${String(mins).padStart(2, '0')}:${String(whole).padStart(2, '0')}.${tenth}`;
}

function countActiveSlots(cfg?: ChannelFxConfig): number {
  if (!cfg) return 0;
  return cfg.slots.filter((s) => s.enabled && s.type !== 'none').length;
}

function TargetLevelMeter({
  audioEngine,
  targetId,
  active,
  pauseMeter,
}: {
  audioEngine: StudioAudioEngine;
  targetId: FxTargetId;
  active: boolean;
  pauseMeter: boolean;
}) {
  const barRef = useRef<HTMLDivElement | null>(null);
  const textRef = useRef<HTMLSpanElement | null>(null);

  useEffect(() => {
    if (!active || pauseMeter) {
      if (barRef.current) barRef.current.style.width = '0%';
      if (textRef.current) {
        textRef.current.textContent = pauseMeter ? 'Ahorro CPU' : '-60 dB';
      }
      return;
    }

    const id = window.setInterval(() => {
      if (document.hidden) return;
      const db = audioEngine.readChannelDb(targetId);
      const pct = Math.max(0, Math.min(100, ((db + 60) / 60) * 100));
      if (barRef.current) {
        barRef.current.style.width = `${pct.toFixed(1)}%`;
        barRef.current.className = `h-full ${
          db > -6 ? 'bg-red-500' : db > -18 ? 'bg-amber-400' : 'bg-emerald-500'
        }`;
      }
      if (textRef.current) {
        textRef.current.textContent = `${db.toFixed(0)} dB`;
      }
    }, 90);

    return () => window.clearInterval(id);
  }, [active, audioEngine, pauseMeter, targetId]);

  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between text-[11px]">
        <span className="text-slate-400">Medidor de salida del canal</span>
        <span ref={textRef} className="font-mono tabular-nums text-slate-300">
          -60 dB
        </span>
      </div>
      <div className="h-2 w-full bg-[#070A10] border border-slate-800 rounded-sm overflow-hidden">
        <div ref={barRef} className="h-full bg-emerald-500" style={{ width: '0%' }} />
      </div>
    </div>
  );
}

export function MiniDawView({
  audioEngine,
  isDawVisible,
  micActive,
  dawActive,
  onToggleMic,
  onToggleDaw,
  fxConfigs,
  onChangeFxConfig,
  masterVolume,
  onChangeMasterVolume,
  tracks,
  onAddTrack,
  onUpdateTrack,
  onReorderTrack,
  onDeleteTrack,
  isGlobalVideoRecording,
  minimalUiWhileRecording,
  projectName = 'Sesión Kadro',
  onChangeProjectName,
  bpm: externalBpm,
  onChangeBpm,
  isDesktop = false,
  recordingsDir = '',
  mediaCaps = null,
  onSaveProject,
  onOpenProject,
}: MiniDawViewProps) {
  const [selectedTarget, setSelectedTarget] = useState<FxTargetId>('master');
  const [isPlaying, setIsPlaying] = useState(false);
  const [playheadSec, setPlayheadSec] = useState(0);
  const [localBpm, setLocalBpm] = useState(110);
  const bpm = externalBpm ?? localBpm;
  const setBpm = (next: number) => {
    const safe = Math.max(50, Math.min(200, next || 110));
    setLocalBpm(safe);
    onChangeBpm?.(safe);
  };
  const [metronomeOn, setMetronomeOn] = useState(false);
  const [drumBeatOn, setDrumBeatOn] = useState(false);

  const [recordSource, setRecordSource] = useState<'mic' | 'daw' | 'mix'>('mic');
  const [isRecordingTrack, setIsRecordingTrack] = useState(false);
  const [trackRecSeconds, setTrackRecSeconds] = useState(0);
  const [dawError, setDawError] = useState<string | null>(null);
  const [dawNotice, setDawNotice] = useState<string | null>(null);
  const [relinkTrackId, setRelinkTrackId] = useState<string | null>(null);

  const [synthPreset, setSynthPreset] = useState<SynthPresetId>('epiano');
  const [activeNoteMap, setActiveNoteMap] = useState<Record<string, boolean>>({});

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const relinkInputRef = useRef<HTMLInputElement | null>(null);
  const trackRecorderRef = useRef<MediaRecorder | null>(null);
  const trackDiskControllerRef = useRef<ProgressiveRecorderController | null>(null);
  const trackChunksRef = useRef<Blob[]>([]);
  const activeVoiceReleasesRef = useRef<Map<string, () => void>>(new Map());
  const stepIndexRef = useRef(0);

  // If selected track was deleted, fall back cleanly to 'master'
  const isTrackSelected = tracks.some((t) => t.id === selectedTarget);
  const activeTarget: FxTargetId =
    selectedTarget === 'master' ||
    selectedTarget === 'mic' ||
    selectedTarget === 'daw' ||
    selectedTarget === 'synth' ||
    isTrackSelected
      ? selectedTarget
      : 'master';

  const maxTrackDuration = getTimelineTotalDuration(tracks);

  useEffect(() => {
    audioEngine.updateTrackMix(tracks);
  }, [audioEngine, tracks]);

  useEffect(() => {
    if (!isPlaying) return;
    const id = window.setInterval(() => {
      const pos = audioEngine.getTransportPosition();
      if (isDawVisible && !document.hidden) {
        setPlayheadSec(pos);
      }
      const anyLoop = tracks.some((t) => t.loop && !t.muted);
      if (
        !anyLoop &&
        !drumBeatOn &&
        !metronomeOn &&
        maxTrackDuration > 0 &&
        pos >= maxTrackDuration + 0.1
      ) {
        audioEngine.stopTracks();
        setIsPlaying(false);
        setPlayheadSec(0);
      }
    }, 100);
    return () => window.clearInterval(id);
  }, [audioEngine, drumBeatOn, isDawVisible, isPlaying, maxTrackDuration, metronomeOn, tracks]);

  useEffect(() => {
    if (!isPlaying || (!metronomeOn && !drumBeatOn)) {
      stepIndexRef.current = 0;
      return;
    }

    const eighthMs = (60 / bpm / 2) * 1000;
    const tick = () => {
      const step = stepIndexRef.current % 8;
      if (metronomeOn && step % 2 === 0) {
        audioEngine.triggerDrumOrClick(step === 0 ? 'click_accent' : 'click');
      }
      if (drumBeatOn) {
        if (step === 0 || step === 5) audioEngine.triggerDrumOrClick('kick');
        if (step === 2 || step === 6) audioEngine.triggerDrumOrClick('snare');
        audioEngine.triggerDrumOrClick('hat');
      }
      stepIndexRef.current += 1;
    };

    tick();
    const id = window.setInterval(tick, eighthMs);
    return () => window.clearInterval(id);
  }, [audioEngine, bpm, drumBeatOn, isPlaying, metronomeOn]);

  useEffect(() => {
    if (!isRecordingTrack) return;
    const id = window.setInterval(() => {
      setTrackRecSeconds((s) => s + 1);
    }, 1000);
    return () => window.clearInterval(id);
  }, [isRecordingTrack]);

  // Release held synth notes when leaving DAW view so notes never drone on tab switch
  useEffect(() => {
    if (!isDawVisible && activeVoiceReleasesRef.current.size > 0) {
      activeVoiceReleasesRef.current.forEach((rel) => rel());
      activeVoiceReleasesRef.current.clear();
      setActiveNoteMap({});
    }
  }, [isDawVisible]);

  // Cleanup on true component unmount (not tab switch, since MiniDawView stays mounted via CSS)
  useEffect(() => {
    const voicesMap = activeVoiceReleasesRef.current;
    return () => {
      voicesMap.forEach((rel) => rel());
      voicesMap.clear();
      const rec = trackRecorderRef.current;
      if (rec && rec.state !== 'inactive') {
        try {
          rec.onstop = null;
          rec.stop();
        } catch {
          // ignore
        }
      }
      if (trackDiskControllerRef.current) {
        void trackDiskControllerRef.current.finish().catch(() => {});
        trackDiskControllerRef.current = null;
      }
      trackRecorderRef.current = null;
      trackChunksRef.current = [];
    };
  }, []);

  useEffect(() => {
    if (!isDawVisible) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.repeat) return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;

      const keyUpper = e.key.toUpperCase();
      const matched = SYNTH_KEYS.find((k) => k.hotkey === keyUpper);
      if (!matched) return;

      if (!activeVoiceReleasesRef.current.has(matched.note)) {
        const release = audioEngine.triggerSynthNote(matched.freq, synthPreset);
        activeVoiceReleasesRef.current.set(matched.note, release);
        setActiveNoteMap((prev) => ({ ...prev, [matched.note]: true }));
      }
    };

    const handleKeyUp = (e: KeyboardEvent) => {
      const keyUpper = e.key.toUpperCase();
      const matched = SYNTH_KEYS.find((k) => k.hotkey === keyUpper);
      if (!matched) return;
      const release = activeVoiceReleasesRef.current.get(matched.note);
      if (release) {
        release();
        activeVoiceReleasesRef.current.delete(matched.note);
        setActiveNoteMap((prev) => ({ ...prev, [matched.note]: false }));
      }
    };

    const handleBlur = () => {
      activeVoiceReleasesRef.current.forEach((rel) => rel());
      activeVoiceReleasesRef.current.clear();
      setActiveNoteMap({});
    };

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup', handleKeyUp);
    window.addEventListener('blur', handleBlur);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
      window.removeEventListener('blur', handleBlur);
    };
  }, [audioEngine, isDawVisible, synthPreset]);

  const handlePressNote = (note: string, freq: number) => {
    if (activeVoiceReleasesRef.current.has(note)) return;
    const release = audioEngine.triggerSynthNote(freq, synthPreset);
    activeVoiceReleasesRef.current.set(note, release);
    setActiveNoteMap((prev) => ({ ...prev, [note]: true }));
  };

  const handleReleaseNote = (note: string) => {
    const release = activeVoiceReleasesRef.current.get(note);
    if (release) {
      release();
      activeVoiceReleasesRef.current.delete(note);
      setActiveNoteMap((prev) => ({ ...prev, [note]: false }));
    }
  };

  const handleImportAudioFiles = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;
    setDawError(null);
    setDawNotice(null);

    for (const file of Array.from(files)) {
      try {
        const trackId = `trk-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
        const meta = await audioEngine.decodeAudioBlob(
          trackId,
          file.name.replace(/\.[^.]+$/, ''),
          'imported',
          file,
          undefined,
          file.name
        );
        onAddTrack(meta);
        setSelectedTarget(trackId);
      } catch {
        setDawError(
          `No se pudo decodificar "${file.name}". Usa archivos WAV, MP3, OGG o M4A válidos.`
        );
      }
    }
    e.target.value = '';
  };

  const handleRelinkAudioFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    const targetId = relinkTrackId;
    e.target.value = '';
    setRelinkTrackId(null);
    if (!file || !targetId) return;
    try {
      setDawError(null);
      const existing = tracks.find((t) => t.id === targetId);
      const decoded = await audioEngine.decodeAudioBlob(
        targetId,
        existing?.name || file.name.replace(/\.[^.]+$/, ''),
        existing?.kind || 'imported',
        file,
        undefined,
        file.name
      );
      onUpdateTrack(targetId, {
        durationSec: decoded.durationSec,
        peaks: decoded.peaks,
        sourceFileRef: file.name,
        missingSource: false,
      });
      setDawNotice(`Audio revinculado en "${existing?.name || file.name}" conservando posición y recortes.`);
    } catch {
      setDawError(`No se pudo decodificar "${file.name}" para revincular la pista.`);
    }
  };

  const handleTogglePlay = () => {
    if (isPlaying) {
      const pos = audioEngine.pauseTracks();
      setPlayheadSec(pos);
      setIsPlaying(false);
    } else {
      audioEngine.playTracks(tracks, playheadSec);
      setIsPlaying(true);
    }
  };

  const handleStopTransport = () => {
    audioEngine.stopTracks();
    setIsPlaying(false);
    setPlayheadSec(0);
  };

  const handleToggleTrackRecord = async () => {
    if (isRecordingTrack && trackRecorderRef.current) {
      if (trackRecorderRef.current.state !== 'inactive') {
        trackRecorderRef.current.stop();
      }
      setIsRecordingTrack(false);
      return;
    }

    if (recordSource === 'mic' && !micActive) {
      setDawError('Conecta primero tu Micrófono para poder grabarlo.');
      return;
    }
    if (recordSource === 'daw' && !dawActive) {
      setDawError('Conecta primero tu Placa / Línea (AudioBox GO o Utrack Pro) para grabarla.');
      return;
    }

    const tapStream = audioEngine.getBusTapStream(recordSource);
    if (!tapStream || tapStream.getAudioTracks().length === 0) {
      setDawError('No hay señal de audio activa en la fuente seleccionada.');
      return;
    }

    try {
      setDawError(null);
      setDawNotice(null);
      const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
        ? 'audio/webm;codecs=opus'
        : 'audio/webm';

      // In Tauri desktop with a valid folder, stream chunks directly to disk (O(1) RAM)
      let diskController: ProgressiveRecorderController | null = null;
      if (isDesktop && recordingsDir) {
        try {
          const filename = buildRecordingFilename(`DAW_${recordSource}_${tracks.length + 1}`, 'mkv');
          diskController = new ProgressiveRecorderController({
            directory: recordingsDir,
            filename,
            container: 'mkv',
            mimeType,
            encoderId: mediaCaps?.recommendedEncoderId || 'libx264',
            ffmpegAvailable: Boolean(mediaCaps?.ffmpegAvailable),
            width: 0,
            height: 0,
            fps: 0,
            videoBitrateKbps: 0,
            audioBitrateKbps: 192,
            sampleRateHz: audioEngine.getActualSampleRate() || 48000,
          });
          await diskController.start();
          trackDiskControllerRef.current = diskController;
        } catch {
          diskController = null;
          trackDiskControllerRef.current = null;
          setDawNotice('No se pudo abrir escritura progresiva en disco; se usará búfer de sesión.');
        }
      }

      const rec = new MediaRecorder(tapStream, {
        mimeType,
        audioBitsPerSecond: 192000,
      });

      trackChunksRef.current = [];
      setTrackRecSeconds(0);

      rec.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) {
          // Always keep local decoded take in bounded chunks for immediate track playback;
          // when diskController is active, every chunk is also flushed progressively to `.part` on disk.
          if (diskController) {
            diskController.enqueueChunk(ev.data);
          }
          trackChunksRef.current.push(ev.data);
        }
      };

      rec.onstop = async () => {
        const activeDisk = trackDiskControllerRef.current;
        trackDiskControllerRef.current = null;
        let savedPathRef: string | undefined;
        if (activeDisk) {
          try {
            const done = await activeDisk.finish();
            savedPathRef = done.savedPath || undefined;
          } catch {
            setDawError('La pista se capturó pero no se pudo finalizar el archivo en disco.');
          }
        }
        const blob = new Blob(trackChunksRef.current, { type: mimeType });
        trackChunksRef.current = [];
        trackRecorderRef.current = null;
        if (blob.size < 256) return;
        const id = `rec-trk-${Date.now()}`;
        const labelPrefix =
          recordSource === 'mic'
            ? 'Toma Voz'
            : recordSource === 'daw'
              ? 'Toma Placa'
              : 'Mezcla DAW';
        try {
          const meta = await audioEngine.decodeAudioBlob(
            id,
            `${labelPrefix} #${tracks.length + 1}`,
            'recorded',
            blob,
            undefined,
            savedPathRef
          );
          onAddTrack(meta);
          setSelectedTarget(id);
          if (savedPathRef) {
            setDawNotice(`Toma guardada progresivamente en: ${savedPathRef}`);
          }
        } catch {
          setDawError('Se capturó el audio, pero el navegador no pudo decodificar la pista.');
        }
      };

      rec.onerror = () => {
        if (trackDiskControllerRef.current) {
          void trackDiskControllerRef.current.finish().catch(() => {});
          trackDiskControllerRef.current = null;
        }
        trackChunksRef.current = [];
        trackRecorderRef.current = null;
        setIsRecordingTrack(false);
        setDawError('Ocurrió un error al grabar la pista interna.');
      };

      rec.start(250);
      trackRecorderRef.current = rec;
      setIsRecordingTrack(true);
    } catch {
      setDawError('No se pudo iniciar la grabación de pista interna en este navegador.');
    }
  };

  const handleDownloadWav = (track: DawTrackMeta) => {
    const buffer = audioEngine.getTrackBuffer(track.id);
    if (!buffer) {
      setDawError('Esta pista no tiene audio cargado en memoria.');
      return;
    }
    const wavBlob = encodeAudioBufferToWavBlob(buffer);
    const url = URL.createObjectURL(wavBlob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${track.name.replace(/[^a-zA-Z0-9_-]/g, '_')}_original.wav`;
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const handleExportFullMixWav = () => {
    setDawError(null);
    setDawNotice(null);
    const { blob, stats } = audioEngine.exportOfflineMixWav(tracks, masterVolume);
    if (stats.audibleTrackCount === 0 || stats.frames === 0) {
      setDawError('No hay pistas audibles cargadas para exportar la mezcla completa.');
      return;
    }
    const omissions = inspectOfflineExportOmissions(
      tracks,
      fxConfigs,
      drumBeatOn || metronomeOn
    );
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    const safeTitle = (projectName || 'mezcla_kadro').replace(/[^a-zA-Z0-9_-]/g, '_');
    a.download = `${safeTitle}_mezcla_${stats.sampleRate}Hz.wav`;
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    const baseMsg = stats.clippingPrevented
      ? `Mezcla exportada (${stats.audibleTrackCount} pistas, ${stats.sampleRate} Hz). Limitador suave evitó clipping.`
      : `Mezcla completa exportada (${stats.audibleTrackCount} pistas, ${stats.sampleRate} Hz, sin clipping).`;
    setDawNotice(omissions.warningMessage ? `${baseMsg} ${omissions.warningMessage}` : baseMsg);
  };

  const currentFx: ChannelFxConfig =
    fxConfigs[activeTarget] || createDefaultFxConfig(false);

  const updateSlot = (slotIdx: number, patch: Partial<VstSlotState>) => {
    const nextSlots = [...currentFx.slots] as ChannelFxConfig['slots'];
    const current = nextSlots[slotIdx];
    if (patch.type && patch.type !== current.type) {
      nextSlots[slotIdx] = createVstSlot(slotIdx, patch.type);
    } else {
      nextSlots[slotIdx] = { ...current, ...patch };
    }
    onChangeFxConfig(activeTarget, { ...currentFx, slots: nextSlots });
  };

  const applyChainPreset = (presetId: VstChainPresetId) => {
    const preset = VST_CHAIN_PRESETS[presetId];
    onChangeFxConfig(activeTarget, {
      ...currentFx,
      slots: preset.slots.map((s, idx) => ({ ...s, id: `slot-${idx + 1}` })) as ChannelFxConfig['slots'],
    });
  };

  const getTargetLabel = (id: FxTargetId): string => {
    if (id === 'master') return 'Bus Master (Salida final)';
    if (id === 'mic') return 'Micrófono (Voz en vivo)';
    if (id === 'daw') return 'Placa / Línea (AudioBox / Utrack)';
    if (id === 'synth') return 'Instrumento Virtual y Ritmos';
    return tracks.find((t) => t.id === id)?.name || 'Pista';
  };

  const isTargetMeterActive = (() => {
    if (activeTarget === 'mic') return micActive;
    if (activeTarget === 'daw') return dawActive;
    if (activeTarget === 'synth') {
      return (isPlaying && (drumBeatOn || metronomeOn)) || Object.values(activeNoteMap).some(Boolean);
    }
    if (activeTarget === 'master') {
      return micActive || dawActive || isPlaying || Object.values(activeNoteMap).some(Boolean);
    }
    return isPlaying;
  })();

  const fixedChannels: { id: FxTargetId; title: string; subtitle: string }[] = [
    { id: 'master', title: 'Bus Master', subtitle: 'Mezcla total a grabación / YouTube' },
    {
      id: 'mic',
      title: 'Micrófono',
      subtitle: micActive ? 'Conectado' : 'Desconectado',
    },
    {
      id: 'daw',
      title: 'Placa / Línea',
      subtitle: dawActive ? 'AudioBox / Utrack activa' : 'Desconectada',
    },
    {
      id: 'synth',
      title: 'Sinte y Ritmos',
      subtitle: SYNTH_PRESETS.find((p) => p.id === synthPreset)?.label || 'Virtual',
    },
  ];

  const whiteKeys = SYNTH_KEYS.filter((k) => !k.isBlack);

  return (
    <div className="flex-1 flex flex-col min-h-0 overflow-y-auto">
      {/* Mini DAW Transport Header */}
      <div className="border-b border-slate-800/80 bg-[#101622] px-6 py-3 flex flex-wrap items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={handleTogglePlay}
            className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 ${
              isPlaying
                ? 'bg-amber-600 hover:bg-amber-500 text-white'
                : 'bg-emerald-600 hover:bg-emerald-500 text-white'
            }`}
          >
            {isPlaying ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
            <span>{isPlaying ? 'Pausar' : 'Reproducir'}</span>
          </button>

          <button
            type="button"
            onClick={handleStopTransport}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 rounded-md whitespace-nowrap shrink-0"
          >
            <Square className="w-3.5 h-3.5" />
            <span>Detener</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setPlayheadSec(0);
              if (isPlaying) audioEngine.playTracks(tracks, 0);
            }}
            aria-label="Volver al inicio"
            className="p-1.5 bg-slate-800/70 hover:bg-slate-800 border border-slate-700 text-slate-300 rounded-md"
          >
            <RotateCcw className="w-3.5 h-3.5" />
          </button>

          <span className="font-mono tabular-nums text-sm font-semibold text-slate-100 px-2">
            {formatTimeTenths(playheadSec)}
          </span>

          <span className="h-4 w-px bg-slate-800 hidden sm:inline-block" />

          <select
            value={recordSource}
            onChange={(e) => setRecordSource(e.target.value as 'mic' | 'daw' | 'mix')}
            disabled={isRecordingTrack}
            aria-label="Fuente para grabar pista"
            className="px-2.5 py-1.5 text-xs bg-[#090D14] border border-slate-700 rounded-md text-slate-200 focus:outline-none focus:border-blue-500"
          >
            <option value="mic">Grabar: Micrófono (con FX)</option>
            <option value="daw">Grabar: Placa / Línea (con FX)</option>
            <option value="mix">Grabar: Mezcla Master completa</option>
          </select>

          <button
            type="button"
            onClick={() => void handleToggleTrackRecord()}
            className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 ${
              isRecordingTrack
                ? 'bg-red-600 hover:bg-red-500 text-white'
                : 'bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-100'
            }`}
          >
            <Circle
              className={`w-3 h-3 fill-current ${isRecordingTrack ? 'text-white' : 'text-red-400'}`}
            />
            <span>
              {isRecordingTrack ? `Detener toma (${trackRecSeconds}s)` : 'Grabar pista'}
            </span>
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 text-xs">
          <input
            type="text"
            value={projectName}
            onChange={(e) => onChangeProjectName?.(e.target.value)}
            aria-label="Nombre del proyecto Mini DAW"
            placeholder="Sesión Kadro"
            className="w-36 px-2 py-1 text-xs bg-[#090D14] border border-slate-700 rounded text-slate-100 focus:outline-none focus:border-blue-500"
          />

          {onSaveProject && (
            <button
              type="button"
              onClick={onSaveProject}
              title="Guardar proyecto (.kadro.json)"
              className="p-1.5 bg-slate-800/70 hover:bg-slate-800 border border-slate-700 text-slate-300 rounded-md"
            >
              <Save className="w-3.5 h-3.5" />
            </button>
          )}
          {onOpenProject && (
            <button
              type="button"
              onClick={onOpenProject}
              title="Abrir proyecto (.kadro.json)"
              className="p-1.5 bg-slate-800/70 hover:bg-slate-800 border border-slate-700 text-slate-300 rounded-md"
            >
              <FolderOpen className="w-3.5 h-3.5" />
            </button>
          )}

          <div className="flex items-center gap-1.5">
            <span className="text-slate-400">BPM</span>
            <input
              type="number"
              min={50}
              max={200}
              value={bpm}
              onChange={(e) =>
                setBpm(Math.max(50, Math.min(200, Number(e.target.value) || 110)))
              }
              className="w-16 px-2 py-1 text-xs font-mono tabular-nums bg-[#090D14] border border-slate-700 rounded text-slate-100 focus:outline-none focus:border-blue-500"
            />
          </div>

          <button
            type="button"
            onClick={() => setMetronomeOn((v) => !v)}
            className={`px-2.5 py-1.5 rounded-md border text-xs font-medium transition-colors whitespace-nowrap ${
              metronomeOn
                ? 'bg-blue-600/20 border-blue-500 text-blue-200'
                : 'bg-slate-800/60 border-slate-700 text-slate-300 hover:text-white'
            }`}
          >
            Click
          </button>

          <button
            type="button"
            onClick={() => setDrumBeatOn((v) => !v)}
            className={`px-2.5 py-1.5 rounded-md border text-xs font-medium transition-colors whitespace-nowrap ${
              drumBeatOn
                ? 'bg-blue-600/20 border-blue-500 text-blue-200'
                : 'bg-slate-800/60 border-slate-700 text-slate-300 hover:text-white'
            }`}
          >
            Base rítmica
          </button>

          <button
            type="button"
            onClick={handleExportFullMixWav}
            disabled={tracks.length === 0}
            title="Exportar mezcla completa respetando volumen, panorama, mute, solo y recortes"
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-emerald-700/80 hover:bg-emerald-600 disabled:opacity-40 text-white rounded-md transition-colors whitespace-nowrap shrink-0"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Mezcla WAV</span>
          </button>

          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold bg-blue-600 hover:bg-blue-500 text-white rounded-md transition-colors whitespace-nowrap shrink-0"
          >
            <Upload className="w-3.5 h-3.5" />
            <span>Importar audio</span>
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept="audio/*"
            multiple
            className="hidden"
            onChange={(e) => void handleImportAudioFiles(e)}
          />
          <input
            ref={relinkInputRef}
            type="file"
            accept="audio/*"
            className="hidden"
            onChange={(e) => void handleRelinkAudioFile(e)}
          />
        </div>
      </div>

      {dawError && (
        <div className="bg-amber-950/50 border-b border-amber-700/60 px-6 py-2.5 flex items-center justify-between gap-4 text-xs text-amber-200">
          <span>{dawError}</span>
          <button
            type="button"
            onClick={() => setDawError(null)}
            className="text-amber-300 hover:text-white font-medium whitespace-nowrap"
          >
            Cerrar aviso
          </button>
        </div>
      )}

      {dawNotice && (
        <div className="bg-emerald-950/40 border-b border-emerald-700/50 px-6 py-2 flex items-center justify-between gap-4 text-xs text-emerald-200">
          <span>{dawNotice}</span>
          <button
            type="button"
            onClick={() => setDawNotice(null)}
            className="text-emerald-300 hover:text-white font-medium whitespace-nowrap"
          >
            OK
          </button>
        </div>
      )}

      {/* Main 2-Column Mini Cubase Workspace */}
      <div className="flex-1 grid grid-cols-1 xl:grid-cols-[1fr_380px] min-h-0">
        {/* Left: Master + Live Channels + Individual Tracks + Virtual Instrument */}
        <div className="flex flex-col min-w-0 border-r border-slate-800/80">
          <div className="flex-1 p-6 space-y-5 overflow-y-auto">
            {/* Fixed Buses Strip: Master + Mic + Placa + Sinte */}
            <div className="space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <h1 className="text-sm font-semibold text-white">
                  Canales de entrada y Bus Master (haz clic para editar sus 4 slots)
                </h1>
                <div className="flex items-center gap-2 text-xs">
                  <span className="text-slate-400">Vol. Master</span>
                  <input
                    type="range"
                    min={0}
                    max={1.3}
                    step={0.05}
                    value={masterVolume}
                    onChange={(e) => onChangeMasterVolume(parseFloat(e.target.value))}
                    aria-label="Volumen Master"
                    className="studio-slider w-24"
                  />
                  <span className="font-mono tabular-nums text-slate-300 w-10 text-right">
                    {Math.round(masterVolume * 100)}%
                  </span>
                </div>
              </div>

              <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5">
                {fixedChannels.map((ch) => {
                  const selected = activeTarget === ch.id;
                  const fxCount = countActiveSlots(fxConfigs[ch.id]);
                  return (
                    <button
                      key={ch.id}
                      type="button"
                      onClick={() => setSelectedTarget(ch.id)}
                      className={`text-left p-3 rounded-lg border transition-colors ${
                        selected
                          ? 'bg-blue-600/15 border-blue-500 text-white'
                          : 'bg-[#0E131D] border-slate-800 text-slate-300 hover:border-slate-700'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold truncate">{ch.title}</span>
                        <span
                          className={`text-[11px] font-mono tabular-nums ${
                            fxCount > 0 ? 'text-emerald-400' : 'text-slate-500'
                          }`}
                        >
                          {fxCount}/4 FX
                        </span>
                      </div>
                      <p className="text-[11px] text-slate-400 truncate mt-1">{ch.subtitle}</p>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Individual Tracks Section */}
            <div className="space-y-2.5">
              <div className="flex items-center justify-between">
                <h2 className="text-xs font-semibold tracking-wide text-slate-300">
                  Pistas individuales de audio (cada pista con 4 insertos propios)
                </h2>
                <span className="text-xs font-mono tabular-nums text-slate-400">
                  {tracks.length} {tracks.length === 1 ? 'pista' : 'pistas'}
                </span>
              </div>

              {tracks.length === 0 ? (
                <div className="border border-dashed border-slate-800 bg-[#0E131D] rounded-lg p-7 text-center space-y-3">
                  <AudioWaveform className="w-7 h-7 text-slate-500 mx-auto" />
                  <div className="space-y-1">
                    <p className="text-sm font-medium text-slate-200">
                      Sin pistas de audio todavía
                    </p>
                    <p className="text-xs text-slate-400 max-w-lg mx-auto leading-relaxed">
                      Importa pistas WAV/MP3 o graba tu micrófono / guitarra desde la barra superior. Al hacer clic en cualquier pista podrás insertarle hasta 4 efectos individuales y sumarlos al Bus Master.
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center justify-center gap-3 pt-1">
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold bg-blue-600 hover:bg-blue-500 text-white rounded-md"
                    >
                      <Upload className="w-3.5 h-3.5" />
                      <span>Cargar pista MP3 / WAV</span>
                    </button>
                    {!micActive && (
                      <button
                        type="button"
                        onClick={onToggleMic}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 rounded-md"
                      >
                        <Mic className="w-3.5 h-3.5" />
                        <span>Conectar micrófono</span>
                      </button>
                    )}
                  </div>
                </div>
              ) : (
                <div className="border border-slate-800/90 bg-[#0E131D] rounded-lg divide-y divide-slate-800/80">
                  {tracks.map((trk, idx) => {
                    const isSel = activeTarget === trk.id;
                    const fxCount = countActiveSlots(fxConfigs[trk.id]);
                    const startOff = clampOffsetSec(trk.startOffsetSec);
                    const clip = clampNonDestructiveClip(trk);
                    const panVal = clampPan(trk.pan);
                    const localPlay = playheadSec - startOff;
                    const pctPlayhead =
                      clip.effectiveDurationSec > 0
                        ? Math.max(
                            0,
                            Math.min(
                              100,
                              ((trk.loop && localPlay >= 0
                                ? localPlay % clip.effectiveDurationSec
                                : localPlay) /
                                clip.effectiveDurationSec) *
                                100
                            )
                          )
                        : 0;
                    return (
                      <div
                        key={trk.id}
                        onClick={() => setSelectedTarget(trk.id)}
                        className={`p-4 grid grid-cols-1 md:grid-cols-[290px_1fr] gap-4 items-center cursor-pointer transition-colors ${
                          isSel ? 'bg-blue-600/10' : 'hover:bg-slate-900/40'
                        }`}
                      >
                        <div className="space-y-2 min-w-0">
                          <div className="flex items-center justify-between gap-2">
                            <span
                              className={`text-xs font-semibold truncate ${
                                isSel ? 'text-blue-300' : 'text-slate-100'
                              }`}
                            >
                              {trk.name}
                            </span>
                            <div className="flex items-center gap-1.5 shrink-0 text-[11px] font-mono tabular-nums">
                              <span className={fxCount > 0 ? 'text-emerald-400' : 'text-slate-500'}>
                                {fxCount}/4 FX
                              </span>
                              <span className="text-slate-500">
                                {formatTimeTenths(clip.effectiveDurationSec)}
                              </span>
                            </div>
                          </div>

                          <div
                            className="flex items-center gap-1.5"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <button
                              type="button"
                              onClick={() => onUpdateTrack(trk.id, { muted: !trk.muted })}
                              className={`px-2 py-1 text-[11px] font-semibold rounded border ${
                                trk.muted
                                  ? 'bg-red-950/60 border-red-800 text-red-300'
                                  : 'bg-slate-800/70 border-slate-700 text-slate-300 hover:text-white'
                              }`}
                            >
                              M
                            </button>
                            <button
                              type="button"
                              onClick={() => onUpdateTrack(trk.id, { solo: !trk.solo })}
                              className={`px-2 py-1 text-[11px] font-semibold rounded border ${
                                trk.solo
                                  ? 'bg-amber-500/20 border-amber-500 text-amber-300'
                                  : 'bg-slate-800/70 border-slate-700 text-slate-300 hover:text-white'
                              }`}
                            >
                              S
                            </button>
                            <button
                              type="button"
                              onClick={() => onUpdateTrack(trk.id, { loop: !trk.loop })}
                              className={`p-1 rounded border ${
                                trk.loop
                                  ? 'bg-blue-600/20 border-blue-500 text-blue-300'
                                  : 'bg-slate-800/70 border-slate-700 text-slate-400 hover:text-white'
                              }`}
                              title="Repetir en bucle"
                            >
                              <Repeat className="w-3.5 h-3.5" />
                            </button>

                            <input
                              type="range"
                              min={0}
                              max={1.4}
                              step={0.05}
                              value={trk.volume}
                              onChange={(e) =>
                                onUpdateTrack(trk.id, { volume: parseFloat(e.target.value) })
                              }
                              aria-label={`Volumen de ${trk.name}`}
                              className="studio-slider flex-1 ml-1"
                            />

                            {onReorderTrack && (
                              <>
                                <button
                                  type="button"
                                  disabled={idx === 0}
                                  onClick={() => onReorderTrack(trk.id, 'up')}
                                  title="Subir pista"
                                  className="p-1 text-slate-400 hover:text-white disabled:opacity-30"
                                >
                                  <ArrowUp className="w-3 h-3" />
                                </button>
                                <button
                                  type="button"
                                  disabled={idx === tracks.length - 1}
                                  onClick={() => onReorderTrack(trk.id, 'down')}
                                  title="Bajar pista"
                                  className="p-1 text-slate-400 hover:text-white disabled:opacity-30"
                                >
                                  <ArrowDown className="w-3 h-3" />
                                </button>
                              </>
                            )}
                            <button
                              type="button"
                              onClick={() => handleDownloadWav(trk)}
                              title="Descargar toma original en WAV"
                              className="p-1 text-slate-400 hover:text-blue-300"
                            >
                              <Download className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => onDeleteTrack(trk.id)}
                              title="Eliminar pista"
                              className="p-1 text-slate-500 hover:text-red-400"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>

                          {/* Pan + Non-destructive clip placement & trim */}
                          <div
                            className="grid grid-cols-[1fr_54px_54px_54px] gap-1.5 items-center text-[10px] text-slate-400"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <label className="flex items-center gap-1 min-w-0">
                              <span className="shrink-0">Pan</span>
                              <input
                                type="range"
                                min={-1}
                                max={1}
                                step={0.05}
                                value={panVal}
                                onChange={(e) =>
                                  onUpdateTrack(trk.id, { pan: parseFloat(e.target.value) })
                                }
                                aria-label={`Panorama de ${trk.name}`}
                                className="studio-slider flex-1"
                              />
                              <span className="font-mono text-slate-300 w-6 text-right shrink-0">
                                {Math.abs(panVal) < 0.05
                                  ? 'C'
                                  : panVal < 0
                                    ? `L${Math.round(Math.abs(panVal) * 10)}`
                                    : `R${Math.round(panVal * 10)}`}
                              </span>
                            </label>
                            <label className="flex flex-col gap-0.5">
                              <span>Pos(s)</span>
                              <input
                                type="number"
                                min={0}
                                step={0.1}
                                value={startOff}
                                onChange={(e) =>
                                  onUpdateTrack(trk.id, {
                                    startOffsetSec: clampOffsetSec(parseFloat(e.target.value)),
                                  })
                                }
                                className="px-1 py-0.5 bg-[#090D14] border border-slate-700 rounded font-mono text-slate-200"
                              />
                            </label>
                            <label className="flex flex-col gap-0.5">
                              <span>In(s)</span>
                              <input
                                type="number"
                                min={0}
                                max={Math.max(0, trk.durationSec - 0.05)}
                                step={0.1}
                                value={clip.clipInSec}
                                onChange={(e) => {
                                  const next = clampNonDestructiveClip({
                                    durationSec: trk.durationSec,
                                    clipInSec: parseFloat(e.target.value),
                                    clipOutSec: clip.clipOutSec,
                                  });
                                  onUpdateTrack(trk.id, {
                                    clipInSec: next.clipInSec,
                                    clipOutSec: next.clipOutSec,
                                  });
                                }}
                                className="px-1 py-0.5 bg-[#090D14] border border-slate-700 rounded font-mono text-slate-200"
                              />
                            </label>
                            <label className="flex flex-col gap-0.5">
                              <span>Out(s)</span>
                              <input
                                type="number"
                                min={0.05}
                                max={trk.durationSec}
                                step={0.1}
                                value={clip.clipOutSec}
                                onChange={(e) => {
                                  const next = clampNonDestructiveClip({
                                    durationSec: trk.durationSec,
                                    clipInSec: clip.clipInSec,
                                    clipOutSec: parseFloat(e.target.value),
                                  });
                                  onUpdateTrack(trk.id, {
                                    clipInSec: next.clipInSec,
                                    clipOutSec: next.clipOutSec,
                                  });
                                }}
                                className="px-1 py-0.5 bg-[#090D14] border border-slate-700 rounded font-mono text-slate-200"
                              />
                            </label>
                          </div>

                          {trk.missingSource && (
                            <div
                              className="flex items-center justify-between gap-2 text-[10px] text-amber-300 bg-amber-950/40 border border-amber-700/50 rounded px-2 py-1"
                              onClick={(e) => e.stopPropagation()}
                            >
                              <span className="truncate">
                                Archivo pendiente: {trk.sourceFileRef || 'sin referencia'}
                              </span>
                              <button
                                type="button"
                                onClick={() => {
                                  setRelinkTrackId(trk.id);
                                  relinkInputRef.current?.click();
                                }}
                                className="font-semibold text-amber-200 hover:text-white shrink-0"
                              >
                                Revincular
                              </button>
                            </div>
                          )}
                        </div>

                        <div
                          onClick={(e) => {
                            e.stopPropagation();
                            setSelectedTarget(trk.id);
                            const rect = e.currentTarget.getBoundingClientRect();
                            const ratio = Math.max(
                              0,
                              Math.min(1, (e.clientX - rect.left) / rect.width)
                            );
                            const nextPos = startOff + ratio * clip.effectiveDurationSec;
                            setPlayheadSec(nextPos);
                            if (isPlaying) audioEngine.playTracks(tracks, nextPos);
                          }}
                          className={`relative h-14 bg-[#070A10] border rounded px-2 flex items-center gap-[2px] overflow-hidden ${
                            isSel ? 'border-blue-500/70' : 'border-slate-800/90'
                          }`}
                        >
                          {trk.peaks.map((pk, barIdx) => (
                            <div
                              key={barIdx}
                              className={`flex-1 rounded-xs ${
                                trk.missingSource
                                  ? 'bg-amber-700/40'
                                  : trk.muted
                                    ? 'bg-slate-700/60'
                                    : 'bg-blue-500/75'
                              }`}
                              style={{ height: `${Math.max(10, Math.round(pk * 92))}%` }}
                            />
                          ))}
                          {(isPlaying || playheadSec > 0) && (
                            <div
                              aria-hidden="true"
                              className="absolute inset-y-0 w-0.5 bg-emerald-400 pointer-events-none"
                              style={{ left: `${pctPlayhead}%` }}
                            />
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>

          {/* Virtual Instrument + Drum Pads Dock */}
          <div className="border-t border-slate-800/80 bg-[#0E131D] px-6 py-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <Piano className="w-4 h-4 text-blue-400" />
                <h2 className="text-xs font-semibold text-slate-200">
                  Instrumento virtual interno (teclado PC: filas Z–M y Q–E)
                </h2>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <select
                  value={synthPreset}
                  onChange={(e) => setSynthPreset(e.target.value as SynthPresetId)}
                  aria-label="Sonido del instrumento virtual"
                  className="px-2.5 py-1 text-xs bg-[#090D14] border border-slate-700 rounded text-slate-200 focus:outline-none focus:border-blue-500"
                >
                  {SYNTH_PRESETS.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.label}
                    </option>
                  ))}
                </select>

                <span className="h-4 w-px bg-slate-800" />

                <button
                  type="button"
                  onMouseDown={() => audioEngine.triggerDrumOrClick('kick')}
                  className="px-2.5 py-1 text-xs font-medium bg-slate-800 hover:bg-slate-700 border border-slate-700 rounded text-slate-200"
                >
                  Bombo
                </button>
                <button
                  type="button"
                  onMouseDown={() => audioEngine.triggerDrumOrClick('snare')}
                  className="px-2.5 py-1 text-xs font-medium bg-slate-800 hover:bg-slate-700 border border-slate-700 rounded text-slate-200"
                >
                  Caja
                </button>
                <button
                  type="button"
                  onMouseDown={() => audioEngine.triggerDrumOrClick('hat')}
                  className="px-2.5 py-1 text-xs font-medium bg-slate-800 hover:bg-slate-700 border border-slate-700 rounded text-slate-200"
                >
                  Hi-Hat
                </button>
              </div>
            </div>

            <div className="flex gap-1 h-18 select-none overflow-x-auto pb-1">
              {whiteKeys.map((wk) => {
                const pressed = Boolean(activeNoteMap[wk.note]);
                return (
                  <button
                    key={wk.note}
                    type="button"
                    onPointerDown={() => handlePressNote(wk.note, wk.freq)}
                    onPointerUp={() => handleReleaseNote(wk.note)}
                    onPointerLeave={() => handleReleaseNote(wk.note)}
                    className={`flex-1 min-w-[38px] rounded-b-md border flex flex-col justify-between items-center py-1 text-[10px] font-mono transition-colors ${
                      pressed
                        ? 'bg-blue-500 border-blue-400 text-white'
                        : 'bg-slate-200 hover:bg-white border-slate-400 text-slate-700'
                    }`}
                  >
                    <span className="opacity-70">{wk.hotkey}</span>
                    <span className="font-semibold">{wk.note}</span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* Right Column: 4 Individual Insert Slots for Selected Track / Channel / Master */}
        <aside className="bg-[#101622] p-5 overflow-y-auto space-y-4">
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <Sliders className="w-4 h-4 text-blue-400 shrink-0" />
                <h2 className="text-xs font-semibold tracking-wide text-slate-100 truncate">
                  {getTargetLabel(activeTarget)}
                </h2>
              </div>
              <span className="text-[11px] font-mono text-slate-400 shrink-0">
                {countActiveSlots(currentFx)}/4 activos
              </span>
            </div>

            <select
              value={activeTarget}
              onChange={(e) => setSelectedTarget(e.target.value)}
              aria-label="Canal o pista seleccionada en el rack"
              className="w-full px-2.5 py-1.5 text-xs bg-[#090D14] border border-slate-700 rounded-md text-slate-200 focus:outline-none focus:border-blue-500"
            >
              <option value="master">Bus Master (Efectos generales de salida)</option>
              <option value="mic">Micrófono (Voz en vivo)</option>
              <option value="daw">Placa / Línea (AudioBox GO / Utrack Pro)</option>
              <option value="synth">Instrumento Virtual y Ritmos</option>
              {tracks.map((t) => (
                <option key={t.id} value={t.id}>
                  Pista: {t.name}
                </option>
              ))}
            </select>
          </div>

          {activeTarget === 'mic' && !micActive && (
            <button
              type="button"
              onClick={onToggleMic}
              className="w-full py-2 px-3 text-xs font-medium bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 rounded-md"
            >
              Conectar Micrófono para procesar en vivo
            </button>
          )}
          {activeTarget === 'daw' && !dawActive && (
            <button
              type="button"
              onClick={onToggleDaw}
              className="w-full py-2 px-3 text-xs font-medium bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 rounded-md"
            >
              Conectar Placa / Línea (AudioBox GO / Utrack Pro)
            </button>
          )}

          <TargetLevelMeter
            audioEngine={audioEngine}
            targetId={activeTarget}
            active={isTargetMeterActive}
            pauseMeter={!isDawVisible || (isGlobalVideoRecording && minimalUiWhileRecording)}
          />

          {(activeTarget === 'mic' || activeTarget === 'daw' || activeTarget === 'master') && (
            <div className="flex items-center justify-between gap-2 py-2 border-y border-slate-800/80 text-xs">
              <div className="space-y-0.5">
                <div className="font-medium text-slate-200 flex items-center gap-1.5">
                  {currentFx.monitorEnabled ? (
                    <Volume2 className="w-3.5 h-3.5 text-emerald-400" />
                  ) : (
                    <VolumeX className="w-3.5 h-3.5 text-slate-500" />
                  )}
                  <span>
                    {activeTarget === 'master'
                      ? 'Escuchar Bus Master (audífonos)'
                      : 'Monitor local por altavoces / audífonos'}
                  </span>
                </div>
                <p className="text-[11px] text-slate-500">
                  {activeTarget === 'master'
                    ? 'Permite oír la mezcla final con los insertos Master.'
                    : activeTarget === 'mic'
                      ? 'Actívalo solo con auriculares para evitar acople.'
                      : 'Permite oír la entrada directa de guitarra/línea.'}
                </p>
              </div>
              <input
                type="checkbox"
                checked={currentFx.monitorEnabled}
                onChange={(e) =>
                  onChangeFxConfig(activeTarget, {
                    ...currentFx,
                    monitorEnabled: e.target.checked,
                  })
                }
                aria-label="Monitor local de este canal"
                className="rounded border-slate-600 bg-slate-900 text-blue-600 focus:ring-blue-500"
              />
            </div>
          )}

          {/* Quick 4-Slot Chain Presets */}
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-medium text-slate-400 shrink-0">
              Cargar cadena rápida:
            </span>
            <select
              value=""
              onChange={(e) => {
                if (e.target.value) applyChainPreset(e.target.value as VstChainPresetId);
              }}
              aria-label="Cargar cadena rápida de 4 slots"
              className="flex-1 min-w-0 px-2 py-1 text-xs bg-[#090D14] border border-slate-700 rounded text-slate-200 focus:outline-none focus:border-blue-500"
            >
              <option value="">Elegir plantilla de 4 slots...</option>
              {(Object.keys(VST_CHAIN_PRESETS) as VstChainPresetId[]).map((pid) => (
                <option key={pid} value={pid}>
                  {VST_CHAIN_PRESETS[pid].label}
                </option>
              ))}
            </select>
          </div>

          {/* 4 Individual Insert Slots */}
          <div className="space-y-3">
            {currentFx.slots.map((slot, idx) => (
              <div
                key={slot.id}
                className={`p-3 rounded-lg border space-y-2.5 ${
                  slot.enabled && slot.type !== 'none'
                    ? 'bg-[#0C111B] border-slate-700'
                    : 'bg-[#090D14] border-slate-800/80'
                }`}
              >
                <div className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={slot.enabled && slot.type !== 'none'}
                    disabled={slot.type === 'none'}
                    onChange={(e) => updateSlot(idx, { enabled: e.target.checked })}
                    aria-label={`Activar slot ${idx + 1}`}
                    className="rounded border-slate-600 bg-slate-900 text-blue-600 focus:ring-blue-500 disabled:opacity-40"
                  />
                  <span className="font-mono text-[11px] text-slate-400 shrink-0">
                    INS {idx + 1}
                  </span>
                  <select
                    value={slot.type}
                    onChange={(e) => updateSlot(idx, { type: e.target.value as VstSlotType })}
                    aria-label={`Efecto en slot ${idx + 1}`}
                    className="flex-1 min-w-0 px-2 py-1 text-xs bg-[#090D14] border border-slate-700 rounded text-slate-100 focus:outline-none focus:border-blue-500"
                  >
                    {(Object.keys(VST_SLOT_LABELS) as VstSlotType[]).map((t) => (
                      <option key={t} value={t}>
                        {VST_SLOT_LABELS[t]}
                      </option>
                    ))}
                  </select>
                </div>

                {slot.enabled && slot.type === 'hpf_eq' && (
                  <div className="space-y-2 pt-1 text-[11px]">
                    <div>
                      <div className="flex justify-between mb-0.5">
                        <span className="text-slate-400">Corte graves (HPF)</span>
                        <span className="font-mono tabular-nums text-slate-200">
                          {slot.highPassHz} Hz
                        </span>
                      </div>
                      <input
                        type="range"
                        min={20}
                        max={240}
                        step={5}
                        value={slot.highPassHz}
                        onChange={(e) =>
                          updateSlot(idx, { highPassHz: parseInt(e.target.value, 10) })
                        }
                        className="studio-slider w-full"
                      />
                    </div>
                    <div className="grid grid-cols-3 gap-2">
                      <div>
                        <div className="flex justify-between mb-0.5">
                          <span className="text-slate-400">Graves</span>
                          <span className="font-mono text-slate-200">{slot.eqLowDb}</span>
                        </div>
                        <input
                          type="range"
                          min={-12}
                          max={12}
                          step={0.5}
                          value={slot.eqLowDb}
                          onChange={(e) =>
                            updateSlot(idx, { eqLowDb: parseFloat(e.target.value) })
                          }
                          className="studio-slider w-full"
                        />
                      </div>
                      <div>
                        <div className="flex justify-between mb-0.5">
                          <span className="text-slate-400">Medios</span>
                          <span className="font-mono text-slate-200">{slot.eqMidDb}</span>
                        </div>
                        <input
                          type="range"
                          min={-12}
                          max={12}
                          step={0.5}
                          value={slot.eqMidDb}
                          onChange={(e) =>
                            updateSlot(idx, { eqMidDb: parseFloat(e.target.value) })
                          }
                          className="studio-slider w-full"
                        />
                      </div>
                      <div>
                        <div className="flex justify-between mb-0.5">
                          <span className="text-slate-400">Agudos</span>
                          <span className="font-mono text-slate-200">{slot.eqHighDb}</span>
                        </div>
                        <input
                          type="range"
                          min={-12}
                          max={12}
                          step={0.5}
                          value={slot.eqHighDb}
                          onChange={(e) =>
                            updateSlot(idx, { eqHighDb: parseFloat(e.target.value) })
                          }
                          className="studio-slider w-full"
                        />
                      </div>
                    </div>
                  </div>
                )}

                {slot.enabled && (slot.type === 'compressor' || slot.type === 'limiter') && (
                  <div className="grid grid-cols-2 gap-3 pt-1 text-[11px]">
                    <div>
                      <div className="flex justify-between mb-0.5">
                        <span className="text-slate-400">
                          {slot.type === 'limiter' ? 'Techo máximo' : 'Umbral'}
                        </span>
                        <span className="font-mono tabular-nums text-slate-200">
                          {slot.thresholdDb} dB
                        </span>
                      </div>
                      <input
                        type="range"
                        min={slot.type === 'limiter' ? -12 : -40}
                        max={-1}
                        step={0.5}
                        value={slot.thresholdDb}
                        onChange={(e) =>
                          updateSlot(idx, { thresholdDb: parseFloat(e.target.value) })
                        }
                        className="studio-slider w-full"
                      />
                    </div>
                    {slot.type === 'compressor' && (
                      <div>
                        <div className="flex justify-between mb-0.5">
                          <span className="text-slate-400">Ratio</span>
                          <span className="font-mono tabular-nums text-slate-200">
                            {slot.ratio}:1
                          </span>
                        </div>
                        <input
                          type="range"
                          min={1.5}
                          max={12}
                          step={0.5}
                          value={slot.ratio}
                          onChange={(e) =>
                            updateSlot(idx, { ratio: parseFloat(e.target.value) })
                          }
                          className="studio-slider w-full"
                        />
                      </div>
                    )}
                  </div>
                )}

                {slot.enabled && slot.type === 'drive' && (
                  <div className="grid grid-cols-2 gap-3 pt-1 text-[11px]">
                    <div>
                      <div className="flex justify-between mb-0.5">
                        <span className="text-slate-400">Ganancia Drive</span>
                        <span className="font-mono tabular-nums text-slate-200">
                          {slot.amountPct}%
                        </span>
                      </div>
                      <input
                        type="range"
                        min={5}
                        max={100}
                        step={5}
                        value={slot.amountPct}
                        onChange={(e) =>
                          updateSlot(idx, { amountPct: parseInt(e.target.value, 10) })
                        }
                        className="studio-slider w-full"
                      />
                    </div>
                    <div>
                      <div className="flex justify-between mb-0.5">
                        <span className="text-slate-400">Tono Cab</span>
                        <span className="font-mono tabular-nums text-slate-200">
                          {slot.eqHighDb} dB
                        </span>
                      </div>
                      <input
                        type="range"
                        min={-10}
                        max={6}
                        step={1}
                        value={slot.eqHighDb}
                        onChange={(e) =>
                          updateSlot(idx, { eqHighDb: parseInt(e.target.value, 10) })
                        }
                        className="studio-slider w-full"
                      />
                    </div>
                  </div>
                )}

                {slot.enabled && slot.type === 'delay' && (
                  <div className="grid grid-cols-3 gap-2 pt-1 text-[11px]">
                    <div>
                      <div className="flex justify-between mb-0.5">
                        <span className="text-slate-400">Mezcla</span>
                        <span className="font-mono text-slate-200">{slot.amountPct}%</span>
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={65}
                        step={2}
                        value={slot.amountPct}
                        onChange={(e) =>
                          updateSlot(idx, { amountPct: parseInt(e.target.value, 10) })
                        }
                        className="studio-slider w-full"
                      />
                    </div>
                    <div>
                      <div className="flex justify-between mb-0.5">
                        <span className="text-slate-400">Tiempo</span>
                        <span className="font-mono text-slate-200">{slot.timeMs}ms</span>
                      </div>
                      <input
                        type="range"
                        min={60}
                        max={550}
                        step={10}
                        value={slot.timeMs}
                        onChange={(e) =>
                          updateSlot(idx, { timeMs: parseInt(e.target.value, 10) })
                        }
                        className="studio-slider w-full"
                      />
                    </div>
                    <div>
                      <div className="flex justify-between mb-0.5">
                        <span className="text-slate-400">Repetic.</span>
                        <span className="font-mono text-slate-200">{slot.feedbackPct}%</span>
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={65}
                        step={2}
                        value={slot.feedbackPct}
                        onChange={(e) =>
                          updateSlot(idx, { feedbackPct: parseInt(e.target.value, 10) })
                        }
                        className="studio-slider w-full"
                      />
                    </div>
                  </div>
                )}

                {slot.enabled && slot.type === 'reverb' && (
                  <div className="pt-1 text-[11px]">
                    <div className="flex justify-between mb-0.5">
                      <span className="text-slate-400">Nivel Reverb de sala</span>
                      <span className="font-mono tabular-nums text-slate-200">
                        {slot.amountPct}%
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={65}
                      step={2}
                      value={slot.amountPct}
                      onChange={(e) =>
                        updateSlot(idx, { amountPct: parseInt(e.target.value, 10) })
                      }
                      className="studio-slider w-full"
                    />
                  </div>
                )}
              </div>
            ))}
          </div>

          <p className="text-[11px] text-slate-500 leading-relaxed">
            Los slots vacíos no crean nodos de audio ni consumen CPU. Cada pista pasa por sus 4 insertos propios y luego entra al Bus Master.
          </p>
        </aside>
      </div>
    </div>
  );
}
