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

export const TRIP_PALETTE = [
  '#FFB830', // Gold
  '#FF6B4A', // Coral
  '#2FE5F5', // Cyan
  '#FF45A8', // Hot Pink
  '#5EF27C', // Mint
  '#A78BFA', // Soft Violet
  '#FACC15', // Amber
  '#38BDF8', // Sky
];

export const MONUMENT_OPTIONS = [
  { id: '', label: 'None (marker dot)' },
  { id: 'shaniwar_wada', label: 'Fort / Palace Gate' },
  { id: 'india_gate', label: 'Memorial Arch' },
  { id: 'charminar', label: 'Minaret Monument' },
  { id: 'golden_temple', label: 'Golden Shrine' },
  { id: 'meenakshi', label: 'Temple Tower' },
  { id: 'padmanabhaswamy', label: 'Grand Temple' },
  { id: 'bibi_ka_maqbara', label: 'Marble Dome' },
  { id: 'vidhana_soudha', label: 'Capitol Dome' },
  { id: 'gateway_of_india', label: 'Harbour Arch' },
  { id: 'fishing_nets', label: 'Harbour Nets' },
  { id: 'pamban_bridge', label: 'Sea Bridge' },
  { id: 'lighthouse_cliff', label: 'Cliff Lighthouse' },
  { id: 'stupa', label: 'Mountain Stupa' },
  { id: 'pine_pagoda', label: 'Alpine Meadow' },
  { id: 'one_pillar_pagoda', label: 'Pagoda' },
  { id: 'fansipan_terraces', label: 'Mountain Terraces' },
  { id: 'karst_bay', label: 'Limestone Bay' },
  { id: 'golden_bridge', label: 'Golden Bridge' },
  { id: 'cable_car', label: 'Cable Car' },
  { id: 'bitexco_tower', label: 'Modern Skyscraper' },
];

export const MONUMENT_NAMES = {
  shaniwar_wada: 'Historic Fort',
  charminar: 'Monument',
  meenakshi: 'Temple',
  pamban_bridge: 'Sea Bridge',
  padmanabhaswamy: 'Grand Temple',
  lighthouse_cliff: 'Lighthouse Cliff',
  fishing_nets: 'Harbour',
  vidhana_soudha: 'Grand Dome',
  bibi_ka_maqbara: 'Marble Mausoleum',
  india_gate: 'Triumphal Arch',
  golden_temple: 'Golden Shrine',
  stupa: 'Stupa',
  pine_pagoda: 'Alpine Valley',
  gateway_of_india: 'Harbour Gateway',
  one_pillar_pagoda: 'Pagoda',
  fansipan_terraces: 'Highland Terraces',
  karst_bay: 'Emerald Bay',
  golden_bridge: 'Sky Bridge',
  cable_car: 'Cable Car',
  bitexco_tower: 'Skyscraper',
  mahalaxmi: 'Heritage Temple',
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
};

export const STORAGE_KEY = 'travel_timeline_3d_plan_v1';
