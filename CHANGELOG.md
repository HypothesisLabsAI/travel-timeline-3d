# Changelog

All notable changes to **Travel Timeline 3D** are documented here.

## v2.1 — Multi-Aspect, Global Landmarks, Bulk Import, Viewer Mode & Audio

- **Quick wins & social preview:** Added MIT `LICENSE`, dedicated `1200×630` `public/og-preview.png`, synced in-app Privacy modal copy with `SECURITY.md`, added preview-only Reels/TikTok/Shorts safe-zone guides, and added HTTPS-only `NOMINATIM_ORIGIN` / `OSRM_ORIGIN` self-hosting overrides (`resolveUpstreamOrigin()`).
- **Multi-aspect & customization:** Added `9:16`, `4:5`, `1:1`, and `16:9` preview/export ratios (with aspect-scaled HUD and Cover PNG), `km` / `mi` unit toggle, globe theme presets (`midnight`, `vintage`, `minimal`), manual lighting mood override (`auto`, `day`, `golden`, `night`), and optional outro watermark (`@yourhandle`).
- **5 global 3D landmarks:** Added procedural `eiffel_tower`, `colosseum`, `torii_gate`, `clock_tower`, and `obelisk` monuments in `src/engine/models.js` and wired them into the global demo presets.
- **Faster trip editing:** Added inline stop rename, drag-and-drop stop reordering (with affected neighbor route invalidation), one-click **`+ Return Home`**, and bounded CSV/text/GPX/KML **Bulk Import** (`src/core/bulkImport.js`, rejecting `<!DOCTYPE`/`<!ENTITY` XML declarations).
- **Compressed share & viewer mode:** Added `src/core/hashCodec.js` supporting `#plan=z.*` and read-only **`#view=z.*`** links via native `deflate-raw` with bounded `MAX_DECOMPRESSED_BYTES` (`120,000` B) bomb protection, plus a dedicated viewer banner (`Open in Editor`).
- **Local audio & export ergonomics:** Added optional local-only audio bed mixing into `MediaRecorder`, export codec pre-flight badge, and tab-hidden warning during recording.
- **Modularity, tests & E2E CI:** Extracted pure `src/ui/colorContrast.js`, added unit tests (`tests/bulk-import.test.js`, `tests/hash-codec.test.js`, `tests/constants-v21.test.js`), and added a Playwright E2E smoke CI job (`tests/e2e/smoke.py`).

## v2.0 (`e208350`) — Architecture, Performance & Multi-Trip Polish

- **Zero-`three` `src/core/` layer:** Extracted pure [`haversineKm`](src/core/geoMath.js) into `src/core/geoMath.js` and moved Three.js sphere helpers into `src/engine/sphereMath.js`.
- **Single variable Inter web font:** Replaced 6 static `.woff2` files (~145 KB, 6 requests) with 1 variable `inter-latin-wght-normal.woff2` (`48 KB`, `font-weight: 100 900`).
- **Bundle splitting & cache safety:** Split `three` into a dedicated cached vendor chunk (`vite.config.js`), mirrored strict CSP/COOP/CORP/Permissions-Policy headers on `vite preview`, added explicit `immutable` caching on hashed `/assets/*`, and moved unhashed `/fonts/*` & `/globe/*` to `max-age=604800, stale-while-revalidate=2592000`.
- **Single-draw-call country borders:** Batched all polylines from `public/data/borders_slim.json` into a single `THREE.LineSegments` `BufferGeometry`.
- **Multi-trip same-month pills:** Precomputed `tripRanges` (removing per-frame `legs.filter()`) and rendered segmented multi-color pills on the `JAN–DEC` progress strip when multiple trips share a month.
- **Cover PNG & render diagnostics:** Added `captureCoverPng()` (crisp `1080×1920` PNG download of the scrubbed frame) and `getRenderStats()`.

## v1.2 (`4a151b4`) — UX, WCAG AA Accessibility, Data Safety & Mobile

- Added pure state/draft/history store (`src/core/store.js`): bounded 50-step Undo/Redo, multi-draft `localStorage` CRUD (up to 10 drafts), lossless legacy migration, and non-destructive `#plan=` Shared Preview banner (`Save as New Draft` / `Exit Preview`).
- Full WCAG AA contrast fix (`--text-muted: #788ba3`), `color-scheme: dark`, visible/inset `:focus-visible` rings, `@media (prefers-reduced-motion: reduce)`, semantic `<h1>`, `<label for>` bindings, `tablist`/`tab`/`tabpanel` + Arrow keys, accordion ARIA, modal focus trap/`Escape`/`inert`/restore, and `44px` coarse-pointer touch targets.
- Mobile `<980px` `Preview | Edit` switcher defaulting to `Preview` above the fold, `<768px` topbar `More` menu, and `<420px` narrow stacking.
- Expanded `TRIP_PALETTE` to 12 named colors, restored `mahalaxmi` in `MONUMENT_OPTIONS`, bumped presets to `version: 2`, cleared mismatched regional landmarks from `europe-japan` and `starter`, and added self-hosted SVG favicon + OG/Twitter tags.
- Added 33 unit tests (`tests/store.test.js`, `tests/presets.test.js`) → **81/81 passing**.

## v1.1 (`95d123a`) — Security Hardening, Bug Fixes, CI & Tests

- Extracted shared `api/_lib/guard.js` with bounded FIFO rate limiter (`maxBuckets: 5000`), duplicate-header fail-closed checks, unread body cancellation, strict numeric parsing, HTTP `413` on oversized upstream bodies, `Cache-Control: no-store` on all non-200 responses, and antimeridian-safe resampling.
- Enforced `LIMITS.MAX_TOTAL_LEGS` (`120`), ID deduplication, strict `toFiniteNumber()`, version `> 2` rejection, and 4-decimal `#plan=` coord rounding in `src/core/schema.js`.
- Fixed antipodal `haversineKm()`/`slerpUnit()` `NaN`s, added `10s` client timeouts and `429`/`403` batch backoff, and gated `#plan=` against auto-fetching `/api/route`.
- Hardened `exportVideo()` in `try/finally` with `onerror` exit and `10s` finalization timeout, guarded `play()`/`seek()`/`exportVideo()`/`setPlan()` on `contextLost`/exporting, fixed outro wave dimming, completed WebGL `dispose()`, fixed stop-reorder invalidation, and fixed bfcache `pagehide` handling.
- Added GitHub Actions CI (`.github/workflows/ci.yml`), `jsconfig.json`, `npm run check`, `npm test` (48 initial tests), `npm run audit:prod`, and reconciled `README.md` / `SECURITY.md`.

## v1.0.2 (`1758b74`) — Strict CSP & Self-Hosted Fonts

- Self-hosted Inter fonts under `public/fonts/`, removed Google Fonts CDN calls, tightened CSP to `style-src 'self'; font-src 'self'; connect-src 'self'` (zero `'unsafe-inline'`), moved browser geocoding/routing strictly behind `/api/*`, added `Sec-Fetch-Site` / `Origin` checks, `redirect: 'error'`, and streaming body caps.

## v1.0.1 (`f013eac`) — Cinematic V7 Customization

- Added global/per-trip line styles (`by_mode`, `by_trip`, `solid`, `dashed`, `dotted`, `rail`), line thickness, comet tail, fan-out corridors, arrival shockwaves, route breadcrumb pill, mode legend, outro replay wave, and ambient golden-hour/night blending.

## v1.0.0 (`5532e19`) — Initial Release

- Launched privacy-first browser studio for vertical `1080×1920` 3D globe travel timeline reels with free open map imagery, Nominatim/OSRM serverless proxies, and in-browser `MediaRecorder` export.
