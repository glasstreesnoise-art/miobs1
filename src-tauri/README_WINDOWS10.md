# Kadro Studio — Compilación y prueba en Windows 10 x64 (Tauri 2)

Este entorno de desarrollo es Linux (sin Rust ni compilador cruzado de Windows), por lo que el ejecutable `.exe` y el instalador NSIS deben compilarse en una PC con Windows 10/11 de 64 bits.

## 1. Requisitos previos en Windows 10 x64

1. **Microsoft Visual Studio C++ Build Tools** (carga de trabajo *Desarrollo para el escritorio con C++*).
2. **Rust (toolchain MSVC x64)** mediante `rustup-init.exe` (`stable-x86_64-pc-windows-msvc`).
3. **Node.js 20 LTS o superior** (con `npm`).
4. **WebView2 Evergreen Runtime** (ya incluido en Windows 10 actualizado; el instalador NSIS lo descarga automáticamente si falta gracias a `downloadBootstrapper`).

## 2. Compilar y ejecutar en modo desarrollo

```powershell
npm install
npm run test
npm run lint
npm run build
npm run tauri:dev
```

## 3. Generar el instalador Windows 10 x64

```powershell
npm run tauri:build
```

Salida esperada:

- Ejecutable: `src-tauri\target\release\kadro-studio.exe`
- Instalador NSIS (x64, por usuario, sin permisos de administrador): `src-tauri\target\release\bundle\nsis\Kadro Studio_0.2.0_x64-setup.exe`

## 4. Pruebas unitarias de seguridad en Rust

```powershell
cd src-tauri
cargo test
```

## 5. Lista de verificación física en Lenovo IdeaPad 310 (i3-6100U · 6 GB · HD 520)

- [ ] Inicio e interfaz sin errores de CSP ni pantallas en blanco.
- [ ] Cierre de ventana termina completamente `kadro-studio.exe` en el Administrador de tareas.
- [ ] Selección de carpeta de grabaciones y persistencia en `%APPDATA%\com.kadrostudio.desktop\settings.json`.
- [ ] Guardado y apertura de un proyecto `.kadro.json`.
- [ ] Captura de pantalla (`getDisplayMedia`), cámara integrada / Sony Handycam EasyCap (`getUserMedia`) y permisos en Windows 10.
- [ ] PreSonus AudioBox GO e iCON Utrack Pro junto con Cubase 5.
- [ ] Mini DAW, monitorización Master sin acople y grabación actual.
- [ ] Medición real de RAM (WebView2 + proceso principal) y CPU en reposo vs grabación 720p30 / 540p24.
