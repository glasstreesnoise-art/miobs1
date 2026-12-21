//! Pure security helpers for filesystem confinement, filename sanitization,
//! extension allowlists, and atomic writes in Kadro Studio desktop.

use std::fs::{self, File};
use std::io::Write;
use std::path::{Component, Path, PathBuf};

pub const MAX_SETTINGS_BYTES: usize = 2 * 1024 * 1024; // 2 MB
pub const MAX_PROJECT_BYTES: usize = 10 * 1024 * 1024; // 10 MB
pub const MAX_EXPORT_BYTES: usize = 250 * 1024 * 1024; // 250 MB

pub const PROJECT_EXTENSIONS: &[&str] = &["json"];
pub const EXPORT_EXTENSIONS: &[&str] = &["ini", "json", "wav", "webm", "mp4", "mkv"];

const WINDOWS_RESERVED_NAMES: &[&str] = &[
    "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8",
    "COM9", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
];

/// Validates that `name` is a single safe basename (no slashes, traversal, null bytes,
/// control characters, trailing dots/spaces, or Windows reserved device names).
pub fn sanitize_basename(name: &str) -> Result<String, String> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return Err("El nombre de archivo no puede estar vacío.".into());
    }
    if trimmed.len() > 160 {
        return Err("El nombre de archivo es demasiado largo.".into());
    }
    if trimmed.ends_with('.') || trimmed.ends_with(' ') {
        return Err("El nombre de archivo no puede terminar en punto ni espacio.".into());
    }
    if trimmed.contains('/') || trimmed.contains('\\') || trimmed.contains("..") {
        return Err("El nombre de archivo contiene caracteres de ruta no permitidos.".into());
    }
    if trimmed
        .chars()
        .any(|c| c.is_control() || matches!(c, '<' | '>' | ':' | '"' | '|' | '?' | '*'))
    {
        return Err("El nombre de archivo contiene caracteres no válidos para Windows.".into());
    }

    let stem = trimmed
        .split('.')
        .next()
        .unwrap_or("")
        .to_ascii_uppercase();
    if WINDOWS_RESERVED_NAMES.contains(&stem.as_str()) {
        return Err("El nombre de archivo está reservado por Windows.".into());
    }

    Ok(trimmed.to_string())
}

/// Validates that a file path ends with one of the explicitly allowed lowercase extensions.
pub fn ensure_allowed_extension(path: &Path, allowed: &[&str]) -> Result<(), String> {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .ok_or_else(|| "El archivo debe incluir una extensión válida.".to_string())?;

    if !allowed.iter().any(|a| *a == ext) {
        return Err(format!(
            "Extensión .{} no permitida en esta operación.",
            ext
        ));
    }
    Ok(())
}

/// Rejects paths containing parent traversal (`..`) or null bytes.
pub fn validate_no_traversal(raw: &str) -> Result<PathBuf, String> {
    if raw.trim().is_empty() || raw.contains('\0') {
        return Err("Ruta de archivo inválida.".into());
    }
    let path = PathBuf::from(raw);
    for comp in path.components() {
        if matches!(comp, Component::ParentDir) {
            return Err("No se permiten rutas con salto de directorio (..).".into());
        }
    }
    Ok(path)
}

/// Resolves a sanitized filename strictly inside an existing canonical directory.
pub fn resolve_confined_child(
    base_dir: &Path,
    filename: &str,
    allowed_exts: &[&str],
) -> Result<PathBuf, String> {
    let safe_name = sanitize_basename(filename)?;
    let child_path = Path::new(&safe_name);
    ensure_allowed_extension(child_path, allowed_exts)?;

    let canonical_base = fs::canonicalize(base_dir)
        .map_err(|_| "La carpeta de destino no existe o no es accesible.".to_string())?;
    if !canonical_base.is_dir() {
        return Err("La ruta de destino no es una carpeta válida.".into());
    }

    let candidate = canonical_base.join(&safe_name);
    if candidate.exists() {
        let meta = fs::symlink_metadata(&candidate)
            .map_err(|_| "No se pudo verificar el archivo de destino.".to_string())?;
        if meta.file_type().is_symlink() {
            return Err("No se permite sobrescribir enlaces simbólicos.".into());
        }
    }
    if candidate.parent() != Some(canonical_base.as_path()) {
        return Err("La ruta resuelta sale de la carpeta permitida.".into());
    }
    Ok(candidate)
}

/// Writes bytes safely via temporary sibling file + flush + atomic rename.
pub fn write_bytes_atomic(target: &Path, bytes: &[u8]) -> Result<(), String> {
    let parent = target
        .parent()
        .ok_or_else(|| "No se pudo determinar la carpeta de destino.".to_string())?;
    fs::create_dir_all(parent)
        .map_err(|e| format!("No se pudo crear la carpeta de destino: {}", e))?;

    let file_name = target
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(|| "Nombre de destino inválido.".to_string())?;
    let tmp_path = parent.join(format!(".{}.kadro.tmp", file_name));

    let mut file =
        File::create(&tmp_path).map_err(|e| format!("No se pudo crear el archivo: {}", e))?;
    if let Err(e) = file.write_all(bytes).and_then(|_| file.sync_all()) {
        let _ = fs::remove_file(&tmp_path);
        return Err(format!("Error al escribir el archivo: {}", e));
    }
    drop(file);

    if let Err(e) = fs::rename(&tmp_path, target) {
        let _ = fs::remove_file(&tmp_path);
        return Err(format!("No se pudo finalizar el guardado seguro: {}", e));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_traversal_and_windows_reserved_names() {
        assert!(sanitize_basename("../evil.json").is_err());
        assert!(sanitize_basename("a\\b.json").is_err());
        assert!(sanitize_basename("CON.json").is_err());
        assert!(sanitize_basename("nul.ini").is_err());
        assert!(sanitize_basename("com1.wav").is_err());
        assert!(sanitize_basename("bad.").is_err());
        assert!(sanitize_basename("bad:name.wav").is_err());
        assert_eq!(sanitize_basename("Kadro_Sesion.wav").unwrap(), "Kadro_Sesion.wav");
    }

    #[test]
    fn enforces_extension_allowlist() {
        assert!(ensure_allowed_extension(Path::new("sesion.kadro.json"), PROJECT_EXTENSIONS).is_ok());
        assert!(ensure_allowed_extension(Path::new("script.exe"), EXPORT_EXTENSIONS).is_err());
        assert!(ensure_allowed_extension(Path::new("video.webm"), EXPORT_EXTENSIONS).is_ok());
        assert!(ensure_allowed_extension(Path::new("perfil.ini"), EXPORT_EXTENSIONS).is_ok());
    }

    #[test]
    fn confines_child_and_writes_atomically() {
        let temp_dir = std::env::temp_dir().join(format!("kadro_sec_test_{}", std::process::id()));
        let _ = fs::remove_dir_all(&temp_dir);
        fs::create_dir_all(&temp_dir).unwrap();

        let target = resolve_confined_child(&temp_dir, "test.json", PROJECT_EXTENSIONS).unwrap();
        write_bytes_atomic(&target, br#"{"ok":true}"#).unwrap();
        assert_eq!(fs::read_to_string(&target).unwrap(), r#"{"ok":true}"#);

        assert!(resolve_confined_child(&temp_dir, "../escape.json", PROJECT_EXTENSIONS).is_err());
        let _ = fs::remove_dir_all(&temp_dir);
    }
}
