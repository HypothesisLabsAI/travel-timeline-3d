import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { LIMITS } from '../src/core/constants.js';
import { PRESETS, clonePreset } from '../src/core/presets.js';
import {
  cleanCoord,
  computePlanStats,
  decodePlanFromHash,
  encodePlanToHash,
  validatePlan,
} from '../src/core/schema.js';
import { haversineKm } from '../src/core/geo.js';

function makeStop(overrides = {}) {
  return {
    id: 's1',
    label: 'London',
    lat: 51.5072,
    lon: -0.1276,
    country: 'GB',
    monument: '',
    mode: 'car',
    routePts: null,
    distanceKm: null,
    ...overrides,
  };
}

function makePlan(overrides = {}) {
  return {
    version: 2,
    eyebrow: 'TEST TRIP',
    title: 'Test Plan',
    year: 2026,
    durationSec: 24,
    useRoadRoutes: true,
    showMonuments: true,
    vehicleScale: 1.05,
    lineThickness: 1.0,
    lineStyleMode: 'by_mode',
    trips: [
      {
        id: 't1',
        name: 'TRIP ONE',
        monthIdx: 3,
        color: '#FFB830',
        lineStyle: '',
        stops: [
          makeStop({ id: 'a', label: 'London', lat: 51.5072, lon: -0.1276, country: 'GB' }),
          makeStop({ id: 'b', label: 'Paris', lat: 48.8566, lon: 2.3522, country: 'FR', mode: 'train' }),
        ],
      },
    ],
    ...overrides,
  };
}

describe('schema: presets validation', () => {
  it('validates all 3 presets cleanly', () => {
    assert.equal(PRESETS.length, 3);
    const ids = PRESETS.map((p) => p.id).sort();
    assert.deepEqual(ids, ['europe-japan', 'india-highlights', 'starter']);

    for (const preset of PRESETS) {
      const cloned = clonePreset(preset.id);
      const validated = validatePlan(cloned);
      assert.equal(validated.version, 2);
      assert.ok(validated.trips.length >= 1);
      for (const trip of validated.trips) {
        assert.ok(trip.stops.length >= 2);
        assert.match(trip.color, /^#[0-9A-F]{6}$/);
        assert.ok(trip.monthIdx >= 0 && trip.monthIdx <= 11);
      }
      const stats = computePlanStats(validated);
      assert.ok(stats.totalLegs > 0);
      assert.ok(stats.totalKm > 0);
      assert.ok(stats.totalPlaces > 0);
      assert.ok(stats.totalCountries >= 1);
    }
  });
});

describe('schema: limits & deduplication', () => {
  it('strictly enforces LIMITS.MAX_TOTAL_LEGS (120) for 12 trips x 20 stops', () => {
    const trips = Array.from({ length: 12 }, (_, ti) => ({
      id: `trip_${ti}`,
      name: `TRIP ${ti}`,
      monthIdx: ti,
      color: '#FFB830',
      stops: Array.from({ length: 20 }, (_, si) =>
        makeStop({
          id: `t${ti}_s${si}`,
          label: `Stop ${ti}-${si}`,
          lat: 10 + ti * 0.5,
          lon: 10 + si * 0.5,
          mode: si === 0 ? 'car' : 'train',
        })
      ),
    }));

    const plan = validatePlan(makePlan({ trips }));
    const totalLegs = plan.trips.reduce((sum, t) => sum + Math.max(0, t.stops.length - 1), 0);
    assert.equal(plan.trips.length, LIMITS.MAX_TRIPS);
    assert.equal(totalLegs, LIMITS.MAX_TOTAL_LEGS);
    assert.ok(totalLegs <= 120);
    assert.equal(computePlanStats(plan).totalLegs, 120);
  });

  it('deduplicates duplicate trip IDs and stop IDs across trips', () => {
    const longDupId = 'a'.repeat(36);
    const plan = validatePlan(
      makePlan({
        trips: [
          {
            id: 'dup_trip',
            name: 'FIRST',
            monthIdx: 0,
            color: '#FFB830',
            stops: [
              makeStop({ id: 'dup_stop', label: 'A' }),
              makeStop({ id: 'dup_stop', label: 'B', mode: 'car' }),
              makeStop({ id: longDupId, label: 'C', mode: 'car' }),
            ],
          },
          {
            id: 'dup_trip',
            name: 'SECOND',
            monthIdx: 1,
            color: '#FF6B4A',
            stops: [
              makeStop({ id: 'dup_stop', label: 'D' }),
              makeStop({ id: longDupId, label: 'E', mode: 'car' }),
            ],
          },
        ],
      })
    );

    const tripIds = plan.trips.map((t) => t.id);
    assert.equal(new Set(tripIds).size, tripIds.length);
    for (const id of tripIds) {
      assert.match(id, /^[a-zA-Z0-9_-]{1,36}$/);
    }

    const stopIds = plan.trips.flatMap((t) => t.stops.map((s) => s.id));
    assert.equal(new Set(stopIds).size, stopIds.length);
    for (const id of stopIds) {
      assert.match(id, /^[a-zA-Z0-9_-]{1,36}$/);
    }
  });
});

describe('schema: strict toFiniteNumber coercion guards', () => {
  it('does not coerce null, "", "   ", or false to 0', () => {
    const badValues = [null, '', '   ', false];

    for (const bad of badValues) {
      assert.equal(cleanCoord(bad, -85, 85, 42.5), 42.5, `lat fallback failed for ${JSON.stringify(bad)}`);
      assert.equal(cleanCoord(bad, -180, 180, -73.2), -73.2, `lon fallback failed for ${JSON.stringify(bad)}`);

      const plan = validatePlan(
        makePlan({
          durationSec: bad,
          vehicleScale: bad,
          lineThickness: bad,
          trips: [
            { id: 't0', name: 'T0', monthIdx: 0, color: '#FFB830', stops: [makeStop({ id: 's0' })] },
            { id: 't1', name: 'T1', monthIdx: 1, color: '#FF6B4A', stops: [makeStop({ id: 's1' })] },
            {
              id: 't2',
              name: 'T2',
              monthIdx: bad,
              color: '#2FE5F5',
              stops: [
                makeStop({ id: 's2a', lat: bad, lon: bad }),
                makeStop({ id: 's2b', mode: 'car', distanceKm: bad }),
              ],
            },
          ],
        })
      );

      assert.equal(plan.durationSec, LIMITS.DEFAULT_DURATION_SEC, `durationSec coerced for ${JSON.stringify(bad)}`);
      assert.equal(plan.vehicleScale, 1.05, `vehicleScale coerced for ${JSON.stringify(bad)}`);
      assert.equal(plan.lineThickness, 1.0, `lineThickness coerced for ${JSON.stringify(bad)}`);
      // For trip index ti=2, fallback monthIdx is Math.min(11, 2 * 2) === 4 (not 0)
      assert.equal(plan.trips[2].monthIdx, 4, `monthIdx coerced for ${JSON.stringify(bad)}`);
      assert.equal(plan.trips[2].stops[1].distanceKm, null, `distanceKm coerced for ${JSON.stringify(bad)}`);
    }
  });

  it('still accepts legitimate 0 and numeric strings', () => {
    assert.equal(cleanCoord(0, -85, 85, 42.5), 0);
    assert.equal(cleanCoord(' 12.345678 ', -85, 85, 42.5), 12.34568);

    const plan = validatePlan(
      makePlan({
        durationSec: '30',
        vehicleScale: '1.2',
        lineThickness: '1.5',
        trips: [
          {
            id: 't0',
            name: 'T0',
            monthIdx: 0,
            color: '#FFB830',
            stops: [
              makeStop({ id: 's0', lat: 0, lon: 0 }),
              makeStop({ id: 's1', mode: 'car', distanceKm: 0 }),
            ],
          },
        ],
      })
    );
    assert.equal(plan.durationSec, 30);
    assert.equal(plan.vehicleScale, 1.2);
    assert.equal(plan.lineThickness, 1.5);
    assert.equal(plan.trips[0].monthIdx, 0);
    assert.equal(plan.trips[0].stops[0].lat, 0);
    assert.equal(plan.trips[0].stops[0].lon, 0);
    assert.equal(plan.trips[0].stops[1].distanceKm, 0);
  });
});

describe('schema: cleanRoutePts via validatePlan', () => {
  function buildLine(n) {
    return Array.from({ length: n }, (_, i) => [
      Number((-10 + (20 * i) / (n - 1)).toFixed(5)),
      Number((40 + (10 * i) / (n - 1)).toFixed(5)),
    ]);
  }

  for (const inputLen of [241, 480]) {
    it(`caps ${inputLen}-point routePts to <= LIMITS.MAX_ROUTE_PTS (240) and preserves endpoints`, () => {
      const pts = buildLine(inputLen);
      const plan = validatePlan(
        makePlan({
          trips: [
            {
              id: 't1',
              name: 'ROAD',
              monthIdx: 0,
              color: '#FFB830',
              stops: [
                makeStop({ id: 'a', routePts: pts }),
                makeStop({ id: 'b', mode: 'car', routePts: pts }),
              ],
            },
          ],
        })
      );

      // First stop never stores routePts
      assert.equal(plan.trips[0].stops[0].routePts, null);

      const cleaned = plan.trips[0].stops[1].routePts;
      assert.ok(Array.isArray(cleaned));
      assert.ok(cleaned.length <= LIMITS.MAX_ROUTE_PTS);
      assert.equal(cleaned.length, LIMITS.MAX_ROUTE_PTS);
      assert.deepEqual(cleaned[0], pts[0]);
      assert.deepEqual(cleaned[cleaned.length - 1], pts[pts.length - 1]);
    });
  }

  it('drops routePts for flight legs and filters invalid coordinates', () => {
    const plan = validatePlan(
      makePlan({
        trips: [
          {
            id: 't1',
            name: 'MIXED',
            monthIdx: 0,
            color: '#FFB830',
            stops: [
              makeStop({ id: 'a' }),
              makeStop({
                id: 'b',
                mode: 'flight',
                routePts: [
                  [0, 0],
                  [1, 1],
                ],
              }),
              makeStop({
                id: 'c',
                mode: 'bus',
                routePts: [
                  [null, 10],
                  [181, 10],
                  [10, -86],
                  ['   ', 10],
                  [10, 20],
                  [12.123456, 22.654321],
                ],
              }),
              makeStop({
                id: 'd',
                mode: 'car',
                routePts: [
                  [NaN, 10],
                  [10, 20],
                ],
              }),
            ],
          },
        ],
      })
    );

    assert.equal(plan.trips[0].stops[1].routePts, null);
    assert.deepEqual(plan.trips[0].stops[2].routePts, [
      [10, 20],
      [12.12346, 22.65432],
    ]);
    assert.equal(plan.trips[0].stops[3].routePts, null);
  });
});

describe('schema: computePlanStats', () => {
  it('excludes 1-stop trips from totalPlaces, totalCountries, and totalTrips', () => {
    const plan = validatePlan(
      makePlan({
        trips: [
          {
            id: 'solo',
            name: 'SOLO',
            monthIdx: 0,
            color: '#FFB830',
            stops: [makeStop({ id: 's1', label: 'Reykjavik', lat: 64.1466, lon: -21.9426, country: 'IS' })],
          },
          {
            id: 'active',
            name: 'ACTIVE',
            monthIdx: 2,
            color: '#2FE5F5',
            stops: [
              makeStop({ id: 'a1', label: 'London', lat: 51.5072, lon: -0.1276, country: 'GB' }),
              makeStop({ id: 'a2', label: 'Paris', lat: 48.8566, lon: 2.3522, country: 'FR', mode: 'train', distanceKm: 450 }),
            ],
          },
        ],
      })
    );

    const stats = computePlanStats(plan);
    assert.equal(stats.totalTrips, 1);
    assert.equal(stats.totalLegs, 1);
    assert.equal(stats.totalPlaces, 2);
    assert.equal(stats.totalCountries, 2);
    assert.equal(stats.totalKm, 450);
    assert.equal(stats.totalModes, 1);
  });

  it('returns 0 countries and 0 places for empty stops', () => {
    const plan = validatePlan(
      makePlan({
        trips: [{ id: 'empty', name: 'EMPTY', monthIdx: 0, color: '#FFB830', stops: [] }],
      })
    );
    const stats = computePlanStats(plan);
    assert.deepEqual(stats, {
      totalKm: 0,
      totalLegs: 0,
      totalPlaces: 0,
      totalTrips: 0,
      totalCountries: 0,
      totalModes: 0,
    });
  });

  it('excludes UN country code and applies haversine fallback multipliers', () => {
    const plan = validatePlan(
      makePlan({
        trips: [
          {
            id: 't1',
            name: 'FALLBACK',
            monthIdx: 0,
            color: '#FFB830',
            stops: [
              makeStop({ id: 's1', label: 'A', lat: 0, lon: 0, country: 'UN' }),
              makeStop({ id: 's2', label: 'B', lat: 0, lon: 1, country: 'ZZ', mode: 'car', distanceKm: null }),
              makeStop({ id: 's3', label: 'C', lat: 0, lon: 2, country: 'JP', mode: 'flight', distanceKm: null }),
            ],
          },
        ],
      })
    );
    const stats = computePlanStats(plan);
    const segKm = haversineKm(0, 0, 0, 1);
    assert.equal(stats.totalCountries, 2); // ZZ matches /^[A-Z]{2}$/, UN is excluded
    assert.equal(stats.totalKm, Math.round(segKm * 1.18 + segKm * 1.0));
  });
});

describe('schema: version validation & URL hash round-trip', () => {
  it('accepts version 1, 2, missing, and rejects version 3', () => {
    assert.equal(validatePlan(makePlan({ version: 1 })).version, 2);
    assert.equal(validatePlan(makePlan({ version: 2 })).version, 2);
    const noVer = makePlan();
    delete noVer.version;
    assert.equal(validatePlan(noVer).version, 2);

    assert.throws(() => validatePlan(makePlan({ version: 3 })), /Unsupported plan schema version \(3\)/);
    assert.throws(() => validatePlan(null), /valid JSON object/);
    assert.throws(() => validatePlan(makePlan({ trips: [] })), /at least one trip/);
  });

  it('round-trips Unicode titles/labels, rounds coords to 4 decimals, and strips routePts', () => {
    const original = validatePlan(
      makePlan({
        eyebrow: '旅の記録 2026',
        title: 'Café Москва ✈️',
        cometTail: false,
        ambientMood: false,
        trips: [
          {
            id: 't_uni',
            name: '日本ツアー 🌸',
            monthIdx: 9,
            color: '#FF45A8',
            lineStyle: 'dashed',
            stops: [
              makeStop({
                id: 'st1',
                label: '東京駅 (Tōkyō)',
                lat: 35.681236,
                lon: 139.767125,
                country: 'JP',
                monument: 'bitexco_tower',
              }),
              makeStop({
                id: 'st2',
                label: '京都 · Café',
                lat: 35.011636,
                lon: 135.768029,
                country: 'JP',
                monument: 'one_pillar_pagoda',
                mode: 'train',
                routePts: [
                  [139.76712, 35.68124],
                  [135.76803, 35.01164],
                ],
              }),
            ],
          },
        ],
      })
    );

    const hash = encodePlanToHash(original);
    assert.ok(hash.startsWith('#plan='));
    const decoded = decodePlanFromHash(hash);
    assert.ok(decoded !== null);

    assert.equal(decoded.version, 2);
    assert.equal(decoded.eyebrow, '旅の記録 2026');
    assert.equal(decoded.title, 'Café Москва ✈️');
    assert.equal(decoded.cometTail, false);
    assert.equal(decoded.fanOutCorridors, true);
    assert.equal(decoded.ambientMood, false);
    assert.equal(decoded.trips[0].name, '日本ツアー 🌸');
    assert.equal(decoded.trips[0].lineStyle, 'dashed');
    assert.equal(decoded.trips[0].stops[0].label, '東京駅 (Tōkyō)');
    assert.equal(decoded.trips[0].stops[0].lat, 35.6812);
    assert.equal(decoded.trips[0].stops[0].lon, 139.7671);
    assert.equal(decoded.trips[0].stops[1].label, '京都 · Café');
    assert.equal(decoded.trips[0].stops[1].lat, 35.0116);
    assert.equal(decoded.trips[0].stops[1].lon, 135.768);
    assert.equal(decoded.trips[0].stops[1].mode, 'train');
    assert.equal(decoded.trips[0].stops[1].routePts, null);
  });

  it('rejects hash payloads with v: 3 and malformed hashes', () => {
    const payload = { v: 3, t: 'Future', trips: [{ n: 'T', mi: 0, c: '#FFB830', st: [['A', 0, 0, 'US']] }] };
    const b64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
    assert.equal(decodePlanFromHash(`#plan=${b64}`), null);

    assert.equal(decodePlanFromHash(null), null);
    assert.equal(decodePlanFromHash(''), null);
    assert.equal(decodePlanFromHash('#other=abc'), null);
    assert.equal(decodePlanFromHash('#plan=!!!invalid!!!'), null);
  });
});
