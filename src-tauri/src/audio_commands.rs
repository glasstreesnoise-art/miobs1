//! Thin Tauri IPC wrappers for Stage 4 adaptable native audio engine.

use tauri::State;

use crate::native_audio::backend::{enumerate_devices, NativeAudioManager};
use crate::native_audio::types::{
    AudioConfigValidationResult, AudioProfilePreset, NativeAudioConfig, NativeAudioEnumeration,
    NativeAudioStatus,
};

#[tauri::command]
pub fn enumerate_native_audio_devices() -> NativeAudioEnumeration {
    enumerate_devices()
}

#[tauri::command]
pub fn validate_native_audio_config(
    state: State<'_, NativeAudioManager>,
    config: NativeAudioConfig,
) -> AudioConfigValidationResult {
    state.validate_config(&config)
}

#[tauri::command]
pub fn apply_native_audio_config(
    state: State<'_, NativeAudioManager>,
    config: NativeAudioConfig,
) -> Result<NativeAudioStatus, String> {
    state.apply_config(config)
}

#[tauri::command]
pub fn get_native_audio_status(state: State<'_, NativeAudioManager>) -> NativeAudioStatus {
    state.status()
}

#[tauri::command]
pub fn select_audio_profile_for_device(
    state: State<'_, NativeAudioManager>,
    device_id: String,
    profile: AudioProfilePreset,
) -> Option<u32> {
    state.suggest_buffer_for_profile(&device_id, profile)
}

#[tauri::command]
pub fn reset_native_audio_counters(state: State<'_, NativeAudioManager>) {
    state.reset_counters();
}
