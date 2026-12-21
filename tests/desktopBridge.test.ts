import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import type { EnvironmentOverrides, StudioScene } from '../src/types/studio';
import {
  buildProjectPayload,
  ensureDirectory,
  EXPORT_EXTENSIONS,
  getDesktopPaths,
  getSecretStorageStatus,
  isTauriDesktop,
  listDirectoryFiles,
  loadDesktopSettings,
  loadProjectFile,
  MAX_PROJECT_BYTES,
  PROJECT_EXTENSIONS,
  sanitizeFilename,
  saveDesktopSettings,
  saveExportedFile,
  saveProjectFile,
  setDesktopAdaptersForTesting,
  stripBlobSceneSources,
  validateProjectPayload,
} from '../src/utils/desktopBridge';

const SAMPLE_OVERRIDES: EnvironmentOverrides = {
  goal: 'low_spec',
  gpuVendor: 'intel',
  ramGb: 6,
  outputMode: 'local_recording',
  uploadMbps: 8,
  sampleRateHz: 44100,
  asioMode: 'dual_interface',
  ecoMode: true,
  ecoResolution: '720p',
  minimalUiWhileRecording: true,
};

const SAMPLE_SCENES: StudioScene[] = [
  {
    id: 'scene-1',
    name: 'Principal',
    sources: [
      {
        id: 'src-img-blob',
        name: 'Temporal',
        kind: 'image',
        visible: true,
        locked: false,
        x: 0,
        y: 0,
        w: 0.5,
        h: 0.5,
        opacity: 1,
        borderRadius: 0,
        imageUrl: 'blob:https://tauri.localhost/1234',
      },
      {
        id: 'src-screen',
        name: 'Pantalla',
        kind: 'screen',
        visible: true,
        locked: true,
        x: 0,
        y: 0,
        w: 1,
        h: 1,
        opacity: 1,
        borderRadius: 0,
      },
    ],
  },
];

test('sanitizeFilename blocks traversal, Windows reserved names, control chars, and bad extensions', () => {
  assert.throws(() => sanitizeFilename('', PROJECT_EXTENSIONS));
  assert.throws(() => sanitizeFilename('../escape.json', PROJECT_EXTENSIONS));
  assert.throws(() => sanitizeFilename('folder\\file.json', PROJECT_EXTENSIONS));
  assert.throws(() => sanitizeFilename('folder/file.json', PROJECT_EXTENSIONS));
  assert.throws(() => sanitizeFilename('CON.json', PROJECT_EXTENSIONS));
  assert.throws(() => sanitizeFilename('nul.ini', EXPORT_EXTENSIONS));
  assert.throws(() => sanitizeFilename('COM1.wav', EXPORT_EXTENSIONS));
  assert.throws(() => sanitizeFilename('LPT9.webm', EXPORT_EXTENSIONS));
  assert.throws(() => sanitizeFilename('bad.', PROJECT_EXTENSIONS));
  assert.throws(() => sanitizeFilename('bad:name.wav', EXPORT_EXTENSIONS));
  assert.throws(() => sanitizeFilename('bad\0name.json', PROJECT_EXTENSIONS));
  assert.throws(() => sanitizeFilename('installer.exe', EXPORT_EXTENSIONS));
  assert.throws(() => sanitizeFilename('noextension', PROJECT_EXTENSIONS));

  assert.equal(sanitizeFilename('sesion.kadro.json', PROJECT_EXTENSIONS), 'sesion.kadro.json');
  assert.equal(sanitizeFilename('Kadro_2026-12-20_05-00.webm', EXPORT_EXTENSIONS), 'Kadro_2026-12-20_05-00.webm');
  assert.equal(sanitizeFilename('basic.ini', EXPORT_EXTENSIONS), 'basic.ini');
});

test('stripBlobSceneSources and validateProjectPayload enforce schema and size limits', () => {
  const cleaned = stripBlobSceneSources(SAMPLE_SCENES);
  assert.equal(cleaned[0].sources.length, 1);
  assert.equal(cleaned[0].sources[0].id, 'src-screen');

  const project = buildProjectPayload(SAMPLE_OVERRIDES, SAMPLE_SCENES, {});
  assert.equal(project.scenes[0].sources.length, 1);
  const validated = validateProjectPayload(JSON.stringify(project));
  assert.equal(validated.format, 'kadro-studio-project');
  assert.equal(validated.version, 1);

  assert.throws(() => validateProjectPayload('{not-json'));
  assert.throws(() => validateProjectPayload('[]'));
  assert.throws(() => validateProjectPayload(JSON.stringify({ format: 'other', version: 1 })));
  assert.throws(() =>
    validateProjectPayload(
      JSON.stringify({
        format: 'kadro-studio-project',
        version: 1,
        overrides: {},
        scenes: [],
        fxConfigs: {},
      })
    )
  );

  const oversized = ' '.repeat(MAX_PROJECT_BYTES + 1);
  assert.throws(() => validateProjectPayload(oversized));
});

test('web mode detection and honest fallbacks when Tauri internals are absent', async () => {
  setDesktopAdaptersForTesting(null);
  assert.equal(isTauriDesktop({}), false);
  assert.equal(isTauriDesktop({ __TAURI_INTERNALS__: {} }), true);
  assert.equal(await getDesktopPaths(), null);
  assert.equal(await loadDesktopSettings(), null);
  assert.equal(await saveDesktopSettings({ version: 1, updatedAt: new Date().toISOString() }), null);
  assert.deepEqual(await listDirectoryFiles('C:\\Videos'), []);
  await assert.rejects(() => ensureDirectory('C:\\Videos'));
  await assert.rejects(() => loadProjectFile('C:\\Videos\\sesion.kadro.json'));

  const sec = await getSecretStorageStatus();
  assert.equal(sec.available, false);
  assert.equal(sec.backend, 'web_not_supported');
});

test('simulated Tauri IPC bridge calls confined Rust commands with expected camelCase args', async () => {
  const calls: Array<{ cmd: string; args?: Record<string, unknown> }> = [];
  const sampleProject = buildProjectPayload(SAMPLE_OVERRIDES, SAMPLE_SCENES, {});

  setDesktopAdaptersForTesting({
    isDesktopOverride: true,
    invoke: async <T>(cmd: string, args?: Record<string, unknown>): Promise<T> => {
      calls.push({ cmd, args });
      switch (cmd) {
        case 'get_desktop_paths':
          return {
            configDir: 'C:\\Users\\User\\AppData\\Roaming\\com.kadrostudio.desktop',
            settingsFile: 'C:\\Users\\User\\AppData\\Roaming\\com.kadrostudio.desktop\\settings.json',
            defaultRecordingsDir: 'C:\\Users\\User\\Videos\\Kadro Studio',
            defaultProjectsDir: 'C:\\Users\\User\\Documents\\Kadro Studio\\Proyectos',
          } as T;
        case 'load_desktop_settings':
          return JSON.stringify({
            version: 1,
            updatedAt: '2026-12-20T00:00:00.000Z',
            recordingsDir: 'C:\\Users\\User\\Videos\\Kadro Studio',
          }) as T;
        case 'save_desktop_settings':
          return 'C:\\Users\\User\\AppData\\Roaming\\com.kadrostudio.desktop\\settings.json' as T;
        case 'ensure_directory':
          return String(args?.path) as T;
        case 'save_project_file':
          return String(args?.path) as T;
        case 'load_project_file':
          return JSON.stringify(sampleProject) as T;
        case 'save_exported_file':
          return `${String(args?.directory)}\\${String(args?.filename)}` as T;
        case 'list_directory_files':
          return [] as T;
        case 'get_secret_storage_status':
          return {
            available: false,
            backend: 'pending_stage_dpapi',
            note: 'DPAPI pendiente',
          } as T;
        default:
          throw new Error(`Unexpected command: ${cmd}`);
      }
    },
  });

  try {
    const paths = await getDesktopPaths();
    assert.equal(paths?.defaultRecordingsDir, 'C:\\Users\\User\\Videos\\Kadro Studio');

    const loadedSettings = await loadDesktopSettings();
    assert.equal(loadedSettings?.version, 1);

    await saveDesktopSettings({
      version: 1,
      updatedAt: '2026-12-20T00:00:00.000Z',
      recordingsDir: 'C:\\Videos\\Kadro',
    });

    await ensureDirectory('C:\\Videos\\Kadro');
    await saveProjectFile('C:\\Docs\\sesion.kadro.json', sampleProject);
    const loadedProject = await loadProjectFile('C:\\Docs\\sesion.kadro.json');
    assert.equal(loadedProject.format, 'kadro-studio-project');

    const savedExport = await saveExportedFile(
      'C:\\Videos\\Kadro',
      'Kadro_Test.webm',
      new Uint8Array([1, 2, 3, 4]),
      'video/webm'
    );
    assert.equal(savedExport, 'C:\\Videos\\Kadro\\Kadro_Test.webm');

    await assert.rejects(() =>
      saveExportedFile('C:\\Videos\\Kadro', '../evil.webm', new Uint8Array([1]))
    );

    const files = await listDirectoryFiles('C:\\Videos\\Kadro');
    assert.deepEqual(files, []);

    const sec = await getSecretStorageStatus();
    assert.equal(sec.available, false);
    assert.equal(sec.backend, 'pending_stage_dpapi');

    assert.equal(calls.find((c) => c.cmd === 'save_desktop_settings')?.args?.jsonPayload !== undefined, true);
    assert.equal(calls.find((c) => c.cmd === 'save_project_file')?.args?.jsonPayload !== undefined, true);
    assert.deepEqual(calls.find((c) => c.cmd === 'save_exported_file')?.args?.bytes, [1, 2, 3, 4]);
  } finally {
    setDesktopAdaptersForTesting(null);
  }
});

test('Tauri 2 config, capabilities, icons, and package.json uphold least privilege and preserve web scripts', () => {
  const root = process.cwd();
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as {
    scripts: Record<string, string>;
    dependencies: Record<string, string>;
  };

  for (const scriptName of ['dev', 'build', 'lint', 'test', 'tauri', 'tauri:dev', 'tauri:build']) {
    assert.ok(pkg.scripts[scriptName], `Missing script: ${scriptName}`);
  }
  assert.equal(pkg.dependencies['@tauri-apps/plugin-fs'], undefined);

  const tauriConf = JSON.parse(
    fs.readFileSync(path.join(root, 'src-tauri/tauri.conf.json'), 'utf8')
  ) as {
    productName: string;
    identifier: string;
    app: {
      windows: Array<{ label: string; useHttpsScheme?: boolean }>;
      security: { csp: string | null };
    };
    bundle: { targets: string[]; icon: string[] };
  };

  assert.equal(tauriConf.productName, 'Kadro Studio');
  assert.equal(tauriConf.app.windows.length, 1);
  assert.equal(tauriConf.app.windows[0].label, 'main');
  assert.equal(tauriConf.app.windows[0].useHttpsScheme, true);
  assert.ok(tauriConf.app.security.csp && tauriConf.app.security.csp.length > 0);
  assert.deepEqual(tauriConf.bundle.targets, ['nsis']);

  const cap = JSON.parse(
    fs.readFileSync(path.join(root, 'src-tauri/capabilities/default.json'), 'utf8')
  ) as {
    windows: string[];
    permissions: string[];
  };
  assert.deepEqual(cap.windows, ['main']);
  for (const perm of cap.permissions) {
    assert.ok(!perm.startsWith('fs:'), `Unexpected unrestricted fs permission: ${perm}`);
    assert.ok(!perm.startsWith('shell:'), `Unexpected shell permission: ${perm}`);
  }

  for (const iconRel of tauriConf.bundle.icon) {
    const iconPath = path.join(root, 'src-tauri', iconRel);
    assert.ok(fs.existsSync(iconPath), `Missing icon: ${iconRel}`);
    const header = fs.readFileSync(iconPath).subarray(0, 4);
    if (iconRel.endsWith('.png')) {
      assert.deepEqual([...header], [0x89, 0x50, 0x4e, 0x47], `Invalid PNG header: ${iconRel}`);
    } else if (iconRel.endsWith('.ico')) {
      assert.deepEqual([...header], [0x00, 0x00, 0x01, 0x00], `Invalid ICO header: ${iconRel}`);
    }
  }
});
