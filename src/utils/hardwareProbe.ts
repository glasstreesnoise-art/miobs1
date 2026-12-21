import type {
  AdaptiveProfile,
  EnvironmentOverrides,
  GpuVendor,
  HardwareProbeResult,
  MediaDeviceOption,
} from '../types/studio';

function detectGpuFromWebGL(): { renderer: string; vendor: GpuVendor } {
  try {
    const canvas = document.createElement('canvas');
    const gl =
      (canvas.getContext('webgl2') as WebGL2RenderingContext | null) ||
      (canvas.getContext('webgl') as WebGLRenderingContext | null);

    if (!gl) {
      return { renderer: 'No detectado (WebGL deshabilitado)', vendor: 'unknown' };
    }

    const debugInfo = gl.getExtension('WEBGL_debug_renderer_info');
    const rawRenderer = debugInfo
      ? String(gl.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL) || '')
      : String(gl.getParameter(gl.RENDERER) || '');

    const lower = rawRenderer.toLowerCase();
    let vendor: GpuVendor = 'unknown';

    if (lower.includes('nvidia') || lower.includes('geforce') || lower.includes('rtx') || lower.includes('gtx')) {
      vendor = 'nvidia';
    } else if (lower.includes('amd') || lower.includes('radeon') || lower.includes('rx ')) {
      vendor = 'amd';
    } else if (lower.includes('intel') || lower.includes('uhd') || lower.includes('iris') || lower.includes('hd graphics')) {
      vendor = 'intel';
    } else if (lower.includes('swiftshader') || lower.includes('llvmpipe') || lower.includes('basic render')) {
      vendor = 'software';
    }

    return {
      renderer: rawRenderer || 'Adaptador de pantalla estándar',
      vendor,
    };
  } catch {
    return { renderer: 'Adaptador protegido por el navegador', vendor: 'unknown' };
  }
}

function detectMimeTypes(): { supported: string[]; preferred: string } {
  // Prefer hardware-accelerated H.264 and low-CPU VP8 over heavy software VP9 on modest PCs
  const candidates = [
    'video/webm;codecs=h264,opus',
    'video/webm;codecs=vp8,opus',
    'video/webm;codecs=vp9,opus',
    'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
    'video/webm',
  ];

  if (typeof MediaRecorder === 'undefined') {
    return { supported: [], preferred: 'video/webm' };
  }

  const supported = candidates.filter((type) => {
    try {
      return MediaRecorder.isTypeSupported(type);
    } catch {
      return false;
    }
  });

  return {
    supported,
    preferred: supported[0] || 'video/webm',
  };
}

export async function enumerateMediaDevices(): Promise<{
  audioInputs: MediaDeviceOption[];
  videoInputs: MediaDeviceOption[];
}> {
  if (!navigator.mediaDevices?.enumerateDevices) {
    return { audioInputs: [], videoInputs: [] };
  }
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    const audioInputs = devices
      .filter((d) => d.kind === 'audioinput')
      .map((d, index) => ({
        deviceId: d.deviceId,
        label: d.label || `Entrada de audio ${index + 1} (autoriza para ver nombre)`,
      }));
    const videoInputs = devices
      .filter((d) => d.kind === 'videoinput')
      .map((d, index) => ({
        deviceId: d.deviceId,
        label: d.label || `Cámara / Capturadora ${index + 1} (autoriza para ver nombre)`,
      }));
    return { audioInputs, videoInputs };
  } catch {
    return { audioInputs: [], videoInputs: [] };
  }
}

export async function probeEnvironment(): Promise<HardwareProbeResult> {
  const ua = navigator.userAgent;
  const isWindows10 = /Windows NT 10\.0/i.test(ua);
  let osLabel = 'Sistema de escritorio';
  if (isWindows10) {
    osLabel = 'Windows 10 / 11 (NT 10.0)';
  } else if (/Windows/i.test(ua)) {
    osLabel = 'Windows';
  } else if (/Mac OS X/i.test(ua)) {
    osLabel = 'macOS';
  } else if (/Linux/i.test(ua)) {
    osLabel = 'Linux';
  }

  let browserLabel = 'Navegador moderno';
  if (/Edg\//i.test(ua)) browserLabel = 'Microsoft Edge';
  else if (/Chrome\//i.test(ua)) browserLabel = 'Google Chrome';
  else if (/Firefox\//i.test(ua)) browserLabel = 'Mozilla Firefox';

  const cpuThreads = navigator.hardwareConcurrency || 4;
  const rawMemory = (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
  const ramGbEstimate = rawMemory || 8;
  const ramCappedByBrowser = !rawMemory || rawMemory >= 8;

  const gpu = detectGpuFromWebGL();
  const isHybridLaptopRisk = gpu.vendor === 'intel' && cpuThreads >= 8;

  const conn = (navigator as Navigator & {
    connection?: { downlink?: number };
  }).connection;
  const downlinkMbps = typeof conn?.downlink === 'number' ? conn.downlink : null;

  const mime = detectMimeTypes();

  let videoInputCount = 0;
  let audioInputCount = 0;
  let audioOutputCount = 0;
  let audioInputs: MediaDeviceOption[] = [];
  let videoInputs: MediaDeviceOption[] = [];

  if (navigator.mediaDevices?.enumerateDevices) {
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      const vInputs = devices.filter((d) => d.kind === 'videoinput');
      const aInputs = devices.filter((d) => d.kind === 'audioinput');
      videoInputCount = vInputs.length;
      audioInputCount = aInputs.length;
      audioOutputCount = devices.filter((d) => d.kind === 'audiooutput').length;
      audioInputs = aInputs.map((d, idx) => ({
        deviceId: d.deviceId,
        label: d.label || `Entrada de audio ${idx + 1} (autoriza para ver nombre)`,
      }));
      videoInputs = vInputs.map((d, idx) => ({
        deviceId: d.deviceId,
        label: d.label || `Cámara / Capturadora ${idx + 1} (autoriza para ver nombre)`,
      }));
    } catch {
      // Permission not granted yet
    }
  }

  return {
    osLabel,
    isWindows10,
    browserLabel,
    cpuThreads,
    ramGbEstimate,
    ramCappedByBrowser,
    gpuRenderer: gpu.renderer,
    gpuVendor: gpu.vendor,
    isHybridLaptopRisk,
    screenWidth: window.screen.width,
    screenHeight: window.screen.height,
    devicePixelRatio: window.devicePixelRatio || 1,
    downlinkMbps,
    supportedMimeTypes: mime.supported,
    preferredMimeType: mime.preferred,
    videoInputCount,
    audioInputCount,
    audioOutputCount,
    audioInputs,
    videoInputs,
  };
}

export function applySafeMode720p30(prev: EnvironmentOverrides): EnvironmentOverrides {
  return {
    ...prev,
    goal: 'low_spec',
    ecoMode: true,
    ecoResolution: '720p',
    preferredFps: 30,
    minimalUiWhileRecording: true,
  };
}

export function computeAdaptiveProfile(
  probe: HardwareProbeResult,
  overrides: EnvironmentOverrides
): AdaptiveProfile {
  const hasHardwareEncoder =
    overrides.gpuVendor === 'nvidia' ||
    overrides.gpuVendor === 'amd' ||
    overrides.gpuVendor === 'intel';
  const isWeakPc =
    overrides.ecoMode ||
    overrides.goal === 'low_spec' ||
    overrides.ramGb <= 6 ||
    probe.cpuThreads <= 4 ||
    overrides.gpuVendor === 'software';

  let canvasWidth = 1280;
  let canvasHeight = 720;
  let outputWidth = 1280;
  let outputHeight = 720;
  let fps: 24 | 30 | 60 = 30;
  let videoBitrateKbps = 3200;
  let audioBitrateKbps: 128 | 160 | 192 | 256 = 192;
  let downscaleFilter: 'Bicubic' | 'Lanczos' | 'Bilinear' = 'Bilinear';

  if (isWeakPc) {
    const use540p = overrides.ecoMode && overrides.ecoResolution === '540p';
    canvasWidth = use540p ? 960 : 1280;
    canvasHeight = use540p ? 540 : 720;
    outputWidth = canvasWidth;
    outputHeight = canvasHeight;
    fps = overrides.preferredFps ?? (overrides.ecoMode ? 24 : 30);
    if (use540p) {
      videoBitrateKbps = overrides.outputMode === 'streaming' ? 2000 : 2500;
    } else {
      videoBitrateKbps = overrides.outputMode === 'streaming' ? 2500 : 3000;
    }
    audioBitrateKbps = 192;
    downscaleFilter = 'Bilinear';
  } else if (overrides.goal === 'gaming') {
    if (overrides.gpuVendor === 'nvidia' || overrides.gpuVendor === 'amd') {
      canvasWidth = 1920;
      canvasHeight = 1080;
      outputWidth =
        overrides.outputMode === 'streaming' && overrides.uploadMbps < 8 ? 1600 : 1920;
      outputHeight =
        overrides.outputMode === 'streaming' && overrides.uploadMbps < 8 ? 900 : 1080;
      fps = 60;
      videoBitrateKbps =
        overrides.outputMode === 'local_recording'
          ? 12000
          : Math.min(6000, Math.max(3000, Math.round(overrides.uploadMbps * 650)));
      audioBitrateKbps = 256;
      downscaleFilter = 'Lanczos';
    } else {
      canvasWidth = 1280;
      canvasHeight = 720;
      outputWidth = 1280;
      outputHeight = 720;
      fps = 30;
      videoBitrateKbps = overrides.outputMode === 'local_recording' ? 4500 : 3500;
      audioBitrateKbps = 192;
      downscaleFilter = 'Bicubic';
    }
  } else if (overrides.goal === 'tutorials') {
    canvasWidth = 1920;
    canvasHeight = 1080;
    outputWidth = overrides.ramGb >= 8 ? 1920 : 1280;
    outputHeight = overrides.ramGb >= 8 ? 1080 : 720;
    fps = 30;
    videoBitrateKbps = overrides.outputMode === 'local_recording' ? 6500 : 4500;
    audioBitrateKbps = 256;
    downscaleFilter = 'Bicubic';
  } else {
    canvasWidth = 1280;
    canvasHeight = 720;
    outputWidth = 1280;
    outputHeight = 720;
    fps = 30;
    videoBitrateKbps = 3000;
    audioBitrateKbps = 192;
    downscaleFilter = 'Bilinear';
  }

  let encoderLabel = 'x264 (CPU VeryFast)';
  let obsEncoderId = 'obs_x264';
  if (overrides.gpuVendor === 'nvidia') {
    encoderLabel = 'NVIDIA NVENC H.264';
    obsEncoderId = 'ffmpeg_nvenc';
  } else if (overrides.gpuVendor === 'amd') {
    encoderLabel = 'AMD HW H.264 (AMF)';
    obsEncoderId = 'amd_amf_h264';
  } else if (overrides.gpuVendor === 'intel') {
    encoderLabel = 'Intel QuickSync H.264 (iGPU)';
    obsEncoderId = 'obs_qsv11';
  }

  const rateControl: 'CBR' | 'CQP' =
    overrides.outputMode === 'local_recording' && hasHardwareEncoder ? 'CQP' : 'CBR';

  const reasons: string[] = [];
  if (isWeakPc) {
    reasons.push(
      `Lienzo ligero ${canvasWidth}×${canvasHeight} · ${fps} fps con escala Bilinear para proteger los núcleos del procesador (${probe.cpuThreads} hilos) mientras Cubase 5 procesa audio.`
    );
  } else if (overrides.goal === 'tutorials') {
    reasons.push(
      'Se priorizó nitidez de pantalla a 30 fps y audio de 256 kbps para capturar DAWs y tutoriales musicales sin perder claridad.'
    );
  } else if (overrides.goal === 'gaming') {
    reasons.push(
      `Se habilitaron 60 fps usando ${encoderLabel} para capturar movimiento rápido sin afectar tu flujo de trabajo.`
    );
  } else {
    reasons.push(
      'Perfil equilibrado de bajo consumo para presentaciones y captura simultánea de audio externo.'
    );
  }

  if (overrides.gpuVendor === 'intel') {
    reasons.push(
      'Aunque no tengas placa de video dedicada, tu Intel Core i3 incluye Intel QuickSync (gráfica integrada HD): úsalo en OBS en lugar de x264 para evitar que Cubase se trabe.'
    );
  }

  const rateLabel =
    overrides.sampleRateHz > 0
      ? `${(overrides.sampleRateHz / 1000).toFixed(1)} kHz (${overrides.sampleRateHz} Hz)`
      : 'la frecuencia nativa automática del dispositivo';

  reasons.push(
    `Frecuencia de muestreo configurada en ${rateLabel} para adaptarse a tu interfaz y proyecto de Cubase 5.`
  );

  const win10Tips: string[] = [];
  if (overrides.gpuVendor === 'intel') {
    win10Tips.push(
      'En laptops Lenovo IdeaPad / Intel Core i3: conecta siempre el cargador y pon Windows 10 en Plan de energía "Alto rendimiento" (en modo equilibrado/batería el i3 baja su velocidad y corta el audio).'
    );
    win10Tips.push(
      'En OBS Studio elige el codificador "QuickSync H.264" (Target Usage: Balanced o Speed) para no cargar los 2 núcleos físicos del i3.'
    );
  }
  if (overrides.asioMode === 'dual_interface') {
    win10Tips.push(
      'Doble placa: deja la iCON Utrack Pro en ASIO para Cubase 5 (búfer 256–512 muestras) y entra por la PreSonus AudioBox GO al canal "Entrada Placa / Cubase 5".'
    );
  } else if (overrides.asioMode === 'reastream_vst') {
    win10Tips.push(
      'Inserta ReaStream (ReaPlugs VST) en el Stereo Out de Cubase 5 en modo "Send audio -> local broadcast".'
    );
  } else {
    win10Tips.push(
      'En Cubase 5 activa "Liberar controlador ASIO en segundo plano" o usa FlexASIO para compartir la placa.'
    );
  }

  win10Tips.push(
    overrides.sampleRateHz > 0
      ? `Asegura que Windows (mmsys.cpl), Cubase 5 (Mayús+S) y el mezclador estén todos en ${overrides.sampleRateHz} Hz.`
      : 'Con frecuencia automática, Windows (mmsys.cpl) y el navegador negociarán la frecuencia nativa de la interfaz; asegúrate de igualarla en Cubase 5 (Mayús+S).'
  );

  const goalNames: Record<EnvironmentOverrides['goal'], string> = {
    tutorials: 'Producción / Tutoriales DAW',
    gaming: 'Videojuegos Fluido Win10',
    meetings: 'Reuniones y Sesiones',
    low_spec: 'Modo Ligero + DAW estable',
  };

  return {
    name: goalNames[overrides.goal],
    canvasWidth,
    canvasHeight,
    outputWidth,
    outputHeight,
    fps,
    videoBitrateKbps,
    audioBitrateKbps,
    sampleRateHz: overrides.sampleRateHz,
    asioMode: overrides.asioMode,
    ecoMode: overrides.ecoMode,
    encoderLabel,
    obsEncoderId,
    rateControl,
    keyframeSec: 2,
    downscaleFilter,
    mimeType: probe.preferredMimeType,
    reasons,
    win10Tips,
  };
}

export function buildObsBasicIni(profile: AdaptiveProfile): string {
  const scaleTypeMap = {
    Bilinear: 'bilinear',
    Bicubic: 'bicubic',
    Lanczos: 'lanczos',
  };

  return `[General]
Name=${profile.name}

[Output]
Mode=Advanced

[AdvOut]
TrackIndex=1
RecType=Standard
RecFormat=mkv
RecEncoder=${profile.obsEncoderId}
Encoder=${profile.obsEncoderId}
RateControl=${profile.rateControl}
Bitrate=${profile.videoBitrateKbps}
KeyframeInterval=${profile.keyframeSec}
AudioBitrate=${profile.audioBitrateKbps}

[Video]
BaseCX=${profile.canvasWidth}
BaseCY=${profile.canvasHeight}
OutputCX=${profile.outputWidth}
OutputCY=${profile.outputHeight}
FPSType=0
FPSCommon=${profile.fps}
ScaleType=${scaleTypeMap[profile.downscaleFilter]}

[Audio]
SampleRate=${profile.sampleRateHz}
ChannelSetup=Stereo
`;
}
