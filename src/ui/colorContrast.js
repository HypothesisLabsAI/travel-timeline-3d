// Pure WCAG contrast & color blending helpers (zero DOM dependencies)

const HEX6_RE = /^#([0-9a-fA-F]{6})$/;

export function parseHexRgb(hex) {
  const m = typeof hex === 'string' ? HEX6_RE.exec(hex.trim()) : null;
  if (!m) return null;
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export function relativeLuminance(rgb) {
  const toLin = (c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * toLin(rgb[0]) + 0.7152 * toLin(rgb[1]) + 0.0722 * toLin(rgb[2]);
}

export function contrastRatio(rgbA, rgbB) {
  const l1 = relativeLuminance(rgbA);
  const l2 = relativeLuminance(rgbB);
  const hi = Math.max(l1, l2);
  const lo = Math.min(l1, l2);
  return (hi + 0.05) / (lo + 0.05);
}

export function ensureReadableOnDark(hex, bgHex = '#242e45', minRatio = 4.5) {
  const rgb = parseHexRgb(hex);
  const bg = parseHexRgb(bgHex) || [36, 46, 69];
  if (!rgb) return '#f8fafc';
  if (contrastRatio(rgb, bg) >= minRatio) return hex;
  const target = [248, 250, 252];
  for (let step = 1; step <= 20; step++) {
    const t = step / 20;
    const blended = [
      Math.round(rgb[0] + (target[0] - rgb[0]) * t),
      Math.round(rgb[1] + (target[1] - rgb[1]) * t),
      Math.round(rgb[2] + (target[2] - rgb[2]) * t),
    ];
    if (contrastRatio(blended, bg) >= minRatio) {
      return `rgb(${blended[0]}, ${blended[1]}, ${blended[2]})`;
    }
  }
  return '#f8fafc';
}
