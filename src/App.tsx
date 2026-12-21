import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { DiagnosticsView } from './components/DiagnosticsView';
import { MiniDawView } from './components/MiniDawView';
import { RecordingsView } from './components/RecordingsView';
import { StreamingView } from './components/StreamingView';
import { StudioWorkspace } from './components/StudioWorkspace';
import { TopBar } from './components/TopBar';
import { Win10Wizard } from './components/Win10Wizard';
import type {
  AppTab,
  AudioChannelId,
  AudioChannelState,
  ChannelFxConfig,
  DawTrackMeta,
  EnvironmentOverrides,
  FxTargetId,
  HardwareProbeResult,
  IncompleteRecordingItem,
  MediaCapabilitiesReport,
  MediaDeviceOption,
  PipelineStageState,
  RecordingContainer,
  RecordingEngineSnapshot,
  RecordingItem,
  SceneSource,
  StudioScene,
} from './types/studio';
import { createDefaultFxConfig, VST_CHAIN_PRESETS } from './utils/audioEffects';
import {
  inspectAudioTrackCapabilities,
  StudioAudioEngine,
} from './utils/audioEngine';
import {
  buildProjectPayload,
  ensureDirectory,
  getDesktopPaths,
  getSecretStorageStatus,
  isTauriDesktop,
  loadDesktopSettings,
  loadProjectFile,
  pickDirectoryDialog,
  pickProjectFileDialog,
  saveDesktopSettings,
  saveExportedFile,
  saveProjectFile,
  saveProjectFileDialog,
  stripBlobSceneSources,
  type DesktopPaths,
  type KadroProjectFile,
  type SecretStorageStatus,
} from './utils/desktopBridge';
import { reorderTracks, sanitizeDawProjectForSave } from './utils/dawEngine';
import {
  applySafeMode720p30,
  computeAdaptiveProfile,
  enumerateMediaDevices,
  probeEnvironment,
} from './utils/hardwareProbe';
import {
  buildRecordingFilename,
  detectWebDiskWriterSupport,
  getDiskSpace,
  listIncompleteRecordings,
  probeMediaCapabilities,
  ProgressiveRecorderController,
  recoverIncompleteRecording,
  selectBestEncoder,
} from './utils/recordingEngine';
import { DEFAULT_VIDEO_EFFECTS, VIDEO_EFFECT_PRESETS } from './utils/videoEffects';
import { normalizeFilterChainWithReport } from './utils/videoFilters';

const SCENES_STORAGE_KEY = 'kadro_studio_scenes_v1';
const OVERRIDES_STORAGE_KEY = 'kadro_studio_overrides_v2';
const VST_STORAGE_KEY = 'kadro_studio_vst_v1';

const DEFAULT_SCENES: StudioScene[] = [
  {
    id: 'scene-desktop-cam',
    name: 'Escritorio + Cámara',
    sources: [
      {
        id: 'src-cam-pip',
        name: 'Cámara PiP',
        kind: 'camera',
        visible: true,
        locked: false,
        x: 0.72,
        y: 0.67,
        w: 0.25,
        h: 0.28,
        opacity: 1,
        borderRadius: 14,
        mirrored: true,
      },
      {
        id: 'src-screen-main',
        name: 'Pantalla Windows',
        kind: 'screen',
        visible: true,
        locked: true,
        x: 0,
        y: 0,
        w: 1,
        h: 1,
        opacity: 1,
        borderRadius: 0,
      },
    ],
  },
  {
    id: 'scene-screen-only',
    name: 'Solo Pantalla (DAW / Cubase)',
    sources: [
      {
        id: 'src-screen-full',
        name: 'Pantalla completa',
        kind: 'screen',
        visible: true,
        locked: true,
        x: 0,
        y: 0,
        w: 1,
        h: 1,
        opacity: 1,
        borderRadius: 0,
      },
    ],
  },
  {
    id: 'scene-cam-full',
    name: 'Cámara Principal',
    sources: [
      {
        id: 'src-cam-full',
        name: 'Cámara completa',
        kind: 'camera',
        visible: true,
        locked: false,
        x: 0,
        y: 0,
        w: 1,
        h: 1,
        opacity: 1,
        borderRadius: 0,
        mirrored: true,
      },
    ],
  },
  {
    id: 'scene-standby',
    name: 'Inicio / Pausa',
    sources: [
      {
        id: 'src-standby-text',
        name: 'Cartel de pausa',
        kind: 'text',
        visible: true,
        locked: false,
        x: 0.22,
        y: 0.38,
        w: 0.56,
        h: 0.22,
        opacity: 1,
        borderRadius: 12,
        textContent: 'Volvemos en un momento',
        textSubtitle: 'Sesión de audio preparada con Kadro Studio',
        textColor: '#F8FAFC',
        bgColor: 'rgba(15, 23, 42, 0.92)',
      },
      {
        id: 'src-standby-bg',
        name: 'Fondo sólido',
        kind: 'color',
        visible: true,
        locked: true,
        x: 0,
        y: 0,
        w: 1,
        h: 1,
        opacity: 1,
        borderRadius: 0,
        fillColor: '#0B111C',
      },
    ],
  },
];

const DEFAULT_OVERRIDES: EnvironmentOverrides = {
  goal: 'low_spec',
  gpuVendor: 'intel',
  ramGb: 8,
  outputMode: 'local_recording',
  uploadMbps: 10,
  sampleRateHz: 44100,
  asioMode: 'dual_interface',
  ecoMode: true,
  ecoResolution: '720p',
  minimalUiWhileRecording: true,
};

function normalizeScenesFiltersWithReport(list: StudioScene[]): {
  scenes: StudioScene[];
  warnings: string[];
} {
  const warnings: string[] = [];
  const scenes = list.map((sc) => ({
    ...sc,
    sources: Array.isArray(sc.sources)
      ? sc.sources.map((src) => {
          if (src.filters === undefined) return src;
          const res = normalizeFilterChainWithReport(src.filters);
          if (res.warnings.length > 0) {
            for (const w of res.warnings) {
              warnings.push(`[${sc.name} / ${src.name}] ${w}`);
            }
          }
          return { ...src, filters: res.filters };
        })
      : [],
  }));
  return { scenes, warnings };
}

function loadInitialScenesWithWarnings(): { scenes: StudioScene[]; warnings: string[] } {
  try {
    const raw = localStorage.getItem(SCENES_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as StudioScene[];
      if (Array.isArray(parsed) && parsed.length > 0) {
        return normalizeScenesFiltersWithReport(parsed);
      }
    }
  } catch {
    // ignore storage errors
  }
  return { scenes: DEFAULT_SCENES, warnings: [] };
}

function loadInitialOverrides(): EnvironmentOverrides {
  try {
    const raw = localStorage.getItem(OVERRIDES_STORAGE_KEY);
    if (raw) {
      return { ...DEFAULT_OVERRIDES, ...(JSON.parse(raw) as Partial<EnvironmentOverrides>) };
    }
  } catch {
    // ignore
  }
  return DEFAULT_OVERRIDES;
}

const DEFAULT_FX_RACKS: Record<FxTargetId, ChannelFxConfig> = {
  mic: createDefaultFxConfig(false),
  daw: createDefaultFxConfig(false),
  desktop: createDefaultFxConfig(false),
  synth: createDefaultFxConfig(true),
  master: {
    slots: VST_CHAIN_PRESETS.master_broadcast.slots,
    monitorEnabled: false,
  },
};

function loadInitialFxRacks(): Record<FxTargetId, ChannelFxConfig> {
  try {
    const raw = localStorage.getItem(VST_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Record<string, ChannelFxConfig>;
      if (parsed && parsed.master?.slots?.length === 4) {
        return {
          ...DEFAULT_FX_RACKS,
          ...parsed,
        };
      }
    }
  } catch {
    // ignore
  }
  return DEFAULT_FX_RACKS;
}

export default function App() {
  const [activeTab, setActiveTab] = useState<AppTab>('studio');

  // Hardware probe & adaptive Windows 10 profile
  const [probe, setProbe] = useState<HardwareProbeResult | null>(null);
  const [probing, setProbing] = useState(true);
  const [audioDevices, setAudioDevices] = useState<MediaDeviceOption[]>([]);
  const [videoDevices, setVideoDevices] = useState<MediaDeviceOption[]>([]);
  const [selectedCameraDeviceId, setSelectedCameraDeviceId] = useState<string>('default');
  const [overrides, setOverrides] = useState<EnvironmentOverrides>(loadInitialOverrides);
  const [hasStoredOverrides] = useState(() => Boolean(localStorage.getItem(OVERRIDES_STORAGE_KEY)));

  // Scenes
  const [initialScenesLoad] = useState(loadInitialScenesWithWarnings);
  const [scenes, setScenes] = useState<StudioScene[]>(initialScenesLoad.scenes);
  const [activeSceneId, setActiveSceneId] = useState<string>(initialScenesLoad.scenes[0].id);

  // Media streams & error notifications
  const [screenStream, setScreenStream] = useState<MediaStream | null>(null);
  const [cameraStream, setCameraStream] = useState<MediaStream | null>(null);
  const [micActive, setMicActive] = useState(false);
  const [dawActive, setDawActive] = useState(false);
  const [captureError, setCaptureError] = useState<string | null>(null);

  // Audio channels: Voice Mic + DAW/AudioBox/Utrack Interface + Desktop Screen Audio
  const [audioChannels, setAudioChannels] = useState<AudioChannelState[]>([
    {
      id: 'mic',
      label: 'Micrófono (Voz)',
      volume: 1,
      muted: false,
      noiseSuppression: true,
      echoCancellation: true,
      dawRawMode: false,
      deviceId: 'default',
      active: false,
    },
    {
      id: 'daw',
      label: 'Entrada Placa / Cubase 5',
      volume: 1,
      muted: false,
      noiseSuppression: false,
      echoCancellation: false,
      dawRawMode: true,
      deviceId: 'default',
      active: false,
    },
    {
      id: 'desktop',
      label: 'Audio de pantalla / sistema',
      volume: 0.9,
      muted: false,
      noiseSuppression: false,
      echoCancellation: false,
      dawRawMode: true,
      deviceId: 'default',
      active: false,
    },
  ]);

  // Recording state
  const [isRecording, setIsRecording] = useState(false);
  const [isPaused, setIsPaused] = useState(false);
  const [recordingSeconds, setRecordingSeconds] = useState(0);
  const [recordedBytes, setRecordedBytes] = useState(0);
  const [recordings, setRecordings] = useState<RecordingItem[]>([]);

  // Mini DAW state (tracks + per-channel 4-slot insert racks + Master bus)
  const [dawTracks, setDawTracks] = useState<DawTrackMeta[]>([]);
  const [dawProjectName, setDawProjectName] = useState<string>('Sesión Kadro');
  const [dawBpm, setDawBpm] = useState<number>(110);
  const [fxConfigs, setFxConfigs] = useState<Record<FxTargetId, ChannelFxConfig>>(loadInitialFxRacks);
  const [masterVolume, setMasterVolume] = useState<number>(1);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const audioEngineRef = useRef<StudioAudioEngine | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const recordingCanvasStreamRef = useRef<MediaStream | null>(null);
  const progressiveRecorderRef = useRef<ProgressiveRecorderController | null>(null);
  const recordingStartDurationRef = useRef(0);
  const pendingSampleRateRef = useRef<number | null>(null);
  const recordingBlobsRef = useRef<Map<string, Blob>>(new Map());

  // Desktop (Tauri 2) persistence & project state
  const isDesktop = useMemo(() => isTauriDesktop(), []);
  const [desktopPaths, setDesktopPaths] = useState<DesktopPaths | null>(null);
  const [recordingsDir, setRecordingsDir] = useState<string | null>(null);
  const [secretStatus, setSecretStatus] = useState<SecretStorageStatus | null>(null);
  const [desktopNotice, setDesktopNotice] = useState<string | null>(() =>
    initialScenesLoad.warnings.length > 0 ? initialScenesLoad.warnings.join(' | ') : null
  );
  const desktopHydratedRef = useRef(false);
  const desktopHasOverridesRef = useRef(false);
  const desktopSaveTimerRef = useRef<number | null>(null);

  // Stage 3 progressive recording engine state
  const [recordingContainer, setRecordingContainer] = useState<RecordingContainer>(
    isDesktop ? 'mkv' : 'webm'
  );
  const [mediaCaps, setMediaCaps] = useState<MediaCapabilitiesReport | null>(null);
  const [freeDiskBytes, setFreeDiskBytes] = useState<number | null>(null);
  const [lowDiskWarning, setLowDiskWarning] = useState(false);
  const [incompleteRecordings, setIncompleteRecordings] = useState<IncompleteRecordingItem[]>([]);
  const [captureStageState, setCaptureStageState] = useState<PipelineStageState>('idle');
  const [encodingStageState, setEncodingStageState] = useState<PipelineStageState>('idle');
  const [recordingStageState, setRecordingStageState] = useState<PipelineStageState>('idle');
  const [activeOutputPath, setActiveOutputPath] = useState<string | null>(null);
  const [chunksWritten, setChunksWritten] = useState(0);
  const [engineWarning, setEngineWarning] = useState<string | null>(null);
  const [activeBackend, setActiveBackend] = useState<RecordingEngineSnapshot['backend']>(
    isDesktop ? 'tauri_disk' : detectWebDiskWriterSupport() ? 'web_fs_access' : 'web_ram_fallback'
  );

  const isRecordingRef = useRef(isRecording);
  const audioChannelsRef = useRef(audioChannels);
  const recordingsRef = useRef(recordings);
  const dawTracksRef = useRef(dawTracks);
  const scenesRef = useRef(scenes);
  const screenStreamRef = useRef(screenStream);
  const cameraStreamRef = useRef(cameraStream);

  isRecordingRef.current = isRecording;
  audioChannelsRef.current = audioChannels;
  recordingsRef.current = recordings;
  dawTracksRef.current = dawTracks;
  scenesRef.current = scenes;
  screenStreamRef.current = screenStream;
  cameraStreamRef.current = cameraStream;

  if (!audioEngineRef.current) {
    audioEngineRef.current = new StudioAudioEngine({
      initialSampleRateHz: overrides.sampleRateHz,
    });
  }

  const refreshMediaDevices = useCallback(async () => {
    const { audioInputs, videoInputs } = await enumerateMediaDevices();
    setAudioDevices(audioInputs);
    setVideoDevices(videoInputs);
  }, []);

  const runProbe = useCallback(async () => {
    setProbing(true);
    const result = await probeEnvironment();
    setProbe(result);
    setAudioDevices(result.audioInputs);
    setVideoDevices(result.videoInputs);

    if (!hasStoredOverrides && !desktopHasOverridesRef.current) {
      const modestHardware =
        result.cpuThreads <= 6 ||
        result.ramGbEstimate <= 8 ||
        result.gpuVendor === 'intel' ||
        result.gpuVendor === 'software';
      const isUltraModestCpu = result.cpuThreads <= 4;
      setOverrides((prev) => ({
        ...prev,
        gpuVendor: result.gpuVendor !== 'unknown' ? result.gpuVendor : prev.gpuVendor,
        ramGb: result.ramGbEstimate <= 4 ? 4 : result.ramGbEstimate >= 16 ? 16 : 8,
        goal: modestHardware ? 'low_spec' : 'tutorials',
        ecoMode: modestHardware,
        ecoResolution: isUltraModestCpu && result.ramGbEstimate <= 4 ? '540p' : '720p',
        minimalUiWhileRecording: modestHardware,
      }));
    }
    setProbing(false);
  }, [hasStoredOverrides]);

  useEffect(() => {
    void runProbe();
  }, [runProbe]);

  // Stage 3: probe real FFmpeg/encoder capabilities & initial disk/quota info
  useEffect(() => {
    let cancelled = false;
    void probeMediaCapabilities().then((caps) => {
      if (!cancelled) setMediaCaps(caps);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  // Keep disk space & recoverable incomplete files refreshed for the active destination folder
  const refreshDiskAndIncomplete = useCallback(async (dir: string | null) => {
    const space = await getDiskSpace(dir || '');
    if (space) {
      setFreeDiskBytes(space.freeBytes);
      setLowDiskWarning(space.lowSpaceWarning);
    }
    if (isDesktop && dir) {
      try {
        const list = await listIncompleteRecordings(dir);
        setIncompleteRecordings(list);
      } catch {
        // ignore scan error
      }
    }
  }, [isDesktop]);

  useEffect(() => {
    void refreshDiskAndIncomplete(recordingsDir);
  }, [recordingsDir, refreshDiskAndIncomplete]);

  // Keep capture state aligned with active sources
  useEffect(() => {
    if (screenStream || cameraStream) {
      setCaptureStageState((prev) => (prev === 'disconnected' ? 'active' : 'active'));
    } else if (captureStageState !== 'disconnected') {
      setCaptureStageState('idle');
    }
  }, [screenStream, cameraStream, captureStageState]);

  // Hydrate persistent settings when running inside Tauri 2 desktop
  useEffect(() => {
    if (!isDesktop) return;
    let cancelled = false;
    void (async () => {
      try {
        const [paths, saved, secStatus] = await Promise.all([
          getDesktopPaths(),
          loadDesktopSettings(),
          getSecretStorageStatus(),
        ]);
        if (cancelled) return;
        setDesktopPaths(paths);
        setSecretStatus(secStatus);
        if (saved?.recordingsDir) {
          setRecordingsDir(saved.recordingsDir);
        } else if (paths?.defaultRecordingsDir) {
          setRecordingsDir(paths.defaultRecordingsDir);
        }
        if (saved?.overrides) {
          desktopHasOverridesRef.current = true;
          setOverrides((prev) => ({ ...prev, ...saved.overrides }));
        }
        if (Array.isArray(saved?.scenes) && saved.scenes.length > 0) {
          const normalized = normalizeScenesFiltersWithReport(saved.scenes);
          setScenes(normalized.scenes);
          setActiveSceneId(normalized.scenes[0].id);
          if (normalized.warnings.length > 0) {
            setDesktopNotice(normalized.warnings.join(' | '));
          }
        }
        if (saved?.fxConfigs) {
          setFxConfigs((prev) => ({ ...prev, ...saved.fxConfigs }));
        }
      } catch (err) {
        if (!cancelled) {
          setDesktopNotice(
            err instanceof Error
              ? err.message
              : 'No se pudo cargar la configuración local de escritorio.'
          );
        }
      } finally {
        if (!cancelled) {
          desktopHydratedRef.current = true;
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [isDesktop]);

  // Debounced desktop settings.json persistence (keeps web localStorage intact)
  useEffect(() => {
    if (!isDesktop || !desktopHydratedRef.current) return;
    if (desktopSaveTimerRef.current !== null) {
      window.clearTimeout(desktopSaveTimerRef.current);
    }
    desktopSaveTimerRef.current = window.setTimeout(() => {
      desktopSaveTimerRef.current = null;
      void saveDesktopSettings({
        version: 1,
        updatedAt: new Date().toISOString(),
        ...(recordingsDir ? { recordingsDir } : {}),
        overrides,
        scenes: stripBlobSceneSources(scenes),
        fxConfigs: {
          mic: fxConfigs.mic || DEFAULT_FX_RACKS.mic,
          daw: fxConfigs.daw || DEFAULT_FX_RACKS.daw,
          desktop: fxConfigs.desktop || DEFAULT_FX_RACKS.desktop,
          synth: fxConfigs.synth || DEFAULT_FX_RACKS.synth,
          master: fxConfigs.master || DEFAULT_FX_RACKS.master,
        },
      }).catch(() => {
        setDesktopNotice('No se pudo guardar settings.json en la carpeta de configuración.');
      });
    }, 350);
    return () => {
      if (desktopSaveTimerRef.current !== null) {
        window.clearTimeout(desktopSaveTimerRef.current);
        desktopSaveTimerRef.current = null;
      }
    };
  }, [isDesktop, recordingsDir, overrides, scenes, fxConfigs]);

  // Keep audio engine sampleRate renegotiated with profile (defer if recording is active)
  useEffect(() => {
    if (isRecordingRef.current) {
      pendingSampleRateRef.current = overrides.sampleRateHz;
      setCaptureError(
        `El cambio a ${
          overrides.sampleRateHz > 0
            ? `${(overrides.sampleRateHz / 1000).toFixed(1)} kHz`
            : 'frecuencia automática'
        } se aplicará automáticamente al detener la grabación actual.`
      );
      return;
    }

    pendingSampleRateRef.current = null;
    const engine = audioEngineRef.current;
    if (!engine) return;
    void engine
      .setSampleRate(overrides.sampleRateHz)
      .then((res) => {
        if (!res.matched && res.warning) {
          setCaptureError(res.warning);
        }
      })
      .catch(() => {
        setCaptureError(
          'No se pudo renegociar la frecuencia de audio del dispositivo. Revisa tu configuración en Windows (mmsys.cpl).'
        );
      });
  }, [overrides.sampleRateHz]);

  // Persist scenes & overrides
  useEffect(() => {
    try {
      const serializable = scenes.map((sc) => ({
        ...sc,
        sources: sc.sources.filter((src) => !(src.kind === 'image' && src.imageUrl?.startsWith('blob:'))),
      }));
      localStorage.setItem(SCENES_STORAGE_KEY, JSON.stringify(serializable));
    } catch {
      // ignore quota
    }
  }, [scenes]);

  useEffect(() => {
    try {
      localStorage.setItem(OVERRIDES_STORAGE_KEY, JSON.stringify(overrides));
    } catch {
      // ignore
    }
  }, [overrides]);

  useEffect(() => {
    try {
      const basePersist: Record<string, ChannelFxConfig> = {
        mic: fxConfigs.mic || DEFAULT_FX_RACKS.mic,
        daw: fxConfigs.daw || DEFAULT_FX_RACKS.daw,
        desktop: fxConfigs.desktop || DEFAULT_FX_RACKS.desktop,
        synth: fxConfigs.synth || DEFAULT_FX_RACKS.synth,
        master: fxConfigs.master || DEFAULT_FX_RACKS.master,
      };
      localStorage.setItem(VST_STORAGE_KEY, JSON.stringify(basePersist));
    } catch {
      // ignore
    }
    const engine = audioEngineRef.current;
    if (engine) {
      Object.entries(fxConfigs).forEach(([targetId, cfg]) => {
        engine.applyChannelFx(targetId, cfg);
      });
    }
  }, [fxConfigs]);

  const fallbackProbe: HardwareProbeResult = probe || {
    osLabel: 'Windows 10 / 11',
    isWindows10: true,
    browserLabel: 'Navegador',
    cpuThreads: 4,
    ramGbEstimate: 8,
    ramCappedByBrowser: true,
    gpuRenderer: 'Adaptador estándar',
    gpuVendor: 'intel',
    isHybridLaptopRisk: false,
    screenWidth: 1920,
    screenHeight: 1080,
    devicePixelRatio: 1,
    downlinkMbps: null,
    supportedMimeTypes: ['video/webm'],
    preferredMimeType: 'video/webm',
    videoInputCount: 0,
    audioInputCount: 0,
    audioOutputCount: 0,
    audioInputs: [],
    videoInputs: [],
  };

  const adaptiveProfile = useMemo(
    () => computeAdaptiveProfile(fallbackProbe, overrides),
    [fallbackProbe, overrides]
  );

  const readAudioDb = useCallback((id: AudioChannelId) => {
    return audioEngineRef.current ? audioEngineRef.current.readChannelDb(id) : -60;
  }, []);

  // Recording clock
  useEffect(() => {
    if (!isRecording || isPaused) return;
    const id = window.setInterval(() => {
      setRecordingSeconds((s) => {
        recordingStartDurationRef.current = s + 1;
        return s + 1;
      });
    }, 1000);
    return () => window.clearInterval(id);
  }, [isRecording, isPaused]);

  // Warn before closing tab if recording is active or recordings remain unsaved in RAM
  useEffect(() => {
    if (!isRecording && recordings.length === 0) return;
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [isRecording, recordings.length]);

  // Cleanup all streams, recorders, object URLs, and audio engine on unmount
  useEffect(() => {
    return () => {
      const rec = recorderRef.current;
      if (rec && rec.state !== 'inactive') {
        try {
          rec.onstop = null;
          rec.onerror = null;
          rec.stop();
        } catch {
          // ignore
        }
      }
      recorderRef.current = null;
      if (progressiveRecorderRef.current) {
        void progressiveRecorderRef.current.abort();
        progressiveRecorderRef.current = null;
      }
      recordingCanvasStreamRef.current?.getTracks().forEach((t) => t.stop());
      recordingCanvasStreamRef.current = null;
      screenStreamRef.current?.getTracks().forEach((t) => t.stop());
      cameraStreamRef.current?.getTracks().forEach((t) => t.stop());
      recordingsRef.current.forEach((r) => URL.revokeObjectURL(r.url));
      recordingBlobsRef.current.clear();
      dawTracksRef.current.forEach((t) => {
        if (t.blobUrl) URL.revokeObjectURL(t.blobUrl);
      });
      scenesRef.current.forEach((sc) =>
        sc.sources.forEach((src) => {
          if (src.kind === 'image' && src.imageUrl?.startsWith('blob:')) {
            URL.revokeObjectURL(src.imageUrl);
          }
        })
      );
      audioEngineRef.current?.dispose();
    };
  }, []);

  const handleToggleScreen = async () => {
    if (screenStream) {
      screenStream.getTracks().forEach((t) => t.stop());
      setScreenStream(null);
      audioEngineRef.current?.detachChannel('desktop');
      setAudioChannels((prev) =>
        prev.map((c) => (c.id === 'desktop' ? { ...c, active: false } : c))
      );
      return;
    }

    if (!navigator.mediaDevices?.getDisplayMedia) {
      setCaptureError('Tu navegador no permite captura de pantalla en este contexto.');
      return;
    }

    try {
      setCaptureError(null);
      const stream = await navigator.mediaDevices.getDisplayMedia({
        video: {
          frameRate: { ideal: adaptiveProfile.fps },
          width: { ideal: adaptiveProfile.canvasWidth },
          height: { ideal: adaptiveProfile.canvasHeight },
        },
        audio: true,
      });

      const desktopChannel = audioChannelsRef.current.find((c) => c.id === 'desktop');
      const hasDesktopAudio = audioEngineRef.current?.attachStream(
        'desktop',
        stream,
        desktopChannel?.volume ?? 0.9,
        desktopChannel?.muted ?? false,
        false
      );

      const desktopAudioTrack = stream.getAudioTracks()[0];
      if (desktopAudioTrack) {
        const capCheck = inspectAudioTrackCapabilities(
          desktopAudioTrack,
          overrides.sampleRateHz > 0 ? overrides.sampleRateHz : null
        );
        if (capCheck.warning) {
          setCaptureError(capCheck.warning);
        }
      }

      setAudioChannels((prev) =>
        prev.map((c) =>
          c.id === 'desktop' ? { ...c, active: Boolean(hasDesktopAudio) } : c
        )
      );

      const videoTrack = stream.getVideoTracks()[0];
      if (videoTrack) {
        videoTrack.onended = () => {
          setScreenStream(null);
          audioEngineRef.current?.detachChannel('desktop');
          setAudioChannels((prev) =>
            prev.map((c) => (c.id === 'desktop' ? { ...c, active: false } : c))
          );
        };
      }

      setScreenStream(stream);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (!msg.toLowerCase().includes('cancel') && !msg.toLowerCase().includes('dismiss')) {
        setCaptureError(
          'No se pudo iniciar la captura de pantalla. Verifica los permisos de Windows 10 y selecciona una ventana o monitor.'
        );
      }
    }
  };

  const startCameraWithDevice = async (deviceId: string) => {
    // Request lighter 480x360 (540p Eco) or 640x480 (720p Eco) resolution to save USB & decode CPU on Core i3
    const camWidth = overrides.ecoMode
      ? overrides.ecoResolution === '540p'
        ? 480
        : 640
      : 1280;
    const camHeight = overrides.ecoMode
      ? overrides.ecoResolution === '540p'
        ? 360
        : 480
      : 720;
    const videoConstraints: MediaTrackConstraints = {
      width: { ideal: camWidth },
      height: { ideal: camHeight },
      frameRate: { ideal: adaptiveProfile.fps, max: 30 },
    };
    if (deviceId && deviceId !== 'default') {
      videoConstraints.deviceId = { exact: deviceId };
    }
    const stream = await navigator.mediaDevices.getUserMedia({
      video: videoConstraints,
      audio: false,
    });
    const videoTrack = stream.getVideoTracks()[0];
    if (videoTrack) {
      videoTrack.onended = () => {
        setCameraStream(null);
        setCaptureStageState('disconnected');
        setCaptureError(
          'La cámara o capturadora USB se desconectó inesperadamente. Reconéctala y pulsa «Activar cámara».'
        );
      };
    }
    setCameraStream(stream);
    setCaptureStageState('active');
    void refreshMediaDevices();
  };

  const handleToggleCamera = async () => {
    if (cameraStream) {
      cameraStream.getTracks().forEach((t) => t.stop());
      setCameraStream(null);
      return;
    }

    try {
      setCaptureError(null);
      await startCameraWithDevice(selectedCameraDeviceId);
    } catch {
      setCaptureError(
        'No se detectó cámara o capturadora USB disponible, o el permiso fue bloqueado en Windows 10.'
      );
    }
  };

  const handleSelectCameraDevice = async (deviceId: string) => {
    setSelectedCameraDeviceId(deviceId);
    if (cameraStream) {
      cameraStream.getTracks().forEach((t) => t.stop());
      setCameraStream(null);
      try {
        setCaptureError(null);
        await startCameraWithDevice(deviceId);
      } catch {
        setCaptureError(
          'No se pudo abrir la cámara o capturadora USB seleccionada (verifica si EasyCap/otra app la está usando).'
        );
      }
    }
  };

  const startInputBus = async (
    channelId: 'mic' | 'daw',
    deviceId: string,
    noiseSuppression: boolean,
    echoCancellation: boolean,
    dawRawMode: boolean
  ) => {
    const chState = audioChannelsRef.current.find((c) => c.id === channelId);
    const requestedHz = overrides.sampleRateHz > 0 ? overrides.sampleRateHz : null;
    const baseConstraints: MediaTrackConstraints = {
      echoCancellation: dawRawMode ? false : echoCancellation,
      noiseSuppression: dawRawMode ? false : noiseSuppression,
      autoGainControl: dawRawMode ? false : true,
      channelCount: dawRawMode ? { ideal: 2 } : { ideal: 1 },
    };
    if (requestedHz !== null) {
      baseConstraints.sampleRate = requestedHz;
    }
    if (deviceId && deviceId !== 'default') {
      baseConstraints.deviceId = { exact: deviceId };
    }

    let stream: MediaStream;
    let fallbackWarning: string | null = null;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: baseConstraints,
        video: false,
      });
    } catch (err) {
      const errName = err instanceof Error ? err.name : '';
      if (requestedHz !== null && (errName === 'OverconstrainedError' || errName === 'NotSupportedError')) {
        const retryConstraints: MediaTrackConstraints = { ...baseConstraints };
        delete retryConstraints.sampleRate;
        stream = await navigator.mediaDevices.getUserMedia({
          audio: retryConstraints,
          video: false,
        });
        const actualTrack = stream.getAudioTracks()[0];
        const actualRate = actualTrack?.getSettings?.().sampleRate;
        fallbackWarning = actualRate
          ? `La entrada no admitió ${requestedHz} Hz; se negoció automáticamente ${actualRate} Hz.`
          : `La entrada no admitió ${requestedHz} Hz; se usó la frecuencia compatible del dispositivo.`;
      } else {
        throw err;
      }
    }

    const audioTrack = stream.getAudioTracks()[0];
    if (audioTrack) {
      const capCheck = inspectAudioTrackCapabilities(audioTrack, requestedHz);
      if (fallbackWarning) {
        setCaptureError(fallbackWarning);
      } else if (capCheck.warning) {
        setCaptureError(capCheck.warning);
      }
    }

    audioEngineRef.current?.attachStream(
      channelId,
      stream,
      chState?.volume ?? 1,
      chState?.muted ?? false,
      true
    );

    if (channelId === 'mic') setMicActive(true);
    if (channelId === 'daw') setDawActive(true);

    setAudioChannels((prev) =>
      prev.map((c) => (c.id === channelId ? { ...c, active: true } : c))
    );

    // Refresh device names once browser grants audio permission
    void refreshMediaDevices();
  };

  const handleToggleMic = async () => {
    if (micActive) {
      audioEngineRef.current?.detachChannel('mic');
      setMicActive(false);
      setAudioChannels((prev) =>
        prev.map((c) => (c.id === 'mic' ? { ...c, active: false } : c))
      );
      return;
    }

    try {
      setCaptureError(null);
      const micCh = audioChannels.find((c) => c.id === 'mic');
      await startInputBus(
        'mic',
        micCh?.deviceId || 'default',
        micCh?.noiseSuppression ?? true,
        micCh?.echoCancellation ?? true,
        false
      );
    } catch {
      setCaptureError(
        'No se pudo acceder al micrófono seleccionado. Si Cubase 5 está usando la misma placa por ASIO, revisa la pestaña Diagnóstico.'
      );
    }
  };

  const handleToggleDaw = async () => {
    if (dawActive) {
      audioEngineRef.current?.detachChannel('daw');
      setDawActive(false);
      setAudioChannels((prev) =>
        prev.map((c) => (c.id === 'daw' ? { ...c, active: false } : c))
      );
      return;
    }

    try {
      setCaptureError(null);
      const dawCh = audioChannels.find((c) => c.id === 'daw');
      await startInputBus(
        'daw',
        dawCh?.deviceId || 'default',
        false,
        false,
        dawCh?.dawRawMode ?? true
      );
    } catch {
      setCaptureError(
        'No se pudo abrir la placa de audio seleccionada. Verifica que Windows 10 no la tenga bloqueada en Modo Exclusivo por Cubase 5 (ver Diagnóstico).'
      );
    }
  };

  const handleChangeChannel = (id: AudioChannelId, patch: Partial<AudioChannelState>) => {
    const current = audioChannelsRef.current.find((ch) => ch.id === id);
    if (!current) return;
    const next: AudioChannelState = { ...current, ...patch };

    // Keep state updater pure — run audio engine & async device restarts outside
    setAudioChannels((prev) => prev.map((ch) => (ch.id === id ? next : ch)));
    audioEngineRef.current?.setChannelGain(id, next.volume, next.muted);

    const needsRestart =
      (id === 'mic' &&
        micActive &&
        (patch.noiseSuppression !== undefined ||
          patch.echoCancellation !== undefined ||
          patch.deviceId !== undefined)) ||
      (id === 'daw' &&
        dawActive &&
        (patch.dawRawMode !== undefined || patch.deviceId !== undefined));

    if (needsRestart && (id === 'mic' || id === 'daw')) {
      void startInputBus(
        id,
        next.deviceId,
        next.noiseSuppression,
        next.echoCancellation,
        next.dawRawMode
      ).catch(() => {
        setCaptureError(
          'No se pudo cambiar a esa entrada de placa. Comprueba que esté conectada y libre en Windows 10.'
        );
      });
    }
  };

  const selectedEncoder = useMemo(
    () => selectBestEncoder(mediaCaps, overrides.gpuVendor),
    [mediaCaps, overrides.gpuVendor]
  );

  const recordingSnapshot: RecordingEngineSnapshot = useMemo(
    () => ({
      captureState: captureStageState,
      encodingState: encodingStageState,
      recordingState: recordingStageState,
      backend: activeBackend,
      container: recordingContainer,
      encoderLabel: selectedEncoder.label,
      outputPath: activeOutputPath,
      bytesWritten: recordedBytes,
      chunksWritten,
      freeBytes: freeDiskBytes,
      lowSpaceWarning: lowDiskWarning,
      isRamFallback: activeBackend === 'web_ram_fallback',
      warning: engineWarning,
      error: captureError,
    }),
    [
      activeBackend,
      activeOutputPath,
      captureError,
      captureStageState,
      chunksWritten,
      encodingStageState,
      engineWarning,
      freeDiskBytes,
      lowDiskWarning,
      recordedBytes,
      recordingContainer,
      recordingStageState,
      selectedEncoder.label,
    ]
  );

  const handleToggleRecording = async () => {
    if (isRecording && recorderRef.current) {
      setEncodingStageState('finalizing');
      setRecordingStageState('finalizing');
      if (recorderRef.current.state !== 'inactive') {
        recorderRef.current.stop();
      }
      setIsRecording(false);
      setIsPaused(false);
      return;
    }

    const canvas = canvasRef.current;
    if (!canvas) {
      setActiveTab('studio');
      setCaptureError('Abre la pestaña Estudio antes de iniciar la grabación.');
      return;
    }

    let canvasStream: MediaStream | null = null;
    let controller: ProgressiveRecorderController | null = null;
    try {
      setCaptureError(null);
      setEngineWarning(null);
      canvasStream = canvas.captureStream(adaptiveProfile.fps);
      recordingCanvasStreamRef.current = canvasStream;
      const tracks: MediaStreamTrack[] = [...canvasStream.getVideoTracks()];

      // Always attach the persistent Master audio bus track (Stage 1 — untouched)
      const mixedAudio = await audioEngineRef.current?.ensureReadyForRecording();
      const mixedAudioTracks = mixedAudio ? mixedAudio.getAudioTracks() : [];
      if (mixedAudioTracks.length > 0) {
        tracks.push(...mixedAudioTracks);
      } else {
        setCaptureError(
          'Aviso: el navegador no entregó una pista de audio Master; la grabación podría quedar solo con video.'
        );
      }

      const combinedStream = new MediaStream(tracks);
      const videoOnlyFallback =
        MediaRecorder.isTypeSupported('video/webm;codecs=vp8')
          ? 'video/webm;codecs=vp8'
          : 'video/webm';
      const mimeType =
        mixedAudioTracks.length > 0
          ? MediaRecorder.isTypeSupported(adaptiveProfile.mimeType)
            ? adaptiveProfile.mimeType
            : 'video/webm'
          : videoOnlyFallback;

      const targetFilename = buildRecordingFilename(undefined, recordingContainer);
      const targetDir = isDesktop ? recordingsDir || desktopPaths?.defaultRecordingsDir || null : null;

      controller = new ProgressiveRecorderController({
        directory: targetDir,
        filename: targetFilename,
        container: recordingContainer,
        mimeType,
        encoderId: selectedEncoder.id,
        ffmpegAvailable: Boolean(mediaCaps?.ffmpegAvailable),
        width: adaptiveProfile.canvasWidth,
        height: adaptiveProfile.canvasHeight,
        fps: adaptiveProfile.fps,
        videoBitrateKbps: adaptiveProfile.videoBitrateKbps,
        audioBitrateKbps: adaptiveProfile.audioBitrateKbps,
        sampleRateHz: overrides.sampleRateHz,
        onProgress: (upd) => {
          setRecordedBytes(upd.bytesWritten);
          setChunksWritten(upd.chunksWritten);
          if (upd.freeBytes !== null) setFreeDiskBytes(upd.freeBytes);
          setLowDiskWarning(upd.lowSpaceWarning);
          if (upd.warning) setEngineWarning(upd.warning);
        },
        onFatalError: (msg) => {
          setCaptureError(msg);
          setRecordingStageState('error');
          setEncodingStageState('error');
          const rec = recorderRef.current;
          if (rec && rec.state !== 'inactive') {
            try {
              rec.stop();
            } catch {
              // ignore
            }
          }
          setIsRecording(false);
          setIsPaused(false);
        },
      });

      await controller.start();
      progressiveRecorderRef.current = controller;
      setActiveBackend(controller.backend);
      setActiveOutputPath(controller.outputPath);
      if (controller.freeBytes !== null) setFreeDiskBytes(controller.freeBytes);
      setLowDiskWarning(controller.lowSpaceWarning);
      if (controller.warning) setEngineWarning(controller.warning);

      const recorder = new MediaRecorder(combinedStream, {
        mimeType,
        videoBitsPerSecond: adaptiveProfile.videoBitrateKbps * 1000,
        ...(mixedAudioTracks.length > 0
          ? { audioBitsPerSecond: adaptiveProfile.audioBitrateKbps * 1000 }
          : {}),
      });

      const releaseCanvasStream = () => {
        if (recordingCanvasStreamRef.current) {
          recordingCanvasStreamRef.current.getTracks().forEach((t) => t.stop());
          recordingCanvasStreamRef.current = null;
        }
      };

      const flushPendingSampleRate = () => {
        const pending = pendingSampleRateRef.current;
        if (pending === null) return;
        pendingSampleRateRef.current = null;
        void audioEngineRef.current?.setSampleRate(pending).then((res) => {
          if (!res.matched && res.warning) {
            setCaptureError(res.warning);
          }
        });
      };

      setRecordedBytes(0);
      setChunksWritten(0);
      setRecordingSeconds(0);
      recordingStartDurationRef.current = 0;

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) {
          controller?.enqueueChunk(ev.data);
        }
      };

      recorder.onerror = () => {
        recorderRef.current = null;
        const activeCtrl = progressiveRecorderRef.current;
        progressiveRecorderRef.current = null;
        if (activeCtrl) void activeCtrl.abort();
        releaseCanvasStream();
        setIsRecording(false);
        setIsPaused(false);
        setRecordingStageState('error');
        setEncodingStageState('error');
        flushPendingSampleRate();
        setCaptureError('Ocurrió un error durante la grabación de video.');
      };

      recorder.onstop = () => {
        const activeCtrl = progressiveRecorderRef.current;
        progressiveRecorderRef.current = null;
        recorderRef.current = null;
        releaseCanvasStream();
        flushPendingSampleRate();

        const durationSec = Math.max(1, recordingStartDurationRef.current);
        const now = new Date();

        void (async () => {
          if (!activeCtrl) {
            setRecordingStageState('idle');
            setEncodingStageState('idle');
            return;
          }
          const finished = await activeCtrl.finish();
          const itemId = `rec-${Date.now()}`;
          let url = '';
          if (finished.blob) {
            url = URL.createObjectURL(finished.blob);
            recordingBlobsRef.current.set(itemId, finished.blob);
          }

          const item: RecordingItem = {
            id: itemId,
            filename: finished.filename,
            url,
            blobSize: finished.bytesWritten,
            durationSec,
            width: adaptiveProfile.canvasWidth,
            height: adaptiveProfile.canvasHeight,
            fps: adaptiveProfile.fps,
            mimeType,
            createdAt: now.toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' }),
            container: recordingContainer,
            savedPath: finished.savedPath ?? undefined,
            backend: finished.backend,
            finalizedOk: finished.finalizedOk,
            warning: finished.warning,
          };

          if (finished.warning) {
            setEngineWarning(finished.warning);
          }
          setRecordings((prev) => [item, ...prev]);
          setRecordingStageState(finished.finalizedOk ? 'idle' : 'error');
          setEncodingStageState('idle');
          void refreshDiskAndIncomplete(targetDir);
          setActiveTab('recordings');
        })();
      };

      recorder.start(1000);
      recorderRef.current = recorder;
      setIsRecording(true);
      setIsPaused(false);
      setRecordingStageState('active');
      setEncodingStageState('active');
    } catch (err) {
      if (canvasStream) {
        canvasStream.getTracks().forEach((t) => t.stop());
      }
      recordingCanvasStreamRef.current = null;
      if (controller) {
        void controller.abort();
      }
      progressiveRecorderRef.current = null;
      setRecordingStageState('idle');
      setEncodingStageState('idle');
      const msg = err instanceof Error ? err.message : '';
      if (msg === 'RECORDING_CANCELLED_BY_USER') {
        return;
      }
      setCaptureError(
        msg ||
          'No se pudo iniciar la grabación con el códec seleccionado. Prueba el modo seguro en Diagnóstico.'
      );
    }
  };

  const handleTogglePause = () => {
    const rec = recorderRef.current;
    if (!rec) return;
    if (rec.state === 'recording') {
      rec.pause();
      setIsPaused(true);
      setRecordingStageState('paused');
      void progressiveRecorderRef.current?.setPaused(true);
    } else if (rec.state === 'paused') {
      rec.resume();
      setIsPaused(false);
      setRecordingStageState('active');
      void progressiveRecorderRef.current?.setPaused(false);
    }
  };

  const handleAddScene = (name: string) => {
    const newScene: StudioScene = {
      id: `scene-${Date.now()}`,
      name,
      sources: [
        {
          id: `src-cam-${Date.now()}`,
          name: 'Cámara PiP',
          kind: 'camera',
          visible: true,
          locked: false,
          x: 0.72,
          y: 0.67,
          w: 0.25,
          h: 0.28,
          opacity: 1,
          borderRadius: 14,
          mirrored: true,
        },
        {
          id: `src-scr-${Date.now()}`,
          name: 'Pantalla Windows',
          kind: 'screen',
          visible: true,
          locked: true,
          x: 0,
          y: 0,
          w: 1,
          h: 1,
          opacity: 1,
          borderRadius: 0,
        },
      ],
    };
    setScenes((prev) => [...prev, newScene]);
    setActiveSceneId(newScene.id);
  };

  const revokeUnusedBlobUrls = (prevScenes: StudioScene[], nextScenes: StudioScene[]) => {
    const stillUsed = new Set<string>();
    nextScenes.forEach((sc) =>
      sc.sources.forEach((src) => {
        if (src.kind === 'image' && src.imageUrl?.startsWith('blob:')) {
          stillUsed.add(src.imageUrl);
        }
      })
    );
    prevScenes.forEach((sc) =>
      sc.sources.forEach((src) => {
        if (
          src.kind === 'image' &&
          src.imageUrl?.startsWith('blob:') &&
          !stillUsed.has(src.imageUrl)
        ) {
          URL.revokeObjectURL(src.imageUrl);
        }
      })
    );
  };

  const handleDeleteScene = (id: string) => {
    const prev = scenesRef.current;
    if (prev.length <= 1) return;
    const next = prev.filter((s) => s.id !== id);
    setScenes(next);
    revokeUnusedBlobUrls(prev, next);
    if (activeSceneId === id) {
      setActiveSceneId(next[0].id);
    }
  };

  const handleUpdateSources = (sceneId: string, sources: SceneSource[]) => {
    const prev = scenesRef.current;
    const next = prev.map((sc) => (sc.id === sceneId ? { ...sc, sources } : sc));
    setScenes(next);
    revokeUnusedBlobUrls(prev, next);
  };

  const handleDeleteRecording = (id: string) => {
    recordingBlobsRef.current.delete(id);
    setRecordings((prev) => {
      const target = prev.find((r) => r.id === id);
      if (target) window.setTimeout(() => URL.revokeObjectURL(target.url), 500);
      return prev.filter((r) => r.id !== id);
    });
  };

  const handleSelectRecordingsDir = async () => {
    if (!isDesktop) return;
    try {
      const selected = await pickDirectoryDialog(
        recordingsDir || desktopPaths?.defaultRecordingsDir
      );
      if (!selected) return;
      const verified = await ensureDirectory(selected);
      setRecordingsDir(verified);
      setDesktopNotice(`Carpeta de grabaciones configurada: ${verified}`);
    } catch (err) {
      setDesktopNotice(
        err instanceof Error ? err.message : 'No se pudo configurar la carpeta seleccionada.'
      );
    }
  };

  const applyLoadedProject = (project: KadroProjectFile, sourceLabel: string) => {
    desktopHasOverridesRef.current = true;
    setOverrides((prev) => ({ ...prev, ...project.overrides }));
    const normalized = normalizeScenesFiltersWithReport(project.scenes);
    setScenes(normalized.scenes);
    setActiveSceneId(normalized.scenes[0].id);
    setFxConfigs((prev) => ({ ...prev, ...project.fxConfigs }));
    if (project.dawProject) {
      dawTracksRef.current.forEach((t) => {
        if (t.blobUrl) URL.revokeObjectURL(t.blobUrl);
      });
      audioEngineRef.current?.clearAllTracks();
      setDawProjectName(project.dawProject.name);
      setDawBpm(project.dawProject.bpm || 110);
      if (typeof project.dawProject.masterVolume === 'number') {
        setMasterVolume(project.dawProject.masterVolume);
        audioEngineRef.current?.setMasterVolume(project.dawProject.masterVolume);
      }
      setDawTracks(
        project.dawProject.tracks.map((t) => ({
          ...t,
          missingSource: true,
        }))
      );
    }
    setDesktopNotice(
      normalized.warnings.length > 0
        ? `Proyecto cargado: ${sourceLabel} — ${normalized.warnings.join(' | ')}`
        : `Proyecto cargado: ${sourceLabel}`
    );
  };

  const handleSaveProject = async () => {
    try {
      const dawSnapshot = sanitizeDawProjectForSave(
        {
          name: dawProjectName,
          bpm: dawBpm,
          masterVolume,
          sampleRateHz: overrides.sampleRateHz,
        },
        dawTracks
      );
      const payload = buildProjectPayload(overrides, scenes, fxConfigs, dawSnapshot);
      if (isDesktop) {
        const target = await saveProjectFileDialog(
          'sesion.kadro.json',
          desktopPaths?.defaultProjectsDir
        );
        if (!target) return;
        const savedPath = await saveProjectFile(target, payload);
        setDesktopNotice(`Proyecto guardado en: ${savedPath}`);
      } else {
        const name = await saveProjectFile('sesion.kadro.json', payload);
        setDesktopNotice(`Proyecto descargado como ${name}`);
      }
    } catch (err) {
      setDesktopNotice(
        err instanceof Error ? err.message : 'No se pudo guardar el archivo de proyecto.'
      );
    }
  };

  const handleOpenProjectDesktop = async () => {
    if (!isDesktop) return;
    try {
      const selected = await pickProjectFileDialog(desktopPaths?.defaultProjectsDir);
      if (!selected) return;
      const loaded = await loadProjectFile(selected);
      applyLoadedProject(loaded, selected);
    } catch (err) {
      setDesktopNotice(
        err instanceof Error ? err.message : 'No se pudo abrir el archivo de proyecto.'
      );
    }
  };

  const handleSaveRecordingToFolder = async (
    id: string
  ): Promise<{ ok: boolean; message: string }> => {
    const item = recordingsRef.current.find((r) => r.id === id);
    const blob = recordingBlobsRef.current.get(id);
    if (!item || !blob) {
      return {
        ok: false,
        message: 'No se encontró el video en memoria para guardarlo.',
      };
    }
    const targetDir = recordingsDir || desktopPaths?.defaultRecordingsDir || null;
    if (!targetDir) {
      return {
        ok: false,
        message: 'Configura primero una carpeta de grabaciones en Asistente Win10.',
      };
    }
    try {
      const bytes = new Uint8Array(await blob.arrayBuffer());
      const savedPath = await saveExportedFile(targetDir, item.filename, bytes, item.mimeType);
      return { ok: true, message: `Guardado en: ${savedPath}` };
    } catch (err) {
      return {
        ok: false,
        message:
          err instanceof Error ? err.message : 'No se pudo guardar el video en la carpeta.',
      };
    }
  };

  const handleRecoverIncomplete = async (
    manifestPath: string
  ): Promise<{ ok: boolean; message: string }> => {
    try {
      const res = await recoverIncompleteRecording(manifestPath);
      await refreshDiskAndIncomplete(recordingsDir);
      return { ok: true, message: `${res.note} (${res.recoveredPath})` };
    } catch (err) {
      return {
        ok: false,
        message:
          err instanceof Error ? err.message : 'No se pudo recuperar la grabación incompleta.',
      };
    }
  };

  const handleApplyHandycamPreset = () => {
    const presetCfg = VIDEO_EFFECT_PRESETS.handycam_easycap.config;
    setScenes((prev) =>
      prev.map((sc) =>
        sc.id !== activeSceneId
          ? sc
          : {
              ...sc,
              sources: sc.sources.map((src) =>
                src.kind === 'camera'
                  ? {
                      ...src,
                      effects: {
                        ...DEFAULT_VIDEO_EFFECTS,
                        ...(src.effects || {}),
                        ...presetCfg,
                      },
                    }
                  : src
              ),
            }
      )
    );
    setActiveTab('studio');
  };

  return (
    <div className="min-h-screen h-screen flex flex-col bg-[#0B0F17] text-slate-100 overflow-hidden">
      <TopBar
        activeTab={activeTab}
        onSelectTab={setActiveTab}
        isRecording={isRecording}
        recordingSeconds={recordingSeconds}
        recordingsCount={recordings.length}
        onToggleRecording={() => void handleToggleRecording()}
      />

      <div className={activeTab === 'studio' ? 'flex-1 flex flex-col min-h-0' : 'hidden'}>
        <StudioWorkspace
          profile={adaptiveProfile}
          scenes={scenes}
          activeSceneId={activeSceneId}
          onSelectScene={setActiveSceneId}
          onAddScene={handleAddScene}
          onDeleteScene={handleDeleteScene}
          onUpdateSources={handleUpdateSources}
          audioChannels={audioChannels}
          audioDevices={audioDevices}
          videoDevices={videoDevices}
          selectedCameraDeviceId={selectedCameraDeviceId}
          onSelectCameraDevice={(id) => void handleSelectCameraDevice(id)}
          onRefreshAudioDevices={() => void refreshMediaDevices()}
          onChangeChannel={handleChangeChannel}
          screenStream={screenStream}
          cameraStream={cameraStream}
          micActive={micActive}
          dawActive={dawActive}
          onToggleScreen={handleToggleScreen}
          onToggleCamera={handleToggleCamera}
          onToggleMic={handleToggleMic}
          onToggleDaw={handleToggleDaw}
          isRecording={isRecording}
          isPaused={isPaused}
          recordingSeconds={recordingSeconds}
          recordedBytes={recordedBytes}
          onTogglePause={handleTogglePause}
          onOpenWizard={() => setActiveTab('wizard')}
          onOpenMiniDaw={() => setActiveTab('daw')}
          isStudioVisible={activeTab === 'studio'}
          ecoMode={overrides.ecoMode}
          ecoResolution={overrides.ecoResolution}
          minimalUiWhileRecording={overrides.minimalUiWhileRecording}
          onToggleEcoMode={() =>
            setOverrides((prev) => ({
              ...prev,
              ecoMode: !prev.ecoMode,
              preferredFps: undefined,
              goal: !prev.ecoMode ? 'low_spec' : prev.goal,
            }))
          }
          onToggleEcoResolution={() =>
            setOverrides((prev) => ({
              ...prev,
              ecoResolution: prev.ecoResolution === '720p' ? '540p' : '720p',
              preferredFps: undefined,
            }))
          }
          readAudioDb={readAudioDb}
          canvasRef={canvasRef}
          captureError={captureError}
          onDismissError={() => setCaptureError(null)}
          recordingSnapshot={recordingSnapshot}
          recordingContainer={recordingContainer}
          onChangeRecordingContainer={setRecordingContainer}
          qsvStatus={mediaCaps?.qsvStatus ?? null}
          onToggleRecording={() => void handleToggleRecording()}
          recordingsCount={recordings.length}
          onOpenRecordings={() => setActiveTab('recordings')}
          onOpenStreaming={() => setActiveTab('streaming')}
          onOpenDiagnostics={() => setActiveTab('diagnostics')}
          isDesktop={isDesktop}
        />
      </div>

      <div className={activeTab === 'daw' ? 'flex-1 flex flex-col min-h-0' : 'hidden'}>
        <MiniDawView
          audioEngine={audioEngineRef.current}
          isDawVisible={activeTab === 'daw'}
          micActive={micActive}
          dawActive={dawActive}
          onToggleMic={() => void handleToggleMic()}
          onToggleDaw={() => void handleToggleDaw()}
          fxConfigs={fxConfigs}
          onChangeFxConfig={(targetId, next) =>
            setFxConfigs((prev) => ({
              ...prev,
              [targetId]: next,
            }))
          }
          masterVolume={masterVolume}
          onChangeMasterVolume={(vol) => {
            setMasterVolume(vol);
            audioEngineRef.current?.setMasterVolume(vol);
          }}
          tracks={dawTracks}
          onAddTrack={(trk) => {
            setDawTracks((prev) => [...prev, trk]);
            setFxConfigs((prev) => ({
              ...prev,
              [trk.id]: prev[trk.id] || createDefaultFxConfig(true),
            }));
          }}
          onUpdateTrack={(id, patch) =>
            setDawTracks((prev) =>
              prev.map((t) => (t.id === id ? { ...t, ...patch } : t))
            )
          }
          onReorderTrack={(id, direction) =>
            setDawTracks((prev) => reorderTracks(prev, id, direction))
          }
          onDeleteTrack={(id) => {
            audioEngineRef.current?.removeTrackBuffer(id);
            setDawTracks((prev) => {
              const target = prev.find((t) => t.id === id);
              if (target?.blobUrl) {
                const urlToRevoke = target.blobUrl;
                window.setTimeout(() => URL.revokeObjectURL(urlToRevoke), 500);
              }
              return prev.filter((t) => t.id !== id);
            });
            setFxConfigs((prev) => {
              const copy = { ...prev };
              delete copy[id];
              return copy;
            });
          }}
          isGlobalVideoRecording={isRecording}
          minimalUiWhileRecording={overrides.minimalUiWhileRecording}
          projectName={dawProjectName}
          onChangeProjectName={setDawProjectName}
          bpm={dawBpm}
          onChangeBpm={setDawBpm}
          isDesktop={isDesktop}
          recordingsDir={recordingsDir || desktopPaths?.defaultRecordingsDir || ''}
          mediaCaps={mediaCaps}
          onSaveProject={() => void handleSaveProject()}
          onOpenProject={() => {
            if (isDesktop) void handleOpenProjectDesktop();
            else setActiveTab('wizard');
          }}
        />
      </div>

      {activeTab === 'wizard' && (
        <Win10Wizard
          probe={probe}
          probing={probing}
          overrides={overrides}
          profile={adaptiveProfile}
          onChangeOverrides={(patch) => setOverrides((prev) => ({ ...prev, ...patch }))}
          onReprobe={() => void runProbe()}
          onApplyToStudio={() => setActiveTab('studio')}
          isDesktop={isDesktop}
          recordingsDir={recordingsDir}
          secretStatus={secretStatus}
          desktopNotice={desktopNotice}
          onSelectRecordingsDir={() => void handleSelectRecordingsDir()}
          onSaveProject={() => void handleSaveProject()}
          onOpenProjectDesktop={() => void handleOpenProjectDesktop()}
          onImportProject={(project, name) => applyLoadedProject(project, name)}
          onDesktopNotice={setDesktopNotice}
        />
      )}

      {activeTab === 'streaming' && (
        <StreamingView
          profile={adaptiveProfile}
          onGoToStudio={() => setActiveTab('studio')}
          onApplyHandycamPreset={handleApplyHandycamPreset}
          isDesktop={isDesktop}
          mediaCaps={mediaCaps}
          recordingsDir={recordingsDir || desktopPaths?.defaultRecordingsDir || ''}
          secretStatus={secretStatus}
          onGetLiveStream={async () => {
            const canvas = canvasRef.current;
            if (!canvas) return null;
            const videoStream = canvas.captureStream(adaptiveProfile.fps);
            const tracks: MediaStreamTrack[] = [...videoStream.getVideoTracks()];
            const mixedAudio = await audioEngineRef.current?.ensureReadyForRecording();
            if (mixedAudio) {
              tracks.push(...mixedAudio.getAudioTracks());
            }
            return new MediaStream(tracks);
          }}
        />
      )}

      {activeTab === 'recordings' && (
        <RecordingsView
          recordings={recordings}
          onDeleteRecording={handleDeleteRecording}
          onGoToStudio={() => setActiveTab('studio')}
          desktopRecordingsDir={isDesktop ? recordingsDir : null}
          onSaveToFolder={isDesktop ? handleSaveRecordingToFolder : undefined}
          incompleteRecordings={isDesktop ? incompleteRecordings : []}
          onRecoverIncomplete={isDesktop ? handleRecoverIncomplete : undefined}
        />
      )}

      {activeTab === 'diagnostics' && (
        <DiagnosticsView
          probe={probe}
          profile={adaptiveProfile}
          asioMode={overrides.asioMode}
          sampleRateHz={overrides.sampleRateHz}
          onChangeAsioMode={(asioMode) => setOverrides((prev) => ({ ...prev, asioMode }))}
          onApplySafeFallback={() => {
            setOverrides((prev) => applySafeMode720p30(prev));
          }}
        />
      )}
    </div>
  );
}
