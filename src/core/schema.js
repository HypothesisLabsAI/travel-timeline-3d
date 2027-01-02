import {
  LIMITS,
  TRAVEL_MODES,
  TRIP_PALETTE,
  MONUMENT_OPTIONS,
  LINE_STYLE_MODES,
  LINE_STYLE_OVERRIDES,
  ASPECT_RATIOS,
  DISTANCE_UNITS,
  GLOBE_THEMES,
  LIGHTING_MOODS,
} from './constants.js';
import { haversineKm } from './geoMath.js';

const HEX_RE = /^#[0-9a-fA-F]{6}$/;
const CC_RE = /^[A-Z]{2}$/;
const ALLOWED_MONUMENTS = new Set(MONUMENT_OPTIONS.map((m) => m.id));
const ALLOWED_LINE_MODES = new Set(LINE_STYLE_MODES.map((m) => m.id));
const ALLOWED_LINE_OVERRIDES = new Set(LINE_STYLE_OVERRIDES.map((m) => m.id));
const ALLOWED_ASPECT_RATIOS = new Set(ASPECT_RATIOS.map((a) => a.id));
const ALLOWED_DISTANCE_UNITS = new Set(DISTANCE_UNITS.map((u) => u.id));
const ALLOWED_GLOBE_THEMES = new Set(GLOBE_THEMES.map((t) => t.id));
const ALLOWED_LIGHTING_MOODS = new Set(LIGHTING_MOODS.map((m) => m.id));

export function cleanText(value, maxLen, fallback = '') {
  if (typeof value !== 'string') return fallback;
  const cleaned = value.replace(/[\u0000-\u001F\u007F]/g, '').trim().slice(0, maxLen);
  return cleaned || fallback;
}

export function cleanId(value, fallbackPrefix = 'id') {
  if (typeof value === 'string' && /^[a-zA-Z0-9_-]{1,36}$/.test(value)) return value;
  return `${fallbackPrefix}_${Math.random().toString(36).slice(2, 9)}`;
}

export function cleanColor(value, idx = 0) {
  if (typeof value === 'string' && HEX_RE.test(value)) return value.toUpperCase();
  return TRIP_PALETTE[idx % TRIP_PALETTE.length];
}

function toFiniteNumber(val) {
  if (typeof val === 'number') {
    return Number.isFinite(val) ? val : NaN;
  }
  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (!trimmed) return NaN;
    const n = Number(trimmed);
    return Number.isFinite(n) ? n : NaN;
  }
  return NaN;
}

export function cleanCoord(val, min, max, fallback = 0) {
  const n = toFiniteNumber(val);
  if (!Number.isFinite(n)) return fallback;
  return Number(Math.max(min, Math.min(max, n)).toFixed(5));
}

export function cleanMode(value) {
  return TRAVEL_MODES.includes(value) ? value : 'car';
}

export function cleanCountry(value) {
  const cc = typeof value === 'string' ? value.toUpperCase().trim() : '';
  return CC_RE.test(cc) ? cc : 'UN';
}

export function cleanMonument(value) {
  if (typeof value !== 'string') return '';
  return ALLOWED_MONUMENTS.has(value) ? value : '';
}

function cleanRoutePts(pts) {
  if (!Array.isArray(pts) || pts.length < 2) return null;
  const maxPts = LIMITS.MAX_ROUTE_PTS;
  const count = Math.min(pts.length, maxPts);
  const out = [];
  for (let i = 0; i < count; i++) {
    const idx = count === 1 ? 0 : Math.round((i * (pts.length - 1)) / (count - 1));
    const p = pts[idx];
    if (!Array.isArray(p) || p.length < 2) continue;
    const lon = toFiniteNumber(p[0]);
    const lat = toFiniteNumber(p[1]);
    if (!Number.isFinite(lon) || !Number.isFinite(lat)) continue;
    if (lon < -180 || lon > 180 || lat < -85 || lat > 85) continue;
    out.push([Number(lon.toFixed(5)), Number(lat.toFixed(5))]);
  }
  return out.length >= 2 ? out : null;
}

function makeUniqueId(rawId, fallbackPrefix, seenSet) {
  let id = cleanId(rawId, fallbackPrefix);
  if (seenSet.has(id)) {
    const base = id.slice(0, 28);
    let n = 2;
    do {
      id = `${base}_${n}`;
      n += 1;
    } while (seenSet.has(id));
  }
  seenSet.add(id);
  return id;
}

export function validatePlan(raw) {
  if (!raw || typeof raw !== 'object') {
    throw new Error('Plan must be a valid JSON object.');
  }
  if (typeof raw.version === 'number' && raw.version > 2) {
    throw new Error(`Unsupported plan schema version (${raw.version}).`);
  }

  const yearNum = Math.round(toFiniteNumber(raw.year));
  const year = Number.isFinite(yearNum) && yearNum >= 1950 && yearNum <= 2100 ? yearNum : new Date().getFullYear();

  const durNum = toFiniteNumber(raw.durationSec);
  const durationSec = Number.isFinite(durNum)
    ? Math.max(LIMITS.MIN_DURATION_SEC, Math.min(LIMITS.MAX_DURATION_SEC, Math.round(durNum)))
    : LIMITS.DEFAULT_DURATION_SEC;

  const title = cleanText(raw.title, LIMITS.MAX_TITLE_LEN, `My ${year}`);
  const eyebrow = cleanText(raw.eyebrow, LIMITS.MAX_TITLE_LEN, `MY ${year}, IN MOTION`);
  const useRoadRoutes = raw.useRoadRoutes !== false;
  const showMonuments = raw.showMonuments !== false;
  const vehicleScaleRaw = toFiniteNumber(raw.vehicleScale);
  const vehicleScale = Number.isFinite(vehicleScaleRaw)
    ? Math.max(0.6, Math.min(1.6, Number(vehicleScaleRaw.toFixed(2))))
    : 1.05;

  const lineThicknessRaw = toFiniteNumber(raw.lineThickness);
  const lineThickness = Number.isFinite(lineThicknessRaw)
    ? Math.max(0.5, Math.min(2.2, Number(lineThicknessRaw.toFixed(2))))
    : 1.0;

  const lineStyleMode = typeof raw.lineStyleMode === 'string' && ALLOWED_LINE_MODES.has(raw.lineStyleMode)
    ? raw.lineStyleMode
    : 'by_mode';

  const cometTail = raw.cometTail !== false;
  const fanOutCorridors = raw.fanOutCorridors !== false;
  const arrivalShockwaves = raw.arrivalShockwaves !== false;
  const showRouteBreadcrumb = raw.showRouteBreadcrumb !== false;
  const showModeLegend = raw.showModeLegend !== false;
  const outroReplayWave = raw.outroReplayWave !== false;
  const ambientMood = raw.ambientMood !== false;
  const aspectRatio =
    typeof raw.aspectRatio === 'string' && ALLOWED_ASPECT_RATIOS.has(raw.aspectRatio)
      ? raw.aspectRatio
      : '9:16';
  const distanceUnit =
    typeof raw.distanceUnit === 'string' && ALLOWED_DISTANCE_UNITS.has(raw.distanceUnit)
      ? raw.distanceUnit
      : 'km';
  const globeTheme =
    typeof raw.globeTheme === 'string' && ALLOWED_GLOBE_THEMES.has(raw.globeTheme)
      ? raw.globeTheme
      : 'midnight';
  const lightingMood =
    typeof raw.lightingMood === 'string' && ALLOWED_LIGHTING_MOODS.has(raw.lightingMood)
      ? raw.lightingMood
      : 'auto';
  const showSafeZones = raw.showSafeZones === true;
  const outroWatermark = cleanText(raw.outroWatermark, 32, '');

  const rawTrips = Array.isArray(raw.trips) ? raw.trips.slice(0, LIMITS.MAX_TRIPS) : [];
  const seenTripIds = new Set();
  const seenStopIds = new Set();
  let legCounter = 0;

  const trips = rawTrips.map((t, ti) => {
    const monthNum = Math.round(toFiniteNumber(t?.monthIdx));
    const monthIdx = Number.isFinite(monthNum) && monthNum >= 0 && monthNum <= 11 ? monthNum : Math.min(11, ti * 2);
    const rawStops = Array.isArray(t?.stops) ? t.stops.slice(0, LIMITS.MAX_STOPS_PER_TRIP) : [];
    const lineStyle = typeof t?.lineStyle === 'string' && ALLOWED_LINE_OVERRIDES.has(t.lineStyle) ? t.lineStyle : '';

    const stops = [];
    for (let si = 0; si < rawStops.length; si++) {
      if (stops.length > 0 && legCounter >= LIMITS.MAX_TOTAL_LEGS) break;
      if (stops.length > 0) legCounter += 1;
      const s = rawStops[si];
      const mode = stops.length === 0 ? 'car' : cleanMode(s?.mode);
      const pts = stops.length === 0 || mode === 'flight' ? null : cleanRoutePts(s?.routePts);
      const distNum = toFiniteNumber(s?.distanceKm);
      const distanceKm = Number.isFinite(distNum) && distNum >= 0 && distNum <= 45000 ? Number(distNum.toFixed(1)) : null;

      stops.push({
        id: makeUniqueId(s?.id, 'stop', seenStopIds),
        label: cleanText(s?.label, LIMITS.MAX_LABEL_LEN, `Stop ${si + 1}`),
        lat: cleanCoord(s?.lat, -85, 85, 0),
        lon: cleanCoord(s?.lon, -180, 180, 0),
        country: cleanCountry(s?.country),
        monument: cleanMonument(s?.monument),
        mode,
        routePts: pts,
        distanceKm,
      });
    }

    return {
      id: makeUniqueId(t?.id, 'trip', seenTripIds),
      name: cleanText(t?.name, LIMITS.MAX_TRIP_NAME_LEN, `TRIP ${String(ti + 1).padStart(2, '0')}`),
      monthIdx,
      color: cleanColor(t?.color, ti),
      lineStyle,
      stops,
    };
  });

  if (trips.length === 0) {
    throw new Error('Plan must include at least one trip.');
  }

  return {
    version: 2,
    eyebrow,
    title,
    year,
    durationSec,
    useRoadRoutes,
    showMonuments,
    vehicleScale,
    lineThickness,
    lineStyleMode,
    cometTail,
    fanOutCorridors,
    arrivalShockwaves,
    showRouteBreadcrumb,
    showModeLegend,
    outroReplayWave,
    ambientMood,
    aspectRatio,
    distanceUnit,
    globeTheme,
    lightingMood,
    showSafeZones,
    outroWatermark,
    trips,
  };
}

export function computePlanStats(plan) {
  let totalKm = 0;
  let totalLegs = 0;
  const placeSet = new Set();
  const countrySet = new Set();
  const modeSet = new Set();

  const activeTrips = plan.trips.filter((t) => t.stops.length >= 2);
  for (const trip of activeTrips) {
    trip.stops.forEach((s, i) => {
      placeSet.add(`${s.label.toLowerCase()}|${s.lat.toFixed(2)}|${s.lon.toFixed(2)}`);
      if (s.country && s.country !== 'UN') countrySet.add(s.country);
      if (i > 0) {
        const prev = trip.stops[i - 1];
        totalLegs += 1;
        modeSet.add(s.mode);
        const fallbackDist = haversineKm(prev.lat, prev.lon, s.lat, s.lon) * (s.mode === 'flight' ? 1 : 1.18);
        totalKm += typeof s.distanceKm === 'number' && s.distanceKm > 0 ? s.distanceKm : fallbackDist;
      }
    });
  }

  return {
    totalKm: Math.round(totalKm),
    totalLegs,
    totalPlaces: placeSet.size,
    totalTrips: activeTrips.length,
    totalCountries: countrySet.size,
    totalModes: modeSet.size,
  };
}

// Shareable URL hash (strips heavy routePts so links stay compact & private)
export function encodePlanToHash(plan) {
  const compact = {
    v: 2,
    e: plan.eyebrow,
    t: plan.title,
    y: plan.year,
    d: plan.durationSec,
    r: plan.useRoadRoutes ? 1 : 0,
    m: plan.showMonuments ? 1 : 0,
    s: plan.vehicleScale,
    lt: plan.lineThickness,
    lm: plan.lineStyleMode,
    fx: [
      plan.cometTail ? 1 : 0,
      plan.fanOutCorridors ? 1 : 0,
      plan.arrivalShockwaves ? 1 : 0,
      plan.showRouteBreadcrumb ? 1 : 0,
      plan.showModeLegend ? 1 : 0,
      plan.outroReplayWave ? 1 : 0,
      plan.ambientMood ? 1 : 0,
    ].join(''),
    ar: plan.aspectRatio || '9:16',
    du: plan.distanceUnit || 'km',
    gt: plan.globeTheme || 'midnight',
    md: plan.lightingMood || 'auto',
    wm: plan.outroWatermark || '',
    trips: plan.trips.map((trip) => ({
      n: trip.name,
      mi: trip.monthIdx,
      c: trip.color,
      ls: trip.lineStyle || '',
      st: trip.stops.map((stop, idx) => {
        const row = [
          stop.label,
          Number(stop.lat.toFixed(4)),
          Number(stop.lon.toFixed(4)),
          stop.country,
          stop.monument || '',
        ];
        if (idx > 0) row.push(stop.mode);
        return row;
      }),
    })),
  };
  const json = JSON.stringify(compact);
  const bytes = new TextEncoder().encode(json);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  const b64 = btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  if (b64.length > LIMITS.MAX_HASH_CHARS) {
    throw new Error('Plan is too large for a share link. Use JSON export instead.');
  }
  return `#plan=${b64}`;
}

export function decodePlanFromHash(hashStr) {
  if (typeof hashStr !== 'string' || !hashStr.startsWith('#plan=')) return null;
  const b64 = hashStr.slice(6);
  if (!b64 || b64.length > LIMITS.MAX_HASH_CHARS || !/^[A-Za-z0-9_-]+$/.test(b64)) return null;
  try {
    const padded = b64.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((b64.length + 3) % 4);
    const bin = atob(padded);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const parsed = JSON.parse(new TextDecoder().decode(bytes));
    if (!parsed || !Array.isArray(parsed.trips)) return null;
    if (typeof parsed.v === 'number' && parsed.v > 2) {
      throw new Error(`Unsupported plan schema version (${parsed.v}).`);
    }
    const fx = typeof parsed.fx === 'string' ? parsed.fx : '1111111';
    const expanded = {
      version: parsed.v,
      eyebrow: parsed.e,
      title: parsed.t,
      year: parsed.y,
      durationSec: parsed.d,
      useRoadRoutes: parsed.r !== 0,
      showMonuments: parsed.m !== 0,
      vehicleScale: parsed.s,
      lineThickness: parsed.lt,
      lineStyleMode: parsed.lm,
      cometTail: fx[0] !== '0',
      fanOutCorridors: fx[1] !== '0',
      arrivalShockwaves: fx[2] !== '0',
      showRouteBreadcrumb: fx[3] !== '0',
      showModeLegend: fx[4] !== '0',
      outroReplayWave: fx[5] !== '0',
      ambientMood: fx[6] !== '0',
      aspectRatio: parsed.ar,
      distanceUnit: parsed.du,
      globeTheme: parsed.gt,
      lightingMood: parsed.md,
      outroWatermark: parsed.wm,
      trips: parsed.trips.slice(0, LIMITS.MAX_TRIPS).map((tr) => ({
        name: tr?.n,
        monthIdx: tr?.mi,
        color: tr?.c,
        lineStyle: tr?.ls || '',
        stops: Array.isArray(tr?.st)
          ? tr.st.slice(0, LIMITS.MAX_STOPS_PER_TRIP).map((row, idx) => ({
              label: row?.[0],
              lat: row?.[1],
              lon: row?.[2],
              country: row?.[3],
              monument: row?.[4] || '',
              mode: idx > 0 ? row?.[5] || 'car' : 'car',
            }))
          : [],
      })),
    };
    return validatePlan(expanded);
  } catch {
    return null;
  }
}

export function stripRoutesForStorage(plan) {
  return {
    ...plan,
    trips: plan.trips.map((trip) => ({
      ...trip,
      stops: trip.stops.map((s) => ({
        id: s.id,
        label: s.label,
        lat: s.lat,
        lon: s.lon,
        country: s.country,
        monument: s.monument,
        mode: s.mode,
        distanceKm: s.distanceKm ?? null,
      })),
    })),
  };
}
