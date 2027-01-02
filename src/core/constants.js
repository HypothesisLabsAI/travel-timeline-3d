export const STAGE_W = 1080;
export const STAGE_H = 1920;
export const GLOBE_R = 50.0;
export const TUBE_R_GROUND = 0.026;
export const TUBE_R_FLIGHT = 0.032;

export const MONTHS_SHORT = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
export const MONTHS_FULL = [
  'JANUARY', 'FEBRUARY', 'MARCH', 'APRIL', 'MAY', 'JUNE',
  'JULY', 'AUGUST', 'SEPTEMBER', 'OCTOBER', 'NOVEMBER', 'DECEMBER',
];

export const TRAVEL_MODES = ['car', 'bus', 'train', 'flight'];
export const MODE_LABELS = {
  car: 'CAR',
  bus: 'BUS',
  train: 'TRAIN',
  flight: 'FLIGHT',
};
export const MODE_STYLE_ID = {
  car: 0,
  flight: 1,
  train: 2,
  bus: 3,
};

export const LINE_STYLE_MODES = [
  { id: 'by_mode', label: 'By Travel Mode (Recommended)' },
  { id: 'by_trip', label: 'Vary by Trip' },
  { id: 'solid',   label: 'All Solid Lines' },
  { id: 'dashed',  label: 'All Dashed Lines' },
  { id: 'dotted',  label: 'All Marching Dots' },
  { id: 'rail',    label: 'All Rail-Tick Tracks' },
];

export const LINE_STYLE_OVERRIDES = [
  { id: '',       label: 'Global Style' },
  { id: 'solid',  label: 'Solid Line' },
  { id: 'dashed', label: 'Long Dashes' },
  { id: 'dotted', label: 'Marching Dots' },
  { id: 'rail',   label: 'Rail-Tick Track' },
];

export const LINE_STYLE_TO_ID = {
  solid: 0,
  dotted: 1,
  rail: 2,
  dashed: 3,
};

export const CURRENT_SCHEMA_VERSION = 2;

export const TRIP_PALETTE = [
  '#FFB830', // Solar Gold
  '#FF6B4A', // Coral Red
  '#2FE5F5', // Sky Cyan
  '#FF45A8', // Hot Pink
  '#5EF27C', // Mint Green
  '#A78BFA', // Soft Violet
  '#FACC15', // Bright Amber
  '#38BDF8', // Azure Blue
  '#2DD4BF', // Bright Teal
  '#A3E635', // Electric Lime
  '#E879F9', // Orchid Magenta
  '#FB7185', // Warm Rose
];

export const TRIP_PALETTE_NAMES = {
  '#FFB830': 'Solar Gold',
  '#FF6B4A': 'Coral Red',
  '#2FE5F5': 'Sky Cyan',
  '#FF45A8': 'Hot Pink',
  '#5EF27C': 'Mint Green',
  '#A78BFA': 'Soft Violet',
  '#FACC15': 'Bright Amber',
  '#38BDF8': 'Azure Blue',
  '#2DD4BF': 'Bright Teal',
  '#A3E635': 'Electric Lime',
  '#E879F9': 'Orchid Magenta',
  '#FB7185': 'Warm Rose',
};

export const ASPECT_RATIOS = [
  { id: '9:16', label: '9:16 Vertical (Reels/Shorts)', w: 1080, h: 1920 },
  { id: '4:5',  label: '4:5 Portrait (Feed)',          w: 1080, h: 1350 },
  { id: '1:1',  label: '1:1 Square',                   w: 1080, h: 1080 },
  { id: '16:9', label: '16:9 Landscape (YouTube)',     w: 1920, h: 1080 },
];

export const ASPECT_RATIO_MAP = Object.fromEntries(ASPECT_RATIOS.map((a) => [a.id, a]));

export const DISTANCE_UNITS = [
  { id: 'km', label: 'Kilometers (km)' },
  { id: 'mi', label: 'Miles (mi)' },
];

export const KM_TO_MI = 0.621371;

export function convertDistance(km, unit = 'km') {
  const n = Number(km) || 0;
  return unit === 'mi' ? n * KM_TO_MI : n;
}

export function formatDistance(km, unit = 'km', { decimals = 0 } = {}) {
  const val = convertDistance(km, unit);
  const rounded = decimals > 0 ? val.toFixed(decimals) : Math.round(val).toLocaleString();
  return `${rounded} ${unit === 'mi' ? 'mi' : 'km'}`;
}

export const GLOBE_THEMES = [
  { id: 'midnight', label: 'Midnight Marble' },
  { id: 'vintage',  label: 'Vintage Atlas' },
  { id: 'minimal',  label: 'Dark Minimal' },
];

export const LIGHTING_MOODS = [
  { id: 'auto',   label: 'Auto (Day/Night/Golden)' },
  { id: 'day',    label: 'Bright Day' },
  { id: 'golden', label: 'Golden Hour' },
  { id: 'night',  label: 'Night Lights' },
];

export const MONUMENT_OPTIONS = [
  { id: '', label: 'None' },
  { id: 'eiffel_tower', label: 'Iron Spire' },
  { id: 'colosseum', label: 'Amphitheatre' },
  { id: 'torii_gate', label: 'Torii Gate' },
  { id: 'clock_tower', label: 'Clock Tower' },
  { id: 'obelisk', label: 'Obelisk' },
  { id: 'shaniwar_wada', label: 'Historic Fort' },
  { id: 'india_gate', label: 'Memorial Arch' },
  { id: 'charminar', label: 'Minaret Monument' },
  { id: 'golden_temple', label: 'Golden Shrine' },
  { id: 'meenakshi', label: 'Temple Tower' },
  { id: 'padmanabhaswamy', label: 'Grand Temple' },
  { id: 'mahalaxmi', label: 'Temple Spire' },
  { id: 'bibi_ka_maqbara', label: 'Marble Dome' },
  { id: 'vidhana_soudha', label: 'Capitol Dome' },
  { id: 'gateway_of_india', label: 'Harbour Gateway' },
  { id: 'fishing_nets', label: 'Harbour Nets' },
  { id: 'pamban_bridge', label: 'Sea Bridge' },
  { id: 'lighthouse_cliff', label: 'Cliff Lighthouse' },
  { id: 'stupa', label: 'Mountain Stupa' },
  { id: 'pine_pagoda', label: 'Alpine Meadow' },
  { id: 'one_pillar_pagoda', label: 'Pagoda' },
  { id: 'fansipan_terraces', label: 'Highland Terraces' },
  { id: 'karst_bay', label: 'Limestone Bay' },
  { id: 'golden_bridge', label: 'Golden Bridge' },
  { id: 'cable_car', label: 'Cable Car' },
  { id: 'bitexco_tower', label: 'Modern Skyscraper' },
];

export const MONUMENT_NAMES = {
  eiffel_tower: 'Iron Spire',
  colosseum: 'Amphitheatre',
  torii_gate: 'Torii Gate',
  clock_tower: 'Clock Tower',
  obelisk: 'Obelisk',
  shaniwar_wada: 'Historic Fort',
  india_gate: 'Memorial Arch',
  charminar: 'Minaret Monument',
  golden_temple: 'Golden Shrine',
  meenakshi: 'Temple Tower',
  padmanabhaswamy: 'Grand Temple',
  mahalaxmi: 'Temple Spire',
  bibi_ka_maqbara: 'Marble Dome',
  vidhana_soudha: 'Capitol Dome',
  gateway_of_india: 'Harbour Gateway',
  fishing_nets: 'Harbour Nets',
  pamban_bridge: 'Sea Bridge',
  lighthouse_cliff: 'Cliff Lighthouse',
  stupa: 'Mountain Stupa',
  pine_pagoda: 'Alpine Meadow',
  one_pillar_pagoda: 'Pagoda',
  fansipan_terraces: 'Highland Terraces',
  karst_bay: 'Limestone Bay',
  golden_bridge: 'Golden Bridge',
  cable_car: 'Cable Car',
  bitexco_tower: 'Modern Skyscraper',
};

// Security & stability caps enforced across imports, URL hashes, and UI
export const LIMITS = {
  MAX_TITLE_LEN: 44,
  MAX_LABEL_LEN: 48,
  MAX_TRIP_NAME_LEN: 36,
  MAX_TRIPS: 12,
  MAX_STOPS_PER_TRIP: 20,
  MAX_TOTAL_LEGS: 120,
  MAX_ROUTE_PTS: 240,
  MIN_DURATION_SEC: 10,
  MAX_DURATION_SEC: 90,
  DEFAULT_DURATION_SEC: 24,
  MAX_IMPORT_BYTES: 1_500_000,
  MAX_HASH_CHARS: 24_000,
  MAX_DECOMPRESSED_BYTES: 120_000,
};

export const STORAGE_KEY = 'travel_timeline_3d_plan_v1';
