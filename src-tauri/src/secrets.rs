//! Protected credential storage for Kadro Studio desktop.
//!
//! - On Windows 10 x64: uses native **Windows DPAPI** (`CryptProtectData` /
//!   `CryptUnprotectData` from `crypt32.dll`, current-user scope) to encrypt stream keys
//!   before writing them atomically to the app config directory. No plaintext keys are
//!   ever persisted to disk.
//! - On non-Windows environments (e.g. Linux sandbox): DPAPI is unavailable, so
//!   persistent disk storage is refused honestly. Never falls back to plaintext files.

use std::fs;
use std::path::{Path, PathBuf};

use serde::Serialize;

use crate::security::{resolve_confined_child, write_bytes_atomic};

const SECRET_FILE_EXT: &[&str] = &["dpapi"];
const MAX_SECRET_BYTES: usize = 4096;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SecretStorageStatus {
    pub available: bool,
    pub backend: String,
    pub note: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CredentialSummary {
    pub key_id: String,
    pub exists: bool,
    pub masked: String,
    pub backend: String,
    pub persistent: bool,
}

/// Trait for protected credential storage backends.
pub trait SecretStore: Send + Sync {
    fn status(&self) -> SecretStorageStatus;
    fn store_secret(&self, key: &str, value: &str) -> Result<(), String>;
    fn read_secret(&self, key: &str) -> Result<Option<String>, String>;
    fn delete_secret(&self, key: &str) -> Result<(), String>;
}

/// Masks a stream key so the full value is never returned to the UI after saving.
pub fn mask_secret(secret: &str) -> String {
    let chars: Vec<char> = secret.chars().collect();
    if chars.is_empty() {
        return String::new();
    }
    if chars.len() <= 6 {
        return "••••••••".to_string();
    }
    let tail: String = chars[chars.len() - 4..].iter().collect();
    format!("••••••••{}", tail)
}

/// Redacts raw and percent-encoded occurrences of a secret from logs or error messages.
pub fn redact_secret(text: &str, secret: &str) -> String {
    if secret.is_empty() {
        return text.to_string();
    }
    let mut out = text.replace(secret, "[REDACTADO]");
    let encoded = percent_encode_basic(secret);
    if encoded != secret {
        out = out.replace(&encoded, "[REDACTADO]");
    }
    out
}

fn percent_encode_basic(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for b in input.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(b as char);
            }
            _ => out.push_str(&format!("%{:02X}", b)),
        }
    }
    out
}

/// Converts a logical credential identifier (e.g. "stream_youtube") into a safe filename.
pub fn validate_secret_key_id(key_id: &str) -> Result<String, String> {
    let trimmed = key_id.trim();
    if trimmed.is_empty() || trimmed.len() > 64 {
        return Err("Identificador de credencial inválido.".into());
    }
    if !trimmed
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
    {
        return Err("El identificador de credencial solo admite letras, números, '-' y '_'.".into());
    }
    Ok(trimmed.to_lowercase())
}

/// Validates a stream key value (non-empty, bounded length, no whitespace or control chars).
pub fn validate_stream_key(key: &str) -> Result<String, String> {
    let trimmed = key.trim();
    if trimmed.is_empty() {
        return Err("La clave de transmisión no puede estar vacía.".into());
    }
    if trimmed.len() > MAX_SECRET_BYTES {
        return Err("La clave de transmisión excede la longitud máxima permitida.".into());
    }
    if trimmed
        .chars()
        .any(|c| c.is_control() || c.is_whitespace())
    {
        return Err("La clave de transmisión no puede contener espacios ni saltos de línea.".into());
    }
    Ok(trimmed.to_string())
}

/// Windows DPAPI-backed secret store (`CryptProtectData` / `CryptUnprotectData`).
pub struct WindowsDpapiSecretStore {
    base_dir: PathBuf,
}

impl WindowsDpapiSecretStore {
    pub fn new(config_dir: &Path) -> Self {
        Self {
            base_dir: config_dir.join("secrets"),
        }
    }

    fn secret_path(&self, key_id: &str) -> Result<PathBuf, String> {
        let safe_id = validate_secret_key_id(key_id)?;
        let filename = format!("{}.dpapi", safe_id);
        resolve_confined_child(&self.base_dir, &filename, SECRET_FILE_EXT)
    }
}

#[cfg(target_os = "windows")]
mod win_dpapi {
    use std::ptr;

    #[repr(C)]
    struct DataBlob {
        cb_data: u32,
        pb_data: *mut u8,
    }

    const CRYPTPROTECT_UI_FORBIDDEN: u32 = 0x1;

    #[link(name = "crypt32")]
    extern "system" {
        fn CryptProtectData(
            p_data_in: *const DataBlob,
            sz_data_descr: *const u16,
            p_optional_entropy: *const DataBlob,
            pv_reserved: *mut core::ffi::c_void,
            p_prompt_struct: *mut core::ffi::c_void,
            dw_flags: u32,
            p_data_out: *mut DataBlob,
        ) -> i32;

        fn CryptUnprotectData(
            p_data_in: *const DataBlob,
            ppsz_data_descr: *mut *mut u16,
            p_optional_entropy: *const DataBlob,
            pv_reserved: *mut core::ffi::c_void,
            p_prompt_struct: *mut core::ffi::c_void,
            dw_flags: u32,
            p_data_out: *mut DataBlob,
        ) -> i32;
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn LocalFree(h_mem: *mut core::ffi::c_void) -> *mut core::ffi::c_void;
    }

    pub fn protect(plaintext: &[u8]) -> Result<Vec<u8>, String> {
        if plaintext.is_empty() {
            return Err("No hay datos para proteger con DPAPI.".into());
        }
        let in_blob = DataBlob {
            cb_data: u32::try_from(plaintext.len())
                .map_err(|_| "Clave demasiado larga para DPAPI.".to_string())?,
            pb_data: plaintext.as_ptr() as *mut u8,
        };
        let mut out_blob = DataBlob {
            cb_data: 0,
            pb_data: ptr::null_mut(),
        };

        // SAFETY: `in_blob` points to valid immutable slice for the duration of the call.
        // `out_blob` is allocated by Windows and freed immediately via `LocalFree` after copying.
        let ok = unsafe {
            CryptProtectData(
                &in_blob,
                ptr::null(),
                ptr::null(),
                ptr::null_mut(),
                ptr::null_mut(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut out_blob,
            )
        };
        if ok == 0 || out_blob.pb_data.is_null() {
            return Err("Windows DPAPI rechazó cifrar la credencial.".into());
        }

        let encrypted = unsafe {
            let slice = std::slice::from_raw_parts(out_blob.pb_data, out_blob.cb_data as usize);
            let copy = slice.to_vec();
            LocalFree(out_blob.pb_data as *mut core::ffi::c_void);
            copy
        };
        Ok(encrypted)
    }

    pub fn unprotect(ciphertext: &[u8]) -> Result<Vec<u8>, String> {
        if ciphertext.is_empty() {
            return Err("El archivo cifrado DPAPI está vacío.".into());
        }
        let in_blob = DataBlob {
            cb_data: u32::try_from(ciphertext.len())
                .map_err(|_| "Archivo DPAPI inválido.".to_string())?,
            pb_data: ciphertext.as_ptr() as *mut u8,
        };
        let mut out_blob = DataBlob {
            cb_data: 0,
            pb_data: ptr::null_mut(),
        };

        // SAFETY: `in_blob` references valid bytes for the duration of the call.
        // Output buffer is copied and freed immediately via `LocalFree`.
        let ok = unsafe {
            CryptUnprotectData(
                &in_blob,
                ptr::null_mut(),
                ptr::null(),
                ptr::null_mut(),
                ptr::null_mut(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut out_blob,
            )
        };
        if ok == 0 || out_blob.pb_data.is_null() {
            return Err("Windows DPAPI no pudo descifrar la credencial guardada.".into());
        }

        let plaintext = unsafe {
            let slice = std::slice::from_raw_parts(out_blob.pb_data, out_blob.cb_data as usize);
            let copy = slice.to_vec();
            // Zero Windows-allocated plaintext buffer before freeing.
            ptr::write_bytes(out_blob.pb_data, 0, out_blob.cb_data as usize);
            LocalFree(out_blob.pb_data as *mut core::ffi::c_void);
            copy
        };
        Ok(plaintext)
    }
}

impl SecretStore for WindowsDpapiSecretStore {
    fn status(&self) -> SecretStorageStatus {
        #[cfg(target_os = "windows")]
        {
            SecretStorageStatus {
                available: true,
                backend: "windows_dpapi".to_string(),
                note: "Cifrado con Windows DPAPI (ámbito de usuario actual). Las claves nunca se guardan en texto plano ni en archivos de proyecto.".to_string(),
            }
        }
        #[cfg(not(target_os = "windows"))]
        {
            SecretStorageStatus {
                available: false,
                backend: "windows_dpapi_unavailable".to_string(),
                note: "DPAPI solo está disponible en Windows 10 x64. En este entorno no se persisten claves en disco; solo se admiten en memoria durante la sesión activa.".to_string(),
            }
        }
    }

    fn store_secret(&self, key: &str, value: &str) -> Result<(), String> {
        let clean = validate_stream_key(value)?;
        #[cfg(target_os = "windows")]
        {
            fs::create_dir_all(&self.base_dir)
                .map_err(|e| format!("No se pudo preparar la carpeta de credenciales: {}", e))?;
            let path = self.secret_path(key)?;
            let encrypted = win_dpapi::protect(clean.as_bytes())?;
            write_bytes_atomic(&path, &encrypted)
        }
        #[cfg(not(target_os = "windows"))]
        {
            let _ = (key, clean);
            Err("Windows DPAPI no está disponible en este sistema operativo. No se guardó la clave en texto plano.".into())
        }
    }

    fn read_secret(&self, key: &str) -> Result<Option<String>, String> {
        #[cfg(target_os = "windows")]
        {
            let path = self.secret_path(key)?;
            if !path.exists() {
                return Ok(None);
            }
            let meta = fs::symlink_metadata(&path)
                .map_err(|_| "No se pudo leer la credencial protegida.".to_string())?;
            if meta.file_type().is_symlink() || meta.len() > 32 * 1024 {
                return Err("Archivo de credencial protegido inválido.".into());
            }
            let encrypted = fs::read(&path)
                .map_err(|_| "No se pudo abrir el archivo cifrado de credencial.".to_string())?;
            let decrypted = win_dpapi::unprotect(&encrypted)?;
            let text = String::from_utf8(decrypted)
                .map_err(|_| "La credencial descifrada no es UTF-8 válido.".to_string())?;
            Ok(Some(text))
        }
        #[cfg(not(target_os = "windows"))]
        {
            let _ = key;
            Ok(None)
        }
    }

    fn delete_secret(&self, key: &str) -> Result<(), String> {
        let path = self.secret_path(key)?;
        if path.exists() {
            fs::remove_file(&path)
                .map_err(|_| "No se pudo eliminar la credencial protegida.".to_string())?;
        }
        Ok(())
    }
}

/// Default status helper kept compatible with Stage 2 `fs_commands::get_secret_storage_status`.
pub struct PendingDpapiSecretStore;

impl SecretStore for PendingDpapiSecretStore {
    fn status(&self) -> SecretStorageStatus {
        WindowsDpapiSecretStore::new(Path::new(".")).status()
    }

    fn store_secret(&self, _key: &str, _value: &str) -> Result<(), String> {
        Err("Usa save_stream_credential con WindowsDpapiSecretStore para persistir credenciales cifradas.".into())
    }

    fn read_secret(&self, _key: &str) -> Result<Option<String>, String> {
        Ok(None)
    }

    fn delete_secret(&self, _key: &str) -> Result<(), String> {
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn masks_and_redacts_secrets() {
        assert_eq!(mask_secret(""), "");
        assert_eq!(mask_secret("abc"), "••••••••");
        assert_eq!(mask_secret("abcd-efgh-1234"), "••••••••1234");
        let leaked = "Error connecting to rtmp://a.example.com/live/abcd-efgh-1234?x=1";
        let safe = redact_secret(leaked, "abcd-efgh-1234");
        assert!(!safe.contains("abcd-efgh-1234"));
        assert!(safe.contains("[REDACTADO]"));
    }

    #[test]
    fn validates_key_ids_and_values() {
        assert!(validate_secret_key_id("stream_youtube").is_ok());
        assert!(validate_secret_key_id("../evil").is_err());
        assert!(validate_stream_key("abcd-1234-efgh").is_ok());
        assert!(validate_stream_key("bad key with space").is_err());
        assert!(validate_stream_key("").is_err());
    }
}
