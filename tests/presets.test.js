import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  CURRENT_SCHEMA_VERSION,
  LIMITS,
  MONUMENT_NAMES,
  MONUMENT_OPTIONS,
  TRIP_PALETTE,
  TRIP_PALETTE_NAMES,
} from '../src/core/constants.js';
import { PRESETS, clonePreset } from '../src/core/presets.js';
import { cleanMonument, validatePlan } from '../src/core/schema.js';

const EXPECTED_V2_FIELDS = [
  'version',
  'eyebrow',
  'title',
  'year',
  'durationSec',
  'useRoadRoutes',
  'showMonuments',
  'vehicleScale',
  'lineThickness',
  'lineStyleMode',
  'cometTail',
  'fanOutCorridors',
  'arrivalShockwaves',
  'showRouteBreadcrumb',
  'showModeLegend',
  'outroReplayWave',
  'ambientMood',
  'trips',
];

const FORBIDDEN_REGIONAL_MONUMENTS = new Set([
  'india_gate',
  'gateway_of_india',
  'bibi_ka_maqbara',
  'vidhana_soudha',
  'bitexco_tower',
  'one_pillar_pagoda',
  'shaniwar_wada',
  'charminar',
  'meenakshi',
]);

describe('presets: v2 schema conformance', () => {
  it('defines the 3 expected presets at CURRENT_SCHEMA_VERSION (2) with explicit v2 fields', () => {
    assert.equal(CURRENT_SCHEMA_VERSION, 2);
    assert.deepEqual(
      PRESETS.map((p) => p.id),
      ['europe-japan', 'india-highlights', 'starter'],
    );

    for (const preset of PRESETS) {
      assert.equal(preset.plan.version, CURRENT_SCHEMA_VERSION, `${preset.id} version mismatch`);
      for (const field of EXPECTED_V2_FIELDS) {
        assert.equal(
          Object.prototype.hasOwnProperty.call(preset.plan, field),
          true,
          `${preset.id} missing explicit v2 field "${field}"`,
        );
      }
    }
  });

  it('validates all 3 presets losslessly via validatePlan()', () => {
    for (const preset of PRESETS) {
      const raw = clonePreset(preset.id);
      const validated = validatePlan(raw);

      for (const field of EXPECTED_V2_FIELDS) {
        if (field === 'trips') continue;
        assert.strictEqual(
          validated[field],
          raw[field],
          `${preset.id}.${field} changed during validatePlan()`,
        );
      }

      assert.equal(validated.trips.length, raw.trips.length);
      for (let ti = 0; ti < raw.trips.length; ti++) {
        const rawTrip = raw.trips[ti];
        const valTrip = validated.trips[ti];
        assert.equal(valTrip.id, rawTrip.id);
        assert.equal(valTrip.name, rawTrip.name);
        assert.equal(valTrip.monthIdx, rawTrip.monthIdx);
        assert.equal(valTrip.color, rawTrip.color);
        assert.equal(valTrip.lineStyle, rawTrip.lineStyle ?? '');
        assert.equal(valTrip.stops.length, rawTrip.stops.length);

        for (let si = 0; si < rawTrip.stops.length; si++) {
          const rawStop = rawTrip.stops[si];
          const valStop = valTrip.stops[si];
          assert.equal(valStop.id, rawStop.id);
          assert.equal(valStop.label, rawStop.label);
          assert.equal(valStop.lat, rawStop.lat);
          assert.equal(valStop.lon, rawStop.lon);
          assert.equal(valStop.country, rawStop.country);
          assert.equal(valStop.monument, rawStop.monument);
          assert.equal(valStop.mode, rawStop.mode);
          assert.equal(valStop.routePts, null);
          assert.equal(valStop.distanceKm, null);
        }
      }

      // Re-validation must be idempotent
      assert.deepEqual(validatePlan(validated), validated);
    }
  });

  it('clonePreset returns an isolated deep copy and falls back to europe-japan for unknown IDs', () => {
    const copy = clonePreset('starter');
    copy.title = 'Mutated';
    copy.trips[0].stops[0].label = 'Changed';
    assert.equal(PRESETS.find((p) => p.id === 'starter').plan.title, 'My 2026');
    assert.equal(PRESETS.find((p) => p.id === 'starter').plan.trips[0].stops[0].label, 'New York');

    const fallback = clonePreset('does-not-exist');
    assert.deepEqual(fallback, PRESETS[0].plan);
  });
});

describe('presets: TRIP_PALETTE integrity', () => {
  it('has 12 unique valid #RRGGBB colors matching LIMITS.MAX_TRIPS with non-empty names', () => {
    assert.equal(TRIP_PALETTE.length, 12);
    assert.equal(TRIP_PALETTE.length, LIMITS.MAX_TRIPS);

    const seen = new Set();
    for (const color of TRIP_PALETTE) {
      assert.match(color, /^#[0-9A-F]{6}$/, `invalid hex color: ${color}`);
      assert.equal(seen.has(color), false, `duplicate palette color: ${color}`);
      seen.add(color);

      const label = TRIP_PALETTE_NAMES[color];
      assert.equal(typeof label, 'string', `missing TRIP_PALETTE_NAMES entry for ${color}`);
      assert.ok(label.trim().length > 0, `empty TRIP_PALETTE_NAMES entry for ${color}`);
    }

    assert.equal(Object.keys(TRIP_PALETTE_NAMES).length, TRIP_PALETTE.length);
  });
});

describe('presets: monuments consistency and regional accuracy', () => {
  it('includes mahalaxmi in MONUMENT_OPTIONS and MONUMENT_NAMES and preserves it in cleanMonument()', () => {
    const opt = MONUMENT_OPTIONS.find((m) => m.id === 'mahalaxmi');
    assert.ok(opt, 'mahalaxmi missing from MONUMENT_OPTIONS');
    assert.equal(opt.label, 'Temple Spire');
    assert.equal(MONUMENT_NAMES.mahalaxmi, 'Temple Spire');
    assert.equal(cleanMonument('mahalaxmi'), 'mahalaxmi');
  });

  it('keeps MONUMENT_OPTIONS IDs and labels strictly aligned with MONUMENT_NAMES', () => {
    const noneOption = MONUMENT_OPTIONS.find((m) => m.id === '');
    assert.deepEqual(noneOption, { id: '', label: 'None' });

    const nonEmptyOptions = MONUMENT_OPTIONS.filter((m) => m.id !== '');
    const seenIds = new Set();

    for (const opt of nonEmptyOptions) {
      assert.equal(seenIds.has(opt.id), false, `duplicate MONUMENT_OPTIONS id: ${opt.id}`);
      seenIds.add(opt.id);
      assert.equal(
        Object.prototype.hasOwnProperty.call(MONUMENT_NAMES, opt.id),
        true,
        `MONUMENT_NAMES missing id: ${opt.id}`,
      );
      assert.strictEqual(
        MONUMENT_NAMES[opt.id],
        opt.label,
        `label mismatch for monument "${opt.id}"`,
      );
      assert.equal(cleanMonument(opt.id), opt.id);
    }

    assert.deepEqual(Object.keys(MONUMENT_NAMES).sort(), [...seenIds].sort());
  });

  it('contains zero misplaced Indian/Vietnamese city-specific monuments in europe-japan and starter', () => {
    for (const presetId of ['europe-japan', 'starter']) {
      const preset = PRESETS.find((p) => p.id === presetId);
      assert.ok(preset, `preset not found: ${presetId}`);

      for (const trip of preset.plan.trips) {
        for (const stop of trip.stops) {
          assert.equal(
            FORBIDDEN_REGIONAL_MONUMENTS.has(stop.monument),
            false,
            `${presetId} trip "${trip.name}" stop "${stop.label}" uses misplaced monument "${stop.monument}"`,
          );
          assert.equal(cleanMonument(stop.monument), stop.monument);
        }
      }
    }
  });
});
