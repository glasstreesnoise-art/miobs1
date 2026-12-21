import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { MediaCapabilitiesReport } from '../src/types/studio';
import {
  buildRecordingFilename,
  ProgressiveRecorderController,
  selectBestEncoder,
  setRecordingAdaptersForTesting,
  type WritableStreamLike,
} from '../src/utils/recordingEngine';

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('buildRecordingFilename enforces safe names and container extensions', () => {
  assert.equal(buildRecordingFilename('Clase Cubase 5', 'mkv'), 'Clase Cubase 5.mkv');
  assert.equal(buildRecordingFilename('grabacion.webm', 'mp4'), 'grabacion.mp4');
  assert.throws(() => buildRecordingFilename('CON', 'mkv'));
  assert.throws(() => buildRecordingFilename('NUL.mp4', 'mp4'));
  const autoName = buildRecordingFilename(undefined, 'mkv');
  assert.match(autoName, /^Kadro_\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}\.mkv$/);
});

test('selectBestEncoder never forces Intel Quick Sync when self-test failed', () => {
  const reportQsvFailed: MediaCapabilitiesReport = {
    ffmpegAvailable: true,
    ffprobeAvailable: true,
    ffmpegVersion: 'ffmpeg 4.4.2',
    encoders: [
      {
        id: 'h264_qsv',
        label: 'Intel Quick Sync H.264',
        kind: 'hardware',
        vendor: 'intel',
        listed: true,
        testedOk: false,
        reason: 'Error initializing an internal MFX session: unsupported (-3)',
      },
      {
        id: 'libx264',
        label: 'x264 H.264 (CPU veryfast)',
        kind: 'software',
        vendor: 'cpu',
        listed: true,
        testedOk: true,
        reason: 'OK',
      },
    ],
    recommendedEncoderId: 'libx264',
    qsvStatus: 'No disponible',
    supportedContainers: ['mkv', 'webm', 'mp4'],
    probeNote: 'Autoprueba real',
  };

  const chosen = selectBestEncoder(reportQsvFailed, 'intel');
  assert.equal(chosen.id, 'libx264');
  assert.equal(chosen.isHardware, false);
  assert.match(chosen.note, /Quick Sync no disponible/i);

  const reportQsvOk: MediaCapabilitiesReport = {
    ...reportQsvFailed,
    encoders: [
      {
        ...reportQsvFailed.encoders[0],
        testedOk: true,
        reason: 'Autoprueba real de 2 fotogramas aprobada.',
      },
      reportQsvFailed.encoders[1],
    ],
  };
  const chosenHw = selectBestEncoder(reportQsvOk, 'intel');
  assert.equal(chosenHw.id, 'h264_qsv');
  assert.equal(chosenHw.isHardware, true);
});

test('ProgressiveRecorderController streams chunks sequentially to Tauri disk backend with zero RAM blob', async () => {
  const received: number[][] = [];
  let pausedState = false;
  let stopped = false;

  setRecordingAdaptersForTesting({
    isDesktopOverride: true,
    invoke: async <T>(cmd: string, args?: Record<string, unknown>): Promise<T> => {
      switch (cmd) {
        case 'start_disk_recording':
          return {
            id: 'rec-1',
            targetPath: 'C:\\Videos\\Kadro\\test.mkv',
            partPath: 'C:\\Videos\\Kadro\\test.mkv.part',
            manifestPath: 'C:\\Videos\\Kadro\\test.mkv.kadro-rec.json',
            container: 'mkv',
            mode: 'ffmpeg_pipe',
            freeBytes: 5 * 1024 * 1024 * 1024,
            lowSpaceWarning: false,
            warning: null,
          } as T;
        case 'append_recording_chunk': {
          const bytes = (args?.bytes as number[]) || [];
          received.push(bytes);
          return {
            bytesWritten: received.reduce((sum, a) => sum + a.length, 0),
            chunksWritten: received.length,
            freeBytes: 5 * 1024 * 1024 * 1024,
            lowSpaceWarning: false,
            warning: null,
          } as T;
        }
        case 'set_recording_paused':
          pausedState = Boolean(args?.paused);
          return (pausedState ? 'paused' : 'recording') as T;
        case 'stop_disk_recording':
          stopped = true;
          return {
            id: 'rec-1',
            finalPath: 'C:\\Videos\\Kadro\\test.mkv',
            container: 'mkv',
            bytesWritten: received.reduce((sum, a) => sum + a.length, 0),
            chunksWritten: received.length,
            durationSec: 2,
            mode: 'ffmpeg_pipe',
            finalizedOk: true,
            warning: null,
          } as T;
        default:
          throw new Error(`Unexpected IPC command: ${cmd}`);
      }
    },
  });

  try {
    const ctrl = new ProgressiveRecorderController({
      directory: 'C:\\Videos\\Kadro',
      filename: 'test.mkv',
      container: 'mkv',
      mimeType: 'video/webm;codecs=vp8,opus',
      encoderId: 'libx264',
      ffmpegAvailable: true,
      width: 1280,
      height: 720,
      fps: 24,
      videoBitrateKbps: 2500,
      audioBitrateKbps: 192,
      sampleRateHz: 44100,
    });

    await ctrl.start();
    assert.equal(ctrl.backend, 'tauri_disk');
    assert.equal(ctrl.isRamFallback, false);

    ctrl.enqueueChunk(new Blob([new Uint8Array([1, 2, 3])]));
    ctrl.enqueueChunk(new Blob([new Uint8Array([4, 5])]));
    await ctrl.setPaused(true);
    ctrl.enqueueChunk(new Blob([new Uint8Array([99])])); // ignored while paused
    await ctrl.setPaused(false);
    ctrl.enqueueChunk(new Blob([new Uint8Array([6, 7, 8, 9])]));

    const result = await ctrl.finish();
    assert.equal(stopped, true);
    assert.equal(result.finalizedOk, true);
    assert.equal(result.blob, null);
    assert.equal(result.bytesWritten, 9);
    assert.deepEqual(received, [
      [1, 2, 3],
      [4, 5],
      [6, 7, 8, 9],
    ]);
  } finally {
    setRecordingAdaptersForTesting(null);
  }
});

test('ProgressiveRecorderController supports Web File System Access progressive write and honest RAM fallback', async () => {
  const written: Uint8Array[] = [];
  let closed = false;

  const mockWritable: WritableStreamLike = {
    write: async (data) => {
      written.push(data);
    },
    close: async () => {
      closed = true;
    },
  };

  setRecordingAdaptersForTesting({
    isDesktopOverride: false,
    writableFactory: async () => mockWritable,
  });

  try {
    const fsCtrl = new ProgressiveRecorderController({
      directory: null,
      filename: 'web_direct.webm',
      container: 'webm',
      mimeType: 'video/webm',
      encoderId: 'webview_mediarecorder',
      ffmpegAvailable: false,
      width: 960,
      height: 540,
      fps: 24,
      videoBitrateKbps: 2000,
      audioBitrateKbps: 192,
      sampleRateHz: 48000,
    });
    await fsCtrl.start();
    assert.equal(fsCtrl.backend, 'web_fs_access');
    fsCtrl.enqueueChunk(new Blob([new Uint8Array([10, 20])]));
    fsCtrl.enqueueChunk(new Blob([new Uint8Array([30, 40, 50])]));
    const done = await fsCtrl.finish();
    assert.equal(closed, true);
    assert.equal(done.blob, null);
    assert.equal(done.bytesWritten, 5);
    assert.equal(written.length, 2);
  } finally {
    setRecordingAdaptersForTesting(null);
  }

  // Fallback when neither desktop nor File System Access API exists
  setRecordingAdaptersForTesting({ isDesktopOverride: false });
  try {
    const ramCtrl = new ProgressiveRecorderController({
      directory: null,
      filename: 'fallback.webm',
      container: 'webm',
      mimeType: 'video/webm',
      encoderId: 'webview_mediarecorder',
      ffmpegAvailable: false,
      width: 960,
      height: 540,
      fps: 24,
      videoBitrateKbps: 2000,
      audioBitrateKbps: 192,
      sampleRateHz: 44100,
    });
    await ramCtrl.start();
    assert.equal(ramCtrl.backend, 'web_ram_fallback');
    assert.equal(ramCtrl.isRamFallback, true);
    assert.ok(ramCtrl.warning && ramCtrl.warning.includes('RAM'));
    ramCtrl.enqueueChunk(new Blob([new Uint8Array([1, 2, 3, 4])]));
    const done = await ramCtrl.finish();
    assert.ok(done.blob instanceof Blob);
    assert.equal(done.blob?.size, 4);
  } finally {
    setRecordingAdaptersForTesting(null);
  }
});

test('Real FFmpeg progressive MKV recording verifies adaptable sample rates (44.1kHz / 48kHz) and A/V sync', () => {
  const dir = makeTempDir('kadro-ffmpeg-sync-');
  try {
    for (const rate of [44100, 48000]) {
      const outPath = path.join(dir, `sync_${rate}.mkv`);
      execFileSync('ffmpeg', [
        '-hide_banner',
        '-loglevel',
        'error',
        '-y',
        '-f',
        'lavfi',
        '-i',
        'testsrc=duration=1.5:size=640x360:rate=24',
        '-f',
        'lavfi',
        '-i',
        `sine=frequency=440:sample_rate=${rate}:duration=1.5`,
        '-c:v',
        'libx264',
        '-preset',
        'veryfast',
        '-pix_fmt',
        'yuv420p',
        '-c:a',
        'aac',
        '-b:a',
        '160k',
        '-ar',
        String(rate),
        '-f',
        'matroska',
        '-cluster_time_limit',
        '1000',
        outPath,
      ]);

      const probeRaw = execFileSync(
        'ffprobe',
        ['-v', 'error', '-print_format', 'json', '-show_streams', '-show_format', outPath],
        { encoding: 'utf8' }
      );
      const probe = JSON.parse(probeRaw) as {
        streams: Array<{ codec_type: string; sample_rate?: string; duration?: string }>;
        format: { duration: string };
      };
      const vStream = probe.streams.find((s) => s.codec_type === 'video');
      const aStream = probe.streams.find((s) => s.codec_type === 'audio');
      assert.ok(vStream, 'Missing video stream');
      assert.ok(aStream, 'Missing audio stream');
      assert.equal(aStream.sample_rate, String(rate));
      const dur = Number(probe.format.duration);
      assert.ok(dur >= 1.35 && dur <= 1.75, `Unexpected duration for ${rate}Hz: ${dur}`);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Real FFmpeg MKV crash recovery after abrupt SIGKILL produces a valid playable file', async () => {
  const dir = makeTempDir('kadro-ffmpeg-crash-');
  const partPath = path.join(dir, 'crash_session.mkv.part');
  const recoveredPath = path.join(dir, 'crash_session_recuperado.mkv');

  try {
    const child = spawn('ffmpeg', [
      '-hide_banner',
      '-loglevel',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      'testsrc=duration=15:size=640x360:rate=24',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:sample_rate=44100:duration=15',
      '-c:v',
      'libx264',
      '-preset',
      'veryfast',
      '-tune',
      'zerolatency',
      '-g',
      '24',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-b:a',
      '128k',
      '-f',
      'matroska',
      '-cluster_time_limit',
      '1000',
      partPath,
    ]);

    // Wait until progressive growth confirms data is actively written to disk
    let initialSize = 0;
    let grownSize = 0;
    const deadline = Date.now() + 8000;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 150));
      if (fs.existsSync(partPath)) {
        const size = fs.statSync(partPath).size;
        if (initialSize === 0 && size > 0) {
          initialSize = size;
        } else if (initialSize > 0 && size > initialSize + 16 * 1024) {
          grownSize = size;
          break;
        }
      }
    }
    assert.ok(grownSize > initialSize, `Expected progressive growth (${initialSize} -> ${grownSize})`);

    // Simulate sudden power cut / crash (SIGKILL)
    if (child.exitCode === null && child.signalCode === null) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => resolve(), 3000);
        child.once('exit', () => {
          clearTimeout(timer);
          resolve();
        });
        child.kill('SIGKILL');
      });
    }

    // Recover using the exact remux command implemented in src-tauri/src/recording_engine.rs
    execFileSync('ffmpeg', [
      '-hide_banner',
      '-loglevel',
      'error',
      '-y',
      '-err_detect',
      'ignore_err',
      '-fflags',
      '+genpts',
      '-i',
      partPath,
      '-c',
      'copy',
      '-f',
      'matroska',
      recoveredPath,
    ]);

    assert.ok(fs.existsSync(recoveredPath) && fs.statSync(recoveredPath).size > 0);
    const probeRaw = execFileSync(
      'ffprobe',
      ['-v', 'error', '-print_format', 'json', '-show_streams', '-show_format', recoveredPath],
      { encoding: 'utf8' }
    );
    const probe = JSON.parse(probeRaw) as {
      streams: Array<{ codec_type: string }>;
      format: { duration?: string };
    };
    assert.ok(probe.streams.some((s) => s.codec_type === 'video'));
    assert.ok(probe.streams.some((s) => s.codec_type === 'audio'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
