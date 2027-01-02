# Travel Timeline 3D

A privacy-first web studio that turns trips into a cinematic **9:16 3D globe travel reel** — complete with real road routes, smooth great-circle flight arcs, 3D vehicles (`car`, `bus`, `train`, `flight`), miniature landmarks, a glowing `JAN–DEC` progress strip, and direct in-browser video export.

Zero backend database. Zero sign-in. Deploy straight to **Vercel** without environment variables.

## Features

- **3D Globe Engine (`Three.js`):** Earth day/night imagery (`earth_blue.jpg`, `earth_night.jpg`), elevation displacement (`earth_topo.png`), glowing atmosphere, altitude-faded rotating clouds, country borders (`borders_slim.json`), and dual-layer shader route ribbons with halo glow.
- **3D Travel Modes:** Custom 3D `car`, `bus`, `train`, and `flight` models with contact shadows/glows and trip-colored accents.
- **Real Map Routes:** Ground legs fetch real driving paths via the hardened `/api/route` OSRM proxy (with smooth curved fallback when offline, over water, or `> 4,800 km`). Flights follow parabolic great-circle arcs. Shared `#plan=` links do not auto-fetch `/api/route` until you click **Fetch Real Roads**.
- **Vertical Reel HUD (`1080×1920`):**
  - Centered month/year headline with trip eyebrow
  - Active pill showing the **route breadcrumb** (`From → To • MODE • leg/total`, toggleable) or destination + mode + landmark when disabled, with a **separate subtitle line** for the landmark name and/or flight altitude (`ALT 24,000 FT` / `ALT 35,000 FT`, plus `NIGHT FLIGHT` on dark segments)
  - Live approximate kilometre odometer
  - **2-letter ISO country-code city badges** (e.g., `GB`, `FR`, `JP`) with arrival distance callouts
  - Full-width `JAN–DEC` color strip highlighting active and completed trips
- **Customizable Line Styles & Thickness:**
  - Global `lineStyleMode`: `by_mode` (default: Car = Solid, Bus = Dashed, Train = Rail-Tick, Flight = Marching Dots), `by_trip`, `solid`, `dashed`, `dotted`, `rail`
  - Per-trip override: Global Style, `solid`, `dashed`, `dotted`, or `rail`
  - Route line thickness slider: `0.50×–2.20×`
- **V7 Cinematic FX Toggles** (all enabled by default in **Style & Timing**):
  - **Comet Tail & Faded Past Trips** (`cometTail`)
  - **Fan Out Repeated Corridors** (`fanOutCorridors`)
  - **Arrival Shockwaves & Landmark Bounce** (`arrivalShockwaves`)
  - **From → To Pill & Leg Counter** (`showRouteBreadcrumb`)
  - **Outro Line-Style Legend** (`showModeLegend`, hidden automatically when global style is `solid`)
  - **Outro Sequential Replay Wave** (`outroReplayWave`)
  - **Golden-Hour & Night Atmosphere** (`ambientMood` — toggles warm golden-hour tint on coastal/tropical ground stops; long flights `> 3,200 km` still blend into night imagery)
- **Real-Time In-Browser Video Export:** Records the `1080×1920` composite canvas at `30 fps` (`6.5 Mbps` target bitrate) via `captureStream(30)` and `MediaRecorder`, preferring `MP4` (`video/mp4;codecs=avc1.42E01E`, `video/mp4`) when supported and falling back to `WebM` (`vp9`, `vp8`, or default `video/webm`). Includes cancellation and a `10s` finalization timeout.
- **Built-In Presets (3):**
  - **Europe & Japan (Demo)**
  - **India Highlights (Demo)**
  - **Start Fresh (2 Stops)**
- **Reusable & Shareable:** Interactive trip/stop/mode/month/color/landmark editor (20 landmark styles plus marker dot), city autocomplete via `/api/geocode`, `#plan=` URL hash sharing, strict JSON import/export (`1.5 MB` max), and `localStorage` autosave.
- **Security Hardened:** Strict CSP/HSTS/anti-framing headers (`vercel.json`), SSRF-safe allowlisted `/api/*` proxies with fixed-window rate limits, streaming byte caps, and XSS-safe DOM/canvas rendering. See [SECURITY.md](./SECURITY.md).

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
| `npm run check` | `node -e ...` | Runs `node --check` syntax verification across `api/`, `src/`, `tests/` (if present), and `vite.config.js`. |
| `npm test` | `node --test tests/*.test.js` | Runs unit tests (`tests/api-guard.test.js`, `tests/geo.test.js`, `tests/schema.test.js`). |
| `npm run build` | `vite build` | Produces the production bundle in `dist/` (`es2022`, `sourcemap: false`). |
| `npm run preview` | `vite preview` | Serves `dist/` locally **including the `/api/geocode` and `/api/route` proxy middlewares** and dev security headers. |
| `npm run audit:prod` | `npm audit --omit=dev --audit-level=high` | Checks production dependencies for high/critical advisories. |

## Deploy to Vercel

1. Push this repository to GitHub.
2. Import the repository at [vercel.com/new](https://vercel.com/new).
3. Vercel detects **Vite** (`npm run build` → `dist`), deploys `api/*.js` (`maxDuration: 10`, `memory: 256`), and applies `vercel.json` security and caching headers.
4. Click **Deploy** — no environment variables required.

## Open Data, Assets & Attribution

- **Earth Imagery (`public/globe/earth_blue.jpg`, `earth_night.jpg`):** NASA Blue Marble & Black Marble (public domain)
- **Elevation Texture (`public/globe/earth_topo.png`):** 2048×1024 8-bit grayscale topography/DEM texture *(source and license are not recorded in this repository — confirm provenance/attribution before public redistribution)*
- **Country Borders (`public/data/borders_slim.json`):** Natural Earth 1:50m (public domain)
- **Web Fonts (`public/fonts/inter-latin-wght-normal.woff2`):** Self-hosted variable Inter (`font-weight: 100 900`, `48 KB`)
- **Geocoding & Road Routes:** OpenStreetMap / Nominatim & Project OSRM *(public OSRM serves driving geometries, so `train` and `bus` legs also follow those corridors)*

Please retain required attributions when hosting or sharing publicly, and respect Nominatim/OSRM fair-use limits.

## License

No `LICENSE` file is currently included in this repository (adding one is tracked separately).
