//! Minimal, confined native filesystem commands for Kadro Studio desktop.
//! No unrestricted filesystem plugin is exposed to the WebView.

use std::fs;
use std::path::PathBuf;
use std::time::UNIX_EPOCH;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

use crate::secrets::{PendingDpapiSecretStore, SecretStorageStatus, SecretStore};
use crate::security::{
    ensure_allowed_extension, resolve_confined_child, validate_no_traversal, write_bytes_atomic,
    EXPORT_EXTENSIONS, MAX_EXPORT_BYTES, MAX_PROJECT_BYTES, MAX_SETTINGS_BYTES, PROJECT_EXTENSIONS,
};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopPaths {
    pub config_dir: String,
    pub settings_file: String,
    pub default_recordings_dir: String,
    pub default_projects_dir: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DirectoryFileInfo {
    pub name: String,
    pub path: String,
    pub size_bytes: u64,
    pub modified_ms: u64,
}

fn app_config_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_config_dir()
        .map_err(|e| format!("No se pudo resolver la carpeta de configuración: {}", e))?;
    fs::create_dir_all(&dir)
        .map_err(|e| format!("No se pudo crear la carpeta de configuración: {}", e))?;
    Ok(dir)
}

fn default_recordings_dir(app: &AppHandle) -> PathBuf {
    if let Ok(video_dir) = app.path().video_dir() {
        return video_dir.join("Kadro Studio");
    }
    if let Ok(doc_dir) = app.path().document_dir() {
        return doc_dir.join("Kadro Studio").join("Grabaciones");
    }
    app.path()
        .app_data_dir()
        .unwrap_or_else(|_| PathBuf::from("."))
        .join("Grabaciones")
}

fn default_projects_dir(app: &AppHandle) -> PathBuf {
    if let Ok(doc_dir) = app.path().document_dir() {
        return doc_dir.join("Kadro Studio").join("Proyectos");
    }
    app.path()
        .app_data_dir()
        .unwrap_or_else(|_| PathBuf::from("."))
        .join("Proyectos")
}

#[tauri::command]
pub fn get_desktop_paths(app: AppHandle) -> Result<DesktopPaths, String> {
    let cfg_dir = app_config_dir(&app)?;
    let settings_file = cfg_dir.join("settings.json");
    let rec_dir = default_recordings_dir(&app);
    let proj_dir = default_projects_dir(&app);

    Ok(DesktopPaths {
        config_dir: cfg_dir.to_string_lossy().to_string(),
        settings_file: settings_file.to_string_lossy().to_string(),
        default_recordings_dir: rec_dir.to_string_lossy().to_string(),
        default_projects_dir: proj_dir.to_string_lossy().to_string(),
    })
}

#[tauri::command]
pub fn load_desktop_settings(app: AppHandle) -> Result<Option<String>, String> {
    let cfg_dir = app_config_dir(&app)?;
    let settings_path = cfg_dir.join("settings.json");
    if !settings_path.exists() {
        return Ok(None);
    }
    let meta = fs::symlink_metadata(&settings_path)
        .map_err(|_| "No se pudo leer la configuración local.".to_string())?;
    if meta.file_type().is_symlink() || meta.len() as usize > MAX_SETTINGS_BYTES {
        return Err("El archivo de configuración excede el tamaño seguro permitido.".into());
    }
    let raw = fs::read_to_string(&settings_path)
        .map_err(|e| format!("No se pudo leer settings.json: {}", e))?;
    Ok(Some(raw))
}

#[tauri::command]
pub fn save_desktop_settings(app: AppHandle, json_payload: String) -> Result<String, String> {
    if json_payload.len() > MAX_SETTINGS_BYTES {
        return Err("La configuración excede el límite permitido (2 MB).".into());
    }
    // Validate JSON before writing atomically
    let _: serde_json::Value = serde_json::from_str(&json_payload)
        .map_err(|_| "La configuración debe ser JSON válido.".to_string())?;

    let cfg_dir = app_config_dir(&app)?;
    let settings_path = resolve_confined_child(&cfg_dir, "settings.json", &["json"])?;
    write_bytes_atomic(&settings_path, json_payload.as_bytes())?;
    Ok(settings_path.to_string_lossy().to_string())
}

#[tauri::command]
pub fn ensure_directory(path: String) -> Result<String, String> {
    let candidate = validate_no_traversal(&path)?;
    if !candidate.is_absolute() {
        return Err("La carpeta debe ser una ruta absoluta válida.".into());
    }
    fs::create_dir_all(&candidate)
        .map_err(|e| format!("No se pudo crear o acceder a la carpeta: {}", e))?;
    let canonical = fs::canonicalize(&candidate)
        .map_err(|_| "No se pudo verificar la carpeta seleccionada.".to_string())?;
    if !canonical.is_dir() {
        return Err("La ruta seleccionada no es una carpeta.".into());
    }
    Ok(canonical.to_string_lossy().to_string())
}

#[tauri::command]
pub fn save_project_file(path: String, json_payload: String) -> Result<String, String> {
    if json_payload.len() > MAX_PROJECT_BYTES {
        return Err("El archivo de proyecto excede el límite permitido (10 MB).".into());
    }
    let _: serde_json::Value = serde_json::from_str(&json_payload)
        .map_err(|_| "El proyecto debe contener JSON válido.".to_string())?;

    let candidate = validate_no_traversal(&path)?;
    if !candidate.is_absolute() {
        return Err("La ruta del proyecto debe ser absoluta.".into());
    }
    ensure_allowed_extension(&candidate, PROJECT_EXTENSIONS)?;
    let parent = candidate
        .parent()
        .ok_or_else(|| "La ruta del proyecto no tiene carpeta padre válida.".to_string())?;
    let file_name = candidate
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(|| "Nombre de proyecto inválido.".to_string())?;

    fs::create_dir_all(parent)
        .map_err(|e| format!("No se pudo preparar la carpeta del proyecto: {}", e))?;
    let confined = resolve_confined_child(parent, file_name, PROJECT_EXTENSIONS)?;
    write_bytes_atomic(&confined, json_payload.as_bytes())?;
    Ok(confined.to_string_lossy().to_string())
}

#[tauri::command]
pub fn load_project_file(path: String) -> Result<String, String> {
    let candidate = validate_no_traversal(&path)?;
    if !candidate.is_absolute() {
        return Err("La ruta del proyecto debe ser absoluta.".into());
    }
    ensure_allowed_extension(&candidate, PROJECT_EXTENSIONS)?;

    let meta = fs::symlink_metadata(&candidate)
        .map_err(|_| "No se pudo encontrar el archivo de proyecto seleccionado.".to_string())?;
    if meta.file_type().is_symlink() {
        return Err("No se permite abrir enlaces simbólicos.".into());
    }
    if meta.len() as usize > MAX_PROJECT_BYTES {
        return Err("El archivo de proyecto excede el tamaño máximo permitido (10 MB).".into());
    }

    let raw = fs::read_to_string(&candidate)
        .map_err(|e| format!("No se pudo leer el proyecto: {}", e))?;
    let _: serde_json::Value = serde_json::from_str(&raw)
        .map_err(|_| "El archivo no contiene un proyecto JSON válido.".to_string())?;
    Ok(raw)
}

#[tauri::command]
pub fn save_exported_file(
    directory: String,
    filename: String,
    bytes: Vec<u8>,
) -> Result<String, String> {
    if bytes.len() > MAX_EXPORT_BYTES {
        return Err("El archivo excede el tamaño máximo permitido para guardado directo en Etapa 2 (250 MB).".into());
    }
    let dir_path = validate_no_traversal(&directory)?;
    if !dir_path.is_absolute() {
        return Err("La carpeta de destino debe ser una ruta absoluta.".into());
    }
    fs::create_dir_all(&dir_path)
        .map_err(|e| format!("No se pudo crear la carpeta de exportación: {}", e))?;
    let target = resolve_confined_child(&dir_path, &filename, EXPORT_EXTENSIONS)?;
    write_bytes_atomic(&target, &bytes)?;
    Ok(target.to_string_lossy().to_string())
}

#[tauri::command]
pub fn list_directory_files(directory: String) -> Result<Vec<DirectoryFileInfo>, String> {
    let dir_path = validate_no_traversal(&directory)?;
    if !dir_path.is_absolute() || !dir_path.is_dir() {
        return Ok(Vec::new());
    }

    let mut files = Vec::new();
    let entries = fs::read_dir(&dir_path)
        .map_err(|e| format!("No se pudo listar la carpeta: {}", e))?;

    for entry in entries.flatten() {
        let p = entry.path();
        if !p.is_file() {
            continue;
        }
        if ensure_allowed_extension(&p, EXPORT_EXTENSIONS).is_err() {
            continue;
        }
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        let modified_ms = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);
        let name = entry.file_name().to_string_lossy().to_string();
        files.push(DirectoryFileInfo {
            name,
            path: p.to_string_lossy().to_string(),
            size_bytes: meta.len(),
            modified_ms,
        });
    }

    files.sort_by(|a, b| b.modified_ms.cmp(&a.modified_ms));
    Ok(files)
}

#[tauri::command]
pub fn get_secret_storage_status() -> SecretStorageStatus {
    PendingDpapiSecretStore.status()
}
