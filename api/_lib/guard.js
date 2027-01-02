// Shared security, rate-limiting, validation, and upstream read helpers for Vercel API routes

export function setNoStore(res) {
  res.setHeader('Cache-Control', 'no-store');
}

export function resolveUpstreamOrigin(rawEnv, fallbackOrigin) {
  if (typeof rawEnv !== 'string' || !rawEnv.trim()) return fallbackOrigin;
  try {
    const parsed = new URL(rawEnv.trim());
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
      return fallbackOrigin;
    }
    return parsed.origin;
  } catch {
    return fallbackOrigin;
  }
}

export function toFiniteNumber(val) {
  if (val === null || val === undefined || typeof val === 'boolean') return NaN;
  if (typeof val === 'string') {
    if (val.trim().length === 0) return NaN;
    const n = Number(val);
    return Number.isFinite(n) ? n : NaN;
  }
  if (typeof val === 'number') {
    return Number.isFinite(val) ? val : NaN;
  }
  return NaN;
}

export function haversineKm(lat1, lon1, lat2, lon2) {
  const R = 6371.0;
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const rawA =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  const a = Math.max(0, Math.min(1, rawA));
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export function createRateLimiter({ maxReq, windowMs = 60_000, maxBuckets = 5000 }) {
  const buckets = new Map();
  const pruneIntervalMs = Math.min(5_000, windowMs);
  let lastPrune = 0;

  function pruneExpired(now) {
    lastPrune = now;
    for (const [k, v] of buckets) {
      if (now - v.start > windowMs) buckets.delete(k);
    }
  }

  return function checkRateLimit(ip) {
    const now = Date.now();
    const key = typeof ip === 'string' && ip.length > 0 ? ip.slice(0, 64) : 'unknown';

    if (buckets.size > 2000 && now - lastPrune >= pruneIntervalMs) {
      pruneExpired(now);
    }

    const bucket = buckets.get(key);
    if (!bucket || now - bucket.start > windowMs) {
      if (bucket) buckets.delete(key);

      if (buckets.size >= maxBuckets) {
        if (now - lastPrune >= pruneIntervalMs) {
          pruneExpired(now);
        }
        while (buckets.size >= maxBuckets) {
          const oldestKey = buckets.keys().next().value;
          if (oldestKey === undefined) break;
          buckets.delete(oldestKey);
        }
      }

      buckets.set(key, { start: now, count: 1 });
      return true;
    }

    if (bucket.count >= maxReq) return false;
    bucket.count += 1;
    return true;
  };
}

export function getClientIp(req) {
  const headers = req?.headers || {};
  const vercelFwd = headers['x-vercel-forwarded-for'];
  if (typeof vercelFwd === 'string' && vercelFwd.trim().length > 0) {
    return vercelFwd.split(',')[0].trim().slice(0, 64);
  }
  const realIp = headers['x-real-ip'];
  if (typeof realIp === 'string' && realIp.trim().length > 0) {
    return realIp.trim().slice(0, 64);
  }
  const fwd = headers['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd.trim().length > 0) {
    // Prefer the rightmost edge-appended IP instead of client-spoofable leftmost value
    const parts = fwd.split(',').map((s) => s.trim()).filter(Boolean);
    if (parts.length > 0) return parts[parts.length - 1].slice(0, 64);
  }
  return String(req?.socket?.remoteAddress || 'unknown').slice(0, 64);
}

export function isAllowedRequest(req) {
  const headers = req?.headers || {};
  const rawFetchSite = headers['sec-fetch-site'];
  if (Array.isArray(rawFetchSite)) return false;
  const fetchSite = String(rawFetchSite || '').trim().toLowerCase();
  if (fetchSite === 'cross-site') return false;

  const origin = headers.origin;
  if (Array.isArray(origin)) return false;
  if (typeof origin === 'string' && origin.length > 0) {
    const rawHost = headers.host;
    if (Array.isArray(rawHost)) return false;
    const reqHost = String(rawHost || '').trim().toLowerCase();
    if (!reqHost) return false;
    try {
      const parsedOrigin = new URL(origin);
      if (parsedOrigin.protocol !== 'https:' && parsedOrigin.protocol !== 'http:') return false;

      const rawProto = headers['x-forwarded-proto'];
      if (Array.isArray(rawProto)) return false;
      if (typeof rawProto === 'string') {
        const expectedProto = `${rawProto.split(',')[0].trim().toLowerCase()}:`;
        if (
          (expectedProto === 'http:' || expectedProto === 'https:') &&
          parsedOrigin.protocol !== expectedProto
        ) {
          return false;
        }
      }

      const parsedHost = new URL(`${parsedOrigin.protocol}//${reqHost}`);
      if (
        parsedHost.pathname !== '/' ||
        parsedHost.search ||
        parsedHost.hash ||
        parsedHost.username ||
        parsedHost.password
      ) {
        return false;
      }

      if (parsedOrigin.host.toLowerCase() !== parsedHost.host.toLowerCase()) return false;
    } catch {
      return false;
    }
  }
  return true;
}

export async function readJsonWithLimit(response, maxBytes) {
  const clHeader = response.headers?.get?.('content-length');
  if (clHeader) {
    const cl = toFiniteNumber(clHeader);
    if (Number.isFinite(cl) && cl > maxBytes) {
      try {
        await response.body?.cancel?.();
      } catch {
        // ignore cancel errors
      }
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
