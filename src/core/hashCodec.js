// Pure URL-hash codec supporting uncompressed (#plan=, #view=) and
// bounded deflate-raw compressed (#plan=z., #view=z.) share links.

import { LIMITS } from './constants.js';
import { decodePlanFromHash, encodePlanToHash } from './schema.js';

function bytesToBase64Url(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlToBytes(b64u) {
  if (!/^[A-Za-z0-9_-]+$/.test(b64u)) throw new Error('Invalid base64url payload.');
  const b64 = b64u.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((b64u.length + 3) % 4);
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

async function readStreamWithLimit(stream, maxBytes) {
  const reader = stream.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new Error('Decompressed share link exceeds safety limit.');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}

export async function encodeShareHash(plan, { viewOnly = false, compress = true } = {}) {
  const plainHash = encodePlanToHash(plan); // '#plan=<b64>'
  const rawB64 = plainHash.slice('#plan='.length);
  const prefix = viewOnly ? '#view=' : '#plan=';

  if (compress && typeof CompressionStream === 'function') {
    try {
      const rawBytes = base64UrlToBytes(rawB64);
      const cs = new CompressionStream('deflate-raw');
      const writer = cs.writable.getWriter();
      const writePromise = writer.write(rawBytes).then(() => writer.close());
      const compBytes = await readStreamWithLimit(cs.readable, LIMITS.MAX_HASH_CHARS);
      await writePromise;
      const zB64 = bytesToBase64Url(compBytes);
      // Use compressed form only when strictly smaller and within cap
      if (zB64.length + 2 < rawB64.length && prefix.length + 2 + zB64.length <= LIMITS.MAX_HASH_CHARS) {
        return `${prefix}z.${zB64}`;
      }
    } catch {
      // Fall back to uncompressed encoding
    }
  }

  return `${prefix}${rawB64}`;
}

export async function decodeShareHash(hashStr) {
  if (typeof hashStr !== 'string' || (!hashStr.startsWith('#plan=') && !hashStr.startsWith('#view='))) {
    return { plan: null, viewOnly: false };
  }
  if (hashStr.length > LIMITS.MAX_HASH_CHARS) {
    return { plan: null, viewOnly: false };
  }

  const viewOnly = hashStr.startsWith('#view=');
  const payload = hashStr.slice(6);

  if (payload.startsWith('z.')) {
    if (typeof DecompressionStream !== 'function') {
      return { plan: null, viewOnly };
    }
    try {
      const compBytes = base64UrlToBytes(payload.slice(2));
      const ds = new DecompressionStream('deflate-raw');
      const writer = ds.writable.getWriter();
      const writePromise = writer.write(compBytes).then(() => writer.close()).catch(() => {});
      const rawBytes = await readStreamWithLimit(ds.readable, LIMITS.MAX_DECOMPRESSED_BYTES);
      await writePromise;
      const rawB64 = bytesToBase64Url(rawBytes);
      const plan = decodePlanFromHash(`#plan=${rawB64}`);
      return { plan, viewOnly };
    } catch {
      return { plan: null, viewOnly };
    }
  }

  const plan = decodePlanFromHash(`#plan=${payload}`);
  return { plan, viewOnly };
}
