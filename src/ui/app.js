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

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

function cleanText(val, maxLen) {
  return String(val ?? '').replace(/[\u0000-\u001F\u007F]/g, '').trim().slice(0, maxLen);
}

function genUid(prefix) {
  const rand = globalThis.crypto?.randomUUID?.()?.slice(0, 10)
    || `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  return `${prefix}_${rand}`;
}

export function mountStudio(root) {
  // Initial state: URL hash -> localStorage -> Europe & Japan demo preset
  let plan = null;
  let loadedFromHash = false;
  let initialPresetId = '';
  const hashPlan = decodePlanFromHash(window.location.hash);
  if (hashPlan) {
    plan = hashPlan;
    loadedFromHash = true;
  } else {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved) plan = validatePlan(JSON.parse(saved));
    } catch {
      // Ignore corrupt localStorage
    }
  }
  if (!plan) {
    plan = validatePlan(clonePreset('europe-japan'));
    initialPresetId = 'europe-japan';
  }

  let activeTab = 'trips';
  let expandedTripId = plan.trips[0]?.id || null;
  let routeStatus = loadedFromHash
    ? { text: 'Shared plan loaded — click Fetch Real Roads to load street routes.', kind: '' }
    : { text: '', kind: '' };
  let isFetchingRoutes = false;
  let routeFetchGen = 0;
  let routeAbortController = null;
  let routeFetchPending = false;
  let searchState = new Map(); // tripId -> { query, results, loading, error, searchGen, searchAbort }
  let toastTimer = null;
  let showSecurityModal = false;
  let engineReady = false;
  let pendingPlanSync = null; // { resetTime: boolean } | null
  let fetchRoutesBtn = null;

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
    disabled: true,
    'aria-label': 'Animation timeline scrubber',
  });
  const timeLabel = el('span', { className: 'transport-time', text: `00:00 / ${fmtTime(plan.durationSec)}` });
  const playBtn = el('button', {
    type: 'button',
    id: 'btn-play',
    className: 'btn btn-primary',
    text: 'Play',
    disabled: true,
    style: { minWidth: '72px' },
  });
  const restartBtn = el('button', {
    type: 'button',
    id: 'btn-restart',
    className: 'btn btn-ghost',
    text: '↺',
    disabled: true,
    title: 'Restart from beginning',
    'aria-label': 'Restart animation',
  });
  const exportBtn = el('button', {
    type: 'button',
    id: 'btn-export-video',
    className: 'btn btn-primary',
    text: 'Export Video',
    disabled: true,
  });
  const routeStatusEl = el('div', {
    className: 'status-banner',
    style: { display: 'none' },
    role: 'status',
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
  presetSelect.appendChild(el('option', { value: '', text: 'Custom' }));
  PRESETS.forEach((p) => {
    presetSelect.appendChild(el('option', { value: p.id, text: p.label }));
  });
  presetSelect.value = initialPresetId;
  presetSelect.addEventListener('change', () => {
    if (engine.exporting || !presetSelect.value) return;
    cancelRouteFetches();
    cancelAllSearches();
    routeStatus = { text: '', kind: '' };
    updateRouteStatusDom();
    loadedFromHash = false;
    plan = validatePlan(clonePreset(presetSelect.value));
    expandedTripId = plan.trips[0]?.id || null;
    persistPlan();
    syncEnginePlan(true);
    renderSidebar();
    showToast(`Loaded "${PRESETS.find((p) => p.id === presetSelect.value)?.label || 'preset'}"`);
    if (plan.useRoadRoutes) void enrichRoadRoutes({ quiet: true });
  });

  const shareLinkBtn = el('button', {
    type: 'button',
    id: 'btn-share-link',
    className: 'btn btn-ghost',
    text: 'Share Link',
    onClick: handleShareLink,
  });
  const importJsonBtn = el('button', {
    type: 'button',
    id: 'btn-import-json',
    className: 'btn btn-ghost',
    text: 'Import JSON',
    onClick: () => {
      if (!engine.exporting) fileInput.click();
    },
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
      shareLinkBtn,
      el('button', {
        type: 'button',
        id: 'btn-export-json',
        className: 'btn btn-ghost',
        text: 'Save JSON',
        onClick: handleExportJson,
      }),
      importJsonBtn,
      el('button', {
        type: 'button',
        id: 'btn-security',
        className: 'btn btn-ghost',
        text: 'Privacy',
        onClick: openSecurityModal,
      }),
      exportBtn,
      fileInput,
    ]),
  ]);

  const sidebar = el('aside', { className: 'sidebar', 'aria-label': 'Trip builder controls' }, [
    el('div', { className: 'tabs' }, [tabTripsBtn, tabStyleBtn]),
    sidebarScroll,
  ]);

  const workspace = el('main', { className: 'workspace' }, [
    sidebar,
    el('section', { className: 'stage-pane', 'aria-label': 'Live reel preview' }, [
      el('div', { className: 'canvas-frame' }, [hudCanvas, loadingOverlay, exportOverlay]),
      el('div', { className: 'transport-bar' }, [playBtn, restartBtn, scrubber, timeLabel]),
    ]),
  ]);

  root.appendChild(el('div', { className: 'studio-shell' }, [topbar, workspace, toastEl, modalHost]));

  let contextLost = false;

  // Engine initialization
  const engine = new GlobeReelEngine(hudCanvas, {
    onTimeUpdate: (t, dur) => {
      scrubber.max = String(dur);
      scrubber.value = String(t);
      timeLabel.textContent = `${fmtTime(t)} / ${fmtTime(dur)}`;
    },
    onStateChange: ({ playing, exporting, contextLost: ctxLost }) => {
      if (typeof ctxLost === 'boolean' && ctxLost !== contextLost) {
        contextLost = ctxLost;
        showToast(
          contextLost
            ? 'WebGL graphics context lost — playback and export paused.'
            : 'WebGL graphics context restored.',
          contextLost
        );
      }
      playBtn.textContent = playing ? 'Pause' : 'Play';
      const locked = !engineReady || exporting || contextLost;
      playBtn.disabled = locked;
      scrubber.disabled = locked;
      restartBtn.disabled = locked;
      exportBtn.disabled = locked;
      presetSelect.disabled = exporting;
      importJsonBtn.disabled = exporting;
      shareLinkBtn.disabled = exporting;
      sidebar.inert = Boolean(exporting);
      exportOverlay.style.display = exporting ? 'flex' : 'none';
      if (!exporting && pendingPlanSync && engineReady && !contextLost) {
        flushPendingPlanSync();
      }
    },
  });

  playBtn.addEventListener('click', () => {
    if (!engineReady || engine.exporting || contextLost) return;
    engine.togglePlay();
  });
  restartBtn.addEventListener('click', () => {
    if (!engineReady || engine.exporting || contextLost) return;
    engine.seek(0);
    engine.play();
  });
  scrubber.addEventListener('input', () => {
    if (!engineReady || engine.exporting || contextLost) return;
    engine.pause();
    engine.seek(Number(scrubber.value));
  });

  exportBtn.addEventListener('click', async () => {
    if (!engineReady || engine.exporting || contextLost) return;
    const exportSnap = { title: plan.title, year: plan.year };
    exportLabel.textContent = `Recording ${plan.durationSec}s vertical video…`;
    exportBarFill.style.width = '0%';
    try {
      const result = await engine.exportVideo((pct, t, dur) => {
        exportBarFill.style.width = `${Math.round(pct * 100)}%`;
        exportLabel.textContent = `Recording ${fmtTime(t)} / ${fmtTime(dur)} (${Math.round(pct * 100)}%)`;
      });
      if (!result) {
        showToast(
          contextLost
            ? 'Export stopped — WebGL graphics context was lost.'
            : 'Export cancelled',
          contextLost
        );
        return;
      }
      const url = URL.createObjectURL(result.blob);
      const a = document.createElement('a');
      const slug = exportSnap.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'travel-reel';
      a.href = url;
      a.download = `${slug}-${exportSnap.year}.${result.ext}`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
      showToast(`Exported ${result.ext.toUpperCase()} (${(result.blob.size / 1_048_576).toFixed(1)} MB)`);
    } catch (err) {
      showToast(err?.message || 'Video export failed', true);
    } finally {
      if (!engine.exporting && pendingPlanSync && engineReady) {
        flushPendingPlanSync();
      }
    }
  });

  fileInput.addEventListener('change', async () => {
    const file = fileInput.files?.[0];
    fileInput.value = '';
    if (!file || engine.exporting) return;
    if (file.size > LIMITS.MAX_IMPORT_BYTES) {
      showToast('File too large (max 1.5 MB).', true);
      return;
    }
    try {
      const parsed = JSON.parse(await file.text());
      const nextPlan = validatePlan(parsed);
      cancelRouteFetches();
      cancelAllSearches();
      routeStatus = { text: '', kind: '' };
      updateRouteStatusDom();
      loadedFromHash = false;
      plan = nextPlan;
      presetSelect.value = '';
      expandedTripId = plan.trips[0]?.id || null;
      persistPlan();
      syncEnginePlan(true);
      renderSidebar();
      showToast('Imported plan successfully');
      if (plan.useRoadRoutes) void enrichRoadRoutes({ quiet: true });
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

  function syncEnginePlan(resetTime = false) {
    if (!engineReady || engine.exporting) {
      pendingPlanSync = { resetTime: Boolean(pendingPlanSync?.resetTime || resetTime) };
      return;
    }
    engine.setPlan(plan, { resetTime });
  }

  function flushPendingPlanSync() {
    if (!pendingPlanSync || !engineReady || engine.exporting) return;
    const { resetTime } = pendingPlanSync;
    pendingPlanSync = null;
    engine.setPlan(plan, { resetTime });
  }

  function commitPlan({ resetTime = false, rerender = true } = {}) {
    persistPlan();
    syncEnginePlan(resetTime);
    if (rerender) renderSidebar();
  }

  function updateRouteStatusDom() {
    if (routeStatus.text) {
      routeStatusEl.textContent = routeStatus.text;
      routeStatusEl.className = `status-banner ${routeStatus.kind || ''}`.trim();
      routeStatusEl.style.display = '';
    } else {
      routeStatusEl.textContent = '';
      routeStatusEl.className = 'status-banner';
      routeStatusEl.style.display = 'none';
    }
  }

  function updateFetchRoutesBtn() {
    if (!fetchRoutesBtn) return;
    fetchRoutesBtn.textContent = isFetchingRoutes ? 'Fetching…' : 'Fetch Real Roads';
    fetchRoutesBtn.disabled = isFetchingRoutes || !plan.useRoadRoutes;
  }

  function updateStopDistDom(stopId, distKm) {
    if (!stopId || !(distKm > 0)) return;
    const tags = sidebarScroll.querySelectorAll('.dist-tag[data-stop-dist-id]');
    for (const tag of tags) {
      if (tag.getAttribute('data-stop-dist-id') === stopId) {
        tag.textContent = `${Math.round(distKm).toLocaleString('en-US')} km`;
      }
    }
  }

  function cancelRouteFetches() {
    routeFetchGen += 1;
    routeFetchPending = false;
    if (routeAbortController) {
      routeAbortController.abort();
      routeAbortController = null;
    }
  }

  function cancelTripSearch(st) {
    if (!st) return;
    st.searchGen = (st.searchGen || 0) + 1;
    if (st.searchAbort) {
      st.searchAbort.abort();
      st.searchAbort = null;
    }
    st.loading = false;
  }

  function cancelAllSearches() {
    for (const st of searchState.values()) {
      cancelTripSearch(st);
    }
    searchState.clear();
  }

  async function enrichRoadRoutes({ quiet = false } = {}) {
    if (!plan.useRoadRoutes) return;
    if (isFetchingRoutes) {
      routeFetchPending = true;
      return;
    }
    const tasks = [];
    for (const trip of plan.trips) {
      for (let i = 1; i < trip.stops.length; i++) {
        const stop = trip.stops[i];
        if (stop.mode !== 'flight' && (!Array.isArray(stop.routePts) || stop.routePts.length < 2)) {
          tasks.push({ trip, si: i, from: trip.stops[i - 1], to: stop });
        }
      }
    }
    if (tasks.length === 0) {
      if (!quiet) {
        routeStatus = { text: 'All ground legs already use real map paths.', kind: 'ok' };
        updateRouteStatusDom();
      }
      return;
    }

    const gen = ++routeFetchGen;
    const abortController = new AbortController();
    routeAbortController = abortController;
    const { signal } = abortController;
    isFetchingRoutes = true;
    let done = 0;
    let fetched = 0;
    let changed = false;
    let stoppedEarly = false;
    routeStatus = { text: `Fetching real road paths (0/${tasks.length})…`, kind: '' };
    updateRouteStatusDom();
    updateFetchRoutesBtn();

    try {
      for (const task of tasks) {
        if (gen !== routeFetchGen || signal.aborted) break;
        const res = await fetchRoadRoute(task.from, task.to, { signal });
        if (gen !== routeFetchGen || signal.aborted) break;
        if (res?.rateLimited) {
          stoppedEarly = true;
          routeFetchPending = false;
          routeStatus = {
            text: 'Rate limit reached — pause a moment then click Fetch Real Roads.',
            kind: 'error',
          };
          updateRouteStatusDom();
          break;
        }
        if (res?.forbidden) {
          stoppedEarly = true;
          routeFetchPending = false;
          routeStatus = {
            text: 'Road routing is restricted to this site.',
            kind: 'error',
          };
          updateRouteStatusDom();
          break;
        }
        done += 1;
        if (
          plan.trips.includes(task.trip) &&
          task.trip.stops[task.si - 1] === task.from &&
          task.trip.stops[task.si] === task.to &&
          task.to.mode !== 'flight'
        ) {
          if (res?.pts && res.pts.length >= 2) {
            task.to.routePts = res.pts;
            task.to.distanceKm = res.distanceKm;
            fetched += 1;
            changed = true;
            updateStopDistDom(task.to.id, res.distanceKm);
          } else if (res?.distanceKm > 0) {
            task.to.distanceKm = res.distanceKm;
            changed = true;
            updateStopDistDom(task.to.id, res.distanceKm);
          }
        }
        routeStatus = { text: `Fetching real road paths (${done}/${tasks.length})…`, kind: '' };
        updateRouteStatusDom();
      }
      if (gen === routeFetchGen && !signal.aborted) {
        if (!stoppedEarly) {
          routeStatus = {
            text: fetched > 0
              ? `Updated ${fetched} real map route${fetched === 1 ? '' : 's'}.`
              : 'Using curved routes (road paths unavailable for these legs).',
            kind: fetched > 0 ? 'ok' : '',
          };
          updateRouteStatusDom();
        }
        if (changed) {
          commitPlan({ resetTime: false, rerender: false });
        }
      }
    } catch (err) {
      if (err?.name === 'AbortError' || gen !== routeFetchGen) return;
      routeStatus = { text: 'Could not reach routing API; using smooth curved fallback.', kind: 'error' };
      updateRouteStatusDom();
    } finally {
      if (routeAbortController === abortController) {
        routeAbortController = null;
      }
      isFetchingRoutes = false;
      updateFetchRoutesBtn();
      if (routeFetchPending && plan.useRoadRoutes) {
        routeFetchPending = false;
        void enrichRoadRoutes({ quiet: true });
      }
    }
  }

  async function handleShareLink() {
    if (engine.exporting) return;
    try {
      const hash = encodePlanToHash(plan);
      const url = `${window.location.origin}${window.location.pathname}${hash}`;
      window.history.replaceState(null, '', hash);
      if (navigator.clipboard?.writeText) {
        try {
          await navigator.clipboard.writeText(url);
          showToast('Shareable link copied (stored in URL hash only)');
        } catch {
          showToast('Share link added to address bar');
        }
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
    const id = genUid('trip');
    const prevStop = plan.trips[0]?.stops[0] || { label: 'London', lat: 51.5072, lon: -0.1276, country: 'GB', monument: '' };
    plan.trips.push({
      id,
      name: `TRIP ${String(plan.trips.length + 1).padStart(2, '0')}`,
      monthIdx: nextMonth,
      color,
      stops: [
        {
          id: genUid('s'),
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

    fetchRoutesBtn = el('button', {
      type: 'button',
      id: 'btn-fetch-routes',
      className: 'btn btn-subtle',
      text: isFetchingRoutes ? 'Fetching…' : 'Fetch Real Roads',
      disabled: isFetchingRoutes || !plan.useRoadRoutes,
      onClick: () => enrichRoadRoutes({ quiet: false }),
    });

    frag.appendChild(
      el('div', { className: 'toolbar-row' }, [
        el('button', {
          type: 'button',
          id: 'btn-add-trip',
          className: 'btn btn-subtle',
          text: '+ Add Trip',
          onClick: addTrip,
        }),
        fetchRoutesBtn,
      ])
    );

    updateRouteStatusDom();
    frag.appendChild(routeStatusEl);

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
            trip.name = cleanText(ev.target.value, LIMITS.MAX_TRIP_NAME_LEN) || trip.name;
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
            const v = String(ev.target.value || '').trim();
            if (!HEX_COLOR_RE.test(v)) return;
            trip.color = v.toUpperCase();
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
              cancelTripSearch(searchState.get(trip.id));
              searchState.delete(trip.id);
              cancelRouteFetches();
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
                cancelRouteFetches();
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
                el('span', {
                  className: 'dist-tag',
                  'data-stop-dist-id': stop.id,
                  text: `${Math.round(dist).toLocaleString('en-US')} km`,
                }),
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
                      cancelRouteFetches();
                      [trip.stops[si - 1], trip.stops[si]] = [trip.stops[si], trip.stops[si - 1]];
                      trip.stops[si].routePts = null;
                      trip.stops[si].distanceKm = null;
                      trip.stops[si - 1].routePts = null;
                      trip.stops[si - 1].distanceKm = null;
                      if (trip.stops[si + 1]) {
                        trip.stops[si + 1].routePts = null;
                        trip.stops[si + 1].distanceKm = null;
                      }
                      commitPlan({ rerender: true });
                      if (plan.useRoadRoutes) void enrichRoadRoutes({ quiet: true });
                    },
                  }),
                  el('button', {
                    type: 'button',
                    className: 'btn-icon',
                    text: '↓',
                    title: 'Move down',
                    disabled: si === trip.stops.length - 1,
                    onClick: () => {
                      cancelRouteFetches();
                      [trip.stops[si + 1], trip.stops[si]] = [trip.stops[si], trip.stops[si + 1]];
                      trip.stops[si].routePts = null;
                      trip.stops[si].distanceKm = null;
                      trip.stops[si + 1].routePts = null;
                      trip.stops[si + 1].distanceKm = null;
                      if (trip.stops[si + 2]) {
                        trip.stops[si + 2].routePts = null;
                        trip.stops[si + 2].distanceKm = null;
                      }
                      commitPlan({ rerender: true });
                      if (plan.useRoadRoutes) void enrichRoadRoutes({ quiet: true });
                    },
                  }),
                  el('button', {
                    type: 'button',
                    className: 'btn-danger-ghost',
                    text: '×',
                    title: 'Remove stop',
                    disabled: trip.stops.length <= 1,
                    onClick: () => {
                      cancelRouteFetches();
                      trip.stops.splice(si, 1);
                      if (trip.stops[si]) {
                        trip.stops[si].routePts = null;
                        trip.stops[si].distanceKm = null;
                      }
                      commitPlan({ rerender: true });
                      if (plan.useRoadRoutes) void enrichRoadRoutes({ quiet: true });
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
          searchState.set(trip.id, { query: '', results: [], loading: false, error: '', searchGen: 0, searchAbort: null });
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
              if (!st.loading) void runCitySearch(trip.id);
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
                  if (trip.stops.length > 0) {
                    const totalLegs = plan.trips.reduce(
                      (sum, tr) => sum + Math.max(0, tr.stops.length - 1),
                      0
                    );
                    if (totalLegs >= LIMITS.MAX_TOTAL_LEGS) {
                      showToast(`Max ${LIMITS.MAX_TOTAL_LEGS} total legs across all trips.`, true);
                      return;
                    }
                  }
                  const prev = trip.stops[trip.stops.length - 1];
                  const dist = prev ? haversineKm(prev.lat, prev.lon, r.lat, r.lon) : 0;
                  const defaultMode = dist > 650 ? 'flight' : dist > 180 ? 'train' : 'car';
                  trip.stops.push({
                    id: genUid('s'),
                    label: r.label,
                    lat: r.lat,
                    lon: r.lon,
                    country: r.country,
                    monument: '',
                    mode: defaultMode,
                    routePts: null,
                    distanceKm: null,
                  });
                  cancelTripSearch(st);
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
    if (!st || st.loading) return;
    const query = st.query.trim();
    if (query.length < 2) {
      st.error = 'Enter at least 2 characters to search.';
      renderSidebar();
      return;
    }
    const gen = (st.searchGen || 0) + 1;
    st.searchGen = gen;
    if (st.searchAbort) st.searchAbort.abort();
    const abortCtrl = new AbortController();
    st.searchAbort = abortCtrl;
    st.loading = true;
    st.error = '';
    renderSidebar();
    try {
      const results = await searchPlaces(query, { signal: abortCtrl.signal });
      if (searchState.get(tripId) !== st || st.searchGen !== gen || abortCtrl.signal.aborted) return;
      st.results = results;
      if (results.length === 0) st.error = 'No matching places found.';
    } catch (err) {
      if (
        err?.name === 'AbortError' ||
        searchState.get(tripId) !== st ||
        st.searchGen !== gen ||
        abortCtrl.signal.aborted
      ) {
        return;
      }
      st.error = err?.message || 'Search failed. Please try again.';
    } finally {
      if (searchState.get(tripId) === st && st.searchGen === gen) {
        st.loading = false;
        st.searchAbort = null;
        if (activeTab === 'trips' && expandedTripId === tripId) {
          renderSidebar();
        }
      }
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
          const clean = cleanText(ev.target.value, LIMITS.MAX_TITLE_LEN) || `MY ${plan.year}, IN MOTION`;
          plan.eyebrow = clean;
          ev.target.value = clean;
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
          const clean = cleanText(ev.target.value, LIMITS.MAX_TITLE_LEN) || `My ${plan.year}`;
          plan.title = clean;
          ev.target.value = clean;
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
        if (engineReady && !engine.exporting) {
          engine.renderAt(engine.currentTime);
        }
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
            if (!plan.useRoadRoutes) cancelRouteFetches();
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

  function onModalKeydown(ev) {
    if (ev.key === 'Escape') {
      ev.preventDefault();
      closeSecurityModal();
    }
  }

  function openSecurityModal() {
    if (showSecurityModal) return;
    showSecurityModal = true;
    window.addEventListener('keydown', onModalKeydown);
    renderModal();
  }

  function closeSecurityModal() {
    if (!showSecurityModal) return;
    showSecurityModal = false;
    window.removeEventListener('keydown', onModalKeydown);
    renderModal();
  }

  function renderModal() {
    modalHost.replaceChildren();
    if (!showSecurityModal) return;
    modalHost.appendChild(
      el('div', {
        className: 'modal-backdrop',
        onClick: (ev) => {
          if (ev.target === ev.currentTarget) {
            closeSecurityModal();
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
              onClick: closeSecurityModal,
            }),
          ]),
        ]),
      ])
    );
  }

  window.addEventListener('pagehide', (ev) => {
    clearTimeout(toastTimer);
    cancelRouteFetches();
    cancelAllSearches();
    if (!ev.persisted) {
      window.removeEventListener('keydown', onModalKeydown);
      engine.dispose();
    }
  });

  renderSidebar();

  engine
    .init(plan)
    .then(() => {
      engineReady = true;
      loadingOverlay.style.display = 'none';
      if (pendingPlanSync) {
        flushPendingPlanSync();
      }
      const locked = Boolean(engine.exporting);
      playBtn.disabled = locked;
      restartBtn.disabled = locked;
      scrubber.disabled = locked;
      exportBtn.disabled = locked;
      // Show a dynamic mid-action preview frame on load so it immediately pops
      if (!engine.exporting) {
        engine.seek(Math.min(plan.durationSec * 0.28, plan.durationSec - 3.5));
      }
      // Auto-fetch real road paths softly on initial load for ground legs (never auto-fetch for shared #plan= hashes)
      if (!loadedFromHash && plan.useRoadRoutes) void enrichRoadRoutes({ quiet: true });
    })
    .catch((err) => {
      loadingOverlay.replaceChildren(
        el('div', { text: 'Failed to load 3D globe textures.', style: { color: '#f87171', fontWeight: '600' } }),
        el('div', { text: String(err?.message || err), style: { fontSize: '12px', color: '#94a3b8' } })
      );
    });
}
