//! Zero-assumption compatibility validation, latency calculation, profile resolution,
//! and channel routing checks. Never applies silent format conversion.

use std::collections::HashSet;

use super::types::{
    AudioConfigValidationResult, AudioDeviceDescriptor, AudioProfilePreset, BitDepth,
    ChannelAssignment, ChannelMode, FormatLayers, NativeAudioConfig, NativeDriverKind,
};

fn bit_depth_label(b: BitDepth) -> &'static str {
    match b {
        BitDepth::Int16 => "16-bit PCM",
        BitDepth::Int24 => "24-bit PCM",
        BitDepth::Float32 => "32-bit float",
    }
}

pub fn build_format_layers(config: &NativeAudioConfig) -> FormatLayers {
    let transport = match config.driver {
        NativeDriverKind::WasapiShared => {
            format!("WASAPI Shared ({} Hz · float32 mezclador SO)", config.sample_rate_hz)
        }
        NativeDriverKind::WasapiExclusive => {
            format!(
                "WASAPI Exclusive ({} Hz · {})",
                config.sample_rate_hz,
                bit_depth_label(config.bit_depth)
            )
        }
        NativeDriverKind::Asio => {
            format!(
                "ASIO ({} Hz · {})",
                config.sample_rate_hz,
                bit_depth_label(config.bit_depth)
            )
        }
        NativeDriverKind::WebAudioFallback => {
            format!("Web Audio ({} Hz · float32 navegador)", config.sample_rate_hz)
        }
    };

    FormatLayers {
        physical_device_format: format!(
            "{} Hz · {} (sujeto a verificación al abrir el dispositivo)",
            config.sample_rate_hz,
            bit_depth_label(config.bit_depth)
        ),
        driver_transport_format: transport,
        internal_processing_format: "32-bit float (DSP interno — no equivale a profundidad física)".into(),
        recording_format: format!(
            "{} Hz · codificación de salida Etapa 3 (sin recodificación oculta)",
            config.sample_rate_hz
        ),
    }
}

pub fn compute_buffer_latency_ms(buffer_frames: u32, sample_rate_hz: u32) -> Option<f64> {
    if buffer_frames == 0 || sample_rate_hz == 0 {
        return None;
    }
    Some(((buffer_frames as f64) / (sample_rate_hz as f64)) * 1000.0)
}

pub fn cubase_coexistence_note(driver: NativeDriverKind) -> String {
    match driver {
        NativeDriverKind::WasapiShared => {
            "WASAPI Compartido permite convivencia con otras apps de Windows cuando la frecuencia coincide. Si Cubase 5 usa ASIO sobre la misma placa, depende de si el driver del fabricante es multi-cliente.".into()
        }
        NativeDriverKind::WasapiExclusive => {
            "WASAPI Exclusivo bloquea el dispositivo para otras aplicaciones (incluyendo sonidos de Windows y Cubase 5) mientras esté abierto.".into()
        }
        NativeDriverKind::Asio => {
            "ASIO suele ser de cliente único: Cubase 5 y Kadro Studio NO pueden compartir la misma interfaz por ASIO salvo que el driver del fabricante sea multi-cliente real. Con dos placas (iCON Utrack Pro + PreSonus AudioBox GO) se evita el conflicto.".into()
        }
        NativeDriverKind::WebAudioFallback => {
            "Modo navegador/Web Audio: usa el mezclador compartido de Windows. No controla directamente el búfer ni el driver ASIO de la interfaz.".into()
        }
    }
}

fn validate_routes(
    routes: &[ChannelAssignment],
    max_channels: u16,
    label: &str,
    errors: &mut Vec<String>,
) {
    let mut seen: HashSet<u16> = HashSet::new();
    for route in routes {
        let expected_valid = match route.mode {
            ChannelMode::Mono => route.channels.len() == 1,
            ChannelMode::StereoPair => route.channels.len() == 2,
            ChannelMode::Multi => !route.channels.is_empty(),
        };
        if !expected_valid {
            errors.push(format!(
                "Asignación de {} '{}' incompatible con su modo ({} canales).",
                label,
                route.role,
                route.channels.len()
            ));
        }
        for &ch in &route.channels {
            if ch == 0 || (max_channels > 0 && ch > max_channels) {
                errors.push(format!(
                    "Canal {} fuera de rango en {} '{}' (máximo disponible: {}).",
                    ch, label, route.role, max_channels
                ));
            }
            if !seen.insert(ch) {
                errors.push(format!(
                    "El canal {} está duplicado en la asignación de {}. Evita envíos dobles.",
                    ch, label
                ));
            }
        }
    }
}

pub fn validate_config_against_devices(
    config: &NativeAudioConfig,
    input_device: Option<&AudioDeviceDescriptor>,
    output_device: Option<&AudioDeviceDescriptor>,
) -> AudioConfigValidationResult {
    let mut errors = Vec::new();
    let mut warnings = Vec::new();
    let mut suggested_rates = Vec::new();
    let mut suggested_bits = Vec::new();
    let mut suggested_buffers = Vec::new();

    if input_device.is_none() && output_device.is_none() {
        errors.push("Selecciona al menos un dispositivo de entrada o salida válido.".into());
    }

    for (role, dev_opt) in [("entrada", input_device), ("salida", output_device)] {
        let Some(dev) = dev_opt else { continue };

        if !dev.supported_modes.is_empty() && !dev.supported_modes.contains(&config.driver) {
            errors.push(format!(
                "El dispositivo de {} '{}' no anuncia soporte para el controlador {:?}.",
                role, dev.name, config.driver
            ));
        }

        if !dev.supported_sample_rates_hz.is_empty()
            && !dev.supported_sample_rates_hz.contains(&config.sample_rate_hz)
        {
            errors.push(format!(
                "Frecuencia {} Hz no admitida por '{}' ({}). No se realiza conversión silenciosa.",
                config.sample_rate_hz, dev.name, role
            ));
            for &r in &dev.supported_sample_rates_hz {
                if !suggested_rates.contains(&r) {
                    suggested_rates.push(r);
                }
            }
        }

        if !dev.supported_bit_depths.is_empty()
            && !dev.supported_bit_depths.contains(&config.bit_depth)
        {
            errors.push(format!(
                "Profundidad {} no admitida por '{}' ({}).",
                bit_depth_label(config.bit_depth),
                dev.name,
                role
            ));
            for &b in &dev.supported_bit_depths {
                if !suggested_bits.contains(&b) {
                    suggested_bits.push(b);
                }
            }
        }

        if !dev.supported_buffer_sizes_frames.is_empty()
            && !dev
                .supported_buffer_sizes_frames
                .contains(&config.buffer_size_frames)
        {
            errors.push(format!(
                "Tamaño de búfer {} muestras no admitido por '{}' ({}).",
                config.buffer_size_frames, dev.name, role
            ));
            for &buf in &dev.supported_buffer_sizes_frames {
                if !suggested_buffers.contains(&buf) {
                    suggested_buffers.push(buf);
                }
            }
        }
    }

    if let (Some(in_dev), Some(out_dev)) = (input_device, output_device) {
        if in_dev.id != out_dev.id
            && !in_dev.supported_sample_rates_hz.is_empty()
            && !out_dev.supported_sample_rates_hz.is_empty()
            && !in_dev
                .supported_sample_rates_hz
                .iter()
                .any(|r| out_dev.supported_sample_rates_hz.contains(r))
        {
            warnings.push(
                "Los dispositivos de entrada y salida seleccionados no comparten una frecuencia común anunciada; puede haber deriva de sincronización.".into(),
            );
        }
    }

    if let Some(in_dev) = input_device {
        validate_routes(&config.input_routes, in_dev.input_channels, "entrada", &mut errors);
    }
    if let Some(out_dev) = output_device {
        validate_routes(&config.output_routes, out_dev.output_channels, "salida", &mut errors);
    }

    if config.driver == NativeDriverKind::WasapiExclusive || config.driver == NativeDriverKind::Asio
    {
        warnings.push(cubase_coexistence_note(config.driver));
    }

    let base_buf_ms = compute_buffer_latency_ms(config.buffer_size_frames, config.sample_rate_hz);
    let in_lat = input_device
        .and_then(|d| d.advertised_input_latency_ms)
        .or(base_buf_ms);
    let out_lat = output_device
        .and_then(|d| d.advertised_output_latency_ms)
        .or(base_buf_ms);
    let roundtrip = match (in_lat, out_lat) {
        (Some(i), Some(o)) => Some(i + o),
        (Some(i), None) => Some(i),
        (None, Some(o)) => Some(o),
        _ => None,
    };

    AudioConfigValidationResult {
        valid: errors.is_empty(),
        errors,
        warnings,
        suggested_sample_rates_hz: suggested_rates,
        suggested_bit_depths: suggested_bits,
        suggested_buffer_sizes_frames: suggested_buffers,
        estimated_input_latency_ms: in_lat,
        estimated_output_latency_ms: out_lat,
        estimated_roundtrip_latency_ms: roundtrip,
        format_layers: build_format_layers(config),
        cubase_coexistence_note: cubase_coexistence_note(config.driver),
    }
}

/// Resolves a profile preset strictly using values supported by the device.
pub fn resolve_profile_buffer(
    supported_buffers: &[u32],
    profile: AudioProfilePreset,
) -> Option<u32> {
    if supported_buffers.is_empty() {
        return None;
    }
    let mut sorted = supported_buffers.to_vec();
    sorted.sort_unstable();
    let len = sorted.len();
    match profile {
        AudioProfilePreset::LowLatency => Some(sorted[0]),
        AudioProfilePreset::Performance => Some(sorted[len / 3]),
        AudioProfilePreset::Balanced => Some(sorted[len / 2]),
        AudioProfilePreset::Stability => Some(sorted[len - 1]),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::native_audio::types::{CapabilityOrigin, DeviceDirection};

    fn sample_dev(id: &str, name: &str, rates: Vec<u32>, bufs: Vec<u32>) -> AudioDeviceDescriptor {
        AudioDeviceDescriptor {
            id: id.into(),
            name: name.into(),
            manufacturer: "Test".into(),
            driver: NativeDriverKind::Asio,
            direction: DeviceDirection::Duplex,
            is_usb: true,
            is_default: false,
            supported_sample_rates_hz: rates,
            supported_bit_depths: vec![BitDepth::Int16, BitDepth::Int24],
            supported_buffer_sizes_frames: bufs,
            input_channels: 4,
            output_channels: 4,
            supported_modes: vec![NativeDriverKind::Asio, NativeDriverKind::WasapiShared],
            advertised_input_latency_ms: None,
            advertised_output_latency_ms: None,
            capability_origin: CapabilityOrigin::Advertised,
            status_note: "Fixture".into(),
        }
    }

    #[test]
    fn rejects_unsupported_rate_depth_and_duplicate_channels() {
        let dev = sample_dev("u1", "Interface 4ch", vec![44100, 48000], vec![128, 256, 512]);
        let cfg = NativeAudioConfig {
            driver: NativeDriverKind::Asio,
            input_device_id: Some("u1".into()),
            output_device_id: Some("u1".into()),
            sample_rate_hz: 96000,
            bit_depth: BitDepth::Float32,
            buffer_size_frames: 64,
            profile: AudioProfilePreset::LowLatency,
            input_routes: vec![
                ChannelAssignment {
                    role: "main_in".into(),
                    mode: ChannelMode::StereoPair,
                    channels: vec![1, 2],
                },
                ChannelAssignment {
                    role: "aux_in".into(),
                    mode: ChannelMode::Mono,
                    channels: vec![2],
                },
            ],
            output_routes: vec![],
        };
        let res = validate_config_against_devices(&cfg, Some(&dev), Some(&dev));
        assert!(!res.valid);
        assert!(res.suggested_sample_rates_hz.contains(&44100));
        assert!(res.suggested_bit_depths.contains(&BitDepth::Int24));
        assert!(res.suggested_buffer_sizes_frames.contains(&128));
        assert!(res.errors.iter().any(|e| e.contains("duplicado")));
    }

    #[test]
    fn profile_resolution_picks_only_supported_device_values() {
        let bufs = vec![512, 128, 256, 1024];
        assert_eq!(resolve_profile_buffer(&bufs, AudioProfilePreset::LowLatency), Some(128));
        assert_eq!(resolve_profile_buffer(&bufs, AudioProfilePreset::Stability), Some(1024));
    }
}
