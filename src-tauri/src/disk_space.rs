//! Cross-platform free/total disk space inspection with zero extra crate dependencies.
//! Uses `GetDiskFreeSpaceExW` on Windows and `statvfs` on Unix.

use std::path::Path;

use serde::{Deserialize, Serialize};

pub const MIN_FREE_BYTES_TO_START: u64 = 200 * 1024 * 1024; // 200 MB
pub const LOW_SPACE_WARNING_BYTES: u64 = 1024 * 1024 * 1024; // 1 GB

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiskSpaceInfo {
    pub path: String,
    pub free_bytes: u64,
    pub total_bytes: u64,
    pub low_space_warning: bool,
    pub critical: bool,
}

#[cfg(target_os = "windows")]
pub fn query_disk_space(dir: &Path) -> Result<DiskSpaceInfo, String> {
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;

    extern "system" {
        fn GetDiskFreeSpaceExW(
            lp_directory_name: *const u16,
            lp_free_bytes_available_to_caller: *mut u64,
            lp_total_number_of_bytes: *mut u64,
            lp_total_number_of_free_bytes: *mut u64,
        ) -> i32;
    }

    let wide: Vec<u16> = OsStr::new(dir.as_os_str())
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    let mut free_avail: u64 = 0;
    let mut total_bytes: u64 = 0;
    let mut total_free: u64 = 0;

    // SAFETY: `wide` is a valid NUL-terminated UTF-16 buffer and output pointers are valid stack locals.
    let ok = unsafe {
        GetDiskFreeSpaceExW(
            wide.as_ptr(),
            &mut free_avail,
            &mut total_bytes,
            &mut total_free,
        )
    };
    if ok == 0 {
        return Err("No se pudo consultar el espacio disponible en disco.".into());
    }

    Ok(DiskSpaceInfo {
        path: dir.to_string_lossy().to_string(),
        free_bytes: free_avail,
        total_bytes,
        low_space_warning: free_avail < LOW_SPACE_WARNING_BYTES,
        critical: free_avail < MIN_FREE_BYTES_TO_START,
    })
}

#[cfg(unix)]
pub fn query_disk_space(dir: &Path) -> Result<DiskSpaceInfo, String> {
    use std::ffi::CString;
    use std::os::unix::ffi::OsStrExt;

    #[repr(C)]
    struct StatVfs {
        f_bsize: u64,
        f_frsize: u64,
        f_blocks: u64,
        f_bfree: u64,
        f_bavail: u64,
        f_files: u64,
        f_ffree: u64,
        f_favail: u64,
        f_fsid: u64,
        f_flag: u64,
        f_namemax: u64,
        __f_spare: [i32; 6],
    }

    extern "C" {
        fn statvfs(path: *const std::os::raw::c_char, buf: *mut StatVfs) -> std::os::raw::c_int;
    }

    let c_path = CString::new(dir.as_os_str().as_bytes())
        .map_err(|_| "Ruta de carpeta inválida.".to_string())?;
    let mut buf: StatVfs = unsafe { std::mem::zeroed() };
    // SAFETY: `c_path` is a valid NUL-terminated path and `buf` is a properly aligned output struct.
    let rc = unsafe { statvfs(c_path.as_ptr(), &mut buf) };
    if rc != 0 {
        return Err("No se pudo consultar el espacio disponible en disco.".into());
    }

    let unit = if buf.f_frsize > 0 {
        buf.f_frsize
    } else {
        buf.f_bsize
    };
    let free_bytes = buf.f_bavail.saturating_mul(unit);
    let total_bytes = buf.f_blocks.saturating_mul(unit);

    Ok(DiskSpaceInfo {
        path: dir.to_string_lossy().to_string(),
        free_bytes,
        total_bytes,
        low_space_warning: free_bytes < LOW_SPACE_WARNING_BYTES,
        critical: free_bytes < MIN_FREE_BYTES_TO_START,
    })
}

#[cfg(not(any(target_os = "windows", unix)))]
pub fn query_disk_space(dir: &Path) -> Result<DiskSpaceInfo, String> {
    Ok(DiskSpaceInfo {
        path: dir.to_string_lossy().to_string(),
        free_bytes: 0,
        total_bytes: 0,
        low_space_warning: false,
        critical: false,
    })
}
