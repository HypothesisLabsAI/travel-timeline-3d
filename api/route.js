// Hardened OSRM routing proxy (Vercel Serverless Function)
// - GET only, same-origin / Fetch-Site guard, strict coordinate & distance bounds
// - Allowlisted upstream host + redirect: 'error' (SSRF-proof)
// - Bounded upstream response read (2.5 MB max) + 6s AbortController timeout
// - Arc-length downsampling to max 220 pts to keep payloads bounded & smooth

const OSRM_BASE = 'https://router.project-osrm.org/route/v1/driving/';
const MAX_POINTS = 220;
const MAX_STRAIGHT_KM = 4800;
const MAX_ROUTE_DISTANCE_KM = 12000;
const SIMPLIFY_ABOVE_KM = 1500;
const MAX_UPSTREAM_BYTES = 2_621_440;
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
  const vercelFwd = req.headers['x-vercel-forwarded-for'];
  if (typeof vercelFwd === 'string' && vercelFwd.trim().length > 0) {
    return vercelFwd.split(',')[0].trim().slice(0, 64);
  }
  const realIp = req.headers['x-real-ip'];
  if (typeof realIp === 'string' && realIp.trim().length > 0) {
    return realIp.trim().slice(0, 64);
  }
  const fwd = req.headers['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd.trim().length > 0) {
    // Prefer the rightmost edge-appended IP instead of client-spoofable leftmost value
    const parts = fwd.split(',').map((s) => s.trim()).filter(Boolean);
    if (parts.length > 0) return parts[parts.length - 1].slice(0, 64);
  }
  return String(req.socket?.remoteAddress || 'unknown').slice(0, 64);
}

function isAllowedRequest(req) {
  const fetchSite = String(req.headers['sec-fetch-site'] || '').toLowerCase();
  if (fetchSite === 'cross-site') return false;

  const origin = req.headers.origin;
  if (typeof origin === 'string' && origin.length > 0) {
    const reqHost = String(req.headers.host || '').trim().toLowerCase();
    if (!reqHost) return false;
    try {
      const parsed = new URL(origin);
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
      if (parsed.host.toLowerCase() !== reqHost) return false;
    } catch {
      return false;
    }
  }
  return true;
}

async function readJsonWithLimit(response, maxBytes) {
  const clHeader = response.headers?.get?.('content-length');
  if (clHeader) {
    const cl = Number(clHeader);
    if (Number.isFinite(cl) && cl > maxBytes) {
      const err = new Error('Upstream response too large');
      err.code = 'PAYLOAD_TOO_LARGE';
      throw err;
    }
  }

  let text;
  if (response.body && typeof response.body.getReader === 'function') {
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let total = 0;
    const chunks = [];
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        try {
          await reader.cancel();
        } catch {
          // ignore cancel errors
        }
        const err = new Error('Upstream response too large');
        err.code = 'PAYLOAD_TOO_LARGE';
        throw err;
      }
      chunks.push(decoder.decode(value, { stream: true }));
    }
    chunks.push(decoder.decode());
    text = chunks.join('');
  } else {
    text = await response.text();
    if (Buffer.byteLength(text, 'utf8') > maxBytes) {
      const err = new Error('Upstream response too large');
      err.code = 'PAYLOAD_TOO_LARGE';
      throw err;
    }
  }

  return JSON.parse(text);
}

function haversineKm(lat1, lon1, lat2, lon2) {
  const R = 6371.0;
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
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

  if (!isAllowedRequest(req)) {
    res.setHeader('Cache-Control', 'no-store');
    return res.status(403).json({ error: 'Cross-site requests are not allowed' });
  }

  const fromLat = parseCoord(req.query?.fromLat, -85, 85);
  const fromLon = parseCoord(req.query?.fromLon, -180, 180);
  const toLat = parseCoord(req.query?.toLat, -85, 85);
  const toLon = parseCoord(req.query?.toLon, -180, 180);

  if (fromLat === null || fromLon === null || toLat === null || toLon === null) {
    return res.status(400).json({ error: 'Invalid coordinates' });
  }

  const straightKm = haversineKm(fromLat, fromLon, toLat, toLon);
  if (!Number.isFinite(straightKm) || straightKm > MAX_STRAIGHT_KM) {
    return res.status(400).json({ error: `Route distance exceeds ${MAX_STRAIGHT_KM} km limit` });
  }

  if (!checkRateLimit(getClientIp(req))) {
    res.setHeader('Retry-After', '60');
    res.setHeader('Cache-Control', 'no-store');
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
      return res.status(502).json({ error: 'Routing service temporarily unavailable' });
    }
    const data = await readJsonWithLimit(upstream, MAX_UPSTREAM_BYTES);
    const route = data?.routes?.[0];
    const rawCoords = route?.geometry?.coordinates;
    if (!Array.isArray(rawCoords) || rawCoords.length < 2) {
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
      return res.status(404).json({ error: 'No valid road route coordinates found' });
    }

    const pts = resamplePoints(clean, MAX_POINTS);
    const rawDistKm = Number(route.distance) / 1000;
    const distanceKm = Number.isFinite(rawDistKm) && rawDistKm >= 0
      ? Number(Math.min(MAX_ROUTE_DISTANCE_KM, rawDistKm).toFixed(1))
      : Number(Math.min(MAX_ROUTE_DISTANCE_KM, straightKm * 1.18).toFixed(1));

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
