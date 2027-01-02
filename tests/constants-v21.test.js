import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ASPECT_RATIOS,
  ASPECT_RATIO_MAP,
  DISTANCE_UNITS,
  GLOBE_THEMES,
  LIGHTING_MOODS,
  MONUMENT_OPTIONS,
  MONUMENT_NAMES,
  convertDistance,
  formatDistance,
} from '../src/core/constants.js';
import { validatePlan } from '../src/core/schema.js';
import { clonePreset } from '../src/core/presets.js';
import { resolveUpstreamOrigin } from '../api/_lib/guard.js';
import { ensureReadableOnDark, contrastRatio, parseHexRgb } from '../src/ui/colorContrast.js';

test('v2.1 aspect ratios, distance units, globe themes, and lighting moods are complete', () => {
  assert.deepEqual(ASPECT_RATIOS.map((a) => a.id), ['9:16', '4:5', '1:1', '16:9']);
  assert.equal(ASPECT_RATIO_MAP['16:9'].w, 1920);
  assert.equal(ASPECT_RATIO_MAP['16:9'].h, 1080);
  assert.deepEqual(DISTANCE_UNITS.map((u) => u.id), ['km', 'mi']);
  assert.deepEqual(GLOBE_THEMES.map((t) => t.id), ['midnight', 'vintage', 'minimal']);
  assert.deepEqual(LIGHTING_MOODS.map((m) => m.id), ['auto', 'day', 'golden', 'night']);
});

test('5 new global landmarks exist in MONUMENT_OPTIONS and MONUMENT_NAMES', () => {
  for (const id of ['eiffel_tower', 'colosseum', 'torii_gate', 'clock_tower', 'obelisk']) {
    assert.ok(MONUMENT_OPTIONS.some((m) => m.id === id), `Missing option for ${id}`);
    assert.ok(MONUMENT_NAMES[id], `Missing label for ${id}`);
  }
});

test('convertDistance and formatDistance convert km to mi accurately', () => {
  assert.equal(convertDistance(100, 'km'), 100);
  assert.ok(Math.abs(convertDistance(100, 'mi') - 62.1371) < 0.001);
  assert.equal(formatDistance(1000, 'km'), '1,000 km');
  assert.equal(formatDistance(1000, 'mi'), '621 mi');
});

test('resolveUpstreamOrigin allows HTTPS overrides and rejects HTTP, credentials, and malformed URLs', () => {
  const fb = 'https://nominatim.openstreetmap.org';
  assert.equal(resolveUpstreamOrigin('', fb), fb);
  assert.equal(resolveUpstreamOrigin('https://maps.example.org/custom/path', fb), 'https://maps.example.org');
  assert.equal(resolveUpstreamOrigin('http://insecure.example.org', fb), fb);
  assert.equal(resolveUpstreamOrigin('https://user:pass@example.org', fb), fb);
  assert.equal(resolveUpstreamOrigin('javascript:alert(1)', fb), fb);
  assert.equal(resolveUpstreamOrigin('not a url', fb), fb);
});

test('validatePlan enforces v2.1 defaults and sanitizes invalid enums and watermark length', () => {
  const base = clonePreset('starter');
  const p = validatePlan({
    ...base,
    aspectRatio: '21:9',
    distanceUnit: 'nm',
    globeTheme: 'neon',
    lightingMood: 'storm',
    showSafeZones: 'yes',
    outroWatermark: '  @creator\u0007handle_with_a_very_long_string_value_12345  ',
  });
  assert.equal(p.aspectRatio, '9:16');
  assert.equal(p.distanceUnit, 'km');
  assert.equal(p.globeTheme, 'midnight');
  assert.equal(p.lightingMood, 'auto');
  assert.equal(p.showSafeZones, false);
  assert.ok(p.outroWatermark.length <= 32);
  assert.ok(!p.outroWatermark.includes('\u0007'));
});

test('ensureReadableOnDark boosts dark hues to >= 4.5 contrast on dark card background', () => {
  const bg = parseHexRgb('#1d2436');
  const out = ensureReadableOnDark('#1e293b', '#1d2436', 4.5);
  const m = /^rgb\((\d+),\s*(\d+),\s*(\d+)\)$/.exec(out);
  const rgb = m ? [Number(m[1]), Number(m[2]), Number(m[3])] : parseHexRgb(out);
  assert.ok(rgb, `Expected valid color output, got ${out}`);
  assert.ok(contrastRatio(rgb, bg) >= 4.5);
});
