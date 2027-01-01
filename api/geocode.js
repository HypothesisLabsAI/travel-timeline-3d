// Hardened Nominatim geocoding proxy (Vercel Serverless Function)
// - GET only, same-origin / Fetch-Site guard, strict query sanitization
// - Allowlisted upstream host + redirect: 'error' (SSRF-proof)
// - Bounded upstream response read (256 KB max) + 6s AbortController timeout
// - Best-effort sliding-window IP rate limit + CDN edge caching

const UPSTREAM_HOST = 'https://nominatim.openstreetmap.org/search';
const MAX_QUERY_LEN = 100;
const MAX_UPSTREAM_BYTES = 262_144;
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
    res.setHeader('Cache-Control', 'no-store');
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
      return res.status(502).json({ error: 'Geocoding service temporarily unavailable' });
    }
    const raw = await readJsonWithLimit(upstream, MAX_UPSTREAM_BYTES);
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
