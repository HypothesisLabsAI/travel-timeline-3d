"""End-to-end smoke test for Travel Timeline 3D (served with strict CSP from vercel.json)."""

import functools
import http.server
import json
import os
import socketserver
import sys
import threading
import time
from pathlib import Path

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[2]
DIST_DIR = ROOT / "dist"
VERCEL_CFG = ROOT / "vercel.json"


def load_security_headers():
    cfg = json.loads(VERCEL_CFG.read_text(encoding="utf-8"))
    for rule in cfg.get("headers", []):
        if rule.get("source") == "/(.*)":
            return {h["key"]: h["value"] for h in rule.get("headers", [])}
    return {}


def make_handler(sec_headers):
    class StrictHandler(http.server.SimpleHTTPRequestHandler):
        def end_headers(self):
            for k, v in sec_headers.items():
                self.send_header(k, v)
            super().end_headers()

        def log_message(self, format, *args):
            pass

    return functools.partial(StrictHandler, directory=str(DIST_DIR))


def start_server():
    headers = load_security_headers()
    handler = make_handler(headers)
    httpd = socketserver.TCPServer(("127.0.0.1", 0), handler)
    port = httpd.server_address[1]
    thread = threading.Thread(target=httpd.serve_forever, daemon=True)
    thread.start()
    return httpd, port


def run():
    if not (DIST_DIR / "index.html").is_file():
        print("ERROR: dist/index.html missing — run npm run build first.", file=sys.stderr)
        sys.exit(1)

    httpd, port = start_server()
    base_url = f"http://127.0.0.1:{port}"
    console_errors = []
    page_errors = []
    csp_violations = []
    external_reqs = []
    api_route_calls = []

    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(
                headless=True,
                args=[
                    "--use-gl=angle",
                    "--use-angle=swiftshader",
                    "--enable-webgl",
                    "--enable-unsafe-swiftshader",
                    "--ignore-gpu-blocklist",
                    "--no-sandbox",
                ],
            )
            context = browser.new_context(viewport={"width": 1440, "height": 900}, accept_downloads=True)
            page = context.new_page()

            def on_console(msg):
                if msg.type == "error":
                    txt = msg.text
                    # Expected offline stub for /api/route when static server has no serverless backend
                    if "/api/route" in txt or "Failed to load resource: the server responded with a status of 404" in txt:
                        return
                    console_errors.append(txt)
                if "Content Security Policy" in msg.text or "securitypolicyviolation" in msg.text:
                    csp_violations.append(msg.text)

            page.on("console", on_console)
            page.on("pageerror", lambda err: page_errors.append(str(err)))

            def on_request(req):
                url = req.url
                if url.startswith("http") and not url.startswith(base_url):
                    external_reqs.append(url)
                if "/api/route" in url:
                    api_route_calls.append(url)

            page.on("request", on_request)

            # Intercept /api/route cleanly so static CI never logs noisy 404s
            page.route("**/api/route*", lambda route: route.fulfill(
                status=200,
                content_type="application/json",
                body=json.dumps({"pts": [], "distanceKm": 0}),
            ))

            page.goto(base_url, wait_until="domcontentloaded", timeout=30000)
            # Listen directly for CSP securitypolicyviolation events
            page.evaluate("""() => {
                window.__cspViolations = [];
                document.addEventListener('securitypolicyviolation', (e) => {
                    window.__cspViolations.push(`${e.violatedDirective}:${e.blockedURI}`);
                });
            }""")

            page.wait_for_selector("#loading-overlay", state="hidden", timeout=30000)
            assert page.locator("#btn-export-video").is_enabled(timeout=10000), "Export button stayed disabled"

            # Check initial 9:16 canvas dimensions
            dims = page.evaluate("() => { const c = document.getElementById('globe-stage'); return [c.width, c.height]; }")
            assert dims == [1080, 1920], f"Expected 1080x1920 default, got {dims}"

            # 1. Trips tab: Inline rename + Return Home + Bulk Import modal
            stop_input = page.locator(".stop-label-input").first
            assert stop_input.is_visible(), "Inline stop rename input missing"
            orig_label = stop_input.input_value()
            stop_input.fill(f"{orig_label} Central")
            stop_input.dispatch_event("change")
            assert page.locator(".stop-label-input").first.input_value() == f"{orig_label} Central"

            before_stops = page.locator(".stop-card").count()
            page.locator(".btn-return-home").first.click()
            assert page.locator(".stop-card").count() == before_stops + 1, "Return Home did not append stop"

            # Bulk Import modal: reject unsafe XML, then import valid GPX
            page.click("#btn-bulk-import")
            page.wait_for_selector("#bulk-import-textarea", state="visible")
            page.fill("#bulk-import-textarea", '<!DOCTYPE gpx [<!ENTITY xxe "bad">]><gpx></gpx>')
            page.click("#btn-bulk-apply")
            assert "Unsafe XML" in page.locator(".modal-card .status-banner.error").inner_text(), "XXE guard did not trigger"

            valid_gpx = (
                '<gpx version="1.1">'
                '<wpt lat="48.8566" lon="2.3522"><name>Paris</name></wpt>'
                '<wpt lat="41.9028" lon="12.4964"><name>Rome</name></wpt>'
                '</gpx>'
            )
            page.fill("#bulk-import-textarea", valid_gpx)
            assert "GPX" in page.locator("#bulk-preview-count").inner_text()
            page.click("#btn-bulk-apply")
            page.wait_for_selector("#bulk-import-textarea", state="hidden", timeout=5000)

            # 2. Style & Timing tab: aspect ratio, distance unit, theme, lighting, watermark, safe zones, codec badge
            page.click("#tab-style")
            page.wait_for_selector("#select-aspect-ratio", state="visible")
            assert page.locator("#codec-preflight-badge").is_visible(), "Codec preflight badge missing"

            for ratio, expected in [("16:9", [1920, 1080]), ("1:1", [1080, 1080]), ("4:5", [1080, 1350]), ("9:16", [1080, 1920])]:
                page.select_option("#select-aspect-ratio", ratio)
                frame_ar = page.locator(".canvas-frame").get_attribute("data-aspect")
                assert frame_ar == ratio, f"Expected data-aspect={ratio}, got {frame_ar}"
                dims = page.evaluate("() => { const c = document.getElementById('globe-stage'); return [c.width, c.height]; }")
                assert dims == expected, f"Expected {expected} for {ratio}, got {dims}"

            page.select_option("#select-distance-unit", "mi")
            assert "mi" in page.locator(".stat-val").first.inner_text(), "Distance unit did not switch to mi"

            page.select_option("#select-globe-theme", "vintage")
            page.select_option("#select-lighting-mood", "golden")
            page.fill("#field-watermark", "@testcreator")
            page.locator("#field-watermark").dispatch_event("change")

            page.check("#toggle-safe-zones")
            assert page.locator(".safe-zone-overlay").is_visible(), "Safe-zone overlay should be visible"
            page.uncheck("#toggle-safe-zones")
            assert not page.locator(".safe-zone-overlay").is_visible(), "Safe-zone overlay should hide"

            # 3. Privacy modal copy check & Escape close
            page.click("#btn-security")
            modal_text = page.locator(".modal-card").inner_text()
            assert "30 req/min" in modal_text and "60 req/min" in modal_text, "Privacy modal missing rate-limit copy"
            assert "never uploaded" in modal_text.lower(), "Privacy modal missing local audio copy"
            page.keyboard.press("Escape")
            page.wait_for_selector(".modal-card", state="hidden")

            # 4. Cover PNG download
            with page.expect_download(timeout=30000) as dl_info:
                page.click("#btn-cover-png")
            dl = dl_info.value
            assert dl.suggested_filename.endswith("-cover.png"), f"Unexpected cover filename: {dl.suggested_filename}"

            # 5. Compressed #view=z.* share link & no auto-fetch of /api/route
            page.click("#btn-share-link")
            time.sleep(0.3)
            share_hash = page.evaluate("() => window.location.hash")
            assert share_hash.startswith("#plan="), f"Expected #plan= hash, got {share_hash[:24]}"
            view_hash = "#view=" + share_hash[len("#plan="):]

            api_route_calls.clear()
            view_page = context.new_page()
            view_page.on("request", lambda r: api_route_calls.append(r.url) if "/api/route" in r.url else None)
            view_page.goto(f"{base_url}/{view_hash}", wait_until="domcontentloaded", timeout=30000)
            view_page.wait_for_selector("#loading-overlay", state="hidden", timeout=30000)
            assert "viewer-mode" in (view_page.locator(".studio-shell").get_attribute("class") or ""), "Missing viewer-mode class"
            assert view_page.locator(".viewer-banner").is_visible(), "Viewer banner should be visible"
            assert not view_page.locator("#sidebar-pane").is_visible(), "Sidebar should be hidden in viewer mode"
            assert len(api_route_calls) == 0, f"Viewer link auto-fetched /api/route: {api_route_calls}"

            view_page.click("#btn-viewer-open-editor")
            assert "viewer-mode" not in (view_page.locator(".studio-shell").get_attribute("class") or ""), "Did not exit viewer mode"
            assert view_page.locator("#sidebar-pane").is_visible(), "Sidebar should appear after Open in Editor"
            view_page.close()

            # 6. Mobile 390x844 viewport check
            mob = browser.new_context(viewport={"width": 390, "height": 844})
            mp = mob.new_page()
            mp.route("**/api/route*", lambda route: route.fulfill(
                status=200,
                content_type="application/json",
                body=json.dumps({"pts": [], "distanceKm": 0}),
            ))
            mp.on("pageerror", lambda err: page_errors.append(f"mobile: {err}"))
            mp.goto(base_url, wait_until="domcontentloaded", timeout=30000)
            mp.wait_for_selector("#loading-overlay", state="hidden", timeout=30000)
            assert mp.locator("#stage-pane").is_visible(), "Mobile should default to Preview"
            mp.click("#tab-mobile-edit")
            assert mp.locator("#sidebar-pane").is_visible(), "Mobile Edit tab should show sidebar"
            mp.click("#btn-topbar-more")
            assert mp.locator("#topbar-more-menu").is_visible(), "Mobile More menu should open"
            mp.keyboard.press("Escape")
            assert not mp.locator("#topbar-more-menu").is_visible(), "Mobile More menu should close on Escape"
            mob.close()

            dom_csp = page.evaluate("() => window.__cspViolations || []")
            csp_violations.extend(dom_csp)
            page.unroute_all(behavior="ignoreErrors")
            browser.close()
    finally:
        httpd.shutdown()
        httpd.server_close()

    print(f"CSP VIOLATIONS: {csp_violations}")
    print(f"EXTERNAL REQS: {external_reqs}")
    print(f"CONSOLE ERRORS: {console_errors}")
    print(f"PAGE ERRORS: {page_errors}")

    if csp_violations or external_reqs or console_errors or page_errors:
        sys.exit(1)
    print("E2E smoke suite PASSED")


if __name__ == "__main__":
    run()
