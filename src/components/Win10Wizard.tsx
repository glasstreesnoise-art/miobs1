import {
  Check,
  Cpu,
  Download,
  FolderOpen,
  Monitor,
  RefreshCw,
  Save,
  Shield,
  Sliders,
} from 'lucide-react';
import { useRef, type ChangeEvent } from 'react';
import type {
  AdaptiveProfile,
  EnvironmentOverrides,
  GpuVendor,
  HardwareProbeResult,
  UsageGoal,
} from '../types/studio';
import {
  validateProjectPayload,
  type KadroProjectFile,
  type SecretStorageStatus,
} from '../utils/desktopBridge';
import { buildObsBasicIni } from '../utils/hardwareProbe';

interface Win10WizardProps {
  probe: HardwareProbeResult | null;
  probing: boolean;
  overrides: EnvironmentOverrides;
  profile: AdaptiveProfile;
  onChangeOverrides: (patch: Partial<EnvironmentOverrides>) => void;
  onReprobe: () => void;
  onApplyToStudio: () => void;
  isDesktop?: boolean;
  recordingsDir?: string | null;
  secretStatus?: SecretStorageStatus | null;
  desktopNotice?: string | null;
  onSelectRecordingsDir?: () => void;
  onSaveProject?: () => void;
  onOpenProjectDesktop?: () => void;
  onImportProject?: (project: KadroProjectFile, fileName: string) => void;
  onDesktopNotice?: (message: string | null) => void;
}

const GOAL_OPTIONS: { id: UsageGoal; title: string; desc: string }[] = [
  {
    id: 'tutorials',
    title: 'Clases, tutoriales y escritorio',
    desc: 'Prioriza texto nítido (1080p / 30 fps) y archivos ligeros sin consumir CPU extra.',
  },
  {
    id: 'gaming',
    title: 'Videojuegos fluidos',
    desc: 'Activa 60 fps con codificador por GPU para evitar caídas de rendimiento en el juego.',
  },
  {
    id: 'meetings',
    title: 'Reuniones y presentaciones',
    desc: 'Balanceado a 720p / 30 fps para compartir pantalla mientras usas videollamadas.',
  },
  {
    id: 'low_spec',
    title: 'PC básica / portátil antiguo',
    desc: 'Perfil ultraligero de bajo consumo para Windows 10 con 4–6 GB de RAM.',
  },
];

const GPU_OPTIONS: { id: GpuVendor; label: string }[] = [
  { id: 'nvidia', label: 'NVIDIA GeForce (NVENC)' },
  { id: 'amd', label: 'AMD Radeon (AMF)' },
  { id: 'intel', label: 'Intel HD / UHD (Sin gráfica dedicada — QuickSync)' },
  { id: 'software', label: 'Solo CPU x264 (sin aceleración)' },
];

export function Win10Wizard({
  probe,
  probing,
  overrides,
  profile,
  onChangeOverrides,
  onReprobe,
  onApplyToStudio,
  isDesktop = false,
  recordingsDir = null,
  secretStatus = null,
  desktopNotice = null,
  onSelectRecordingsDir,
  onSaveProject,
  onOpenProjectDesktop,
  onImportProject,
  onDesktopNotice,
}: Win10WizardProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const handleDownloadObsIni = () => {
    const iniContent = buildObsBasicIni(profile);
    const blob = new Blob([iniContent], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'basic.ini';
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const handleOpenProjectClick = () => {
    if (isDesktop && onOpenProjectDesktop) {
      onOpenProjectDesktop();
      return;
    }
    fileInputRef.current?.click();
  };

  const handleBrowserProjectFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !onImportProject) return;
    try {
      const raw = await file.text();
      const validated = validateProjectPayload(raw);
      onImportProject(validated, file.name);
    } catch (err) {
      onDesktopNotice?.(
        err instanceof Error ? err.message : 'El archivo seleccionado no es un proyecto válido.'
      );
    }
  };

  return (
    <div className="flex-1 overflow-y-auto px-6 py-8">
      <div className="max-w-6xl mx-auto space-y-8">
        {/* Header section */}
        <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 border-b border-slate-800/80 pb-6">
          <div className="max-w-2xl">
            <h1 className="text-2xl font-semibold tracking-tight text-white text-balance">
              Configuración adaptada al entorno de tu PC
            </h1>
            <p className="mt-2 text-sm text-slate-400 leading-relaxed">
              Analizamos el procesador, tarjeta gráfica, pantalla y códecs de tu equipo para calcular los ajustes exactos sin que tengas que pelear con menús técnicos de OBS Studio.
            </p>
          </div>
          <button
            type="button"
            onClick={onReprobe}
            disabled={probing}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-100 rounded-md transition-colors whitespace-nowrap shrink-0 disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${probing ? 'animate-spin' : ''}`} />
            <span>{probing ? 'Analizando equipo...' : 'Volver a analizar equipo'}</span>
          </button>
        </div>

        {/* Detected hardware strip (4 columns, clean dividers) */}
        <section aria-label="Hardware detectado">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 border border-slate-800/90 bg-[#0E131D] rounded-lg divide-y sm:divide-y-0 sm:divide-x divide-slate-800/80">
            <div className="p-4 space-y-1">
              <div className="flex items-center gap-2 text-xs text-slate-400">
                <Monitor className="w-3.5 h-3.5 text-slate-500" />
                <span>Sistema y pantalla</span>
              </div>
              <p className="text-sm font-medium text-slate-100 truncate">
                {probe?.osLabel || 'Detectando...'}
              </p>
              <p className="text-xs font-mono tabular-nums text-slate-400">
                {probe ? `${probe.screenWidth} × ${probe.screenHeight} · ${probe.browserLabel}` : '—'}
              </p>
            </div>

            <div className="p-4 space-y-1">
              <div className="flex items-center gap-2 text-xs text-slate-400">
                <Cpu className="w-3.5 h-3.5 text-slate-500" />
                <span>Procesador y memoria</span>
              </div>
              <p className="text-sm font-medium text-slate-100 font-mono tabular-nums">
                {probe ? `${probe.cpuThreads} hilos lógicos` : '—'}
              </p>
              <p className="text-xs text-slate-400 font-mono tabular-nums">
                RAM detectada: ~{probe?.ramGbEstimate ?? 8} GB
                {probe?.ramCappedByBrowser ? ' (ajustable abajo)' : ''}
              </p>
            </div>

            <div className="p-4 space-y-1">
              <div className="flex items-center gap-2 text-xs text-slate-400">
                <Sliders className="w-3.5 h-3.5 text-slate-500" />
                <span>Adaptador gráfico (WebGL)</span>
              </div>
              <p className="text-sm font-medium text-slate-100 truncate" title={probe?.gpuRenderer}>
                {probe?.gpuRenderer || 'Detectando...'}
              </p>
              <p className="text-xs text-slate-400">
                {probe?.isHybridLaptopRisk
                  ? 'Posible portátil híbrido (Intel + Dedicada)'
                  : 'Listo para captura acelerada'}
              </p>
            </div>

            <div className="p-4 space-y-1">
              <div className="flex items-center gap-2 text-xs text-slate-400">
                <Check className="w-3.5 h-3.5 text-slate-500" />
                <span>Dispositivos y códecs</span>
              </div>
              <p className="text-sm font-medium text-slate-100 font-mono tabular-nums">
                {probe
                  ? `${probe.videoInputCount} cám. · ${probe.audioInputCount} mic.`
                  : '—'}
              </p>
              <p className="text-xs font-mono text-slate-400 truncate">
                {probe?.preferredMimeType || 'video/webm'}
              </p>
            </div>
          </div>
        </section>

        {/* Main 2-column Configurator + Resulting Profile */}
        <div className="grid grid-cols-1 lg:grid-cols-[1.15fr_0.85fr] gap-8 items-start">
          {/* Left: User context & fine tuning */}
          <div className="space-y-6">
            {/* 1-click Laptop i3 preset */}
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-4 rounded-lg border border-blue-500/35 bg-blue-950/20">
              <div className="space-y-0.5">
                <div className="text-xs font-semibold text-blue-300">
                  Ajuste rápido para portátil Intel Core i3 sin tarjeta gráfica
                </div>
                <p className="text-xs text-slate-400">
                  Ideal para Lenovo IdeaPad 310 o equipos similares con Cubase 5: activa 540p · 24 fps, Intel QuickSync y ahorro de interfaz al grabar.
                </p>
              </div>
              <button
                type="button"
                onClick={() =>
                  onChangeOverrides({
                    goal: 'low_spec',
                    gpuVendor: 'intel',
                    ecoMode: true,
                    ecoResolution: '540p',
                    preferredFps: undefined,
                    minimalUiWhileRecording: true,
                  })
                }
                className="px-3.5 py-2 text-xs font-semibold bg-blue-600 hover:bg-blue-500 text-white rounded-md transition-colors whitespace-nowrap shrink-0"
              >
                Aplicar perfil IdeaPad i3
              </button>
            </div>

            {/* Step 1: Goal */}
            <div className="space-y-3">
              <h2 className="text-sm font-semibold text-slate-100">
                01. ¿Qué vas a grabar o transmitir principalmente?
              </h2>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {GOAL_OPTIONS.map((opt) => {
                  const selected = overrides.goal === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => onChangeOverrides({ goal: opt.id })}
                      className={`text-left p-4 rounded-lg border transition-colors ${
                        selected
                          ? 'bg-blue-600/15 border-blue-500 text-white'
                          : 'bg-[#0E131D] border-slate-800 text-slate-300 hover:border-slate-700'
                      }`}
                    >
                      <div className="text-sm font-semibold mb-1">{opt.title}</div>
                      <p className="text-xs text-slate-400 leading-relaxed">{opt.desc}</p>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Step 2: Hardware Confirmation (since browsers mask exact Windows RAM/dedicated GPU) */}
            <div className="space-y-4 border-t border-slate-800/80 pt-6">
              <div>
                <h2 className="text-sm font-semibold text-slate-100">
                  02. Confirma tu gráfica y memoria real en Windows 10
                </h2>
                <p className="text-xs text-slate-400 mt-1">
                  Los navegadores a veces ocultan la GPU dedicada en portátiles con gráficos híbridos o limitan la lectura de RAM a 8 GB.
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs text-slate-400 mb-1.5">
                    Tarjeta gráfica principal
                  </label>
                  <select
                    value={overrides.gpuVendor}
                    onChange={(e) =>
                      onChangeOverrides({ gpuVendor: e.target.value as GpuVendor })
                    }
                    className="w-full px-3 py-2 text-xs bg-[#0E131D] border border-slate-700 rounded-md text-slate-100 focus:outline-none focus:border-blue-500"
                  >
                    {GPU_OPTIONS.map((g) => (
                      <option key={g.id} value={g.id}>
                        {g.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs text-slate-400 mb-1.5">
                    Memoria RAM instalada en Windows 10
                  </label>
                  <select
                    value={overrides.ramGb}
                    onChange={(e) =>
                      onChangeOverrides({ ramGb: parseInt(e.target.value, 10) })
                    }
                    className="w-full px-3 py-2 text-xs bg-[#0E131D] border border-slate-700 rounded-md text-slate-100 focus:outline-none focus:border-blue-500"
                  >
                    <option value={4}>4 GB RAM (ajustar al mínimo)</option>
                    <option value={8}>8 GB RAM (estándar)</option>
                    <option value={16}>16 GB RAM (recomendado)</option>
                    <option value={32}>32 GB o más</option>
                  </select>
                </div>
              </div>
            </div>

            {/* Step 3: Output Mode & Internet */}
            <div className="space-y-4 border-t border-slate-800/80 pt-6">
              <h2 className="text-sm font-semibold text-slate-100">
                03. Destino de salida
              </h2>
              <div className="grid grid-cols-2 gap-3">
                <button
                  type="button"
                  onClick={() => onChangeOverrides({ outputMode: 'local_recording' })}
                  className={`p-3 text-left rounded-md border text-xs transition-colors ${
                    overrides.outputMode === 'local_recording'
                      ? 'bg-blue-600/15 border-blue-500 text-white'
                      : 'bg-[#0E131D] border-slate-800 text-slate-300 hover:border-slate-700'
                  }`}
                >
                  <div className="font-semibold mb-0.5">Grabación en disco</div>
                  <div className="text-slate-400">Guardar video en la PC sin depender de internet.</div>
                </button>
                <button
                  type="button"
                  onClick={() => onChangeOverrides({ outputMode: 'streaming' })}
                  className={`p-3 text-left rounded-md border text-xs transition-colors ${
                    overrides.outputMode === 'streaming'
                      ? 'bg-blue-600/15 border-blue-500 text-white'
                      : 'bg-[#0E131D] border-slate-800 text-slate-300 hover:border-slate-700'
                  }`}
                >
                  <div className="font-semibold mb-0.5">Transmisión en vivo</div>
                  <div className="text-slate-400">Ajusta tasa CBR estable según tu subida.</div>
                </button>
              </div>

              {overrides.outputMode === 'streaming' && (
                <div className="space-y-1.5 pt-1">
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-slate-400">Velocidad de subida disponible</span>
                    <span className="font-mono tabular-nums text-slate-200">
                      {overrides.uploadMbps} Mbps
                    </span>
                  </div>
                  <input
                    type="range"
                    min={2}
                    max={30}
                    step={1}
                    value={overrides.uploadMbps}
                    onChange={(e) =>
                      onChangeOverrides({ uploadMbps: parseInt(e.target.value, 10) })
                    }
                    className="studio-slider w-full"
                  />
                </div>
              )}

              <div className="space-y-3 pt-1">
                <label className="flex items-start gap-2.5 text-xs text-slate-300 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={overrides.ecoMode}
                    onChange={(e) => onChangeOverrides({ ecoMode: e.target.checked })}
                    className="mt-0.5 rounded border-slate-600 bg-slate-900 text-blue-600 focus:ring-blue-500"
                  />
                  <span>
                    <strong className="text-slate-100 font-medium">Modo Eco (PC sin gráfica dedicada / prioridad Cubase 5):</strong>{' '}
                    limita a 24 fps, captura cámara ligera (360p/480p) y usa escala Bilinear para proteger el procesador Intel Core i3.
                  </span>
                </label>

                {overrides.ecoMode && (
                  <div className="pl-6 space-y-2.5">
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <span className="text-slate-400">Resolución en Modo Eco:</span>
                      <button
                        type="button"
                        onClick={() =>
                          onChangeOverrides({ ecoResolution: '720p', preferredFps: undefined })
                        }
                        className={`px-2.5 py-1 rounded border font-mono transition-colors ${
                          overrides.ecoResolution === '720p'
                            ? 'bg-blue-600/20 border-blue-500 text-white'
                            : 'bg-[#090D14] border-slate-700 text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        1280×720 (HD ligero)
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          onChangeOverrides({ ecoResolution: '540p', preferredFps: undefined })
                        }
                        className={`px-2.5 py-1 rounded border font-mono transition-colors ${
                          overrides.ecoResolution === '540p'
                            ? 'bg-blue-600/20 border-blue-500 text-white'
                            : 'bg-[#090D14] border-slate-700 text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        960×540 (Ultra ligero i3)
                      </button>
                    </div>

                    <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={overrides.minimalUiWhileRecording}
                        onChange={(e) =>
                          onChangeOverrides({ minimalUiWhileRecording: e.target.checked })
                        }
                        className="rounded border-slate-600 bg-slate-900 text-blue-600 focus:ring-blue-500"
                      />
                      <span>
                        Pausar vúmetros visuales al grabar para ahorrar CPU en sesiones largas con Cubase
                      </span>
                    </label>
                  </div>
                )}
              </div>
            </div>

            {/* Step 4: Cubase 5 & ASIO Dual-Interface Sync */}
            <div className="space-y-4 border-t border-slate-800/80 pt-6">
              <div>
                <h2 className="text-sm font-semibold text-slate-100">
                  04. Sincronización con Cubase 5 e interfaces ASIO
                </h2>
                <p className="text-xs text-slate-400 mt-1">
                  Evita que Cubase 5 bloquee el audio de tu PreSonus AudioBox GO o iCON Utrack Pro en Windows 10.
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs text-slate-400 mb-1.5">
                    Frecuencia de tu proyecto en Cubase 5
                  </label>
                  <select
                    value={overrides.sampleRateHz}
                    onChange={(e) =>
                      onChangeOverrides({
                        sampleRateHz: parseInt(e.target.value, 10),
                      })
                    }
                    className="w-full px-3 py-2 text-xs bg-[#0E131D] border border-slate-700 rounded-md text-slate-100 focus:outline-none focus:border-blue-500"
                  >
                    <option value={0}>Automática (nativa del dispositivo)</option>
                    <option value={44100}>44.1 kHz (estándar música / Cubase 5)</option>
                    <option value={48000}>48.0 kHz (estándar video / DVD)</option>
                    <option value={96000}>96.0 kHz (si tu placa lo admite)</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs text-slate-400 mb-1.5">
                    Cómo capturas Cubase + placa
                  </label>
                  <select
                    value={overrides.asioMode}
                    onChange={(e) =>
                      onChangeOverrides({
                        asioMode: e.target.value as 'dual_interface' | 'reastream_vst' | 'shared_asio',
                      })
                    }
                    className="w-full px-3 py-2 text-xs bg-[#0E131D] border border-slate-700 rounded-md text-slate-100 focus:outline-none focus:border-blue-500"
                  >
                    <option value="dual_interface">Doble placa (Utrack Pro + AudioBox GO)</option>
                    <option value="reastream_vst">Plugin VST ReaStream (sin cables)</option>
                    <option value="shared_asio">Modo compartido (FlexASIO / liberar driver)</option>
                  </select>
                </div>
              </div>
            </div>
          </div>

          {/* Right: Computed Adaptive Profile & Export */}
          <div className="bg-[#0E131D] border border-slate-800/90 rounded-lg p-6 space-y-5">
            <div>
              <div className="text-xs text-blue-400 font-medium mb-1">
                Perfil calculado automáticamente
              </div>
              <h3 className="text-lg font-semibold text-white">{profile.name}</h3>
            </div>

            <div className="border-t border-b border-slate-800/80 py-4 space-y-2.5 text-xs">
              <div className="flex justify-between">
                <span className="text-slate-400">Resolución de lienzo</span>
                <span className="font-mono tabular-nums text-slate-100">
                  {profile.canvasWidth} × {profile.canvasHeight}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">Resolución de salida</span>
                <span className="font-mono tabular-nums text-slate-100">
                  {profile.outputWidth} × {profile.outputHeight}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">Velocidad de fotogramas</span>
                <span className="font-mono tabular-nums text-slate-100">{profile.fps} fps</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">Codificador recomendado</span>
                <span className="text-slate-100 font-medium">{profile.encoderLabel}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">Control y tasa de bits</span>
                <span className="font-mono tabular-nums text-slate-100">
                  {profile.rateControl} · {profile.videoBitrateKbps} kbps
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">Muestreo / Audio</span>
                <span className="font-mono tabular-nums text-slate-100">
                  {profile.sampleRateHz > 0
                    ? `${(profile.sampleRateHz / 1000).toFixed(1)} kHz`
                    : 'Auto (nativa)'}{' '}
                  · {profile.audioBitrateKbps} kbps
                </span>
              </div>
            </div>

            <div className="space-y-2">
              <h4 className="text-xs font-semibold text-slate-200">
                Por qué elegimos estos valores
              </h4>
              <ul className="space-y-1.5 text-xs text-slate-400 leading-relaxed list-disc pl-4">
                {profile.reasons.map((r, i) => (
                  <li key={i}>{r}</li>
                ))}
              </ul>
            </div>

            <div className="space-y-2 pt-1">
              <h4 className="text-xs font-semibold text-slate-200">
                Ajustes clave en Windows 10
              </h4>
              <ul className="space-y-1.5 text-xs text-slate-400 leading-relaxed list-disc pl-4">
                {profile.win10Tips.map((tip, i) => (
                  <li key={i}>{tip}</li>
                ))}
              </ul>
            </div>

            <div className="pt-2 space-y-2.5">
              <button
                type="button"
                onClick={onApplyToStudio}
                className="w-full py-2.5 px-4 text-xs font-semibold bg-blue-600 hover:bg-blue-500 text-white rounded-md transition-colors"
              >
                Aplicar en Kadro Studio y volver al estudio
              </button>

              <button
                type="button"
                onClick={handleDownloadObsIni}
                className="w-full inline-flex items-center justify-center gap-2 py-2.5 px-4 text-xs font-medium bg-slate-800/80 hover:bg-slate-800 border border-slate-700 text-slate-200 rounded-md transition-colors"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Descargar basic.ini para OBS Studio</span>
              </button>
              <p className="text-[11px] text-slate-500 text-center leading-relaxed">
                En Windows 10 puedes copiar <span className="font-mono text-slate-400">basic.ini</span> dentro de{' '}
                <span className="font-mono text-slate-400">%APPDATA%\obs-studio\basic\profiles\</span>
              </p>
            </div>
          </div>
        </div>

        {/* Compact desktop storage & portable project section */}
        <section
          aria-label="Almacenamiento de escritorio y proyecto"
          className="border border-slate-800/90 bg-[#0E131D] rounded-lg p-5 space-y-4"
        >
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-slate-800/70 pb-3">
            <div>
              <h2 className="text-sm font-semibold text-slate-100">
                Almacenamiento de escritorio y proyecto
              </h2>
              <p className="text-xs text-slate-400 mt-0.5">
                Entorno actual:{' '}
                <span className="text-slate-200 font-medium">
                  {isDesktop ? 'Aplicación de escritorio (Tauri 2)' : 'Navegador web'}
                </span>
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {onSaveProject && (
                <button
                  type="button"
                  onClick={onSaveProject}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-100 rounded-md transition-colors"
                >
                  <Save className="w-3.5 h-3.5" />
                  <span>Guardar proyecto</span>
                </button>
              )}
              {(onOpenProjectDesktop || onImportProject) && (
                <button
                  type="button"
                  onClick={handleOpenProjectClick}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-100 rounded-md transition-colors"
                >
                  <FolderOpen className="w-3.5 h-3.5" />
                  <span>Abrir proyecto</span>
                </button>
              )}
              <input
                ref={fileInputRef}
                type="file"
                accept=".json,application/json"
                onChange={(e) => void handleBrowserProjectFile(e)}
                className="hidden"
              />
            </div>
          </div>

          {isDesktop && (
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
              <div className="min-w-0">
                <div className="text-slate-400">Carpeta de grabaciones configurada</div>
                <div className="font-mono text-slate-200 truncate mt-0.5" title={recordingsDir || ''}>
                  {recordingsDir || 'Sin configurar'}
                </div>
              </div>
              {onSelectRecordingsDir && (
                <button
                  type="button"
                  onClick={onSelectRecordingsDir}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-blue-600/20 hover:bg-blue-600/30 border border-blue-500/40 text-blue-200 rounded-md transition-colors whitespace-nowrap shrink-0"
                >
                  <FolderOpen className="w-3.5 h-3.5" />
                  <span>Elegir carpeta</span>
                </button>
              )}
            </div>
          )}

          {desktopNotice && (
            <p className="text-xs text-slate-200 bg-slate-800/70 border border-slate-700 rounded-md px-3 py-2 font-mono break-all">
              {desktopNotice}
            </p>
          )}

          <div className="flex items-start gap-2 text-[11px] text-slate-400 leading-relaxed">
            <Shield className="w-3.5 h-3.5 text-slate-500 shrink-0 mt-0.5" />
            <span>
              {secretStatus?.note ||
                'La protección de claves de transmisión mediante Windows DPAPI está preparada como estructura y se habilitará en una etapa posterior. Esta versión no almacena claves en texto plano.'}
            </span>
          </div>
        </section>
      </div>
    </div>
  );
}
