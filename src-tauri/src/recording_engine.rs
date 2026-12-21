//! Progressive direct-to-disk recording engine for Kadro Studio desktop.
//! Streams chunks directly to disk (O(1) RAM) into crash-resilient `.part` files with
//! a sibling `.kadro-rec.json` recovery manifest, free-space guards, and optional FFmpeg remux.

use std::fs::{self, File};
use std::io::{BufWriter, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Instant, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

use crate::disk_space::{query_disk_space, LOW_SPACE_WARNING_BYTES, MIN_FREE_BYTES_TO_START};
use crate::encoders::{ffmpeg_command, strip_windows_verbatim_prefix};
use crate::security::{
    resolve_confined_child, sanitize_basename, validate_no_traversal, write_bytes_atomic,
};

const MAX_SINGLE_CHUNK_BYTES: usize = 32 * 1024 * 1024; // 32 MB safety cap per chunk
const ALLOWED_CONTAINERS: &[&str] = &["mkv", "webm", "mp4"];
const MANIFEST_SUFFIX: &str = ".kadro-rec.json";

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StartDiskRecordingOptions {
    pub directory: String,
    pub filename: String,
    pub container: String,
    pub mode: Option<String>, // "stream_append" | "ffmpeg_pipe"
    pub encoder_id: Option<String>,
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub fps: Option<u32>,
    pub video_bitrate_kbps: Option<u32>,
    pub audio_bitrate_kbps: Option<u32>,
    pub sample_rate_hz: Option<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordingManifest {
    pub id: String,
    pub target_path: String,
    pub part_path: String,
    pub container: String,
    pub mode: String,
    pub encoder_id: String,
    pub state: String, // "recording" | "paused" | "completed" | "recovered" | "interrupted"
    pub started_at_ms: u64,
    pub bytes_written: u64,
    pub chunks_written: u64,
    pub width: u32,
    pub height: u32,
    pub fps: u32,
    pub sample_rate_hz: u32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StartDiskRecordingResult {
    pub id: String,
    pub target_path: String,
    pub part_path: String,
    pub manifest_path: String,
    pub container: String,
    pub mode: String,
    pub free_bytes: u64,
    pub low_space_warning: bool,
    pub warning: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppendChunkResult {
    pub bytes_written: u64,
    pub chunks_written: u64,
    pub free_bytes: u64,
    pub low_space_warning: bool,
    pub warning: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StopDiskRecordingResult {
    pub id: String,
    pub final_path: String,
    pub container: String,
    pub bytes_written: u64,
    pub chunks_written: u64,
    pub duration_sec: f64,
    pub mode: String,
    pub finalized_ok: bool,
    pub warning: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ActiveRecordingStatus {
    pub active: bool,
    pub id: Option<String>,
    pub state: String,
    pub mode: Option<String>,
    pub container: Option<String>,
    pub target_path: Option<String>,
    pub bytes_written: u64,
    pub chunks_written: u64,
    pub elapsed_sec: f64,
    pub free_bytes: u64,
    pub low_space_warning: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IncompleteRecordingItem {
    pub manifest_path: String,
    pub part_path: String,
    pub target_path: String,
    pub container: String,
    pub size_bytes: u64,
    pub started_at_ms: u64,
    pub state: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecoverRecordingResult {
    pub recovered_path: String,
    pub size_bytes: u64,
    pub method: String,
    pub note: String,
}

enum SessionWriter {
    DirectFile(BufWriter<File>),
    FfmpegPipe(Child),
}

struct ActiveSession {
    id: String,
    dir: PathBuf,
    target_path: PathBuf,
    part_path: PathBuf,
    manifest_path: PathBuf,
    manifest: RecordingManifest,
    writer: SessionWriter,
    started_instant: Instant,
    last_space_check: Instant,
    cached_free_bytes: u64,
    paused: bool,
}

#[derive(Clone, Default)]
pub struct RecordingManager {
    inner: Arc<Mutex<Option<ActiveSession>>>,
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn write_manifest(path: &Path, manifest: &RecordingManifest) -> Result<(), String> {
    let json = serde_json::to_string_pretty(manifest)
        .map_err(|_| "No se pudo serializar el manifiesto de grabación.".to_string())?;
    write_bytes_atomic(path, json.as_bytes())
}

fn sanitize_container(raw: &str) -> Result<String, String> {
    let lower = raw.trim().to_ascii_lowercase();
    if ALLOWED_CONTAINERS.contains(&lower.as_str()) {
        Ok(lower)
    } else {
        Err(format!("Formato no permitido: .{}", lower))
    }
}

fn validate_encoder_id(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok("copy".into());
    }
    if trimmed
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
    {
        Ok(trimmed.to_string())
    } else {
        Err("Identificador de codificador inválido.".into())
    }
}

fn spawn_ffmpeg_pipe(
    part_path: &Path,
    container: &str,
    encoder_id: &str,
    video_bitrate_kbps: u32,
    audio_bitrate_kbps: u32,
    sample_rate_hz: u32,
) -> Result<Child, String> {
    let mut cmd = ffmpeg_command();
    cmd.args([
        "-hide_banner",
        "-loglevel",
        "error",
        "-y",
        "-fflags",
        "+genpts",
        "-i",
        "pipe:0",
    ]);

    if encoder_id == "copy" {
        cmd.args(["-c", "copy"]);
    } else {
        let safe_enc = validate_encoder_id(encoder_id)?;
        cmd.args(["-c:v", &safe_enc]);
        if safe_enc == "libx264" {
            cmd.args(["-preset", "veryfast", "-tune", "zerolatency", "-pix_fmt", "yuv420p"]);
        } else if safe_enc == "libvpx" {
            cmd.args(["-deadline", "realtime", "-cpu-used", "8"]);
        }
        if video_bitrate_kbps > 0 {
            cmd.args(["-b:v", &format!("{}k", video_bitrate_kbps.clamp(300, 30000))]);
        }
        if container == "webm" {
            cmd.args(["-c:a", "libopus"]);
        } else {
            cmd.args(["-c:a", "aac"]);
        }
        if audio_bitrate_kbps > 0 {
            cmd.args(["-b:a", &format!("{}k", audio_bitrate_kbps.clamp(64, 320))]);
        }
        if sample_rate_hz > 0 {
            cmd.args(["-ar", &sample_rate_hz.clamp(8000, 192000).to_string()]);
        }
    }

    match container {
        "mkv" => {
            cmd.args(["-f", "matroska", "-cluster_time_limit", "2000"]);
        }
        "mp4" => {
            cmd.args([
                "-f",
                "mp4",
                "-movflags",
                "+frag_keyframe+empty_moov+default_base_moof",
            ]);
        }
        _ => {
            cmd.args(["-f", "webm"]);
        }
    }

    let clean_part = strip_windows_verbatim_prefix(part_path);
    cmd.arg(&clean_part)
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null());

    cmd.spawn()
        .map_err(|e| format!("No se pudo iniciar ffmpeg para grabación progresiva: {}", e))
}

impl RecordingManager {
    pub fn start(&self, opts: StartDiskRecordingOptions) -> Result<StartDiskRecordingResult, String> {
        let mut guard = self
            .inner
            .lock()
            .map_err(|_| "Estado interno de grabación bloqueado.".to_string())?;
        if guard.is_some() {
            return Err("Ya hay una grabación directa a disco en curso.".into());
        }

        let dir_candidate = validate_no_traversal(&opts.directory)?;
        if !dir_candidate.is_absolute() {
            return Err("La carpeta de grabación debe ser una ruta absoluta.".into());
        }
        fs::create_dir_all(&dir_candidate)
            .map_err(|e| format!("No se pudo crear la carpeta de grabación: {}", e))?;
        let canonical_dir = strip_windows_verbatim_prefix(
            &fs::canonicalize(&dir_candidate)
                .map_err(|_| "No se pudo verificar la carpeta de grabación.".to_string())?,
        );

        let space = query_disk_space(&canonical_dir)?;
        if space.total_bytes > 0 && space.free_bytes < MIN_FREE_BYTES_TO_START {
            return Err(format!(
                "Espacio insuficiente en disco ({} MB libres). Libera al menos 200 MB antes de grabar.",
                space.free_bytes / (1024 * 1024)
            ));
        }

        let container = sanitize_container(&opts.container)?;
        let safe_filename = sanitize_basename(&opts.filename)?;
        let target_path = resolve_confined_child(&canonical_dir, &safe_filename, ALLOWED_CONTAINERS)?;

        let id = format!("rec-{}", now_ms());
        let part_name = format!("{}.part", safe_filename);
        let manifest_name = format!("{}{}", safe_filename, MANIFEST_SUFFIX);
        let part_path = canonical_dir.join(&part_name);
        let manifest_path = canonical_dir.join(&manifest_name);

        let requested_mode = opts.mode.unwrap_or_else(|| "stream_append".into());
        let encoder_id = opts.encoder_id.unwrap_or_else(|| "copy".into());
        let mut mode = requested_mode.clone();
        let mut warning: Option<String> = None;

        if space.low_space_warning {
            warning = Some(format!(
                "Poco espacio en disco ({:.2} GB libres). Controla la duración de la grabación.",
                space.free_bytes as f64 / (1024.0 * 1024.0 * 1024.0)
            ));
        }

        let writer = if requested_mode == "ffmpeg_pipe" {
            match spawn_ffmpeg_pipe(
                &part_path,
                &container,
                &encoder_id,
                opts.video_bitrate_kbps.unwrap_or(0),
                opts.audio_bitrate_kbps.unwrap_or(192),
                opts.sample_rate_hz.unwrap_or(0),
            ) {
                Ok(child) => SessionWriter::FfmpegPipe(child),
                Err(err) => {
                    mode = "stream_append".into();
                    warning = Some(format!("{} Se usó escritura directa incremental.", err));
                    let file = File::create(&part_path)
                        .map_err(|e| format!("No se pudo crear el archivo temporal: {}", e))?;
                    SessionWriter::DirectFile(BufWriter::with_capacity(64 * 1024, file))
                }
            }
        } else {
            let file = File::create(&part_path)
                .map_err(|e| format!("No se pudo crear el archivo de grabación: {}", e))?;
            SessionWriter::DirectFile(BufWriter::with_capacity(64 * 1024, file))
        };

        let manifest = RecordingManifest {
            id: id.clone(),
            target_path: target_path.to_string_lossy().to_string(),
            part_path: part_path.to_string_lossy().to_string(),
            container: container.clone(),
            mode: mode.clone(),
            encoder_id,
            state: "recording".into(),
            started_at_ms: now_ms(),
            bytes_written: 0,
            chunks_written: 0,
            width: opts.width.unwrap_or(0),
            height: opts.height.unwrap_or(0),
            fps: opts.fps.unwrap_or(0),
            sample_rate_hz: opts.sample_rate_hz.unwrap_or(0),
        };
        write_manifest(&manifest_path, &manifest)?;

        let result = StartDiskRecordingResult {
            id: id.clone(),
            target_path: manifest.target_path.clone(),
            part_path: manifest.part_path.clone(),
            manifest_path: manifest_path.to_string_lossy().to_string(),
            container,
            mode,
            free_bytes: space.free_bytes,
            low_space_warning: space.low_space_warning,
            warning,
        };

        *guard = Some(ActiveSession {
            id,
            dir: canonical_dir,
            target_path,
            part_path,
            manifest_path,
            manifest,
            writer,
            started_instant: Instant::now(),
            last_space_check: Instant::now(),
            cached_free_bytes: space.free_bytes,
            paused: false,
        });

        Ok(result)
    }

    pub fn append_chunk(&self, bytes: &[u8]) -> Result<AppendChunkResult, String> {
        if bytes.len() > MAX_SINGLE_CHUNK_BYTES {
            return Err("El fragmento de grabación supera el límite seguro por envío (32 MB).".into());
        }

        let mut guard = self
            .inner
            .lock()
            .map_err(|_| "Estado interno de grabación bloqueado.".to_string())?;
        let session = guard
            .as_mut()
            .ok_or_else(|| "No hay ninguna grabación activa.".to_string())?;

        if session.paused {
            return Ok(AppendChunkResult {
                bytes_written: session.manifest.bytes_written,
                chunks_written: session.manifest.chunks_written,
                free_bytes: session.cached_free_bytes,
                low_space_warning: session.cached_free_bytes > 0
                    && session.cached_free_bytes < LOW_SPACE_WARNING_BYTES,
                warning: None,
            });
        }

        if session.last_space_check.elapsed().as_secs() >= 5 {
            if let Ok(space) = query_disk_space(&session.dir) {
                session.cached_free_bytes = space.free_bytes;
                session.last_space_check = Instant::now();
                if space.total_bytes > 0 && space.free_bytes < 64 * 1024 * 1024 {
                    return Err("Espacio crítico en disco (< 64 MB). Deteniendo escritura para proteger el archivo.".into());
                }
            }
        }

        match &mut session.writer {
            SessionWriter::DirectFile(buf) => {
                buf.write_all(bytes)
                    .map_err(|e| format!("Error de escritura en disco: {}", e))?;
                // Flush every chunk so unexpected power loss leaves maximal readable data on disk.
                buf.flush()
                    .map_err(|e| format!("Error al volcar datos a disco: {}", e))?;
            }
            SessionWriter::FfmpegPipe(child) => {
                let stdin = child
                    .stdin
                    .as_mut()
                    .ok_or_else(|| "La tubería de entrada de ffmpeg se cerró.".to_string())?;
                stdin
                    .write_all(bytes)
                    .map_err(|e| format!("Error al enviar datos a ffmpeg: {}", e))?;
                stdin
                    .flush()
                    .map_err(|e| format!("Error al vaciar datos hacia ffmpeg: {}", e))?;
            }
        }

        session.manifest.bytes_written = session
            .manifest
            .bytes_written
            .saturating_add(bytes.len() as u64);
        session.manifest.chunks_written = session.manifest.chunks_written.saturating_add(1);

        // Update recovery manifest every 5 chunks to avoid unnecessary SSD/HDD wear
        if session.manifest.chunks_written == 1 || session.manifest.chunks_written % 5 == 0 {
            let _ = write_manifest(&session.manifest_path, &session.manifest);
        }

        let low_space_warning = session.cached_free_bytes > 0
            && session.cached_free_bytes < LOW_SPACE_WARNING_BYTES;
        let warning = if low_space_warning {
            Some(format!(
                "Espacio bajo en disco: {:.2} GB libres.",
                session.cached_free_bytes as f64 / (1024.0 * 1024.0 * 1024.0)
            ))
        } else {
            None
        };

        Ok(AppendChunkResult {
            bytes_written: session.manifest.bytes_written,
            chunks_written: session.manifest.chunks_written,
            free_bytes: session.cached_free_bytes,
            low_space_warning,
            warning,
        })
    }

    pub fn set_paused(&self, paused: bool) -> Result<String, String> {
        let mut guard = self
            .inner
            .lock()
            .map_err(|_| "Estado interno de grabación bloqueado.".to_string())?;
        let session = guard
            .as_mut()
            .ok_or_else(|| "No hay ninguna grabación activa.".to_string())?;
        session.paused = paused;
        session.manifest.state = if paused {
            "paused".into()
        } else {
            "recording".into()
        };
        let _ = write_manifest(&session.manifest_path, &session.manifest);
        Ok(session.manifest.state.clone())
    }

    pub fn status(&self) -> ActiveRecordingStatus {
        let Ok(guard) = self.inner.lock() else {
            return ActiveRecordingStatus {
                active: false,
                id: None,
                state: "idle".into(),
                mode: None,
                container: None,
                target_path: None,
                bytes_written: 0,
                chunks_written: 0,
                elapsed_sec: 0.0,
                free_bytes: 0,
                low_space_warning: false,
            };
        };

        let Some(session) = guard.as_ref() else {
            return ActiveRecordingStatus {
                active: false,
                id: None,
                state: "idle".into(),
                mode: None,
                container: None,
                target_path: None,
                bytes_written: 0,
                chunks_written: 0,
                elapsed_sec: 0.0,
                free_bytes: 0,
                low_space_warning: false,
            };
        };

        ActiveRecordingStatus {
            active: true,
            id: Some(session.id.clone()),
            state: session.manifest.state.clone(),
            mode: Some(session.manifest.mode.clone()),
            container: Some(session.manifest.container.clone()),
            target_path: Some(session.manifest.target_path.clone()),
            bytes_written: session.manifest.bytes_written,
            chunks_written: session.manifest.chunks_written,
            elapsed_sec: session.started_instant.elapsed().as_secs_f64(),
            free_bytes: session.cached_free_bytes,
            low_space_warning: session.cached_free_bytes > 0
                && session.cached_free_bytes < LOW_SPACE_WARNING_BYTES,
        }
    }

    pub fn stop(&self) -> Result<StopDiskRecordingResult, String> {
        let mut guard = self
            .inner
            .lock()
            .map_err(|_| "Estado interno de grabación bloqueado.".to_string())?;
        let session = guard
            .take()
            .ok_or_else(|| "No hay ninguna grabación activa para detener.".to_string())?;

        let duration_sec = session.started_instant.elapsed().as_secs_f64();
        let mut warning: Option<String> = None;
        let mut finalized_ok = true;

        match session.writer {
            SessionWriter::DirectFile(mut buf) => {
                if let Err(e) = buf.flush() {
                    finalized_ok = false;
                    warning = Some(format!("Aviso al vaciar el archivo: {}", e));
                }
                if let Ok(file) = buf.into_inner() {
                    if let Err(e) = file.sync_all() {
                        finalized_ok = false;
                        warning = Some(format!("Aviso al sincronizar en disco: {}", e));
                    }
                }
            }
            SessionWriter::FfmpegPipe(mut child) => {
                drop(child.stdin.take());
                match child.wait() {
                    Ok(status) if status.success() => {}
                    Ok(status) => {
                        finalized_ok = false;
                        warning = Some(format!(
                            "ffmpeg finalizó con código {}. El archivo .part se conserva para recuperación.",
                            status.code().unwrap_or(-1)
                        ));
                    }
                    Err(e) => {
                        finalized_ok = false;
                        warning = Some(format!("Error al esperar cierre de ffmpeg: {}", e));
                    }
                }
            }
        }

        let final_bytes = fs::metadata(&session.part_path)
            .map(|m| m.len())
            .unwrap_or(session.manifest.bytes_written);

        let final_path = if finalized_ok && session.part_path.exists() {
            if let Err(e) = fs::rename(&session.part_path, &session.target_path) {
                finalized_ok = false;
                warning = Some(format!(
                    "No se pudo renombrar el archivo final ({}); quedó guardado en {}.",
                    e,
                    session.part_path.display()
                ));
                session.part_path.clone()
            } else {
                let _ = fs::remove_file(&session.manifest_path);
                session.target_path.clone()
            }
        } else {
            let mut interrupted = session.manifest.clone();
            interrupted.state = "interrupted".into();
            interrupted.bytes_written = final_bytes;
            let _ = write_manifest(&session.manifest_path, &interrupted);
            session.part_path.clone()
        };

        Ok(StopDiskRecordingResult {
            id: session.id,
            final_path: final_path.to_string_lossy().to_string(),
            container: session.manifest.container,
            bytes_written: final_bytes,
            chunks_written: session.manifest.chunks_written,
            duration_sec,
            mode: session.manifest.mode,
            finalized_ok,
            warning,
        })
    }

    pub fn graceful_shutdown(&self) {
        let has_active = self.inner.lock().map(|g| g.is_some()).unwrap_or(false);
        if has_active {
            let _ = self.stop();
        }
    }
}

pub fn list_incomplete_recordings(directory: &str) -> Result<Vec<IncompleteRecordingItem>, String> {
    let dir_path = validate_no_traversal(directory)?;
    if !dir_path.is_absolute() || !dir_path.is_dir() {
        return Ok(Vec::new());
    }

    let mut items = Vec::new();
    let entries =
        fs::read_dir(&dir_path).map_err(|e| format!("No se pudo leer la carpeta: {}", e))?;

    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        if !name.ends_with(MANIFEST_SUFFIX) {
            continue;
        }
        let manifest_path = entry.path();
        if let Ok(meta) = fs::symlink_metadata(&manifest_path) {
            if meta.file_type().is_symlink() || meta.len() > 256 * 1024 {
                continue;
            }
        }
        let Ok(raw) = fs::read_to_string(&manifest_path) else {
            continue;
        };
        let Ok(manifest) = serde_json::from_str::<RecordingManifest>(&raw) else {
            continue;
        };
        let part_path = PathBuf::from(&manifest.part_path);
        if !part_path.exists() {
            continue;
        }
        let size_bytes = fs::metadata(&part_path).map(|m| m.len()).unwrap_or(0);
        items.push(IncompleteRecordingItem {
            manifest_path: manifest_path.to_string_lossy().to_string(),
            part_path: manifest.part_path,
            target_path: manifest.target_path,
            container: manifest.container,
            size_bytes,
            started_at_ms: manifest.started_at_ms,
            state: manifest.state,
        });
    }

    items.sort_by(|a, b| b.started_at_ms.cmp(&a.started_at_ms));
    Ok(items)
}

pub fn recover_incomplete_recording(manifest_path_raw: &str) -> Result<RecoverRecordingResult, String> {
    let manifest_path = validate_no_traversal(manifest_path_raw)?;
    if !manifest_path.is_absolute() {
        return Err("La ruta del manifiesto debe ser absoluta.".into());
    }
    let meta = fs::symlink_metadata(&manifest_path)
        .map_err(|_| "No se encontró el archivo de recuperación.".to_string())?;
    if meta.file_type().is_symlink() {
        return Err("No se permite recuperar enlaces simbólicos.".into());
    }
    let raw = fs::read_to_string(&manifest_path)
        .map_err(|e| format!("No se pudo leer el manifiesto: {}", e))?;
    let manifest: RecordingManifest = serde_json::from_str(&raw)
        .map_err(|_| "El manifiesto de recuperación está dañado.".to_string())?;

    let part_path = PathBuf::from(&manifest.part_path);
    if !part_path.exists() {
        return Err("No se encontró el archivo .part asociado.".into());
    }
    let parent = manifest_path
        .parent()
        .ok_or_else(|| "Carpeta de recuperación inválida.".to_string())?;
    let stem = Path::new(&manifest.target_path)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("Kadro_Recuperado");
    let recovered_name = sanitize_basename(&format!("{}_recuperado.mkv", stem))?;
    let recovered_path = resolve_confined_child(parent, &recovered_name, &["mkv"])?;

    let clean_part = strip_windows_verbatim_prefix(&part_path);
    let clean_recovered = strip_windows_verbatim_prefix(&recovered_path);
    let remux_status = ffmpeg_command()
        .args([
            "-hide_banner",
            "-loglevel",
            "error",
            "-y",
            "-err_detect",
            "ignore_err",
            "-fflags",
            "+genpts",
            "-i",
        ])
        .arg(&clean_part)
        .args(["-c", "copy", "-f", "matroska"])
        .arg(&clean_recovered)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();

    match remux_status {
        Ok(status) if status.success() && recovered_path.exists() => {
            let size_bytes = fs::metadata(&recovered_path).map(|m| m.len()).unwrap_or(0);
            let _ = fs::remove_file(&manifest_path);
            Ok(RecoverRecordingResult {
                recovered_path: recovered_path.to_string_lossy().to_string(),
                size_bytes,
                method: "ffmpeg_remux_copy".into(),
                note: "Archivo recuperado con ffmpeg (-c copy) en formato Matroska (.mkv). Se conservó el .part original por seguridad.".into(),
            })
        }
        _ => Err("No se pudo reconstruir el archivo con ffmpeg. El archivo .part original se conservó intacto.".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn progressive_direct_recording_writes_chunks_and_finalizes_atomically() {
        let dir = std::env::temp_dir().join(format!("kadro_rec_test_{}", now_ms()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();

        let manager = RecordingManager::default();
        let started = manager
            .start(StartDiskRecordingOptions {
                directory: dir.to_string_lossy().to_string(),
                filename: "sesion_prueba.mkv".into(),
                container: "mkv".into(),
                mode: Some("stream_append".into()),
                encoder_id: None,
                width: Some(1280),
                height: Some(720),
                fps: Some(24),
                video_bitrate_kbps: Some(2500),
                audio_bitrate_kbps: Some(192),
                sample_rate_hz: Some(44100),
            })
            .unwrap();

        assert!(Path::new(&started.part_path).exists());
        assert!(Path::new(&started.manifest_path).exists());

        manager.append_chunk(b"chunk-1-").unwrap();
        manager.set_paused(true).unwrap();
        manager.append_chunk(b"skipped-while-paused").unwrap();
        manager.set_paused(false).unwrap();
        manager.append_chunk(b"chunk-2").unwrap();

        let stopped = manager.stop().unwrap();
        assert!(stopped.finalized_ok);
        assert_eq!(stopped.chunks_written, 2);
        assert_eq!(fs::read(&stopped.final_path).unwrap(), b"chunk-1-chunk-2");
        assert!(!Path::new(&started.manifest_path).exists());

        let _ = fs::remove_dir_all(&dir);
    }
}
