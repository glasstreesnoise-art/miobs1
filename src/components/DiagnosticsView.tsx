import { useEffect, useState } from 'react';
import { AudioWaveform, CheckCircle2, HelpCircle, RefreshCw, ShieldAlert } from 'lucide-react';
import type { AdaptiveProfile, AsioRoutingMode, HardwareProbeResult } from '../types/studio';
import { NativeAudioPanel } from './NativeAudioPanel';

interface DiagnosticsViewProps {
  probe: HardwareProbeResult | null;
  profile: AdaptiveProfile;
  asioMode: AsioRoutingMode;
  sampleRateHz: number;
  onChangeAsioMode: (mode: AsioRoutingMode) => void;
  onApplySafeFallback: () => void;
}

interface PermissionSummary {
  camera: string;
  microphone: string;
}

const ASIO_SOLUTIONS: Record<
  AsioRoutingMode,
  {
    title: string;
    summary: string;
    whenToUse: string;
    steps: string[];
  }
> = {
  dual_interface: {
    title: 'Opción A (Recomendada con tus 2 placas): iCON Utrack Pro en Cubase 5 + PreSonus AudioBox GO para captura',
    summary:
      'Aprovecha que la iCON Utrack Pro tiene 4 salidas y tienes una segunda placa (PreSonus AudioBox GO). Cubase 5 mantiene su ASIO exclusivo al 100% sin bloqueos.',
    whenToUse:
      'Ideal cuando grabas o reproduces en Cubase 5 con baja latencia y quieres que Kadro Studio / OBS capture la mezcla limpia sin plugins ni drivers virtuales.',
    steps: [
      'En Cubase 5 (Dispositivos → Configuración de dispositivos → Sistema de audio VST), selecciona el driver ASIO de tu iCON Utrack Pro.',
      'Conecta físicamente las salidas 3 y 4 (o salida de auriculares / línea) de la iCON Utrack Pro hacia las entradas 1 y 2 de la PreSonus AudioBox GO.',
      'En Cubase 5 presiona F4 (Conexiones VST → Salidas / Studio): agrega un bus adicional hacia las Salidas 3-4 de la Utrack Pro y envía ahí una copia de tu mezcla (mediante Envío de pista / Control Room).',
      'En Kadro Studio ve a Estudio → Mezclador de audio → «Entrada Placa / Cubase 5», elige tu PreSonus AudioBox GO, activa «Modo DAW limpio (sin filtros de voz)» y pulsa «Conectar placa / DAW».',
    ],
  },
  reastream_vst: {
    title: 'Opción B (Sin cables físicos): Plugin VST ReaStream desde el Master de Cubase 5',
    summary:
      'Envía el audio digitalmente por red local interna desde Cubase 5 hacia OBS sin soltar el driver ASIO de tu placa.',
    whenToUse:
      'Ideal si usas solo una placa conectada (AudioBox GO o Utrack Pro) y quieres evitar cables puente.',
    steps: [
      'Descarga el paquete gratuito Cockos ReaPlugs VST (versión 32-bit si tu Cubase 5 es 32-bit, o 64-bit si es Cubase 5 64-bit) e instala solo reastream-standalone.dll en tu carpeta VstPlugins.',
      'En Cubase 5 abre el mezclador (F3), ve al canal Stereo Out (Master) e inserta ReaStream en la última ranura (Post-Fader).',
      'Dentro de ReaStream selecciona: Identifier = "cubase", activa "Send audio/MIDI" y elige "* local broadcast".',
      'En OBS Studio agrega un Filtro VST 2.x en una fuente de audio silenciada, carga ReaStream con Identifier = "cubase" y selecciona "Receive audio/MIDI".',
    ],
  },
  shared_asio: {
    title: 'Opción C (Misma placa en paralelo): Desactivar exclusividad en Windows 10 + Controlador compartido',
    summary:
      'Evita que Windows 10 bloquee la placa en modo exclusivo cuando Cubase 5 y otra app comparten frecuencia de muestreo.',
    whenToUse:
      'Útil para tutoriales o edición donde no necesitas latencia mínima de grabación en vivo.',
    steps: [
      'Abre Ejecutar (Win + R), escribe mmsys.cpl y pulsa Enter. En Reproducción y Grabar, entra a Propiedades de tu AudioBox GO y Utrack Pro.',
      'En la pestaña Opciones avanzadas, desmarca las dos casillas de "Modo exclusivo" ("Permitir que las aplicaciones tomen el control exclusivo de este dispositivo").',
      `Fija exactamente ${44100} Hz o ${48000} Hz (24 bits / 16 bits) en Windows, en el panel de Universal Control (PreSonus) / Utrack Pro, y en Cubase 5 (Proyecto → Configuración del proyecto, Mayús+S).`,
      'Si el driver ASIO oficial sigue bloqueando el audio de Windows, usa FL Studio ASIO o FlexASIO en Cubase 5, o instala el complemento obs-asio para leer directamente canales 1-4 de tu placa.',
    ],
  },
};

const WIN10_ISSUES = [
  {
    id: 'black_screen',
    title: 'Pantalla negra al capturar pantalla o juego en Windows 10',
    cause:
      'Ocurre en portátiles con doble gráfica (Intel integrada + NVIDIA/AMD dedicada) porque Windows asigna una GPU distinta al capturador y al escritorio.',
    fixInKadro:
      'Kadro Studio usa la API nativa de captura del navegador (Desktop Duplication de Windows), evitando el conflicto de gancho DirectX de OBS tradicional.',
    stepsWin10: [
      'Abre Configuración de Windows 10 → Sistema → Pantalla → Configuración de gráficos (abajo del todo).',
      'Agrega el archivo obs64.exe (o tu navegador) y pulsa Opciones.',
      'Elige "Ahorro de energía" para capturar el escritorio/ventanas, o "Alto rendimiento" para capturar juegos en pantalla completa.',
    ],
  },
  {
    id: 'encoder_overload',
    title: 'Mensaje "Codificación sobrecargada" o video a tirones',
    cause:
      'El procesador está intentando comprimir video a 1080p/60fps por software (x264) al mismo tiempo que Cubase 5 procesa VSTs.',
    fixInKadro:
      'Puedes activar el Modo Seguro (720p · 30 fps) con un clic arriba para reducir un 65% el uso de CPU y proteger tu proyecto de audio.',
    stepsWin10: [
      'Cambia el codificador a NVIDIA NVENC, AMD AMF o Intel QuickSync en lugar de x264.',
      'En Windows 10, desactiva la barra de juegos Xbox Game Bar si ya grabas con otra herramienta.',
      'Aumenta el tamaño de búfer ASIO en tu PreSonus AudioBox GO / iCON Utrack Pro (por ejemplo, de 128 a 256 o 512 muestras) cuando grabes video simultáneo.',
    ],
  },
];

export function DiagnosticsView({
  probe,
  profile,
  asioMode,
  sampleRateHz,
  onChangeAsioMode,
  onApplySafeFallback,
}: DiagnosticsViewProps) {
  const [perms, setPerms] = useState<PermissionSummary>({
    camera: 'desconocido',
    microphone: 'desconocido',
  });
  const [checkedSteps, setCheckedSteps] = useState<Record<string, boolean>>({});
  const [safeApplied, setSafeApplied] = useState(false);

  const checkPermissions = async () => {
    if (!navigator.permissions?.query) return;
    try {
      const cam = await navigator.permissions.query({ name: 'camera' as PermissionName });
      const mic = await navigator.permissions.query({ name: 'microphone' as PermissionName });
      setPerms({ camera: cam.state, microphone: mic.state });
    } catch {
      // Some browsers restrict permissions.query
    }
  };

  useEffect(() => {
    void checkPermissions();
  }, []);

  const translatePerm = (state: string) => {
    if (state === 'granted') return 'Permitido';
    if (state === 'denied') return 'Bloqueado';
    if (state === 'prompt') return 'Pendiente de confirmar';
    return 'Disponible al solicitar';
  };

  const activeSolution = ASIO_SOLUTIONS[asioMode];

  return (
    <div className="flex-1 overflow-y-auto px-6 py-8">
      <div className="max-w-5xl mx-auto space-y-8">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 border-b border-slate-800/80 pb-6">
          <div className="max-w-2xl">
            <h1 className="text-2xl font-semibold tracking-tight text-white">
              Diagnóstico ASIO, Cubase 5 y Windows 10
            </h1>
            <p className="mt-2 text-sm text-slate-400 leading-relaxed">
              Soluciones reales para usar tu PreSonus AudioBox GO y tu iCON Utrack Pro (4 canales) junto con Cubase 5 sin perder el audio en grabación.
            </p>
          </div>
          <div className="flex flex-col items-end gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => {
                onApplySafeFallback();
                setSafeApplied(true);
              }}
              className="px-4 py-2 text-xs font-semibold bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-100 rounded-md transition-colors whitespace-nowrap shrink-0"
            >
              {safeApplied ? 'Modo seguro 720p30 aplicado' : 'Activar modo seguro 720p30'}
            </button>
            {safeApplied && (
              <span className="text-[11px] font-mono tabular-nums text-emerald-300 text-right">
                {profile.outputWidth}×{profile.outputHeight} · {profile.fps} fps · {profile.encoderLabel}
              </span>
            )}
          </div>
        </div>

        {safeApplied && !probe?.supportedMimeTypes?.some((m) => m.includes('h264') || m.includes('avc1')) && (
          <div className="bg-amber-950/40 border border-amber-800/60 rounded-md px-4 py-2.5 text-xs text-amber-200">
            Nota: el navegador no reporta grabación directa en H.264/AVC; se mantendrá tu codificador preferido para exportar a OBS, pero la grabación web usará{' '}
            <span className="font-mono">{probe?.preferredMimeType || 'video/webm'}</span>.
          </div>
        )}

        {/* Cubase 5 + ASIO Dual-Interface Interactive Guide */}
        <section className="bg-[#0E131D] border border-slate-800/90 rounded-lg p-6 space-y-5">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-slate-800/80 pb-4">
            <div className="flex items-start gap-3">
              <AudioWaveform className="w-5 h-5 text-blue-400 shrink-0 mt-0.5" />
              <div>
                <h2 className="text-base font-semibold text-white">
                  Por qué se pierde el audio entre Cubase 5 y OBS (y cómo resolverlo con tus 2 placas)
                </h2>
                <p className="text-xs text-slate-400 mt-1 leading-relaxed">
                  ASIO toma el control exclusivo de la interfaz para lograr baja latencia en Cubase 5, dejando sin señal a OBS/WASAPI. Elige el método que prefieras según tu cableado:
                </p>
              </div>
            </div>
            <div className="text-xs font-mono tabular-nums text-slate-300 shrink-0">
              Proyecto: {sampleRateHz > 0 ? `${(sampleRateHz / 1000).toFixed(1)} kHz` : 'Auto (nativa)'}
            </div>
          </div>

          {/* Method selector tabs */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
            {(
              [
                { id: 'dual_interface', label: 'Doble placa (Utrack Pro + AudioBox GO)' },
                { id: 'reastream_vst', label: 'Plugin ReaStream VST (sin cables)' },
                { id: 'shared_asio', label: 'Misma placa sin exclusividad Win10' },
              ] as { id: AsioRoutingMode; label: string }[]
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => onChangeAsioMode(opt.id)}
                className={`px-3 py-2.5 text-xs font-medium rounded-md border text-left transition-colors ${
                  asioMode === opt.id
                    ? 'bg-blue-600/20 border-blue-500 text-white'
                    : 'bg-[#090D14] border-slate-800 text-slate-300 hover:border-slate-700'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <div className="space-y-3 pt-1">
            <h3 className="text-sm font-semibold text-white">{activeSolution.title}</h3>
            <p className="text-xs text-slate-300 leading-relaxed">{activeSolution.summary}</p>
            <p className="text-xs text-slate-400 leading-relaxed">{activeSolution.whenToUse}</p>

            <div className="space-y-2 pt-2">
              {activeSolution.steps.map((step, idx) => {
                const key = `asio-${asioMode}-${idx}`;
                const checked = Boolean(checkedSteps[key]);
                return (
                  <label
                    key={key}
                    className="flex items-start gap-2.5 text-xs cursor-pointer select-none"
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={(e) =>
                        setCheckedSteps((prev) => ({ ...prev, [key]: e.target.checked }))
                      }
                      className="mt-0.5 rounded border-slate-600 bg-slate-900 text-blue-600 focus:ring-blue-500"
                    />
                    <span className={checked ? 'line-through text-slate-500' : 'text-slate-200'}>
                      {idx + 1}. {step}
                    </span>
                  </label>
                );
              })}
            </div>
          </div>
        </section>

        {/* Live Browser & Permission Status */}
        <section className="bg-[#0E131D] border border-slate-800/90 rounded-lg p-5">
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-sm font-semibold text-slate-100">
              Estado de permisos y placas detectadas
            </h2>
            <button
              type="button"
              onClick={checkPermissions}
              className="inline-flex items-center gap-1.5 text-xs text-blue-400 hover:text-blue-300 font-medium"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Actualizar estado</span>
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-6 text-xs">
            <div className="space-y-1">
              <span className="text-slate-400">Permiso de cámara</span>
              <div className="flex items-center gap-2 font-medium text-slate-100">
                {perms.camera === 'denied' ? (
                  <ShieldAlert className="w-4 h-4 text-red-400" />
                ) : (
                  <CheckCircle2 className="w-4 h-4 text-emerald-500" />
                )}
                <span>{translatePerm(perms.camera)}</span>
              </div>
            </div>

            <div className="space-y-1">
              <span className="text-slate-400">Permiso de entrada de audio / placa</span>
              <div className="flex items-center gap-2 font-medium text-slate-100">
                {perms.microphone === 'denied' ? (
                  <ShieldAlert className="w-4 h-4 text-red-400" />
                ) : (
                  <CheckCircle2 className="w-4 h-4 text-emerald-500" />
                )}
                <span>{translatePerm(perms.microphone)}</span>
              </div>
            </div>

            <div className="space-y-1">
              <span className="text-slate-400">Entradas de audio visibles</span>
              <div className="flex items-center gap-2 font-medium text-slate-100">
                <CheckCircle2 className="w-4 h-4 text-emerald-500" />
                <span className="font-mono tabular-nums">
                  {probe ? `${probe.audioInputs.length} dispositivos` : '—'}
                </span>
              </div>
            </div>
          </div>
        </section>

        {/* Stage 4: Compact Native Audio Capability & Routing Panel */}
        <NativeAudioPanel
          browserAudioInputs={probe?.audioInputs || []}
          currentSampleRateHz={sampleRateHz}
        />

        {/* General Win10 Troubleshooting Guides */}
        <section className="space-y-4">
          <h2 className="text-sm font-semibold text-slate-100">
            Otros fallos frecuentes de video en Windows 10
          </h2>

          <div className="divide-y divide-slate-800/80 border border-slate-800/90 bg-[#0E131D] rounded-lg">
            {WIN10_ISSUES.map((issue) => (
              <div key={issue.id} className="p-5 space-y-3">
                <div className="flex items-start gap-2.5">
                  <HelpCircle className="w-4 h-4 text-blue-400 shrink-0 mt-0.5" />
                  <div>
                    <h3 className="text-sm font-semibold text-white">{issue.title}</h3>
                    <p className="text-xs text-slate-400 mt-1 leading-relaxed">
                      <strong className="text-slate-300 font-medium">Causa:</strong> {issue.cause}
                    </p>
                    <p className="text-xs text-emerald-300/90 mt-1 leading-relaxed">
                      <strong className="font-medium">En Kadro Studio:</strong> {issue.fixInKadro}
                    </p>
                  </div>
                </div>

                <div className="pl-6 space-y-2 pt-1">
                  <div className="text-xs font-medium text-slate-300">
                    Pasos adicionales en Windows 10:
                  </div>
                  {issue.stepsWin10.map((step, idx) => {
                    const key = `${issue.id}-${idx}`;
                    const checked = Boolean(checkedSteps[key]);
                    return (
                      <label
                        key={key}
                        className="flex items-start gap-2.5 text-xs text-slate-400 cursor-pointer select-none"
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(e) =>
                            setCheckedSteps((prev) => ({
                              ...prev,
                              [key]: e.target.checked,
                            }))
                          }
                          className="mt-0.5 rounded border-slate-600 bg-slate-900 text-blue-600 focus:ring-blue-500"
                        />
                        <span className={checked ? 'line-through text-slate-500' : 'text-slate-300'}>
                          {step}
                        </span>
                      </label>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
}
