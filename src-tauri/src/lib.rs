mod audio_commands;
mod disk_space;
mod encoders;
mod fs_commands;
mod native_audio;
mod recording_commands;
mod recording_engine;
mod secrets;
mod security;
mod streaming_commands;
mod streaming_engine;

use native_audio::backend::NativeAudioManager;
use recording_engine::RecordingManager;
use streaming_engine::StreamingManager;
use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let rec_manager = RecordingManager::default();
    let rec_manager_for_exit = rec_manager.clone();
    let audio_manager = NativeAudioManager::default();
    let audio_manager_for_exit = audio_manager.clone();
    let stream_manager = StreamingManager::default();
    let stream_manager_for_exit = stream_manager.clone();

    tauri::Builder::default()
        .manage(rec_manager)
        .manage(audio_manager)
        .manage(stream_manager)
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            fs_commands::get_desktop_paths,
            fs_commands::load_desktop_settings,
            fs_commands::save_desktop_settings,
            fs_commands::ensure_directory,
            fs_commands::save_project_file,
            fs_commands::load_project_file,
            fs_commands::save_exported_file,
            fs_commands::list_directory_files,
            fs_commands::get_secret_storage_status,
            recording_commands::probe_media_capabilities,
            recording_commands::get_disk_space,
            recording_commands::start_disk_recording,
            recording_commands::append_recording_chunk,
            recording_commands::set_recording_paused,
            recording_commands::stop_disk_recording,
            recording_commands::get_active_recording_status,
            recording_commands::list_incomplete_recordings,
            recording_commands::recover_incomplete_recording,
            audio_commands::enumerate_native_audio_devices,
            audio_commands::validate_native_audio_config,
            audio_commands::apply_native_audio_config,
            audio_commands::get_native_audio_status,
            audio_commands::select_audio_profile_for_device,
            audio_commands::reset_native_audio_counters,
            streaming_commands::validate_stream_endpoint,
            streaming_commands::save_stream_credential,
            streaming_commands::get_stream_credential_summary,
            streaming_commands::delete_stream_credential,
            streaming_commands::start_live_stream,
            streaming_commands::append_stream_chunk,
            streaming_commands::stop_live_stream,
            streaming_commands::get_live_stream_status,
        ])
        .setup(|app| {
            // Ensure only the single main window exists (no hidden background windows or tray daemons)
            if let Some(main_window) = app.get_webview_window("main") {
                let _ = main_window.set_title("Kadro Studio");
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("Error al iniciar Kadro Studio desktop")
        .run(move |_app_handle, event| {
            // Clean lifecycle exit: stop live stream, finalize active recording, release audio
            if let tauri::RunEvent::ExitRequested { .. } = event {
                stream_manager_for_exit.graceful_shutdown();
                rec_manager_for_exit.graceful_shutdown();
                audio_manager_for_exit.graceful_shutdown();
            }
        });
}
