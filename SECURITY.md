# Security Policy

## Architecture & Data Flow

**Travel Timeline 3D** keeps user itineraries and video rendering in the browser while routing optional geocoding and road-geometry lookups through hardened same-origin serverless proxies.

| Action | Where Data Goes | Notes |
| --- | --- | --- |
| Editing, saving, and autosave | Browser `localStorage` (`travel_timeline_3d_plan_v1`) | Never stored on a server database; `routePts` are stripped before saving. |
| Video export (`9:16`, `4:5`, `1:1`, `16:9`, `30 fps`) | Local browser (`captureStream(30)` + `MediaRecorder`) | Rendered and encoded strictly on-device. Optional attached audio beds (`AudioContext` + `MediaStreamDestination`) are mixed locally and never uploaded. |
| Share link (`#plan=...`, `#plan=z.*`, `#view=...`, `#view=z.*`) | URL fragment only | Browsers do not send URL fragments in HTTP requests; `routePts` and `distanceKm` are stripped. Compressed links use native `deflate-raw` with bounded decompression. |
| Opening a `#plan=` or `#view=` share link | Local browser only on load | **Does not** auto-fetch `/api/route` on load — road paths are only requested if you click **Fetch Real Roads**. |
| Bulk import (CSV / text / GPX / KML) | Local browser (`src/core/bulkImport.js`) | Parsed with regex (no `DOMParser`/XXE); `<!DOCTYPE` and `<!ENTITY` declarations are rejected outright. |
| City autocomplete search | `/api/geocode?q=...` → `NOMINATIM_ORIGIN` (default `nominatim.openstreetmap.org`) | Sends only the sanitized search string `q`. Edge-cached `24h` (`stale-while-revalidate=7d`). |
| Road path lookup (ground legs) | `/api/route?fromLat=&fromLon=&toLat=&toLon=` → `OSRM_ORIGIN` (default `router.project-osrm.org`) | Sends only start/end coordinates for non-flight legs (skipped on `#plan=`/`#view=` load until clicked, and skipped client-side for legs `< 0.3 km` or `> 4,800 km`). Edge-cached `7d` (`stale-while-revalidate=30d`). |

- **No accounts, database, or tracking.**
- **No frontend secrets:** Upstream OpenStreetMap/Nominatim and OSRM endpoints are keyless.
- **No third-party font requests:** Single self-hosted variable `Inter` web font (`inter-latin-wght-normal.woff2`, weights `100`–`900`) in `public/fonts/`.

## Implemented Protections

### 1. HTTP Security Headers (`vercel.json`)

- `Content-Security-Policy`:
  `default-src 'self'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; worker-src 'self' blob:; connect-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'; upgrade-insecure-requests`
- `Strict-Transport-Security`: `max-age=63072000; includeSubDomains; preload`
- `X-Content-Type-Options`: `nosniff` (global and explicit on `/api/*`)
- `X-Frame-Options`: `DENY`
- `Referrer-Policy`: `strict-origin-when-cross-origin`
- `Permissions-Policy`: `camera=(), microphone=(), geolocation=(), payment=(), usb=()`
- `Cross-Origin-Opener-Policy`: `same-origin`
- `Cross-Origin-Resource-Policy`: `same-origin`
- `/api/(.*)` additionally sets `X-Robots-Tag: noindex`.
- Note: local `vite dev` / `vite preview` (`vite.config.js`) mirror strict security headers for local testing.

### 2. Hardened Serverless Proxies (`api/_lib/guard.js`, `api/geocode.js`, `api/route.js`)

- **Method & response hygiene:** `GET`-only (`405` with `Allow: GET` otherwise), `Content-Type: application/json; charset=utf-8`, `X-Content-Type-Options: nosniff`, and shaped JSON error bodies (no raw upstream errors or stack traces).
- **Same-origin browser guard (`isAllowedRequest()`):** Rejects duplicate (`Array`) `Sec-Fetch-Site`, `Origin`, or `Host` headers; rejects `Sec-Fetch-Site: cross-site`; and when `Origin` is present, enforces `http:`/`https:`, protocol alignment with `X-Forwarded-Proto` (when `http`/`https`), clean `Host` (no path/query/hash/userinfo), and exact `Origin` ↔ `Host` match (`403` otherwise). This is a **soft browser CSRF deterrent, not authentication** — non-browser clients can omit or forge headers.
- **SSRF protection (`resolveUpstreamOrigin()`):** Hardcoded allowlisted defaults (`https://nominatim.openstreetmap.org` and `https://router.project-osrm.org`), optional `NOMINATIM_ORIGIN` / `OSRM_ORIGIN` overrides strictly restricted to **HTTPS-only, credential-free origins**, and `redirect: 'error'`.
- **Bounded upstream reads & timeouts:** `readJsonWithLimit()` enforces `Content-Length` and streaming chunk byte caps (canceling oversized responses and returning HTTP `413`). Both proxies use a `6s` `AbortController` timeout (`504` on timeout, `502` on upstream failure).
- **Fixed-window IP rate limiting (`createRateLimiter()`):** In-memory fixed-window buckets (`60s` window) with a hard `maxBuckets: 5000` cap, periodic expired-entry pruning when size `> 2000` (at most every `5s`), and FIFO eviction at capacity. Exceeded limits return `429` with `Retry-After: 60`.
- **Client IP extraction (`getClientIp()`):** Prefers `x-vercel-forwarded-for` (leftmost), then `x-real-ip`, then rightmost `x-forwarded-for`, then socket `remoteAddress` (truncated to `64` chars).
- **Cache-Control:**
  - `/api/geocode` `200`: `public, s-maxage=86400, stale-while-revalidate=604800`
  - `/api/route` `200`: `public, s-maxage=604800, stale-while-revalidate=2592000`
  - **All non-200 responses** (`400`, `403`, `404`, `405`, `413`, `429`, `502`, `504`): `Cache-Control: no-store`
- **Serverless runtime (`vercel.json`):** `maxDuration: 10` seconds, `memory: 256` MB.

### 3. Client-Side Validation, Backoff & XSS Prevention (`src/core/schema.js`, `src/core/bulkImport.js`, `src/core/hashCodec.js`, `src/core/geo.js`, `src/ui/app.js`)

- All browser geocoding/routing calls stay same-origin under `/api/*` (`connect-src 'self'`), with a `10s` client timeout and bounded FIFO `Map` caches (max `100` entries each).
- On `429` or `403`, `enrichRoadRoutes()` and bulk-import geocoding immediately halt the remaining batch and surface a status banner instead of hammering the proxy.
- Safe XML & hash parsing: `bulkImport.js` blocks `<!DOCTYPE` / `<!ENTITY` declarations without invoking `DOMParser`; `hashCodec.js` bounds `DecompressionStream('deflate-raw')` reads to `LIMITS.MAX_DECOMPRESSED_BYTES` (`120,000` bytes) to mitigate decompression bombs.
- Strict schema validation (`validatePlan()`) runs on imported JSON files, decoded `#plan=`/`#view=` hashes, `localStorage` loads, and presets. Plans above schema `version: 2` are rejected.
- Safe DOM & canvas rendering: `el()` uses `textContent` / `createTextNode` (no `innerHTML` interpolation), search state uses `Map`, and the 2D HUD uses `fillText()`.

## Validation & Resource Limits

Values verified directly against `src/core/constants.js`, `src/core/schema.js`, `src/core/bulkImport.js`, `src/core/hashCodec.js`, `src/core/geo.js`, `api/_lib/guard.js`, `api/geocode.js`, and `api/route.js`:

| Limit / Field | Schema / Client | API Proxy | Notes |
| --- | --- | --- | --- |
| Title & eyebrow (`MAX_TITLE_LEN`) | `44` chars | — | Control chars stripped, trimmed. |
| Stop label (`MAX_LABEL_LEN`) | `48` chars | `60` chars (`geocode`) | Geocode also caps `displayName` at `140` chars and `region` at `48` chars. |
| Trip name (`MAX_TRIP_NAME_LEN`) | `36` chars | — | Control chars stripped, trimmed. |
| Outro watermark (`outroWatermark`) | `32` chars | — | Control chars stripped, trimmed. |
| Search query (`q`) | `2–100` chars | `2–100` chars (`geocode`) | Lowercased, control chars stripped, whitespace collapsed; max `6` results. |
| Trips (`MAX_TRIPS`) | `1–12` | — | Empty `trips` throws validation error. |
| Stops per trip (`MAX_STOPS_PER_TRIP`) | `20` | — | First stop mode forced to `car`. |
| Total legs (`MAX_TOTAL_LEGS`) | `120` | — | Enforced across all trips in `validatePlan()`. |
| Route geometry points (`MAX_ROUTE_PTS`) | `240` pts | `220` pts (`route`) | Proxy arc-length resamples with latitude & antimeridian scaling. |
| Distance (`distanceKm`) | `0–45,000` km | `0–12,000` km (`route`) | Proxy rejects straight-line legs `> 4,800` km (`overview=simplified` above `1,500` km). Client skips proxy for `< 0.3` or `> 4,800` km. |
| Latitude (`lat`) | `[-85, 85]` | `[-90, 90]` (`geocode`) / `[-85, 85]` (`route`) | `route` checks both inputs and returned coordinates. |
| Longitude (`lon`) | `[-180, 180]` | `[-180, 180]` | Rounded to 5 decimal places in schema & proxies. |
| Year | `1950–2100` | — | Falls back to current year if invalid. |
| Duration (`durationSec`) | `10–90s` (default `24s`) | — | Clamped on validation. |
| Vehicle scale (`vehicleScale`) | `0.6–1.6` (default `1.05`) | — | UI slider spans `0.65–1.50`. |
| Line thickness (`lineThickness`) | `0.5–2.2` (default `1.0`) | — | Matches UI slider `0.50–2.20`. |
| Import JSON/CSV/GPX/KML (`MAX_IMPORT_BYTES`) | `1,500,000` B (1.5 MB) | — | Checked before parsing. |
| Local audio bed | `25,000,000` B (25 MB) | — | Stays strictly in browser memory (`ObjectURL`), revoked on clear/`pagehide`. |
| Share hash (`MAX_HASH_CHARS`) | `24,000` chars | — | Base64url-encoded v2 payload (`#plan=`, `#view=`, or `z.` compressed). |
| Decompressed share hash (`MAX_DECOMPRESSED_BYTES`) | `120,000` bytes | — | Streaming cap cancels `DecompressionStream` immediately on overflow. |
| IDs / Colors / Countries | `[a-zA-Z0-9_-]{1,36}` / `#RRGGBB` / `[A-Z]{2}` | — | Trip & stop IDs deduplicated; invalid country falls back to `UN`. |
| Modes / Line styles | `car`, `bus`, `train`, `flight` / `by_mode`, `by_trip`, `solid`, `dashed`, `dotted`, `rail` | — | Per-trip override allows `''`, `solid`, `dashed`, `dotted`, `rail`. |
| Aspect / Units / Theme / Mood | `9:16|4:5|1:1|16:9` / `km|mi` / `midnight|vintage|minimal` / `auto|day|golden|night` | — | Strict allowlists in `schema.js`. |
| Upstream response bytes | — | `256 KiB` (`262,144` B) `geocode` / `2.5 MiB` (`2,621,440` B) `route` | Exceeding cap returns HTTP `413`. |
| Request timeouts | `10s` | `6s` | Proxy returns `504` on timeout. |
| Client cache size | `100` entries each | — | Separate FIFO `Map`s for geocode and route. |
| Rate limits (fixed window) | Halts batch on `429`/`403` | `30/min` (`geocode`), `60/min` (`route`) | `maxBuckets: 5000` FIFO cap per warm instance; `Retry-After: 60`. |

## Production Notes for Self-Hosters

- **Upstream overrides:** Set `NOMINATIM_ORIGIN` and/or `OSRM_ORIGIN` to point at self-hosted instances. Only valid `https://` origins without credentials are accepted; invalid values fall back to the public defaults.
- **Reverse-proxy IP headers:** On non-Vercel deployments, your edge proxy **must strip or overwrite** incoming `x-vercel-forwarded-for` and `x-real-ip` headers (and append the true client IP to `x-forwarded-for`). Otherwise clients can spoof those headers to bypass per-IP rate limits.
- **Distributed rate limiting & WAF:** The in-memory fixed-window limiter in `api/_lib/guard.js` is best-effort per warm serverless instance. For high-traffic deployments, enable **Vercel Firewall / WAF** rate-limiting rules (or a shared Redis store) in front of `/api/*`.
- **Dependency hygiene:** Run `npm run audit:prod` regularly (also executed in CI).
- **Secrets & data:** Never commit `.env` files or personal location histories to public repositories.

## Reporting a Vulnerability

Please open a private security advisory on the GitHub repository (**Security → Report a vulnerability**) rather than filing a public issue with exploit details.
