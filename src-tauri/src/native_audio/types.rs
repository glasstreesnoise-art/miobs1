//! Pure-Rust types for Kadro Studio's adaptable native audio engine (Windows 10 x64).
//! Explicitly distinguishes advertised vs verified-on-open capabilities and separates
//! physical device format, transport format, internal float32 processing, and recording format.

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum NativeDriverKind {
    WasapiShared,
    WasapiExclusive,
    Asio,
    WebAudioFallback,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DeviceDirection {
    Input,
    Output,
    Duplex,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CapabilityOrigin {
    /// Reported by OS/driver/registry before opening a real audio stream.
    Advertised,
    /// Confirmed after successfully opening the physical device with this configuration.
    VerifiedOnOpen,
    /// Browser fallback where native driver details are not exposed.
    BrowserLimited,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AudioProfilePreset {
    Performance,
    Balanced,
    LowLatency,
    Stability,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BitDepth {
    Int16,
    Int24,
    Float32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ChannelMode {
    Mono,
    StereoPair,
    Multi,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChannelAssignment {
    pub role: String, // "main_in" | "aux_in" | "main_out" | "monitor_out"
    pub mode: ChannelMode,
    pub channels: Vec<u16>, // 1-based physical channel indices
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FormatLayers {
    pub physical_device_format: String,
    pub driver_transport_format: String,
    pub internal_processing_format: String, // Always "32-bit float (DSP interno)"
    pub recording_format: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioDeviceDescriptor {
    pub id: String,
    pub name: String,
    pub manufacturer: String,
    pub driver: NativeDriverKind,
    pub direction: DeviceDirection,
    pub is_usb: bool,
    pub is_default: bool,
    pub supported_sample_rates_hz: Vec<u32>,
    pub supported_bit_depths: Vec<BitDepth>,
    pub supported_buffer_sizes_frames: Vec<u32>,
    pub input_channels: u16,
    pub output_channels: u16,
    pub supported_modes: Vec<NativeDriverKind>,
    pub advertised_input_latency_ms: Option<f64>,
    pub advertised_output_latency_ms: Option<f64>,
    pub capability_origin: CapabilityOrigin,
    pub status_note: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeAudioEnumeration {
    pub platform: String,
    pub native_backend_available: bool,
    pub asio_registry_drivers_found: u32,
    pub devices: Vec<AudioDeviceDescriptor>,
    pub note: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeAudioConfig {
    pub driver: NativeDriverKind,
    pub input_device_id: Option<String>,
    pub output_device_id: Option<String>,
    pub sample_rate_hz: u32,
    pub bit_depth: BitDepth,
    pub buffer_size_frames: u32,
    pub profile: AudioProfilePreset,
    pub input_routes: Vec<ChannelAssignment>,
    pub output_routes: Vec<ChannelAssignment>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioConfigValidationResult {
    pub valid: bool,
    pub errors: Vec<String>,
    pub warnings: Vec<String>,
    pub suggested_sample_rates_hz: Vec<u32>,
    pub suggested_bit_depths: Vec<BitDepth>,
    pub suggested_buffer_sizes_frames: Vec<u32>,
    pub estimated_input_latency_ms: Option<f64>,
    pub estimated_output_latency_ms: Option<f64>,
    pub estimated_roundtrip_latency_ms: Option<f64>,
    pub format_layers: FormatLayers,
    pub cubase_coexistence_note: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeAudioStatus {
    pub state: String, // "idle" | "configured" | "active" | "conflict" | "disconnected" | "error"
    pub active_driver: NativeDriverKind,
    pub active_config: Option<NativeAudioConfig>,
    pub input_latency_ms: Option<f64>,
    pub output_latency_ms: Option<f64>,
    pub roundtrip_latency_ms: Option<f64>,
    pub underrun_count: u64,
    pub overrun_count: u64,
    pub format_layers: Option<FormatLayers>,
    pub cubase_conflict_hint: Option<String>,
    pub last_error: Option<String>,
    pub capability_verified_on_open: bool,
}
