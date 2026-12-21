//! Honest FFmpeg capability & encoder detection.
//! Never assumes Intel Quick Sync (or any GPU encoder) works just because it is listed;
//! performs a real 2-frame null encode self-test before marking an encoder usable.

use std::process::{Command, Stdio};

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EncoderCapability {
    pub id: String,
    pub label: String,
    pub kind: String, // "hardware" | "software"
    pub vendor: String, // "intel" | "nvidia" | "amd" | "windows" | "cpu"
    pub listed: bool,
    pub tested_ok: bool,
    pub reason: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaCapabilitiesReport {
    pub ffmpeg_available: bool,
    pub ffprobe_available: bool,
    pub ffmpeg_version: String,
    pub encoders: Vec<EncoderCapability>,
    pub recommended_encoder_id: String,
    pub qsv_status: String,
    pub supported_containers: Vec<String>,
    pub probe_note: String,
}

#[derive(Clone, Copy)]
struct CandidateEncoder {
    id: &'static str,
    label: &'static str,
    kind: &'static str,
    vendor: &'static str,
    extra_args: &'static [&'static str],
}

const CANDIDATES: &[CandidateEncoder] = &[
    CandidateEncoder {
        id: "h264_qsv",
        label: "Intel Quick Sync H.264",
        kind: "hardware",
        vendor: "intel",
        extra_args: &[],
    },
    CandidateEncoder {
        id: "h264_nvenc",
        label: "NVIDIA NVENC H.264",
        kind: "hardware",
        vendor: "nvidia",
        extra_args: &[],
    },
    CandidateEncoder {
        id: "h264_amf",
        label: "AMD AMF H.264",
        kind: "hardware",
        vendor: "amd",
        extra_args: &[],
    },
    CandidateEncoder {
        id: "h264_mf",
        label: "Windows Media Foundation H.264",
        kind: "hardware",
        vendor: "windows",
        extra_args: &[],
    },
    CandidateEncoder {
        id: "libx264",
        label: "x264 H.264 (CPU veryfast)",
        kind: "software",
        vendor: "cpu",
        extra_args: &["-preset", "veryfast"],
    },
    CandidateEncoder {
        id: "libvpx",
        label: "VP8 (CPU realtime)",
        kind: "software",
        vendor: "cpu",
        extra_args: &["-deadline", "realtime", "-cpu-used", "8"],
    },
];

pub fn ffmpeg_binary_name() -> &'static str {
    "ffmpeg"
}

pub fn ffprobe_binary_name() -> &'static str {
    "ffprobe"
}

fn check_binary_version(bin: &str) -> Option<String> {
    let out = Command::new(bin)
        .arg("-version")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let first = String::from_utf8_lossy(&out.stdout)
        .lines()
        .next()
        .unwrap_or("")
        .trim()
        .to_string();
    Some(first)
}

fn run_two_frame_self_test(candidate: &CandidateEncoder) -> (bool, String) {
    let mut cmd = Command::new(ffmpeg_binary_name());
    cmd.args([
        "-hide_banner",
        "-loglevel",
        "error",
        "-f",
        "lavfi",
        "-i",
        "testsrc=duration=0.2:size=320x180:rate=24",
        "-frames:v",
        "2",
        "-c:v",
        candidate.id,
    ]);
    for arg in candidate.extra_args {
        cmd.arg(arg);
    }
    cmd.args(["-f", "null", "-"])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped());

    match cmd.output() {
        Ok(out) if out.status.success() => (true, "Autoprueba real de 2 fotogramas aprobada.".into()),
        Ok(out) => {
            let err = String::from_utf8_lossy(&out.stderr)
                .lines()
                .next()
                .unwrap_or("No se pudo inicializar el codificador.")
                .trim()
                .to_string();
            let concise = if err.len() > 160 {
                format!("{}...", &err[..157])
            } else {
                err
            };
            (false, concise)
        }
        Err(_) => (false, "No se pudo ejecutar ffmpeg para probar el codificador.".into()),
    }
}

pub fn probe_media_capabilities() -> MediaCapabilitiesReport {
    let Some(version) = check_binary_version(ffmpeg_binary_name()) else {
        return MediaCapabilitiesReport {
            ffmpeg_available: false,
            ffprobe_available: check_binary_version(ffprobe_binary_name()).is_some(),
            ffmpeg_version: "No instalado".into(),
            encoders: Vec::new(),
            recommended_encoder_id: "webview_mediarecorder".into(),
            qsv_status: "No verificable: ffmpeg no está instalado en este equipo.".into(),
            supported_containers: vec!["mkv".into(), "webm".into()],
            probe_note: "La grabación progresiva a disco funciona mediante escritura incremental de fragmentos. Instala ffmpeg para remux/recuperación avanzada y codificación H.264/Quick Sync.".into(),
        };
    };

    let ffprobe_available = check_binary_version(ffprobe_binary_name()).is_some();
    let encoders_out = Command::new(ffmpeg_binary_name())
        .args(["-hide_banner", "-encoders"])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .output();

    let listed_text = encoders_out
        .ok()
        .map(|o| String::from_utf8_lossy(&o.stdout).to_string())
        .unwrap_or_default();

    let mut encoders = Vec::new();
    let mut qsv_status = "h264_qsv no incluido en esta compilación de ffmpeg.".to_string();

    for cand in CANDIDATES {
        let listed = listed_text
            .lines()
            .any(|line| line.split_whitespace().nth(1) == Some(cand.id));
        if !listed {
            encoders.push(EncoderCapability {
                id: cand.id.into(),
                label: cand.label.into(),
                kind: cand.kind.into(),
                vendor: cand.vendor.into(),
                listed: false,
                tested_ok: false,
                reason: "No compilado en este binario de ffmpeg.".into(),
            });
            continue;
        }

        let (tested_ok, reason) = run_two_frame_self_test(cand);
        if cand.id == "h264_qsv" {
            qsv_status = if tested_ok {
                "Intel Quick Sync (h264_qsv) disponible y verificado con prueba real.".into()
            } else {
                format!(
                    "Listed en ffmpeg, pero falló la autoprueba real: {}",
                    reason
                )
            };
        }
        encoders.push(EncoderCapability {
            id: cand.id.into(),
            label: cand.label.into(),
            kind: cand.kind.into(),
            vendor: cand.vendor.into(),
            listed: true,
            tested_ok,
            reason,
        });
    }

    let recommended_encoder_id = encoders
        .iter()
        .find(|e| e.kind == "hardware" && e.tested_ok)
        .or_else(|| encoders.iter().find(|e| e.id == "libx264" && e.tested_ok))
        .or_else(|| encoders.iter().find(|e| e.tested_ok))
        .map(|e| e.id.clone())
        .unwrap_or_else(|| "webview_mediarecorder".into());

    MediaCapabilitiesReport {
        ffmpeg_available: true,
        ffprobe_available,
        ffmpeg_version: version,
        encoders,
        recommended_encoder_id,
        qsv_status,
        supported_containers: vec!["mkv".into(), "webm".into(), "mp4".into()],
        probe_note: "Cada codificador se marca disponible únicamente tras aprobar una autoprueba real de 2 fotogramas.".into(),
    }
}
