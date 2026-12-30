import * as THREE from 'three';

export function haversineKm(lat1, lon1, lat2, lon2) {
  const R = 6371.0;
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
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

// Client-side cache for geocode & route responses to minimize external calls
const geocodeCache = new Map();
const routeCache = new Map();

export async function searchPlaces(query) {
  const q = String(query || '').trim().slice(0, 100);
  if (q.length < 2) return [];
  const cacheKey = q.toLowerCase();
  if (geocodeCache.has(cacheKey)) return geocodeCache.get(cacheKey);

  // Try hardened Vercel / Vite proxy first
  try {
    const res = await fetch(`/api/geocode?q=${encodeURIComponent(q)}`, {
      headers: { Accept: 'application/json' },
    });
    if (res.ok) {
      const data = await res.json();
      if (Array.isArray(data?.results)) {
        geocodeCache.set(cacheKey, data.results);
        return data.results;
      }
    } else if (res.status === 429) {
      throw new Error('Rate limit reached — please wait a few seconds.');
    }
  } catch (err) {
    if (err && /rate limit/i.test(String(err.message))) throw err;
  }

  // Fallback for static-only hosts without serverless functions
  const fallbackUrl = new URL('https://nominatim.openstreetmap.org/search');
  fallbackUrl.searchParams.set('q', q);
  fallbackUrl.searchParams.set('format', 'jsonv2');
  fallbackUrl.searchParams.set('addressdetails', '1');
  fallbackUrl.searchParams.set('limit', '6');
  fallbackUrl.searchParams.set('accept-language', 'en');

  const res = await fetch(fallbackUrl.toString(), { headers: { Accept: 'application/json' } });
  if (!res.ok) throw new Error('Place search is temporarily unavailable.');
  const raw = await res.json();
  const results = (Array.isArray(raw) ? raw : [])
    .map((item) => {
      const lat = Number(item.lat);
      const lon = Number(item.lon);
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
      const addr = item.address || {};
      const label =
        addr.city || addr.town || addr.village || addr.municipality || item.name || String(item.display_name || q).split(',')[0];
      const cc = typeof addr.country_code === 'string' ? addr.country_code.toUpperCase() : 'UN';
      return {
        label: String(label).trim().slice(0, 60),
        displayName: String(item.display_name || label).trim().slice(0, 140),
        lat: Number(lat.toFixed(5)),
        lon: Number(lon.toFixed(5)),
        country: /^[A-Z]{2}$/.test(cc) ? cc : 'UN',
        region: String(addr.state || addr.region || addr.country || '').trim().slice(0, 48),
      };
    })
    .filter(Boolean);

  geocodeCache.set(cacheKey, results);
  return results;
}

export async function fetchRoadRoute(fromStop, toStop) {
  const key = `${fromStop.lon.toFixed(3)},${fromStop.lat.toFixed(3)}->${toStop.lon.toFixed(3)},${toStop.lat.toFixed(3)}`;
  if (routeCache.has(key)) return routeCache.get(key);

  const straightKm = haversineKm(fromStop.lat, fromStop.lon, toStop.lat, toStop.lon);
  // Skip road proxy for trans-oceanic or ultra-long segments
  if (straightKm > 4800 || straightKm < 0.3) {
    return { distanceKm: Number(straightKm.toFixed(1)), pts: null };
  }

  try {
    const qs = new URLSearchParams({
      fromLat: String(fromStop.lat),
      fromLon: String(fromStop.lon),
      toLat: String(toStop.lat),
      toLon: String(toStop.lon),
    });
    const res = await fetch(`/api/route?${qs.toString()}`, { headers: { Accept: 'application/json' } });
    if (res.ok) {
      const data = await res.json();
      if (Array.isArray(data?.pts) && data.pts.length >= 2) {
        const result = {
          distanceKm: Number.isFinite(Number(data.distanceKm)) ? Number(data.distanceKm) : Number((straightKm * 1.18).toFixed(1)),
          pts: data.pts,
        };
        routeCache.set(key, result);
        return result;
      }
    }
  } catch {
    // Graceful fallback below
  }

  // Fallback direct public OSRM (for static previews without serverless API)
  try {
    const url = `https://router.project-osrm.org/route/v1/driving/${fromStop.lon.toFixed(5)},${fromStop.lat.toFixed(5)};${toStop.lon.toFixed(5)},${toStop.lat.toFixed(5)}?overview=simplified&geometries=geojson`;
    const res = await fetch(url);
    if (res.ok) {
      const data = await res.json();
      const route = data?.routes?.[0];
      const raw = route?.geometry?.coordinates;
      if (Array.isArray(raw) && raw.length >= 2) {
        const step = Math.max(1, Math.ceil(raw.length / 200));
        const pts = raw.filter((_, idx) => idx % step === 0 || idx === raw.length - 1).map((p) => [Number(p[0].toFixed(5)), Number(p[1].toFixed(5))]);
        const result = {
          distanceKm: Number(((Number(route.distance) || straightKm * 1180) / 1000).toFixed(1)),
          pts,
        };
        routeCache.set(key, result);
        return result;
      }
    }
  } catch {
    // Fall through to curved geodesic fallback
  }

  return { distanceKm: Number((straightKm * 1.18).toFixed(1)), pts: null };
}
