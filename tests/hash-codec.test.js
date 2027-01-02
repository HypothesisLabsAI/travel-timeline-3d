import test from 'node:test';
import assert from 'node:assert/strict';
import { encodeShareHash, decodeShareHash } from '../src/core/hashCodec.js';
import { validatePlan } from '../src/core/schema.js';
import { clonePreset } from '../src/core/presets.js';
import { LIMITS } from '../src/core/constants.js';

function bytesToBase64Url(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

test('encodeShareHash and decodeShareHash round-trip uncompressed and view-only hashes', async () => {
  const plan = validatePlan({
    ...clonePreset('europe-japan'),
    aspectRatio: '16:9',
    distanceUnit: 'mi',
    globeTheme: 'vintage',
    lightingMood: 'golden',
    outroWatermark: '@explorer',
  });

  const plainHash = await encodeShareHash(plan, { viewOnly: false, compress: false });
  assert.ok(plainHash.startsWith('#plan='));
  assert.ok(!plainHash.startsWith('#plan=z.'));

  const decPlain = await decodeShareHash(plainHash);
  assert.equal(decPlain.viewOnly, false);
  assert.equal(decPlain.plan.aspectRatio, '16:9');
  assert.equal(decPlain.plan.distanceUnit, 'mi');
  assert.equal(decPlain.plan.globeTheme, 'vintage');
  assert.equal(decPlain.plan.lightingMood, 'golden');
  assert.equal(decPlain.plan.outroWatermark, '@explorer');

  const viewHash = await encodeShareHash(plan, { viewOnly: true, compress: false });
  assert.ok(viewHash.startsWith('#view='));
  const decView = await decodeShareHash(viewHash);
  assert.equal(decView.viewOnly, true);
  assert.equal(decView.plan.title, plan.title);
});

test('encodeShareHash compresses larger plans with z. prefix and round-trips cleanly', async () => {
  const base = clonePreset('europe-japan');
  // Duplicate stops so deflate-raw yields strictly smaller payload
  const bigPlan = validatePlan({
    ...base,
    trips: Array.from({ length: 4 }, (_, i) => ({
      ...base.trips[0],
      id: `t_${i}`,
      name: `EXPEDITION ${i + 1}`,
      monthIdx: i,
      stops: base.trips[0].stops.map((s, si) => ({ ...s, id: `s_${i}_${si}` })),
    })),
  });

  const zHash = await encodeShareHash(bigPlan, { viewOnly: true, compress: true });
  assert.ok(zHash.startsWith('#view=z.'), `Expected compressed #view=z. hash, got prefix: ${zHash.slice(0, 12)}`);

  const plainHash = await encodeShareHash(bigPlan, { viewOnly: true, compress: false });
  assert.ok(zHash.length < plainHash.length, 'Compressed hash should be smaller than uncompressed');

  const decoded = await decodeShareHash(zHash);
  assert.equal(decoded.viewOnly, true);
  assert.equal(decoded.plan.trips.length, 4);
  assert.equal(decoded.plan.trips[2].name, 'EXPEDITION 3');
});

test('decodeShareHash rejects decompression bombs exceeding MAX_DECOMPRESSED_BYTES', async () => {
  const huge = new Uint8Array(LIMITS.MAX_DECOMPRESSED_BYTES + 2048).fill(65); // Highly compressible 'A's
  const cs = new CompressionStream('deflate-raw');
  const writer = cs.writable.getWriter();
  const writeDone = writer.write(huge).then(() => writer.close());
  const reader = cs.readable.getReader();
  const chunks = [];
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
  }
  await writeDone;
  const totalLen = chunks.reduce((n, c) => n + c.byteLength, 0);
  const comp = new Uint8Array(totalLen);
  let off = 0;
  for (const c of chunks) {
    comp.set(c, off);
    off += c.byteLength;
  }
  const bombHash = `#plan=z.${bytesToBase64Url(comp)}`;
  assert.ok(bombHash.length < LIMITS.MAX_HASH_CHARS);
  const decoded = await decodeShareHash(bombHash);
  assert.equal(decoded.plan, null);
});

test('decodeShareHash safely handles invalid prefixes and oversized hashes', async () => {
  assert.deepEqual(await decodeShareHash('#other=abc'), { plan: null, viewOnly: false });
  assert.deepEqual(await decodeShareHash(`#plan=${'a'.repeat(LIMITS.MAX_HASH_CHARS)}`), { plan: null, viewOnly: false });
  assert.deepEqual(await decodeShareHash('#plan=z.!!!invalid!!!'), { plan: null, viewOnly: false });
});
