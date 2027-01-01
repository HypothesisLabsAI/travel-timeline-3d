import * as THREE from 'three';

export function haversineKm(lat1, lon1, lat2, lon2) {
  const R = 6371.0;
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  const ac = Math.max(0, Math.min(1, a));
  return R * 2 * Math.atan2(Math.sqrt(ac), Math.sqrt(1 - ac));
}

export function llToUnit(lon, lat) {
  const phi = ((lon + 180) * Math.PI) / 180;
  const theta = ((90 - lat) * Math.PI) / 180;
  return new THREE.Vector3(
    -Math.sin(theta) * Math.cos(phi),
    Math.cos(theta),
    Math.sin(theta) * Math.sin(phi)
  );
}

export function llToVec(lon, lat, r) {
  return llToUnit(lon, lat).multiplyScalar(r);
}

export function slerpUnit(u0, u1, t) {
  const dot = Math.max(-1, Math.min(1, u0.dot(u1)));
  const omega = Math.acos(dot);
  if (omega < 1e-6) return u0.clone().lerp(u1, t).normalize();
  if (Math.PI - omega < 1e-4) {
    const ref = Math.abs(u0.y) < 0.9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0);
    const axis = new THREE.Vector3().crossVectors(u0, ref).normalize();
    return u0.clone().applyAxisAngle(axis, t * omega).normalize();
  }
  const s = Math.sin(omega);
  return u0
    .clone()
    .multiplyScalar(Math.sin((1 - t) * omega) / s)
    .add(u1.clone().multiplyScalar(Math.sin(t * omega) / s))
    .normalize();
}

export function orientOnSphere(obj, pos, fwdHint) {
  const up = pos.clone().normalize();
  const fwd = fwdHint.clone().sub(up.clone().multiplyScalar(fwdHint.dot(up)));
  if (fwd.lengthSq() < 1e-9) return;
  fwd.normalize();
  const right = new THREE.Vector3().crossVectors(up, fwd).normalize();
  obj.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(right, up, fwd));
}

export function placeUprightOnGlobe(obj, lon, lat, r, yawDeg = 0) {
  const p = llToVec(lon, lat, r);
  obj.position.copy(p);
  obj.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), p.clone().normalize());
  if (yawDeg) obj.rotateY((yawDeg * Math.PI) / 180);
}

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
