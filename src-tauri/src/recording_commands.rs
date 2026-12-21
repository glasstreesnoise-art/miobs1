//! Thin Tauri IPC wrappers for Stage 3 progressive disk recording and capability detection.

use std::path::PathBuf;

use tauri::State;

use crate::disk_space::{query_disk_space, DiskSpaceInfo};
use crate::encoders::{probe_media_capabilities as probe_caps_impl, MediaCapabilitiesReport};
use crate::recording_engine::{
    list_incomplete_recordings as list_incomplete_impl,
    recover_incomplete_recording as recover_incomplete_impl, ActiveRecordingStatus,
    AppendChunkResult, IncompleteRecordingItem, RecoverRecordingResult, RecordingManager,
    StartDiskRecordingOptions, StartDiskRecordingResult, StopDiskRecordingResult,
};
use crate::security::validate_no_traversal;

#[tauri::command]
pub fn probe_media_capabilities() -> MediaCapabilitiesReport {
    probe_caps_impl()
}

#[tauri::command]
pub fn get_disk_space(directory: String) -> Result<DiskSpaceInfo, String> {
    let dir_path: PathBuf = validate_no_traversal(&directory)?;
    if !dir_path.is_absolute() {
        return Err("La carpeta debe ser una ruta absoluta.".into());
    }
    if !dir_path.exists() {
        std::fs::create_dir_all(&dir_path)
            .map_err(|e| format!("No se pudo acceder a la carpeta: {}", e))?;
    }
    query_disk_space(&dir_path)
}

#[tauri::command]
pub fn start_disk_recording(
    state: State<'_, RecordingManager>,
    options: StartDiskRecordingOptions,
) -> Result<StartDiskRecordingResult, String> {
    state.start(options)
}

#[tauri::command]
pub fn append_recording_chunk(
    state: State<'_, RecordingManager>,
    bytes: Vec<u8>,
) -> Result<AppendChunkResult, String> {
    state.append_chunk(&bytes)
}

#[tauri::command]
pub fn set_recording_paused(
    state: State<'_, RecordingManager>,
    paused: bool,
) -> Result<String, String> {
    state.set_paused(paused)
}

#[tauri::command]
pub fn stop_disk_recording(
    state: State<'_, RecordingManager>,
) -> Result<StopDiskRecordingResult, String> {
    state.stop()
}

#[tauri::command]
pub fn get_active_recording_status(
    state: State<'_, RecordingManager>,
) -> ActiveRecordingStatus {
    state.status()
}

#[tauri::command]
pub fn list_incomplete_recordings(directory: String) -> Result<Vec<IncompleteRecordingItem>, String> {
    list_incomplete_impl(&directory)
}

#[tauri::command]
pub fn recover_incomplete_recording(manifest_path: String) -> Result<RecoverRecordingResult, String> {
    recover_incomplete_impl(&manifest_path)
}
