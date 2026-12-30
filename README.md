# Travel Timeline 3D

A reusable, privacy-first web studio that turns any list of trips into a cinematic **9:16 3D globe travel reel** — complete with real road routes, smooth great-circle flight arcs, oversized 3D vehicles (`car`, `bus`, `train`, `plane`), miniature landmarks, a glowing `JAN–DEC` progress bar, and direct in-browser video export.

Zero backend database. Zero sign-in. Deploy straight to **Vercel** in minutes.

## Features

- **3D Globe Reel Engine (`Three.js`):** NASA Blue & Black Marble terrain, elevation displacement, glowing atmosphere, animated clouds, country borders, and dual-layer glowing route ribbons.
- **Big, Clear 3D Travel Modes:** Custom-built 3D `car`, `bus`, `train`, and `plane` models with contact shadows and trip-colored accents.
- **Real Map Routes:** Ground legs automatically fetch real road paths via the hardened `/api/route` OSRM proxy (with graceful curved fallback if offline or over water); flights follow smooth parabolic great-circle arcs.
- **Reference-Reel Vertical HUD (`1080×1920`):** Bold centered month/year headline, active city + mode + landmark pill, live kilometre odometer, country-flag city badges, and a full-width `JAN–DEC` color strip with always-visible colorful trip months.
- **In-Browser Video Export:** Records the `1080×1920` composite canvas directly in your browser using `MediaRecorder` (`MP4` when supported by your browser, or `WebM` VP9/VP8).
- **Reusable & Shareable:**
  - Built-in showcase presets (*2026 Grand Sample* and *Coastal India Sample*)
  - Interactive trip, stop, mode, month, color, and landmark editor
  - City autocomplete search via `/api/geocode`
  - Shareable URL hash links (`#plan=...`) — never hits a server database
  - JSON import/export with strict schema validation
  - Automatic `localStorage` autosave
- **Security Hardened:** Strict CSP/HSTS/anti-framing headers in `vercel.json`, SSRF-proof allowlisted API proxies with rate limiting & timeouts, strict client-side schema caps, and XSS-safe DOM rendering. See [SECURITY.md](./SECURITY.md).

## Deploy to Vercel

1. Push this repository to GitHub (already ready to import!).
2. Go to [vercel.com/new](https://vercel.com/new) and import `travel-timeline-3d`.
3. Vercel automatically detects **Vite** (`npm run build` → `dist`), deploys the `api/*.js` serverless proxies, and applies `vercel.json` security headers.
4. Click **Deploy** — no environment variables required!

## Local Development

```bash
npm install
npm run dev
```

Vite runs at `http://localhost:5173` and mounts the exact same `/api/geocode` and `/api/route` handlers locally.

To test a production build:

```bash
npm run build
npm run preview
```

## Notes on Open Data & Attribution

- **Earth Imagery:** NASA Blue Marble & Black Marble (public domain)
- **Country Borders:** Natural Earth 1:50m (public domain)
- **Geocoding & Road Routes:** OpenStreetMap / Nominatim & Project OSRM *(note: public OSRM provides driving geometries, so train legs also use those real map corridors)*

Please retain attribution when sharing or hosting publicly, and respect Nominatim/OSRM fair-use limits.

## License

MIT
