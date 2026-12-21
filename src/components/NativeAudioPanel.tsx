import { AlertCircle, CheckCircle2, RefreshCw, SlidersHorizontal } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { MediaDeviceOption } from '../types/studio';
import {
  applyNativeAudioConfigIpc,
  BIT_DEPTH_LABELS,
  DRIVER_LABELS,
  enumerateNativeAudioDevices,
  getCubaseCoexistenceNote,
  getNativeAudioStatusIpc,
  ORIGIN_LABELS,
  PROFILE_LABELS,
  resetNativeAudioCountersIpc,
  resolveProfileBuffer,
  validateAudioConfig,
  type AudioProfilePreset,
  type BitDepth,
  type ChannelMode,
  type NativeAudioConfig,
  type NativeAudioEnumeration,
  type NativeAudioStatus,
  type NativeDriverKind,
} from '../utils/nativeAudio';
import { isTauriDesktop } from '../utils/desktopBridge';

interface NativeAudioPanelProps {
  browserAudioInputs: MediaDeviceOption[];
  currentSampleRateHz: number;
}

export function NativeAudioPanel({
  browserAudioInputs,
  currentSampleRateHz,
}: NativeAudioPanelProps) {
  const isDesktop = useMemo(() => isTauriDesktop(), []);
  const [enumeration, setEnumeration] = useState<NativeAudioEnumeration | null>(null);
  const [status, setStatus] = useState<NativeAudioStatus | null>(null);
  const [loading, setLoading] = useState(false);

  const [driver, setDriver] = useState<NativeDriverKind>(
    isDesktop ? 'wasapi_shared' : 'web_audio_fallback'
  );
  const [inputDeviceId, setInputDeviceId] = useState<string>('');
  const [outputDeviceId, setOutputDeviceId] = useState<string>('');
  const [sampleRateHz, setSampleRateHz] = useState<number>(currentSampleRateHz || 0);
  const [bitDepth, setBitDepth] = useState<BitDepth>('int24');
  const [bufferSizeFrames, setBufferSizeFrames] = useState<number>(0);
  const [profile, setProfile] = useState<AudioProfilePreset>('balanced');
  const [inputMode, setInputMode] = useState<ChannelMode>('stereo_pair');
  const [feedback, setFeedback] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const [enumRes, statusRes] = await Promise.all([
        enumerateNativeAudioDevices(browserAudioInputs),
        getNativeAudioStatusIpc(),
      ]);
      setEnumeration(enumRes);
      setStatus(statusRes);

      if (!inputDeviceId && enumRes.devices.length > 0) {
        const firstIn = enumRes.devices.find((d) => d.inputChannels > 0) || enumRes.devices[0];
        setInputDeviceId(firstIn.id);
        if (firstIn.supportedSampleRatesHz.length > 0 && sampleRateHz === 0) {
          setSampleRateHz(firstIn.supportedSampleRatesHz[0]);
        }
        if (firstIn.supportedBitDepths.length > 0) {
          setBitDepth(firstIn.supportedBitDepths[firstIn.supportedBitDepths.length - 1]);
        }
        if (firstIn.supportedBufferSizesFrames.length > 0 && bufferSizeFrames === 0) {
          setBufferSizeFrames(
            resolveProfileBuffer(firstIn.supportedBufferSizesFrames, profile) ??
              firstIn.supportedBufferSizesFrames[0]
          );
        }
      }
      if (!outputDeviceId && enumRes.devices.length > 0) {
        const firstOut = enumRes.devices.find((d) => d.outputChannels > 0);
        if (firstOut) setOutputDeviceId(firstOut.id);
      }
    } finally {
      setLoading(false);
    }
  }, [browserAudioInputs, bufferSizeFrames, inputDeviceId, outputDeviceId, profile, sampleRateHz]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const inputDevice = useMemo(
    () => enumeration?.devices.find((d) => d.id === inputDeviceId) || null,
    [enumeration, inputDeviceId]
  );
  const outputDevice = useMemo(
    () => enumeration?.devices.find((d) => d.id === outputDeviceId) || null,
    [enumeration, outputDeviceId]
  );

  const activeConfig: NativeAudioConfig = useMemo(() => {
    const inputChannels =
      inputMode === 'mono' ? [1] : inputMode === 'stereo_pair' ? [1, 2] : [1, 2, 3, 4];
    const maxIn = inputDevice?.inputChannels || 0;
    const clampedChannels =
      maxIn > 0 ? inputChannels.filter((c) => c <= maxIn) : inputChannels;

    return {
      driver,
      inputDeviceId: inputDevice?.id ?? null,
      outputDeviceId: outputDevice?.id ?? null,
      sampleRateHz,
      bitDepth,
      bufferSizeFrames,
      profile,
      inputRoutes: inputDevice
        ? [{ role: 'main_in', mode: inputMode, channels: clampedChannels }]
        : [],
      outputRoutes: outputDevice
        ? [
            {
              role: 'main_out',
              mode: outputDevice.outputChannels >= 2 ? 'stereo_pair' : 'mono',
              channels: outputDevice.outputChannels >= 2 ? [1, 2] : [1],
            },
          ]
        : [],
    };
  }, [bitDepth, bufferSizeFrames, driver, inputDevice, inputMode, outputDevice, profile, sampleRateHz]);

  const validation = useMemo(
    () => validateAudioConfig(activeConfig, inputDevice, outputDevice),
    [activeConfig, inputDevice, outputDevice]
  );

  const availableRates = inputDevice?.supportedSampleRatesHz ?? [];
  const availableBits = inputDevice?.supportedBitDepths ?? [];
  const availableBuffers = inputDevice?.supportedBufferSizesFrames ?? [];

  const handleProfileChange = (nextProfile: AudioProfilePreset) => {
    setProfile(nextProfile);
    if (availableBuffers.length > 0) {
      const suggested = resolveProfileBuffer(availableBuffers, nextProfile);
      if (suggested !== null) setBufferSizeFrames(suggested);
    }
  };

  const handleApplyNative = async () => {
    setFeedback(null);
    if (!isDesktop) {
      setFeedback(
        'En modo navegador se conserva el motor Web Audio actual. La apertura WASAPI/ASIO se realiza en Windows 10 escritorio.'
      );
      return;
    }
    try {
      const updated = await applyNativeAudioConfigIpc(activeConfig);
      setStatus(updated);
      setFeedback('Configuración validada y aplicada al gestor nativo (sin conversión silenciosa).');
    } catch (err) {
      setFeedback(
        err instanceof Error ? err.message : 'No se pudo aplicar la configuración nativa.'
      );
    }
  };

  return (
    <section
      aria-label="Motor de audio adaptable WASAPI / ASIO"
      className="bg-[#0E131D] border border-slate-800/90 rounded-lg p-5 space-y-5"
    >
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-800/80 pb-3.5">
        <div className="flex items-start gap-2.5">
          <SlidersHorizontal className="w-4 h-4 text-blue-400 shrink-0 mt-0.5" />
          <div>
            <h2 className="text-sm font-semibold text-white">
              Motor de audio adaptable (WASAPI / ASIO)
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              {enumeration?.note || 'Consultando capacidades reales de los dispositivos...'}
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => void refresh()}
          disabled={loading}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 rounded-md whitespace-nowrap shrink-0 disabled:opacity-50"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          <span>Redetectar</span>
        </button>
      </div>

      {/* Driver / Device / Profile grid */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
        <div>
          <label className="block text-[11px] text-slate-400 mb-1">Controlador</label>
          <select
            value={driver}
            onChange={(e) => setDriver(e.target.value as NativeDriverKind)}
            className="w-full px-2.5 py-1.5 bg-[#090D14] border border-slate-700 rounded text-slate-100 focus:outline-none focus:border-blue-500"
          >
            {(Object.keys(DRIVER_LABELS) as NativeDriverKind[]).map((k) => (
              <option key={k} value={k}>
                {DRIVER_LABELS[k]}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label className="block text-[11px] text-slate-400 mb-1">Dispositivo de entrada</label>
          <select
            value={inputDeviceId}
            onChange={(e) => setInputDeviceId(e.target.value)}
            className="w-full px-2.5 py-1.5 bg-[#090D14] border border-slate-700 rounded text-slate-100 focus:outline-none focus:border-blue-500"
          >
            {enumeration && enumeration.devices.length === 0 ? (
              <option value="">Sin dispositivos nativos detectados</option>
            ) : (
              enumeration?.devices
                .filter((d) => d.inputChannels > 0)
                .map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name} ({ORIGIN_LABELS[d.capabilityOrigin]})
                  </option>
                ))
            )}
          </select>
        </div>

        <div>
          <label className="block text-[11px] text-slate-400 mb-1">Dispositivo de salida</label>
          <select
            value={outputDeviceId}
            onChange={(e) => setOutputDeviceId(e.target.value)}
            className="w-full px-2.5 py-1.5 bg-[#090D14] border border-slate-700 rounded text-slate-100 focus:outline-none focus:border-blue-500"
          >
            {!enumeration || enumeration.devices.every((d) => d.outputChannels === 0) ? (
              <option value="">No expuesto por este entorno</option>
            ) : (
              enumeration.devices
                .filter((d) => d.outputChannels > 0)
                .map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))
            )}
          </select>
        </div>
      </div>

      {/* Format / Buffer / Profile / Routing */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 text-xs">
        <div>
          <label className="block text-[11px] text-slate-400 mb-1">Frecuencia (Hz)</label>
          {availableRates.length > 0 ? (
            <select
              value={sampleRateHz}
              onChange={(e) => setSampleRateHz(parseInt(e.target.value, 10))}
              className="w-full px-2.5 py-1.5 bg-[#090D14] border border-slate-700 rounded text-slate-100 font-mono"
            >
              {availableRates.map((r) => (
                <option key={r} value={r}>
                  {r} Hz
                </option>
              ))}
            </select>
          ) : (
            <div className="px-2.5 py-1.5 bg-[#090D14] border border-slate-800 rounded text-slate-400 font-mono">
              {sampleRateHz > 0 ? `${sampleRateHz} Hz (no confirmado)` : 'Auto (no expuesto)'}
            </div>
          )}
        </div>

        <div>
          <label className="block text-[11px] text-slate-400 mb-1">Profundidad</label>
          {availableBits.length > 0 ? (
            <select
              value={bitDepth}
              onChange={(e) => setBitDepth(e.target.value as BitDepth)}
              className="w-full px-2.5 py-1.5 bg-[#090D14] border border-slate-700 rounded text-slate-100 font-mono"
            >
              {availableBits.map((b) => (
                <option key={b} value={b}>
                  {BIT_DEPTH_LABELS[b]}
                </option>
              ))}
            </select>
          ) : (
            <div className="px-2.5 py-1.5 bg-[#090D14] border border-slate-800 rounded text-slate-400 font-mono">
              No confirmada
            </div>
          )}
        </div>

        <div>
          <label className="block text-[11px] text-slate-400 mb-1">Búfer (muestras)</label>
          {availableBuffers.length > 0 ? (
            <select
              value={bufferSizeFrames}
              onChange={(e) => setBufferSizeFrames(parseInt(e.target.value, 10))}
              className="w-full px-2.5 py-1.5 bg-[#090D14] border border-slate-700 rounded text-slate-100 font-mono"
            >
              {availableBuffers.map((b) => (
                <option key={b} value={b}>
                  {b} muestras
                </option>
              ))}
            </select>
          ) : (
            <div className="px-2.5 py-1.5 bg-[#090D14] border border-slate-800 rounded text-slate-400 font-mono">
              No expuesto
            </div>
          )}
        </div>

        <div>
          <label className="block text-[11px] text-slate-400 mb-1">Perfil adaptable</label>
          <select
            value={profile}
            onChange={(e) => handleProfileChange(e.target.value as AudioProfilePreset)}
            className="w-full px-2.5 py-1.5 bg-[#090D14] border border-slate-700 rounded text-slate-100"
          >
            {(Object.keys(PROFILE_LABELS) as AudioProfilePreset[]).map((p) => (
              <option key={p} value={p}>
                {PROFILE_LABELS[p]}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label className="block text-[11px] text-slate-400 mb-1">Asignación entrada</label>
          <select
            value={inputMode}
            onChange={(e) => setInputMode(e.target.value as ChannelMode)}
            className="w-full px-2.5 py-1.5 bg-[#090D14] border border-slate-700 rounded text-slate-100"
          >
            <option value="mono">Mono (Canal 1)</option>
            <option value="stereo_pair">Par estéreo (1–2)</option>
            <option value="multi">Múltiples (según placa)</option>
          </select>
        </div>
      </div>

      {/* Separated 4 format layers + latency & XRun counters */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 text-[11px] border-t border-slate-800/80 pt-4">
        <div className="space-y-1.5">
          <div className="font-semibold text-slate-300">Capas de formato (sin confundir)</div>
          <div className="flex justify-between gap-2 text-slate-400">
            <span>Físico dispositivo:</span>
            <span className="font-mono text-slate-200 text-right">
              {validation.formatLayers.physicalDeviceFormat}
            </span>
          </div>
          <div className="flex justify-between gap-2 text-slate-400">
            <span>Transporte controlador:</span>
            <span className="font-mono text-slate-200 text-right">
              {validation.formatLayers.driverTransportFormat}
            </span>
          </div>
          <div className="flex justify-between gap-2 text-slate-400">
            <span>Procesamiento interno:</span>
            <span className="font-mono text-emerald-300 text-right">
              {validation.formatLayers.internalProcessingFormat}
            </span>
          </div>
          <div className="flex justify-between gap-2 text-slate-400">
            <span>Formato de grabación:</span>
            <span className="font-mono text-slate-200 text-right">
              {validation.formatLayers.recordingFormat}
            </span>
          </div>
        </div>

        <div className="space-y-1.5">
          <div className="flex items-center justify-between">
            <span className="font-semibold text-slate-300">Latencia y estado del motor</span>
            <button
              type="button"
              onClick={() => {
                void resetNativeAudioCountersIpc().then(() => void refresh());
              }}
              className="text-[11px] text-blue-400 hover:text-blue-300"
            >
              Reiniciar contadores
            </button>
          </div>
          <div className="flex justify-between text-slate-400">
            <span>Entrada / Salida / Total est.:</span>
            <span className="font-mono text-slate-200 tabular-nums">
              {validation.estimatedInputLatencyMs !== null
                ? `${validation.estimatedInputLatencyMs.toFixed(1)} ms`
                : '—'}{' '}
              /{' '}
              {validation.estimatedOutputLatencyMs !== null
                ? `${validation.estimatedOutputLatencyMs.toFixed(1)} ms`
                : '—'}{' '}
              /{' '}
              {validation.estimatedRoundtripLatencyMs !== null
                ? `${validation.estimatedRoundtripLatencyMs.toFixed(1)} ms`
                : '—'}
            </span>
          </div>
          <div className="flex justify-between text-slate-400">
            <span>Estado / Verificación real:</span>
            <span className="font-mono text-slate-200">
              {status?.state || 'idle'} ·{' '}
              {status?.capabilityVerifiedOnOpen ? 'Verificado al abrir' : 'No verificado en HW'}
            </span>
          </div>
          <div className="flex justify-between text-slate-400">
            <span>Underruns / Overruns:</span>
            <span className="font-mono text-slate-200 tabular-nums">
              {status?.underrunCount ?? 0} / {status?.overrunCount ?? 0}
            </span>
          </div>
          <div className="flex justify-between text-slate-400">
            <span>Drivers ASIO (Registro Win):</span>
            <span className="font-mono text-slate-200 tabular-nums">
              {enumeration?.asioRegistryDriversFound ?? 0}
            </span>
          </div>
        </div>
      </div>

      {/* Validation errors / Cubase coexistence note */}
      <div className="space-y-2 text-xs">
        {validation.errors.length > 0 && (
          <div className="bg-red-950/30 border border-red-800/60 rounded-md px-3 py-2 text-red-200 space-y-1">
            {validation.errors.map((err, i) => (
              <div key={i} className="flex items-start gap-2">
                <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                <span>{err}</span>
              </div>
            ))}
          </div>
        )}

        <div className="bg-slate-900/70 border border-slate-800 rounded-md px-3 py-2 text-[11px] text-slate-300 leading-relaxed">
          <strong className="text-slate-100">Convivencia con Cubase 5:</strong>{' '}
          {getCubaseCoexistenceNote(driver)}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
          <div className="flex items-center gap-1.5 text-[11px] text-slate-400">
            {validation.valid ? (
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500" />
            ) : (
              <AlertCircle className="w-3.5 h-3.5 text-amber-400" />
            )}
            <span>
              {validation.valid
                ? 'Combinación válida según capacidades conocidas.'
                : 'Ajusta los parámetros incompatibles antes de aplicar.'}
            </span>
          </div>
          <button
            type="button"
            onClick={() => void handleApplyNative()}
            disabled={!validation.valid}
            className="px-3.5 py-1.5 text-xs font-medium bg-blue-600 hover:bg-blue-500 disabled:opacity-40 text-white rounded-md transition-colors"
          >
            Validar y aplicar configuración
          </button>
        </div>

        {feedback && (
          <p className="text-[11px] font-mono text-slate-300">{feedback}</p>
        )}
      </div>
    </section>
  );
}
