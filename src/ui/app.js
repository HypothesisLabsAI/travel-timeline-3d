import {
  MONTHS_SHORT,
  TRAVEL_MODES,
  TRIP_PALETTE,
  MONUMENT_OPTIONS,
  LINE_STYLE_MODES,
  LINE_STYLE_OVERRIDES,
  LIMITS,
  STORAGE_KEY,
} from '../core/constants.js';
import {
  validatePlan,
  computePlanStats,
  encodePlanToHash,
  decodePlanFromHash,
  stripRoutesForStorage,
} from '../core/schema.js';
import { haversineKm, searchPlaces, fetchRoadRoute } from '../core/geo.js';
import { PRESETS, clonePreset } from '../core/presets.js';
import { GlobeReelEngine } from '../engine/globeEngine.js';

// Safe DOM builder — never interpolates user strings into innerHTML
function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'className') node.className = v;
    else if (k === 'text') node.textContent = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(node.style, v);
    else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2).toLowerCase(), v);
    else if (v === true) node.setAttribute(k, '');
    else node.setAttribute(k, String(v));
  }
  for (const child of Array.isArray(children) ? children : [children]) {
    if (child === null || child === undefined || child === false) continue;
    node.appendChild(typeof child === 'string' ? document.createTextNode(child) : child);
  }
  return node;
}

function fmtTime(sec) {
  const s = Math.max(0, Math.round(sec));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}

export function mountStudio(root) {
  // Initial state: URL hash -> localStorage -> Europe & Japan demo preset
  let plan = null;
  const hashPlan = decodePlanFromHash(window.location.hash);
  if (hashPlan) {
    plan = hashPlan;
  } else {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved) plan = validatePlan(JSON.parse(saved));
    } catch {
      // Ignore corrupt localStorage
    }
  }
  if (!plan) plan = validatePlan(clonePreset('europe-japan'));

  let activeTab = 'trips';
  let expandedTripId = plan.trips[0]?.id || null;
  let routeStatus = { text: '', kind: '' };
  let isFetchingRoutes = false;
  let searchState = new Map(); // tripId -> { query, results, loading, error }
  let toastTimer = null;
  let exportState = { active: false, pct: 0, label: '' };
  let showSecurityModal = false;

  // Refs updated without rebuilding the entire WebGL canvas
  const hudCanvas = el('canvas', { id: 'globe-stage', 'aria-label': '3D Globe Travel Reel Preview' });
  const loadingOverlay = el('div', { className: 'loading-overlay', id: 'loading-overlay' }, [
    el('div', { className: 'spinner' }),
    el('div', { text: 'Loading 3D Earth & borders…' }),
  ]);
  const exportBarFill = el('div', { className: 'export-bar-fill' });
  const exportLabel = el('div', { text: 'Recording 9:16 video…' });
  const exportOverlay = el('div', { className: 'export-overlay', style: { display: 'none' } }, [
    el('div', { className: 'spinner' }),
    exportLabel,
    el('div', { className: 'export-bar-track' }, [exportBarFill]),
    el('button', {
      type: 'button',
      className: 'btn btn-subtle',
      text: 'Cancel Export',
      onClick: () => engine?.cancelExport(),
    }),
  ]);

  const scrubber = el('input', {
    type: 'range',
    id: 'timeline-scrubber',
    className: 'scrubber',
    min: '0',
    max: String(plan.durationSec),
    step: '0.05',
    value: '0',
    'aria-label': 'Animation timeline scrubber',
  });
  const timeLabel = el('span', { className: 'transport-time', text: `00:00 / ${fmtTime(plan.durationSec)}` });
  const playBtn = el('button', {
    type: 'button',
    id: 'btn-play',
    className: 'btn btn-primary',
    text: 'Play',
    style: { minWidth: '72px' },
  });
  const restartBtn = el('button', {
    type: 'button',
    id: 'btn-restart',
    className: 'btn btn-ghost',
    text: '↺',
    title: 'Restart from beginning',
    'aria-label': 'Restart animation',
  });
  const exportBtn = el('button', {
    type: 'button',
    id: 'btn-export-video',
    className: 'btn btn-primary',
    text: 'Export Video',
  });

  const sidebarScroll = el('div', { className: 'sidebar-scroll', id: 'sidebar-content' });
  const tabTripsBtn = el('button', {
    type: 'button',
    id: 'tab-trips',
    className: 'tab-btn active',
    text: 'Trips',
    onClick: () => {
      activeTab = 'trips';
      syncTabs();
      renderSidebar();
    },
  });
  const tabStyleBtn = el('button', {
    type: 'button',
    id: 'tab-style',
    className: 'tab-btn',
    text: 'Style & Timing',
    onClick: () => {
      activeTab = 'style';
      syncTabs();
      renderSidebar();
    },
  });

  const fileInput = el('input', {
    type: 'file',
    accept: 'application/json,.json',
    className: 'hidden-input',
    id: 'import-json-input',
  });

  const toastEl = el('div', { className: 'toast', style: { display: 'none' }, role: 'status' });
  const modalHost = el('div');

  const presetSelect = el('select', {
    id: 'preset-select',
    className: 'select select-compact',
    'aria-label': 'Load demo preset',
  });
  PRESETS.forEach((p) => {
    presetSelect.appendChild(el('option', { value: p.id, text: p.label }));
  });
  presetSelect.value = 'europe-japan';
  presetSelect.addEventListener('change', () => {
    plan = validatePlan(clonePreset(presetSelect.value));
    expandedTripId = plan.trips[0]?.id || null;
    persistPlan();
    engine?.setPlan(plan, { resetTime: true });
    renderSidebar();
    showToast(`Loaded "${PRESETS.find((p) => p.id === presetSelect.value)?.label || 'preset'}"`);
    if (plan.useRoadRoutes) void enrichRoadRoutes({ quiet: true });
  });

  // Topbar
  const topbar = el('header', { className: 'topbar' }, [
    el('div', { className: 'brand' }, [
      el('div', { className: 'brand-mark', text: '3D' }),
      el('div', {}, [
        el('div', { className: 'brand-title', text: 'Travel Timeline 3D' }),
        el('div', { className: 'brand-sub', text: 'Privacy-first 9:16 Globe Reel Studio' }),
      ]),
    ]),
    el('div', { className: 'topbar-actions' }, [
      presetSelect,
      el('button', {
        type: 'button',
        id: 'btn-share-link',
        className: 'btn btn-ghost',
        text: 'Share Link',
        onClick: handleShareLink,
      }),
      el('button', {
        type: 'button',
        id: 'btn-export-json',
        className: 'btn btn-ghost',
        text: 'Save JSON',
        onClick: handleExportJson,
      }),
      el('button', {
        type: 'button',
        id: 'btn-import-json',
        className: 'btn btn-ghost',
        text: 'Import JSON',
        onClick: () => fileInput.click(),
      }),
      el('button', {
        type: 'button',
        id: 'btn-security',
        className: 'btn btn-ghost',
        text: 'Privacy',
        onClick: () => {
          showSecurityModal = true;
          renderModal();
        },
      }),
      exportBtn,
      fileInput,
    ]),
  ]);

  const workspace = el('main', { className: 'workspace' }, [
    el('aside', { className: 'sidebar', 'aria-label': 'Trip builder controls' }, [
      el('div', { className: 'tabs' }, [tabTripsBtn, tabStyleBtn]),
      sidebarScroll,
    ]),
    el('section', { className: 'stage-pane', 'aria-label': 'Live reel preview' }, [
      el('div', { className: 'canvas-frame' }, [hudCanvas, loadingOverlay, exportOverlay]),
      el('div', { className: 'transport-bar' }, [playBtn, restartBtn, scrubber, timeLabel]),
    ]),
  ]);

  root.appendChild(el('div', { className: 'studio-shell' }, [topbar, workspace, toastEl, modalHost]));

  // Engine initialization
  const engine = new GlobeReelEngine(hudCanvas, {
    onTimeUpdate: (t, dur) => {
      scrubber.max = String(dur);
      scrubber.value = String(t);
      timeLabel.textContent = `${fmtTime(t)} / ${fmtTime(dur)}`;
    },
    onStateChange: ({ playing, exporting }) => {
      playBtn.textContent = playing ? 'Pause' : 'Play';
      playBtn.disabled = exporting;
      scrubber.disabled = exporting;
      restartBtn.disabled = exporting;
      exportBtn.disabled = exporting;
      exportOverlay.style.display = exporting ? 'flex' : 'none';
    },
  });

  playBtn.addEventListener('click', () => engine.togglePlay());
  restartBtn.addEventListener('click', () => {
    engine.seek(0);
    engine.play();
  });
  scrubber.addEventListener('input', () => {
    engine.pause();
    engine.seek(Number(scrubber.value));
  });

  exportBtn.addEventListener('click', async () => {
    if (engine.exporting) return;
    exportState = { active: true, pct: 0, label: `Recording ${plan.durationSec}s vertical video…` };
    exportLabel.textContent = exportState.label;
    exportBarFill.style.width = '0%';
    try {
      const result = await engine.exportVideo((pct, t, dur) => {
        exportBarFill.style.width = `${Math.round(pct * 100)}%`;
        exportLabel.textContent = `Recording ${fmtTime(t)} / ${fmtTime(dur)} (${Math.round(pct * 100)}%)`;
      });
      if (!result) {
        showToast('Export cancelled');
        return;
      }
      const url = URL.createObjectURL(result.blob);
      const a = document.createElement('a');
      const slug = plan.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'travel-reel';
      a.href = url;
      a.download = `${slug}-${plan.year}.${result.ext}`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
      showToast(`Exported ${result.ext.toUpperCase()} (${(result.blob.size / 1_048_576).toFixed(1)} MB)`);
    } catch (err) {
      showToast(err?.message || 'Video export failed', true);
    }
  });

  fileInput.addEventListener('change', async () => {
    const file = fileInput.files?.[0];
    fileInput.value = '';
    if (!file) return;
    if (file.size > LIMITS.MAX_IMPORT_BYTES) {
      showToast('File too large (max 1.5 MB).', true);
      return;
    }
    try {
      const parsed = JSON.parse(await file.text());
      plan = validatePlan(parsed);
      expandedTripId = plan.trips[0]?.id || null;
      persistPlan();
      engine.setPlan(plan, { resetTime: true });
      renderSidebar();
      showToast('Imported plan successfully');
    } catch (err) {
      showToast(err?.message || 'Invalid JSON plan file', true);
    }
  });

  function showToast(msg, isError = false) {
    toastEl.textContent = msg;
    toastEl.style.display = 'block';
    toastEl.style.borderColor = isError ? 'rgba(248,113,113,0.45)' : 'rgba(56,189,248,0.4)';
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toastEl.style.display = 'none';
    }, 3200);
  }

  function persistPlan() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(stripRoutesForStorage(plan)));
    } catch {
      // Ignore storage quota errors
    }
  }

  function syncTabs() {
    tabTripsBtn.classList.toggle('active', activeTab === 'trips');
    tabStyleBtn.classList.toggle('active', activeTab === 'style');
  }

  function commitPlan({ resetTime = false, rerender = true } = {}) {
    persistPlan();
    engine.setPlan(plan, { resetTime });
    if (rerender) renderSidebar();
  }

  async function enrichRoadRoutes({ quiet = false } = {}) {
    if (isFetchingRoutes || !plan.useRoadRoutes) return;
    const tasks = [];
    for (const trip of plan.trips) {
      for (let i = 1; i < trip.stops.length; i++) {
        const stop = trip.stops[i];
        if (stop.mode !== 'flight' && (!Array.isArray(stop.routePts) || stop.routePts.length < 2)) {
          tasks.push({ from: trip.stops[i - 1], to: stop });
        }
      }
    }
    if (tasks.length === 0) {
      if (!quiet) {
        routeStatus = { text: 'All ground legs already use real map paths.', kind: 'ok' };
        renderSidebar();
      }
      return;
    }

    isFetchingRoutes = true;
    let done = 0;
    let fetched = 0;
    routeStatus = { text: `Fetching real road paths (0/${tasks.length})…`, kind: '' };
    renderSidebar();

    try {
      for (const task of tasks) {
        const res = await fetchRoadRoute(task.from, task.to);
        done += 1;
        if (res.pts && res.pts.length >= 2) {
          task.to.routePts = res.pts;
          task.to.distanceKm = res.distanceKm;
          fetched += 1;
        } else if (res.distanceKm > 0) {
          task.to.distanceKm = res.distanceKm;
        }
        routeStatus = { text: `Fetching real road paths (${done}/${tasks.length})…`, kind: '' };
        renderSidebar();
      }
      routeStatus = {
        text: fetched > 0 ? `Updated ${fetched} real map route${fetched === 1 ? '' : 's'}.` : 'Using curved routes (road paths unavailable for these legs).',
        kind: fetched > 0 ? 'ok' : '',
      };
      isFetchingRoutes = false;
      commitPlan({ resetTime: false, rerender: true });
    } catch {
      routeStatus = { text: 'Could not reach routing API; using smooth curved fallback.', kind: 'error' };
      isFetchingRoutes = false;
      renderSidebar();
    } finally {
      isFetchingRoutes = false;
    }
  }

  async function handleShareLink() {
    try {
      const hash = encodePlanToHash(plan);
      const url = `${window.location.origin}${window.location.pathname}${hash}`;
      window.history.replaceState(null, '', hash);
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(url);
        showToast('Shareable link copied (stored in URL hash only)');
      } else {
        showToast('Share link added to address bar');
      }
    } catch (err) {
      showToast(err?.message || 'Could not create share link', true);
    }
  }

  function handleExportJson() {
    const clean = stripRoutesForStorage(plan);
    const blob = new Blob([JSON.stringify(clean, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `travel-timeline-${plan.year}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    showToast('Saved JSON plan');
  }

  function addTrip() {
    if (plan.trips.length >= LIMITS.MAX_TRIPS) {
      showToast(`Maximum ${LIMITS.MAX_TRIPS} trips allowed.`, true);
      return;
    }
    const usedMonths = new Set(plan.trips.map((t) => t.monthIdx));
    let nextMonth = 0;
    for (let m = 0; m < 12; m++) {
      if (!usedMonths.has(m)) {
        nextMonth = m;
        break;
      }
    }
    const color = TRIP_PALETTE[plan.trips.length % TRIP_PALETTE.length];
    const id = `trip_${Date.now().toString(36)}`;
    const prevStop = plan.trips[0]?.stops[0] || { label: 'London', lat: 51.5072, lon: -0.1276, country: 'GB', monument: '' };
    plan.trips.push({
      id,
      name: `TRIP ${String(plan.trips.length + 1).padStart(2, '0')}`,
      monthIdx: nextMonth,
      color,
      stops: [
        {
          id: `s_${Date.now().toString(36)}`,
          label: prevStop.label,
          lat: prevStop.lat,
          lon: prevStop.lon,
          country: prevStop.country,
          monument: prevStop.monument || '',
          mode: 'car',
        },
      ],
    });
    expandedTripId = id;
    commitPlan({ rerender: true });
  }

  function renderTripsTab() {
    const frag = document.createDocumentFragment();

    frag.appendChild(
      el('div', { className: 'toolbar-row' }, [
        el('button', {
          type: 'button',
          id: 'btn-add-trip',
          className: 'btn btn-subtle',
          text: '+ Add Trip',
          onClick: addTrip,
        }),
        el('button', {
          type: 'button',
          id: 'btn-fetch-routes',
          className: 'btn btn-subtle',
          text: isFetchingRoutes ? 'Fetching…' : 'Fetch Real Roads',
          disabled: isFetchingRoutes || !plan.useRoadRoutes,
          onClick: () => enrichRoadRoutes({ quiet: false }),
        }),
      ])
    );

    if (routeStatus.text) {
      frag.appendChild(
        el('div', {
          className: `status-banner ${routeStatus.kind || ''}`,
          text: routeStatus.text,
        })
      );
    }

    const list = el('div', { className: 'trip-list' });
    plan.trips.forEach((trip, ti) => {
      const isOpen = expandedTripId === trip.id;
      let tripKm = 0;
      for (let i = 1; i < trip.stops.length; i++) {
        const s = trip.stops[i];
        const p = trip.stops[i - 1];
        tripKm += typeof s.distanceKm === 'number' && s.distanceKm > 0 ? s.distanceKm : haversineKm(p.lat, p.lon, s.lat, s.lon) * (s.mode === 'flight' ? 1 : 1.18);
      }

      const item = el('div', { className: 'trip-item' });
      const header = el('button', {
        type: 'button',
        className: 'trip-header',
        onClick: () => {
          expandedTripId = isOpen ? null : trip.id;
          renderSidebar();
        },
      }, [
        el('span', { className: 'trip-dot', style: { background: trip.color } }),
        el('div', { className: 'trip-meta' }, [
          el('div', { className: 'trip-name-row' }, [
            el('span', { className: 'trip-month-tag', text: MONTHS_SHORT[trip.monthIdx], style: { color: trip.color } }),
            el('span', { className: 'trip-title-text', text: trip.name }),
          ]),
          el('div', {
            className: 'trip-sub-text',
            text: `${trip.stops.length} stop${trip.stops.length === 1 ? '' : 's'} · ${Math.round(tripKm).toLocaleString('en-US')} km`,
          }),
        ]),
        el('span', { text: isOpen ? '▾' : '▸', style: { color: '#64748b' } }),
      ]);
      item.appendChild(header);

      if (isOpen) {
        const body = el('div', { className: 'trip-body' });

        // Trip name, month, color controls
        const nameInput = el('input', {
          type: 'text',
          className: 'input',
          value: trip.name,
          maxlength: String(LIMITS.MAX_TRIP_NAME_LEN),
          'aria-label': 'Trip name',
          onChange: (ev) => {
            trip.name = ev.target.value.trim().slice(0, LIMITS.MAX_TRIP_NAME_LEN) || trip.name;
            commitPlan({ rerender: true });
          },
        });
        const monthSel = el('select', {
          className: 'select',
          'aria-label': 'Trip month',
          onChange: (ev) => {
            trip.monthIdx = Number(ev.target.value);
            commitPlan({ rerender: true });
          },
        });
        MONTHS_SHORT.forEach((m, mi) => {
          monthSel.appendChild(el('option', { value: String(mi), text: m, selected: mi === trip.monthIdx }));
        });
        const colorInp = el('input', {
          type: 'color',
          className: 'color-input',
          value: trip.color,
          'aria-label': 'Trip color',
          onInput: (ev) => {
            trip.color = ev.target.value.toUpperCase();
            commitPlan({ rerender: false });
          },
          onChange: () => renderSidebar(),
        });

        body.appendChild(el('div', { className: 'trip-controls' }, [nameInput, monthSel, colorInp]));

        // Quick swatches + delete trip button
        const swatches = el('div', { className: 'color-swatches' });
        TRIP_PALETTE.forEach((hex) => {
          swatches.appendChild(
            el('button', {
              type: 'button',
              className: `swatch-btn ${trip.color.toUpperCase() === hex ? 'active' : ''}`,
              style: { background: hex },
              title: hex,
              'aria-label': `Set color ${hex}`,
              onClick: () => {
                trip.color = hex;
                commitPlan({ rerender: true });
              },
            })
          );
        });
        const tripActions = el('div', { className: 'toolbar-row' }, [
          swatches,
          el('button', {
            type: 'button',
            className: 'btn btn-danger-ghost',
            text: 'Delete Trip',
            disabled: plan.trips.length <= 1,
            onClick: () => {
              plan.trips.splice(ti, 1);
              expandedTripId = plan.trips[0]?.id || null;
              commitPlan({ rerender: true });
            },
          }),
        ]);
        body.appendChild(tripActions);

        const tripLineSel = el('select', {
          className: 'select',
          'aria-label': `Line style for ${trip.name}`,
          onChange: (ev) => {
            trip.lineStyle = ev.target.value;
            commitPlan({ rerender: false });
          },
        });
        LINE_STYLE_OVERRIDES.forEach((opt) => {
          tripLineSel.appendChild(el('option', { value: opt.id, text: opt.label, selected: opt.id === (trip.lineStyle || '') }));
        });
        body.appendChild(
          el('div', { className: 'stop-sub' }, [
            el('span', { text: 'Line style', style: { fontSize: '12px', color: '#94a3b8', whiteSpace: 'nowrap' } }),
            tripLineSel,
          ])
        );

        // Stops list with travel mode connectors
        const stopsEl = el('div', { className: 'stops-list' });
        trip.stops.forEach((stop, si) => {
          if (si > 0) {
            const prev = trip.stops[si - 1];
            const dist = typeof stop.distanceKm === 'number' && stop.distanceKm > 0
              ? stop.distanceKm
              : haversineKm(prev.lat, prev.lon, stop.lat, stop.lon) * (stop.mode === 'flight' ? 1 : 1.18);

            const modeSel = el('select', {
              className: 'mode-select',
              'aria-label': `Travel mode from ${prev.label} to ${stop.label}`,
              onChange: (ev) => {
                stop.mode = ev.target.value;
                stop.routePts = null;
                stop.distanceKm = null;
                commitPlan({ rerender: true });
                if (stop.mode !== 'flight' && plan.useRoadRoutes) {
                  void enrichRoadRoutes({ quiet: true });
                }
              },
            });
            TRAVEL_MODES.forEach((m) => {
              modeSel.appendChild(el('option', { value: m, text: m.toUpperCase(), selected: m === stop.mode }));
            });

            stopsEl.appendChild(
              el('div', { className: 'leg-connector' }, [
                el('div', { className: 'leg-line', style: { background: trip.color } }),
                modeSel,
                el('span', { className: 'dist-tag', text: `${Math.round(dist).toLocaleString('en-US')} km` }),
              ])
            );
          }

          const monSel = el('select', {
            className: 'select',
            'aria-label': `Landmark for ${stop.label}`,
            onChange: (ev) => {
              stop.monument = ev.target.value;
              commitPlan({ rerender: false });
            },
          });
          MONUMENT_OPTIONS.forEach((opt) => {
            monSel.appendChild(el('option', { value: opt.id, text: opt.label, selected: opt.id === (stop.monument || '') }));
          });

          stopsEl.appendChild(
            el('div', { className: 'stop-row' }, [
              el('div', { className: 'stop-top' }, [
                el('span', { className: 'stop-index', text: String(si + 1) }),
                el('span', { className: 'stop-label', text: stop.label }),
                el('span', { className: 'stop-cc', text: stop.country || 'UN' }),
                el('div', { className: 'stop-actions' }, [
                  el('button', {
                    type: 'button',
                    className: 'btn-icon',
                    text: '↑',
                    title: 'Move up',
                    disabled: si === 0,
                    onClick: () => {
                      [trip.stops[si - 1], trip.stops[si]] = [trip.stops[si], trip.stops[si - 1]];
                      trip.stops[si].routePts = null;
                      trip.stops[si].distanceKm = null;
                      trip.stops[si - 1].routePts = null;
                      trip.stops[si - 1].distanceKm = null;
                      commitPlan({ rerender: true });
                    },
                  }),
                  el('button', {
                    type: 'button',
                    className: 'btn-icon',
                    text: '↓',
                    title: 'Move down',
                    disabled: si === trip.stops.length - 1,
                    onClick: () => {
                      [trip.stops[si + 1], trip.stops[si]] = [trip.stops[si], trip.stops[si + 1]];
                      trip.stops[si].routePts = null;
                      trip.stops[si].distanceKm = null;
                      trip.stops[si + 1].routePts = null;
                      trip.stops[si + 1].distanceKm = null;
                      commitPlan({ rerender: true });
                    },
                  }),
                  el('button', {
                    type: 'button',
                    className: 'btn-danger-ghost',
                    text: '×',
                    title: 'Remove stop',
                    disabled: trip.stops.length <= 1,
                    onClick: () => {
                      trip.stops.splice(si, 1);
                      if (trip.stops[si]) {
                        trip.stops[si].routePts = null;
                        trip.stops[si].distanceKm = null;
                      }
                      commitPlan({ rerender: true });
                    },
                  }),
                ]),
              ]),
              el('div', { className: 'stop-sub' }, [monSel]),
            ])
          );
        });
        body.appendChild(stopsEl);

        // Add stop search box
        if (!searchState.has(trip.id)) {
          searchState.set(trip.id, { query: '', results: [], loading: false, error: '' });
        }
        const st = searchState.get(trip.id);
        const qInput = el('input', {
          type: 'text',
          className: 'input',
          placeholder: 'Search city to add (e.g. Kyoto, Goa, Rome)…',
          value: st.query,
          maxlength: '100',
          'aria-label': 'Search city to add',
          onInput: (ev) => {
            st.query = ev.target.value;
          },
          onKeydown: (ev) => {
            if (ev.key === 'Enter') {
              ev.preventDefault();
              void runCitySearch(trip.id);
            }
          },
        });
        const searchBtn = el('button', {
          type: 'button',
          className: 'btn btn-subtle',
          text: st.loading ? '…' : 'Search',
          disabled: st.loading,
          onClick: () => runCitySearch(trip.id),
        });

        const searchWrap = el('div', { className: 'search-wrap' }, [el('div', { className: 'search-row' }, [qInput, searchBtn])]);
        if (st.error) {
          searchWrap.appendChild(el('div', { className: 'status-banner error', text: st.error }));
        }
        if (st.results.length > 0) {
          const resBox = el('div', { className: 'search-results' });
          st.results.forEach((r) => {
            resBox.appendChild(
              el('button', {
                type: 'button',
                className: 'search-result-btn',
                onClick: () => {
                  if (trip.stops.length >= LIMITS.MAX_STOPS_PER_TRIP) {
                    showToast(`Max ${LIMITS.MAX_STOPS_PER_TRIP} stops per trip.`, true);
                    return;
                  }
                  const prev = trip.stops[trip.stops.length - 1];
                  const dist = prev ? haversineKm(prev.lat, prev.lon, r.lat, r.lon) : 0;
                  const defaultMode = dist > 650 ? 'flight' : dist > 180 ? 'train' : 'car';
                  trip.stops.push({
                    id: `s_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
                    label: r.label,
                    lat: r.lat,
                    lon: r.lon,
                    country: r.country,
                    monument: '',
                    mode: defaultMode,
                    routePts: null,
                    distanceKm: null,
                  });
                  st.query = '';
                  st.results = [];
                  st.error = '';
                  commitPlan({ rerender: true });
                  if (defaultMode !== 'flight' && plan.useRoadRoutes) {
                    void enrichRoadRoutes({ quiet: true });
                  }
                },
              }, [
                el('div', { className: 'search-res-title', text: `${r.label} (${r.country})` }),
                el('div', { className: 'search-res-sub', text: r.displayName }),
              ])
            );
          });
          searchWrap.appendChild(resBox);
        }
        body.appendChild(searchWrap);
        item.appendChild(body);
      }

      list.appendChild(item);
    });

    frag.appendChild(list);
    return frag;
  }

  async function runCitySearch(tripId) {
    const st = searchState.get(tripId);
    if (!st) return;
    if (st.query.trim().length < 2) {
      st.error = 'Enter at least 2 characters to search.';
      renderSidebar();
      return;
    }
    st.loading = true;
    st.error = '';
    renderSidebar();
    try {
      const results = await searchPlaces(st.query);
      st.results = results;
      if (results.length === 0) st.error = 'No matching places found.';
    } catch (err) {
      st.error = err?.message || 'Search failed. Please try again.';
    } finally {
      st.loading = false;
      renderSidebar();
    }
  }

  function renderStyleTab() {
    const frag = document.createDocumentFragment();
    const stats = computePlanStats(plan);

    frag.appendChild(
      el('div', { className: 'stats-grid' }, [
        el('div', { className: 'stat-cell' }, [
          el('div', { className: 'stat-val', text: `${stats.totalKm.toLocaleString('en-US')} km` }),
          el('div', { className: 'stat-lbl', text: 'Total Distance' }),
        ]),
        el('div', { className: 'stat-cell' }, [
          el('div', { className: 'stat-val', text: String(stats.totalPlaces) }),
          el('div', { className: 'stat-lbl', text: 'Unique Places' }),
        ]),
        el('div', { className: 'stat-cell' }, [
          el('div', { className: 'stat-val', text: String(stats.totalLegs) }),
          el('div', { className: 'stat-lbl', text: 'Travel Legs' }),
        ]),
        el('div', { className: 'stat-cell' }, [
          el('div', { className: 'stat-val', text: String(stats.totalCountries) }),
          el('div', { className: 'stat-lbl', text: stats.totalCountries === 1 ? 'Country' : 'Countries' }),
        ]),
      ])
    );

    const addField = (labelText, inputEl, valText = '') => {
      frag.appendChild(
        el('div', { className: 'field-group' }, [
          el('label', { className: 'field-label' }, [
            el('span', { text: labelText }),
            valText ? el('span', { className: 'field-value', text: valText }) : null,
          ]),
          inputEl,
        ])
      );
    };

    addField(
      'Top Eyebrow',
      el('input', {
        type: 'text',
        className: 'input',
        value: plan.eyebrow,
        maxlength: String(LIMITS.MAX_TITLE_LEN),
        onChange: (ev) => {
          plan.eyebrow = ev.target.value.trim().slice(0, LIMITS.MAX_TITLE_LEN) || `MY ${plan.year}, IN MOTION`;
          commitPlan({ rerender: false });
        },
      })
    );

    addField(
      'Hero Title',
      el('input', {
        type: 'text',
        className: 'input',
        value: plan.title,
        maxlength: String(LIMITS.MAX_TITLE_LEN),
        onChange: (ev) => {
          plan.title = ev.target.value.trim().slice(0, LIMITS.MAX_TITLE_LEN) || `My ${plan.year}`;
          commitPlan({ rerender: false });
        },
      })
    );

    addField(
      'Year',
      el('input', {
        type: 'number',
        className: 'input',
        min: '1950',
        max: '2100',
        value: String(plan.year),
        onChange: (ev) => {
          const y = Math.round(Number(ev.target.value));
          if (Number.isFinite(y) && y >= 1950 && y <= 2100) {
            plan.year = y;
            commitPlan({ rerender: false });
          }
        },
      })
    );

    const durVal = el('span', { className: 'field-value', text: `${plan.durationSec}s` });
    const durSlider = el('input', {
      type: 'range',
      className: 'range-input',
      min: String(LIMITS.MIN_DURATION_SEC),
      max: String(LIMITS.MAX_DURATION_SEC),
      step: '1',
      value: String(plan.durationSec),
      onInput: (ev) => {
        plan.durationSec = Number(ev.target.value);
        durVal.textContent = `${plan.durationSec}s`;
      },
      onChange: () => commitPlan({ resetTime: false, rerender: false }),
    });
    frag.appendChild(
      el('div', { className: 'field-group' }, [
        el('label', { className: 'field-label' }, [el('span', { text: 'Reel Duration' }), durVal]),
        durSlider,
      ])
    );

    const scaleVal = el('span', { className: 'field-value', text: `${plan.vehicleScale.toFixed(2)}×` });
    const scaleSlider = el('input', {
      type: 'range',
      className: 'range-input',
      min: '0.65',
      max: '1.50',
      step: '0.05',
      value: String(plan.vehicleScale),
      onInput: (ev) => {
        plan.vehicleScale = Number(ev.target.value);
        scaleVal.textContent = `${plan.vehicleScale.toFixed(2)}×`;
        engine.renderAt(engine.currentTime);
      },
      onChange: () => persistPlan(),
    });
    frag.appendChild(
      el('div', { className: 'field-group' }, [
        el('label', { className: 'field-label' }, [el('span', { text: '3D Vehicle Size' }), scaleVal]),
        scaleSlider,
      ])
    );

    frag.appendChild(
      el('label', { className: 'toggle-row' }, [
        el('span', { text: 'Show 3D Landmarks' }),
        el('input', {
          type: 'checkbox',
          checked: plan.showMonuments,
          onChange: (ev) => {
            plan.showMonuments = ev.target.checked;
            commitPlan({ rerender: false });
          },
        }),
      ])
    );

    frag.appendChild(
      el('label', { className: 'toggle-row' }, [
        el('span', { text: 'Follow Real Map Roads (OSRM)' }),
        el('input', {
          type: 'checkbox',
          checked: plan.useRoadRoutes,
          onChange: (ev) => {
            plan.useRoadRoutes = ev.target.checked;
            commitPlan({ rerender: true });
            if (plan.useRoadRoutes) void enrichRoadRoutes({ quiet: true });
          },
        }),
      ])
    );

    // Line Styles & Cinematic Effects section
    const lineStyleSel = el('select', {
      id: 'select-line-style',
      className: 'select',
      'aria-label': 'Global route line style',
      onChange: (ev) => {
        plan.lineStyleMode = ev.target.value;
        commitPlan({ rerender: false });
      },
    });
    LINE_STYLE_MODES.forEach((opt) => {
      lineStyleSel.appendChild(
        el('option', { value: opt.id, text: opt.label, selected: opt.id === (plan.lineStyleMode || 'by_mode') })
      );
    });
    addField('Route Line Style', lineStyleSel);

    const thickVal = el('span', { className: 'field-value', text: `${(plan.lineThickness ?? 1.0).toFixed(2)}×` });
    const thickSlider = el('input', {
      id: 'slider-line-thickness',
      type: 'range',
      className: 'range-input',
      min: '0.50',
      max: '2.20',
      step: '0.05',
      value: String(plan.lineThickness ?? 1.0),
      onInput: (ev) => {
        plan.lineThickness = Number(ev.target.value);
        thickVal.textContent = `${plan.lineThickness.toFixed(2)}×`;
      },
      onChange: () => commitPlan({ resetTime: false, rerender: false }),
    });
    frag.appendChild(
      el('div', { className: 'field-group' }, [
        el('label', { className: 'field-label' }, [el('span', { text: 'Route Line Thickness' }), thickVal]),
        thickSlider,
      ])
    );

    const addToggle = (id, label, key) => {
      frag.appendChild(
        el('label', { className: 'toggle-row' }, [
          el('span', { text: label }),
          el('input', {
            id,
            type: 'checkbox',
            checked: plan[key] !== false,
            onChange: (ev) => {
              plan[key] = ev.target.checked;
              commitPlan({ rerender: false });
            },
          }),
        ])
      );
    };

    addToggle('toggle-comet-tail', 'Comet Tail & Faded Past Trips', 'cometTail');
    addToggle('toggle-fan-out', 'Fan Out Repeated Corridors', 'fanOutCorridors');
    addToggle('toggle-shockwaves', 'Arrival Shockwaves & Landmark Bounce', 'arrivalShockwaves');
    addToggle('toggle-breadcrumb', 'From → To Pill & Leg Counter', 'showRouteBreadcrumb');
    addToggle('toggle-mode-legend', 'Outro Line-Style Legend', 'showModeLegend');
    addToggle('toggle-replay-wave', 'Outro Sequential Replay Wave', 'outroReplayWave');
    addToggle('toggle-ambient-mood', 'Golden-Hour & Night Atmosphere', 'ambientMood');

    frag.appendChild(
      el('div', {
        className: 'privacy-note',
        text: 'Privacy-first: Your trips are stored only in your browser localStorage or optional URL hash links. Exported videos render locally on your device — zero account or server storage required.',
      })
    );

    return frag;
  }

  function renderSidebar() {
    sidebarScroll.replaceChildren(activeTab === 'trips' ? renderTripsTab() : renderStyleTab());
  }

  function renderModal() {
    modalHost.replaceChildren();
    if (!showSecurityModal) return;
    modalHost.appendChild(
      el('div', {
        className: 'modal-backdrop',
        onClick: (ev) => {
          if (ev.target === ev.currentTarget) {
            showSecurityModal = false;
            renderModal();
          }
        },
      }, [
        el('div', { className: 'modal-card', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Privacy and Security' }, [
          el('h2', { text: 'Privacy & Security' }),
          el('p', {
            text: 'Travel Timeline 3D is built so anyone can safely create and export travel reels without handing over personal location history.',
          }),
          el('ul', {}, [
            el('li', { text: 'Local-only storage: Plans stay in your browser localStorage and exported videos are recorded locally via MediaRecorder.' }),
            el('li', { text: 'Share links stay client-side: Plans are encoded in the URL fragment (#plan=...), which browsers never send in HTTP requests.' }),
            el('li', { text: 'Hardened API proxies: Place search and road routing use strict host allowlists, coordinate validation, timeouts, caching, and rate limits.' }),
            el('li', { text: 'Strict headers & XSS safety: Content-Security-Policy, HSTS, anti-framing headers, schema caps, and safe text-only rendering.' }),
          ]),
          el('div', { className: 'modal-footer' }, [
            el('button', {
              type: 'button',
              className: 'btn btn-primary',
              text: 'Got it',
              onClick: () => {
                showSecurityModal = false;
                renderModal();
              },
            }),
          ]),
        ]),
      ])
    );
  }

  renderSidebar();

  engine
    .init(plan)
    .then(() => {
      loadingOverlay.style.display = 'none';
      // Auto-fetch real road paths softly on initial load for ground legs
      if (plan.useRoadRoutes) void enrichRoadRoutes({ quiet: true });
      // Show a dynamic mid-action preview frame on load so it immediately pops
      engine.seek(Math.min(plan.durationSec * 0.28, plan.durationSec - 3.5));
    })
    .catch((err) => {
      loadingOverlay.replaceChildren(
        el('div', { text: 'Failed to load 3D globe textures.', style: { color: '#f87171', fontWeight: '600' } }),
        el('div', { text: String(err?.message || err), style: { fontSize: '12px', color: '#94a3b8' } })
      );
    });
}
