import { useState } from 'react';
import { Camera, Download, Radio, Smartphone, Video } from 'lucide-react';
import type { AdaptiveProfile } from '../types/studio';
import { buildObsBasicIni } from '../utils/hardwareProbe';

interface StreamingViewProps {
  profile: AdaptiveProfile;
  onGoToStudio: () => void;
  onApplyHandycamPreset: () => void;
}

type PlatformTarget = 'youtube' | 'twitch' | 'web_studio';
type CameraSourceTab = 'phone' | 'handycam_easycap' | 'pc_webcam';

export function StreamingView({
  profile,
  onGoToStudio,
  onApplyHandycamPreset,
}: StreamingViewProps) {
  const [platform, setPlatform] = useState<PlatformTarget>('youtube');
  const [cameraTab, setCameraTab] = useState<CameraSourceTab>('phone');
  const [handycamApplied, setHandycamApplied] = useState(false);

  const youtubeRecBitrate =
    profile.outputHeight >= 1080
      ? Math.min(6000, Math.max(4000, profile.videoBitrateKbps))
      : Math.min(4000, Math.max(2500, profile.videoBitrateKbps));

  const handleDownloadObsProfile = () => {
    const ini = buildObsBasicIni({
      ...profile,
      rateControl: 'CBR',
      videoBitrateKbps: youtubeRecBitrate,
    });
    const blob = new Blob([ini], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `basic_youtube_${profile.outputHeight}p.ini`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleDownloadYoutubeServiceJson = () => {
    const serviceJson = {
      type: 'rtmp_common',
      settings: {
        service: 'YouTube - RTMPS',
        server: 'rtmps://a.rtmps.youtube.com/live2',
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
    URL.revokeObjectURL(url);
  };

  return (
    <div className="flex-1 overflow-y-auto px-6 py-8">
      <div className="max-w-6xl mx-auto space-y-8">
        <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 border-b border-slate-800/80 pb-6">
          <div className="max-w-2xl">
            <h1 className="text-2xl font-semibold tracking-tight text-white">
              Transmisión en vivo y uso de cámaras reales
            </h1>
            <p className="mt-2 text-sm text-slate-400 leading-relaxed">
              Prepara tu emisión para YouTube Live sin sincronizar archivos a mano, aprovecha tu celular como cámara HD en tiempo real y limpia la señal de tu Sony Handycam por EasyCap USB.
            </p>
          </div>
          <button
            type="button"
            onClick={onGoToStudio}
            className="px-4 py-2 text-xs font-semibold bg-blue-600 hover:bg-blue-500 text-white rounded-md transition-colors whitespace-nowrap shrink-0"
          >
            Volver al estudio
          </button>
        </div>

        {/* Part 1: Live Streaming Setup (YouTube / Twitch / Browser) */}
        <section className="grid grid-cols-1 lg:grid-cols-[1.1fr_0.9fr] gap-8 items-start">
          <div className="bg-[#0E131D] border border-slate-800/90 rounded-lg p-6 space-y-5">
            <div className="flex items-center gap-2.5">
              <Radio className="w-4 h-4 text-blue-400" />
              <h2 className="text-base font-semibold text-white">
                01. Cómo transmitir en vivo en YouTube y otras plataformas
              </h2>
            </div>

            <div className="grid grid-cols-3 gap-2">
              {(
                [
                  { id: 'youtube', label: 'YouTube Live' },
                  { id: 'twitch', label: 'Twitch / Kick / FB' },
                  { id: 'web_studio', label: 'Directo sin RTMP' },
                ] as { id: PlatformTarget; label: string }[]
              ).map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setPlatform(t.id)}
                  className={`px-3 py-2 text-xs font-medium rounded-md border transition-colors ${
                    platform === t.id
                      ? 'bg-blue-600/20 border-blue-500 text-white'
                      : 'bg-[#090D14] border-slate-800 text-slate-300 hover:border-slate-700'
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>

            {platform === 'youtube' && (
              <div className="space-y-3 text-xs text-slate-300 leading-relaxed">
                <p className="text-slate-400">
                  Los navegadores web no envían protocolo RTMP directo a YouTube sin un puente local; por eso tienes dos formas reales de salir al aire con la mezcla lista de tu PC y Cubase 5:
                </p>
                <ol className="space-y-2 list-decimal pl-4">
                  <li>
                    <strong className="text-white">Con OBS Studio (usando estos ajustes exactos):</strong> descarga abajo el archivo <span className="font-mono text-slate-200">basic.ini</span> (ajustado a CBR {youtubeRecBitrate} kbps · {profile.fps} fps · {(profile.sampleRateHz / 1000).toFixed(1)} kHz) y <span className="font-mono text-slate-200">service.json</span> para YouTube RTMPS, pega tu clave de emisión desde YouTube Studio y sal en vivo.
                  </li>
                  <li>
                    <strong className="text-white">Directo desde navegador sin configurar RTMP:</strong> abre tu cámara, EasyCap o Cubase en <strong>Kadro Studio</strong>, pulsa <span className="text-blue-300 font-medium">«Ventana limpia»</span> en la esquina superior del lienzo y comparte esa ventana dentro de YouTube Studio Web o StreamYard.
                  </li>
                </ol>
              </div>
            )}

            {platform === 'twitch' && (
              <div className="space-y-3 text-xs text-slate-300 leading-relaxed">
                <p className="text-slate-400">
                  Para Twitch, Kick o Facebook Live la estabilidad depende de mantener tasa de bits constante (<span className="font-mono">CBR</span>) e intervalo de fotograma clave en <span className="font-mono">2 s</span>:
                </p>
                <ul className="space-y-2 list-disc pl-4">
                  <li>Resolución ideal para conexiones estándar: <span className="font-mono text-slate-100">1280×720 · 30 fps</span> a <span className="font-mono text-slate-100">3000–4000 kbps</span>.</li>
                  <li>Si haces música en Cubase 5, configura el audio de emisión a <span className="font-mono text-slate-100">256 kbps</span> estéreo para evitar compresión metálica en guitarras o sintetizadores.</li>
                  <li>Activa <span className="font-mono text-slate-100">CBR</span> en lugar de VBR para que Twitch/Kick no corten el búfer.</li>
                </ul>
              </div>
            )}

            {platform === 'web_studio' && (
              <div className="space-y-3 text-xs text-slate-300 leading-relaxed">
                <p className="text-slate-400">
                  Si prefieres evitar por completo OBS Studio y salir en vivo desde Chrome o Edge:
                </p>
                <ol className="space-y-2 list-decimal pl-4">
                  <li>Prepara en la pestaña <strong>Estudio</strong> tu pantalla, cámara (con efectos de color aplicados) y el canal de tu placa de audio / Cubase 5.</li>
                  <li>Pulsa <strong>«Ventana limpia»</strong> sobre el lienzo de video para ocultar barras y paneles.</li>
                  <li>En YouTube Studio («Transmitir desde cámara web»), Restream Studio o StreamYard, comparte esa pestaña/ventana con audio incluido.</li>
                </ol>
              </div>
            )}
          </div>

          {/* Live Stream Spec Card & Downloads */}
          <div className="bg-[#0E131D] border border-slate-800/90 rounded-lg p-6 space-y-5">
            <div>
              <div className="text-xs text-blue-400 font-medium mb-1">
                Parámetros recomendados para YouTube Live
              </div>
              <h3 className="text-base font-semibold text-white">
                Perfil de emisión para tu Windows 10
              </h3>
            </div>

            <div className="border-t border-b border-slate-800/80 py-3.5 space-y-2 text-xs">
              <div className="flex justify-between">
                <span className="text-slate-400">Resolución y FPS</span>
                <span className="font-mono tabular-nums text-slate-100">
                  {profile.outputWidth} × {profile.outputHeight} · {profile.fps} fps
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">Control de tasa</span>
                <span className="font-mono text-slate-100">CBR · Keyframe 2 s</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">Bitrate de video</span>
                <span className="font-mono tabular-nums text-slate-100">
                  {youtubeRecBitrate} kbps
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">Audio (sincronizado Cubase)</span>
                <span className="font-mono tabular-nums text-slate-100">
                  {(profile.sampleRateHz / 1000).toFixed(1)} kHz · {profile.audioBitrateKbps} kbps
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">Servidor YouTube RTMPS</span>
                <span className="font-mono text-slate-300 truncate max-w-[190px]">
                  rtmps://a.rtmps.youtube.com/live2
                </span>
              </div>
            </div>

            <div className="space-y-2.5">
              <button
                type="button"
                onClick={handleDownloadObsProfile}
                className="w-full inline-flex items-center justify-center gap-2 py-2.5 px-4 text-xs font-semibold bg-blue-600 hover:bg-blue-500 text-white rounded-md transition-colors"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Descargar perfil YouTube (basic.ini)</span>
              </button>
              <button
                type="button"
                onClick={handleDownloadYoutubeServiceJson}
                className="w-full inline-flex items-center justify-center gap-2 py-2 px-4 text-xs font-medium bg-slate-800/80 hover:bg-slate-800 border border-slate-700 text-slate-200 rounded-md transition-colors"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Descargar servidor YouTube (service.json)</span>
              </button>
            </div>
          </div>
        </section>

        {/* Part 2: Phone as Live Webcam + Sony Handycam EasyCap + PC Webcam */}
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
                  <li>La imagen entra en vivo a 720p/1080p ya sincronizada con tu PreSonus AudioBox GO / iCON Utrack Pro, sin tener que editar ni juntar archivos después.</li>
                </ol>
              </div>
              <div className="space-y-2">
                <h3 className="text-sm font-semibold text-white">
                  Opción sin instalar apps (VDO.Ninja en navegador)
                </h3>
                <ul className="space-y-1.5 list-disc pl-4 text-slate-400">
                  <li>Si usas OBS Studio en vivo, abre <span className="font-mono text-slate-200">vdo.ninja</span> en el navegador del celular («Add your Camera to OBS»).</li>
                  <li>Copia el enlace que genera y agrégalo como <strong>Fuente de Navegador</strong> en OBS Studio.</li>
                  <li>Consejo de latencia: si el celular tiene ~150 ms de retraso frente a tu guitarra/voz en Cubase 5, añade un retardo de sincronización de <span className="font-mono text-slate-200">+150 ms</span> en el mezclador de audio de OBS.</li>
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
                  <li>Conecta la EasyCap directo a un puerto USB 2.0/3.0 de la placa base (evita concentradores USB sin alimentación).</li>
                  <li>En Windows 10: Configuración → Privacidad → Cámara → verifica que el acceso para aplicaciones de escritorio esté <strong>Activado</strong> (sin esto las EasyCap muestran pantalla negra).</li>
                  <li>La señal analógica RCA (amarillo/blanco/rojo) de Handycam suele traer líneas negras o parpadeo en los bordes exteriores (overscan) y aspecto apagado.</li>
                  <li>En Kadro Studio ya incluimos el perfil de efecto <strong>«Sony Handycam / EasyCap»</strong> que recorta automáticamente un 6% de bordes sucios y refuerza contraste y color en tiempo real.</li>
                </ul>
              </div>
              <div className="bg-[#090D14] border border-slate-800 rounded-md p-4 flex flex-col justify-between gap-4">
                <div className="space-y-1.5">
                  <div className="text-xs font-semibold text-white">
                    Aplicar efecto Handycam / EasyCap ahora
                  </div>
                  <p className="text-[11px] text-slate-400 leading-relaxed">
                    Activa recorte de bordes analógicos (6%) + contraste +18% + saturación +15% sobre la capa de cámara de tu escena actual.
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
                  {handycamApplied ? 'Efecto Handycam aplicado en Estudio' : 'Aplicar preset Handycam y ver'}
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
                <li><strong>Iluminación frontal difusa:</strong> una lámpara de escritorio apuntando hacia la pared frente a ti elimina el 70% del grano digital de las webcams económicas.</li>
                <li><strong>Efectos integrados en el Estudio:</strong> selecciona tu cámara en el lienzo de <strong>Estudio</strong> y aplica el perfil <strong>«Mejorar Webcam PC»</strong> en el panel derecho (ajusta brillo, contraste y color sin consumir casi GPU).</li>
                <li><strong>Tamaño PiP inteligente:</strong> mantén la webcam integrada en una esquina (22%–26% de ancho) sobre el escritorio o Cubase 5 para que la baja resolución nativa se note nítida.</li>
              </ul>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
