import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  AudioWaveform,
  Camera,
  CameraOff,
  Eye,
  EyeOff,
  Image as ImageIcon,
  Lock,
  Maximize2,
  Mic,
  MicOff,
  Minimize2,
  Monitor,
  MonitorOff,
  Pause,
  Play,
  Plus,
  RefreshCw,
  SlidersHorizontal,
  Trash2,
  Type,
  Unlock,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type {
  AdaptiveProfile,
  AudioChannelId,
  AudioChannelState,
  MediaDeviceOption,
  PipelineStageState,
  RecordingContainer,
  RecordingEngineSnapshot,
  SceneSource,
  StudioScene,
  VideoEffectPreset,
  VideoEffectsConfig,
} from '../types/studio';
import { CONTAINER_OPTIONS } from '../utils/recordingEngine';
import {
  buildCanvasFilterString,
  DEFAULT_VIDEO_EFFECTS,
  renderChromaKeyedFrame,
  VIDEO_EFFECT_PRESETS,
} from '../utils/videoEffects';

interface StudioWorkspaceProps {
  profile: AdaptiveProfile;
  scenes: StudioScene[];
  activeSceneId: string;
  onSelectScene: (id: string) => void;
  onAddScene: (name: string) => void;
  onDeleteScene: (id: string) => void;
  onUpdateSources: (sceneId: string, sources: SceneSource[]) => void;
  audioChannels: AudioChannelState[];
  audioDevices: MediaDeviceOption[];
  videoDevices: MediaDeviceOption[];
  selectedCameraDeviceId: string;
  onSelectCameraDevice: (deviceId: string) => void;
  onRefreshAudioDevices: () => void;
  onChangeChannel: (id: AudioChannelId, patch: Partial<AudioChannelState>) => void;
  screenStream: MediaStream | null;
  cameraStream: MediaStream | null;
  micActive: boolean;
  dawActive: boolean;
  onToggleScreen: () => void;
  onToggleCamera: () => void;
  onToggleMic: () => void;
  onToggleDaw: () => void;
  isRecording: boolean;
  isPaused: boolean;
  recordingSeconds: number;
  recordedBytes: number;
  onTogglePause: () => void;
  onOpenWizard: () => void;
  onOpenMiniDaw?: () => void;
  isStudioVisible: boolean;
  ecoMode: boolean;
  ecoResolution: '720p' | '540p';
  minimalUiWhileRecording: boolean;
  onToggleEcoMode: () => void;
  onToggleEcoResolution: () => void;
  readAudioDb: (id: AudioChannelId) => number;
  canvasRef: React.RefObject<HTMLCanvasElement | null>;
  captureError: string | null;
  onDismissError: () => void;
  recordingSnapshot?: RecordingEngineSnapshot;
  recordingContainer?: RecordingContainer;
  onChangeRecordingContainer?: (container: RecordingContainer) => void;
  qsvStatus?: string | null;
}

const STAGE_LABEL: Record<PipelineStageState, string> = {
  idle: 'En espera',
  active: 'Activo',
  paused: 'Pausado',
  finalizing: 'Finalizando',
  error: 'Error',
  disconnected: 'Desconectado',
};

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

// Direct-DOM VU meter to avoid 15-20Hz React re-renders on low-spec CPUs
function AudioMeterBar({
  channel,
  isStudioVisible,
  pauseMeters,
  readAudioDb,
}: {
  channel: AudioChannelState;
  isStudioVisible: boolean;
  pauseMeters?: boolean;
  readAudioDb: (id: AudioChannelId) => number;
}) {
  const barRef = useRef<HTMLDivElement | null>(null);
  const labelRef = useRef<HTMLSpanElement | null>(null);

  useEffect(() => {
    if (!channel.active || channel.muted || !isStudioVisible || pauseMeters) {
      if (barRef.current) barRef.current.style.width = '0%';
      if (labelRef.current) {
        labelRef.current.textContent = channel.muted
          ? 'Silenciado'
          : pauseMeters && channel.active
            ? 'Ahorro CPU'
            : '-60 dB';
      }
      return;
    }

    const id = window.setInterval(() => {
      if (document.hidden) return;
      const db = readAudioDb(channel.id);
      const pct = Math.max(0, Math.min(100, ((db + 60) / 60) * 100));
      if (barRef.current) {
        barRef.current.style.width = `${pct.toFixed(1)}%`;
        barRef.current.className = `h-full ${
          db > -6 ? 'bg-red-500' : db > -18 ? 'bg-amber-400' : 'bg-emerald-500'
        }`;
      }
      if (labelRef.current) {
        labelRef.current.textContent = `${db.toFixed(0)} dB`;
      }
    }, 90);

    return () => window.clearInterval(id);
  }, [channel.active, channel.id, channel.muted, isStudioVisible, pauseMeters, readAudioDb]);

  return (
    <>
      <div className="flex items-center justify-between text-xs gap-2">
        <span className="font-medium text-slate-200 truncate">
          {channel.label}
          {!channel.active && (
            <span className="text-slate-500 font-normal ml-1.5">(inactivo)</span>
          )}
        </span>
        <span
          ref={labelRef}
          className="font-mono tabular-nums text-slate-400 shrink-0"
        >
          {channel.muted ? 'Silenciado' : '-60 dB'}
        </span>
      </div>
      <div className="h-2 w-full bg-[#070A10] border border-slate-800 rounded-sm overflow-hidden">
        <div
          ref={barRef}
          className="h-full bg-emerald-500"
          style={{ width: '0%' }}
        />
      </div>
    </>
  );
}

export function StudioWorkspace({
  profile,
  scenes,
  activeSceneId,
  onSelectScene,
  onAddScene,
  onDeleteScene,
  onUpdateSources,
  audioChannels,
  audioDevices,
  videoDevices,
  selectedCameraDeviceId,
  onSelectCameraDevice,
  onRefreshAudioDevices,
  onChangeChannel,
  screenStream,
  cameraStream,
  micActive,
  dawActive,
  onToggleScreen,
  onToggleCamera,
  onToggleMic,
  onToggleDaw,
  isRecording,
  isPaused,
  recordingSeconds,
  recordedBytes,
  onTogglePause,
  onOpenWizard,
  onOpenMiniDaw,
  isStudioVisible,
  ecoMode,
  ecoResolution,
  minimalUiWhileRecording,
  onToggleEcoMode,
  onToggleEcoResolution,
  readAudioDb,
  canvasRef,
  captureError,
  onDismissError,
  recordingSnapshot,
  recordingContainer = 'webm',
  onChangeRecordingContainer,
  qsvStatus = null,
}: StudioWorkspaceProps) {
  const activeScene = scenes.find((s) => s.id === activeSceneId) || scenes[0];
  const [selectedSourceId, setSelectedSourceId] = useState<string | null>(null);
  const [showSafeMargins, setShowSafeMargins] = useState(false);
  const [projectorMode, setProjectorMode] = useState(false);
  const [newSceneName, setNewSceneName] = useState('');
  const [showAddSceneInput, setShowAddSceneInput] = useState(false);

  const screenVideoRef = useRef<HTMLVideoElement | null>(null);
  const cameraVideoRef = useRef<HTMLVideoElement | null>(null);
  const chromaScratchRef = useRef<HTMLCanvasElement | null>(null);
  const loadedImagesRef = useRef<Map<string, HTMLImageElement>>(new Map());
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const dragStateRef = useRef<{
    sourceId: string;
    startClientX: number;
    startClientY: number;
    origX: number;
    origY: number;
  } | null>(null);

  const selectedSource =
    activeScene?.sources.find((s) => s.id === selectedSourceId) || null;

  // Bind streams to hidden video elements for canvas drawing
  useEffect(() => {
    if (!screenVideoRef.current) {
      const v = document.createElement('video');
      v.muted = true;
      v.playsInline = true;
      screenVideoRef.current = v;
    }
    const vid = screenVideoRef.current;
    if (screenStream) {
      vid.srcObject = screenStream;
      void vid.play().catch(() => undefined);
    } else {
      vid.srcObject = null;
    }
  }, [screenStream]);

  useEffect(() => {
    if (!cameraVideoRef.current) {
      const v = document.createElement('video');
      v.muted = true;
      v.playsInline = true;
      cameraVideoRef.current = v;
    }
    const vid = cameraVideoRef.current;
    if (cameraStream) {
      vid.srcObject = cameraStream;
      void vid.play().catch(() => undefined);
    } else {
      vid.srcObject = null;
    }
  }, [cameraStream]);

  // Cleanup hidden video elements, scratch canvas, and image cache on unmount
  useEffect(() => {
    const imagesMap = loadedImagesRef.current;
    return () => {
      if (screenVideoRef.current) {
        screenVideoRef.current.pause();
        screenVideoRef.current.srcObject = null;
        screenVideoRef.current = null;
      }
      if (cameraVideoRef.current) {
        cameraVideoRef.current.pause();
        cameraVideoRef.current.srcObject = null;
        cameraVideoRef.current = null;
      }
      chromaScratchRef.current = null;
      imagesMap.forEach((img) => {
        img.src = '';
      });
      imagesMap.clear();
    };
  }, []);

  // Preload active scene image sources & prune removed ones
  useEffect(() => {
    if (!activeScene) return;
    const activeUrls = new Set<string>();
    activeScene.sources.forEach((src) => {
      if (src.kind === 'image' && src.imageUrl) {
        activeUrls.add(src.imageUrl);
        if (!loadedImagesRef.current.has(src.imageUrl)) {
          const img = new Image();
          img.src = src.imageUrl;
          loadedImagesRef.current.set(src.imageUrl, img);
        }
      }
    });
    const referencedEverywhere = new Set<string>();
    scenes.forEach((sc) =>
      sc.sources.forEach((src) => {
        if (src.kind === 'image' && src.imageUrl) referencedEverywhere.add(src.imageUrl);
      })
    );
    loadedImagesRef.current.forEach((img, url) => {
      if (!activeUrls.has(url) && !referencedEverywhere.has(url)) {
        img.src = '';
        loadedImagesRef.current.delete(url);
      }
    });
  }, [activeScene, scenes]);

  // Smart Canvas Compositor Loop:
  // - Draws only once in static standby (0% CPU when no live camera/screen)
  // - Pauses automatically when hidden and not recording
  useEffect(() => {
    const hasLiveVideo = Boolean(
      (screenStream && activeScene?.sources.some((s) => s.kind === 'screen' && s.visible)) ||
        (cameraStream && activeScene?.sources.some((s) => s.kind === 'camera' && s.visible))
    );

    const drawFrame = () => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const ctx = canvas.getContext('2d', { alpha: false });
      if (!ctx) return;

      const cw = profile.canvasWidth;
      const ch = profile.canvasHeight;
      if (canvas.width !== cw || canvas.height !== ch) {
        canvas.width = cw;
        canvas.height = ch;
      }

      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = ecoMode ? 'low' : 'medium';
      ctx.fillStyle = '#080C12';
      ctx.fillRect(0, 0, cw, ch);

      if (!hasLiveVideo) {
        ctx.strokeStyle = 'rgba(148, 163, 184, 0.06)';
        ctx.lineWidth = 1;
        const step = Math.round(cw / 16);
        for (let x = step; x < cw; x += step) {
          ctx.beginPath();
          ctx.moveTo(x, 0);
          ctx.lineTo(x, ch);
          ctx.stroke();
        }
        for (let y = step; y < ch; y += step) {
          ctx.beginPath();
          ctx.moveTo(0, y);
          ctx.lineTo(cw, y);
          ctx.stroke();
        }
      }

      const ordered = [...(activeScene?.sources || [])].reverse();
      for (const source of ordered) {
        if (!source.visible) continue;

        const rx = source.x * cw;
        const ry = source.y * ch;
        const rw = source.w * cw;
        const rh = source.h * ch;

        ctx.save();
        ctx.globalAlpha = source.opacity;

        if (source.borderRadius > 0) {
          const r = Math.min(source.borderRadius, rw / 2, rh / 2);
          ctx.beginPath();
          ctx.roundRect(rx, ry, rw, rh, r);
          ctx.clip();
        }

        if (source.kind === 'color') {
          ctx.fillStyle = source.fillColor || '#111827';
          ctx.fillRect(rx, ry, rw, rh);
        } else if (source.kind === 'screen') {
          const vid = screenVideoRef.current;
          if (screenStream && vid && vid.readyState >= 2) {
            const vw = vid.videoWidth || cw;
            const vh = vid.videoHeight || ch;
            const cropPct = (source.effects?.cropOverscan || 0) / 100;
            const sx = vw * cropPct;
            const sy = vh * cropPct;
            const sw = Math.max(16, vw * (1 - cropPct * 2));
            const sh = Math.max(16, vh * (1 - cropPct * 2));

            const scale = Math.min(rw / sw, rh / sh);
            const dw = sw * scale;
            const dh = sh * scale;
            const dx = rx + (rw - dw) / 2;
            const dy = ry + (rh - dh) / 2;
            ctx.fillStyle = '#05070B';
            ctx.fillRect(rx, ry, rw, rh);
            const filterStr = buildCanvasFilterString(source.effects);
            if (filterStr !== 'none') ctx.filter = filterStr;
            ctx.drawImage(vid, sx, sy, sw, sh, dx, dy, dw, dh);
            if (filterStr !== 'none') ctx.filter = 'none';
          } else {
            ctx.fillStyle = '#0E141F';
            ctx.fillRect(rx, ry, rw, rh);
            ctx.strokeStyle = 'rgba(148, 163, 184, 0.2)';
            ctx.lineWidth = 2;
            ctx.strokeRect(rx + 1, ry + 1, rw - 2, rh - 2);
            ctx.fillStyle = '#94A3B8';
            ctx.font = `600 ${Math.round(cw * 0.016)}px "Plus Jakarta Sans", sans-serif`;
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(
              'Captura de pantalla inactiva — pulsa "Capturar pantalla"',
              rx + rw / 2,
              ry + rh / 2
            );
          }
        } else if (source.kind === 'camera') {
          const vid = cameraVideoRef.current;
          if (cameraStream && vid && vid.readyState >= 2) {
            const vw = vid.videoWidth || 640;
            const vh = vid.videoHeight || 480;
            const effects = source.effects;
            const cropPct = (effects?.cropOverscan || 0) / 100;
            const sx = vw * cropPct;
            const sy = vh * cropPct;
            const sw = Math.max(16, vw * (1 - cropPct * 2));
            const sh = Math.max(16, vh * (1 - cropPct * 2));

            const scale = Math.max(rw / sw, rh / sh);
            const dw = sw * scale;
            const dh = sh * scale;
            const dx = rx + (rw - dw) / 2;
            const dy = ry + (rh - dh) / 2;

            if (effects?.chromaKeyEnabled) {
              if (!chromaScratchRef.current) {
                chromaScratchRef.current = document.createElement('canvas');
              }
              const keyed = renderChromaKeyedFrame(
                vid,
                chromaScratchRef.current,
                sx,
                sy,
                sw,
                sh,
                effects
              );
              if (source.mirrored) {
                ctx.translate(rx + rw, ry);
                ctx.scale(-1, 1);
                ctx.drawImage(keyed, dx - rx, dy - ry, dw, dh);
              } else {
                ctx.drawImage(keyed, dx, dy, dw, dh);
              }
            } else {
              const filterStr = buildCanvasFilterString(effects);
              if (filterStr !== 'none') ctx.filter = filterStr;
              if (source.mirrored) {
                ctx.translate(rx + rw, ry);
                ctx.scale(-1, 1);
                ctx.drawImage(vid, sx, sy, sw, sh, dx - rx, dy - ry, dw, dh);
              } else {
                ctx.drawImage(vid, sx, sy, sw, sh, dx, dy, dw, dh);
              }
              if (filterStr !== 'none') ctx.filter = 'none';
            }
          } else {
            ctx.fillStyle = '#151D2B';
            ctx.fillRect(rx, ry, rw, rh);
            ctx.strokeStyle = 'rgba(59, 130, 246, 0.45)';
            ctx.lineWidth = 2;
            ctx.strokeRect(rx + 1, ry + 1, rw - 2, rh - 2);
            ctx.fillStyle = '#CBD5E1';
            ctx.font = `600 ${Math.max(13, Math.round(rw * 0.075))}px "Plus Jakarta Sans", sans-serif`;
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText('Cámara / Capturadora', rx + rw / 2, ry + rh / 2);
          }
        } else if (source.kind === 'image' && source.imageUrl) {
          const img = loadedImagesRef.current.get(source.imageUrl);
          if (img && img.complete && img.naturalWidth > 0) {
            const filterStr = buildCanvasFilterString(source.effects);
            if (filterStr !== 'none') ctx.filter = filterStr;
            ctx.drawImage(img, rx, ry, rw, rh);
            if (filterStr !== 'none') ctx.filter = 'none';
          }
        } else if (source.kind === 'text') {
          ctx.fillStyle = source.bgColor || 'rgba(15, 23, 42, 0.88)';
          ctx.fillRect(rx, ry, rw, rh);

          const padX = rw * 0.05;
          const titleSize = Math.max(16, Math.round(rh * 0.34));
          ctx.fillStyle = source.textColor || '#F8FAFC';
          ctx.font = `600 ${titleSize}px "Plus Jakarta Sans", sans-serif`;
          ctx.textAlign = 'left';
          ctx.textBaseline = 'middle';
          const hasSub = Boolean(source.textSubtitle?.trim());
          ctx.fillText(
            source.textContent || 'Título de escena',
            rx + padX,
            hasSub ? ry + rh * 0.36 : ry + rh * 0.5,
            rw - padX * 2
          );

          if (hasSub) {
            const subSize = Math.max(12, Math.round(rh * 0.21));
            ctx.fillStyle = '#94A3B8';
            ctx.font = `400 ${subSize}px "DM Sans", sans-serif`;
            ctx.fillText(
              source.textSubtitle || '',
              rx + padX,
              ry + rh * 0.72,
              rw - padX * 2
            );
          }
        }

        ctx.restore();
      }
    };

    // Always draw at least once so standby / edits reflect immediately
    drawFrame();

    // If no live streams and not recording, no need to burn CPU on an animation loop
    if (!hasLiveVideo && !isRecording) return;
    // If studio is hidden in another tab and not recording, pause loop
    if (!isStudioVisible && !isRecording) return;

    let rafId = 0;
    let lastDraw = 0;
    const effectiveFps = !isRecording && ecoMode ? Math.min(20, profile.fps) : profile.fps;
    const frameInterval = 1000 / effectiveFps;

    const renderLoop = (timestamp: number) => {
      rafId = requestAnimationFrame(renderLoop);
      if (document.hidden && !isRecording) return;
      if (timestamp - lastDraw < frameInterval * 0.9) return;
      lastDraw = timestamp;
      drawFrame();
    };

    rafId = requestAnimationFrame(renderLoop);
    return () => cancelAnimationFrame(rafId);
  }, [
    activeScene,
    cameraStream,
    canvasRef,
    ecoMode,
    isRecording,
    isStudioVisible,
    profile.canvasHeight,
    profile.canvasWidth,
    profile.fps,
    screenStream,
  ]);

  // Interactive drag on HTML overlay
  const handleOverlayPointerDown = (
    e: React.PointerEvent<HTMLDivElement>,
    source: SceneSource
  ) => {
    e.stopPropagation();
    setSelectedSourceId(source.id);
    if (source.locked) return;
    (e.currentTarget as HTMLDivElement).setPointerCapture(e.pointerId);
    dragStateRef.current = {
      sourceId: source.id,
      startClientX: e.clientX,
      startClientY: e.clientY,
      origX: source.x,
      origY: source.y,
    };
  };

  const handleOverlayPointerMove = (
    e: React.PointerEvent<HTMLDivElement>,
    containerEl: HTMLDivElement | null
  ) => {
    const drag = dragStateRef.current;
    if (!drag || !containerEl || !activeScene) return;
    const rect = containerEl.getBoundingClientRect();
    const dx = (e.clientX - drag.startClientX) / rect.width;
    const dy = (e.clientY - drag.startClientY) / rect.height;

    const updated = activeScene.sources.map((s) => {
      if (s.id !== drag.sourceId) return s;
      const nx = Math.max(0, Math.min(1 - s.w, drag.origX + dx));
      const ny = Math.max(0, Math.min(1 - s.h, drag.origY + dy));
      return { ...s, x: Number(nx.toFixed(3)), y: Number(ny.toFixed(3)) };
    });
    onUpdateSources(activeScene.id, updated);
  };

  const handleOverlayPointerUp = () => {
    dragStateRef.current = null;
  };

  const updateSelectedSource = (patch: Partial<SceneSource>) => {
    if (!activeScene || !selectedSource) return;
    const updated = activeScene.sources.map((s) =>
      s.id === selectedSource.id ? { ...s, ...patch } : s
    );
    onUpdateSources(activeScene.id, updated);
  };

  const moveSourceOrder = (index: number, delta: -1 | 1) => {
    if (!activeScene) return;
    const target = index + delta;
    if (target < 0 || target >= activeScene.sources.length) return;
    const copy = [...activeScene.sources];
    const [removed] = copy.splice(index, 1);
    copy.splice(target, 0, removed);
    onUpdateSources(activeScene.id, copy);
  };

  const addTextOverlay = () => {
    if (!activeScene) return;
    const newSrc: SceneSource = {
      id: `txt-${Date.now()}`,
      name: 'Rótulo inferior',
      kind: 'text',
      visible: true,
      locked: false,
      x: 0.04,
      y: 0.81,
      w: 0.42,
      h: 0.13,
      opacity: 0.96,
      borderRadius: 10,
      textContent: 'Presentación en vivo',
      textSubtitle: 'Grabado con Kadro Studio en Windows 10',
      textColor: '#F8FAFC',
      bgColor: 'rgba(15, 23, 42, 0.9)',
    };
    onUpdateSources(activeScene.id, [newSrc, ...activeScene.sources]);
    setSelectedSourceId(newSrc.id);
  };

  const handleUploadImage = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !activeScene) return;
    const url = URL.createObjectURL(file);
    const newSrc: SceneSource = {
      id: `img-${Date.now()}`,
      name: file.name.slice(0, 22),
      kind: 'image',
      visible: true,
      locked: false,
      x: 0.03,
      y: 0.04,
      w: 0.18,
      h: 0.18,
      opacity: 1,
      borderRadius: 8,
      imageUrl: url,
    };
    onUpdateSources(activeScene.id, [newSrc, ...activeScene.sources]);
    setSelectedSourceId(newSrc.id);
    e.target.value = '';
  };

  const applyCornerPreset = (corner: 'br' | 'bl' | 'tr' | 'full') => {
    if (!selectedSource) return;
    if (corner === 'full') {
      updateSelectedSource({ x: 0, y: 0, w: 1, h: 1, borderRadius: 0 });
    } else if (corner === 'br') {
      updateSelectedSource({ x: 0.72, y: 0.67, w: 0.25, h: 0.28, borderRadius: 14 });
    } else if (corner === 'bl') {
      updateSelectedSource({ x: 0.03, y: 0.67, w: 0.25, h: 0.28, borderRadius: 14 });
    } else if (corner === 'tr') {
      updateSelectedSource({ x: 0.72, y: 0.05, w: 0.25, h: 0.28, borderRadius: 14 });
    }
  };

  const viewportBoxRef = useRef<HTMLDivElement | null>(null);

  return (
    <div className="flex-1 flex flex-col min-h-0 overflow-y-auto">
      {/* Studio Quick Capture Toolbar */}
      <div className="border-b border-slate-800/80 bg-[#101622] px-6 py-2.5 flex flex-wrap items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={onToggleScreen}
            className={`inline-flex items-center gap-2 px-3 py-1.5 text-xs font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 ${
              screenStream
                ? 'bg-emerald-950/60 border-emerald-700/70 text-emerald-300 hover:bg-emerald-950'
                : 'bg-slate-800/70 border-slate-700 text-slate-200 hover:bg-slate-800'
            }`}
          >
            {screenStream ? <Monitor className="w-3.5 h-3.5" /> : <MonitorOff className="w-3.5 h-3.5" />}
            <span>{screenStream ? 'Pantalla activa' : 'Capturar pantalla'}</span>
          </button>

          <button
            type="button"
            onClick={onToggleCamera}
            className={`inline-flex items-center gap-2 px-3 py-1.5 text-xs font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 ${
              cameraStream
                ? 'bg-emerald-950/60 border-emerald-700/70 text-emerald-300 hover:bg-emerald-950'
                : 'bg-slate-800/70 border-slate-700 text-slate-200 hover:bg-slate-800'
            }`}
          >
            {cameraStream ? <Camera className="w-3.5 h-3.5" /> : <CameraOff className="w-3.5 h-3.5" />}
            <span>{cameraStream ? 'Cámara activa' : 'Activar cámara'}</span>
          </button>

          <button
            type="button"
            onClick={onToggleMic}
            className={`inline-flex items-center gap-2 px-3 py-1.5 text-xs font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 ${
              micActive
                ? 'bg-emerald-950/60 border-emerald-700/70 text-emerald-300 hover:bg-emerald-950'
                : 'bg-slate-800/70 border-slate-700 text-slate-200 hover:bg-slate-800'
            }`}
          >
            {micActive ? <Mic className="w-3.5 h-3.5" /> : <MicOff className="w-3.5 h-3.5" />}
            <span>{micActive ? 'Micrófono activo' : 'Conectar micrófono'}</span>
          </button>

          <button
            type="button"
            onClick={onToggleDaw}
            className={`inline-flex items-center gap-2 px-3 py-1.5 text-xs font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 ${
              dawActive
                ? 'bg-emerald-950/60 border-emerald-700/70 text-emerald-300 hover:bg-emerald-950'
                : 'bg-slate-800/70 border-slate-700 text-slate-200 hover:bg-slate-800'
            }`}
          >
            <AudioWaveform className="w-3.5 h-3.5" />
            <span>{dawActive ? 'Placa / DAW activa' : 'Conectar placa / DAW'}</span>
          </button>

          <span className="h-4 w-px bg-slate-800 mx-1 hidden sm:inline-block" />

          <button
            type="button"
            onClick={addTextOverlay}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md bg-slate-800/50 border border-slate-700/80 text-slate-300 hover:text-white hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
          >
            <Type className="w-3.5 h-3.5" />
            <span>Agregar rótulo</span>
          </button>

          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md bg-slate-800/50 border border-slate-700/80 text-slate-300 hover:text-white hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
          >
            <ImageIcon className="w-3.5 h-3.5" />
            <span>Agregar imagen</span>
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            className="hidden"
            onChange={handleUploadImage}
          />
        </div>

        {/* Clean unboxed profile metadata + 1-click Modo Eco */}
        <div className="flex flex-wrap items-center gap-3 text-xs text-slate-400">
          <button
            type="button"
            onClick={onToggleEcoMode}
            title="Reduce resolución, FPS y uso de CPU para PCs modestas o sesiones con Cubase 5"
            className={`px-2.5 py-1 rounded border text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
              ecoMode
                ? 'bg-emerald-950/60 border-emerald-700/70 text-emerald-300'
                : 'bg-slate-800/60 border-slate-700 text-slate-300 hover:text-white'
            }`}
          >
            {ecoMode ? 'Modo Eco activo' : 'Activar Modo Eco'}
          </button>
          {ecoMode && (
            <button
              type="button"
              onClick={onToggleEcoResolution}
              title="Alterna entre 720p y 540p ultra ligero para equipos Intel Core i3 sin gráfica dedicada"
              className="px-2 py-1 rounded border border-slate-700 bg-slate-800/70 hover:bg-slate-800 text-slate-200 font-mono text-xs transition-colors whitespace-nowrap shrink-0"
            >
              {ecoResolution === '540p' ? '540p (i3)' : '720p'}
            </button>
          )}
          <span aria-hidden="true">·</span>
          <span className="font-mono tabular-nums text-slate-300">
            {profile.outputWidth} × {profile.outputHeight}
          </span>
          <span aria-hidden="true">·</span>
          <span className="font-mono tabular-nums">{profile.fps} fps</span>
          <span aria-hidden="true">·</span>
          <span className="truncate max-w-[180px]">{profile.encoderLabel}</span>
          <span aria-hidden="true">·</span>
          <button
            type="button"
            onClick={onOpenWizard}
            className="inline-flex items-center gap-1 text-blue-400 hover:text-blue-300 font-medium whitespace-nowrap shrink-0"
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
            <span>Ajustar perfil</span>
          </button>
        </div>
      </div>

      {captureError && (
        <div className="bg-amber-950/50 border-b border-amber-700/60 px-6 py-2.5 flex items-center justify-between gap-4 text-xs text-amber-200">
          <span>{captureError}</span>
          <button
            type="button"
            onClick={onDismissError}
            className="text-amber-300 hover:text-white font-medium whitespace-nowrap shrink-0"
          >
            Cerrar aviso
          </button>
        </div>
      )}

      {/* Main Studio Area: Center Canvas + Right Inspector */}
      <div className="flex-1 grid grid-cols-1 xl:grid-cols-[1fr_320px] min-h-0">
        {/* Left/Center Column: Viewport + Bottom OBS Docks */}
        <div className="flex flex-col min-w-0 border-r border-slate-800/80">
          {/* Canvas Preview Stage */}
          <div className="bg-[#070A10] px-6 py-5 flex flex-col items-center justify-center border-b border-slate-800/80">
            <div className="w-full max-w-4xl">
              <div className="flex items-center justify-between mb-2 text-xs text-slate-400">
                <div className="flex items-center gap-2">
                  <span className="font-medium text-slate-200">
                    Escena activa: {activeScene?.name}
                  </span>
                  {isRecording && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="text-red-400 font-medium">
                        {isPaused ? 'Grabación en pausa' : 'Grabando'}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono tabular-nums text-slate-300">
                        {formatBytes(recordedBytes)}
                      </span>
                    </>
                  )}
                </div>

                <div className="flex items-center gap-4">
                  {isRecording && (
                    <button
                      type="button"
                      onClick={onTogglePause}
                      className="inline-flex items-center gap-1.5 text-slate-300 hover:text-white font-medium"
                    >
                      {isPaused ? <Play className="w-3.5 h-3.5" /> : <Pause className="w-3.5 h-3.5" />}
                      <span>{isPaused ? 'Reanudar' : 'Pausar'}</span>
                    </button>
                  )}
                  <label className="inline-flex items-center gap-1.5 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={showSafeMargins}
                      onChange={(e) => setShowSafeMargins(e.target.checked)}
                      className="rounded border-slate-600 bg-slate-900 text-blue-600 focus:ring-blue-500"
                    />
                    <span>Guías de encuadre</span>
                  </label>
                  <button
                    type="button"
                    onClick={() => setProjectorMode((p) => !p)}
                    className="inline-flex items-center gap-1.5 text-slate-300 hover:text-white font-medium whitespace-nowrap"
                    title="Muestra solo el lienzo limpio para compartir en YouTube Web / StreamYard"
                  >
                    {projectorMode ? (
                      <Minimize2 className="w-3.5 h-3.5" />
                    ) : (
                      <Maximize2 className="w-3.5 h-3.5" />
                    )}
                    <span>{projectorMode ? 'Salir de proyector' : 'Ventana limpia'}</span>
                  </button>
                </div>
              </div>

              {/* 16:9 Canvas Wrapper (or full viewport in clean projector mode) */}
              <div
                ref={viewportBoxRef}
                onClick={() => setSelectedSourceId(null)}
                className={
                  projectorMode
                    ? 'fixed inset-0 z-50 bg-black flex items-center justify-center p-4 select-none'
                    : 'relative w-full aspect-video bg-[#05070B] border border-slate-800 rounded-md overflow-hidden select-none'
                }
              >
                {projectorMode && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setProjectorMode(false);
                    }}
                    className="absolute top-4 right-4 z-50 inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-slate-900/80 hover:bg-slate-800 text-slate-200 border border-slate-700 rounded-md"
                  >
                    <Minimize2 className="w-3.5 h-3.5" />
                    <span>Salir de ventana limpia</span>
                  </button>
                )}

                <canvas
                  ref={canvasRef}
                  className={
                    projectorMode
                      ? 'max-w-full max-h-full aspect-video object-contain'
                      : 'w-full h-full block object-contain'
                  }
                />

                {/* Safe margin guide overlay (not recorded) */}
                {showSafeMargins && !projectorMode && (
                  <div className="pointer-events-none absolute inset-[5%] border border-dashed border-slate-400/35" />
                )}

                {/* Interactive selection & drag handles overlay (hidden in projector mode) */}
                {!projectorMode && (
                  <div className="absolute inset-0">
                    {[...(activeScene?.sources || [])].reverse().map((src) => {
                      if (!src.visible) return null;
                      const isSelected = selectedSourceId === src.id;
                      return (
                        <div
                          key={src.id}
                          onPointerDown={(e) => handleOverlayPointerDown(e, src)}
                          onPointerMove={(e) =>
                            handleOverlayPointerMove(e, viewportBoxRef.current)
                          }
                          onPointerUp={handleOverlayPointerUp}
                          style={{
                            left: `${src.x * 100}%`,
                            top: `${src.y * 100}%`,
                            width: `${src.w * 100}%`,
                            height: `${src.h * 100}%`,
                          }}
                          className={`absolute transition-shadow ${
                            src.locked ? 'cursor-default' : 'cursor-move'
                          } ${
                            isSelected
                              ? 'ring-2 ring-blue-500 bg-blue-500/5'
                              : 'hover:ring-1 hover:ring-slate-400/50'
                          }`}
                        >
                          {isSelected && (
                            <span className="absolute -top-6 left-0 px-1.5 py-0.5 text-[11px] font-medium bg-blue-600 text-white rounded-sm whitespace-nowrap pointer-events-none">
                              {src.name}
                            </span>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* OBS-style Bottom Docks: Escenas | Fuentes | Mezclador de Audio */}
          <div className="grid grid-cols-1 md:grid-cols-3 divide-y md:divide-y-0 md:divide-x divide-slate-800/80 bg-[#0E131D] flex-1 min-h-[250px]">
            {/* Dock 1: Escenas */}
            <section className="p-4 flex flex-col min-h-0">
              <div className="flex items-center justify-between mb-3">
                <h2 className="text-xs font-semibold tracking-wide text-slate-300">
                  Escenas
                </h2>
                <button
                  type="button"
                  onClick={() => setShowAddSceneInput((v) => !v)}
                  className="inline-flex items-center gap-1 text-xs text-blue-400 hover:text-blue-300 font-medium"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Nueva</span>
                </button>
              </div>

              {showAddSceneInput && (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (newSceneName.trim()) {
                      onAddScene(newSceneName.trim());
                      setNewSceneName('');
                      setShowAddSceneInput(false);
                    }
                  }}
                  className="flex items-center gap-2 mb-3"
                >
                  <input
                    type="text"
                    value={newSceneName}
                    onChange={(e) => setNewSceneName(e.target.value)}
                    placeholder="Nombre de escena..."
                    className="flex-1 min-w-0 px-2.5 py-1.5 text-xs bg-[#090D14] border border-slate-700 rounded text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-blue-500"
                  />
                  <button
                    type="submit"
                    className="px-2.5 py-1.5 text-xs font-medium bg-blue-600 hover:bg-blue-500 text-white rounded whitespace-nowrap"
                  >
                    Crear
                  </button>
                </form>
              )}

              <div className="space-y-1 overflow-y-auto flex-1">
                {scenes.map((scene) => {
                  const active = scene.id === activeSceneId;
                  return (
                    <div
                      key={scene.id}
                      className={`group flex items-center justify-between px-3 py-2 rounded text-xs transition-colors ${
                        active
                          ? 'bg-blue-600/20 text-white border border-blue-500/40'
                          : 'text-slate-300 hover:bg-slate-800/60 border border-transparent'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          onSelectScene(scene.id);
                          setSelectedSourceId(null);
                        }}
                        className="flex-1 text-left font-medium truncate"
                      >
                        {scene.name}
                      </button>
                      {scenes.length > 1 && (
                        <button
                          type="button"
                          onClick={() => onDeleteScene(scene.id)}
                          aria-label={`Eliminar escena ${scene.name}`}
                          className="opacity-0 group-hover:opacity-100 text-slate-400 hover:text-red-400 p-0.5 transition-opacity"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            </section>

            {/* Dock 2: Fuentes */}
            <section className="p-4 flex flex-col min-h-0">
              <div className="flex items-center justify-between mb-3">
                <h2 className="text-xs font-semibold tracking-wide text-slate-300">
                  Fuentes de la escena
                </h2>
                <span className="text-xs text-slate-500 font-mono tabular-nums">
                  {activeScene?.sources.length || 0} capas
                </span>
              </div>

              <div className="space-y-1 overflow-y-auto flex-1">
                {activeScene?.sources.map((src, idx) => {
                  const isSel = selectedSourceId === src.id;
                  return (
                    <div
                      key={src.id}
                      onClick={() => setSelectedSourceId(src.id)}
                      className={`flex items-center justify-between gap-2 px-2.5 py-1.5 rounded text-xs cursor-pointer transition-colors ${
                        isSel
                          ? 'bg-slate-800 text-white border border-slate-600'
                          : 'text-slate-300 hover:bg-slate-800/50 border border-transparent'
                      }`}
                    >
                      <span className="truncate flex-1 font-medium">
                        {src.name}
                      </span>

                      <div
                        className="flex items-center gap-1 shrink-0"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <button
                          type="button"
                          onClick={() => moveSourceOrder(idx, -1)}
                          disabled={idx === 0}
                          aria-label="Subir capa"
                          className="p-1 text-slate-400 hover:text-white disabled:opacity-30"
                        >
                          <ArrowUp className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => moveSourceOrder(idx, 1)}
                          disabled={idx === activeScene.sources.length - 1}
                          aria-label="Bajar capa"
                          className="p-1 text-slate-400 hover:text-white disabled:opacity-30"
                        >
                          <ArrowDown className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            const updated = activeScene.sources.map((s) =>
                              s.id === src.id ? { ...s, visible: !s.visible } : s
                            );
                            onUpdateSources(activeScene.id, updated);
                          }}
                          aria-label={src.visible ? 'Ocultar fuente' : 'Mostrar fuente'}
                          className={`p-1 ${
                            src.visible ? 'text-slate-300 hover:text-white' : 'text-slate-600 hover:text-slate-400'
                          }`}
                        >
                          {src.visible ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            const updated = activeScene.sources.map((s) =>
                              s.id === src.id ? { ...s, locked: !s.locked } : s
                            );
                            onUpdateSources(activeScene.id, updated);
                          }}
                          aria-label={src.locked ? 'Desbloquear posición' : 'Bloquear posición'}
                          className={`p-1 ${
                            src.locked ? 'text-amber-400' : 'text-slate-500 hover:text-slate-300'
                          }`}
                        >
                          {src.locked ? <Lock className="w-3.5 h-3.5" /> : <Unlock className="w-3.5 h-3.5" />}
                        </button>
                        {(src.kind === 'text' || src.kind === 'image') && (
                          <button
                            type="button"
                            onClick={() => {
                              const updated = activeScene.sources.filter((s) => s.id !== src.id);
                              onUpdateSources(activeScene.id, updated);
                              if (selectedSourceId === src.id) setSelectedSourceId(null);
                            }}
                            aria-label="Eliminar fuente"
                            className="p-1 text-slate-500 hover:text-red-400"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>

            {/* Dock 3: Mezclador de Audio en tiempo real */}
            <section className="p-4 flex flex-col min-h-0">
              <div className="flex items-center justify-between mb-3">
                <h2 className="text-xs font-semibold tracking-wide text-slate-300">
                  Mezclador de audio
                </h2>
                <div className="flex items-center gap-2.5">
                  {onOpenMiniDaw && (
                    <button
                      type="button"
                      onClick={onOpenMiniDaw}
                      className="text-[11px] font-medium text-blue-400 hover:text-blue-300 whitespace-nowrap"
                    >
                      FX / Mini DAW
                    </button>
                  )}
                  <span className="text-xs text-slate-500 font-mono tabular-nums">
                    {profile.sampleRateHz > 0
                      ? `${(profile.sampleRateHz / 1000).toFixed(1)} kHz`
                      : 'Auto'}
                  </span>
                  <button
                    type="button"
                    onClick={onRefreshAudioDevices}
                    title="Actualizar lista de placas USB / ASIO"
                    className="text-slate-400 hover:text-white transition-colors"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              <div className="space-y-4 overflow-y-auto pr-1">
                {audioChannels.map((ch) => (
                    <div key={ch.id} className="space-y-1.5">
                      <AudioMeterBar
                        channel={ch}
                        isStudioVisible={isStudioVisible}
                        pauseMeters={isRecording && minimalUiWhileRecording}
                        readAudioDb={readAudioDb}
                      />

                      <div className="flex items-center gap-3 pt-0.5">
                        <button
                          type="button"
                          onClick={() => onChangeChannel(ch.id, { muted: !ch.muted })}
                          aria-label={ch.muted ? `Activar ${ch.label}` : `Silenciar ${ch.label}`}
                          className={`p-1.5 rounded border transition-colors ${
                            ch.muted
                              ? 'bg-red-950/60 border-red-800/70 text-red-400'
                              : 'bg-slate-800/70 border-slate-700 text-slate-300 hover:text-white'
                          }`}
                        >
                          {ch.muted ? <VolumeX className="w-3.5 h-3.5" /> : <Volume2 className="w-3.5 h-3.5" />}
                        </button>

                        <input
                          type="range"
                          min={0}
                          max={1.5}
                          step={0.05}
                          value={ch.volume}
                          onChange={(e) =>
                            onChangeChannel(ch.id, { volume: parseFloat(e.target.value) })
                          }
                          aria-label={`Volumen de ${ch.label}`}
                          className="studio-slider flex-1"
                        />

                        <span className="font-mono tabular-nums text-xs text-slate-400 w-10 text-right">
                          {Math.round(ch.volume * 100)}%
                        </span>
                      </div>

                      {(ch.id === 'mic' || ch.id === 'daw') && (
                        <div className="space-y-1.5 pt-0.5">
                          <select
                            value={ch.deviceId}
                            onChange={(e) =>
                              onChangeChannel(ch.id, { deviceId: e.target.value })
                            }
                            aria-label={`Dispositivo para ${ch.label}`}
                            className="w-full px-2 py-1 text-[11px] bg-[#090D14] border border-slate-800 rounded text-slate-300 focus:outline-none focus:border-blue-500"
                          >
                            <option value="default">Dispositivo predeterminado de Windows</option>
                            {audioDevices.map((dev) => (
                              <option key={dev.deviceId} value={dev.deviceId}>
                                {dev.label}
                              </option>
                            ))}
                          </select>

                          {ch.id === 'mic' && (
                            <label className="inline-flex items-center gap-2 text-[11px] text-slate-400 cursor-pointer">
                              <input
                                type="checkbox"
                                checked={ch.noiseSuppression}
                                onChange={(e) =>
                                  onChangeChannel('mic', { noiseSuppression: e.target.checked })
                                }
                                className="rounded border-slate-600 bg-slate-900 text-blue-600 focus:ring-blue-500"
                              />
                              <span>Supresión de ruido ambiental</span>
                            </label>
                          )}

                          {ch.id === 'daw' && (
                            <label className="inline-flex items-center gap-2 text-[11px] text-slate-400 cursor-pointer">
                              <input
                                type="checkbox"
                                checked={ch.dawRawMode}
                                onChange={(e) =>
                                  onChangeChannel('daw', { dawRawMode: e.target.checked })
                                }
                                className="rounded border-slate-600 bg-slate-900 text-blue-600 focus:ring-blue-500"
                              />
                              <span>Modo DAW limpio (sin filtros de voz)</span>
                            </label>
                          )}
                        </div>
                      )}
                    </div>
                ))}
              </div>
            </section>
          </div>
        </div>

        {/* Right Column: Inspector de capa & Controles rápidos */}
        <aside className="bg-[#0E131D] p-5 flex flex-col gap-6 overflow-y-auto">
          <div>
            <h2 className="text-sm font-semibold text-slate-100 mb-1">
              Inspector de capa
            </h2>
            <p className="text-xs text-slate-400 leading-relaxed">
              Haz clic sobre cualquier capa en el lienzo o en la lista de fuentes para ajustar su encuadre.
            </p>
          </div>

          {selectedSource ? (
            <div className="space-y-5 border-t border-slate-800/80 pt-4">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-slate-200 truncate">
                  {selectedSource.name}
                </span>
                <span className="text-xs text-slate-500">
                  {selectedSource.locked ? 'Bloqueada' : 'Editable'}
                </span>
              </div>

              {/* Quick position presets */}
              <div>
                <span className="block text-xs text-slate-400 mb-2">
                  Encuadre rápido
                </span>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => applyCornerPreset('br')}
                    className="px-2.5 py-1.5 text-xs bg-slate-800/70 hover:bg-slate-800 border border-slate-700 rounded text-slate-200"
                  >
                    Inf. derecha
                  </button>
                  <button
                    type="button"
                    onClick={() => applyCornerPreset('bl')}
                    className="px-2.5 py-1.5 text-xs bg-slate-800/70 hover:bg-slate-800 border border-slate-700 rounded text-slate-200"
                  >
                    Inf. izquierda
                  </button>
                  <button
                    type="button"
                    onClick={() => applyCornerPreset('tr')}
                    className="px-2.5 py-1.5 text-xs bg-slate-800/70 hover:bg-slate-800 border border-slate-700 rounded text-slate-200"
                  >
                    Sup. derecha
                  </button>
                  <button
                    type="button"
                    onClick={() => applyCornerPreset('full')}
                    className="px-2.5 py-1.5 text-xs bg-slate-800/70 hover:bg-slate-800 border border-slate-700 rounded text-slate-200"
                  >
                    Pantalla completa
                  </button>
                </div>
              </div>

              {/* Scale slider */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="text-slate-400">Tamaño (ancho)</span>
                  <span className="font-mono tabular-nums text-slate-200">
                    {Math.round(selectedSource.w * 100)}%
                  </span>
                </div>
                <input
                  type="range"
                  min={0.12}
                  max={1}
                  step={0.02}
                  value={selectedSource.w}
                  onChange={(e) => {
                    const nw = parseFloat(e.target.value);
                    const ratio = selectedSource.h / selectedSource.w;
                    const nh = Math.min(1, nw * ratio);
                    updateSelectedSource({
                      w: Number(nw.toFixed(3)),
                      h: Number(nh.toFixed(3)),
                      x: Math.min(selectedSource.x, 1 - nw),
                      y: Math.min(selectedSource.y, 1 - nh),
                    });
                  }}
                  className="studio-slider w-full"
                />
              </div>

              {/* Opacity slider */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="text-slate-400">Opacidad</span>
                  <span className="font-mono tabular-nums text-slate-200">
                    {Math.round(selectedSource.opacity * 100)}%
                  </span>
                </div>
                <input
                  type="range"
                  min={0.1}
                  max={1}
                  step={0.05}
                  value={selectedSource.opacity}
                  onChange={(e) =>
                    updateSelectedSource({ opacity: parseFloat(e.target.value) })
                  }
                  className="studio-slider w-full"
                />
              </div>

              {/* Border radius slider */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="text-slate-400">Bordes redondeados</span>
                  <span className="font-mono tabular-nums text-slate-200">
                    {selectedSource.borderRadius} px
                  </span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={48}
                  step={2}
                  value={selectedSource.borderRadius}
                  onChange={(e) =>
                    updateSelectedSource({ borderRadius: parseInt(e.target.value, 10) })
                  }
                  className="studio-slider w-full"
                />
              </div>

              {selectedSource.kind === 'camera' && (
                <div className="space-y-3 border-t border-slate-800/80 pt-4">
                  <div>
                    <label className="block text-xs text-slate-400 mb-1.5">
                      Dispositivo de cámara / capturadora USB
                    </label>
                    <select
                      value={selectedCameraDeviceId}
                      onChange={(e) => onSelectCameraDevice(e.target.value)}
                      className="w-full px-2.5 py-1.5 text-xs bg-[#090D14] border border-slate-700 rounded text-slate-100 focus:outline-none focus:border-blue-500"
                    >
                      <option value="default">Cámara predeterminada (PC / USB)</option>
                      {videoDevices.map((vd) => (
                        <option key={vd.deviceId} value={vd.deviceId}>
                          {vd.label}
                        </option>
                      ))}
                    </select>
                  </div>

                  <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={Boolean(selectedSource.mirrored)}
                      onChange={(e) =>
                        updateSelectedSource({ mirrored: e.target.checked })
                      }
                      className="rounded border-slate-600 bg-slate-900 text-blue-600"
                    />
                    <span>Voltear cámara horizontalmente (espejo)</span>
                  </label>
                </div>
              )}

              {(selectedSource.kind === 'camera' ||
                selectedSource.kind === 'screen' ||
                selectedSource.kind === 'image') && (() => {
                const eff: VideoEffectsConfig = {
                  ...DEFAULT_VIDEO_EFFECTS,
                  ...(selectedSource.effects || {}),
                };
                const updateEffects = (patch: Partial<VideoEffectsConfig>) => {
                  updateSelectedSource({
                    effects: { ...eff, ...patch },
                  });
                };

                return (
                  <div className="space-y-3.5 border-t border-slate-800/80 pt-4">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-semibold text-slate-200">
                        Efectos de video en vivo
                      </span>
                      <button
                        type="button"
                        onClick={() => updateSelectedSource({ effects: { ...DEFAULT_VIDEO_EFFECTS } })}
                        className="text-[11px] text-blue-400 hover:text-blue-300"
                      >
                        Restablecer
                      </button>
                    </div>

                    <div>
                      <label className="block text-[11px] text-slate-400 mb-1">
                        Perfil de imagen rápido
                      </label>
                      <select
                        value={eff.preset}
                        onChange={(e) => {
                          const key = e.target.value as VideoEffectPreset;
                          const presetCfg = VIDEO_EFFECT_PRESETS[key]?.config || {};
                          updateEffects(presetCfg);
                        }}
                        className="w-full px-2.5 py-1.5 text-xs bg-[#090D14] border border-slate-700 rounded text-slate-100 focus:outline-none focus:border-blue-500"
                      >
                        {(Object.keys(VIDEO_EFFECT_PRESETS) as VideoEffectPreset[]).map((k) => (
                          <option key={k} value={k}>
                            {VIDEO_EFFECT_PRESETS[k].label}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className="space-y-1">
                      <div className="flex justify-between text-[11px]">
                        <span className="text-slate-400">Brillo</span>
                        <span className="font-mono tabular-nums text-slate-200">{eff.brightness}%</span>
                      </div>
                      <input
                        type="range"
                        min={60}
                        max={150}
                        step={2}
                        value={eff.brightness}
                        onChange={(e) => updateEffects({ preset: 'none', brightness: parseInt(e.target.value, 10) })}
                        className="studio-slider w-full"
                      />
                    </div>

                    <div className="space-y-1">
                      <div className="flex justify-between text-[11px]">
                        <span className="text-slate-400">Contraste</span>
                        <span className="font-mono tabular-nums text-slate-200">{eff.contrast}%</span>
                      </div>
                      <input
                        type="range"
                        min={60}
                        max={160}
                        step={2}
                        value={eff.contrast}
                        onChange={(e) => updateEffects({ preset: 'none', contrast: parseInt(e.target.value, 10) })}
                        className="studio-slider w-full"
                      />
                    </div>

                    <div className="space-y-1">
                      <div className="flex justify-between text-[11px]">
                        <span className="text-slate-400">Saturación de color</span>
                        <span className="font-mono tabular-nums text-slate-200">{eff.saturation}%</span>
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={180}
                        step={2}
                        value={eff.saturation}
                        onChange={(e) => updateEffects({ preset: 'none', saturation: parseInt(e.target.value, 10) })}
                        className="studio-slider w-full"
                      />
                    </div>

                    <div className="space-y-1">
                      <div className="flex justify-between text-[11px]">
                        <span className="text-slate-400">Recorte bordes (EasyCap / analógico)</span>
                        <span className="font-mono tabular-nums text-slate-200">{eff.cropOverscan}%</span>
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={14}
                        step={1}
                        value={eff.cropOverscan}
                        onChange={(e) => updateEffects({ cropOverscan: parseInt(e.target.value, 10) })}
                        className="studio-slider w-full"
                      />
                    </div>

                    <div className="space-y-1">
                      <div className="flex justify-between text-[11px]">
                        <span className="text-slate-400">Suavizado / Desenfoque</span>
                        <span className="font-mono tabular-nums text-slate-200">{eff.blur} px</span>
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={8}
                        step={1}
                        value={eff.blur}
                        onChange={(e) => updateEffects({ blur: parseInt(e.target.value, 10) })}
                        className="studio-slider w-full"
                      />
                    </div>

                    {selectedSource.kind === 'camera' && (
                      <div className="space-y-2.5 pt-1 border-t border-slate-800/70">
                        <label className="flex items-center gap-2 text-xs text-slate-200 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={eff.chromaKeyEnabled}
                            onChange={(e) => updateEffects({ chromaKeyEnabled: e.target.checked })}
                            className="rounded border-slate-600 bg-slate-900 text-blue-600"
                          />
                          <span>Chroma Key (quitar fondo verde/azul)</span>
                        </label>

                        {eff.chromaKeyEnabled && (
                          <div className="space-y-2 pl-5">
                            <div className="flex items-center gap-2 text-[11px]">
                              <button
                                type="button"
                                onClick={() => updateEffects({ chromaKeyColor: '#00b140' })}
                                className={`px-2 py-1 rounded border ${
                                  eff.chromaKeyColor === '#00b140'
                                    ? 'bg-emerald-950/60 border-emerald-500 text-emerald-200'
                                    : 'bg-slate-900 border-slate-700 text-slate-400'
                                }`}
                              >
                                Fondo verde
                              </button>
                              <button
                                type="button"
                                onClick={() => updateEffects({ chromaKeyColor: '#0047bb' })}
                                className={`px-2 py-1 rounded border ${
                                  eff.chromaKeyColor === '#0047bb'
                                    ? 'bg-blue-950/60 border-blue-500 text-blue-200'
                                    : 'bg-slate-900 border-slate-700 text-slate-400'
                                }`}
                              >
                                Fondo azul
                              </button>
                            </div>
                            <div className="space-y-1">
                              <div className="flex justify-between text-[11px]">
                                <span className="text-slate-400">Similitud de recorte</span>
                                <span className="font-mono tabular-nums text-slate-200">{eff.chromaSimilarity}</span>
                              </div>
                              <input
                                type="range"
                                min={15}
                                max={85}
                                step={1}
                                value={eff.chromaSimilarity}
                                onChange={(e) =>
                                  updateEffects({ chromaSimilarity: parseInt(e.target.value, 10) })
                                }
                                className="studio-slider w-full"
                              />
                            </div>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })()}

              {selectedSource.kind === 'text' && (
                <div className="space-y-3 pt-1">
                  <div>
                    <label className="block text-xs text-slate-400 mb-1">
                      Texto principal
                    </label>
                    <input
                      type="text"
                      value={selectedSource.textContent || ''}
                      onChange={(e) =>
                        updateSelectedSource({ textContent: e.target.value })
                      }
                      className="w-full px-2.5 py-1.5 text-xs bg-[#090D14] border border-slate-700 rounded text-slate-100 focus:outline-none focus:border-blue-500"
                    />
                  </div>
                  <div>
                    <label className="block text-xs text-slate-400 mb-1">
                      Subtítulo
                    </label>
                    <input
                      type="text"
                      value={selectedSource.textSubtitle || ''}
                      onChange={(e) =>
                        updateSelectedSource({ textSubtitle: e.target.value })
                      }
                      className="w-full px-2.5 py-1.5 text-xs bg-[#090D14] border border-slate-700 rounded text-slate-100 focus:outline-none focus:border-blue-500"
                    />
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div className="border-t border-slate-800/80 pt-4 space-y-4">
              <div className="text-xs text-slate-400 space-y-2 leading-relaxed">
                <p className="text-slate-200 font-medium">Cámara / Capturadora activa</p>
                <select
                  value={selectedCameraDeviceId}
                  onChange={(e) => onSelectCameraDevice(e.target.value)}
                  className="w-full px-2.5 py-1.5 text-xs bg-[#090D14] border border-slate-700 rounded text-slate-100 focus:outline-none focus:border-blue-500"
                >
                  <option value="default">Cámara predeterminada (PC / USB)</option>
                  {videoDevices.map((vd) => (
                    <option key={vd.deviceId} value={vd.deviceId}>
                      {vd.label}
                    </option>
                  ))}
                </select>
              </div>

              <div className="text-xs text-slate-400 space-y-2 leading-relaxed border-t border-slate-800/80 pt-3">
                <p className="text-slate-200 font-medium">Perfil adaptado a tu PC</p>
                <div className="space-y-1.5 pt-1">
                  <div className="flex justify-between">
                    <span className="text-slate-500">Salida de video</span>
                    <span className="font-mono tabular-nums text-slate-200">
                      {profile.outputWidth}×{profile.outputHeight} · {profile.fps} fps
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-500">Codificador</span>
                    <span className="text-slate-200">{profile.encoderLabel}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-500">Tasa de bits</span>
                    <span className="font-mono tabular-nums text-slate-200">
                      {profile.videoBitrateKbps} kbps
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-500">Audio</span>
                    <span className="font-mono tabular-nums text-slate-200">
                      {profile.sampleRateHz > 0
                        ? `${(profile.sampleRateHz / 1000).toFixed(1)} kHz`
                        : 'Auto (nativa)'}{' '}
                      · {profile.audioBitrateKbps} kbps
                    </span>
                  </div>
                </div>
              </div>

              <button
                type="button"
                onClick={onOpenWizard}
                className="w-full py-2 px-3 text-xs font-medium bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-100 rounded-md transition-colors"
              >
                Reanalizar mi PC Windows 10
              </button>
            </div>
          )}

          {/* Compact Stage 3 Recording Engine status block */}
          {recordingSnapshot && (
            <div className="mt-auto border-t border-slate-800/80 pt-4 space-y-2.5 text-xs">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-slate-200">Motor de grabación</span>
                <span
                  className={`font-mono text-[11px] ${
                    recordingSnapshot.isRamFallback ? 'text-amber-300' : 'text-emerald-300'
                  }`}
                >
                  {recordingSnapshot.backend === 'tauri_disk'
                    ? 'Disco directo'
                    : recordingSnapshot.backend === 'web_fs_access'
                      ? 'Disco progresivo'
                      : 'RAM (respaldo)'}
                </span>
              </div>

              <div className="space-y-1 text-[11px]">
                <div className="flex justify-between text-slate-400">
                  <span>Captura / Codif. / Grab.</span>
                  <span className="font-mono text-slate-200">
                    {STAGE_LABEL[recordingSnapshot.captureState]} ·{' '}
                    {STAGE_LABEL[recordingSnapshot.encodingState]} ·{' '}
                    {STAGE_LABEL[recordingSnapshot.recordingState]}
                  </span>
                </div>
                <div className="flex justify-between text-slate-400">
                  <span>Codificador activo</span>
                  <span className="text-slate-200 truncate max-w-[160px]" title={qsvStatus || recordingSnapshot.encoderLabel}>
                    {recordingSnapshot.encoderLabel}
                  </span>
                </div>
                <div className="flex justify-between text-slate-400">
                  <span>Espacio disponible</span>
                  <span
                    className={`font-mono tabular-nums ${
                      recordingSnapshot.lowSpaceWarning ? 'text-amber-300' : 'text-slate-200'
                    }`}
                  >
                    {recordingSnapshot.freeBytes !== null
                      ? formatBytes(recordingSnapshot.freeBytes)
                      : 'No disponible'}
                  </span>
                </div>
                {isRecording && (
                  <>
                    <div className="flex justify-between text-slate-300">
                      <span>Tiempo / Escrito</span>
                      <span className="font-mono tabular-nums text-white">
                        {Math.floor(recordingSeconds / 60)}:
                        {String(recordingSeconds % 60).padStart(2, '0')} ·{' '}
                        {formatBytes(recordedBytes)}
                      </span>
                    </div>
                  </>
                )}
              </div>

              {onChangeRecordingContainer && !isRecording && (
                <div>
                  <label className="block text-[11px] text-slate-400 mb-1">
                    Formato de archivo
                  </label>
                  <select
                    value={recordingContainer}
                    onChange={(e) =>
                      onChangeRecordingContainer(e.target.value as RecordingContainer)
                    }
                    className="w-full px-2 py-1 text-[11px] bg-[#090D14] border border-slate-700 rounded text-slate-200 focus:outline-none focus:border-blue-500"
                  >
                    {(Object.keys(CONTAINER_OPTIONS) as RecordingContainer[]).map((k) => (
                      <option key={k} value={k}>
                        {CONTAINER_OPTIONS[k].label}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {recordingSnapshot.warning && (
                <p className="text-[11px] text-amber-300 leading-snug">
                  {recordingSnapshot.warning}
                </p>
              )}
              {qsvStatus && !recordingSnapshot.warning && (
                <p className="text-[10px] text-slate-500 leading-snug">
                  Quick Sync: {qsvStatus}
                </p>
              )}
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}
