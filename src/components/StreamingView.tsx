import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Camera,
  Download,
  KeyRound,
  Radio,
  ShieldCheck,
  Smartphone,
  Square,
  Trash2,
  Video,
} from 'lucide-react';
import type {
  AdaptiveProfile,
  MediaCapabilitiesReport,
} from '../types/studio';
import type { SecretStorageStatus } from '../utils/desktopBridge';
import { buildObsBasicIni } from '../utils/hardwareProbe';
import {
  buildIdleStreamStatus,
  deleteStreamCredentialIpc,
  getLiveStreamStatusIpc,
  getStreamCredentialSummaryIpc,
  LiveStreamSessionController,
  saveStreamCredentialIpc,
  STREAM_PLATFORM_DEFAULTS,
  STREAM_STATE_LABELS,
  validateStreamConfig,
  validateStreamUrl,
  type CredentialSummary,
  type StreamOutputMode,
  type StreamPlatform,
  type StreamState,
  type StreamStatusSnapshot,
} from '../utils/streamingEngine';

interface StreamingViewProps {
  profile: AdaptiveProfile;
  onGoToStudio: () => void;
  onApplyHandycamPreset: () => void;
  isDesktop?: boolean;
  mediaCaps?: MediaCapabilitiesReport | null;
  recordingsDir?: string;
  secretStatus?: SecretStorageStatus | null;
  onGetLiveStream?: () => Promise<MediaStream | null>;
}

type CameraSourceTab = 'phone' | 'handycam_easycap' | 'pc_webcam';

const RESOLUTION_PRESETS = [
  { id: '960x540', label: '960 × 540 (Eco)', width: 960, height: 540 },
  { id: '1280x720', label: '1280 × 720 (HD)', width: 1280, height: 720 },
  { id: '1920x1080', label: '1920 × 1080 (Full HD)', width: 1920, height: 1080 },
] as const;

const STATE_BADGE_CLASSES: Record<StreamState, string> = {
  disconnected: 'bg-slate-800/80 border-slate-700 text-slate-300',
  preparing: 'bg-amber-500/15 border-amber-500/40 text-amber-200',
  connecting: 'bg-blue-500/15 border-blue-500/40 text-blue-200',
  streaming: 'bg-emerald-500/15 border-emerald-500/40 text-emerald-200',
  reconnecting: 'bg-amber-500/20 border-amber-500/50 text-amber-200',
  stopping: 'bg-slate-700/80 border-slate-600 text-slate-200',
  error: 'bg-red-500/15 border-red-500/40 text-red-200',
};

function formatElapsed(sec: number): string {
  const total = Math.max(0, Math.floor(sec));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return [h, m, s].map((v) => String(v).padStart(2, '0')).join(':');
}

export function StreamingView({
  profile,
  onGoToStudio,
  onApplyHandycamPreset,
  isDesktop = false,
  mediaCaps = null,
  recordingsDir = '',
  secretStatus,
  onGetLiveStream,
}: StreamingViewProps) {
  const [platform, setPlatform] = useState<StreamPlatform>('youtube');
  const [serverUrl, setServerUrl] = useState<string>(
    STREAM_PLATFORM_DEFAULTS.youtube.defaultUrl
  );
  const [streamKeyInput, setStreamKeyInput] = useState('');
  const [credSummary, setCredSummary] = useState<CredentialSummary | null>(null);
  const [credFeedback, setCredFeedback] = useState<string | null>(null);

  const [resolutionId, setResolutionId] = useState<string>(
    profile.outputHeight >= 1080
      ? '1920x1080'
      : profile.outputHeight >= 720
        ? '1280x720'
        : '960x540'
  );
  const [fps, setFps] = useState<number>(profile.fps === 60 ? 30 : profile.fps);
  const [videoBitrateKbps, setVideoBitrateKbps] = useState<number>(
    profile.outputHeight >= 1080
      ? Math.min(6000, Math.max(3500, profile.videoBitrateKbps))
      : Math.min(4000, Math.max(2000, profile.videoBitrateKbps))
  );
  const [audioBitrateKbps, setAudioBitrateKbps] = useState<number>(
    profile.audioBitrateKbps
  );
  const [sampleRateHz, setSampleRateHz] = useState<number>(
    profile.sampleRateHz > 0 ? profile.sampleRateHz : 48000
  );
  const [selectedEncoderId, setSelectedEncoderId] = useState<string>(
    mediaCaps?.recommendedEncoderId || 'libx264'
  );
  const [outputMode, setOutputMode] = useState<StreamOutputMode>('stream_only');
  const [autoReconnect, setAutoReconnect] = useState<boolean>(true);

  const [status, setStatus] = useState<StreamStatusSnapshot>(buildIdleStreamStatus);
  const [uiError, setUiError] = useState<string | null>(null);
  const [cameraTab, setCameraTab] = useState<CameraSourceTab>('phone');
  const [handycamApplied, setHandycamApplied] = useState(false);

  const controllerRef = useRef<LiveStreamSessionController | null>(null);
  const credentialId = STREAM_PLATFORM_DEFAULTS[platform].credentialId;

  const selectedRes = useMemo(
    () =>
      RESOLUTION_PRESETS.find((r) => r.id === resolutionId) ??
      RESOLUTION_PRESETS[1],
    [resolutionId]
  );

  useEffect(() => {
    if (mediaCaps?.recommendedEncoderId) {
      setSelectedEncoderId(mediaCaps.recommendedEncoderId);
    }
  }, [mediaCaps?.recommendedEncoderId]);

  useEffect(() => {
    let cancelled = false;
    void getStreamCredentialSummaryIpc(credentialId)
      .then((sum) => {
        if (!cancelled) setCredSummary(sum);
      })
      .catch(() => {
        if (!cancelled) setCredSummary(null);
      });
    return () => {
      cancelled = true;
    };
  }, [credentialId, isDesktop]);

  // Poll real FFmpeg status only while desktop stream is active/connecting
  useEffect(() => {
    if (!isDesktop) return;
    if (
      status.state === 'disconnected' ||
      status.state === 'error'
    ) {
      return;
    }
    const timer = window.setInterval(() => {
      void getLiveStreamStatusIpc()
        .then((next) => setStatus(next))
        .catch(() => {});
    }, 1000);
    return () => window.clearInterval(timer);
  }, [isDesktop, status.state]);

  // Ensure captured canvas video tracks and FFmpeg child are stopped if leaving StreamingView
  useEffect(() => {
    return () => {
      const ctrl = controllerRef.current;
      controllerRef.current = null;
      if (ctrl) {
        void ctrl.stop().catch(() => {});
      }
    };
  }, []);

  const handlePlatformChange = (next: StreamPlatform) => {
    setPlatform(next);
    setServerUrl(STREAM_PLATFORM_DEFAULTS[next].defaultUrl);
    setStreamKeyInput('');
    setCredFeedback(null);
    setUiError(null);
  };

  const handleSaveCredential = async () => {
    setCredFeedback(null);
    setUiError(null);
    const trimmed = streamKeyInput.trim();
    if (!trimmed) {
      setUiError('Escribe una clave antes de intentar guardarla.');
      return;
    }
    try {
      const saved = await saveStreamCredentialIpc(credentialId, trimmed);
      setCredSummary(saved);
      setStreamKeyInput(''); // Never keep full key visible after saving
      setCredFeedback(
        `Clave protegida y guardada (${saved.masked}) mediante ${saved.backend}.`
      );
    } catch (err) {
      setUiError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleDeleteCredential = async () => {
    setCredFeedback(null);
    try {
      await deleteStreamCredentialIpc(credentialId);
      setCredSummary({
        keyId: credentialId,
        exists: false,
        masked: '',
        backend: secretStatus?.backend || 'web_not_supported',
        persistent: Boolean(secretStatus?.available),
      });
      setCredFeedback('Credencial eliminada.');
    } catch (err) {
      setUiError(err instanceof Error ? err.message : String(err));
    }
  };

  const urlCheck = validateStreamUrl(serverUrl);
  const validation = validateStreamConfig(
    {
      platform,
      serverUrl,
      streamKey: streamKeyInput,
      credentialId,
      encoderId: selectedEncoderId,
      width: selectedRes.width,
      height: selectedRes.height,
      fps,
      videoBitrateKbps,
      audioBitrateKbps,
      sampleRateHz,
      outputMode,
      recordingDir: outputMode === 'stream_and_record' ? recordingsDir : undefined,
      autoReconnect,
    },
    Boolean(credSummary?.exists)
  );

  const isBusy =
    status.state === 'preparing' ||
    status.state === 'connecting' ||
    status.state === 'streaming' ||
    status.state === 'reconnecting' ||
    status.state === 'stopping';

  const handleStartStream = async () => {
    setUiError(null);
    if (!isDesktop) {
      setUiError(
        'En modo navegador no es posible abrir conexiones RTMP/RTMPS reales. Ejecuta Kadro Studio en Windows 10 (Tauri + FFmpeg) para transmitir en vivo.'
      );
      return;
    }
    if (!validation.valid) {
      setUiError(validation.errors[0] || 'Configuración inválida.');
      return;
    }
    if (!onGetLiveStream) {
      setUiError('Abre la pestaña Estudio para preparar la captura de video y audio Master.');
      return;
    }

    try {
      setStatus((prev) => ({ ...prev, state: 'preparing', lastError: null }));
      const liveStream = await onGetLiveStream();
      if (!liveStream) {
        setStatus(buildIdleStreamStatus());
        setUiError('No hay lienzo de video activo. Abre Estudio antes de transmitir.');
        return;
      }
      const controller = new LiveStreamSessionController(
        (errMsg) => {
          setUiError(errMsg);
          void getLiveStreamStatusIpc()
            .then((s) => setStatus(s))
            .catch(() => {});
        },
        (latest) => setStatus(latest)
      );
      controllerRef.current = controller;
      const initial = await controller.start(liveStream, {
        platform,
        serverUrl: urlCheck.normalizedUrl,
        streamKey: streamKeyInput.trim() || undefined,
        credentialId: credSummary?.exists ? credentialId : undefined,
        encoderId: selectedEncoderId,
        width: selectedRes.width,
        height: selectedRes.height,
        fps,
        videoBitrateKbps,
        audioBitrateKbps,
        sampleRateHz,
        outputMode,
        recordingDir: outputMode === 'stream_and_record' ? recordingsDir : undefined,
        autoReconnect,
      });
      setStreamKeyInput('');
      setStatus(initial);
    } catch (err) {
      controllerRef.current = null;
      const msg = err instanceof Error ? err.message : String(err);
      setUiError(msg);
      setStatus((prev) => ({ ...prev, state: 'error', lastError: msg }));
    }
  };

  const handleStopStream = async () => {
    setUiError(null);
    setStatus((prev) => ({ ...prev, state: 'stopping' }));
    try {
      if (controllerRef.current) {
        const final = await controllerRef.current.stop();
        controllerRef.current = null;
        setStatus(final);
      } else {
        setStatus(buildIdleStreamStatus());
      }
    } catch (err) {
      setUiError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleDownloadObsProfile = () => {
    const ini = buildObsBasicIni({
      ...profile,
      outputWidth: selectedRes.width,
      outputHeight: selectedRes.height,
      fps: (fps === 24 || fps === 30 || fps === 60 ? fps : 30),
      rateControl: 'CBR',
      videoBitrateKbps,
      audioBitrateKbps:
        audioBitrateKbps === 128 ||
        audioBitrateKbps === 160 ||
        audioBitrateKbps === 192 ||
        audioBitrateKbps === 256
          ? audioBitrateKbps
          : 192,
      sampleRateHz,
    });
    const blob = new Blob([ini], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `basic_live_${selectedRes.height}p.ini`;
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const handleDownloadYoutubeServiceJson = () => {
    // Never include stream keys inside exported files
    const serviceJson = {
      type: 'rtmp_common',
      settings: {
        service: 'YouTube - RTMPS',
        server: STREAM_PLATFORM_DEFAULTS.youtube.defaultUrl,
      },
    };
    const blob = new Blob([JSON.stringify(serviceJson, null, 2)], {
      type: 'application/json;charset=utf-8',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'service.json';
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const availableEncoders = mediaCaps?.encoders ?? [];

  return (
    <div className="flex-1 overflow-y-auto px-6 py-8">
      <div className="max-w-6xl mx-auto space-y-8">
        <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 border-b border-slate-800/80 pb-6">
          <div className="max-w-2xl">
            <h1 className="text-2xl font-semibold tracking-tight text-white">
              Transmisión RTMP / RTMPS en vivo
            </h1>
            <p className="mt-2 text-sm text-slate-400 leading-relaxed">
              Conecta la mezcla real de escenas y bus Master de Kadro Studio hacia YouTube Live o servidores RTMP/RTMPS mediante FFmpeg nativo. Nunca se simula el estado «Transmitiendo».
            </p>
          </div>
          <div className="flex items-center gap-3">
            <span
              className={`px-3 py-1.5 text-xs font-medium rounded-md border ${STATE_BADGE_CLASSES[status.state]}`}
            >
              Estado: {STREAM_STATE_LABELS[status.state]}
            </span>
            <button
              type="button"
              onClick={onGoToStudio}
              className="px-4 py-2 text-xs font-semibold bg-blue-600 hover:bg-blue-500 text-white rounded-md transition-colors whitespace-nowrap shrink-0"
            >
              Volver al estudio
            </button>
          </div>
        </div>

        {/* Part 1: Real RTMP / RTMPS Streaming Console */}
        <section className="grid grid-cols-1 lg:grid-cols-[1.15fr_0.85fr] gap-8 items-start">
          <div className="bg-[#0E131D] border border-slate-800/90 rounded-lg p-6 space-y-5">
            <div className="flex items-center gap-2.5">
              <Radio className="w-4 h-4 text-blue-400" />
              <h2 className="text-base font-semibold text-white">
                01. Configuración de servidor, credencial y codificación
              </h2>
            </div>

            {!isDesktop && (
              <div className="rounded-md border border-amber-500/35 bg-amber-500/10 p-3 text-xs text-amber-200 flex gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                <div>
                  <strong>Modo navegador:</strong> los navegadores no admiten conexiones RTMP/RTMPS directas ni Windows DPAPI. Puedes validar parámetros y exportar el perfil, pero la transmisión real requiere Kadro Studio de escritorio (Windows 10 + FFmpeg).
                </div>
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              {(['youtube', 'rtmp_custom', 'rtmps_custom'] as StreamPlatform[]).map(
                (id) => (
                  <button
                    key={id}
                    type="button"
                    disabled={isBusy}
                    onClick={() => handlePlatformChange(id)}
                    className={`px-3 py-2 text-xs font-medium rounded-md border transition-colors ${
                      platform === id
                        ? 'bg-blue-600/20 border-blue-500 text-white'
                        : 'bg-[#090D14] border-slate-800 text-slate-300 hover:border-slate-700'
                    }`}
                  >
                    {STREAM_PLATFORM_DEFAULTS[id].label}
                  </button>
                )
              )}
            </div>

            <p className="text-[11px] text-slate-400">
              {STREAM_PLATFORM_DEFAULTS[platform].note}
            </p>

            {/* Server URL & Protected Credential */}
            <div className="space-y-3">
              <div>
                <label className="block text-xs text-slate-300 mb-1">
                  URL del servidor (rtmp:// o rtmps://)
                </label>
                <input
                  type="text"
                  disabled={isBusy}
                  value={serverUrl}
                  onChange={(e) => setServerUrl(e.target.value)}
                  placeholder="rtmps://a.rtmps.youtube.com/live2"
                  className="w-full px-3 py-2 text-xs font-mono bg-[#090D14] border border-slate-700 rounded-md text-slate-100 placeholder:text-slate-600 focus:outline-none focus:border-blue-500"
                />
                {!urlCheck.valid && serverUrl.trim().length > 0 && (
                  <p className="mt-1 text-[11px] text-red-300">{urlCheck.error}</p>
                )}
              </div>

              <div className="space-y-1.5">
                <label className="flex items-center gap-1.5 text-xs text-slate-300">
                  <KeyRound className="w-3.5 h-3.5 text-blue-400" />
                  <span>Clave de transmisión (protegida, no se exporta)</span>
                </label>
                <div className="flex gap-2">
                  <input
                    type="password"
                    autoComplete="off"
                    disabled={isBusy}
                    value={streamKeyInput}
                    onChange={(e) => setStreamKeyInput(e.target.value)}
                    placeholder={
                      credSummary?.exists
                        ? `Guardada (${credSummary.masked}) — escribe para reemplazar`
                        : 'Pega tu clave de emisión aquí'
                    }
                    className="flex-1 px-3 py-2 text-xs font-mono bg-[#090D14] border border-slate-700 rounded-md text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-blue-500"
                  />
                  <button
                    type="button"
                    disabled={isBusy || !streamKeyInput.trim()}
                    onClick={() => void handleSaveCredential()}
                    className="px-3 py-2 text-xs font-medium bg-slate-800 hover:bg-slate-700 disabled:opacity-50 border border-slate-700 text-slate-100 rounded-md whitespace-nowrap"
                  >
                    Guardar DPAPI
                  </button>
                  {credSummary?.exists && (
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void handleDeleteCredential()}
                      title="Eliminar credencial"
                      className="px-2.5 py-2 text-xs bg-red-500/15 hover:bg-red-500/25 border border-red-500/40 text-red-200 rounded-md"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
                <div className="flex items-center gap-1.5 text-[11px] text-slate-400">
                  <ShieldCheck className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                  <span>
                    {secretStatus?.note ||
                      'En Windows 10 se cifra con DPAPI. En navegador nunca se persiste en localStorage ni en proyectos.'}
                  </span>
                </div>
                {credFeedback && (
                  <p className="text-[11px] text-emerald-300">{credFeedback}</p>
                )}
              </div>
            </div>

            {/* Encoding parameters */}
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 pt-2 border-t border-slate-800/80">
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">
                  Resolución
                </label>
                <select
                  disabled={isBusy}
                  value={resolutionId}
                  onChange={(e) => setResolutionId(e.target.value)}
                  className="w-full px-2.5 py-1.5 text-xs bg-[#090D14] border border-slate-700 rounded-md text-slate-100"
                >
                  {RESOLUTION_PRESETS.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.label}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">FPS</label>
                <select
                  disabled={isBusy}
                  value={fps}
                  onChange={(e) => setFps(Number(e.target.value))}
                  className="w-full px-2.5 py-1.5 text-xs bg-[#090D14] border border-slate-700 rounded-md text-slate-100"
                >
                  <option value={24}>24 fps</option>
                  <option value={30}>30 fps</option>
                  <option value={60}>60 fps</option>
                </select>
              </div>
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">
                  Bitrate video (kbps)
                </label>
                <input
                  type="number"
                  min={400}
                  max={25000}
                  step={100}
                  disabled={isBusy}
                  value={videoBitrateKbps}
                  onChange={(e) => setVideoBitrateKbps(Number(e.target.value))}
                  className="w-full px-2.5 py-1.5 text-xs font-mono bg-[#090D14] border border-slate-700 rounded-md text-slate-100"
                />
              </div>
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">
                  Audio bitrate
                </label>
                <select
                  disabled={isBusy}
                  value={audioBitrateKbps}
                  onChange={(e) => setAudioBitrateKbps(Number(e.target.value))}
                  className="w-full px-2.5 py-1.5 text-xs bg-[#090D14] border border-slate-700 rounded-md text-slate-100"
                >
                  <option value={128}>128 kbps</option>
                  <option value={160}>160 kbps</option>
                  <option value={192}>192 kbps</option>
                  <option value={256}>256 kbps</option>
                </select>
              </div>
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">
                  Frecuencia audio
                </label>
                <select
                  disabled={isBusy}
                  value={sampleRateHz}
                  onChange={(e) => setSampleRateHz(Number(e.target.value))}
                  className="w-full px-2.5 py-1.5 text-xs bg-[#090D14] border border-slate-700 rounded-md text-slate-100"
                >
                  <option value={44100}>44.1 kHz</option>
                  <option value={48000}>48 kHz</option>
                </select>
              </div>
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">
                  Codificador verificado
                </label>
                <select
                  disabled={isBusy}
                  value={selectedEncoderId}
                  onChange={(e) => setSelectedEncoderId(e.target.value)}
                  className="w-full px-2.5 py-1.5 text-xs bg-[#090D14] border border-slate-700 rounded-md text-slate-100"
                >
                  {availableEncoders.length > 0 ? (
                    availableEncoders.map((enc) => (
                      <option
                        key={enc.id}
                        value={enc.id}
                        disabled={!enc.testedOk}
                      >
                        {enc.id} {enc.testedOk ? '(OK)' : '(no disponible)'}
                      </option>
                    ))
                  ) : (
                    <option value="libx264">libx264 (CPU — verificar en escritorio)</option>
                  )}
                </select>
              </div>
            </div>

            {/* Output mode & reconnect */}
            <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-800/80 text-xs">
              <div className="flex gap-2">
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => setOutputMode('stream_only')}
                  className={`px-3 py-1.5 rounded-md border ${
                    outputMode === 'stream_only'
                      ? 'bg-blue-600/20 border-blue-500 text-white'
                      : 'bg-[#090D14] border-slate-800 text-slate-300'
                  }`}
                >
                  Solo transmitir
                </button>
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => setOutputMode('stream_and_record')}
                  className={`px-3 py-1.5 rounded-md border ${
                    outputMode === 'stream_and_record'
                      ? 'bg-blue-600/20 border-blue-500 text-white'
                      : 'bg-[#090D14] border-slate-800 text-slate-300'
                  }`}
                >
                  Transmitir + grabar local (tee)
                </button>
              </div>
              <label className="inline-flex items-center gap-2 text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  disabled={isBusy}
                  checked={autoReconnect}
                  onChange={(e) => setAutoReconnect(e.target.checked)}
                  className="accent-blue-500"
                />
                <span>Reconexión automática</span>
              </label>
            </div>

            {validation.warnings.length > 0 && (
              <div className="space-y-1 text-[11px] text-amber-200 bg-amber-500/10 border border-amber-500/30 rounded-md p-2.5">
                {validation.warnings.map((w) => (
                  <p key={w}>{w}</p>
                ))}
              </div>
            )}

            {uiError && (
              <div className="text-xs text-red-200 bg-red-500/10 border border-red-500/35 rounded-md p-3">
                {uiError}
              </div>
            )}

            <div className="flex flex-wrap gap-3 pt-1">
              {!isBusy ? (
                <button
                  type="button"
                  onClick={() => void handleStartStream()}
                  className="inline-flex items-center gap-2 px-5 py-2.5 text-xs font-semibold bg-blue-600 hover:bg-blue-500 text-white rounded-md transition-colors"
                >
                  <Radio className="w-3.5 h-3.5" />
                  <span>Iniciar transmisión real</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => void handleStopStream()}
                  className="inline-flex items-center gap-2 px-5 py-2.5 text-xs font-semibold bg-red-600 hover:bg-red-500 text-white rounded-md transition-colors"
                >
                  <Square className="w-3.5 h-3.5" />
                  <span>Detener transmisión</span>
                </button>
              )}
            </div>
          </div>

          {/* Live Diagnostics & OBS Export Card */}
          <div className="bg-[#0E131D] border border-slate-800/90 rounded-lg p-6 space-y-5">
            <div>
              <div className="text-xs text-blue-400 font-medium mb-1">
                Telemetría del proceso FFmpeg ({status.metrics.metricsOrigin === 'ffmpeg_real' ? 'Métricas reales' : 'Sin flujo activo'})
              </div>
              <h3 className="text-base font-semibold text-white">
                Estado y diagnóstico en vivo
              </h3>
            </div>

            <div className="border-t border-b border-slate-800/80 py-3.5 space-y-2 text-xs">
              <div className="flex justify-between">
                <span className="text-slate-400">Conexión</span>
                <span className="font-medium text-slate-100">
                  {STREAM_STATE_LABELS[status.state]}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">Tiempo activo</span>
                <span className="font-mono tabular-nums text-slate-100">
                  {formatElapsed(status.metrics.elapsedSec)}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">Bitrate efectivo</span>
                <span className="font-mono tabular-nums text-slate-100">
                  {status.metrics.effectiveBitrateKbps !== null
                    ? `${status.metrics.effectiveBitrateKbps.toFixed(0)} kbps`
                    : '—'}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">FPS efectivos</span>
                <span className="font-mono tabular-nums text-slate-100">
                  {status.metrics.effectiveFps !== null
                    ? status.metrics.effectiveFps.toFixed(1)
                    : '—'}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">Frames perdidos / omitidos</span>
                <span className="font-mono tabular-nums text-slate-100">
                  {status.metrics.droppedFrames} / {status.metrics.duplicateFrames}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">Codificador activo</span>
                <span className="font-mono text-slate-200">
                  {status.activeEncoder || selectedEncoderId}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">Reconexiones</span>
                <span className="font-mono tabular-nums text-slate-100">
                  {status.metrics.reconnectCount}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">CPU / Memoria FFmpeg</span>
                <span className="font-mono text-slate-300">
                  {status.metrics.cpuPercent !== null || status.metrics.memoryBytes !== null
                    ? [
                        status.metrics.cpuPercent !== null
                          ? `${status.metrics.cpuPercent.toFixed(1)}%`
                          : 'CPU n/d',
                        status.metrics.memoryBytes !== null
                          ? `${(status.metrics.memoryBytes / (1024 * 1024)).toFixed(1)} MB`
                          : 'RAM n/d',
                      ].join(' · ')
                    : isDesktop
                      ? 'Sin proceso activo'
                      : 'No disponible en navegador'}
                </span>
              </div>
            </div>

            <div className="text-[11px] text-slate-400 bg-[#090D14] border border-slate-800 rounded-md p-3 leading-relaxed">
              <strong className="text-slate-200">Audio activo:</strong>{' '}
              {status.audioSourceNote}
            </div>

            {status.lastError && (
              <div className="text-[11px] text-red-200 bg-red-500/10 border border-red-500/35 rounded-md p-2.5 font-mono break-all">
                {status.lastError}
              </div>
            )}

            <div className="space-y-2 pt-1">
              <div className="text-[11px] text-slate-400">
                Respaldo externo compatible con OBS Studio (sin claves):
              </div>
              <button
                type="button"
                onClick={handleDownloadObsProfile}
                className="w-full inline-flex items-center justify-center gap-2 py-2 px-4 text-xs font-medium bg-slate-800/80 hover:bg-slate-800 border border-slate-700 text-slate-200 rounded-md transition-colors"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Exportar perfil (basic.ini)</span>
              </button>
              <button
                type="button"
                onClick={handleDownloadYoutubeServiceJson}
                className="w-full inline-flex items-center justify-center gap-2 py-2 px-4 text-xs font-medium bg-slate-800/80 hover:bg-slate-800 border border-slate-700 text-slate-200 rounded-md transition-colors"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Exportar servidor YouTube (service.json)</span>
              </button>
            </div>
          </div>
        </section>

        {/* Part 2: Phone as Live Webcam + Sony Handycam EasyCap + PC Webcam (Preserved) */}
        <section className="bg-[#0E131D] border border-slate-800/90 rounded-lg p-6 space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-slate-800/80 pb-4">
            <div>
              <h2 className="text-base font-semibold text-white">
                02. Cómo usar tu Celular o tu Sony Handycam (EasyCap) en vivo sin editar después
              </h2>
              <p className="text-xs text-slate-400 mt-1">
                Deja de grabar video aparte en el celular y unirlo con el audio: entra todo mezclado en tiempo real.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
            <button
              type="button"
              onClick={() => setCameraTab('phone')}
              className={`flex items-center gap-2 px-3.5 py-2.5 text-xs font-medium rounded-md border text-left transition-colors ${
                cameraTab === 'phone'
                  ? 'bg-blue-600/20 border-blue-500 text-white'
                  : 'bg-[#090D14] border-slate-800 text-slate-300 hover:border-slate-700'
              }`}
            >
              <Smartphone className="w-4 h-4 shrink-0" />
              <span>Usar tu celular como webcam HD</span>
            </button>

            <button
              type="button"
              onClick={() => setCameraTab('handycam_easycap')}
              className={`flex items-center gap-2 px-3.5 py-2.5 text-xs font-medium rounded-md border text-left transition-colors ${
                cameraTab === 'handycam_easycap'
                  ? 'bg-blue-600/20 border-blue-500 text-white'
                  : 'bg-[#090D14] border-slate-800 text-slate-300 hover:border-slate-700'
              }`}
            >
              <Video className="w-4 h-4 shrink-0" />
              <span>Sony Handycam + EasyCap USB</span>
            </button>

            <button
              type="button"
              onClick={() => setCameraTab('pc_webcam')}
              className={`flex items-center gap-2 px-3.5 py-2.5 text-xs font-medium rounded-md border text-left transition-colors ${
                cameraTab === 'pc_webcam'
                  ? 'bg-blue-600/20 border-blue-500 text-white'
                  : 'bg-[#090D14] border-slate-800 text-slate-300 hover:border-slate-700'
              }`}
            >
              <Camera className="w-4 h-4 shrink-0" />
              <span>Mejorar cámara integrada de PC</span>
            </button>
          </div>

          {cameraTab === 'phone' && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6 text-xs text-slate-300 leading-relaxed pt-1">
              <div className="space-y-2">
                <h3 className="text-sm font-semibold text-white">
                  Opción por cable USB (Cero retraso — Iriun Webcam / DroidCam)
                </h3>
                <ol className="space-y-1.5 list-decimal pl-4">
                  <li>Instala <strong>Iriun Webcam</strong> (o DroidCam) gratis en tu celular y su programa receptor en Windows 10.</li>
                  <li>Conecta el celular por cable USB (activando Depuración USB en Android) o al mismo Wi-Fi.</li>
                  <li>En <strong>Kadro Studio → Estudio → Inspector</strong>, selecciona «Iriun Webcam» en la lista de cámaras.</li>
                  <li>La imagen entra en vivo ya sincronizada con tu interfaz de audio y Cubase 5.</li>
                </ol>
              </div>
              <div className="space-y-2">
                <h3 className="text-sm font-semibold text-white">
                  Opción sin instalar apps (VDO.Ninja en navegador)
                </h3>
                <ul className="space-y-1.5 list-disc pl-4 text-slate-400">
                  <li>Si usas OBS Studio en vivo, abre <span className="font-mono text-slate-200">vdo.ninja</span> en el navegador del celular.</li>
                  <li>Copia el enlace y agrégalo como <strong>Fuente de Navegador</strong> en OBS Studio.</li>
                  <li>Si el celular tiene ~150 ms de retraso frente a tu guitarra/voz, añade +150 ms de retardo en el mezclador de audio.</li>
                </ul>
              </div>
            </div>
          )}

          {cameraTab === 'handycam_easycap' && (
            <div className="grid grid-cols-1 md:grid-cols-[1.3fr_0.7fr] gap-6 text-xs text-slate-300 leading-relaxed pt-1">
              <div className="space-y-2">
                <h3 className="text-sm font-semibold text-white">
                  Ajustes para Sony Handycam por capturadora USB EasyCap en Windows 10
                </h3>
                <ul className="space-y-1.5 list-disc pl-4">
                  <li>Conecta la EasyCap directo a un puerto USB 2.0/3.0 de la placa base.</li>
                  <li>En Windows 10: Configuración → Privacidad → Cámara → verifica acceso para aplicaciones de escritorio.</li>
                  <li>El perfil <strong>«Sony Handycam / EasyCap»</strong> recorta el 6% de bordes analógicos y refuerza contraste y color.</li>
                </ul>
              </div>
              <div className="bg-[#090D14] border border-slate-800 rounded-md p-4 flex flex-col justify-between gap-4">
                <div className="space-y-1.5">
                  <div className="text-xs font-semibold text-white">
                    Aplicar efecto Handycam / EasyCap ahora
                  </div>
                  <p className="text-[11px] text-slate-400 leading-relaxed">
                    Activa recorte de bordes analógicos (6%) + contraste +18% + saturación +15% sobre la capa de cámara.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    onApplyHandycamPreset();
                    setHandycamApplied(true);
                  }}
                  className="w-full py-2 px-3 text-xs font-semibold bg-blue-600 hover:bg-blue-500 text-white rounded-md transition-colors"
                >
                  {handycamApplied
                    ? 'Efecto Handycam aplicado en Estudio'
                    : 'Aplicar preset Handycam y ver'}
                </button>
              </div>
            </div>
          )}

          {cameraTab === 'pc_webcam' && (
            <div className="space-y-2 text-xs text-slate-300 leading-relaxed pt-1">
              <h3 className="text-sm font-semibold text-white">
                Cómo rescatar la imagen de una webcam integrada básica
              </h3>
              <ul className="space-y-1.5 list-disc pl-4">
                <li><strong>Iluminación frontal difusa:</strong> reduce drásticamente el ruido digital.</li>
                <li><strong>Efectos integrados:</strong> selecciona la cámara en <strong>Estudio</strong> y aplica <strong>«Mejorar Webcam PC»</strong>.</li>
                <li><strong>Tamaño PiP inteligente:</strong> mantén la cámara integrada al 22%–26% de ancho sobre Cubase 5 o escritorio.</li>
              </ul>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
