# Kadro Studio — Guía de compilación e instalador Windows 10 x64

Este documento reúne los pasos exactos para compilar, empaquetar y validar físicamente **Kadro Studio** en Windows 10 de 64 bits, tomando como equipo de referencia **Lenovo IdeaPad 310-15 (Intel Core i3-6100U @ 2.30 GHz, 6 GB RAM, Intel HD Graphics 520)**.

> **Nota de honestidad del entorno:** el binario `.exe`, las pruebas Rust con `cargo test` y el instalador NSIS **no han sido generados todavía en el entorno Linux de desarrollo** (sin `rustc`, `cargo`, MSVC ni NSIS). Todos los pasos siguientes deben ejecutarse en una máquina Windows 10 x64.

## 1. Requisitos previos en Windows 10 x64

1. **Node.js 20 LTS o superior** (`node -v`, `npm -v`).
2. **Rust estable (toolchain MSVC x86_64)**: instalar vía `rustup-init.exe` con el destino `x86_64-pc-windows-msvc` (`rustc -V`, `cargo -V`).
3. **Visual Studio Build Tools 2022** con la carga de trabajo *Desarrollo de escritorio con C++* (Windows 10/11 SDK y MSVC v143).
4. **WebView2 Runtime** (incluido en Windows 10 actualizado; el instalador NSIS también usa `downloadBootstrapper` silencioso).
5. **FFmpeg para Windows x64** en `PATH` (o ubicado junto al ejecutable al distribuir).

## 2. Verificación previa a la compilación

```powershell
npm ci
npm test
npm run lint
npm run build
cargo test --manifest-path src-tauri/Cargo.toml
```

Resultados esperados:
- `npm test`: todas las pruebas de integración y regresión en verde (incluye Etapas 1–7).
- `npm run lint`: `tsc --noEmit` sin errores.
- `npm run build`: generación de `dist/`.
- `cargo test`: validación de rutas confinadas, escritura atómica, validación de URLs RTMP/RTMPS, escape `tee`, redacción de claves y tipos de audio nativo.

## 3. Generación del instalador NSIS

```powershell
npm run tauri:build
```

El artefacto esperado aparecerá en:
- `src-tauri/target/release/bundle/nsis/Kadro Studio_0.2.1_x64-setup.exe`

Configuración actual (`src-tauri/tauri.conf.json`):
- `productName`: `Kadro Studio`
- `version`: `0.2.1`
- `identifier`: `com.kadrostudio.desktop`
- `targets`: `["nsis"]`
- `installMode`: `currentUser` (no exige permisos de administrador).
- `languages`: `["Spanish", "English"]`.
- `displayLanguageSelector`: `false`.
- Acceso directo en el escritorio y conservación de datos al desinstalar: comportamiento nativo predeterminado de NSIS en Tauri v2 (no se declaran claves no soportadas en `tauri.conf.json`).
- Firma de código: `certificateThumbprint` en `null` (sin firma comercial).

## 4. Acompañamiento de FFmpeg y licencias (GPL vs LGPL)

Kadro Studio invoca `ffmpeg` como proceso nativo independiente para grabación progresiva en disco (`mkv`/`mp4`), recuperación de grabaciones incompletas y transmisión real RTMP/RTMPS (incluyendo `tee`).

- **Compilación con `libx264` (GPLv2+):** si distribuyes un binario de FFmpeg compilado con `--enable-gpl --enable-libx264`, ese ejecutable está sujeto a **GPLv2+**. Debes incluir el archivo `LICENSE` correspondiente, las atribuciones de FFmpeg/x264 y el acceso al código fuente exacto usado para compilar ese binario.
- **Compilación LGPL (sin `libx264`):** solo posible si se omite `libx264` y se depende únicamente de codificadores LGPL o aceleración por hardware (`h264_qsv` / `h264_mf`). En equipos sin soporte de hardware verificado, `libx264` sigue siendo el respaldo universal.
- **Política de `h264_qsv`:** nunca se fuerza. `encoders.rs` ejecuta una autoprueba real de 2 fotogramas; solo si pasa se selecciona `h264_qsv`.

## 5. Audio nativo (WASAPI / ASIO) y convivencia con Cubase 5

- En Windows 10 x64, `src-tauri/src/native_audio/backend.rs` incluye lectura directa del Registro `HKLM\SOFTWARE\ASIO` usando `advapi32.dll` (sin dependencias extra ni forzar ASIO4ALL).
- **Importante:** los controladores listados desde el Registro se marcan estrictamente como `advertised` (no verificados). No se declaran operativos hasta abrir realmente un flujo nativo.
- Las features Cargo `wasapi-backend` y `asio-backend` siguen como ganchos opcionales; la apertura de streams WASAPI Shared/Exclusive y ASIO requiere integrar el backend nativo (`wasapi`/`cpal` o SDK oficial de Steinberg) y validarlo físicamente en Windows 10.
- Mientras tanto, el motor Web Audio de Etapa 1 permanece intacto como respaldo funcional.

## 6. Credenciales de transmisión (Windows DPAPI)

- Las claves RTMP/RTMPS se protegen exclusivamente mediante **Windows DPAPI** (`CryptProtectData` / `CryptUnprotectData`) en `src-tauri/src/secrets.rs`.
- Nunca se guardan claves en `localStorage`, archivos `.kadro.json`, `service.json` ni `basic.ini`.

## 7. Lista de verificación física en Lenovo IdeaPad 310-15

1. **Instalación / desinstalación:** instalar `.exe` en usuario estándar, abrir sin consola, verificar CSP y acceso directo; desinstalar y confirmar que los proyectos del usuario no se borran.
2. **Almacenamiento seguro:** guardar clave de prueba en DPAPI, reiniciar la app, verificar que se muestra enmascarada y no en texto plano.
3. **FFmpeg y Quick Sync:** abrir Diagnóstico/Grabación, confirmar detección real de `ffmpeg` y resultado real de la autoprueba `h264_qsv` vs `libx264` en Intel HD Graphics 520.
4. **Grabación progresiva y recuperación:** grabar 2 minutos a 720p30 con `PreSonus AudioBox GO` / `iCON Utrack Pro`, verificar uso acotado de RAM y sincronía A/V; forzar cierre y probar recuperación desde `.kadro-rec.json`.
5. **Convivencia con Cubase 5:** probar doble placa (Utrack Pro + AudioBox GO) y verificar que Kadro Studio no bloquea el driver exclusivo ni dispara errores silenciosos.
6. **Sony Handycam + EasyCap USB:** verificar detección de cámara USB, preset de recorte 6% y estabilidad en 720p30.
7. **Streaming real YouTube RTMPS:** transmitir a una emisión no listada en YouTube Studio (`rtmps://a.rtmps.youtube.com/live2`), verificar estado real `Transmitiendo`, métricas FFmpeg (`frame`, `fps`, `bitrate`, RAM del proceso), reconexión tras corte breve de red y modo `Transmitir + grabar local (tee)`.
8. **Mini DAW:** grabar pista, ajustar volumen/paneo/recorte no destructivo, guardar y reabrir `.kadro.json`, revincular archivo externo y exportar `Mezcla WAV` verificando el aviso cuando hay FX o patrones en vivo activos.
