import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseGpxText,
  parseKmlText,
  parseTextItinerary,
  detectAndParseBulkInput,
} from '../src/core/bulkImport.js';
import { LIMITS } from '../src/core/constants.js';

test('parseTextItinerary parses CSV rows with header, mode aliases, month, and coordinates', () => {
  const csv = [
    'City, Mode, Month, Lat, Lon',
    'London, rail, Jun, 51.5072, -0.1276',
    'Paris, plane, June, 48.8566, 2.3522',
    'Rome, drive, 7, 41.9028, 12.4964',
  ].join('\n');
  const res = parseTextItinerary(csv);
  assert.equal(res.format, 'text');
  assert.equal(res.needsGeocoding, false);
  assert.equal(res.stops.length, 3);
  assert.equal(res.stops[0].label, 'London');
  assert.equal(res.stops[0].mode, 'train');
  assert.equal(res.stops[0].monthIdx, 5);
  assert.equal(res.stops[1].mode, 'flight');
  assert.equal(res.stops[1].monthIdx, 5);
  assert.equal(res.stops[2].mode, 'car');
  assert.equal(res.stops[2].monthIdx, 6);
});

test('parseTextItinerary flags rows without coords as needsGeocoding', () => {
  const res = parseTextItinerary('Tokyo\nKyoto, train\nOsaka, bus');
  assert.equal(res.needsGeocoding, true);
  assert.equal(res.stops.length, 3);
  assert.equal(res.stops[0].lat, null);
  assert.equal(res.stops[1].mode, 'train');
});

test('parseTextItinerary rejects oversized input and fewer than 2 rows', () => {
  assert.throws(() => parseTextItinerary('OnlyOneCity'), /at least 2/i);
  assert.throws(() => parseTextItinerary('a'.repeat(LIMITS.MAX_IMPORT_BYTES + 1)), /limit/i);
});

test('parseGpxText parses waypoints and unescapes XML entities', () => {
  const gpx = `<?xml version="1.0"?>
<gpx version="1.1">
  <wpt lat="51.5072" lon="-0.1276"><name>King&apos;s Cross</name></wpt>
  <wpt lat="48.8566" lon="2.3522"><name>Paris &amp; Seine</name></wpt>
</gpx>`;
  const res = detectAndParseBulkInput(gpx, 'route.gpx');
  assert.equal(res.format, 'gpx');
  assert.equal(res.needsGeocoding, false);
  assert.equal(res.stops.length, 2);
  assert.equal(res.stops[0].label, "King's Cross");
  assert.equal(res.stops[1].label, 'Paris & Seine');
});

test('parseGpxText falls back to downsampled trackpoints when no waypoints exist', () => {
  const pts = Array.from({ length: 12 }, (_, i) =>
    `<trkpt lat="${(40 + i * 0.2).toFixed(4)}" lon="${(-74 + i * 0.1).toFixed(4)}"/>`
  ).join('\n');
  const res = parseGpxText(`<gpx><trk><trkseg>${pts}</trkseg></trk></gpx>`);
  assert.equal(res.format, 'gpx');
  assert.ok(res.stops.length >= 2 && res.stops.length <= 8);
  assert.ok(Array.isArray(res.routePts) && res.routePts.length === 12);
});

test('parseGpxText and parseKmlText block DOCTYPE and ENTITY XML declarations', () => {
  const xxeGpx = '<!DOCTYPE gpx [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><gpx></gpx>';
  const xxeKml = '<!ENTITY lol "lol"><kml></kml>';
  assert.throws(() => parseGpxText(xxeGpx), /Unsafe XML/i);
  assert.throws(() => parseKmlText(xxeKml), /Unsafe XML/i);
});

test('parseKmlText parses Placemark coordinates cleanly', () => {
  const kml = `<kml><Document>
    <Placemark><name>Tokyo</name><Point><coordinates>139.6917,35.6895,0</coordinates></Point></Placemark>
    <Placemark><name>Kyoto</name><Point><coordinates>135.7681,35.0116,0</coordinates></Point></Placemark>
  </Document></kml>`;
  const res = detectAndParseBulkInput(kml, 'trip.kml');
  assert.equal(res.format, 'kml');
  assert.equal(res.stops.length, 2);
  assert.equal(res.stops[0].label, 'Tokyo');
  assert.equal(res.stops[0].lat, 35.6895);
  assert.equal(res.stops[0].lon, 139.6917);
});
