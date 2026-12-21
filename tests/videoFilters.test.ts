import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  applyFilterChainToBuffer,
  clearLutCaches,
  createFilterInstance,
  duplicateFilterInstance,
  ensureScratchBuffers,
  FilterBufferPool,
  hasActiveFilters,
  MAX_STORED_LUT_B64_CHARS,
  MAX_STORED_LUT_SIZE,
  MAX_SUPPORTED_CUBE_SIZE,
  moveFilterInstance,
  normalizeFilterChain,
  normalizeFilterChainWithReport,
  parseCubeLut,
  removeFilterInstance,
  resetFilterInstance,
  sourceCanAnimateTemporalFilters,
  toggleFilterEnabled,
  updateFilterParams,
  validateFilterParams,
  validateFilterParamsWithReport,
  validateStoredLutData,
  VIDEO_FILTER_LIST,
  VIDEO_FILTER_REGISTRY,
} from '../src/utils/videoFilters';
import {
  buildProjectPayload,
  validateProjectPayload,
} from '../src/utils/desktopBridge';
import type { EnvironmentOverrides, StudioScene } from '../src/types/studio';

function makeTestPattern(w: number, h: number): Uint8ClampedArray {
  const buf = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const i = (y * w + x) * 4;
      const isHotSpot = x >= w / 2 - 4 && x <= w / 2 + 4 && y >= h / 2 - 4 && y <= h / 2 + 4;
      buf[i] = isHotSpot ? 255 : (x * 4) % 256;
      buf[i + 1] = isHotSpot ? 255 : (y * 5) % 256;
      buf[i + 2] = isHotSpot ? 245 : ((x + y) * 3) % 256;
      buf[i + 3] = 255;
    }
  }
  return buf;
}

function bufferDiffSum(a: Uint8ClampedArray, b: Uint8ClampedArray): number {
  let sum = 0;
  for (let i = 0; i < a.length; i += 4) {
    sum += Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]);
  }
  return sum;
}

function makeIdentityCube(size: number, title = 'Test Cube'): string {
  const lines = [`TITLE "${title}"`, `LUT_3D_SIZE ${size}`];
  const d = size - 1;
  for (let b = 0; b < size; b += 1) {
    for (let g = 0; g < size; g += 1) {
      for (let r = 0; r < size; r += 1) {
        lines.push(`${(r / d).toFixed(4)} ${(g / d).toFixed(4)} ${(b / d).toFixed(4)}`);
      }
    }
  }
  return lines.join('\n');
}

function makeInvertedCube(size: number): string {
  const lines = ['TITLE "Invert Test"', `LUT_3D_SIZE ${size}`];
  const d = size - 1;
  for (let b = 0; b < size; b += 1) {
    for (let g = 0; g < size; g += 1) {
      for (let r = 0; r < size; r += 1) {
        lines.push(`${(1 - r / d).toFixed(4)} ${(1 - g / d).toFixed(4)} ${(1 - b / d).toFixed(4)}`);
      }
    }
  }
  return lines.join('\n');
}

test('videoFilters registry exposes all 8 OBS-style filters with real pixel processing', () => {
  const w = 64;
  const h = 48;
  assert.equal(VIDEO_FILTER_LIST.length, 8);

  for (const def of VIDEO_FILTER_LIST) {
    const orig = makeTestPattern(w, h);
    const work = orig.slice();
    const flt = createFilterInstance(def.type);

    // Ensure glitch hits an active burst bucket deterministically
    let stats = applyFilterChainToBuffer(work, w, h, [flt], null, 0).stats;
    if (def.type === 'glitch' && stats.appliedCount === 0) {
      for (let t = 0.1; t < 5 && stats.appliedCount === 0; t += 0.15) {
        work.set(orig);
        stats = applyFilterChainToBuffer(work, w, h, [flt], null, t).stats;
      }
    }

    assert.equal(stats.appliedCount, 1, `Expected filter ${def.type} to actually process pixels`);
    assert.deepEqual(stats.appliedTypes, [def.type]);
    assert.ok(bufferDiffSum(orig, work) > 0, `Expected filter ${def.type} to change image pixels`);
  }
});

test('videoFilters disabled filters allocate zero scratch buffers and perform zero processing', () => {
  const w = 48;
  const h = 36;
  const orig = makeTestPattern(w, h);
  const work = orig.slice();
  const chain = VIDEO_FILTER_LIST.map((def) =>
    createFilterInstance(def.type, { enabled: false })
  );

  assert.equal(hasActiveFilters(chain), false);
  const res = applyFilterChainToBuffer(work, w, h, chain, null, 1.25);
  assert.equal(res.scratch, null);
  assert.equal(res.stats.appliedCount, 0);
  assert.equal(res.stats.skippedCount, chain.length);
  assert.equal(bufferDiffSum(orig, work), 0);
});

test('videoFilters clamps extreme and invalid parameter values safely', () => {
  const clamped = validateFilterParams('gaussian_blur', {
    radius: 9999,
    intensity: -50,
  });
  assert.equal(clamped.radius, 24);
  assert.equal(clamped.intensity, 0);

  const nanSafe = validateFilterParams('chromatic_aberration', {
    separation: Number.NaN,
    offsetX: -500,
    offsetY: 500,
  });
  assert.equal(nanSafe.separation, 60);
  assert.equal(nanSafe.offsetX, -20);
  assert.equal(nanSafe.offsetY, 20);

  const badSelect = validateFilterParams('glow_bloom', {
    blend: 'invalid_mode',
    intensity: 999,
  });
  assert.equal(badSelect.blend, 'screen');
  assert.equal(badSelect.intensity, 200);

  // Executing filters with max extreme values never throws or breaks alpha channel
  const w = 48;
  const h = 36;
  const work = makeTestPattern(w, h);
  const chain = [
    createFilterInstance('gaussian_blur', { params: { radius: 24, intensity: 100 } }),
    createFilterInstance('glow_bloom', { params: { threshold: 0, intensity: 200, radius: 24, blend: 'add' } }),
    createFilterInstance('vhs', { params: { noise: 100, tracking: 100, distortion: 100, jitter: 100, wear: 100 } }),
    createFilterInstance('crt', { params: { scanlines: 100, curvature: 100, phosphorMask: 100, aberration: 100 } }),
    createFilterInstance('film_grain', { params: { intensity: 100, size: 4, distribution: 'uniform', temporal: 100 } }),
    createFilterInstance('chromatic_aberration', { params: { separation: 100, offsetX: 20, offsetY: -20 } }),
    createFilterInstance('glitch', { params: { shift: 100, blocks: 100, interference: 100, frequency: 100, intensity: 100 } }),
    createFilterInstance('lut_grading', { params: { preset: 'high_contrast_mono', intensity: 100 } }),
  ];
  const res = applyFilterChainToBuffer(work, w, h, chain, null, 0.5);
  assert.ok(res.stats.appliedCount >= 7);
  for (let i = 3; i < work.length; i += 4) {
    assert.equal(work[i], 255);
  }
});

test('videoFilters chain operations (add, duplicate, toggle, reorder, reset, remove) are deterministic', () => {
  const f1 = createFilterInstance('chromatic_aberration', { params: { separation: 100, offsetX: 6, offsetY: 0 } });
  const f2 = createFilterInstance('gaussian_blur', { params: { radius: 6, intensity: 100 } });

  let chain = [f1, f2];
  const w = 64;
  const h = 48;

  const outAB = makeTestPattern(w, h);
  applyFilterChainToBuffer(outAB, w, h, chain, null, 0);

  // Reorder to [f2, f1] and verify order changes resulting image
  chain = moveFilterInstance(chain, f2.id, -1);
  assert.deepEqual(
    chain.map((f) => f.id),
    [f2.id, f1.id]
  );
  const outBA = makeTestPattern(w, h);
  applyFilterChainToBuffer(outBA, w, h, chain, null, 0);
  assert.ok(bufferDiffSum(outAB, outBA) > 0, 'Filter order must change final output');

  // Duplicate
  chain = duplicateFilterInstance(chain, f1.id);
  assert.equal(chain.length, 3);
  assert.notEqual(chain[1].id, chain[2].id);

  // Toggle
  chain = toggleFilterEnabled(chain, f2.id);
  assert.equal(chain[0].enabled, false);

  // Update & Reset
  chain = updateFilterParams(chain, f1.id, { offsetX: 15 });
  assert.equal(chain[1].params.offsetX, 15);
  chain = resetFilterInstance(chain, f1.id);
  assert.equal(chain[1].params.offsetX, 4);

  // Remove
  chain = removeFilterInstance(chain, f1.id);
  assert.equal(chain.length, 2);
});

test('parseCubeLut validates 3D .cube files, downsamples > 17³, and executes custom grading', () => {
  clearLutCaches();

  const valid2 = parseCubeLut(makeIdentityCube(2, 'Identidad'), 'id.cube');
  assert.equal(valid2.size, 2);
  assert.equal(valid2.title, 'Identidad');

  // Identity LUT leaves image essentially unchanged
  const w = 32;
  const h = 24;
  const orig = makeTestPattern(w, h);
  const same = orig.slice();
  const idFilter = createFilterInstance('lut_grading', {
    params: {
      preset: 'custom',
      intensity: 100,
      lutName: valid2.title,
      lutSize: valid2.size,
      lutDataB64: valid2.dataB64,
    },
  });
  applyFilterChainToBuffer(same, w, h, [idFilter], null, 0);
  assert.ok(bufferDiffSum(orig, same) / (w * h) < 2);

  // Inverted LUT clearly flips RGB channels
  const invCube = parseCubeLut(makeInvertedCube(3), 'invert.cube');
  const inverted = orig.slice();
  const invFilter = createFilterInstance('lut_grading', {
    params: {
      preset: 'custom',
      intensity: 100,
      lutName: invCube.title,
      lutSize: invCube.size,
      lutDataB64: invCube.dataB64,
    },
  });
  applyFilterChainToBuffer(inverted, w, h, [invFilter], null, 0);
  assert.ok(bufferDiffSum(orig, inverted) / (w * h) > 150);

  // Downsample > 17³ cleanly
  const large = parseCubeLut(makeIdentityCube(19, 'Grande'), 'grande.cube');
  assert.equal(large.originalSize, 19);
  assert.equal(large.size, MAX_STORED_LUT_SIZE);

  // Reject malformed files
  assert.throws(() => parseCubeLut('', 'empty.cube'));
  assert.throws(() => parseCubeLut('LUT_1D_SIZE 4\n0 0 0', '1d.cube'));
  assert.throws(() => parseCubeLut('LUT_3D_SIZE 2\n0 0 0\n1 1 1', 'short.cube'));
  assert.throws(() => parseCubeLut('LUT_3D_SIZE 2\na b c', 'nan.cube'));
  clearLutCaches();
});

test('videoFilters persist cleanly in .kadro.json projects and remain backward compatible', () => {
  const lut = parseCubeLut(makeInvertedCube(2), 'cine.cube');
  const filters = [
    createFilterInstance('vhs', { enabled: false, params: { noise: 55, tracking: 20 } }),
    createFilterInstance('lut_grading', {
      enabled: true,
      params: {
        preset: 'custom',
        intensity: 85,
        lutName: lut.title,
        lutSize: lut.size,
        lutDataB64: lut.dataB64,
      },
    }),
  ];

  const overrides: EnvironmentOverrides = {
    goal: 'tutorials',
    gpuVendor: 'intel',
    ramGb: 6,
    outputMode: 'local_recording',
    uploadMbps: 10,
    sampleRateHz: 48000,
    asioMode: 'shared_asio',
    ecoMode: true,
    ecoResolution: '720p',
    minimalUiWhileRecording: true,
  };

  const scenes: StudioScene[] = [
    {
      id: 'scene-1',
      name: 'Principal',
      sources: [
        {
          id: 'cam-1',
          name: 'Cámara',
          kind: 'camera',
          visible: true,
          locked: false,
          x: 0,
          y: 0,
          w: 1,
          h: 1,
          opacity: 1,
          borderRadius: 0,
          filters,
        },
        {
          id: 'screen-legacy',
          name: 'Pantalla antigua',
          kind: 'screen',
          visible: true,
          locked: false,
          x: 0,
          y: 0,
          w: 1,
          h: 1,
          opacity: 1,
          borderRadius: 0,
          // no filters property (legacy project compatibility)
        },
      ],
    },
  ];

  const payload = buildProjectPayload(overrides, scenes, {});
  const loaded = validateProjectPayload(JSON.stringify(payload));
  const camFilters = normalizeFilterChain(loaded.scenes[0].sources[0].filters);
  const legacyFilters = normalizeFilterChain(loaded.scenes[0].sources[1].filters);

  assert.equal(camFilters.length, 2);
  assert.equal(camFilters[0].type, 'vhs');
  assert.equal(camFilters[0].enabled, false);
  assert.equal(camFilters[0].params.noise, 55);
  assert.equal(camFilters[1].type, 'lut_grading');
  assert.equal(camFilters[1].params.preset, 'custom');
  assert.equal(camFilters[1].params.lutDataB64, lut.dataB64);
  assert.deepEqual(legacyFilters, []);

  // Corrupt filter entries are dropped safely without crashing
  const recovered = normalizeFilterChain([
    null,
    { type: 'unknown_filter' },
    { id: 'dup', type: 'film_grain', enabled: true, params: { intensity: 999 } },
    { id: 'dup', type: 'crt', enabled: false },
  ]);
  assert.equal(recovered.length, 2);
  assert.notEqual(recovered[0].id, recovered[1].id);
  assert.equal(recovered[0].params.intensity, 100);
  assert.equal(recovered[1].enabled, false);
});

test('videoFilters scratch buffer reuse keeps zero reallocations across frames', () => {
  const w = 320;
  const h = 180;
  const frame = makeTestPattern(w, h);
  const chain = [
    createFilterInstance('gaussian_blur', { params: { radius: 4, intensity: 80 } }),
    createFilterInstance('glow_bloom', { params: { threshold: 70, intensity: 60, radius: 6 } }),
    createFilterInstance('film_grain', { params: { intensity: 20, size: 1, temporal: 50 } }),
    createFilterInstance('lut_grading', { params: { preset: 'cinematic_teal_orange', intensity: 70 } }),
  ];

  const first = ensureScratchBuffers(null, w, h);
  const second = ensureScratchBuffers(first, w, h);
  assert.equal(first, second, 'Scratch buffers must be reused for identical dimensions');

  let scratch = first;
  const t0 = performance.now();
  const iterations = 10;
  for (let i = 0; i < iterations; i += 1) {
    const res = applyFilterChainToBuffer(frame, w, h, chain, scratch, i * 0.05);
    assert.equal(res.scratch, first, 'Pipeline must not reallocate scratch buffers per frame');
    scratch = res.scratch!;
  }
  const avgMs = (performance.now() - t0) / iterations;
  assert.ok(avgMs < 250, `Expected reasonable software processing speed, got ${avgMs.toFixed(1)} ms`);
});

test('LUT validation accepts valid sizes, compacts 33³, rejects 65³, and reports invalid/corrupt/truncated data', () => {
  clearLutCaches();

  // Valid sizes 2³, 5³, 17³ are preserved untouched
  for (const sz of [2, 5, 17]) {
    const parsed = parseCubeLut(makeIdentityCube(sz, `LUT-${sz}`), `lut${sz}.cube`);
    assert.equal(parsed.size, sz);
    assert.equal(parsed.originalSize, sz);
    const check = validateStoredLutData(parsed.size, parsed.dataB64);
    assert.equal(check.ok, true);
    if (check.ok) {
      assert.equal(check.data.length, sz * sz * sz * 3);
    }
    const rep = validateFilterParamsWithReport('lut_grading', {
      preset: 'custom',
      intensity: 80,
      lutName: parsed.title,
      lutSize: parsed.size,
      lutDataB64: parsed.dataB64,
    });
    assert.equal(rep.warnings.length, 0);
    assert.equal(rep.params.preset, 'custom');
    assert.equal(rep.params.lutName, parsed.title);
    assert.equal(rep.params.lutSize, sz);
    assert.equal(rep.params.lutDataB64, parsed.dataB64);
  }

  // 33³ fits under 6 MB cap and compacts cleanly to 17³
  assert.equal(MAX_SUPPORTED_CUBE_SIZE, 33);
  const cube33 = parseCubeLut(makeIdentityCube(33, 'Cine33'), 'cine33.cube');
  assert.equal(cube33.originalSize, 33);
  assert.equal(cube33.size, MAX_STORED_LUT_SIZE);
  assert.ok(cube33.dataB64.length <= MAX_STORED_LUT_B64_CHARS);

  // 65³ is coherently rejected with clear message mentioning 33 / 6 MB
  assert.throws(
    () => parseCubeLut('TITLE "TooBig"\nLUT_3D_SIZE 65\n0 0 0\n', 'big65.cube'),
    /33|6 MB/
  );

  // Reference valid 2³ payload for corruption tests
  const valid2 = parseCubeLut(makeInvertedCube(2), 'Valid2');
  const invalidCases: Array<{ label: string; params: Record<string, string | number> }> = [
    {
      label: 'truncated base64',
      params: {
        preset: 'custom',
        lutName: 'Truncada',
        lutSize: valid2.size,
        lutDataB64: valid2.dataB64.slice(0, -8),
      },
    },
    {
      label: 'size mismatch (2³ bytes declared as 3³)',
      params: {
        preset: 'custom',
        lutName: 'Inconsistente',
        lutSize: 3,
        lutDataB64: valid2.dataB64,
      },
    },
    {
      label: 'corrupted non-base64 chars',
      params: {
        preset: 'custom',
        lutName: 'Corrupta',
        lutSize: 2,
        lutDataB64: '@@@@!!!!****===='.repeat(2),
      },
    },
    {
      label: 'non-integer lutSize',
      params: {
        preset: 'custom',
        lutName: 'Decimal',
        lutSize: 2.5,
        lutDataB64: valid2.dataB64,
      },
    },
    {
      label: 'uncompacted lutSize > 17',
      params: {
        preset: 'custom',
        lutName: 'SinCompactar',
        lutSize: 18,
        lutDataB64: valid2.dataB64,
      },
    },
    {
      label: 'oversized lutDataB64',
      params: {
        preset: 'custom',
        lutName: 'Enorme',
        lutSize: 17,
        lutDataB64: 'A'.repeat(MAX_STORED_LUT_B64_CHARS + 4),
      },
    },
    {
      label: 'custom preset with empty data',
      params: {
        preset: 'custom',
        lutName: 'Vacia',
        lutSize: 0,
        lutDataB64: '',
      },
    },
  ];

  for (const tc of invalidCases) {
    clearLutCaches();
    const report = normalizeFilterChainWithReport([
      {
        id: 'flt-bad',
        type: 'lut_grading',
        name: 'LUT test',
        enabled: true,
        params: tc.params,
      },
    ]);
    assert.equal(report.filters.length, 1, tc.label);
    const p = report.filters[0].params;
    assert.equal(p.preset, 'none', `${tc.label}: preset must reset to none`);
    assert.equal(p.lutName, '', `${tc.label}: lutName must be cleared`);
    assert.equal(p.lutSize, 0, `${tc.label}: lutSize must be cleared`);
    assert.equal(p.lutDataB64, '', `${tc.label}: lutDataB64 must be cleared`);
    assert.equal(report.warnings.length, 1, `${tc.label}: must emit a user-facing warning`);
    assert.ok(
      report.warnings[0].includes(String(tc.params.lutName)),
      `${tc.label}: warning must reference LUT name`
    );
  }

  // Built-in preset with no custom metadata produces zero warnings
  const cleanReport = normalizeFilterChainWithReport([
    {
      id: 'flt-ok',
      type: 'lut_grading',
      enabled: true,
      params: { preset: 'cinematic_teal_orange', intensity: 70 },
    },
  ]);
  assert.equal(cleanReport.warnings.length, 0);
  assert.equal(cleanReport.filters[0].params.preset, 'cinematic_teal_orange');
  assert.equal(cleanReport.filters[0].params.lutName, '');

  // Legacy source without filters property stays compatible and silent
  assert.deepEqual(normalizeFilterChainWithReport(undefined), { filters: [], warnings: [] });

  // Gaussian Blur metadata matches actual 2-pass implementation
  assert.match(VIDEO_FILTER_REGISTRY.gaussian_blur.description, /2 pasadas/);

  clearLutCaches();
});

test('glitch frequency maps to coherent activation probability without artificial floor', () => {
  const w = 32;
  const h = 24;
  const base = makeTestPattern(w, h);
  const work = base.slice();
  const scratch = ensureScratchBuffers(null, w, h);
  const samples = 600;

  const measureHitRate = (freqPct: number): number => {
    const flt = createFilterInstance('glitch', {
      params: { shift: 60, blocks: 40, interference: 30, frequency: freqPct, intensity: 75 },
    });
    const f = freqPct / 100;
    const rate = 2 + f * 10;
    let hits = 0;
    for (let bucket = 0; bucket < samples; bucket += 1) {
      const timeSec = (bucket + 0.5) / rate;
      work.set(base);
      const res = applyFilterChainToBuffer(work, w, h, [flt], scratch, timeSec);
      if (res.stats.appliedCount === 1) hits += 1;
    }
    return hits / samples;
  };

  assert.equal(measureHitRate(0), 0, '0% frequency must never activate');
  assert.equal(measureHitRate(100), 1, '100% frequency must always activate');

  const p10 = measureHitRate(10);
  const p25 = measureHitRate(25);
  const p45 = measureHitRate(45);
  const p75 = measureHitRate(75);

  assert.ok(p10 >= 0.05 && p10 <= 0.16, `10% frequency expected ~0.10, got ${p10.toFixed(3)}`);
  assert.ok(p25 >= 0.18 && p25 <= 0.32, `25% frequency expected ~0.25, got ${p25.toFixed(3)}`);
  assert.ok(p45 >= 0.38 && p45 <= 0.52, `45% frequency expected ~0.45, got ${p45.toFixed(3)}`);
  assert.ok(p75 >= 0.68 && p75 <= 0.82, `75% frequency expected ~0.75, got ${p75.toFixed(3)}`);
});

test('image temporal filter gating requires loaded image and FilterBufferPool prunes/disposes cleanly', () => {
  // Unloaded image must NOT start an extra rAF loop
  assert.equal(sourceCanAnimateTemporalFilters('image', false, false, false), false);
  assert.equal(sourceCanAnimateTemporalFilters('image', false, false, true), true);
  assert.equal(sourceCanAnimateTemporalFilters('screen', false, false, false), false);
  assert.equal(sourceCanAnimateTemporalFilters('screen', true, false, false), true);
  assert.equal(sourceCanAnimateTemporalFilters('camera', false, false, false), false);
  assert.equal(sourceCanAnimateTemporalFilters('camera', false, true, false), true);
  assert.equal(sourceCanAnimateTemporalFilters('text', true, true, true), false);
  assert.equal(sourceCanAnimateTemporalFilters('color', true, true, true), false);

  // Verify FilterBufferPool prune() and dispose() release canvas dimensions and entries
  const prevDoc = (globalThis as { document?: unknown }).document;
  const createdCanvases: Array<{ width: number; height: number }> = [];
  (globalThis as { document?: unknown }).document = {
    createElement: () => {
      const c = {
        width: 0,
        height: 0,
        getContext: () => ({}),
      };
      createdCanvases.push(c);
      return c;
    },
  };
  try {
    const pool = new FilterBufferPool();
    pool.getEntry('img-a', 160, 90);
    pool.getEntry('img-b', 160, 90);
    assert.equal(pool.activeCount, 2);

    pool.prune(new Set(['img-b']));
    assert.equal(pool.activeCount, 1);
    assert.equal(createdCanvases[0].width, 0);
    assert.equal(createdCanvases[0].height, 0);
    assert.equal(createdCanvases[1].width, 160);

    pool.dispose();
    assert.equal(pool.activeCount, 0);
    assert.equal(createdCanvases[1].width, 0);
    assert.equal(createdCanvases[1].height, 0);
  } finally {
    (globalThis as { document?: unknown }).document = prevDoc;
  }
});
