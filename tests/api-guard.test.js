import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  createRateLimiter,
  getClientIp,
  haversineKm,
  isAllowedRequest,
  readJsonWithLimit,
  toFiniteNumber,
} from '../api/_lib/guard.js';
import geocodeHandler from '../api/geocode.js';
import routeHandler from '../api/route.js';

let ipCounter = 1;
function nextTestIp() {
  const oct3 = Math.floor(ipCounter / 250);
  const oct4 = (ipCounter % 250) + 1;
  ipCounter += 1;
  return `198.51.${100 + oct3}.${oct4}`;
}

function createMockReq({ method = 'GET', query = {}, headers = {}, remoteAddress } = {}) {
  return {
    method,
    query,
    headers: {
      'x-real-ip': headers['x-real-ip'] ?? nextTestIp(),
      ...headers,
    },
    socket: { remoteAddress: remoteAddress ?? '127.0.0.1' },
  };
}

function createMockRes() {
  const headers = new Map();
  let statusCode = 200;
  let body;
  const res = {
    setHeader(k, v) {
      headers.set(k.toLowerCase(), v);
    },
    getHeader(k) {
      return headers.get(k.toLowerCase());
    },
    hasHeader(k) {
      return headers.has(k.toLowerCase());
    },
    status(code) {
      statusCode = code;
      return res;
    },
    json(payload) {
      body = payload;
      return res;
    },
    get statusCode() {
      return statusCode;
    },
    get body() {
      return body;
    },
  };
  return res;
}

function withMockFetch(t, impl) {
  const original = globalThis.fetch;
  globalThis.fetch = impl;
  t.after(() => {
    globalThis.fetch = original;
  });
}

function jsonResponse(body, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...extraHeaders },
  });
}

describe('api/_lib/guard.js', () => {
  it('toFiniteNumber strictly rejects empty/whitespace/boolean/null/non-finite values', () => {
    for (const bad of [null, undefined, true, false, '', '   ', NaN, Infinity, -Infinity, {}, []]) {
      assert.ok(Number.isNaN(toFiniteNumber(bad)), `Expected NaN for ${JSON.stringify(bad)}`);
    }
    assert.equal(toFiniteNumber(0), 0);
    assert.equal(toFiniteNumber('0'), 0);
    assert.equal(toFiniteNumber(' -3.14 '), -3.14);
    assert.equal(toFiniteNumber(42.5), 42.5);
  });

  it('haversineKm handles antipodal points without NaN', () => {
    const eq = haversineKm(0, 0, 0, 180);
    const poles = haversineKm(90, 0, -90, 0);
    assert.ok(Number.isFinite(eq) && Math.abs(eq - 20015.1) < 2);
    assert.ok(Number.isFinite(poles) && Math.abs(poles - 20015.1) < 2);
    assert.equal(haversineKm(12.34, 56.78, 12.34, 56.78), 0);
  });

  it('createRateLimiter enforces window limit and hard maxBuckets FIFO eviction', async () => {
    const check = createRateLimiter({ maxReq: 2, windowMs: 40, maxBuckets: 3 });

    assert.equal(check('ip1'), true);
    assert.equal(check('ip1'), true);
    assert.equal(check('ip1'), false);

    // Fill remaining buckets to capacity (3)
    assert.equal(check('ip2'), true);
    assert.equal(check('ip3'), true);

    // Adding ip4 must evict oldest bucket (ip1) in FIFO order
    assert.equal(check('ip4'), true);
    assert.equal(check('ip1'), true); // re-admitted after FIFO eviction

    // Wait for window expiry and verify reset
    await new Promise((r) => setTimeout(r, 55));
    assert.equal(check('ip1'), true);
    assert.equal(check('ip1'), true);
    assert.equal(check('ip1'), false);
  });

  it('getClientIp respects header precedence: x-vercel-forwarded-for -> x-real-ip -> rightmost x-forwarded-for', () => {
    assert.equal(
      getClientIp({
        headers: {
          'x-vercel-forwarded-for': '203.0.113.10, 10.0.0.1',
          'x-real-ip': '203.0.113.20',
          'x-forwarded-for': '192.0.2.1, 203.0.113.30',
        },
        socket: { remoteAddress: '127.0.0.1' },
      }),
      '203.0.113.10'
    );

    assert.equal(
      getClientIp({
        headers: {
          'x-real-ip': '203.0.113.20',
          'x-forwarded-for': '192.0.2.1, 203.0.113.30',
        },
        socket: { remoteAddress: '127.0.0.1' },
      }),
      '203.0.113.20'
    );

    assert.equal(
      getClientIp({
        headers: {
          'x-forwarded-for': '192.0.2.1, 198.51.100.5, 203.0.113.30',
        },
        socket: { remoteAddress: '127.0.0.1' },
      }),
      '203.0.113.30'
    );

    assert.equal(
      getClientIp({ headers: {}, socket: { remoteAddress: '198.51.100.99' } }),
      '198.51.100.99'
    );

    assert.equal(getClientIp({ headers: {} }), 'unknown');
  });

  it('isAllowedRequest handles absent, same-origin, cross-site, arrays, ports, and malformed hosts', () => {
    assert.equal(isAllowedRequest({ headers: {} }), true);
    assert.equal(isAllowedRequest({ headers: { 'sec-fetch-site': 'same-origin' } }), true);
    assert.equal(isAllowedRequest({ headers: { 'sec-fetch-site': 'cross-site' } }), false);

    // Array headers must be rejected
    assert.equal(isAllowedRequest({ headers: { origin: ['https://example.com'] } }), false);
    assert.equal(
      isAllowedRequest({ headers: { origin: 'https://example.com', host: ['example.com'] } }),
      false
    );
    assert.equal(isAllowedRequest({ headers: { 'sec-fetch-site': ['same-origin'] } }), false);

    // Port normalization (:80 for http, :443 for https)
    assert.equal(
      isAllowedRequest({ headers: { origin: 'https://example.com', host: 'example.com:443' } }),
      true
    );
    assert.equal(
      isAllowedRequest({ headers: { origin: 'https://example.com:443', host: 'example.com' } }),
      true
    );
    assert.equal(
      isAllowedRequest({ headers: { origin: 'http://example.com', host: 'example.com:80' } }),
      true
    );
    assert.equal(
      isAllowedRequest({ headers: { origin: 'https://example.com', host: 'example.com:8443' } }),
      false
    );

    // Protocol mismatch via x-forwarded-proto
    assert.equal(
      isAllowedRequest({
        headers: {
          origin: 'http://example.com',
          host: 'example.com',
          'x-forwarded-proto': 'https',
        },
      }),
      false
    );

    // Malformed / spoofed hosts
    for (const badHost of ['', 'example.com/path', 'user:pass@example.com', 'example.com?q=1', 'example.com#h']) {
      assert.equal(
        isAllowedRequest({ headers: { origin: 'https://example.com', host: badHost } }),
        false,
        `Expected malformed host ${JSON.stringify(badHost)} to be rejected`
      );
    }
  });

  it('readJsonWithLimit cancels body on Content-Length overflow', async () => {
    let canceled = false;
    const response = {
      headers: { get: (k) => (k.toLowerCase() === 'content-length' ? '500' : null) },
      body: {
        cancel: async () => {
          canceled = true;
        },
      },
    };

    await assert.rejects(
      () => readJsonWithLimit(response, 100),
      (err) => err?.code === 'PAYLOAD_TOO_LARGE'
    );
    assert.equal(canceled, true);
  });

  it('readJsonWithLimit cancels reader on streaming overflow and reads valid streamed JSON', async () => {
    let canceled = false;
    const encoder = new TextEncoder();
    const chunks = [encoder.encode('{"a":"' + 'x'.repeat(60)), encoder.encode('y'.repeat(60) + '"}')];
    let idx = 0;

    const overflowRes = {
      headers: { get: () => null },
      body: {
        getReader() {
          return {
            async read() {
              if (idx >= chunks.length) return { done: true, value: undefined };
              return { done: false, value: chunks[idx++] };
            },
            async cancel() {
              canceled = true;
            },
          };
        },
      },
    };

    await assert.rejects(
      () => readJsonWithLimit(overflowRes, 80),
      (err) => err?.code === 'PAYLOAD_TOO_LARGE'
    );
    assert.equal(canceled, true);

    // Valid streamed response with split multi-byte UTF-8 character
    const raw = encoder.encode(JSON.stringify({ city: '東京' }));
    const splitAt = raw.indexOf(0xe6) + 1;
    const parts = [raw.slice(0, splitAt), raw.slice(splitAt)];
    let j = 0;
    const validRes = {
      headers: { get: () => null },
      body: {
        getReader() {
          return {
            async read() {
              if (j >= parts.length) return { done: true, value: undefined };
              return { done: false, value: parts[j++] };
            },
            async cancel() {},
          };
        },
      },
    };
    const parsed = await readJsonWithLimit(validRes, 100);
    assert.deepEqual(parsed, { city: '東京' });
  });
});

describe('api/geocode.js', () => {
  it('returns 405 with Allow: GET and no-store on non-GET', async () => {
    const res = createMockRes();
    await geocodeHandler(createMockReq({ method: 'POST' }), res);
    assert.equal(res.statusCode, 405);
    assert.equal(res.getHeader('Allow'), 'GET');
    assert.equal(res.getHeader('Cache-Control'), 'no-store');
  });

  it('returns 403 with no-store on cross-site and array Origin requests', async () => {
    const r1 = createMockRes();
    await geocodeHandler(createMockReq({ headers: { 'sec-fetch-site': 'cross-site' }, query: { q: 'paris' } }), r1);
    assert.equal(r1.statusCode, 403);
    assert.equal(r1.getHeader('Cache-Control'), 'no-store');

    const r2 = createMockRes();
    await geocodeHandler(createMockReq({ headers: { origin: ['https://a.test'] }, query: { q: 'paris' } }), r2);
    assert.equal(r2.statusCode, 403);
    assert.equal(r2.getHeader('Cache-Control'), 'no-store');
  });

  it('returns 413 with no-store on PAYLOAD_TOO_LARGE', async (t) => {
    withMockFetch(t, async () =>
      new Response('[]', { status: 200, headers: { 'content-length': '999999' } })
    );
    const res = createMockRes();
    await geocodeHandler(createMockReq({ query: { q: 'london' } }), res);
    assert.equal(res.statusCode, 413);
    assert.equal(res.getHeader('Cache-Control'), 'no-store');
  });

  it('returns 504 with no-store on upstream timeout (AbortError)', async (t) => {
    withMockFetch(t, async () => {
      const err = new Error('timed out');
      err.name = 'AbortError';
      throw err;
    });
    const res = createMockRes();
    await geocodeHandler(createMockReq({ query: { q: 'tokyo' } }), res);
    assert.equal(res.statusCode, 504);
    assert.equal(res.getHeader('Cache-Control'), 'no-store');
  });

  it('returns 200 normalized results, filters null/bad coords, and omits Vary: Origin', async (t) => {
    let seenOpts;
    withMockFetch(t, async (_url, opts) => {
      seenOpts = opts;
      return jsonResponse([
        { lat: null, lon: '2.35', display_name: 'NullLat' },
        { lat: '   ', lon: '2.35', display_name: 'BlankLat' },
        { lat: false, lon: '2.35', display_name: 'BoolLat' },
        { lat: '91', lon: '2.35', display_name: 'OutOfBounds' },
        {
          lat: '48.856614',
          lon: '2.3522219',
          display_name: 'Paris, Île-de-France, France',
          address: { city: 'Paris', country_code: 'fr', state: 'Île-de-France' },
        },
        {
          lat: '35.6762',
          lon: '139.6503',
          display_name: 'Tokyo, Japan',
          address: { country_code: 'invalid' },
        },
      ]);
    });

    const res = createMockRes();
    await geocodeHandler(createMockReq({ query: { q: '  Paris   FR ' } }), res);
    assert.equal(res.statusCode, 200);
    assert.equal(seenOpts.redirect, 'error');
    assert.equal(res.hasHeader('Vary'), false);
    assert.equal(res.getHeader('X-Content-Type-Options'), 'nosniff');
    assert.match(String(res.getHeader('Cache-Control')), /public, s-maxage=/);
    assert.deepEqual(res.body.results, [
      {
        label: 'Paris',
        displayName: 'Paris, Île-de-France, France',
        lat: 48.85661,
        lon: 2.35222,
        country: 'FR',
        region: 'Île-de-France',
      },
      {
        label: 'Tokyo',
        displayName: 'Tokyo, Japan',
        lat: 35.6762,
        lon: 139.6503,
        country: 'UN',
        region: '',
      },
    ]);
  });
});

describe('api/route.js', () => {
  it('returns 405 with Allow: GET and no-store on non-GET', async () => {
    const res = createMockRes();
    await routeHandler(createMockReq({ method: 'POST' }), res);
    assert.equal(res.statusCode, 405);
    assert.equal(res.getHeader('Allow'), 'GET');
    assert.equal(res.getHeader('Cache-Control'), 'no-store');
  });

  it('returns 403 with no-store on cross-site and array Origin requests', async () => {
    const query = { fromLat: '48.85', fromLon: '2.35', toLat: '51.5', toLon: '-0.12' };
    const r1 = createMockRes();
    await routeHandler(createMockReq({ headers: { 'sec-fetch-site': 'cross-site' }, query }), r1);
    assert.equal(r1.statusCode, 403);
    assert.equal(r1.getHeader('Cache-Control'), 'no-store');

    const r2 = createMockRes();
    await routeHandler(createMockReq({ headers: { origin: ['https://a.test'] }, query }), r2);
    assert.equal(r2.statusCode, 403);
    assert.equal(r2.getHeader('Cache-Control'), 'no-store');
  });

  it('returns 400 with no-store for whitespace/boolean coords and >4800 km distance', async () => {
    const badQueries = [
      { fromLat: '   ', fromLon: '2.35', toLat: '51.5', toLon: '-0.12' },
      { fromLat: false, fromLon: '2.35', toLat: '51.5', toLon: '-0.12' },
      { fromLat: '', fromLon: '2.35', toLat: '51.5', toLon: '-0.12' },
      { fromLat: '40.7128', fromLon: '-74.006', toLat: '51.5072', toLon: '-0.1276' }, // >4800 km
    ];

    for (const query of badQueries) {
      const res = createMockRes();
      await routeHandler(createMockReq({ query }), res);
      assert.equal(res.statusCode, 400);
      assert.equal(res.getHeader('Cache-Control'), 'no-store');
    }
  });

  it('returns 404 with no-store on empty route', async (t) => {
    withMockFetch(t, async () => jsonResponse({ routes: [] }));
    const res = createMockRes();
    await routeHandler(
      createMockReq({ query: { fromLat: '48.85', fromLon: '2.35', toLat: '51.5', toLon: '-0.12' } }),
      res
    );
    assert.equal(res.statusCode, 404);
    assert.equal(res.getHeader('Cache-Control'), 'no-store');
  });

  it('returns 413 with no-store on PAYLOAD_TOO_LARGE', async (t) => {
    withMockFetch(t, async () =>
      new Response('{}', { status: 200, headers: { 'content-length': '3000000' } })
    );
    const res = createMockRes();
    await routeHandler(
      createMockReq({ query: { fromLat: '48.85', fromLon: '2.35', toLat: '51.5', toLon: '-0.12' } }),
      res
    );
    assert.equal(res.statusCode, 413);
    assert.equal(res.getHeader('Cache-Control'), 'no-store');
  });

  it('returns 504 with no-store on upstream timeout (AbortError)', async (t) => {
    withMockFetch(t, async () => {
      const err = new Error('timeout');
      err.name = 'AbortError';
      throw err;
    });
    const res = createMockRes();
    await routeHandler(
      createMockReq({ query: { fromLat: '48.85', fromLon: '2.35', toLat: '51.5', toLon: '-0.12' } }),
      res
    );
    assert.equal(res.statusCode, 504);
    assert.equal(res.getHeader('Cache-Control'), 'no-store');
  });

  it('returns 200 with distance: 0 fallback, antimeridian resampling, overview=simplified >1500 km, and no Vary: Origin', async (t) => {
    // 250 points crossing the antimeridian from 178° to -178° (4° shortest arc)
    const antimeridianCoords = Array.from({ length: 250 }, (_, i) => {
      const rawLon = 178 + (4 * i) / 249;
      const lon = rawLon > 180 ? rawLon - 360 : rawLon;
      return [lon, 10 + (0.1 * i) / 249];
    });

    let seenUrl;
    let seenOpts;
    withMockFetch(t, async (url, opts) => {
      seenUrl = String(url);
      seenOpts = opts;
      return jsonResponse({
        routes: [
          {
            distance: 0,
            geometry: { coordinates: antimeridianCoords },
          },
        ],
      });
    });

    // ~1800 km segment (> 1500 km triggers overview=simplified, <= 4800 km)
    const query = { fromLat: '0', fromLon: '0', toLat: '0', toLon: '16' };
    const straightKm = haversineKm(0, 0, 0, 16);
    const res = createMockRes();
    await routeHandler(createMockReq({ query }), res);

    assert.equal(res.statusCode, 200);
    assert.equal(seenOpts.redirect, 'error');
    assert.equal(new URL(seenUrl).searchParams.get('overview'), 'simplified');
    assert.equal(res.hasHeader('Vary'), false);
    assert.match(String(res.getHeader('Cache-Control')), /public, s-maxage=/);
    assert.equal(res.body.distanceKm, Number((straightKm * 1.18).toFixed(1)));
    assert.equal(res.body.pts.length, 220);

    for (const [lon, lat] of res.body.pts) {
      assert.ok(lon >= -180 && lon <= 180, `lon out of range: ${lon}`);
      assert.ok(lat >= -85 && lat <= 85, `lat out of range: ${lat}`);
      assert.ok(Math.abs(lon) >= 177.9, `antimeridian wrap failed, got lon=${lon}`);
    }
  });
});
