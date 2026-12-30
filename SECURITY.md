# Security Policy

## Architecture & Privacy Model

**Travel Timeline 3D** is designed as a privacy-first, client-side studio:

- **Zero backend database:** User itineraries, stop names, and exported videos never leave the browser and are never logged or stored on any server.
- **No accounts or tracking:** Local persistence uses browser `localStorage` only. Share links encode sanitized trip metadata directly into the URL fragment (`#plan=...`), which browsers do not transmit to servers in HTTP requests.
- **No frontend secrets:** All external map/geocoding services are free and keyless.

## Implemented Protections

1. **Strict HTTP Security Headers (`vercel.json`)**
   - `Content-Security-Policy` blocking inline scripts, `eval`, unknown origins, objects, and framing (`frame-ancestors 'none'`).
   - `Strict-Transport-Security` (`max-age=63072000; includeSubDomains; preload`).
   - `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy`, `Cross-Origin-Opener-Policy`, `Cross-Origin-Resource-Policy`.

2. **SSRF-Safe Serverless Proxies (`api/geocode.js`, `api/route.js`)**
   - `GET`-only endpoints with hardcoded upstream hosts (`nominatim.openstreetmap.org` and `router.project-osrm.org`).
   - Strict coordinate bounds (`lat ∈ [-85, 85]`, `lon ∈ [-180, 180]`), query sanitization and length caps.
   - 6-second `AbortController` timeouts, sliding-window per-IP rate limits, CDN edge caching (`s-maxage`), and shaped JSON outputs (never exposing raw upstream errors or stack traces).
   - Route geometries are arc-length resampled to at most `220` points per leg.

3. **Client-Side Validation & XSS Prevention (`src/core/schema.js`)**
   - Strict schema validation on all imported JSON files, URL hash plans, and user inputs.
   - Hard resource caps: max `12` trips, max `20` stops per trip, max `120` legs, max `80`-char labels, strict hex color and enum checks, duration clamped to `10–90s`.
   - Zero raw `innerHTML` interpolation of user-controlled text — DOM uses `textContent` and canvas HUD uses `fillText()`.

## Production Notes for Self-Hosters

- Vercel's in-memory rate limiter in `api/*.js` is best-effort per warm serverless instance. For high-traffic deployments, consider adding **Vercel Firewall / WAF rate-limiting rules** (Dashboard → Security → Firewall) or Upstash Redis rate limiting in front of `/api/*`.
- Run `npm audit` periodically to keep dependencies clean.
- Do not commit personal location histories or `.env` files to public repositories.

## Reporting a Vulnerability

Please open a private security advisory on the GitHub repository (**Security → Report a vulnerability**) rather than filing a public issue with exploit details.
