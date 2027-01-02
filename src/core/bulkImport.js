// Pure, zero-dependency bulk itinerary importer (Text/CSV, GPX, KML)
// Strictly bounded against oversized inputs and XML entity expansion (no DOMParser/XXE risk).

import { LIMITS, MONTHS_FULL, MONTHS_SHORT, TRAVEL_MODES } from './constants.js';
import { haversineKm } from './geoMath.js';

const MODE_SET = new Set(TRAVEL_MODES);
const MAX_ROWS = 240;

function stripControl(str, maxLen = 80) {
  return String(str || '').replace(/[\u0000-\u001F\u007F]/g, '').trim().slice(0, maxLen);
}

function decodeXmlEntities(str) {
  return String(str || '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function parseMonthIdx(raw) {
  if (raw === null || raw === undefined) return null;
  const s = stripControl(raw, 20).toUpperCase();
  if (!s) return null;
  const num = Number(s);
  if (Number.isInteger(num) && num >= 1 && num <= 12) return num - 1;
  const shortIdx = MONTHS_SHORT.indexOf(s.slice(0, 3));
  if (shortIdx >= 0) return shortIdx;
  const fullIdx = MONTHS_FULL.indexOf(s);
  if (fullIdx >= 0) return fullIdx;
  return null;
}

function parseMode(raw) {
  const s = stripControl(raw, 16).toLowerCase();
  if (s === 'plane' || s === 'air' || s === 'fly') return 'flight';
  if (s === 'rail' || s === 'metro') return 'train';
  if (s === 'coach') return 'bus';
  if (s === 'drive' || s === 'road' || s === 'taxi') return 'car';
  return MODE_SET.has(s) ? s : null;
}

function isValidCoord(lat, lon) {
  return Number.isFinite(lat) && Number.isFinite(lon) && lat >= -85 && lat <= 85 && lon >= -180 && lon <= 180;
}

function downsamplePoints(pts, maxPts) {
  if (pts.length <= maxPts) return pts;
  const out = [];
  for (let i = 0; i < maxPts; i++) {
    const idx = Math.round((i * (pts.length - 1)) / (maxPts - 1));
    out.push(pts[idx]);
  }
  return out;
}

/**
 * Parse GPX XML text safely into stop waypoints / track points.
 * Rejects DOCTYPE/ENTITY declarations to prevent XML entity attacks.
 */
export function parseGpxText(xmlText) {
  if (typeof xmlText !== 'string') throw new Error('GPX input must be text.');
  if (xmlText.length > LIMITS.MAX_IMPORT_BYTES) {
    throw new Error('GPX file exceeds the 1.5 MB import limit.');
  }
  if (/<!(?:DOCTYPE|ENTITY)\b/i.test(xmlText)) {
    throw new Error('Unsafe XML declarations are not allowed.');
  }

  const waypoints = [];
  const wptRe = /<wpt\b([^>]*)>([\s\S]*?)<\/wpt>/gi;
  let m;
  while ((m = wptRe.exec(xmlText)) !== null && waypoints.length < MAX_ROWS) {
    const attrs = m[1];
    const body = m[2];
    const latM = /\blat=["']([^"']+)["']/i.exec(attrs);
    const lonM = /\blon=["']([^"']+)["']/i.exec(attrs);
    const lat = latM ? Number(latM[1]) : NaN;
    const lon = lonM ? Number(lonM[1]) : NaN;
    if (!isValidCoord(lat, lon)) continue;
    const nameM = /<name[^>]*>([\s\S]*?)<\/name>/i.exec(body);
    const label = stripControl(decodeXmlEntities(nameM ? nameM[1].replace(/<[^>]*>/g, '') : ''), LIMITS.MAX_LABEL_LEN) || `Stop ${waypoints.length + 1}`;
    waypoints.push({ label, lat: Number(lat.toFixed(5)), lon: Number(lon.toFixed(5)), mode: null, monthIdx: 0 });
  }

  if (waypoints.length >= 2) {
    return { format: 'gpx', needsGeocoding: false, stops: waypoints.slice(0, LIMITS.MAX_STOPS_PER_TRIP) };
  }

  // Fallback to <trkpt> trackpoints if fewer than 2 named waypoints exist
  const trkPts = [];
  const trkRe = /<trkpt\b([^>]*)\/?\s*>/gi;
  while ((m = trkRe.exec(xmlText)) !== null && trkPts.length < 5000) {
    const attrs = m[1];
    const latM = /\blat=["']([^"']+)["']/i.exec(attrs);
    const lonM = /\blon=["']([^"']+)["']/i.exec(attrs);
    const lat = latM ? Number(latM[1]) : NaN;
    const lon = lonM ? Number(lonM[1]) : NaN;
    if (isValidCoord(lat, lon)) trkPts.push([Number(lon.toFixed(5)), Number(lat.toFixed(5))]);
  }
  if (trkPts.length >= 2) {
    const sampled = downsamplePoints(trkPts, Math.min(LIMITS.MAX_STOPS_PER_TRIP, 8));
    return {
      format: 'gpx',
      needsGeocoding: false,
      stops: sampled.map(([lon, lat], i) => ({
        label: i === 0 ? 'Track Start' : i === sampled.length - 1 ? 'Track End' : `Point ${i + 1}`,
        lat,
        lon,
        mode: i === 0 ? 'car' : haversineKm(sampled[i - 1][1], sampled[i - 1][0], lat, lon) > 650 ? 'flight' : 'car',
        monthIdx: 0,
      })),
      routePts: downsamplePoints(trkPts, LIMITS.MAX_ROUTE_PTS),
    };
  }

  throw new Error('No valid GPX waypoints or track points found.');
}

/**
 * Parse KML XML text safely into Placemark stops.
 */
export function parseKmlText(xmlText) {
  if (typeof xmlText !== 'string') throw new Error('KML input must be text.');
  if (xmlText.length > LIMITS.MAX_IMPORT_BYTES) {
    throw new Error('KML file exceeds the 1.5 MB import limit.');
  }
  if (/<!(?:DOCTYPE|ENTITY)\b/i.test(xmlText)) {
    throw new Error('Unsafe XML declarations are not allowed.');
  }

  const stops = [];
  const pmRe = /<Placemark\b[^>]*>([\s\S]*?)<\/Placemark>/gi;
  let m;
  while ((m = pmRe.exec(xmlText)) !== null && stops.length < LIMITS.MAX_STOPS_PER_TRIP) {
    const body = m[1];
    const coordM = /<coordinates[^>]*>([\s\S]*?)<\/coordinates>/i.exec(body);
    if (!coordM) continue;
    const firstTuple = coordM[1].trim().split(/\s+/)[0];
    if (!firstTuple) continue;
    const parts = firstTuple.split(',');
    const lon = Number(parts[0]);
    const lat = Number(parts[1]);
    if (!isValidCoord(lat, lon)) continue;
    const nameM = /<name[^>]*>([\s\S]*?)<\/name>/i.exec(body);
    const label = stripControl(decodeXmlEntities(nameM ? nameM[1].replace(/<[^>]*>/g, '') : ''), LIMITS.MAX_LABEL_LEN) || `Stop ${stops.length + 1}`;
    stops.push({ label, lat: Number(lat.toFixed(5)), lon: Number(lon.toFixed(5)), mode: null, monthIdx: 0 });
  }

  if (stops.length < 2) {
    throw new Error('Found fewer than 2 valid KML Placemark coordinates.');
  }
  return { format: 'kml', needsGeocoding: false, stops };
}

/**
 * Parse pasted CSV or newline text rows:
 * Supports:
 *   City
 *   City, Mode
 *   City, Mode, Month
 *   City, Mode, Month, Lat, Lon
 */
export function parseTextItinerary(rawText) {
  if (typeof rawText !== 'string') throw new Error('Input must be text.');
  if (rawText.length > LIMITS.MAX_IMPORT_BYTES) {
    throw new Error('Input exceeds the 1.5 MB limit.');
  }

  const lines = rawText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'));

  if (lines.length === 0) {
    throw new Error('Paste at least 2 cities or upload a CSV/GPX/KML file.');
  }

  const rows = [];
  for (let i = 0; i < lines.length && rows.length < LIMITS.MAX_TOTAL_LEGS + 1; i++) {
    const line = lines[i];
    // Skip obvious CSV header row
    if (i === 0 && /^(city|place|stop|location)\s*(,|\t|$)/i.test(line)) continue;
    const cols = line.split(/[,\t;]+/).map((c) => stripControl(c.replace(/^["']|["']$/g, ''), LIMITS.MAX_LABEL_LEN));
    const label = cols[0];
    if (!label || label.length < 2) continue;

    let mode = null;
    let monthIdx = null;
    let lat = NaN;
    let lon = NaN;

    for (let c = 1; c < cols.length; c++) {
      const val = cols[c];
      if (!val) continue;
      if (mode === null && parseMode(val)) {
        mode = parseMode(val);
      } else if (monthIdx === null && parseMonthIdx(val) !== null) {
        monthIdx = parseMonthIdx(val);
      } else if (!Number.isFinite(lat) && Number.isFinite(Number(val)) && Number(val) >= -85 && Number(val) <= 85) {
        lat = Number(val);
      } else if (Number.isFinite(lat) && !Number.isFinite(lon) && Number.isFinite(Number(val)) && Number(val) >= -180 && Number(val) <= 180) {
        lon = Number(val);
      }
    }

    rows.push({
      label,
      mode: mode || 'car',
      monthIdx,
      lat: isValidCoord(lat, lon) ? Number(lat.toFixed(5)) : null,
      lon: isValidCoord(lat, lon) ? Number(lon.toFixed(5)) : null,
    });
  }

  if (rows.length < 2) {
    throw new Error('Could not find at least 2 valid stops.');
  }

  const needsGeocoding = rows.some((r) => r.lat === null || r.lon === null);
  return { format: 'text', needsGeocoding, stops: rows.slice(0, LIMITS.MAX_STOPS_PER_TRIP) };
}

export function detectAndParseBulkInput(rawText, filename = '') {
  const lower = String(filename || '').toLowerCase();
  const trimmed = String(rawText || '').trim();
  if (lower.endsWith('.gpx') || /<gpx\b/i.test(trimmed)) return parseGpxText(rawText);
  if (lower.endsWith('.kml') || /<kml\b/i.test(trimmed)) return parseKmlText(rawText);
  return parseTextItinerary(rawText);
}
