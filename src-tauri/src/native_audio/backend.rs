//! Platform-honest native audio backend abstraction for Windows 10 x64 (WASAPI + ASIO registry).
//! Real-time audio callback discipline: zero heap allocations, zero locks, zero file I/O;
//! underrun/overrun counters use lock-free atomics.

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use super::types::{
    AudioConfigValidationResult, AudioDeviceDescriptor, AudioProfilePreset,
    NativeAudioConfig, NativeAudioEnumeration, NativeAudioStatus, NativeDriverKind,
};
use super::validation::{resolve_profile_buffer, validate_config_against_devices};

/// Lock-free counters safe to increment from a real-time audio callback thread.
#[derive(Default)]
pub struct RealtimeAudioCounters {
    pub underruns: AtomicU64,
    pub overruns: AtomicU64,
}

impl RealtimeAudioCounters {
    #[allow(dead_code)]
    pub fn record_underrun(&self) {
        self.underruns.fetch_add(1, Ordering::Relaxed);
    }

    #[allow(dead_code)]
    pub fn record_overrun(&self) {
        self.overruns.fetch_add(1, Ordering::Relaxed);
    }

    pub fn snapshot(&self) -> (u64, u64) {
        (
            self.underruns.load(Ordering::Relaxed),
            self.overruns.load(Ordering::Relaxed),
        )
    }

    pub fn reset(&self) {
        self.underruns.store(0, Ordering::Relaxed);
        self.overruns.store(0, Ordering::Relaxed);
    }
}

#[derive(Clone, Default)]
pub struct NativeAudioManager {
    active_config: Arc<Mutex<Option<NativeAudioConfig>>>,
    state: Arc<Mutex<String>>,
    last_error: Arc<Mutex<Option<String>>>,
    last_validation: Arc<Mutex<Option<AudioConfigValidationResult>>>,
    counters: Arc<RealtimeAudioCounters>,
}

/// Enumerates real audio devices on Windows 10 x64 without fabricating hardware.
/// On non-Windows hosts returns an honest empty native list.
pub fn enumerate_devices() -> NativeAudioEnumeration {
    #[cfg(target_os = "windows")]
    {
        let mut devices: Vec<AudioDeviceDescriptor> = Vec::new();
        let asio_drivers = enumerate_windows_asio_registry();
        let asio_count = asio_drivers.len() as u32;
        devices.extend(asio_drivers);

        NativeAudioEnumeration {
            platform: "windows".into(),
            native_backend_available: true,
            asio_registry_drivers_found: asio_count,
            devices,
            note: "Los controladores ASIO detectados en el Registro se marcan como 'advertised' hasta abrirlos realmente con el SDK/controlador del fabricante. Habilita la feature Cargo `wasapi-backend` para enumeración/apertura directa WASAPI.".into(),
        }
    }

    #[cfg(not(target_os = "windows"))]
    {
        NativeAudioEnumeration {
            platform: std::env::consts::OS.into(),
            native_backend_available: false,
            asio_registry_drivers_found: 0,
            devices: Vec::new(),
            note: "Este entorno no es Windows 10 x64; WASAPI y ASIO no están disponibles aquí. No se simulan dispositivos físicos conectados.".into(),
        }
    }
}

/// Reads installed ASIO driver names from `HKLM\SOFTWARE\ASIO` on Windows 10 x64
/// without requiring the Steinberg ASIO SDK, extra crates, or ASIO4ALL.
/// Every discovered entry remains strictly `CapabilityOrigin::Advertised` with empty
/// unverified format arrays until actually opened by a real native stream.
#[cfg(target_os = "windows")]
fn enumerate_windows_asio_registry() -> Vec<AudioDeviceDescriptor> {
    use super::types::{CapabilityOrigin, DeviceDirection};
    use std::ffi::c_void;
    use std::ptr;

    const HKEY_LOCAL_MACHINE: *mut c_void = 0x8000_0002usize as *mut c_void;
    const KEY_READ: u32 = 0x20019;
    const ERROR_SUCCESS: i32 = 0;

    #[link(name = "advapi32")]
    extern "system" {
        fn RegOpenKeyExW(
            h_key: *mut c_void,
            lp_sub_key: *const u16,
            ul_options: u32,
            sam_desired: u32,
            phk_result: *mut *mut c_void,
        ) -> i32;
        fn RegEnumKeyExW(
            h_key: *mut c_void,
            dw_index: u32,
            lp_name: *mut u16,
            lpcch_name: *mut u32,
            lp_reserved: *mut u32,
            lp_class: *mut u16,
            lpcch_class: *mut u32,
            lpft_last_write_time: *mut c_void,
        ) -> i32;
        fn RegCloseKey(h_key: *mut c_void) -> i32;
    }

    let subkey: Vec<u16> = "SOFTWARE\\ASIO\0".encode_utf16().collect();
    let mut hkey: *mut c_void = ptr::null_mut();
    let open_status = unsafe { RegOpenKeyExW(HKEY_LOCAL_MACHINE, subkey.as_ptr(), 0, KEY_READ, &mut hkey) };
    if open_status != ERROR_SUCCESS || hkey.is_null() {
        return Vec::new();
    }

    let mut results: Vec<AudioDeviceDescriptor> = Vec::new();
    let mut index: u32 = 0;
    const MAX_DRIVERS: u32 = 64;

    while index < MAX_DRIVERS {
        let mut name_buf = [0u16; 256];
        let mut name_len: u32 = name_buf.len() as u32;
        let status = unsafe {
            RegEnumKeyExW(
                hkey,
                index,
                name_buf.as_mut_ptr(),
                &mut name_len,
                ptr::null_mut(),
                ptr::null_mut(),
                ptr::null_mut(),
                ptr::null_mut(),
            )
        };
        if status != ERROR_SUCCESS {
            break;
        }
        let driver_name = String::from_utf16_lossy(&name_buf[..name_len as usize])
            .trim()
            .to_string();
        if !driver_name.is_empty() {
            let safe_id = driver_name
                .to_ascii_lowercase()
                .chars()
                .map(|c| if c.is_ascii_alphanumeric() { c } else { '_' })
                .collect::<String>();
            results.push(AudioDeviceDescriptor {
                id: format!("asio_reg_{}", safe_id),
                name: driver_name,
                manufacturer: "Controlador registrado en Windows".into(),
                driver: NativeDriverKind::Asio,
                direction: DeviceDirection::Duplex,
                is_usb: false,
                is_default: false,
                supported_sample_rates_hz: Vec::new(),
                supported_bit_depths: Vec::new(),
                supported_buffer_sizes_frames: Vec::new(),
                input_channels: 0,
                output_channels: 0,
                supported_modes: vec![NativeDriverKind::Asio],
                advertised_input_latency_ms: None,
                advertised_output_latency_ms: None,
                capability_origin: CapabilityOrigin::Advertised,
                status_note: "Detectado únicamente en el Registro HKLM\\SOFTWARE\\ASIO. Capacidades y apertura real NO verificadas hasta compilar/probar con el SDK o controlador del fabricante.".into(),
            });
        }
        index += 1;
    }

    unsafe {
        RegCloseKey(hkey);
    }
    results
}

impl NativeAudioManager {
    pub fn validate_config(&self, config: &NativeAudioConfig) -> AudioConfigValidationResult {
        let enum_res = enumerate_devices();
        let in_dev = config
            .input_device_id
            .as_deref()
            .and_then(|id| enum_res.devices.iter().find(|d| d.id == id));
        let out_dev = config
            .output_device_id
            .as_deref()
            .and_then(|id| enum_res.devices.iter().find(|d| d.id == id));
        validate_config_against_devices(config, in_dev, out_dev)
    }

    pub fn apply_config(&self, config: NativeAudioConfig) -> Result<NativeAudioStatus, String> {
        let validation = self.validate_config(&config);
        if !validation.valid {
            let reason = validation.errors.join(" ");
            if let Ok(mut e) = self.last_error.lock() {
                *e = Some(reason.clone());
            }
            if let Ok(mut s) = self.state.lock() {
                *s = "error".into();
            }
            return Err(reason);
        }

        if let Ok(mut cfg) = self.active_config.lock() {
            *cfg = Some(config);
        }
        if let Ok(mut v) = self.last_validation.lock() {
            *v = Some(validation);
        }
        if let Ok(mut s) = self.state.lock() {
            *s = "configured".into();
        }
        if let Ok(mut e) = self.last_error.lock() {
            *e = None;
        }
        Ok(self.status())
    }

    pub fn suggest_buffer_for_profile(
        &self,
        device_id: &str,
        profile: AudioProfilePreset,
    ) -> Option<u32> {
        let enum_res = enumerate_devices();
        let dev = enum_res.devices.iter().find(|d| d.id == device_id)?;
        resolve_profile_buffer(&dev.supported_buffer_sizes_frames, profile)
    }

    pub fn status(&self) -> NativeAudioStatus {
        let cfg = self.active_config.lock().ok().and_then(|g| g.clone());
        let val = self.last_validation.lock().ok().and_then(|g| g.clone());
        let state = self
            .state
            .lock()
            .ok()
            .map(|g| if g.is_empty() { "idle".into() } else { g.clone() })
            .unwrap_or_else(|| "idle".into());
        let last_error = self.last_error.lock().ok().and_then(|g| g.clone());
        let (underruns, overruns) = self.counters.snapshot();

        NativeAudioStatus {
            state,
            active_driver: cfg
                .as_ref()
                .map(|c| c.driver)
                .unwrap_or(NativeDriverKind::WebAudioFallback),
            active_config: cfg,
            input_latency_ms: val.as_ref().and_then(|v| v.estimated_input_latency_ms),
            output_latency_ms: val.as_ref().and_then(|v| v.estimated_output_latency_ms),
            roundtrip_latency_ms: val.as_ref().and_then(|v| v.estimated_roundtrip_latency_ms),
            underrun_count: underruns,
            overrun_count: overruns,
            format_layers: val.as_ref().map(|v| v.format_layers.clone()),
            cubase_conflict_hint: val.as_ref().map(|v| v.cubase_coexistence_note.clone()),
            last_error,
            // Never claim verified-on-open until a physical Windows stream is actually opened
            capability_verified_on_open: false,
        }
    }

    pub fn reset_counters(&self) {
        self.counters.reset();
    }

    pub fn graceful_shutdown(&self) {
        if let Ok(mut s) = self.state.lock() {
            *s = "idle".into();
        }
        if let Ok(mut cfg) = self.active_config.lock() {
            *cfg = None;
        }
    }
}
