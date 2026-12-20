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
  MediaDeviceOption,
  RecordingItem,
  SceneSource,
  StudioScene,
} from './types/studio';
import { createDefaultFxConfig, VST_CHAIN_PRESETS } from './utils/audioEffects';
import { StudioAudioEngine } from './utils/audioEngine';
import {
  computeAdaptiveProfile,
  enumerateMediaDevices,
  probeEnvironment,
} from './utils/hardwareProbe';
import { DEFAULT_VIDEO_EFFECTS, VIDEO_EFFECT_PRESETS } from './utils/videoEffects';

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

function loadInitialScenes(): StudioScene[] {
  try {
    const raw = localStorage.getItem(SCENES_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as StudioScene[];
      if (Array.isArray(parsed) && parsed.length > 0) return parsed;
    }
  } catch {
    // ignore storage errors
  }
  return DEFAULT_SCENES;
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
  const [scenes, setScenes] = useState<StudioScene[]>(loadInitialScenes);
  const [activeSceneId, setActiveSceneId] = useState<string>(() => loadInitialScenes()[0].id);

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
  const [fxConfigs, setFxConfigs] = useState<Record<FxTargetId, ChannelFxConfig>>(loadInitialFxRacks);
  const [masterVolume, setMasterVolume] = useState<number>(1);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const audioEngineRef = useRef<StudioAudioEngine | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const recordingStartDurationRef = useRef(0);

  if (!audioEngineRef.current) {
    audioEngineRef.current = new StudioAudioEngine();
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

    if (!hasStoredOverrides) {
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

  // Keep audio engine sampleRate synced with Cubase 5 profile
  useEffect(() => {
    audioEngineRef.current?.setSampleRate(overrides.sampleRateHz);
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

  // Cleanup on unmount
  useEffect(() => {
    return () => {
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

      const desktopChannel = audioChannels.find((c) => c.id === 'desktop');
      const hasDesktopAudio = audioEngineRef.current?.attachStream(
        'desktop',
        stream,
        desktopChannel?.volume ?? 0.9,
        desktopChannel?.muted ?? false,
        false
      );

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
    setCameraStream(stream);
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
    const chState = audioChannels.find((c) => c.id === channelId);
    const constraints: MediaTrackConstraints = {
      sampleRate: overrides.sampleRateHz,
      echoCancellation: dawRawMode ? false : echoCancellation,
      noiseSuppression: dawRawMode ? false : noiseSuppression,
      autoGainControl: dawRawMode ? false : true,
      channelCount: dawRawMode ? { ideal: 2 } : { ideal: 1 },
    };
    if (deviceId && deviceId !== 'default') {
      constraints.deviceId = { exact: deviceId };
    }

    const stream = await navigator.mediaDevices.getUserMedia({
      audio: constraints,
      video: false,
    });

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
    setAudioChannels((prev) =>
      prev.map((ch) => {
        if (ch.id !== id) return ch;
        const next = { ...ch, ...patch };
        audioEngineRef.current?.setChannelGain(id, next.volume, next.muted);

        const needsRestart =
          (id === 'mic' && micActive && (patch.noiseSuppression !== undefined || patch.deviceId !== undefined)) ||
          (id === 'daw' && dawActive && (patch.dawRawMode !== undefined || patch.deviceId !== undefined));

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

        return next;
      })
    );
  };

  const handleToggleRecording = () => {
    if (isRecording && recorderRef.current) {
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

    try {
      setCaptureError(null);
      const canvasStream = canvas.captureStream(adaptiveProfile.fps);
      const tracks: MediaStreamTrack[] = [...canvasStream.getVideoTracks()];

      const mixedAudio = audioEngineRef.current?.getMixedStream();
      const hasAnyAudio =
        micActive ||
        dawActive ||
        dawTracks.length > 0 ||
        Boolean(audioEngineRef.current?.hasActiveBus()) ||
        audioChannels.some((c) => c.id === 'desktop' && c.active);
      if (mixedAudio && hasAnyAudio) {
        tracks.push(...mixedAudio.getAudioTracks());
      }

      const combinedStream = new MediaStream(tracks);
      const mimeType = MediaRecorder.isTypeSupported(adaptiveProfile.mimeType)
        ? adaptiveProfile.mimeType
        : 'video/webm';

      const recorder = new MediaRecorder(combinedStream, {
        mimeType,
        videoBitsPerSecond: adaptiveProfile.videoBitrateKbps * 1000,
        audioBitsPerSecond: adaptiveProfile.audioBitrateKbps * 1000,
      });

      chunksRef.current = [];
      setRecordedBytes(0);
      setRecordingSeconds(0);
      recordingStartDurationRef.current = 0;

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) {
          chunksRef.current.push(ev.data);
          setRecordedBytes((b) => b + ev.data.size);
        }
      };

      recorder.onstop = () => {
        const blob = new Blob(chunksRef.current, { type: mimeType });
        const url = URL.createObjectURL(blob);
        const now = new Date();
        const stamp = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(
          now.getDate()
        ).padStart(2, '0')}_${String(now.getHours()).padStart(2, '0')}-${String(
          now.getMinutes()
        ).padStart(2, '0')}`;
        const ext = mimeType.includes('mp4') ? 'mp4' : 'webm';

        const item: RecordingItem = {
          id: `rec-${Date.now()}`,
          filename: `Kadro_${stamp}.${ext}`,
          url,
          blobSize: blob.size,
          durationSec: Math.max(1, recordingStartDurationRef.current),
          width: adaptiveProfile.canvasWidth,
          height: adaptiveProfile.canvasHeight,
          fps: adaptiveProfile.fps,
          mimeType,
          createdAt: now.toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' }),
        };

        setRecordings((prev) => [item, ...prev]);
        setActiveTab('recordings');
      };

      recorder.start(1000);
      recorderRef.current = recorder;
      setIsRecording(true);
      setIsPaused(false);
    } catch {
      setCaptureError(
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
    } else if (rec.state === 'paused') {
      rec.resume();
      setIsPaused(false);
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

  const handleDeleteScene = (id: string) => {
    setScenes((prev) => {
      if (prev.length <= 1) return prev;
      const next = prev.filter((s) => s.id !== id);
      if (activeSceneId === id) {
        setActiveSceneId(next[0].id);
      }
      return next;
    });
  };

  const handleUpdateSources = (sceneId: string, sources: SceneSource[]) => {
    setScenes((prev) =>
      prev.map((sc) => (sc.id === sceneId ? { ...sc, sources } : sc))
    );
  };

  const handleDeleteRecording = (id: string) => {
    setRecordings((prev) => {
      const target = prev.find((r) => r.id === id);
      if (target) URL.revokeObjectURL(target.url);
      return prev.filter((r) => r.id !== id);
    });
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
        onToggleRecording={handleToggleRecording}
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
              goal: !prev.ecoMode ? 'low_spec' : prev.goal,
            }))
          }
          onToggleEcoResolution={() =>
            setOverrides((prev) => ({
              ...prev,
              ecoResolution: prev.ecoResolution === '720p' ? '540p' : '720p',
            }))
          }
          readAudioDb={readAudioDb}
          canvasRef={canvasRef}
          captureError={captureError}
          onDismissError={() => setCaptureError(null)}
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
          onDeleteTrack={(id) => {
            audioEngineRef.current?.removeTrackBuffer(id);
            setDawTracks((prev) => {
              const target = prev.find((t) => t.id === id);
              if (target?.blobUrl) URL.revokeObjectURL(target.blobUrl);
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
        />
      )}

      {activeTab === 'streaming' && (
        <StreamingView
          profile={adaptiveProfile}
          onGoToStudio={() => setActiveTab('studio')}
          onApplyHandycamPreset={handleApplyHandycamPreset}
        />
      )}

      {activeTab === 'recordings' && (
        <RecordingsView
          recordings={recordings}
          onDeleteRecording={handleDeleteRecording}
          onGoToStudio={() => setActiveTab('studio')}
        />
      )}

      {activeTab === 'diagnostics' && (
        <DiagnosticsView
          probe={probe}
          asioMode={overrides.asioMode}
          sampleRateHz={overrides.sampleRateHz}
          onChangeAsioMode={(asioMode) => setOverrides((prev) => ({ ...prev, asioMode }))}
          onApplySafeFallback={() => {
            setOverrides((prev) => ({
              ...prev,
              goal: 'low_spec',
              gpuVendor: 'software',
              ramGb: 4,
              ecoMode: true,
            }));
          }}
        />
      )}
    </div>
  );
}
