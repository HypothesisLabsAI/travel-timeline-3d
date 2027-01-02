# Travel Timeline 3D

A privacy-first web studio that turns trips into a cinematic **3D globe travel reel** (`9:16`, `4:5`, `1:1`, or `16:9`) — complete with real road routes, smooth great-circle flight arcs, 3D vehicles (`car`, `bus`, `train`, `flight`), miniature landmarks, a glowing `JAN–DEC` progress strip, optional local audio mixing, and direct in-browser video export.

Zero backend database. Zero sign-in. Deploy straight to **Vercel** without environment variables.

## Features

- **Multi-Aspect Export & Preview:** Switch seamlessly between `9:16` Vertical (`1080×1920`), `4:5` Portrait (`1080×1350`), `1:1` Square (`1080×1080`), and `16:9` Landscape (`1920×1080`), with preview-only **Reels/TikTok/Shorts safe-zone guides**.
- **3D Globe Engine (`Three.js`):** Earth day/night imagery (`earth_blue.jpg`, `earth_night.jpg`), elevation displacement (`earth_topo.png`), glowing atmosphere, altitude-faded rotating clouds, single-draw-call country borders (`borders_slim.json`), **3 globe themes** (`midnight`, `vintage`, `minimal`), and **manual lighting moods** (`auto`, `day`, `golden`, `night`).
- **3D Travel Modes & Global Landmarks:** Custom 3D `car`, `bus`, `train`, and `flight` models plus 26 procedural miniature landmarks — including 5 global landmarks (`eiffel_tower`, `colosseum`, `torii_gate`, `clock_tower`, `obelisk`).
- **Real Map Routes & Fast Editing:** Ground legs fetch real driving paths via the hardened `/api/route` OSRM proxy (with smooth curved fallback when offline, over water, or `> 4,800 km`). Flights follow parabolic great-circle arcs. Edit faster with **inline stop rename**, **drag-and-drop stop reordering**, one-click **`+ Return Home`**, and **bulk import** (CSV/text, GPX, KML with XML entity protection).
- **Dynamic HUD & Distance Units:** Toggle between **kilometers (`km`)** and **miles (`mi`)**, customize eyebrow/title/year, add an optional **outro watermark** (`@yourhandle`), and preview segmented multi-trip `JAN–DEC` progress pills when multiple trips share a month.
- **Customizable Line Styles & Cinematic FX:**
  - Global `lineStyleMode`: `by_mode`, `by_trip`, `solid`, `dashed`, `dotted`, `rail` (plus per-trip overrides and `0.50×–2.20×` thickness)
  - Toggles: `cometTail`, `fanOutCorridors`, `arrivalShockwaves`, `showRouteBreadcrumb`, `showModeLegend`, `outroReplayWave`, `ambientMood`
- **Local-Only Video Export & Audio Bed:** Records the composite canvas at `30 fps` (`6.5 Mbps`) via `captureStream(30)` and `MediaRecorder`, with a **codec pre-flight badge**, optional **local-only audio bed mixing** (never uploaded), tab-hidden warning during recording, cancellation, `10s` finalization timeout, and **Cover PNG** export at the active resolution.
- **Compressed Share Links & Read-Only Viewer:** Share editable `#plan=z.*` or read-only **`#view=z.*`** links compressed with native `deflate-raw` in the URL fragment only (never sent in HTTP requests, never auto-fetching `/api/route`).
- **Built-In Presets (3):** **Europe & Japan (Demo)**, **India Highlights (Demo)**, and **Start Fresh (2 Stops)**.
- **Security Hardened:** Strict CSP/HSTS/anti-framing headers (`vercel.json`), SSRF-safe allowlisted `/api/*` proxies with fixed-window rate limits, bounded decompression/stream caps, and XSS-safe DOM/canvas rendering. See [SECURITY.md](./SECURITY.md).

## Local Development & Scripts

Requires **Node.js `>=22`**.

```bash
npm install
npm run dev
```

Vite serves the app at `http://localhost:5173` and mounts the local `/api/geocode` and `/api/route` proxy handlers.

| Script | Command | Purpose |
| --- | --- | --- |
| `npm run dev` | `vite` | Start dev server (`:5173`) with local `/api/geocode` and `/api/route` proxies. |
| `npm run check` | `node -e ...` | Runs `node --check` syntax verification across `api/`, `src/`, `tests/`, and `vite.config.js`. |
| `npm test` | `node --test tests/*.test.js` | Runs Node unit tests (API guard, geo, schema, store, presets, bulk import, hash codec, v2.1 constants). |
| `npm run build` | `vite build` | Produces the production bundle in `dist/` (`es2022`, `sourcemap: false`). |
| `npm run preview` | `vite preview` | Serves `dist/` locally including `/api/*` proxy middlewares and security headers. |
| `npm run audit:prod` | `npm audit --omit=dev --audit-level=high` | Checks production dependencies for high/critical advisories. |
| E2E smoke suite | `python3 tests/e2e/smoke.py` | Runs Playwright Chromium E2E checks against `dist/` with strict `vercel.json` CSP headers (also runs in CI). |

## Deploy to Vercel & Optional Self-Hosting Env Vars

1. Push this repository to GitHub.
2. Import the repository at [vercel.com/new](https://vercel.com/new).
3. Vercel detects **Vite** (`npm run build` → `dist`), deploys `api/*.js` (`maxDuration: 10`, `memory: 256`), and applies `vercel.json` security and caching headers.
4. Click **Deploy** — no environment variables are required.

Optional self-hosting overrides (validated as **HTTPS-only, credential-free origins** in `api/_lib/guard.js`):

- `NOMINATIM_ORIGIN` — defaults to `https://nominatim.openstreetmap.org`
- `OSRM_ORIGIN` — defaults to `https://router.project-osrm.org`

## Open Data, Assets & Attribution

- **Earth Imagery (`public/globe/earth_blue.jpg`, `earth_night.jpg`):** NASA Blue Marble & Black Marble (public domain)
- **Elevation Texture (`public/globe/earth_topo.png`):** 2048×1024 8-bit grayscale topography/DEM texture *(source and license are not recorded in this repository — confirm provenance/attribution before public redistribution)*
- **Country Borders (`public/data/borders_slim.json`):** Natural Earth 1:50m (public domain)
- **Web Fonts (`public/fonts/inter-latin-wght-normal.woff2`):** Self-hosted variable Inter (`font-weight: 100 900`, `48 KB`)
- **Geocoding & Road Routes:** OpenStreetMap / Nominatim & Project OSRM *(public OSRM serves driving geometries, so `train` and `bus` legs also follow those corridors)*

Please retain required attributions when hosting or sharing publicly, and respect Nominatim/OSRM fair-use limits.

## License

Licensed under the [MIT License](./LICENSE).
