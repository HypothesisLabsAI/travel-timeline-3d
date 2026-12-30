// Hardened Nominatim geocoding proxy (Vercel Serverless Function)
// - GET only, strict query sanitization, allowlisted upstream host (SSRF-proof)
// - Best-effort sliding-window IP rate limit + 6s AbortController timeout
// - CDN edge caching + minimal shaped response (no raw upstream leakage)

const UPSTREAM_HOST = 'https://nominatim.openstreetmap.org/search';
const MAX_QUERY_LEN = 100;
const RATE_WINDOW_MS = 60_000;
const RATE_MAX_REQ = 30;
const ipBuckets = new Map();

function checkRateLimit(ip) {
  const now = Date.now();
  // Prune occasionally to keep memory bounded in warm lambdas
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

export default async function handler(req, res) {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('X-Content-Type-Options', 'nosniff');

  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const rawQ = Array.isArray(req.query?.q) ? req.query.q[0] : req.query?.q;
  if (typeof rawQ !== 'string') {
    return res.status(400).json({ error: 'Missing search query' });
  }

  const q = rawQ.replace(/[\u0000-\u001F\u007F]/g, '').trim().slice(0, MAX_QUERY_LEN);
  if (q.length < 2) {
    return res.status(400).json({ error: 'Query must be at least 2 characters' });
  }

  if (!checkRateLimit(getClientIp(req))) {
    res.setHeader('Retry-After', '60');
    return res.status(429).json({ error: 'Too many requests. Please wait a moment.' });
  }

  const url = new URL(UPSTREAM_HOST);
  url.searchParams.set('q', q);
  url.searchParams.set('format', 'jsonv2');
  url.searchParams.set('addressdetails', '1');
  url.searchParams.set('limit', '6');
  url.searchParams.set('accept-language', 'en');

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6000);

  try {
    const upstream = await fetch(url.toString(), {
      method: 'GET',
      signal: controller.signal,
      headers: {
        'User-Agent': 'TravelTimeline3D/1.0 (https://github.com/HypothesisLabsAI/travel-timeline-3d)',
        Accept: 'application/json',
      },
    });
    if (!upstream.ok) {
      return res.status(502).json({ error: 'Geocoding service temporarily unavailable' });
    }
    const raw = await upstream.json();
    if (!Array.isArray(raw)) {
      return res.status(502).json({ error: 'Unexpected geocoding response' });
    }

    const results = raw
      .slice(0, 6)
      .map((item) => {
        const lat = Number(item.lat);
        const lon = Number(item.lon);
        if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
        if (lat < -90 || lat > 90 || lon < -180 || lon > 180) return null;
        const addr = item.address || {};
        const shortName =
          addr.city ||
          addr.town ||
          addr.village ||
          addr.municipality ||
          addr.state_district ||
          item.name ||
          (typeof item.display_name === 'string' ? item.display_name.split(',')[0] : '');
        const cc = typeof addr.country_code === 'string' ? addr.country_code.toUpperCase() : '';
        return {
          label: String(shortName || q).trim().slice(0, 60),
          displayName: String(item.display_name || shortName || q).trim().slice(0, 140),
          lat: Number(lat.toFixed(5)),
          lon: Number(lon.toFixed(5)),
          country: /^[A-Z]{2}$/.test(cc) ? cc : 'UN',
          region: String(addr.state || addr.region || addr.country || '').trim().slice(0, 48),
        };
      })
      .filter(Boolean);

    res.setHeader('Cache-Control', 'public, s-maxage=86400, stale-while-revalidate=604800');
    return res.status(200).json({ results });
  } catch (err) {
    const isTimeout = err && err.name === 'AbortError';
    return res.status(isTimeout ? 504 : 502).json({
      error: isTimeout ? 'Geocoding request timed out' : 'Failed to reach geocoding service',
    });
  } finally {
    clearTimeout(timer);
  }
}
