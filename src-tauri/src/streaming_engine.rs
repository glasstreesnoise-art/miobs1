//! Real RTMP / RTMPS live streaming engine managed as a native FFmpeg subprocess.
//!
//! Architecture highlights:
//! - Receives ONE composed A/V stream via stdin (`pipe:0`) from Kadro Studio's existing
//!   scene compositor + Stage 1 Master audio bus (no duplicate FX or mixer chain).
//! - Reuses Stage 3 encoder probing (`encoders.rs`) — never forces `h264_qsv` when
//!   self-test fails.
//! - Supports `stream_only` and `stream_and_record` (single-encode FFmpeg `tee` muxer
//!   so local recording does not double CPU load on Intel Core i3-6100U).
//! - Never reports `streaming` until FFmpeg actually emits progress frames/bytes.
//! - Redacts stream keys from every stderr line, error message, and status snapshot.

use std::io::{BufRead, BufReader, Write};
use std::path::PathBuf;
use std::process::{Child, Stdio};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

use crate::disk_space::{query_disk_space, DiskSpaceInfo, MIN_FREE_BYTES_TO_START};
use crate::encoders::{ffmpeg_command, probe_media_capabilities, strip_windows_verbatim_prefix};
use crate::recording_engine::RecordingManifest;
use crate::secrets::{redact_secret, validate_stream_key};
use crate::security::{resolve_confined_child, validate_no_traversal, write_bytes_atomic};

const MAX_RECONNECT_ATTEMPTS: u32 = 3;
const MAX_STREAM_CHUNK_BYTES: usize = 16 * 1024 * 1024;
const MAX_INIT_SEGMENT_BYTES: usize = 1024 * 1024;
const MANIFEST_SUFFIX: &str = ".kadro-rec.json";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum StreamPlatform {
    Youtube,
    RtmpCustom,
    RtmpsCustom,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum StreamState {
    Disconnected,
    Preparing,
    Connecting,
    Streaming,
    Reconnecting,
    Stopping,
    Error,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum StreamOutputMode {
    StreamOnly,
    StreamAndRecord,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StreamConfig {
    pub platform: StreamPlatform,
    pub server_url: String,
    /// Optional ephemeral stream key provided for the session. If omitted,
    /// the engine attempts to load it from Windows DPAPI via `credential_id`.
    pub stream_key: Option<String>,
    pub credential_id: Option<String>,
    pub encoder_id: Option<String>,
    pub width: u32,
    pub height: u32,
    pub fps: u32,
    pub video_bitrate_kbps: u32,
    pub audio_bitrate_kbps: u32,
    pub sample_rate_hz: u32,
    pub output_mode: StreamOutputMode,
    pub recording_dir: Option<String>,
    pub recording_filename: Option<String>,
    pub auto_reconnect: Option<bool>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StreamMetrics {
    pub elapsed_sec: f64,
    pub effective_bitrate_kbps: Option<f64>,
    pub effective_fps: Option<f64>,
    pub frames_sent: u64,
    pub dropped_frames: u64,
    pub duplicate_frames: u64,
    pub bytes_sent: u64,
    pub speed: Option<f64>,
    pub cpu_percent: Option<f64>,
    pub memory_bytes: Option<u64>,
    pub reconnect_count: u32,
    pub metrics_origin: String, // "ffmpeg_real" | "idle"
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StreamStatusSnapshot {
    pub state: StreamState,
    pub platform: Option<StreamPlatform>,
    pub server_host_masked: Option<String>,
    pub active_encoder: Option<String>,
    pub encoder_note: Option<String>,
    pub output_mode: Option<StreamOutputMode>,
    pub recording_part_path: Option<String>,
    pub audio_source_note: String,
    pub metrics: StreamMetrics,
    pub last_error: Option<String>,
    pub last_log_line: Option<String>,
}

/// Validates that a streaming URL uses strictly `rtmp://` or `rtmps://`, contains no
/// userinfo credentials, control chars, whitespace, or metadata host addresses.
pub fn validate_stream_url(raw: &str) -> Result<(String, String, String), String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("La URL del servidor de transmisión no puede estar vacía.".into());
    }
    if trimmed.len() > 512 {
        return Err("La URL del servidor es demasiado larga.".into());
    }
    if trimmed
        .chars()
        .any(|c| c.is_control() || c.is_whitespace() || c == '|' || c == ';')
    {
        return Err("La URL del servidor contiene caracteres no permitidos.".into());
    }

    let (scheme, rest) = if let Some(r) = trimmed.strip_prefix("rtmps://") {
        ("rtmps", r)
    } else if let Some(r) = trimmed.strip_prefix("rtmp://") {
        ("rtmp", r)
    } else {
        return Err("Solo se permiten protocolos rtmp:// o rtmps://.".into());
    };

    let authority = rest.split('/').next().unwrap_or("");
    let path_part = rest.find('/').map(|idx| &rest[idx..]).unwrap_or("");
    if authority.is_empty() {
        return Err("La URL debe incluir un servidor válido.".into());
    }
    if authority.contains('@') {
        return Err("No incluyas usuario/contraseña dentro de la URL del servidor.".into());
    }

    let (host, port_str) = if let Some(colon) = authority.rfind(':') {
        (&authority[..colon], Some(&authority[colon + 1..]))
    } else {
        (authority, None)
    };

    if host.is_empty() || host.eq_ignore_ascii_case("169.254.169.254") {
        return Err("El host del servidor no es válido.".into());
    }
    if let Some(p) = port_str {
        let port: u16 = p
            .parse()
            .map_err(|_| "El puerto del servidor debe estar entre 1 y 65535.".to_string())?;
        if port == 0 {
            return Err("El puerto del servidor debe estar entre 1 y 65535.".into());
        }
    }

    let clean_url = trimmed.trim_end_matches('/').to_string();
    let masked = format!("{}://{}{}", scheme, authority, path_part);
    Ok((clean_url, scheme.to_string(), masked))
}

fn validate_stream_params(cfg: &StreamConfig) -> Result<(), String> {
    if cfg.width < 320 || cfg.width > 3840 || cfg.height < 180 || cfg.height > 2160 {
        return Err("Resolución fuera de rango válido (320×180 a 3840×2160).".into());
    }
    if cfg.fps < 15 || cfg.fps > 60 {
        return Err("FPS fuera de rango válido (15 a 60).".into());
    }
    if cfg.video_bitrate_kbps < 400 || cfg.video_bitrate_kbps > 25000 {
        return Err("Bitrate de video fuera de rango (400 a 25000 kbps).".into());
    }
    if cfg.audio_bitrate_kbps < 64 || cfg.audio_bitrate_kbps > 320 {
        return Err("Bitrate de audio fuera de rango (64 a 320 kbps).".into());
    }
    if cfg.sample_rate_hz != 0 && (cfg.sample_rate_hz < 8000 || cfg.sample_rate_hz > 192000) {
        return Err("Frecuencia de audio fuera de rango válido.".into());
    }
    Ok(())
}

/// Builds a redacted target URL with the key attached strictly for FFmpeg invocation.
fn build_publish_url(base_url: &str, key: &str) -> String {
    format!("{}/{}", base_url.trim_end_matches('/'), key)
}

/// Escapes special characters required by FFmpeg's `tee` muxer path syntax.
fn escape_tee_path(value: &str) -> String {
    value
        .replace('\\', "\\\\")
        .replace(':', "\\:")
        .replace('|', "\\|")
        .replace('[', "\\[")
        .replace(']', "\\]")
}

fn check_free_space_for_stream_recording(
    space_res: Result<DiskSpaceInfo, String>,
) -> Result<(), String> {
    let space = space_res.map_err(|err| {
        format!(
            "No se pudo verificar el espacio libre para grabación simultánea: {}",
            err
        )
    })?;
    if space.total_bytes > 0 && space.free_bytes < MIN_FREE_BYTES_TO_START {
        return Err(format!(
            "Espacio libre insuficiente para grabación simultánea ({} MB libres; se requieren al menos {} MB).",
            space.free_bytes / (1024 * 1024),
            MIN_FREE_BYTES_TO_START / (1024 * 1024)
        ));
    }
    Ok(())
}

fn build_encoder_args(encoder_id: &str, cfg: &StreamConfig) -> Vec<String> {
    let gop = (cfg.fps.saturating_mul(2)).to_string(); // 2s keyframe interval (YouTube/RTMP standard)
    let vb = format!("{}k", cfg.video_bitrate_kbps);
    let maxrate = format!("{}k", cfg.video_bitrate_kbps);
    let bufsize = format!("{}k", cfg.video_bitrate_kbps.saturating_mul(2));
    let fps_s = cfg.fps.to_string();
    let ab = format!("{}k", cfg.audio_bitrate_kbps);

    let mut args = vec![
        "-c:v".into(),
        encoder_id.into(),
        "-flags".into(),
        "+global_header".into(),
        "-r".into(),
        fps_s,
        "-g".into(),
        gop,
        "-keyint_min".into(),
        cfg.fps.to_string(),
        "-pix_fmt".into(),
        "yuv420p".into(),
        "-b:v".into(),
        vb,
        "-maxrate".into(),
        maxrate,
        "-bufsize".into(),
        bufsize,
    ];

    match encoder_id {
        "libx264" => {
            args.extend([
                "-preset".into(),
                "veryfast".into(),
                "-tune".into(),
                "zerolatency".into(),
                "-sc_threshold".into(),
                "0".into(),
            ]);
        }
        "h264_qsv" => {
            args.extend(["-preset".into(), "veryfast".into(), "-low_power".into(), "0".into()]);
        }
        "h264_nvenc" => {
            args.extend(["-preset".into(), "p4".into(), "-tune".into(), "ll".into()]);
        }
        _ => {}
    }

    args.extend(["-c:a".into(), "aac".into(), "-b:a".into(), ab, "-ac".into(), "2".into()]);
    if cfg.sample_rate_hz > 0 {
        args.extend(["-ar".into(), cfg.sample_rate_hz.to_string()]);
    }
    args
}

#[derive(Default)]
struct SharedStreamInner {
    state: Option<StreamState>,
    platform: Option<StreamPlatform>,
    server_host_masked: Option<String>,
    active_encoder: Option<String>,
    encoder_note: Option<String>,
    output_mode: Option<StreamOutputMode>,
    recording_part_path: Option<PathBuf>,
    recording_target_path: Option<PathBuf>,
    recording_manifest_path: Option<PathBuf>,
    started_at: Option<Instant>,
    frames_sent: u64,
    dropped_frames: u64,
    duplicate_frames: u64,
    bytes_sent: u64,
    effective_fps: Option<f64>,
    effective_bitrate_kbps: Option<f64>,
    speed: Option<f64>,
    reconnect_count: u32,
    auto_reconnect: bool,
    last_error: Option<String>,
    last_log_line: Option<String>,
    secret_for_redaction: String,
    active_child: Option<Child>,
    active_child_pid: Option<u32>,
    last_config: Option<StreamConfig>,
    last_publish_url: Option<String>,
    last_encoder_id: Option<String>,
    init_segment: Option<Vec<u8>>,
    stop_requested: bool,
}

#[derive(Clone, Default)]
pub struct StreamingManager {
    inner: Arc<Mutex<SharedStreamInner>>,
}

impl StreamingManager {
    fn snapshot_from_guard(g: &SharedStreamInner) -> StreamStatusSnapshot {
        let state = g.state.unwrap_or(StreamState::Disconnected);
        let elapsed_sec = g
            .started_at
            .map(|t| t.elapsed().as_secs_f64())
            .unwrap_or(0.0);
        let has_real = g.frames_sent > 0 || g.bytes_sent > 0;
        let (cpu_percent, memory_bytes) = g
            .active_child_pid
            .map(sample_child_process_metrics)
            .unwrap_or((None, None));
        StreamStatusSnapshot {
            state,
            platform: g.platform,
            server_host_masked: g.server_host_masked.clone(),
            active_encoder: g.active_encoder.clone(),
            encoder_note: g.encoder_note.clone(),
            output_mode: g.output_mode,
            recording_part_path: g
                .recording_part_path
                .as_ref()
                .map(|p| p.to_string_lossy().to_string()),
            audio_source_note: "Audio proveniente del bus Master de Kadro Studio (Etapa 1). El backend nativo WASAPI/ASIO de Etapa 4 sigue pendiente de compilación y pruebas físicas en Windows 10.".into(),
            metrics: StreamMetrics {
                elapsed_sec,
                effective_bitrate_kbps: g.effective_bitrate_kbps,
                effective_fps: g.effective_fps,
                frames_sent: g.frames_sent,
                dropped_frames: g.dropped_frames,
                duplicate_frames: g.duplicate_frames,
                bytes_sent: g.bytes_sent,
                speed: g.speed,
                cpu_percent,
                memory_bytes,
                reconnect_count: g.reconnect_count,
                metrics_origin: if has_real {
                    "ffmpeg_real".into()
                } else {
                    "idle".into()
                },
            },
            last_error: g.last_error.clone(),
            last_log_line: g.last_log_line.clone(),
        }
    }

    pub fn status(&self) -> StreamStatusSnapshot {
        let g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        Self::snapshot_from_guard(&g)
    }

    fn select_verified_encoder(&self, requested: Option<&str>) -> Result<(String, String), String> {
        let report = probe_media_capabilities();
        if !report.ffmpeg_available {
            return Err(
                "FFmpeg no está disponible en este equipo; no es posible iniciar transmisión RTMP/RTMPS real."
                    .into(),
            );
        }

        if let Some(req) = requested {
            if let Some(found) = report.encoders.iter().find(|e| e.id == req) {
                if found.tested_ok {
                    return Ok((found.id.clone(), found.reason.clone()));
                }
                // Fallback without forcing broken hardware acceleration
                if let Some(fallback) = report.encoders.iter().find(|e| e.tested_ok) {
                    return Ok((
                        fallback.id.clone(),
                        format!(
                            "Codificador solicitado '{}' falló autoprueba; usando '{}' ({}).",
                            req, fallback.id, fallback.reason
                        ),
                    ));
                }
            }
        }

        if let Some(rec) = report
            .encoders
            .iter()
            .find(|e| e.id == report.recommended_encoder_id && e.tested_ok)
            .or_else(|| report.encoders.iter().find(|e| e.tested_ok))
        {
            return Ok((rec.id.clone(), rec.reason.clone()));
        }

        Err("Ningún codificador de video aprobó la autoprueba real de FFmpeg.".into())
    }

    pub fn start(
        &self,
        cfg: StreamConfig,
        resolved_key: String,
    ) -> Result<StreamStatusSnapshot, String> {
        let clean_key = validate_stream_key(&resolved_key)?;
        let (clean_url, _scheme, masked_url) = validate_stream_url(&cfg.server_url)?;
        validate_stream_params(&cfg)?;

        {
            let mut g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            if matches!(
                g.state,
                Some(StreamState::Preparing)
                    | Some(StreamState::Connecting)
                    | Some(StreamState::Streaming)
                    | Some(StreamState::Reconnecting)
            ) {
                return Err("Ya hay una transmisión en curso. Detenla antes de iniciar otra.".into());
            }
            g.state = Some(StreamState::Preparing);
            g.platform = Some(cfg.platform);
            g.server_host_masked = Some(masked_url.clone());
            g.output_mode = Some(cfg.output_mode);
            g.last_error = None;
            g.last_log_line = None;
            g.frames_sent = 0;
            g.dropped_frames = 0;
            g.duplicate_frames = 0;
            g.bytes_sent = 0;
            g.effective_fps = None;
            g.effective_bitrate_kbps = None;
            g.speed = None;
            g.reconnect_count = 0;
            g.auto_reconnect = cfg.auto_reconnect.unwrap_or(true);
            g.stop_requested = false;
            g.secret_for_redaction = clean_key.clone();
            g.active_child_pid = None;
            g.last_config = None;
            g.last_publish_url = None;
            g.last_encoder_id = None;
            g.init_segment = None;
            g.recording_part_path = None;
            g.recording_target_path = None;
            g.recording_manifest_path = None;
        }

        let (encoder_id, encoder_note) = match self.select_verified_encoder(cfg.encoder_id.as_deref()) {
            Ok(v) => v,
            Err(err) => {
                let mut g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
                g.state = Some(StreamState::Error);
                g.last_error = Some(err.clone());
                return Err(err);
            }
        };

        let mut rec_paths: Option<(PathBuf, PathBuf, PathBuf)> = None;
        if cfg.output_mode == StreamOutputMode::StreamAndRecord {
            let prep_res: Result<(PathBuf, PathBuf, PathBuf), String> = (|| {
                let dir = cfg
                    .recording_dir
                    .as_deref()
                    .ok_or_else(|| "Indica una carpeta válida para la grabación simultánea.".to_string())?;
                let dir_path = validate_no_traversal(dir)?;
                if !dir_path.is_absolute() {
                    return Err("La carpeta de grabación debe ser absoluta.".into());
                }
                std::fs::create_dir_all(&dir_path)
                    .map_err(|e| format!("No se pudo preparar la carpeta de grabación: {}", e))?;
                check_free_space_for_stream_recording(query_disk_space(&dir_path))?;

                let raw_name = cfg
                    .recording_filename
                    .clone()
                    .unwrap_or_else(|| format!("Kadro_Live_{}.mkv", now_epoch_secs()));
                let target_path = resolve_confined_child(&dir_path, &raw_name, &["mkv"])?;
                let part_name = format!(
                    "{}.part",
                    target_path
                        .file_name()
                        .and_then(|s| s.to_str())
                        .unwrap_or("live.mkv")
                );
                let part_path = dir_path.join(part_name);
                let manifest_path = dir_path.join(format!(
                    "{}{}",
                    target_path
                        .file_name()
                        .and_then(|s| s.to_str())
                        .unwrap_or("live.mkv"),
                    MANIFEST_SUFFIX
                ));

                let manifest = RecordingManifest {
                    id: format!("live-{}", now_epoch_ms()),
                    target_path: target_path.to_string_lossy().to_string(),
                    part_path: part_path.to_string_lossy().to_string(),
                    container: "mkv".into(),
                    mode: "ffmpeg_tee".into(),
                    encoder_id: encoder_id.clone(),
                    state: "recording".into(),
                    started_at_ms: now_epoch_ms(),
                    bytes_written: 0,
                    chunks_written: 0,
                    width: cfg.width,
                    height: cfg.height,
                    fps: cfg.fps,
                    sample_rate_hz: cfg.sample_rate_hz,
                };
                if let Ok(json) = serde_json::to_vec_pretty(&manifest) {
                    let _ = write_bytes_atomic(&manifest_path, &json);
                }
                Ok((target_path, part_path, manifest_path))
            })();

            match prep_res {
                Ok(paths) => rec_paths = Some(paths),
                Err(err) => {
                    let mut g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
                    g.state = Some(StreamState::Error);
                    g.last_error = Some(err.clone());
                    return Err(err);
                }
            }
        }

        let publish_url = build_publish_url(&clean_url, &clean_key);
        let part_path_ref = rec_paths.as_ref().map(|(_, p, _)| p.clone());
        let child = match spawn_ffmpeg_stream(
            &encoder_id,
            &cfg,
            &publish_url,
            part_path_ref.as_deref(),
            &clean_key,
            Arc::clone(&self.inner),
        ) {
            Ok(c) => c,
            Err(safe_err) => {
                if let Some((_, _, ref manifest)) = rec_paths {
                    let _ = std::fs::remove_file(manifest);
                }
                let mut g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
                g.state = Some(StreamState::Error);
                g.last_error = Some(safe_err.clone());
                return Err(safe_err);
            }
        };

        {
            let mut g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            g.state = Some(StreamState::Connecting);
            g.active_encoder = Some(encoder_id.clone());
            g.encoder_note = Some(encoder_note);
            g.started_at = Some(Instant::now());
            g.active_child_pid = Some(child.id());
            g.last_config = Some(cfg);
            g.last_publish_url = Some(publish_url);
            g.last_encoder_id = Some(encoder_id);
            if let Some((target, part, manifest)) = rec_paths {
                g.recording_target_path = Some(target);
                g.recording_part_path = Some(part);
                g.recording_manifest_path = Some(manifest);
            }
            g.active_child = Some(child);
        }

        Ok(self.status())
    }

    pub fn append_chunk(&self, bytes: &[u8]) -> Result<(), String> {
        if bytes.len() > MAX_STREAM_CHUNK_BYTES {
            return Err("Fragmento multimedia demasiado grande.".into());
        }

        // First write attempt + capture reconnect metadata if pipe fails
        let reconnect_plan = {
            let mut g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            if g.init_segment.is_none() && !bytes.is_empty() && bytes.len() <= MAX_INIT_SEGMENT_BYTES {
                g.init_segment = Some(bytes.to_vec());
            }
            let Some(ref mut child) = g.active_child else {
                return Err("No hay un proceso de transmisión activo.".into());
            };
            let write_res = match child.stdin {
                Some(ref mut stdin) => stdin.write_all(bytes),
                None => Err(std::io::Error::new(
                    std::io::ErrorKind::BrokenPipe,
                    "stdin cerrado",
                )),
            };
            match write_res {
                Ok(()) => return Ok(()),
                Err(err) => {
                    let safe = redact_secret(
                        &format!("Se interrumpió la tubería hacia FFmpeg: {}", err),
                        &g.secret_for_redaction,
                    );
                    g.last_error = Some(safe.clone());
                    let can_reconnect = g.auto_reconnect
                        && !g.stop_requested
                        && g.reconnect_count < MAX_RECONNECT_ATTEMPTS
                        && g.last_config.is_some()
                        && g.last_publish_url.is_some()
                        && g.last_encoder_id.is_some();

                    if !can_reconnect {
                        g.state = Some(StreamState::Error);
                        return Err(safe);
                    }

                    g.reconnect_count += 1;
                    let attempt = g.reconnect_count;
                    g.state = Some(StreamState::Reconnecting);
                    g.last_log_line = Some(format!(
                        "Intentando reconexión real FFmpeg ({}/{})...",
                        attempt, MAX_RECONNECT_ATTEMPTS
                    ));
                    let dead_child = g.active_child.take();
                    g.active_child_pid = None;
                    (
                        dead_child,
                        attempt,
                        g.last_encoder_id.clone().unwrap(),
                        g.last_config.clone().unwrap(),
                        g.last_publish_url.clone().unwrap(),
                        g.recording_part_path.clone(),
                        g.secret_for_redaction.clone(),
                        g.init_segment.clone(),
                        safe,
                    )
                }
            }
        };

        // Reap dead FFmpeg child outside the lock to prevent zombie processes
        let (dead_child, attempt, encoder_id, cfg, publish_url, part_path, secret, init_seg, initial_err) =
            reconnect_plan;
        if let Some(mut dead) = dead_child {
            drop(dead.stdin.take());
            let _ = dead.kill();
            let _ = dead.wait();
        }

        // Bounded backoff outside the lock
        let backoff_ms = (250u64 * u64::from(attempt)).min(1500);
        thread::sleep(Duration::from_millis(backoff_ms));

        {
            let g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            if g.stop_requested {
                return Err("Transmisión detenida durante reconexión.".into());
            }
        }

        // Spawn fresh FFmpeg subprocess and reopen stdin pipe
        let mut new_child = match spawn_ffmpeg_stream(
            &encoder_id,
            &cfg,
            &publish_url,
            part_path.as_deref(),
            &secret,
            Arc::clone(&self.inner),
        ) {
            Ok(c) => c,
            Err(spawn_err) => {
                let mut g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
                g.last_error = Some(spawn_err.clone());
                if g.reconnect_count >= MAX_RECONNECT_ATTEMPTS {
                    g.state = Some(StreamState::Error);
                }
                return Err(spawn_err);
            }
        };

        // Replay cached container header if needed so FFmpeg can decode the resumed pipe
        let mut write_ok = true;
        let mut retry_err = initial_err;
        if let Some(ref mut stdin) = new_child.stdin {
            let need_init = init_seg
                .as_deref()
                .map(|init| init != bytes)
                .unwrap_or(false);
            if need_init {
                if let Some(ref init) = init_seg {
                    if let Err(err) = stdin.write_all(init) {
                        write_ok = false;
                        retry_err = redact_secret(
                            &format!("Falló reenvío de cabecera en reconexión: {}", err),
                            &secret,
                        );
                    }
                }
            }
            if write_ok {
                if let Err(err) = stdin.write_all(bytes) {
                    write_ok = false;
                    retry_err = redact_secret(
                        &format!("Falló escritura tras reconexión FFmpeg: {}", err),
                        &secret,
                    );
                }
            }
        } else {
            write_ok = false;
        }

        if !write_ok {
            drop(new_child.stdin.take());
            let _ = new_child.kill();
            let _ = new_child.wait();
            let mut g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            g.last_error = Some(retry_err.clone());
            if g.reconnect_count >= MAX_RECONNECT_ATTEMPTS {
                g.state = Some(StreamState::Error);
            }
            return Err(retry_err);
        }

        let mut g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        g.active_child_pid = Some(new_child.id());
        g.active_child = Some(new_child);
        g.last_log_line = Some(format!(
            "Tubería FFmpeg reabierta en intento {}/{}.",
            attempt, MAX_RECONNECT_ATTEMPTS
        ));
        Ok(())
    }

    pub fn stop(&self) -> Result<StreamStatusSnapshot, String> {
        let (child_opt, rec_target, rec_part, rec_manifest) = {
            let mut g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            g.stop_requested = true;
            g.state = Some(StreamState::Stopping);
            (
                g.active_child.take(),
                g.recording_target_path.take(),
                g.recording_part_path.take(),
                g.recording_manifest_path.take(),
            )
        };

        if let Some(mut child) = child_opt {
            // Drop stdin so FFmpeg flushes FLV + MKV trailers cleanly
            drop(child.stdin.take());
            let deadline = Instant::now() + Duration::from_secs(4);
            loop {
                match child.try_wait() {
                    Ok(Some(_)) => break,
                    Ok(None) if Instant::now() < deadline => {
                        thread::sleep(Duration::from_millis(80));
                    }
                    _ => {
                        let _ = child.kill();
                        let _ = child.wait();
                        break;
                    }
                }
            }
        }

        // Finalize simultaneous local recording if present
        if let (Some(target), Some(part)) = (rec_target, rec_part) {
            if part.exists() {
                let _ = std::fs::rename(&part, &target);
            }
        }
        if let Some(manifest) = rec_manifest {
            if manifest.exists() {
                let _ = std::fs::remove_file(&manifest);
            }
        }

        let mut g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        g.state = Some(StreamState::Disconnected);
        g.active_child_pid = None;
        g.last_config = None;
        g.last_publish_url = None;
        g.last_encoder_id = None;
        g.init_segment = None;
        g.secret_for_redaction.clear();
        Ok(Self::snapshot_from_guard(&g))
    }

    pub fn graceful_shutdown(&self) {
        let _ = self.stop();
    }
}

fn spawn_ffmpeg_stream(
    encoder_id: &str,
    cfg: &StreamConfig,
    publish_url: &str,
    part_path: Option<&std::path::Path>,
    secret_for_redaction: &str,
    state_ref: Arc<Mutex<SharedStreamInner>>,
) -> Result<Child, String> {
    let mut cmd = ffmpeg_command();
    cmd.args([
        "-hide_banner",
        "-loglevel",
        "warning",
        "-progress",
        "pipe:1",
        "-nostats",
        "-fflags",
        "+genpts",
        "-i",
        "pipe:0",
    ]);
    for arg in build_encoder_args(encoder_id, cfg) {
        cmd.arg(arg);
    }

    if let Some(p) = part_path {
        let clean_part = strip_windows_verbatim_prefix(p);
        let tee_spec = format!(
            "[f=flv:onfail=abort]{}|[f=matroska:onfail=ignore]{}",
            escape_tee_path(publish_url),
            escape_tee_path(&clean_part.to_string_lossy())
        );
        cmd.args(["-map", "0:v:0", "-map", "0:a:0?", "-f", "tee", &tee_spec]);
    } else {
        cmd.args(["-f", "flv", publish_url]);
    }

    cmd.stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    let mut child = cmd.spawn().map_err(|err| {
        redact_secret(
            &format!("No se pudo iniciar FFmpeg: {}", err),
            secret_for_redaction,
        )
    })?;

    let child_pid = child.id();

    if let Some(out) = child.stdout.take() {
        let sref = Arc::clone(&state_ref);
        thread::spawn(move || parse_progress_stream(out, sref, child_pid));
    }

    if let Some(err_stream) = child.stderr.take() {
        let sref = Arc::clone(&state_ref);
        let secret = secret_for_redaction.to_string();
        thread::spawn(move || {
            let reader = BufReader::new(err_stream);
            for line in reader.lines().map_while(Result::ok) {
                let safe = redact_secret(line.trim(), &secret);
                if safe.is_empty() {
                    continue;
                }
                let mut g = sref.lock().unwrap_or_else(|e| e.into_inner());
                if g.active_child_pid != Some(child_pid) {
                    continue;
                }
                g.last_log_line = Some(safe.clone());
                if safe.to_lowercase().contains("error")
                    || safe.to_lowercase().contains("failed")
                    || safe.to_lowercase().contains("refused")
                {
                    g.last_error = Some(safe);
                }
            }
        });
    }

    Ok(child)
}

/// Reads real OS working-set / RSS memory bytes for the active FFmpeg child PID.
/// Never invents CPU% or memory values; returns `(None, None)` if unavailable.
fn sample_child_process_metrics(pid: u32) -> (Option<f64>, Option<u64>) {
    #[cfg(target_os = "linux")]
    {
        let status_path = format!("/proc/{}/status", pid);
        if let Ok(text) = std::fs::read_to_string(status_path) {
            for line in text.lines() {
                if let Some(rest) = line.strip_prefix("VmRSS:") {
                    if let Some(kb_str) = rest.split_whitespace().next() {
                        if let Ok(kb) = kb_str.parse::<u64>() {
                            return (None, Some(kb.saturating_mul(1024)));
                        }
                    }
                }
            }
        }
        (None, None)
    }

    #[cfg(target_os = "windows")]
    {
        #[repr(C)]
        struct ProcessMemoryCounters {
            cb: u32,
            page_fault_count: u32,
            peak_working_set_size: usize,
            working_set_size: usize,
            quota_peak_paged_pool_usage: usize,
            quota_paged_pool_usage: usize,
            quota_peak_non_paged_pool_usage: usize,
            quota_non_paged_pool_usage: usize,
            pagefile_usage: usize,
            peak_pagefile_usage: usize,
        }

        const PROCESS_QUERY_LIMITED_INFORMATION: u32 = 0x1000;

        #[link(name = "kernel32")]
        extern "system" {
            fn OpenProcess(access: u32, inherit: i32, pid: u32) -> *mut std::ffi::c_void;
            fn CloseHandle(handle: *mut std::ffi::c_void) -> i32;
            fn K32GetProcessMemoryInfo(
                process: *mut std::ffi::c_void,
                ppsmem_counters: *mut ProcessMemoryCounters,
                cb: u32,
            ) -> i32;
        }

        unsafe {
            let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
            if handle.is_null() {
                return (None, None);
            }
            let mut counters: ProcessMemoryCounters = std::mem::zeroed();
            counters.cb = std::mem::size_of::<ProcessMemoryCounters>() as u32;
            let ok = K32GetProcessMemoryInfo(handle, &mut counters, counters.cb);
            CloseHandle(handle);
            if ok != 0 {
                return (None, Some(counters.working_set_size as u64));
            }
        }
        (None, None)
    }

    #[cfg(not(any(target_os = "linux", target_os = "windows")))]
    {
        let _ = pid;
        (None, None)
    }
}

fn parse_progress_stream<R: std::io::Read>(
    stream: R,
    state_ref: Arc<Mutex<SharedStreamInner>>,
    expected_pid: u32,
) {
    let reader = BufReader::new(stream);
    for line in reader.lines().map_while(Result::ok) {
        let Some((key, val)) = line.split_once('=') else {
            continue;
        };
        let v = val.trim();
        let mut g = state_ref.lock().unwrap_or_else(|e| e.into_inner());
        if g.active_child_pid != Some(expected_pid) {
            continue;
        }
        match key.trim() {
            "frame" => {
                if let Ok(n) = v.parse::<u64>() {
                    g.frames_sent = n;
                    if n > 0 && matches!(g.state, Some(StreamState::Connecting) | Some(StreamState::Reconnecting)) {
                        g.state = Some(StreamState::Streaming);
                    }
                }
            }
            "fps" => {
                if let Ok(f) = v.parse::<f64>() {
                    g.effective_fps = Some(f);
                }
            }
            "bitrate" => {
                if let Some(num) = v.strip_suffix("kbits/s") {
                    if let Ok(b) = num.trim().parse::<f64>() {
                        g.effective_bitrate_kbps = Some(b);
                    }
                }
            }
            "total_size" => {
                if let Ok(sz) = v.parse::<u64>() {
                    g.bytes_sent = sz;
                    if sz > 0 && matches!(g.state, Some(StreamState::Connecting) | Some(StreamState::Reconnecting)) {
                        g.state = Some(StreamState::Streaming);
                    }
                }
            }
            "drop_frames" => {
                if let Ok(d) = v.parse::<u64>() {
                    g.dropped_frames = d;
                }
            }
            "dup_frames" => {
                if let Ok(d) = v.parse::<u64>() {
                    g.duplicate_frames = d;
                }
            }
            "speed" => {
                if let Some(num) = v.strip_suffix('x') {
                    if let Ok(s) = num.trim().parse::<f64>() {
                        g.speed = Some(s);
                    }
                }
            }
            "progress" if v == "end" => {
                if !g.stop_requested && g.frames_sent == 0 && g.last_error.is_none() {
                    g.last_error = Some("El servidor cerró la conexión antes de iniciar el flujo.".into());
                    g.state = Some(StreamState::Error);
                }
            }
            _ => {}
        }
    }
}

fn now_epoch_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn now_epoch_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_rtmp_and_rtmps_urls() {
        assert!(validate_stream_url("rtmps://a.rtmps.youtube.com/live2").is_ok());
        assert!(validate_stream_url("rtmp://127.0.0.1:1935/live").is_ok());
        assert!(validate_stream_url("https://example.com/live").is_err());
        assert!(validate_stream_url("rtmp://user:pass@example.com/live").is_err());
        assert!(validate_stream_url("rtmp://169.254.169.254/live").is_err());
        assert!(validate_stream_url("rtmp://bad|host/live").is_err());
    }

    #[test]
    fn escapes_tee_special_chars() {
        let escaped = escape_tee_path("C:\\Videos\\out:1[a]|b");
        assert_eq!(escaped, "C\\:\\\\Videos\\\\out\\:1\\[a\\]\\|b");
    }

    #[test]
    fn checks_disk_space_result_safely_for_stream_recording() {
        let make_info = |free_bytes: u64, total_bytes: u64| DiskSpaceInfo {
            path: "C:\\Videos".into(),
            free_bytes,
            total_bytes,
            low_space_warning: false,
            critical: free_bytes < MIN_FREE_BYTES_TO_START,
        };

        assert!(check_free_space_for_stream_recording(Ok(make_info(
            MIN_FREE_BYTES_TO_START,
            10 * MIN_FREE_BYTES_TO_START
        )))
        .is_ok());

        assert!(check_free_space_for_stream_recording(Ok(make_info(
            MIN_FREE_BYTES_TO_START - 1,
            10 * MIN_FREE_BYTES_TO_START
        )))
        .is_err());

        // Disk completely full (total > 0, free == 0) must still be rejected
        assert!(check_free_space_for_stream_recording(Ok(make_info(0, 1024 * 1024))).is_err());

        // Unknown-capacity fallback (total == 0, free == 0) remains allowed
        assert!(check_free_space_for_stream_recording(Ok(make_info(0, 0))).is_ok());

        // Query failure must return an explicit error instead of panicking or ignoring
        let err = check_free_space_for_stream_recording(Err("fallo statvfs".into()))
            .expect_err("expected explicit error when disk query fails");
        assert!(err.contains("fallo statvfs"));
    }
}
