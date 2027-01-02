// Hardened Nominatim geocoding proxy (Vercel Serverless Function)
// - GET only, same-origin / Fetch-Site guard, strict query sanitization
// - Allowlisted upstream host + redirect: 'error' (SSRF-proof)
// - Bounded upstream response read (256 KB max) + 6s AbortController timeout
// - Bounded fixed-window IP rate limit + CDN edge caching

import {
  createRateLimiter,
  getClientIp,
  isAllowedRequest,
  readJsonWithLimit,
  resolveUpstreamOrigin,
  setNoStore,
  toFiniteNumber,
} from './_lib/guard.js';

const UPSTREAM_HOST = `${resolveUpstreamOrigin(process.env.NOMINATIM_ORIGIN, 'https://nominatim.openstreetmap.org')}/search`;
const MAX_QUERY_LEN = 100;
const MAX_UPSTREAM_BYTES = 262_144;
const checkRateLimit = createRateLimiter({ maxReq: 30, windowMs: 60_000, maxBuckets: 5000 });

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

  const rawQ = Array.isArray(req.query?.q) ? req.query.q[0] : req.query?.q;
  if (typeof rawQ !== 'string') {
    setNoStore(res);
    return res.status(400).json({ error: 'Missing search query' });
  }

  const q = rawQ
    .replace(/[\u0000-\u001F\u007F]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_QUERY_LEN);

  if (q.length < 2) {
    setNoStore(res);
    return res.status(400).json({ error: 'Query must be at least 2 characters' });
  }

  if (!checkRateLimit(getClientIp(req))) {
    res.setHeader('Retry-After', '60');
    setNoStore(res);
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
      return res.status(502).json({ error: 'Geocoding service temporarily unavailable' });
    }
    const raw = await readJsonWithLimit(upstream, MAX_UPSTREAM_BYTES);
    if (!Array.isArray(raw)) {
      setNoStore(res);
      return res.status(502).json({ error: 'Unexpected geocoding response' });
    }

    const results = raw
      .slice(0, 6)
      .map((item) => {
        if (!item || typeof item !== 'object') return null;
        const lat = toFiniteNumber(item.lat);
        const lon = toFiniteNumber(item.lon);
        if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
        if (lat < -90 || lat > 90 || lon < -180 || lon > 180) return null;
        const addr = item.address && typeof item.address === 'object' ? item.address : {};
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
    setNoStore(res);
    if (err?.code === 'PAYLOAD_TOO_LARGE') {
      return res.status(413).json({ error: 'Upstream response too large' });
    }
    const isTimeout = err && err.name === 'AbortError';
    return res.status(isTimeout ? 504 : 502).json({
      error: isTimeout ? 'Geocoding request timed out' : 'Failed to reach geocoding service',
    });
  } finally {
    clearTimeout(timer);
  }
}
