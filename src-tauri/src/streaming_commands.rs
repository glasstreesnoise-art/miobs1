//! Thin Tauri IPC commands for real RTMP/RTMPS live streaming and Windows DPAPI credentials.

use tauri::{AppHandle, Manager, State};

use crate::secrets::{
    mask_secret, validate_secret_key_id, CredentialSummary, SecretStore, WindowsDpapiSecretStore,
};
use crate::streaming_engine::{
    validate_stream_url, StreamConfig, StreamStatusSnapshot, StreamingManager,
};

fn secret_store(app: &AppHandle) -> Result<WindowsDpapiSecretStore, String> {
    let dir = app
        .path()
        .app_config_dir()
        .map_err(|e| format!("No se pudo acceder a la carpeta de configuración: {}", e))?;
    Ok(WindowsDpapiSecretStore::new(&dir))
}

#[tauri::command]
pub fn validate_stream_endpoint(url: String) -> Result<String, String> {
    let (_clean, _scheme, masked) = validate_stream_url(&url)?;
    Ok(masked)
}

#[tauri::command]
pub fn save_stream_credential(
    app: AppHandle,
    key_id: String,
    secret_value: String,
) -> Result<CredentialSummary, String> {
    let clean_id = validate_secret_key_id(&key_id)?;
    let store = secret_store(&app)?;
    let status = store.status();
    store.store_secret(&clean_id, &secret_value)?;
    Ok(CredentialSummary {
        key_id: clean_id,
        exists: true,
        masked: mask_secret(secret_value.trim()),
        backend: status.backend,
        persistent: true,
    })
}

#[tauri::command]
pub fn get_stream_credential_summary(
    app: AppHandle,
    key_id: String,
) -> Result<CredentialSummary, String> {
    let clean_id = validate_secret_key_id(&key_id)?;
    let store = secret_store(&app)?;
    let status = store.status();
    match store.read_secret(&clean_id)? {
        Some(secret) => Ok(CredentialSummary {
            key_id: clean_id,
            exists: true,
            masked: mask_secret(&secret),
            backend: status.backend,
            persistent: true,
        }),
        None => Ok(CredentialSummary {
            key_id: clean_id,
            exists: false,
            masked: String::new(),
            backend: status.backend,
            persistent: status.available,
        }),
    }
}

#[tauri::command]
pub fn delete_stream_credential(app: AppHandle, key_id: String) -> Result<(), String> {
    let clean_id = validate_secret_key_id(&key_id)?;
    let store = secret_store(&app)?;
    store.delete_secret(&clean_id)
}

#[tauri::command]
pub fn start_live_stream(
    app: AppHandle,
    state: State<'_, StreamingManager>,
    config: StreamConfig,
) -> Result<StreamStatusSnapshot, String> {
    // Prefer explicitly provided ephemeral key, otherwise fetch from Windows DPAPI.
    let key = if let Some(ref k) = config.stream_key {
        k.clone()
    } else if let Some(ref cred_id) = config.credential_id {
        let store = secret_store(&app)?;
        store
            .read_secret(cred_id)?
            .ok_or_else(|| "No hay clave guardada para esta plataforma.".to_string())?
    } else {
        return Err("Ingresa una clave de transmisión antes de iniciar.".into());
    };

    state.start(config, key)
}

#[tauri::command]
pub fn append_stream_chunk(
    state: State<'_, StreamingManager>,
    chunk: Vec<u8>,
) -> Result<(), String> {
    state.append_chunk(&chunk)
}

#[tauri::command]
pub fn stop_live_stream(
    state: State<'_, StreamingManager>,
) -> Result<StreamStatusSnapshot, String> {
    state.stop()
}

#[tauri::command]
pub fn get_live_stream_status(state: State<'_, StreamingManager>) -> StreamStatusSnapshot {
    state.status()
}
