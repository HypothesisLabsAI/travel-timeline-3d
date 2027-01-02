import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { fetchRoadRoute, haversineKm, searchPlaces } from '../src/core/geo.js';
import { slerpUnit } from '../src/engine/sphereMath.js';

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function withMockFetch(t, impl) {
  const original = globalThis.fetch;
  globalThis.fetch = impl;
  t.after(() => {
    globalThis.fetch = original;
  });
}

describe('geo: haversineKm', () => {
  it('computes known city pairs accurately', () => {
    // London to Paris (~344 km)
    const lonPar = haversineKm(51.5072, -0.1276, 48.8566, 2.3522);
    assert.ok(Math.abs(lonPar - 343.6) < 2, `Expected ~343.6 km, got ${lonPar}`);

    // New York to London (~5570 km)
    const nycLon = haversineKm(40.7128, -74.006, 51.5072, -0.1276);
    assert.ok(Math.abs(nycLon - 5570.2) < 5, `Expected ~5570.2 km, got ${nycLon}`);

    // 1 degree along meridian (~111.195 km)
    const oneDeg = haversineKm(0, 0, 1, 0);
    assert.ok(Math.abs(oneDeg - 111.195) < 0.1, `Expected ~111.195 km, got ${oneDeg}`);
  });

  it('is symmetric and returns 0 for identical points', () => {
    assert.equal(haversineKm(35.6762, 139.6503, 35.6762, 139.6503), 0);
    const d1 = haversineKm(19.076, 72.8777, 28.6139, 77.209);
    const d2 = haversineKm(28.6139, 77.209, 19.076, 72.8777);
    assert.ok(Math.abs(d1 - d2) < 1e-9);
  });

  it('handles antipodal points without NaN (~20015 km)', () => {
    const eq = haversineKm(0, 0, 0, 180);
    const poles = haversineKm(90, 0, -90, 0);
    const diag = haversineKm(37.7749, -122.4194, -37.7749, 57.5806);

    for (const d of [eq, poles, diag]) {
      assert.ok(Number.isFinite(d), `Distance should be finite, got ${d}`);
      assert.ok(Math.abs(d - 20015.1) < 2, `Expected ~20015 km, got ${d}`);
    }
  });
});

describe('geo: slerpUnit', () => {
  it('computes midpoint between orthogonal unit vectors', () => {
    const a = new THREE.Vector3(1, 0, 0);
    const b = new THREE.Vector3(0, 1, 0);
    const mid = slerpUnit(a, b, 0.5);
    assert.ok(Math.abs(mid.length() - 1) < 1e-6);
    assert.ok(Math.abs(mid.x - Math.SQRT1_2) < 1e-6);
    assert.ok(Math.abs(mid.y - Math.SQRT1_2) < 1e-6);
    assert.ok(Math.abs(mid.z) < 1e-6);
  });

  it('handles near-identical vectors (omega < 1e-6)', () => {
    const a = new THREE.Vector3(1, 0, 0);
    const b = new THREE.Vector3(1, 1e-7, 0).normalize();
    const out = slerpUnit(a, b, 0.5);
    assert.ok(Number.isFinite(out.x) && Number.isFinite(out.y) && Number.isFinite(out.z));
    assert.ok(Math.abs(out.length() - 1) < 1e-6);
    assert.ok(out.dot(a) > 0.999999);
  });

  it('handles polar and antipodal vectors (dot === -1) with finite unit output', () => {
    const pairs = [
      [new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, -1, 0)], // |u0.y| >= 0.9 branch
      [new THREE.Vector3(1, 0, 0), new THREE.Vector3(-1, 0, 0)], // |u0.y| < 0.9 branch
      [new THREE.Vector3(0, 1, 0), new THREE.Vector3(1, 0, 0)], // polar to equator
    ];

    for (const [u0, u1] of pairs) {
      for (const t of [0, 0.25, 0.5, 0.75, 1]) {
        const res = slerpUnit(u0, u1, t);
        assert.ok(Number.isFinite(res.x) && Number.isFinite(res.y) && Number.isFinite(res.z));
        assert.ok(Math.abs(res.length() - 1) < 1e-6);
      }
    }
  });
});

describe('geo: searchPlaces', () => {
  it('returns [] for queries shorter than 2 characters without calling fetch', async (t) => {
    let calls = 0;
    withMockFetch(t, async () => {
      calls += 1;
      return jsonResponse({ results: [] });
    });

    assert.deepEqual(await searchPlaces(''), []);
    assert.deepEqual(await searchPlaces(' a '), []);
    assert.equal(calls, 0);
  });

  it('normalizes whitespace and serves subsequent calls from cache', async (t) => {
    const requestedUrls = [];
    const payload = [{ label: 'Zurich Test', lat: 47.3769, lon: 8.5417, country: 'CH' }];
    withMockFetch(t, async (url) => {
      requestedUrls.push(String(url));
      return jsonResponse({ results: payload });
    });

    const first = await searchPlaces('   Zurich    Alpha   ');
    assert.deepEqual(first, payload);
    assert.equal(requestedUrls.length, 1);
    assert.equal(new URL(requestedUrls[0], 'https://example.test').searchParams.get('q'), 'Zurich Alpha');

    // Cache hit with different casing and spacing
    const second = await searchPlaces('zurich   alpha');
    assert.deepEqual(second, payload);
    assert.equal(requestedUrls.length, 1);
  });

  it('throws friendly errors for 429, 403, and 400 responses', async (t) => {
    const cases = [
      { query: 'err_rate_429', status: 429, re: /Rate limit reached/i },
      { query: 'err_forb_403', status: 403, re: /restricted to this site/i },
      { query: 'err_bad_400', status: 400, re: /valid place name/i },
    ];

    for (const c of cases) {
      withMockFetch(t, async () => jsonResponse({ error: 'nope' }, c.status));
      await assert.rejects(() => searchPlaces(c.query), c.re);
    }
  });

  it('respects caller AbortSignal cancellation', async (t) => {
    const controller = new AbortController();
    withMockFetch(t, async (_url, opts) => {
      return new Promise((_resolve, reject) => {
        opts.signal.addEventListener('abort', () => {
          const err = new Error('Aborted');
          err.name = 'AbortError';
          reject(err);
        });
      });
    });

    const promise = searchPlaces('cancel_me_query', { signal: controller.signal });
    setTimeout(() => controller.abort(), 5);
    await assert.rejects(() => promise, { name: 'AbortError' });
  });
});

describe('geo: fetchRoadRoute', () => {
  it('fast-returns without fetch for >4800 km and <0.3 km segments', async (t) => {
    let calls = 0;
    withMockFetch(t, async () => {
      calls += 1;
      return jsonResponse({ distanceKm: 1, pts: [[0, 0], [1, 1]] });
    });

    const far = await fetchRoadRoute(
      { lat: 40.7128, lon: -74.006 },
      { lat: 51.5072, lon: -0.1276 }
    );
    assert.equal(far.pts, null);
    assert.ok(far.distanceKm > 4800);

    const near = await fetchRoadRoute(
      { lat: 51.5072, lon: -0.1276 },
      { lat: 51.5073, lon: -0.1277 }
    );
    assert.equal(near.pts, null);
    assert.ok(near.distanceKm < 0.3);

    assert.equal(calls, 0);
  });

  it('canonicalizes coordinates with toFixed(4) and hits cache on equivalent keys', async (t) => {
    const seenUrls = [];
    withMockFetch(t, async (url) => {
      seenUrls.push(String(url));
      return jsonResponse({
        distanceKm: 123.4,
        pts: [
          [10.1111, 20.2222],
          [11.3333, 21.4444],
        ],
      });
    });

    const r1 = await fetchRoadRoute(
      { lat: 20.22221, lon: 10.11111 },
      { lat: 21.44441, lon: 11.33331 }
    );
    assert.equal(r1.distanceKm, 123.4);
    assert.equal(seenUrls.length, 1);

    const qs = new URL(seenUrls[0], 'https://example.test').searchParams;
    assert.equal(qs.get('fromLat'), '20.2222');
    assert.equal(qs.get('fromLon'), '10.1111');
    assert.equal(qs.get('toLat'), '21.4444');
    assert.equal(qs.get('toLon'), '11.3333');

    // Rounds to same toFixed(4) cache key
    const r2 = await fetchRoadRoute(
      { lat: 20.22224, lon: 10.11114 },
      { lat: 21.44444, lon: 11.33334 }
    );
    assert.deepEqual(r2, r1);
    assert.equal(seenUrls.length, 1);
  });

  it('does not cache 429, 403, or 400 responses and sets status flags', async (t) => {
    const cases = [
      {
        status: 429,
        from: { lat: 30.1, lon: 10.1 },
        to: { lat: 31.1, lon: 11.1 },
        check: (res) => {
          assert.equal(res.status, 429);
          assert.equal(res.rateLimited, true);
          assert.equal(res.forbidden, false);
          assert.equal(res.pts, null);
        },
      },
      {
        status: 403,
        from: { lat: 30.2, lon: 10.2 },
        to: { lat: 31.2, lon: 11.2 },
        check: (res) => {
          assert.equal(res.status, 403);
          assert.equal(res.forbidden, true);
          assert.equal(res.rateLimited, false);
          assert.equal(res.pts, null);
        },
      },
      {
        status: 400,
        from: { lat: 30.3, lon: 10.3 },
        to: { lat: 31.3, lon: 11.3 },
        check: (res) => {
          assert.equal(res.status, 400);
          assert.equal(res.pts, null);
        },
      },
    ];

    for (const c of cases) {
      let calls = 0;
      withMockFetch(t, async () => {
        calls += 1;
        return jsonResponse({ error: 'err' }, c.status);
      });

      const first = await fetchRoadRoute(c.from, c.to);
      c.check(first);
      const second = await fetchRoadRoute(c.from, c.to);
      c.check(second);
      assert.equal(calls, 2, `Expected ${c.status} not to be cached`);
    }
  });

  it('re-validates returned coordinate tuples and drops invalid entries', async (t) => {
    withMockFetch(t, async () =>
      jsonResponse({
        distanceKm: 250.5,
        pts: [
          null,
          [10],
          ['10', 20],
          [NaN, 20],
          [Infinity, 20],
          [181, 20],
          [-181, 20],
          [10, 86],
          [10, -86],
          [12.5, 45.2, 999],
          [13.5, 46.2],
        ],
      })
    );

    const res = await fetchRoadRoute(
      { lat: 45.2, lon: 12.5 },
      { lat: 46.2, lon: 13.5 }
    );
    assert.equal(res.distanceKm, 250.5);
    assert.deepEqual(res.pts, [
      [12.5, 45.2],
      [13.5, 46.2],
    ]);
  });

  it('rethrows when caller AbortSignal aborts', async (t) => {
    const controller = new AbortController();
    withMockFetch(t, async (_url, opts) => {
      return new Promise((_resolve, reject) => {
        opts.signal.addEventListener('abort', () => {
          const err = new Error('User canceled');
          err.name = 'AbortError';
          reject(err);
        });
      });
    });

    const promise = fetchRoadRoute(
      { lat: 41.0, lon: 2.0 },
      { lat: 42.5, lon: 3.5 },
      { signal: controller.signal }
    );
    setTimeout(() => controller.abort(), 5);
    await assert.rejects(() => promise, { name: 'AbortError' });
  });
});
