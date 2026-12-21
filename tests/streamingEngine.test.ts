import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { buildProjectPayload } from '../src/utils/desktopBridge';
import {
  buildIdleStreamStatus,
  deleteStreamCredentialIpc,
  getLiveStreamStatusIpc,
  getStreamCredentialSummaryIpc,
  maskStreamKey,
  redactStreamKey,
  saveStreamCredentialIpc,
  setStreamingAdaptersForTesting,
  startLiveStreamIpc,
  stopLiveStreamIpc,
  STREAM_PLATFORM_DEFAULTS,
  validateStreamConfig,
  validateStreamUrl,
  type StreamConfig,
  type StreamStatusSnapshot,
} from '../src/utils/streamingEngine';

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function findFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (!addr || typeof addr === 'string') {
        srv.close();
        reject(new Error('Could not bind ephemeral port'));
        return;
      }
      const port = addr.port;
      srv.close(() => resolve(port));
    });
  });
}

function delay(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

test('validateStreamUrl accepts rtmp/rtmps and blocks unsafe schemes, userinfo, metadata IP, and injection chars', () => {
  const yt = validateStreamUrl('rtmps://a.rtmps.youtube.com/live2/');
  assert.equal(yt.valid, true);
  assert.equal(yt.scheme, 'rtmps');
  assert.equal(yt.normalizedUrl, 'rtmps://a.rtmps.youtube.com/live2');

  const local = validateStreamUrl('rtmp://127.0.0.1:1935/live');
  assert.equal(local.valid, true);
  assert.equal(local.scheme, 'rtmp');
  assert.equal(local.host, '127.0.0.1');

  assert.equal(validateStreamUrl('').valid, false);
  assert.equal(validateStreamUrl('https://youtube.com/live').valid, false);
  assert.equal(validateStreamUrl('http://127.0.0.1:1935/live').valid, false);
  assert.equal(validateStreamUrl('file:///etc/passwd').valid, false);
  assert.equal(validateStreamUrl('rtmp://user:pass@example.com/live').valid, false);
  assert.equal(validateStreamUrl('rtmp://169.254.169.254/live').valid, false);
  assert.equal(validateStreamUrl('rtmp://example.com/live|evil').valid, false);
  assert.equal(validateStreamUrl('rtmp://example.com:99999/live').valid, false);
  assert.equal(validateStreamUrl('rtmp://example.com/live\ninjected').valid, false);
});

test('validateStreamConfig enforces required key/folder and warns on i3-6100U 1080p60 & plain rtmp YouTube', () => {
  const missingKey: StreamConfig = {
    platform: 'youtube',
    serverUrl: 'rtmp://a.rtmp.youtube.com/live2',
    width: 1920,
    height: 1080,
    fps: 60,
    videoBitrateKbps: 6000,
    audioBitrateKbps: 192,
    sampleRateHz: 48000,
    outputMode: 'stream_and_record',
  };
  const res = validateStreamConfig(missingKey, false);
  assert.equal(res.valid, false);
  assert.ok(res.errors.some((e) => e.includes('clave de transmisión')));
  assert.ok(res.errors.some((e) => e.includes('carpeta de destino')));
  assert.ok(res.warnings.some((w) => w.includes('1080p60')));
  assert.ok(res.warnings.some((w) => w.includes('rtmps://')));

  const valid = validateStreamConfig(
    {
      ...missingKey,
      serverUrl: STREAM_PLATFORM_DEFAULTS.youtube.defaultUrl,
      height: 720,
      width: 1280,
      fps: 30,
      videoBitrateKbps: 2500,
      recordingDir: '/tmp',
    },
    true
  );
  assert.equal(valid.valid, true);
});

test('maskStreamKey and redactStreamKey prevent raw and URL-encoded key exposure', () => {
  assert.equal(maskStreamKey(''), '');
  assert.equal(maskStreamKey('12345'), '••••••••');
  assert.equal(maskStreamKey('abcd-efgh-9876'), '••••••••9876');

  const rawKey = 'secr3t+key/abc=123';
  const encoded = encodeURIComponent(rawKey);
  const sampleLog = `Failed rtmps://a.rtmps.youtube.com/live2/${rawKey} (${encoded})`;
  const redacted = redactStreamKey(sampleLog, rawKey);
  assert.equal(redacted.includes(rawKey), false);
  assert.equal(redacted.includes(encoded), false);
  assert.ok(redacted.includes('[REDACTADO]'));
});

test('honest web mode never simulates live streaming or plaintext credential storage', async () => {
  setStreamingAdaptersForTesting({ isDesktopOverride: false });
  try {
    const idle = await getLiveStreamStatusIpc();
    assert.equal(idle.state, 'disconnected');
    assert.equal(idle.metrics.metricsOrigin, 'idle');

    const cred = await getStreamCredentialSummaryIpc('stream_youtube');
    assert.equal(cred.exists, false);
    assert.equal(cred.persistent, false);
    assert.equal(cred.backend, 'web_not_supported');

    await assert.rejects(
      () => saveStreamCredentialIpc('stream_youtube', 'abcd-efgh-1234'),
      /DPAPI/
    );
    await assert.rejects(
      () =>
        startLiveStreamIpc({
          platform: 'youtube',
          serverUrl: STREAM_PLATFORM_DEFAULTS.youtube.defaultUrl,
          streamKey: 'abcd-efgh-1234',
          width: 1280,
          height: 720,
          fps: 30,
          videoBitrateKbps: 2500,
          audioBitrateKbps: 192,
          sampleRateHz: 48000,
          outputMode: 'stream_only',
        }),
      /RTMP\/RTMPS/
    );
  } finally {
    setStreamingAdaptersForTesting(null);
  }
});

test('simulated Tauri IPC lifecycle protects credentials and handles reconnect/stop cleanly', async () => {
  const vault = new Map<string, string>();
  const calls: string[] = [];
  let currentStatus: StreamStatusSnapshot = buildIdleStreamStatus();

  setStreamingAdaptersForTesting({
    isDesktopOverride: true,
    invoke: async <T>(cmd: string, args?: Record<string, unknown>): Promise<T> => {
      calls.push(cmd);
      switch (cmd) {
        case 'save_stream_credential': {
          const { keyId, secretValue } = args as { keyId: string; secretValue: string };
          vault.set(keyId, secretValue);
          return {
            keyId,
            exists: true,
            masked: maskStreamKey(secretValue),
            backend: 'windows_dpapi',
            persistent: true,
          } as T;
        }
        case 'get_stream_credential_summary': {
          const { keyId } = args as { keyId: string };
          const val = vault.get(keyId);
          return {
            keyId,
            exists: Boolean(val),
            masked: val ? maskStreamKey(val) : '',
            backend: 'windows_dpapi',
            persistent: true,
          } as T;
        }
        case 'delete_stream_credential': {
          const { keyId } = args as { keyId: string };
          vault.delete(keyId);
          return undefined as T;
        }
        case 'start_live_stream': {
          currentStatus = {
            ...buildIdleStreamStatus(),
            state: 'connecting',
            platform: 'youtube',
            serverHostMasked: 'rtmps://a.rtmps.youtube.com/live2',
            activeEncoder: 'libx264',
            outputMode: 'stream_only',
          };
          return currentStatus as T;
        }
        case 'get_live_stream_status': {
          currentStatus = {
            ...currentStatus,
            state: 'reconnecting',
            metrics: { ...currentStatus.metrics, reconnectCount: 1 },
          };
          return currentStatus as T;
        }
        case 'stop_live_stream': {
          currentStatus = buildIdleStreamStatus();
          return currentStatus as T;
        }
        default:
          throw new Error(`Unexpected IPC command: ${cmd}`);
      }
    },
  });

  try {
    const saved = await saveStreamCredentialIpc('stream_youtube', 'super-secret-9988');
    assert.equal(saved.exists, true);
    assert.equal(saved.masked, '••••••••9988');
    assert.equal(JSON.stringify(saved).includes('super-secret-9988'), false);

    const summary = await getStreamCredentialSummaryIpc('stream_youtube');
    assert.equal(summary.masked, '••••••••9988');
    assert.equal(JSON.stringify(summary).includes('super-secret-9988'), false);

    const started = await startLiveStreamIpc({
      platform: 'youtube',
      serverUrl: 'rtmps://a.rtmps.youtube.com/live2',
      credentialId: 'stream_youtube',
      width: 1280,
      height: 720,
      fps: 30,
      videoBitrateKbps: 2500,
      audioBitrateKbps: 192,
      sampleRateHz: 48000,
      outputMode: 'stream_only',
    });
    assert.equal(started.state, 'connecting');

    const status = await getLiveStreamStatusIpc();
    assert.equal(status.state, 'reconnecting');
    assert.equal(status.metrics.reconnectCount, 1);

    const stopped = await stopLiveStreamIpc();
    assert.equal(stopped.state, 'disconnected');

    await deleteStreamCredentialIpc('stream_youtube');
    const afterDel = await getStreamCredentialSummaryIpc('stream_youtube');
    assert.equal(afterDel.exists, false);

    assert.ok(calls.includes('save_stream_credential'));
    assert.ok(calls.includes('stop_live_stream'));
  } finally {
    setStreamingAdaptersForTesting(null);
  }
});

test('Real local FFmpeg RTMP server receives live H.264/AAC stream and simultaneous tee MKV recording', async () => {
  const tmpDir = makeTempDir('kadro_stage5_rtmp_');
  const rxPath = path.join(tmpDir, 'received.flv');
  const recPath = path.join(tmpDir, 'simultaneous.mkv');
  const secretKey = 'LOCAL-TEST-KEY-5521';
  const port = await findFreePort();
  const url = `rtmp://127.0.0.1:${port}/live/${secretKey}`;

  // Real local RTMP receiver (loopback only — never contacts YouTube or any external host)
  const server = spawn(
    'ffmpeg',
    [
      '-hide_banner',
      '-loglevel',
      'error',
      '-listen',
      '1',
      '-f',
      'flv',
      '-i',
      url,
      '-c',
      'copy',
      '-f',
      'flv',
      rxPath,
    ],
    { stdio: ['ignore', 'ignore', 'pipe'] }
  );

  try {
    await delay(400);

    let progressOut = '';
    let stderrOut = '';
    await new Promise<void>((resolve, reject) => {
      const client = spawn(
        'ffmpeg',
        [
          '-hide_banner',
          '-loglevel',
          'warning',
          '-progress',
          'pipe:1',
          '-nostats',
          '-f',
          'lavfi',
          '-i',
          'testsrc=duration=2:size=640x360:rate=24',
          '-f',
          'lavfi',
          '-i',
          'sine=frequency=440:duration=2:sample_rate=48000',
          '-c:v',
          'libx264',
          '-flags',
          '+global_header',
          '-preset',
          'veryfast',
          '-tune',
          'zerolatency',
          '-sc_threshold',
          '0',
          '-r',
          '24',
          '-g',
          '48',
          '-keyint_min',
          '24',
          '-pix_fmt',
          'yuv420p',
          '-b:v',
          '1000k',
          '-maxrate',
          '1000k',
          '-bufsize',
          '2000k',
          '-c:a',
          'aac',
          '-b:a',
          '128k',
          '-ac',
          '2',
          '-ar',
          '48000',
          '-map',
          '0:v:0',
          '-map',
          '1:a:0',
          '-f',
          'tee',
          `[f=flv:onfail=abort]${url}|[f=matroska:onfail=ignore]${recPath}`,
        ],
        { stdio: ['ignore', 'pipe', 'pipe'] }
      );
      client.stdout.on('data', (d) => {
        progressOut += String(d);
      });
      client.stderr.on('data', (d) => {
        stderrOut += String(d);
      });
      client.on('error', reject);
      client.on('close', (code) => {
        if (code === 0) resolve();
        else reject(new Error(`FFmpeg client exited ${code}: ${redactStreamKey(stderrOut, secretKey)}`));
      });
    });

    await new Promise<void>((resolve) => {
      if (server.exitCode !== null || server.signalCode !== null) {
        resolve();
        return;
      }
      const timer = setTimeout(() => {
        server.kill('SIGTERM');
        resolve();
      }, 3000);
      server.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
    });

    // Verify real progress metrics emitted
    assert.match(progressOut, /frame=\d+/);
    assert.equal(redactStreamKey(stderrOut, secretKey).includes(secretKey), false);

    // Verify real RTMP received stream
    assert.ok(fs.existsSync(rxPath));
    assert.ok(fs.statSync(rxPath).size > 20_000, 'Expected real FLV bytes received over RTMP');
    const probeRx = JSON.parse(
      execFileSync(
        'ffprobe',
        ['-v', 'error', '-show_entries', 'stream=codec_name,width,height,sample_rate', '-of', 'json', rxPath],
        { encoding: 'utf8' }
      )
    ) as { streams: Array<{ codec_name: string; sample_rate?: string }> };
    assert.ok(probeRx.streams.some((s) => s.codec_name === 'h264'));
    assert.ok(probeRx.streams.some((s) => s.codec_name === 'aac' && s.sample_rate === '48000'));

    // Verify simultaneous single-encode MKV recording is valid and playable
    assert.ok(fs.existsSync(recPath));
    assert.ok(fs.statSync(recPath).size > 20_000, 'Expected valid simultaneous MKV bytes');
    const probeMkv = JSON.parse(
      execFileSync(
        'ffprobe',
        ['-v', 'error', '-show_entries', 'stream=codec_name,width,height,sample_rate', '-of', 'json', recPath],
        { encoding: 'utf8' }
      )
    ) as { streams: Array<{ codec_name: string; sample_rate?: string }> };
    assert.ok(probeMkv.streams.some((s) => s.codec_name === 'h264'));
    assert.ok(probeMkv.streams.some((s) => s.codec_name === 'aac' && s.sample_rate === '48000'));
  } finally {
    if (server.exitCode === null && server.signalCode === null) {
      server.kill('SIGKILL');
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Real FFmpeg connection failure returns error cleanly and never leaks secret key after redaction', async () => {
  const secretKey = 'SECRET-ERR-KEY-7741';
  const unusedPort = await findFreePort();
  const url = `rtmp://127.0.0.1:${unusedPort}/live/${secretKey}`;

  const errText = await new Promise<string>((resolve) => {
    let stderr = '';
    const client = spawn(
      'ffmpeg',
      [
        '-hide_banner',
        '-loglevel',
        'error',
        '-f',
        'lavfi',
        '-i',
        'testsrc=duration=0.3:size=320x180:rate=24',
        '-c:v',
        'libx264',
        '-preset',
        'veryfast',
        '-f',
        'flv',
        url,
      ],
      { stdio: ['ignore', 'ignore', 'pipe'] }
    );
    client.stderr.on('data', (d) => {
      stderr += String(d);
    });
    client.on('close', (code) => {
      assert.notEqual(code, 0, 'Expected non-zero exit when RTMP server is unreachable');
      resolve(stderr);
    });
  });

  const redacted = redactStreamKey(errText, secretKey);
  assert.equal(redacted.includes(secretKey), false);
});

test('Exported projects never contain stream keys and Tauri capabilities remain least-privilege', () => {
  const project = buildProjectPayload(
    {
      goal: 'tutorials',
      gpuVendor: 'intel',
      ramGb: 6,
      outputMode: 'streaming',
      uploadMbps: 10,
      sampleRateHz: 48000,
      asioMode: 'dual_interface',
      ecoMode: true,
      ecoResolution: '720p',
      minimalUiWhileRecording: false,
    },
    [{ id: 'sc-1', name: 'Principal', sources: [] }],
    {}
  );
  const json = JSON.stringify(project);
  assert.equal(json.includes('streamKey'), false);
  assert.equal(json.includes('secretValue'), false);

  const capPath = path.join(process.cwd(), 'src-tauri', 'capabilities', 'default.json');
  const caps = JSON.parse(fs.readFileSync(capPath, 'utf8')) as { permissions: string[] };
  assert.equal(caps.permissions.some((p) => p.startsWith('fs:')), false);
  assert.equal(caps.permissions.some((p) => p.startsWith('shell:')), false);
});
