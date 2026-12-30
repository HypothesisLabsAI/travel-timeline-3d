// Hardened OSRM routing proxy (Vercel Serverless Function)
// - GET only, strict coordinate bounds, allowlisted upstream host (SSRF-proof)
// - Arc-length downsampling to max 220 pts to keep payloads bounded & smooth
// - Best-effort sliding-window IP rate limit + 6s AbortController timeout

const OSRM_BASE = 'https://router.project-osrm.org/route/v1/driving/';
const MAX_POINTS = 220;
const RATE_WINDOW_MS = 60_000;
const RATE_MAX_REQ = 60;
const ipBuckets = new Map();

function checkRateLimit(ip) {
  const now = Date.now();
  if (ipBuckets.size > 2000) {
    for (const [k, v] of ipBuckets) {
      if (now - v.start > RATE_WINDOW_MS) ipBuckets.delete(k);
    }
  }
  const bucket = ipBuckets.get(ip);
  if (!bucket || now - bucket.start > RATE_WINDOW_MS) {
    ipBuckets.set(ip, { start: now, count: 1 });
    return true;
  }
  if (bucket.count >= RATE_MAX_REQ) return false;
  bucket.count += 1;
  return true;
}

function getClientIp(req) {
  const fwd = req.headers['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd.length > 0) {
    return fwd.split(',')[0].trim().slice(0, 64);
  }
  return req.socket?.remoteAddress || 'unknown';
}

function parseCoord(val, min, max) {
  const raw = Array.isArray(val) ? val[0] : val;
  if (raw === undefined || raw === null || raw === '') return null;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < min || n > max) return null;
  return n;
}

function resamplePoints(coords, maxPts) {
  if (coords.length <= maxPts) return coords;
  const cum = [0];
  for (let i = 1; i < coords.length; i++) {
    const dx = coords[i][0] - coords[i - 1][0];
    const dy = coords[i][1] - coords[i - 1][1];
    cum.push(cum[i - 1] + Math.hypot(dx, dy));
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
    const lon = coords[j][0] + (coords[j + 1][0] - coords[j][0]) * t;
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
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const fromLat = parseCoord(req.query?.fromLat, -85, 85);
  const fromLon = parseCoord(req.query?.fromLon, -180, 180);
  const toLat = parseCoord(req.query?.toLat, -85, 85);
  const toLon = parseCoord(req.query?.toLon, -180, 180);

  if (fromLat === null || fromLon === null || toLat === null || toLon === null) {
    return res.status(400).json({ error: 'Invalid coordinates' });
  }

  if (!checkRateLimit(getClientIp(req))) {
    res.setHeader('Retry-After', '60');
    return res.status(429).json({ error: 'Too many requests. Please wait a moment.' });
  }

  const coordsPath = `${fromLon.toFixed(5)},${fromLat.toFixed(5)};${toLon.toFixed(5)},${toLat.toFixed(5)}`;
  const url = `${OSRM_BASE}${coordsPath}?overview=full&geometries=geojson&steps=false`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6000);

  try {
    const upstream = await fetch(url, {
      method: 'GET',
      signal: controller.signal,
      headers: {
        'User-Agent': 'TravelTimeline3D/1.0 (https://github.com/HypothesisLabsAI/travel-timeline-3d)',
        Accept: 'application/json',
      },
    });
    if (!upstream.ok) {
      return res.status(502).json({ error: 'Routing service temporarily unavailable' });
    }
    const data = await upstream.json();
    const route = data?.routes?.[0];
    const rawCoords = route?.geometry?.coordinates;
    if (!Array.isArray(rawCoords) || rawCoords.length < 2) {
      return res.status(404).json({ error: 'No road route found between these places' });
    }

    const clean = rawCoords
      .filter((p) => Array.isArray(p) && p.length >= 2 && Number.isFinite(p[0]) && Number.isFinite(p[1]))
      .map((p) => [Number(p[0].toFixed(5)), Number(p[1].toFixed(5))]);

    const pts = resamplePoints(clean, MAX_POINTS);
    const distanceKm = Number(((Number(route.distance) || 0) / 1000).toFixed(1));

    res.setHeader('Cache-Control', 'public, s-maxage=604800, stale-while-revalidate=2592000');
    return res.status(200).json({ distanceKm, pts });
  } catch (err) {
    const isTimeout = err && err.name === 'AbortError';
    return res.status(isTimeout ? 504 : 502).json({
      error: isTimeout ? 'Routing request timed out' : 'Failed to reach routing service',
    });
  } finally {
    clearTimeout(timer);
  }
}
