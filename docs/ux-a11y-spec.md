# Travel Timeline 3D — UX & Accessibility Specification (T2-01)

Target handoff: `T2-05` (`src/style.css`) and `T2-06` (`src/ui/app.js`, using `T2-03` `TRIP_PALETTE_NAMES`).  
Baseline audited: `src/style.css` (932 lines), `src/ui/app.js` (1447 lines), `src/core/constants.js` (127 lines).

---

## 1. UX Flow & Information Architecture

### Top-Level Structure & Landmarks
- `<header class="topbar">`: brand (`<h1 class="brand-title">Travel Timeline 3D</h1>`), preset selector, action buttons (collapsed into `More` menu on `<768px`), primary `Export Video`.
- Optional non-destructive banner `<div class="preview-banner" role="region" aria-label="Shared plan preview">` rendered directly under `.topbar` whenever `#plan=` hash preview is active.
- Mobile segmented switcher `<div class="mobile-view-switch" role="tablist" aria-label="Workspace view">` visible only at `<980px`, defaulting to **`preview`** so the 3D globe and transport bar appear immediately above the fold.
- `<main class="workspace" data-mobile-view="preview|edit">`:
  - `<aside class="sidebar" aria-label="Trip builder controls">` containing `.draft-bar`, `.tabs` (`role="tablist"`), and `<div class="sidebar-scroll" id="sidebar-content" role="tabpanel">`.
  - `<section class="stage-pane" aria-label="Live reel preview">` containing `.canvas-frame` and `.transport-bar`.
- `<div class="toast" role="status" aria-live="polite" aria-atomic="true">` (switches to `role="alert"` on error) and `<div id="modal-host">` (sibling outside `inert` background regions).

---

## 2. Color Tokens & Contrast (WCAG AA >= 4.5:1)

- Add `color-scheme: dark;` on `:root`.
- Update `--text-muted: #64748b` → **`#788ba3`** (verified 5.74:1 on `--bg-app`, 5.45:1 on `--bg-panel`, 5.12:1 on `--bg-surface`, 4.64:1 on `--bg-surface-hover`).
- Replace hard-coded inline colors in `src/ui/app.js` (accordion caret, inline `Line style` label, load error messages) with CSS classes using tokens (`var(--text-muted)`, `var(--text-secondary)`, `var(--danger)`).
- Ensure custom user-picked trip colors stay readable on `.trip-month-tag` by blending dark hex colors toward `#f8fafc` until `contrastRatio >= 4.5` (and add a subtle translucent ring on `.trip-dot`).
- Use `TRIP_PALETTE_NAMES` exported from `src/core/constants.js` (`T2-03`) for screen-reader `aria-label`s on color swatches.

---

## 3. Focus Rings & Reduced Motion (`src/style.css`)

- Remove `outline: none;` from `.select:focus, .input:focus`.
- Keep crisp visible `:focus-visible` outlines (`outline: 2px solid var(--accent); outline-offset: 2px;`) on all interactive controls.
- On edge-to-edge children inside `overflow: hidden` containers (`.trip-header`, `.search-result-btn`), use `outline-offset: -2px; position: relative; z-index: 1;` so focus rings are never clipped.
- Add `@media (prefers-reduced-motion: reduce)` neutralizing transitions/transforms, disabling `.spinner` infinite spin, and keeping loading text visible.

---

## 4. ARIA, Landmarks & Keyboard Map

- `.brand-title` → `<h1>` (keep visual size/weight).
- Wire `<label for="...">` with explicit `id`s on `addField()`, sliders (`slider-duration`, `slider-vehicle-scale`, `slider-line-thickness`), and toggles (`aria-valuetext` on sliders and scrubber).
- `.tabs` and `.mobile-view-switch`: `role="tablist"`, `role="tab"`, `aria-selected`, `aria-controls`, `tabindex="0|-1"`, `ArrowLeft`/`ArrowRight`/`Home`/`End` navigation, and `role="tabpanel"`.
- Trip accordions: `aria-expanded`, `aria-controls`, matching `id` + `role="region"` + `aria-labelledby`, chevron inside `<span aria-hidden="true">`.
- Privacy modal: `aria-labelledby`, `aria-describedby`, close `×` button, focus entry to primary button, `Tab`/`Shift+Tab` trap, `Escape` close, focus restore to `#btn-security`, and `inert` on background landmarks (`.topbar`, `.workspace`, `.preview-banner`, `.mobile-view-switch`).
- Live regions: `routeStatusEl`, `loadingOverlay` (`role="status"` / `role="alert"` on error), `exportOverlay` `.export-bar-track` (`role="progressbar"`, `aria-valuemin="0"`, `aria-valuemax="100"`, `aria-valuenow`), error toasts (`role="alert"`, 6s timeout), undo toasts (`5.5s` timeout, pause on hover/focus).
- Icon buttons (`↑`, `↓`, `×`, `↺`, swatch circles): context-rich `aria-label`s, `aria-pressed` on swatches, `aria-hidden="true"` on decorative glyphs.
- Global keyboard shortcuts (ignored in text inputs/selects/modals/export): `Space` (play/pause), `ArrowLeft`/`ArrowRight` (±1s, `Shift`: ±5s), `R` (restart), `Ctrl/Cmd+Z` (undo), `Ctrl/Cmd+Shift+Z` / `Ctrl+Y` (redo), `Escape` (close modal/menu).

---

## 5. Data-Safety UI Specs

- **Multi-draft switcher (`.draft-bar`):** Up to 10 local drafts (`#draft-select`, `+ New`, duplicate, inline rename, delete with Undo toast), count indicator (`2/10`), disabled during export and `#plan=` preview.
- **`#plan=` Shared Preview banner (`.preview-banner`):** `"Previewing shared plan — your saved drafts are untouched"` + `"Save as New Draft"` / `"Exit Preview"`.
- **Undo / Redo buttons & toast:** Compact `#btn-undo` / `#btn-redo` buttons (disabled when stack empty); Undo action button inside `.toast` for destructive actions (`Delete Trip`, `Remove stop`, `Delete draft`, preset switch).
- **`presetSelect`:** Reset to `""` (`Custom`) whenever the loaded/mutated plan diverges from a preset.

---

## 6. Responsive Mobile `<980px` & Narrow Phone (`320–420px`)

- Use `100dvh` with `100vh` fallback on `.studio-shell` and `.canvas-frame`.
- On `<980px`, show `.mobile-view-switch` (`Preview` | `Edit`) defaulting to `preview` so the 3D globe renders above the fold. Call `engine.resize?.()` if switching back to `preview` when canvas size changed.
- On `<768px`, collapse secondary topbar buttons (`Share Link`, `Save JSON`, `Import JSON`, `Privacy`) into a compact `More` menu (`aria-haspopup="menu"`, `aria-expanded`, `Escape` + outside-click close), keeping `presetSelect` and `Export Video` visible.
- On `<420px`, let `.trip-controls` span trip name full-width above `[month | color]` and wrap `.transport-bar` `.scrubber` onto its own full-width row.
- Fix `Delete Trip` stretch by replacing `.toolbar-row` with `.trip-actions-row` (`flex: 0 0 auto; white-space: nowrap;`).
- Add `max-height: 240px; overflow-y: auto;` on `.search-results`, `max-height: 90dvh; overflow-y: auto;` on `.modal-card`, Firefox `scrollbar-width: thin`, safe-area insets on `.toast`, and `44px` minimum touch targets under `@media (pointer: coarse)`.
- Add `.sr-only` utility class.
