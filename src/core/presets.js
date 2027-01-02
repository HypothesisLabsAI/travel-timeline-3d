import { CURRENT_SCHEMA_VERSION } from './constants.js';

// Synthetic, public-safe showcase presets so visitors immediately see the 3D globe in action
export const PRESETS = [
  {
    id: 'europe-japan',
    label: 'Europe & Japan (Demo)',
    plan: {
      version: CURRENT_SCHEMA_VERSION,
      eyebrow: 'MY 2026, IN MOTION',
      title: 'My 2026',
      year: 2026,
      durationSec: 24,
      useRoadRoutes: true,
      showMonuments: true,
      vehicleScale: 1.05,
      lineThickness: 1.0,
      lineStyleMode: 'by_mode',
      cometTail: true,
      fanOutCorridors: true,
      arrivalShockwaves: true,
      showRouteBreadcrumb: true,
      showModeLegend: true,
      outroReplayWave: true,
      ambientMood: true,
      trips: [
        {
          id: 'trip_eu',
          name: 'EUROPEAN RAIL',
          monthIdx: 3, // APR
          color: '#FFB830',
          stops: [
            { id: 'lon', label: 'London', lat: 51.5072, lon: -0.1276, country: 'GB', monument: 'clock_tower', mode: 'car' },
            { id: 'par', label: 'Paris', lat: 48.8566, lon: 2.3522, country: 'FR', monument: 'eiffel_tower', mode: 'train' },
            { id: 'gva', label: 'Geneva', lat: 46.2044, lon: 6.1432, country: 'CH', monument: 'pine_pagoda', mode: 'train' },
            { id: 'mil', label: 'Milan', lat: 45.4642, lon: 9.19, country: 'IT', monument: '', mode: 'car' },
            { id: 'rom', label: 'Rome', lat: 41.9028, lon: 12.4964, country: 'IT', monument: 'colosseum', mode: 'bus' },
            { id: 'lon2', label: 'London', lat: 51.5072, lon: -0.1276, country: 'GB', monument: 'clock_tower', mode: 'flight' },
          ],
        },
        {
          id: 'trip_jp',
          name: 'JAPAN LOOP',
          monthIdx: 9, // OCT
          color: '#FF45A8',
          stops: [
            { id: 'lon3', label: 'London', lat: 51.5072, lon: -0.1276, country: 'GB', monument: 'clock_tower', mode: 'car' },
            { id: 'tyo', label: 'Tokyo', lat: 35.6762, lon: 139.6503, country: 'JP', monument: '', mode: 'flight' },
            { id: 'hak', label: 'Hakone', lat: 35.2324, lon: 139.1069, country: 'JP', monument: 'cable_car', mode: 'car' },
            { id: 'kyo', label: 'Kyoto', lat: 35.0116, lon: 135.7681, country: 'JP', monument: 'torii_gate', mode: 'train' },
            { id: 'osa', label: 'Osaka', lat: 34.6937, lon: 135.5023, country: 'JP', monument: '', mode: 'bus' },
            { id: 'lon4', label: 'London', lat: 51.5072, lon: -0.1276, country: 'GB', monument: 'clock_tower', mode: 'flight' },
          ],
        },
        {
          id: 'trip_sco',
          name: 'SCOTTISH HIGHLANDS',
          monthIdx: 6, // JUL
          color: '#2FE5F5',
          stops: [
            { id: 'lon5', label: 'London', lat: 51.5072, lon: -0.1276, country: 'GB', monument: '', mode: 'car' },
            { id: 'edi', label: 'Edinburgh', lat: 55.9533, lon: -3.1883, country: 'GB', monument: '', mode: 'flight' },
            { id: 'inv', label: 'Inverness', lat: 57.4778, lon: -4.2247, country: 'GB', monument: 'lighthouse_cliff', mode: 'car' },
            { id: 'edi2', label: 'Edinburgh', lat: 55.9533, lon: -3.1883, country: 'GB', monument: '', mode: 'bus' },
            { id: 'lon6', label: 'London', lat: 51.5072, lon: -0.1276, country: 'GB', monument: '', mode: 'flight' },
          ],
        },
      ],
    },
  },
  {
    id: 'india-highlights',
    label: 'India Highlights (Demo)',
    plan: {
      version: CURRENT_SCHEMA_VERSION,
      eyebrow: 'MY 2026, IN MOTION',
      title: 'Incredible India',
      year: 2026,
      durationSec: 24,
      useRoadRoutes: true,
      showMonuments: true,
      vehicleScale: 1.05,
      lineThickness: 1.0,
      lineStyleMode: 'by_mode',
      cometTail: true,
      fanOutCorridors: true,
      arrivalShockwaves: true,
      showRouteBreadcrumb: true,
      showModeLegend: true,
      outroReplayWave: true,
      ambientMood: true,
      trips: [
        {
          id: 'in_west',
          name: 'KONKAN COAST',
          monthIdx: 1, // FEB
          color: '#FFB830',
          stops: [
            { id: 'bom', label: 'Mumbai', lat: 19.076, lon: 72.8777, country: 'IN', monument: 'gateway_of_india', mode: 'car' },
            { id: 'goa', label: 'Goa', lat: 15.4909, lon: 73.8278, country: 'IN', monument: 'lighthouse_cliff', mode: 'car' },
            { id: 'blr', label: 'Bengaluru', lat: 12.9716, lon: 77.5946, country: 'IN', monument: 'vidhana_soudha', mode: 'bus' },
            { id: 'cok', label: 'Kochi', lat: 9.9312, lon: 76.2673, country: 'IN', monument: 'fishing_nets', mode: 'train' },
            { id: 'bom2', label: 'Mumbai', lat: 19.076, lon: 72.8777, country: 'IN', monument: 'gateway_of_india', mode: 'flight' },
          ],
        },
        {
          id: 'in_north',
          name: 'GOLDEN TRIANGLE',
          monthIdx: 10, // NOV
          color: '#2FE5F5',
          stops: [
            { id: 'bom3', label: 'Mumbai', lat: 19.076, lon: 72.8777, country: 'IN', monument: 'gateway_of_india', mode: 'car' },
            { id: 'del', label: 'Delhi', lat: 28.6139, lon: 77.209, country: 'IN', monument: 'india_gate', mode: 'flight' },
            { id: 'agr', label: 'Agra', lat: 27.1767, lon: 78.0081, country: 'IN', monument: 'bibi_ka_maqbara', mode: 'train' },
            { id: 'jai', label: 'Jaipur', lat: 26.9124, lon: 75.7873, country: 'IN', monument: 'shaniwar_wada', mode: 'car' },
            { id: 'bom4', label: 'Mumbai', lat: 19.076, lon: 72.8777, country: 'IN', monument: 'gateway_of_india', mode: 'flight' },
          ],
        },
        {
          id: 'in_east',
          name: 'HIMALAYAS',
          monthIdx: 4, // MAY
          color: '#5EF27C',
          stops: [
            { id: 'bom5', label: 'Mumbai', lat: 19.076, lon: 72.8777, country: 'IN', monument: 'gateway_of_india', mode: 'car' },
            { id: 'ixb', label: 'Darjeeling', lat: 27.041, lon: 88.2663, country: 'IN', monument: 'fansipan_terraces', mode: 'flight' },
            { id: 'bom6', label: 'Mumbai', lat: 19.076, lon: 72.8777, country: 'IN', monument: 'gateway_of_india', mode: 'flight' },
          ],
        },
      ],
    },
  },
  {
    id: 'starter',
    label: 'Start Fresh (2 Stops)',
    plan: {
      version: CURRENT_SCHEMA_VERSION,
      eyebrow: 'MY 2026, IN MOTION',
      title: 'My 2026',
      year: 2026,
      durationSec: 18,
      useRoadRoutes: true,
      showMonuments: true,
      vehicleScale: 1.05,
      lineThickness: 1.0,
      lineStyleMode: 'by_mode',
      cometTail: true,
      fanOutCorridors: true,
      arrivalShockwaves: true,
      showRouteBreadcrumb: true,
      showModeLegend: true,
      outroReplayWave: true,
      ambientMood: true,
      trips: [
        {
          id: 'trip_1',
          name: 'FIRST TRIP',
          monthIdx: 2, // MAR
          color: '#FFB830',
          stops: [
            { id: 's1', label: 'New York', lat: 40.7128, lon: -74.006, country: 'US', monument: 'obelisk', mode: 'car' },
            { id: 's2', label: 'Boston', lat: 42.3601, lon: -71.0589, country: 'US', monument: '', mode: 'train' },
          ],
        },
      ],
    },
  },
];

export function clonePreset(id) {
  const found = PRESETS.find((p) => p.id === id) || PRESETS[0];
  return JSON.parse(JSON.stringify(found.plan));
}
