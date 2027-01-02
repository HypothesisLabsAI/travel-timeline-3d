import { haversineKm } from './geoMath.js';

export { haversineKm };

export function countryCodeToFlagEmoji(code) {
  if (!code || !/^[A-Z]{2}$/.test(code) || code === 'UN') return '🌐';
  return String.fromCodePoint(...[...code].map((ch) => 127397 + ch.charCodeAt(0)));
}

// Bounded client-side caches for geocode & route responses
const MAX_CACHE_ENTRIES = 100;
const geocodeCache = new Map();
const routeCache = new Map();

function cacheSet(map, key, value) {
  if (map.has(key)) map.delete(key);
  map.set(key, value);
  while (map.size > MAX_CACHE_ENTRIES) {
    const oldestKey = map.keys().next().value;
    map.delete(oldestKey);
  }
}

const REQUEST_TIMEOUT_MS = 10_000;

function createRequestAbort(externalSignal, timeoutMs = REQUEST_TIMEOUT_MS) {
  const controller = new AbortController();
  let timedOut = false;

  const onExternalAbort = () => {
    controller.abort(externalSignal?.reason);
  };

  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort(externalSignal.reason);
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  const cleanup = () => {
    clearTimeout(timer);
    if (externalSignal) {
      externalSignal.removeEventListener('abort', onExternalAbort);
    }
  };

  return {
    signal: controller.signal,
    isTimedOut: () => timedOut,
    cleanup,
  };
}

export async function searchPlaces(query, { signal } = {}) {
  const q = String(query || '').trim().replace(/\s+/g, ' ').slice(0, 100);
  if (q.length < 2) return [];
  const cacheKey = q.toLowerCase();
  if (geocodeCache.has(cacheKey)) return geocodeCache.get(cacheKey);

  const req = createRequestAbort(signal, REQUEST_TIMEOUT_MS);
  try {
    const res = await fetch(`/api/geocode?q=${encodeURIComponent(q)}`, {
      headers: { Accept: 'application/json' },
      signal: req.signal,
    });
    if (res.status === 429) {
      throw new Error('Rate limit reached — please wait a few seconds.');
    }
    if (res.status === 403) {
      throw new Error('Place search is restricted to this site.');
    }
    if (res.status === 400) {
      throw new Error('Please enter a valid place name (2+ characters).');
    }
    if (!res.ok) {
      throw new Error('Place search is temporarily unavailable.');
    }
    const data = await res.json();
    const results = Array.isArray(data?.results) ? data.results : [];
    cacheSet(geocodeCache, cacheKey, results);
    return results;
  } catch (err) {
    if (req.isTimedOut() && !signal?.aborted) {
      throw new Error('Place search timed out — please try again.');
    }
    throw err;
  } finally {
    req.cleanup();
  }
}

export async function fetchRoadRoute(fromStop, toStop, { signal } = {}) {
  const fromLat = fromStop.lat.toFixed(4);
  const fromLon = fromStop.lon.toFixed(4);
  const toLat = toStop.lat.toFixed(4);
  const toLon = toStop.lon.toFixed(4);
  const key = `${fromLon},${fromLat}->${toLon},${toLat}`;
  if (routeCache.has(key)) return routeCache.get(key);

  const straightKm = haversineKm(fromStop.lat, fromStop.lon, toStop.lat, toStop.lon);
  // Skip road proxy for trans-oceanic or ultra-long segments
  if (straightKm > 4800 || straightKm < 0.3) {
    return { distanceKm: Number(straightKm.toFixed(1)), pts: null };
  }

  const req = createRequestAbort(signal, REQUEST_TIMEOUT_MS);
  try {
    const qs = new URLSearchParams({
      fromLat,
      fromLon,
      toLat,
      toLon,
    });
    const res = await fetch(`/api/route?${qs.toString()}`, {
      headers: { Accept: 'application/json' },
      signal: req.signal,
    });
    if (res.status === 429 || res.status === 403) {
      return {
        distanceKm: Number((straightKm * 1.18).toFixed(1)),
        pts: null,
        status: res.status,
        rateLimited: res.status === 429,
        forbidden: res.status === 403,
      };
    }
    if (res.status === 400) {
      return { distanceKm: Number((straightKm * 1.18).toFixed(1)), pts: null, status: 400 };
    }
    if (res.ok) {
      const data = await res.json();
      const validPts = Array.isArray(data?.pts)
        ? data.pts
            .filter(
              (pt) =>
                Array.isArray(pt) &&
                pt.length >= 2 &&
                typeof pt[0] === 'number' &&
                typeof pt[1] === 'number' &&
                Number.isFinite(pt[0]) &&
                Number.isFinite(pt[1]) &&
                pt[0] >= -180 &&
                pt[0] <= 180 &&
                pt[1] >= -85 &&
                pt[1] <= 85
            )
            .map(([lon, lat]) => [lon, lat])
        : [];
      if (validPts.length >= 2) {
        const rawDist = data.distanceKm;
        const result = {
          distanceKm:
            typeof rawDist === 'number' && Number.isFinite(rawDist) && rawDist > 0
              ? rawDist
              : Number((straightKm * 1.18).toFixed(1)),
          pts: validPts,
        };
        cacheSet(routeCache, key, result);
        return result;
      }
    }
  } catch (err) {
    if (signal?.aborted) {
      throw err;
    }
    // Fall through to curved geodesic fallback
  } finally {
    req.cleanup();
  }

  return { distanceKm: Number((straightKm * 1.18).toFixed(1)), pts: null };
}
