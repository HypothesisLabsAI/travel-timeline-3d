// Hardened OSRM routing proxy (Vercel Serverless Function)
// - GET only, same-origin / Fetch-Site guard, strict coordinate & distance bounds
// - Allowlisted upstream host + redirect: 'error' (SSRF-proof)
// - Bounded upstream response read (2.5 MB max) + 6s AbortController timeout
// - Arc-length downsampling to max 220 pts with antimeridian & latitude scaling

import {
  createRateLimiter,
  getClientIp,
  haversineKm,
  isAllowedRequest,
  readJsonWithLimit,
  resolveUpstreamOrigin,
  setNoStore,
  toFiniteNumber,
} from './_lib/guard.js';

const OSRM_BASE = `${resolveUpstreamOrigin(process.env.OSRM_ORIGIN, 'https://router.project-osrm.org')}/route/v1/driving/`;
const MAX_POINTS = 220;
const MAX_STRAIGHT_KM = 4800;
const MAX_ROUTE_DISTANCE_KM = 12000;
const SIMPLIFY_ABOVE_KM = 1500;
const MAX_UPSTREAM_BYTES = 2_621_440;
const checkRateLimit = createRateLimiter({ maxReq: 60, windowMs: 60_000, maxBuckets: 5000 });

function parseCoord(val, min, max) {
  const raw = Array.isArray(val) ? val[0] : val;
  const n = toFiniteNumber(raw);
  if (!Number.isFinite(n) || n < min || n > max) return null;
  return n;
}

function wrapLonDelta(dx) {
  return ((dx + 540) % 360) - 180;
}

function normalizeLon(lon) {
  if (lon >= -180 && lon <= 180) return lon;
  return ((lon + 540) % 360) - 180;
}

function resamplePoints(coords, maxPts) {
  if (coords.length <= maxPts) return coords;
  const cum = [0];
  const deltas = [];
  for (let i = 1; i < coords.length; i++) {
    const dLon = wrapLonDelta(coords[i][0] - coords[i - 1][0]);
    const dLat = coords[i][1] - coords[i - 1][1];
    const avgLatRad = ((coords[i][1] + coords[i - 1][1]) / 2) * (Math.PI / 180);
    deltas.push(dLon);
    cum.push(cum[i - 1] + Math.hypot(dLon * Math.cos(avgLatRad), dLat));
  }
  const total = cum[cum.length - 1];
  if (total <= 0) return [coords[0], coords[coords.length - 1]];

  const out = [];
  let j = 0;
  for (let i = 0; i < maxPts; i++) {
    const target = (total * i) / (maxPts - 1);
    while (j < cum.length - 2 && cum[j + 1] < target) j++;
    const segLen = cum[j + 1] - cum[j] || 1;
    const t = Math.max(0, Math.min(1, (target - cum[j]) / segLen));
    const lon = normalizeLon(coords[j][0] + deltas[j] * t);
    const lat = coords[j][1] + (coords[j + 1][1] - coords[j][1]) * t;
    out.push([Number(lon.toFixed(5)), Number(lat.toFixed(5))]);
  }
  return out;
}

export default async function handler(req, res) {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('X-Content-Type-Options', 'nosniff');

  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    setNoStore(res);
    return res.status(405).json({ error: 'Method not allowed' });
  }

  if (!isAllowedRequest(req)) {
    setNoStore(res);
    return res.status(403).json({ error: 'Cross-site requests are not allowed' });
  }

  const fromLat = parseCoord(req.query?.fromLat, -85, 85);
  const fromLon = parseCoord(req.query?.fromLon, -180, 180);
  const toLat = parseCoord(req.query?.toLat, -85, 85);
  const toLon = parseCoord(req.query?.toLon, -180, 180);

  if (fromLat === null || fromLon === null || toLat === null || toLon === null) {
    setNoStore(res);
    return res.status(400).json({ error: 'Invalid coordinates' });
  }

  const straightKm = haversineKm(fromLat, fromLon, toLat, toLon);
  if (!Number.isFinite(straightKm) || straightKm > MAX_STRAIGHT_KM) {
    setNoStore(res);
    return res.status(400).json({ error: `Route distance exceeds ${MAX_STRAIGHT_KM} km limit` });
  }

  if (!checkRateLimit(getClientIp(req))) {
    res.setHeader('Retry-After', '60');
    setNoStore(res);
    return res.status(429).json({ error: 'Too many requests. Please wait a moment.' });
  }

  const overview = straightKm > SIMPLIFY_ABOVE_KM ? 'simplified' : 'full';
  const coordsPath = `${fromLon.toFixed(5)},${fromLat.toFixed(5)};${toLon.toFixed(5)},${toLat.toFixed(5)}`;
  const url = `${OSRM_BASE}${coordsPath}?overview=${overview}&geometries=geojson&steps=false`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6000);

  try {
    const upstream = await fetch(url, {
      method: 'GET',
      redirect: 'error',
      signal: controller.signal,
      headers: {
        'User-Agent': 'TravelTimeline3D/1.0 (https://github.com/HypothesisLabsAI/travel-timeline-3d)',
        Accept: 'application/json',
      },
    });
    if (!upstream.ok) {
      try {
        await upstream.body?.cancel?.();
      } catch {
        // ignore cancel errors
      }
      setNoStore(res);
      return res.status(502).json({ error: 'Routing service temporarily unavailable' });
    }
    const data = await readJsonWithLimit(upstream, MAX_UPSTREAM_BYTES);
    const route = data?.routes?.[0];
    const rawCoords = route?.geometry?.coordinates;
    if (!Array.isArray(rawCoords) || rawCoords.length < 2) {
      setNoStore(res);
      return res.status(404).json({ error: 'No road route found between these places' });
    }

    const clean = rawCoords
      .filter(
        (p) =>
          Array.isArray(p) &&
          p.length >= 2 &&
          Number.isFinite(p[0]) &&
          Number.isFinite(p[1]) &&
          p[0] >= -180 &&
          p[0] <= 180 &&
          p[1] >= -85 &&
          p[1] <= 85
      )
      .map((p) => [Number(p[0].toFixed(5)), Number(p[1].toFixed(5))]);

    if (clean.length < 2) {
      setNoStore(res);
      return res.status(404).json({ error: 'No valid road route coordinates found' });
    }

    const pts = resamplePoints(clean, MAX_POINTS);
    const rawDistMeters = toFiniteNumber(route.distance);
    const rawDistKm = rawDistMeters > 0 ? rawDistMeters / 1000 : NaN;
    const distanceKm = Number.isFinite(rawDistKm) && rawDistKm > 0
      ? Number(Math.min(MAX_ROUTE_DISTANCE_KM, rawDistKm).toFixed(1))
      : Number(Math.min(MAX_ROUTE_DISTANCE_KM, straightKm * 1.18).toFixed(1));

    res.setHeader('Cache-Control', 'public, s-maxage=604800, stale-while-revalidate=2592000');
    return res.status(200).json({ distanceKm, pts });
  } catch (err) {
    setNoStore(res);
    if (err?.code === 'PAYLOAD_TOO_LARGE') {
      return res.status(413).json({ error: 'Upstream response too large' });
    }
    const isTimeout = err && err.name === 'AbortError';
    return res.status(isTimeout ? 504 : 502).json({
      error: isTimeout ? 'Routing request timed out' : 'Failed to reach routing service',
    });
  } finally {
    clearTimeout(timer);
  }
}
