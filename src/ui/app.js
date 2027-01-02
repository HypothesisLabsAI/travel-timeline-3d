import {
  MONTHS_SHORT,
  TRAVEL_MODES,
  TRIP_PALETTE,
  TRIP_PALETTE_NAMES,
  MONUMENT_OPTIONS,
  LINE_STYLE_MODES,
  LINE_STYLE_OVERRIDES,
  ASPECT_RATIOS,
  ASPECT_RATIO_MAP,
  DISTANCE_UNITS,
  GLOBE_THEMES,
  LIGHTING_MOODS,
  LIMITS,
  formatDistance,
} from '../core/constants.js';
import {
  validatePlan,
  computePlanStats,
  decodePlanFromHash,
  stripRoutesForStorage,
} from '../core/schema.js';
import { encodeShareHash, decodeShareHash } from '../core/hashCodec.js';
import { detectAndParseBulkInput } from '../core/bulkImport.js';
import { createStore, MAX_DRAFTS } from '../core/store.js';
import { haversineKm, searchPlaces, fetchRoadRoute } from '../core/geo.js';
import { PRESETS, clonePreset } from '../core/presets.js';
import { GlobeReelEngine, getExportFormatInfo } from '../engine/globeEngine.js';
import { ensureReadableOnDark } from './colorContrast.js';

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

function canonicalPlanSignature(p) {
  return JSON.stringify({
    eyebrow: p.eyebrow,
    title: p.title,
    year: p.year,
    durationSec: p.durationSec,
    useRoadRoutes: Boolean(p.useRoadRoutes),
    showMonuments: Boolean(p.showMonuments),
    vehicleScale: Number(p.vehicleScale),
    lineThickness: Number(p.lineThickness ?? 1.0),
    lineStyleMode: p.lineStyleMode || 'by_mode',
    cometTail: p.cometTail !== false,
    fanOutCorridors: p.fanOutCorridors !== false,
    arrivalShockwaves: p.arrivalShockwaves !== false,
    showRouteBreadcrumb: p.showRouteBreadcrumb !== false,
    showModeLegend: p.showModeLegend !== false,
    outroReplayWave: p.outroReplayWave !== false,
    ambientMood: p.ambientMood !== false,
    aspectRatio: p.aspectRatio || '9:16',
    distanceUnit: p.distanceUnit || 'km',
    globeTheme: p.globeTheme || 'midnight',
    lightingMood: p.lightingMood || 'auto',
    outroWatermark: p.outroWatermark || '',
    trips: (p.trips || []).map((t) => ({
      name: t.name,
      monthIdx: t.monthIdx,
      color: String(t.color || '').toUpperCase(),
      lineStyle: t.lineStyle || '',
      stops: (t.stops || []).map((s) => ({
        label: s.label,
        lat: Number(s.lat),
        lon: Number(s.lon),
        country: s.country || '',
        monument: s.monument || '',
        mode: s.mode || 'car',
      })),
    })),
  });
}

const PRESET_SIGNATURES = PRESETS.map((preset) => ({
  id: preset.id,
  sig: canonicalPlanSignature(validatePlan(clonePreset(preset.id))),
}));

function matchPresetId(planObj) {
  if (!planObj) return '';
  try {
    const sig = canonicalPlanSignature(planObj);
    const hit = PRESET_SIGNATURES.find((p) => p.sig === sig);
    return hit ? hit.id : '';
  } catch {
    return '';
  }
}

function isEditableTarget(target) {
  if (!target || typeof target !== 'object') return false;
  if (target.isContentEditable) return true;
  const tag = String(target.tagName || '').toUpperCase();
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag === 'INPUT') {
    const type = String(target.type || 'text').toLowerCase();
    return type !== 'checkbox' && type !== 'radio' && type !== 'button' && type !== 'submit';
  }
  return false;
}

function isTextInputTarget(target) {
  if (!target || typeof target !== 'object') return false;
  if (target.isContentEditable) return true;
  const tag = String(target.tagName || '').toUpperCase();
  if (tag === 'TEXTAREA') return true;
  if (tag === 'INPUT') {
    const type = String(target.type || 'text').toLowerCase();
    return ['text', 'search', 'number', 'email', 'url', 'password', 'tel'].includes(type);
  }
  return false;
}

export async function mountStudio(root) {
  // Initial state: URL hash (isolated preview or read-only viewer) -> multi-draft store -> demo preset
  const rawHash = window.location.hash || '';
  const isHashCandidate = rawHash.startsWith('#plan=') || rawHash.startsWith('#view=');
  const decodedHash = isHashCandidate
    ? (rawHash.slice(6).startsWith('z.')
      ? await decodeShareHash(rawHash)
      : { plan: decodePlanFromHash(rawHash.startsWith('#view=') ? `#plan=${rawHash.slice(6)}` : rawHash), viewOnly: rawHash.startsWith('#view=') })
    : { plan: null, viewOnly: false };
  const hashPlan = decodedHash.plan;
  let viewerMode = Boolean(hashPlan && decodedHash.viewOnly);
  let loadedFromHash = Boolean(hashPlan);
  const initialPlan = hashPlan || validatePlan(clonePreset('europe-japan'));
  const store = createStore({
    initialPlan,
    isSharedPreview: loadedFromHash,
  });

  let plan = store.getState().plan;
  let activeTab = 'trips';
  let mobileView = 'preview';
  let expandedTripId = plan.trips[0]?.id || null;
  let isRenamingDraft = false;
  let renameHandled = false;
  let moreMenuOpen = false;
  let routeStatus = loadedFromHash
    ? { text: 'Shared plan loaded — click Fetch Real Roads to load street routes.', kind: '' }
    : { text: '', kind: '' };
  let isFetchingRoutes = false;
  let routeFetchGen = 0;
  let routeAbortController = null;
  let routeFetchPending = false;
  let searchState = new Map(); // tripId -> { query, results, loading, error, empty, searchGen, searchAbort }
  let toastTimer = null;
  let toastRemainingMs = 0;
  let toastStartedAt = 0;
  let toastPaused = false;
  let activeToastUndo = null;
  let showSecurityModal = false;
  let showBulkModal = false;
  let bulkDraftText = '';
  let bulkDraftFile = '';
  let bulkImporting = false;
  let lastFocusedBeforeModal = null;
  let engineReady = false;
  let isInitializingEngine = false;
  let contextLost = false;
  let pendingPlanSync = null; // { resetTime: boolean } | null
  let pendingBurstKey = null;
  let burstTimer = null;
  let fetchRoutesBtn = null;
  let lastSurfacedStorageError = null;
  let audioState = { url: null, name: '' };
  let dragStopState = null; // { tripId, fromIdx }
  let visibilityWarnedDuringExport = false;

  // Refs updated without rebuilding the entire WebGL canvas
  const hudCanvas = el('canvas', { id: 'globe-stage', 'aria-label': '3D Globe Travel Reel Preview' });
  const loadingOverlay = el(
    'div',
    { className: 'loading-overlay', id: 'loading-overlay', role: 'status', 'aria-live': 'polite' },
    [
      el('div', { className: 'spinner', 'aria-hidden': 'true' }),
      el('div', { text: 'Loading 3D Earth & borders…' }),
    ]
  );

  const exportBarFill = el('div', { className: 'export-bar-fill' });
  const exportBarTrack = el(
    'div',
    {
      className: 'export-bar-track',
      role: 'progressbar',
      'aria-label': 'Video export progress',
      'aria-valuemin': '0',
      'aria-valuemax': '100',
      'aria-valuenow': '0',
    },
    [exportBarFill]
  );
  const exportLabel = el('div', { text: 'Recording 9:16 video…', 'aria-live': 'polite' });
  const exportOverlay = el(
    'div',
    { className: 'export-overlay', style: { display: 'none' } },
    [
      el('div', { className: 'spinner', 'aria-hidden': 'true' }),
      exportLabel,
      exportBarTrack,
      el('button', {
        type: 'button',
        className: 'btn btn-subtle',
        text: 'Cancel Export',
        onClick: () => engine?.cancelExport(),
      }),
    ]
  );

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
    'aria-valuetext': `00:00 of ${fmtTime(plan.durationSec)}`,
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
    disabled: true,
    title: 'Restart from beginning',
    'aria-label': 'Restart animation from beginning',
  }, [el('span', { text: '↺', 'aria-hidden': 'true' })]);
  const exportBtn = el('button', {
    type: 'button',
    id: 'btn-export-video',
    className: 'btn btn-primary',
    text: 'Export Video',
    disabled: true,
  });
  const coverPngBtn = el('button', {
    type: 'button',
    id: 'btn-cover-png',
    className: 'btn btn-ghost topbar-more-item',
    role: 'menuitem',
    text: 'Cover PNG',
    title: 'Download current frame as high-res PNG',
    disabled: true,
    onClick: async () => {
      closeMoreMenu();
      if (!engineReady || engine.exporting || contextLost) return;
      try {
        const snap = { title: plan.title, year: plan.year };
        const { blob, width, height } = await engine.captureCoverPng();
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        const slug = snap.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'travel-reel';
        a.href = url;
        a.download = `${slug}-${snap.year}-cover.png`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 5_000);
        showToast(`Saved ${width}×${height} PNG (${(blob.size / 1024).toFixed(0)} KB)`);
      } catch (err) {
        showToast(err?.message || 'Could not capture cover PNG.', true);
      }
    },
  });
  const routeStatusEl = el('div', {
    className: 'status-banner',
    style: { display: 'none' },
    role: 'status',
    'aria-live': 'polite',
  });

  // Draft bar controls
  const draftSelect = el('select', {
    id: 'draft-select',
    className: 'select select-compact',
    'aria-label': 'Active saved draft',
  });
  const draftRenameInput = el('input', {
    type: 'text',
    id: 'draft-rename-input',
    className: 'input',
    maxlength: String(LIMITS.MAX_LABEL_LEN),
    'aria-label': 'Rename active draft',
    style: { display: 'none' },
  });
  const draftCountEl = el('span', { className: 'draft-count', 'aria-live': 'polite' });
  const draftNewBtn = el('button', {
    type: 'button',
    id: 'btn-draft-new',
    className: 'btn btn-subtle',
    text: '+ New',
    'aria-label': 'Create new draft',
    onClick: handleNewDraft,
  });
  const draftDuplicateBtn = el('button', {
    type: 'button',
    id: 'btn-draft-duplicate',
    className: 'btn btn-ghost',
    text: 'Duplicate',
    'aria-label': 'Duplicate current draft',
    onClick: handleDuplicateDraft,
  });
  const draftRenameBtn = el('button', {
    type: 'button',
    id: 'btn-draft-rename',
    className: 'btn btn-ghost',
    text: 'Rename',
    'aria-label': 'Rename current draft',
    onClick: beginDraftRename,
  });
  const draftDeleteBtn = el('button', {
    type: 'button',
    id: 'btn-draft-delete',
    className: 'btn btn-danger-ghost',
    text: 'Delete',
    'aria-label': 'Delete current draft',
    onClick: handleDeleteDraft,
  });
  const undoBtn = el('button', {
    type: 'button',
    id: 'btn-undo',
    className: 'btn btn-ghost',
    disabled: true,
    title: 'Undo (Ctrl/Cmd+Z)',
    'aria-label': 'Undo last change',
    onClick: performUndo,
  }, [el('span', { text: '↶', 'aria-hidden': 'true' }), ' Undo']);
  const redoBtn = el('button', {
    type: 'button',
    id: 'btn-redo',
    className: 'btn btn-ghost',
    disabled: true,
    title: 'Redo (Ctrl/Cmd+Shift+Z)',
    'aria-label': 'Redo last undone change',
    onClick: performRedo,
  }, [el('span', { text: '↷', 'aria-hidden': 'true' }), ' Redo']);

  draftSelect.addEventListener('change', () => {
    if (engine.exporting || store.getState().isSharedPreview) return;
    const nextId = draftSelect.value;
    if (!nextId || nextId === store.getState().activeDraftId) return;
    handleSwitchDraft(nextId);
  });

  draftRenameInput.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter') {
      ev.preventDefault();
      commitDraftRename();
    } else if (ev.key === 'Escape') {
      ev.preventDefault();
      cancelDraftRename(true);
    }
  });
  draftRenameInput.addEventListener('blur', () => {
    if (isRenamingDraft && !renameHandled) {
      cancelDraftRename(false);
    }
  });

  const draftBar = el('div', { className: 'draft-bar', role: 'region', 'aria-label': 'Saved drafts' }, [
    el('div', { className: 'draft-bar-main' }, [draftSelect, draftRenameInput, draftCountEl]),
    el('div', { className: 'draft-bar-actions' }, [
      draftNewBtn,
      draftDuplicateBtn,
      draftRenameBtn,
      draftDeleteBtn,
      undoBtn,
      redoBtn,
    ]),
  ]);

  // Shared preview banner
  const previewSaveBtn = el('button', {
    type: 'button',
    id: 'btn-preview-save',
    className: 'btn btn-primary',
    text: 'Save as New Draft',
    onClick: handleSavePreviewAsDraft,
  });
  const previewExitBtn = el('button', {
    type: 'button',
    id: 'btn-preview-exit',
    className: 'btn btn-ghost',
    text: 'Exit Preview',
    onClick: handleExitPreview,
  });
  const previewBanner = el('div', {
    className: 'preview-banner',
    role: 'region',
    'aria-label': 'Shared plan preview',
    style: { display: 'none' },
  }, [
    el('span', {
      className: 'preview-banner-text',
      text: 'Previewing shared plan — your saved drafts are untouched',
    }),
    el('div', { className: 'preview-banner-actions' }, [previewSaveBtn, previewExitBtn]),
  ]);

  // Sidebar tabs (tablist + tabpanel)
  const sidebarScroll = el('div', {
    className: 'sidebar-scroll',
    id: 'sidebar-content',
    role: 'tabpanel',
    'aria-labelledby': 'tab-trips',
  });
  const tabTripsBtn = el('button', {
    type: 'button',
    id: 'tab-trips',
    className: 'tab-btn active',
    role: 'tab',
    'aria-selected': 'true',
    'aria-controls': 'sidebar-content',
    tabindex: '0',
    text: 'Trips',
    onClick: () => selectSidebarTab('trips'),
  });
  const tabStyleBtn = el('button', {
    type: 'button',
    id: 'tab-style',
    className: 'tab-btn',
    role: 'tab',
    'aria-selected': 'false',
    'aria-controls': 'sidebar-content',
    tabindex: '-1',
    text: 'Style & Timing',
    onClick: () => selectSidebarTab('style'),
  });
  const tabListEl = el('div', {
    className: 'tabs',
    role: 'tablist',
    'aria-label': 'Builder sections',
  }, [tabTripsBtn, tabStyleBtn]);

  tabListEl.addEventListener('keydown', (ev) => {
    const tabs = [tabTripsBtn, tabStyleBtn];
    const idx = tabs.indexOf(document.activeElement);
    if (idx === -1) return;
    let nextIdx = -1;
    if (ev.key === 'ArrowRight') nextIdx = (idx + 1) % tabs.length;
    else if (ev.key === 'ArrowLeft') nextIdx = (idx - 1 + tabs.length) % tabs.length;
    else if (ev.key === 'Home') nextIdx = 0;
    else if (ev.key === 'End') nextIdx = tabs.length - 1;
    if (nextIdx !== -1) {
      ev.preventDefault();
      const targetTab = nextIdx === 0 ? 'trips' : 'style';
      selectSidebarTab(targetTab);
      tabs[nextIdx].focus();
    }
  });

  // Mobile segmented switcher (<980px), defaults to preview above the fold
  const mobilePreviewTab = el('button', {
    type: 'button',
    id: 'tab-mobile-preview',
    className: 'mobile-view-btn active',
    role: 'tab',
    'aria-selected': 'true',
    'aria-controls': 'stage-pane',
    tabindex: '0',
    text: 'Preview',
    onClick: () => setMobileView('preview'),
  });
  const mobileEditTab = el('button', {
    type: 'button',
    id: 'tab-mobile-edit',
    className: 'mobile-view-btn',
    role: 'tab',
    'aria-selected': 'false',
    'aria-controls': 'sidebar-pane',
    tabindex: '-1',
    text: 'Edit',
    onClick: () => setMobileView('edit'),
  });
  const mobileViewSwitch = el('div', {
    className: 'mobile-view-switch',
    role: 'tablist',
    'aria-label': 'Workspace view',
  }, [mobilePreviewTab, mobileEditTab]);

  mobileViewSwitch.addEventListener('keydown', (ev) => {
    const tabs = [mobilePreviewTab, mobileEditTab];
    const idx = tabs.indexOf(document.activeElement);
    if (idx === -1) return;
    let nextIdx = -1;
    if (ev.key === 'ArrowRight') nextIdx = (idx + 1) % tabs.length;
    else if (ev.key === 'ArrowLeft') nextIdx = (idx - 1 + tabs.length) % tabs.length;
    else if (ev.key === 'Home') nextIdx = 0;
    else if (ev.key === 'End') nextIdx = tabs.length - 1;
    if (nextIdx !== -1) {
      ev.preventDefault();
      setMobileView(nextIdx === 0 ? 'preview' : 'edit');
      tabs[nextIdx].focus();
    }
  });

  const fileInput = el('input', {
    type: 'file',
    accept: 'application/json,.json',
    className: 'hidden-input',
    id: 'import-json-input',
  });

  const toastEl = el('div', {
    className: 'toast',
    style: { display: 'none' },
    role: 'status',
    'aria-live': 'polite',
    'aria-atomic': 'true',
  });
  const modalHost = el('div', { id: 'modal-host' });

  const presetSelect = el('select', {
    id: 'preset-select',
    className: 'select select-compact',
    'aria-label': 'Load demo preset',
  });
  presetSelect.appendChild(el('option', { value: '', text: 'Custom' }));
  PRESETS.forEach((p) => {
    presetSelect.appendChild(el('option', { value: p.id, text: p.label }));
  });
  presetSelect.value = matchPresetId(plan);
  presetSelect.addEventListener('change', () => {
    if (engine.exporting || !presetSelect.value) return;
    const presetId = presetSelect.value;
    const presetLabel = PRESETS.find((p) => p.id === presetId)?.label || 'preset';
    const prevPlan = plan;
    const hadCustomEdits = matchPresetId(prevPlan) === '' || matchPresetId(prevPlan) !== presetId;

    cancelRouteFetches();
    cancelAllSearches();
    resetEditBurst();
    routeStatus = { text: '', kind: '' };
    updateRouteStatusDom();

    const nextPlan = validatePlan(clonePreset(presetId));
    const res = store.setPlan(nextPlan, { recordHistory: true, persist: true });
    if (!res.ok && res.error) showStorageError(res.error);
    plan = store.getState().plan;
    expandedTripId = plan.trips[0]?.id || null;
    syncPresetSelect();
    syncDraftBar();
    syncUndoRedoButtons();
    syncEnginePlan(true);
    renderSidebar();

    if (hadCustomEdits && store.getState().canUndo) {
      showToast(`Loaded "${presetLabel}"`, { undoLabel: 'Undo', onUndo: performUndo });
    } else {
      showToast(`Loaded "${presetLabel}"`);
    }
    if (!store.getState().isSharedPreview && plan.useRoadRoutes) {
      void enrichRoadRoutes({ quiet: true });
    }
  });

  // Topbar secondary actions inside More menu (rendered inline at >=768px via CSS)
  const shareLinkBtn = el('button', {
    type: 'button',
    id: 'btn-share-link',
    className: 'btn btn-ghost',
    role: 'menuitem',
    text: 'Share Link',
    onClick: () => {
      closeMoreMenu(false);
      void handleShareLink({ viewOnly: false });
    },
  });
  const viewLinkBtn = el('button', {
    type: 'button',
    id: 'btn-view-link',
    className: 'btn btn-ghost',
    role: 'menuitem',
    text: 'View Link',
    title: 'Copy read-only viewer link (#view=…)',
    onClick: () => {
      closeMoreMenu(false);
      void handleShareLink({ viewOnly: true });
    },
  });
  const exportJsonBtn = el('button', {
    type: 'button',
    id: 'btn-export-json',
    className: 'btn btn-ghost',
    role: 'menuitem',
    text: 'Save JSON',
    onClick: () => {
      closeMoreMenu(false);
      handleExportJson();
    },
  });
  const importJsonBtn = el('button', {
    type: 'button',
    id: 'btn-import-json',
    className: 'btn btn-ghost',
    role: 'menuitem',
    text: 'Import JSON',
    onClick: () => {
      closeMoreMenu(false);
      if (!engine.exporting) fileInput.click();
    },
  });
  const securityBtn = el('button', {
    type: 'button',
    id: 'btn-security',
    className: 'btn btn-ghost',
    role: 'menuitem',
    text: 'Privacy',
    onClick: () => {
      closeMoreMenu(false);
      openSecurityModal();
    },
  });

  const moreMenuBtn = el('button', {
    type: 'button',
    id: 'btn-topbar-more',
    className: 'btn btn-ghost topbar-more-btn',
    text: 'More',
    'aria-haspopup': 'menu',
    'aria-expanded': 'false',
    'aria-controls': 'topbar-more-menu',
    onClick: () => toggleMoreMenu(),
  });
  const moreMenuEl = el('div', {
    id: 'topbar-more-menu',
    className: 'topbar-more-menu',
    role: 'menu',
    'aria-label': 'More actions',
    'data-open': 'false',
    hidden: true,
  }, [coverPngBtn, shareLinkBtn, viewLinkBtn, exportJsonBtn, importJsonBtn, securityBtn]);
  const moreMenuWrap = el('div', { className: 'topbar-more-wrap' }, [moreMenuBtn, moreMenuEl]);

  const viewerOpenEditorBtn = el('button', {
    type: 'button',
    id: 'btn-viewer-open-editor',
    className: 'btn btn-primary',
    text: 'Open in Editor',
    onClick: () => {
      viewerMode = false;
      syncViewerMode();
      syncPreviewBanner();
      if (typeof engine?.resize === 'function') engine.resize();
    },
  });
  const viewerBanner = el('div', {
    className: 'viewer-banner',
    role: 'region',
    'aria-label': 'Read-only shared viewer',
    hidden: !viewerMode,
  }, [
    el('span', { text: 'Read-only view — your saved drafts are untouched.' }),
    viewerOpenEditorBtn,
  ]);

  const safeZoneOverlay = el('div', {
    className: 'safe-zone-overlay',
    'aria-hidden': 'true',
    hidden: !plan.showSafeZones,
  }, [
    el('div', { className: 'safe-zone-box' }, [
      el('span', { className: 'safe-zone-label', text: 'Safe Zone (Preview)' }),
    ]),
  ]);

  const canvasFrame = el('div', {
    className: 'canvas-frame',
    'data-aspect': plan.aspectRatio || '9:16',
  }, [hudCanvas, safeZoneOverlay, loadingOverlay, exportOverlay]);

  // Topbar
  const topbar = el('header', { className: 'topbar' }, [
    el('div', { className: 'brand' }, [
      el('div', { className: 'brand-mark', text: '3D', 'aria-hidden': 'true' }),
      el('div', {}, [
        el('h1', { className: 'brand-title', text: 'Travel Timeline 3D' }),
        el('div', { className: 'brand-sub', text: 'Privacy-first 3D Globe Reel Studio' }),
      ]),
    ]),
    el('div', { className: 'topbar-actions' }, [
      presetSelect,
      moreMenuWrap,
      exportBtn,
      fileInput,
    ]),
  ]);

  const sidebar = el('aside', { className: 'sidebar', id: 'sidebar-pane', 'aria-label': 'Trip builder controls' }, [
    draftBar,
    tabListEl,
    sidebarScroll,
  ]);

  const stagePane = el('section', { className: 'stage-pane', id: 'stage-pane', 'aria-label': 'Live reel preview' }, [
    canvasFrame,
    el('div', { className: 'transport-bar' }, [playBtn, restartBtn, scrubber, timeLabel]),
  ]);

  const workspace = el('main', { className: 'workspace', 'data-mobile-view': mobileView }, [
    sidebar,
    stagePane,
  ]);

  const studioShell = el('div', { className: viewerMode ? 'studio-shell viewer-mode' : 'studio-shell' }, [
    topbar,
    viewerBanner,
    previewBanner,
    mobileViewSwitch,
    workspace,
    toastEl,
    modalHost,
  ]);

  root.appendChild(studioShell);

  // Engine initialization
  const engine = new GlobeReelEngine(hudCanvas, {
    onTimeUpdate: (t, dur) => {
      scrubber.max = String(dur);
      scrubber.value = String(t);
      scrubber.setAttribute('aria-valuetext', `${fmtTime(t)} of ${fmtTime(dur)}`);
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
      coverPngBtn.disabled = locked;
      presetSelect.disabled = exporting;
      importJsonBtn.disabled = exporting;
      shareLinkBtn.disabled = exporting;
      viewLinkBtn.disabled = exporting;
      exportJsonBtn.disabled = exporting;
      sidebar.inert = Boolean(exporting) || showSecurityModal || showBulkModal;
      exportOverlay.style.display = exporting ? 'flex' : 'none';
      syncDraftBar();
      syncPreviewBanner();
      syncUndoRedoButtons();
      if (!exporting && pendingPlanSync && engineReady && !contextLost) {
        flushPendingPlanSync();
      }
    },
  });

  // Toast pause/resume on hover & focus
  toastEl.addEventListener('mouseenter', pauseToastTimer);
  toastEl.addEventListener('mouseleave', resumeToastTimer);
  toastEl.addEventListener('focusin', pauseToastTimer);
  toastEl.addEventListener('focusout', (ev) => {
    if (!toastEl.contains(ev.relatedTarget)) resumeToastTimer();
  });

  // Close More menu on outside click
  function onDocumentClick(ev) {
    if (moreMenuOpen && !moreMenuWrap.contains(ev.target)) {
      closeMoreMenu(false);
    }
  }
  document.addEventListener('click', onDocumentClick);

  // Global keyboard shortcuts
  function onGlobalKeydown(ev) {
    if (showSecurityModal || showBulkModal) {
      return;
    }

    if (ev.key === 'Escape') {
      if (moreMenuOpen) {
        ev.preventDefault();
        closeMoreMenu(true);
      } else if (isRenamingDraft) {
        ev.preventDefault();
        cancelDraftRename(true);
      }
      return;
    }

    if (engine.exporting) return;

    const mod = ev.ctrlKey || ev.metaKey;
    if (mod && !ev.altKey) {
      const k = ev.key.toLowerCase();
      if (k === 'z' && !ev.shiftKey) {
        if (isTextInputTarget(ev.target)) return;
        if (store.getState().canUndo) {
          ev.preventDefault();
          performUndo();
        }
        return;
      }
      if ((k === 'z' && ev.shiftKey) || k === 'y') {
        if (isTextInputTarget(ev.target)) return;
        if (store.getState().canRedo) {
          ev.preventDefault();
          performRedo();
        }
        return;
      }
    }

    if (mod || ev.altKey) return;
    if (isEditableTarget(ev.target)) return;

    const targetRole = ev.target?.getAttribute?.('role');
    const targetTag = String(ev.target?.tagName || '').toUpperCase();

    if (ev.code === 'Space' || ev.key === ' ') {
      if (targetTag === 'BUTTON' || targetTag === 'A' || targetRole === 'tab' || targetRole === 'menuitem') return;
      if (!engineReady || contextLost) return;
      ev.preventDefault();
      engine.togglePlay();
      return;
    }

    if (ev.key === 'ArrowLeft' || ev.key === 'ArrowRight') {
      if (targetRole === 'tab') return;
      if (targetTag === 'INPUT' && String(ev.target.type || '').toLowerCase() === 'range') return;
      if (!engineReady || contextLost) return;
      ev.preventDefault();
      const step = ev.shiftKey ? 5 : 1;
      const delta = ev.key === 'ArrowRight' ? step : -step;
      engine.seek(Math.max(0, Math.min(plan.durationSec, engine.currentTime + delta)));
      return;
    }

    if (ev.key === 'r' || ev.key === 'R') {
      if (!engineReady || contextLost) return;
      ev.preventDefault();
      engine.seek(0);
      engine.play();
    }
  }
  window.addEventListener('keydown', onGlobalKeydown);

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
    const t = Number(scrubber.value);
    scrubber.setAttribute('aria-valuetext', `${fmtTime(t)} of ${fmtTime(plan.durationSec)}`);
    engine.pause();
    engine.seek(t);
  });

  exportBtn.addEventListener('click', async () => {
    if (!engineReady || engine.exporting || contextLost) return;
    const exportSnap = { title: plan.title, year: plan.year };
    const ratioLabel = plan.aspectRatio || '9:16';
    visibilityWarnedDuringExport = false;
    exportLabel.textContent = `Recording ${plan.durationSec}s (${ratioLabel}) video…`;
    exportBarFill.style.width = '0%';
    exportBarTrack.setAttribute('aria-valuenow', '0');
    try {
      const result = await engine.exportVideo(
        (pct, t, dur) => {
          const pctInt = Math.max(0, Math.min(100, Math.round(pct * 100)));
          exportBarFill.style.width = `${pctInt}%`;
          exportBarTrack.setAttribute('aria-valuenow', String(pctInt));
          exportLabel.textContent = visibilityWarnedDuringExport
            ? `Keep tab visible for smooth frames — ${fmtTime(t)} / ${fmtTime(dur)} (${pctInt}%)`
            : `Recording ${fmtTime(t)} / ${fmtTime(dur)} (${pctInt}%)`;
        },
        {
          audioUrl: audioState.url,
          onVisibilityWarning: () => {
            if (visibilityWarnedDuringExport) return;
            visibilityWarnedDuringExport = true;
            showToast('Keep this tab visible while recording so frames stay smooth.', true);
          },
        }
      );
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
      if (!engine.exporting && pendingPlanSync && engineReady && !contextLost) {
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
      resetEditBurst();
      routeStatus = { text: '', kind: '' };
      updateRouteStatusDom();

      const res = store.setPlan(nextPlan, { recordHistory: true, persist: true });
      if (!res.ok && res.error) showStorageError(res.error);
      plan = store.getState().plan;
      expandedTripId = plan.trips[0]?.id || null;
      syncPresetSelect();
      syncDraftBar();
      syncUndoRedoButtons();
      syncEnginePlan(true);
      renderSidebar();
      showToast('Imported plan successfully', { undoLabel: 'Undo', onUndo: performUndo });
      if (!store.getState().isSharedPreview && plan.useRoadRoutes) {
        void enrichRoadRoutes({ quiet: true });
      }
    } catch (err) {
      showToast(err?.message || 'Invalid JSON plan file', true);
    }
  });

  function pauseToastTimer() {
    if (!toastTimer || toastPaused) return;
    toastPaused = true;
    toastRemainingMs = Math.max(0, toastRemainingMs - (Date.now() - toastStartedAt));
    clearTimeout(toastTimer);
    toastTimer = null;
  }

  function resumeToastTimer() {
    if (!toastPaused || toastEl.style.display === 'none') return;
    toastPaused = false;
    startToastTimer(Math.max(1200, toastRemainingMs));
  }

  function startToastTimer(ms) {
    clearTimeout(toastTimer);
    toastRemainingMs = ms;
    toastStartedAt = Date.now();
    toastTimer = setTimeout(hideToast, ms);
  }

  function hideToast() {
    clearTimeout(toastTimer);
    toastTimer = null;
    toastRemainingMs = 0;
    toastStartedAt = 0;
    toastPaused = false;
    activeToastUndo = null;
    toastEl.style.display = 'none';
    toastEl.replaceChildren();
  }

  function showToast(msg, errorOrOpts = false) {
    const opts = typeof errorOrOpts === 'object' && errorOrOpts !== null
      ? errorOrOpts
      : { isError: Boolean(errorOrOpts) };
    const isError = Boolean(opts.isError);
    const hasUndo = typeof opts.onUndo === 'function';
    const duration = typeof opts.durationMs === 'number'
      ? opts.durationMs
      : isError
        ? 6000
        : hasUndo
          ? 5500
          : 3200;

    activeToastUndo = hasUndo ? opts.onUndo : null;
    toastPaused = false;
    toastEl.className = isError ? 'toast error' : 'toast';
    toastEl.setAttribute('role', isError ? 'alert' : 'status');
    toastEl.setAttribute('aria-live', isError ? 'assertive' : 'polite');

    const children = [el('span', { className: 'toast-message', text: msg })];
    if (hasUndo) {
      children.push(
        el('button', {
          type: 'button',
          className: 'toast-action',
          text: opts.undoLabel || 'Undo',
          onClick: () => {
            const fn = activeToastUndo;
            hideToast();
            fn?.();
          },
        })
      );
    }
    toastEl.replaceChildren(...children);
    toastEl.style.display = '';
    startToastTimer(duration);
  }

  function showStorageError(msg) {
    if (!msg) return;
    lastSurfacedStorageError = msg;
    showToast(msg, true);
  }

  function toggleMoreMenu() {
    moreMenuOpen = !moreMenuOpen;
    moreMenuBtn.setAttribute('aria-expanded', moreMenuOpen ? 'true' : 'false');
    moreMenuEl.setAttribute('data-open', moreMenuOpen ? 'true' : 'false');
    moreMenuEl.hidden = !moreMenuOpen;
    moreMenuWrap.classList.toggle('open', moreMenuOpen);
  }

  function closeMoreMenu(restoreFocus = false) {
    if (!moreMenuOpen) return;
    moreMenuOpen = false;
    moreMenuBtn.setAttribute('aria-expanded', 'false');
    moreMenuEl.setAttribute('data-open', 'false');
    moreMenuEl.hidden = true;
    moreMenuWrap.classList.remove('open');
    if (restoreFocus) moreMenuBtn.focus();
  }

  function selectSidebarTab(tab) {
    activeTab = tab;
    syncTabs();
    renderSidebar();
  }

  function syncTabs() {
    const isTrips = activeTab === 'trips';
    tabTripsBtn.classList.toggle('active', isTrips);
    tabTripsBtn.setAttribute('aria-selected', isTrips ? 'true' : 'false');
    tabTripsBtn.setAttribute('tabindex', isTrips ? '0' : '-1');
    tabStyleBtn.classList.toggle('active', !isTrips);
    tabStyleBtn.setAttribute('aria-selected', !isTrips ? 'true' : 'false');
    tabStyleBtn.setAttribute('tabindex', !isTrips ? '0' : '-1');
    sidebarScroll.setAttribute('aria-labelledby', isTrips ? 'tab-trips' : 'tab-style');
  }

  function setMobileView(view) {
    mobileView = view === 'edit' ? 'edit' : 'preview';
    workspace.dataset.mobileView = mobileView;
    const isPreview = mobileView === 'preview';
    mobilePreviewTab.classList.toggle('active', isPreview);
    mobilePreviewTab.setAttribute('aria-selected', isPreview ? 'true' : 'false');
    mobilePreviewTab.setAttribute('tabindex', isPreview ? '0' : '-1');
    mobileEditTab.classList.toggle('active', !isPreview);
    mobileEditTab.setAttribute('aria-selected', !isPreview ? 'true' : 'false');
    mobileEditTab.setAttribute('tabindex', !isPreview ? '0' : '-1');
    if (isPreview) {
      if (typeof engine?.resize === 'function') {
        engine.resize();
      } else if (engineReady && !engine.exporting && !contextLost) {
        engine.renderAt?.(engine.currentTime);
      }
    }
  }

  function syncPresetSelect() {
    presetSelect.value = matchPresetId(plan);
  }

  function syncUndoRedoButtons() {
    const st = store.getState();
    const locked = Boolean(engine?.exporting);
    undoBtn.disabled = locked || !st.canUndo;
    redoBtn.disabled = locked || !st.canRedo;
  }

  function syncViewerMode() {
    studioShell.classList.toggle('viewer-mode', viewerMode);
    viewerBanner.hidden = !viewerMode;
  }

  function syncFrameProps() {
    const ar = plan.aspectRatio || '9:16';
    canvasFrame.dataset.aspect = ar;
    safeZoneOverlay.hidden = !plan.showSafeZones;
  }

  function syncPreviewBanner() {
    const st = store.getState();
    loadedFromHash = st.isSharedPreview;
    previewBanner.style.display = st.isSharedPreview && !viewerMode ? '' : 'none';
    const locked = Boolean(engine?.exporting);
    previewSaveBtn.disabled = locked;
    previewExitBtn.disabled = locked;
    syncViewerMode();
  }

  function syncDraftBar() {
    const st = store.getState();
    const locked = Boolean(engine?.exporting) || st.isSharedPreview;
    draftBar.classList.toggle('is-disabled', locked);

    const options = st.drafts.map((d) =>
      el('option', { value: d.id, text: d.name, selected: d.id === st.activeDraftId })
    );
    if (st.isSharedPreview) {
      options.unshift(
        el('option', { value: '', text: 'Shared Preview', selected: true })
      );
    }
    draftSelect.replaceChildren(...options);
    draftSelect.disabled = locked;
    draftCountEl.textContent = `${st.drafts.length}/${MAX_DRAFTS}`;
    draftNewBtn.disabled = locked || st.drafts.length >= MAX_DRAFTS;
    draftDuplicateBtn.disabled = locked || st.drafts.length >= MAX_DRAFTS;
    draftRenameBtn.disabled = locked || !st.activeDraftId;
    draftDeleteBtn.disabled = locked || st.drafts.length <= 1;
    draftRenameInput.disabled = locked;
    if (locked && isRenamingDraft) {
      cancelDraftRename(false);
    }
  }

  function beginDraftRename() {
    const st = store.getState();
    if (engine.exporting || st.isSharedPreview || !st.activeDraftId) return;
    const active = st.drafts.find((d) => d.id === st.activeDraftId);
    if (!active) return;
    isRenamingDraft = true;
    renameHandled = false;
    draftSelect.style.display = 'none';
    draftRenameInput.style.display = '';
    draftRenameInput.value = active.name;
    draftRenameInput.focus();
    draftRenameInput.select();
  }

  function cancelDraftRename(restoreFocus = false) {
    if (!isRenamingDraft) return;
    renameHandled = true;
    isRenamingDraft = false;
    draftRenameInput.style.display = 'none';
    draftSelect.style.display = '';
    if (restoreFocus) draftRenameBtn.focus();
  }

  function commitDraftRename() {
    if (!isRenamingDraft) return;
    const st = store.getState();
    const cleaned = cleanText(draftRenameInput.value, LIMITS.MAX_LABEL_LEN);
    renameHandled = true;
    isRenamingDraft = false;
    draftRenameInput.style.display = 'none';
    draftSelect.style.display = '';
    if (!cleaned) {
      showToast('Draft name cannot be empty.', true);
      draftRenameBtn.focus();
      return;
    }
    const res = store.renameDraft(st.activeDraftId, cleaned);
    if (!res.ok) {
      showStorageError(res.error || 'Could not rename draft.');
    } else {
      showToast(`Renamed draft to "${cleaned}"`);
    }
    syncDraftBar();
    draftRenameBtn.focus();
  }

  function clearHashFragment() {
    if (window.location.hash) {
      window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}`);
    }
  }

  function applyStoreState({ resetTime = false, rerender = true } = {}) {
    const st = store.getState();
    plan = st.plan;
    loadedFromHash = st.isSharedPreview;
    if (!plan.trips.some((t) => t.id === expandedTripId)) {
      expandedTripId = plan.trips[0]?.id || null;
    }
    syncPresetSelect();
    syncDraftBar();
    syncPreviewBanner();
    syncUndoRedoButtons();
    syncEnginePlan(resetTime);
    if (rerender) renderSidebar();
  }

  function handleNewDraft() {
    if (engine.exporting || store.getState().isSharedPreview) return;
    const st = store.getState();
    if (st.drafts.length >= MAX_DRAFTS) {
      showToast(`Maximum of ${MAX_DRAFTS} drafts reached. Delete a draft first.`, true);
      return;
    }
    const starter = validatePlan(clonePreset('starter'));
    const nextNum = st.drafts.length + 1;
    const res = store.createDraft(starter, `Draft ${nextNum}`);
    if (!res.ok) {
      showStorageError(res.error || 'Could not create draft.');
      return;
    }
    cancelRouteFetches();
    cancelAllSearches();
    resetEditBurst();
    routeStatus = { text: '', kind: '' };
    updateRouteStatusDom();
    applyStoreState({ resetTime: true, rerender: true });
    showToast(`Created "Draft ${nextNum}"`);
    if (plan.useRoadRoutes) void enrichRoadRoutes({ quiet: true });
  }

  function handleDuplicateDraft() {
    const st = store.getState();
    if (engine.exporting || st.isSharedPreview || !st.activeDraftId) return;
    const res = store.duplicateDraft(st.activeDraftId);
    if (!res.ok) {
      showStorageError(res.error || 'Could not duplicate draft.');
      return;
    }
    cancelRouteFetches();
    cancelAllSearches();
    resetEditBurst();
    routeStatus = { text: '', kind: '' };
    updateRouteStatusDom();
    applyStoreState({ resetTime: true, rerender: true });
    showToast('Duplicated draft');
  }

  function handleSwitchDraft(draftId) {
    if (engine.exporting || store.getState().isSharedPreview) return;
    const res = store.switchDraft(draftId);
    if (!res.ok && res.error) {
      showStorageError(res.error);
    }
    cancelRouteFetches();
    cancelAllSearches();
    resetEditBurst();
    routeStatus = { text: '', kind: '' };
    updateRouteStatusDom();
    applyStoreState({ resetTime: true, rerender: true });
    if (plan.useRoadRoutes) void enrichRoadRoutes({ quiet: true });
  }

  function handleDeleteDraft() {
    const st = store.getState();
    if (engine.exporting || st.isSharedPreview || !st.activeDraftId) return;
    if (st.drafts.length <= 1) {
      showToast('Cannot delete the last remaining draft.', true);
      return;
    }
    const activeMeta = st.drafts.find((d) => d.id === st.activeDraftId);
    const snapshot = {
      name: activeMeta?.name || plan.title,
      plan: stripRoutesForStorage(plan),
    };
    const res = store.deleteDraft(st.activeDraftId);
    if (!res.ok) {
      showStorageError(res.error || 'Could not delete draft.');
      return;
    }
    cancelRouteFetches();
    cancelAllSearches();
    resetEditBurst();
    routeStatus = { text: '', kind: '' };
    updateRouteStatusDom();
    applyStoreState({ resetTime: true, rerender: true });
    showToast(`Deleted "${snapshot.name}"`, {
      undoLabel: 'Undo',
      onUndo: () => {
        const restoreRes = store.createDraft(snapshot.plan, snapshot.name);
        if (!restoreRes.ok) {
          showStorageError(restoreRes.error || 'Could not restore draft.');
          return;
        }
        cancelRouteFetches();
        cancelAllSearches();
        resetEditBurst();
        applyStoreState({ resetTime: true, rerender: true });
        showToast(`Restored "${snapshot.name}"`);
        if (plan.useRoadRoutes) void enrichRoadRoutes({ quiet: true });
      },
    });
  }

  function handleSavePreviewAsDraft() {
    if (engine.exporting || !store.getState().isSharedPreview) return;
    const res = store.saveSharedAsDraft(plan.title);
    if (!res.ok) {
      showStorageError(res.error || 'Could not save preview as draft.');
      return;
    }
    viewerMode = false;
    clearHashFragment();
    cancelRouteFetches();
    cancelAllSearches();
    resetEditBurst();
    applyStoreState({ resetTime: false, rerender: true });
    showToast('Saved shared plan as a new draft');
  }

  function handleExitPreview() {
    if (engine.exporting || !store.getState().isSharedPreview) return;
    const res = store.exitSharedPreview();
    if (!res.ok) {
      showStorageError(res.error || 'Could not exit shared preview.');
      return;
    }
    viewerMode = false;
    clearHashFragment();
    cancelRouteFetches();
    cancelAllSearches();
    resetEditBurst();
    routeStatus = { text: '', kind: '' };
    updateRouteStatusDom();
    applyStoreState({ resetTime: true, rerender: true });
    showToast('Returned to your saved drafts');
    if (plan.useRoadRoutes) void enrichRoadRoutes({ quiet: true });
  }

  function performUndo() {
    if (engine.exporting || !store.getState().canUndo) return;
    const res = store.undo();
    if (!res.ok && res.error && res.error !== 'Nothing to undo.') {
      showStorageError(res.error);
    }
    cancelRouteFetches();
    cancelAllSearches();
    resetEditBurst();
    applyStoreState({ resetTime: false, rerender: true });
  }

  function performRedo() {
    if (engine.exporting || !store.getState().canRedo) return;
    const res = store.redo();
    if (!res.ok && res.error && res.error !== 'Nothing to redo.') {
      showStorageError(res.error);
    }
    cancelRouteFetches();
    cancelAllSearches();
    resetEditBurst();
    applyStoreState({ resetTime: false, rerender: true });
  }

  function resetEditBurst() {
    pendingBurstKey = null;
    clearTimeout(burstTimer);
    burstTimer = null;
  }

  function commitLiveEdit(burstKey, { resetTime = false, persist = false, syncEngine = true } = {}) {
    const recordHistory = pendingBurstKey !== burstKey;
    pendingBurstKey = burstKey;
    clearTimeout(burstTimer);
    burstTimer = setTimeout(() => {
      pendingBurstKey = null;
      burstTimer = null;
    }, 1200);
    const res = store.setPlan(plan, { recordHistory, persist });
    if (!res.ok && res.error && res.error !== lastSurfacedStorageError) {
      showStorageError(res.error);
    }
    syncPresetSelect();
    syncUndoRedoButtons();
    if (syncEngine) syncEnginePlan(resetTime);
  }

  function persistPlan({ recordHistory = false } = {}) {
    const res = store.setPlan(plan, { recordHistory, persist: true });
    if (!res.ok && res.error && res.error !== lastSurfacedStorageError) {
      showStorageError(res.error);
    }
    syncPresetSelect();
    syncUndoRedoButtons();
    syncDraftBar();
  }

  function syncEnginePlan(resetTime = false) {
    syncFrameProps();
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
    syncFrameProps();
    engine.setPlan(plan, { resetTime });
  }

  function commitPlan({ resetTime = false, rerender = true, recordHistory = true } = {}) {
    resetEditBurst();
    const res = store.setPlan(plan, { recordHistory, persist: true });
    if (!res.ok && res.error && res.error !== lastSurfacedStorageError) {
      showStorageError(res.error);
    }
    if (rerender) {
      plan = store.getState().plan;
    }
    syncPresetSelect();
    syncDraftBar();
    syncUndoRedoButtons();
    syncEnginePlan(resetTime);
    if (rerender) renderSidebar();
  }

  function updateRouteStatusDom() {
    if (routeStatus.text) {
      routeStatusEl.textContent = routeStatus.text;
      routeStatusEl.className = `status-banner ${routeStatus.kind || ''}`.trim();
      const isError = routeStatus.kind === 'error';
      routeStatusEl.setAttribute('role', isError ? 'alert' : 'status');
      routeStatusEl.setAttribute('aria-live', isError ? 'assertive' : 'polite');
      routeStatusEl.style.display = '';
    } else {
      routeStatusEl.textContent = '';
      routeStatusEl.className = 'status-banner';
      routeStatusEl.setAttribute('role', 'status');
      routeStatusEl.setAttribute('aria-live', 'polite');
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
        tag.textContent = formatDistance(distKm, plan.distanceUnit);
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
          commitPlan({ resetTime: false, rerender: false, recordHistory: false });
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

  async function handleShareLink({ viewOnly = false } = {}) {
    if (engine.exporting) return;
    try {
      const hash = await encodeShareHash(plan, { viewOnly, compress: true });
      const url = `${window.location.origin}${window.location.pathname}${hash}`;
      if (!viewOnly) {
        window.history.replaceState(null, '', hash);
      }
      const label = viewOnly ? 'Read-only view link' : 'Shareable link';
      if (navigator.clipboard?.writeText) {
        try {
          await navigator.clipboard.writeText(url);
          showToast(`${label} copied (${hash.includes('z.') ? 'compressed ' : ''}URL hash only)`);
        } catch {
          if (viewOnly) window.history.replaceState(null, '', hash);
          showToast(`${label} ready in address bar`);
        }
      } else {
        if (viewOnly) window.history.replaceState(null, '', hash);
        showToast(`${label} ready in address bar`);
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
    const atMaxTrips = plan.trips.length >= LIMITS.MAX_TRIPS;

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
          disabled: atMaxTrips,
          title: atMaxTrips ? `Maximum ${LIMITS.MAX_TRIPS} trips reached` : 'Add a new trip',
          onClick: addTrip,
        }),
        el('button', {
          type: 'button',
          id: 'btn-bulk-import',
          className: 'btn btn-ghost',
          text: 'Bulk Import',
          title: 'Paste CSV/text or import GPX/KML',
          onClick: openBulkModal,
        }),
        fetchRoutesBtn,
      ])
    );

    updateRouteStatusDom();
    frag.appendChild(routeStatusEl);

    const list = el('div', { className: 'trip-list' });
    plan.trips.forEach((trip, ti) => {
      const isOpen = expandedTripId === trip.id;
      const headerId = `trip-header-${trip.id}`;
      const bodyId = `trip-body-${trip.id}`;
      let tripKm = 0;
      for (let i = 1; i < trip.stops.length; i++) {
        const s = trip.stops[i];
        const p = trip.stops[i - 1];
        tripKm += typeof s.distanceKm === 'number' && s.distanceKm > 0
          ? s.distanceKm
          : haversineKm(p.lat, p.lon, s.lat, s.lon) * (s.mode === 'flight' ? 1 : 1.18);
      }

      const item = el('div', { className: 'trip-item' });
      const headerTitleNode = el('span', {
        className: 'trip-title-text',
        'data-trip-title-id': trip.id,
        text: trip.name,
      });
      const header = el('button', {
        type: 'button',
        id: headerId,
        className: 'trip-header',
        'aria-expanded': isOpen ? 'true' : 'false',
        'aria-controls': bodyId,
        onClick: () => {
          expandedTripId = isOpen ? null : trip.id;
          renderSidebar();
          const nextHeader = document.getElementById(headerId);
          nextHeader?.focus();
        },
      }, [
        el('span', { className: 'trip-dot', style: { background: trip.color }, 'aria-hidden': 'true' }),
        el('div', { className: 'trip-meta' }, [
          el('div', { className: 'trip-name-row' }, [
            el('span', {
              className: 'trip-month-tag',
              text: MONTHS_SHORT[trip.monthIdx],
              style: { color: ensureReadableOnDark(trip.color, '#1d2436', 4.5) },
            }),
            headerTitleNode,
          ]),
          el('div', {
            className: 'trip-sub-text',
            text: `${trip.stops.length} stop${trip.stops.length === 1 ? '' : 's'} · ${formatDistance(tripKm, plan.distanceUnit)}`,
          }),
        ]),
        el('span', { className: 'trip-chevron', text: isOpen ? '▾' : '▸', 'aria-hidden': 'true' }),
      ]);
      item.appendChild(header);

      if (!isOpen) {
        item.appendChild(
          el('div', {
            id: bodyId,
            className: 'trip-body',
            role: 'region',
            'aria-labelledby': headerId,
            hidden: true,
          })
        );
      } else {
        const body = el('div', {
          id: bodyId,
          className: 'trip-body',
          role: 'region',
          'aria-labelledby': headerId,
        });

        const lineStyleId = `trip-line-style-${trip.id}`;
        const tripLineSel = el('select', {
          id: lineStyleId,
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

        // Trip name, month, color controls
        const nameInput = el('input', {
          type: 'text',
          id: `trip-name-${trip.id}`,
          className: 'input',
          value: trip.name,
          maxlength: String(LIMITS.MAX_TRIP_NAME_LEN),
          'aria-label': 'Trip name',
          onInput: (ev) => {
            const raw = String(ev.target.value ?? '').replace(/[\u0000-\u001F\u007F]/g, '').slice(0, LIMITS.MAX_TRIP_NAME_LEN);
            const liveName = raw.trim() || trip.name;
            trip.name = liveName;
            headerTitleNode.textContent = liveName;
            tripLineSel.setAttribute('aria-label', `Line style for ${liveName}`);
            commitLiveEdit(`trip-name:${trip.id}`, { resetTime: false, persist: false, syncEngine: true });
          },
          onChange: (ev) => {
            const cleaned = cleanText(ev.target.value, LIMITS.MAX_TRIP_NAME_LEN) || trip.name;
            trip.name = cleaned;
            ev.target.value = cleaned;
            headerTitleNode.textContent = cleaned;
            tripLineSel.setAttribute('aria-label', `Line style for ${cleaned}`);
            resetEditBurst();
            persistPlan({ recordHistory: false });
            syncEnginePlan(false);
          },
        });
        const monthSel = el('select', {
          id: `trip-month-${trip.id}`,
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
          id: `trip-color-${trip.id}`,
          className: 'color-input',
          value: trip.color,
          'aria-label': 'Custom trip color',
          onInput: (ev) => {
            const v = String(ev.target.value || '').trim();
            if (!HEX_COLOR_RE.test(v)) return;
            trip.color = v.toUpperCase();
            commitLiveEdit(`trip-color:${trip.id}`, { resetTime: false, persist: false, syncEngine: true });
          },
          onChange: () => {
            resetEditBurst();
            persistPlan({ recordHistory: false });
            renderSidebar();
          },
        });

        body.appendChild(el('div', { className: 'trip-controls' }, [nameInput, monthSel, colorInp]));

        // Quick swatches + delete trip button
        const swatches = el('div', { className: 'color-swatches', role: 'group', 'aria-label': `Preset colors for ${trip.name}` });
        TRIP_PALETTE.forEach((hex) => {
          const colorName = TRIP_PALETTE_NAMES[hex] || hex;
          const isActive = trip.color.toUpperCase() === hex;
          swatches.appendChild(
            el('button', {
              type: 'button',
              className: `swatch-btn ${isActive ? 'active' : ''}`,
              style: { background: hex },
              title: colorName,
              'aria-label': `Set color to ${colorName}`,
              'aria-pressed': isActive ? 'true' : 'false',
              onClick: () => {
                trip.color = hex;
                commitPlan({ rerender: true });
              },
            })
          );
        });
        const tripActions = el('div', { className: 'trip-actions-row' }, [
          swatches,
          el('div', { className: 'trip-actions-btns' }, [
            el('button', {
              type: 'button',
              className: 'btn btn-subtle btn-return-home',
              text: '+ Return Home',
              disabled: trip.stops.length < 1 || trip.stops.length >= LIMITS.MAX_STOPS_PER_TRIP,
              title: 'Append the starting stop to close the loop',
              'aria-label': `Append return stop to ${trip.stops[0]?.label || 'start'} for ${trip.name}`,
              onClick: () => {
                const liveTrip = plan.trips.find((t) => t.id === trip.id);
                if (!liveTrip || liveTrip.stops.length < 1) return;
                if (liveTrip.stops.length >= LIMITS.MAX_STOPS_PER_TRIP) {
                  showToast(`Max ${LIMITS.MAX_STOPS_PER_TRIP} stops per trip.`, true);
                  return;
                }
                const totalLegs = plan.trips.reduce((sum, tr) => sum + Math.max(0, tr.stops.length - 1), 0);
                if (totalLegs >= LIMITS.MAX_TOTAL_LEGS) {
                  showToast(`Max ${LIMITS.MAX_TOTAL_LEGS} total legs across all trips.`, true);
                  return;
                }
                const home = liveTrip.stops[0];
                const last = liveTrip.stops[liveTrip.stops.length - 1];
                const d = haversineKm(last.lat, last.lon, home.lat, home.lon);
                const retMode = d > 650 ? 'flight' : d > 180 ? 'train' : 'car';
                liveTrip.stops.push({
                  id: genUid('s'),
                  label: home.label,
                  lat: home.lat,
                  lon: home.lon,
                  country: home.country,
                  monument: home.monument || '',
                  mode: retMode,
                  routePts: null,
                  distanceKm: null,
                });
                commitPlan({ rerender: true });
                showToast(`Added return leg to ${home.label}`);
                if (retMode !== 'flight' && plan.useRoadRoutes) {
                  void enrichRoadRoutes({ quiet: true });
                }
              },
            }),
            el('button', {
              type: 'button',
              className: 'btn btn-danger-ghost',
              text: 'Delete Trip',
              disabled: plan.trips.length <= 1,
              'aria-label': `Delete trip ${trip.name}`,
              onClick: () => {
                const removedName = trip.name;
                cancelTripSearch(searchState.get(trip.id));
                searchState.delete(trip.id);
                cancelRouteFetches();
                plan.trips.splice(ti, 1);
                expandedTripId = plan.trips[0]?.id || null;
                commitPlan({ rerender: true });
                showToast(`Deleted "${removedName}"`, { undoLabel: 'Undo', onUndo: performUndo });
              },
            }),
          ]),
        ]);
        body.appendChild(tripActions);

        body.appendChild(
          el('div', { className: 'stop-sub' }, [
            el('label', { className: 'inline-field-label', for: lineStyleId, text: 'Line style' }),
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
                el('div', { className: 'leg-line', style: { background: trip.color }, 'aria-hidden': 'true' }),
                modeSel,
                el('span', {
                  className: 'dist-tag',
                  'data-stop-dist-id': stop.id,
                  text: formatDistance(dist, plan.distanceUnit),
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

          const stopLabelInput = el('input', {
            type: 'text',
            className: 'stop-label-input',
            value: stop.label,
            maxlength: String(LIMITS.MAX_LABEL_LEN),
            'aria-label': `Rename stop ${stop.label}`,
            onInput: (ev) => {
              const raw = String(ev.target.value ?? '').replace(/[\u0000-\u001F\u007F]/g, '').slice(0, LIMITS.MAX_LABEL_LEN);
              if (raw.trim()) {
                stop.label = raw.trim();
                commitLiveEdit(`stop-label:${stop.id}`, { resetTime: false, persist: false, syncEngine: true });
              }
            },
            onChange: (ev) => {
              const clean = cleanText(ev.target.value, LIMITS.MAX_LABEL_LEN) || stop.label;
              stop.label = clean;
              ev.target.value = clean;
              resetEditBurst();
              persistPlan({ recordHistory: false });
              syncEnginePlan(false);
            },
          });

          const stopCard = el('div', {
            className: 'stop-row stop-card',
            draggable: trip.stops.length > 1 ? 'true' : 'false',
            'data-stop-idx': String(si),
            onDragstart: (ev) => {
              if (ev.target && ev.target.closest('input, select, button')) {
                ev.preventDefault();
                return;
              }
              dragStopState = { tripId: trip.id, fromIdx: si };
              stopCard.classList.add('dragging');
              if (ev.dataTransfer) {
                ev.dataTransfer.effectAllowed = 'move';
                ev.dataTransfer.setData('text/plain', String(si));
              }
            },
            onDragend: () => {
              dragStopState = null;
              stopCard.classList.remove('dragging');
              stopsEl.querySelectorAll('.drag-over').forEach((n) => n.classList.remove('drag-over'));
            },
            onDragover: (ev) => {
              if (!dragStopState || dragStopState.tripId !== trip.id || dragStopState.fromIdx === si) return;
              ev.preventDefault();
              stopCard.classList.add('drag-over');
            },
            onDragleave: () => {
              stopCard.classList.remove('drag-over');
            },
            onDrop: (ev) => {
              if (!dragStopState || dragStopState.tripId !== trip.id) return;
              ev.preventDefault();
              stopCard.classList.remove('drag-over');
              const fromIdx = dragStopState.fromIdx;
              dragStopState = null;
              if (fromIdx === si || fromIdx < 0 || fromIdx >= trip.stops.length) return;
              cancelRouteFetches();
              const [moved] = trip.stops.splice(fromIdx, 1);
              trip.stops.splice(si, 0, moved);
              // Invalidate cached road geometries on affected neighbors
              const minIdx = Math.max(0, Math.min(fromIdx, si));
              const maxIdx = Math.min(trip.stops.length - 1, Math.max(fromIdx, si) + 1);
              for (let k = minIdx; k <= maxIdx; k++) {
                trip.stops[k].routePts = null;
                trip.stops[k].distanceKm = null;
              }
              commitPlan({ rerender: true });
              if (plan.useRoadRoutes) void enrichRoadRoutes({ quiet: true });
            },
          }, [
            el('div', { className: 'stop-top' }, [
              el('span', { className: 'stop-index', text: String(si + 1), 'aria-hidden': 'true' }),
              stopLabelInput,
              el('span', { className: 'stop-cc', text: stop.country || 'UN' }),
              el('div', { className: 'stop-actions' }, [
                el('button', {
                  type: 'button',
                  className: 'btn-icon',
                  title: `Move ${stop.label} up`,
                  'aria-label': `Move ${stop.label} up`,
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
                }, [el('span', { text: '↑', 'aria-hidden': 'true' })]),
                el('button', {
                  type: 'button',
                  className: 'btn-icon',
                  title: `Move ${stop.label} down`,
                  'aria-label': `Move ${stop.label} down`,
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
                }, [el('span', { text: '↓', 'aria-hidden': 'true' })]),
                el('button', {
                  type: 'button',
                  className: 'btn-danger-ghost',
                  title: `Remove ${stop.label}`,
                  'aria-label': `Remove ${stop.label}`,
                  disabled: trip.stops.length <= 1,
                  onClick: () => {
                    const removedLabel = stop.label;
                    cancelRouteFetches();
                    trip.stops.splice(si, 1);
                    if (trip.stops[si]) {
                      trip.stops[si].routePts = null;
                      trip.stops[si].distanceKm = null;
                    }
                    commitPlan({ rerender: true });
                    showToast(`Removed "${removedLabel}"`, { undoLabel: 'Undo', onUndo: performUndo });
                    if (plan.useRoadRoutes) void enrichRoadRoutes({ quiet: true });
                  },
                }, [el('span', { text: '×', 'aria-hidden': 'true' })]),
              ]),
            ]),
            el('div', { className: 'stop-sub' }, [monSel]),
          ]);
          stopsEl.appendChild(stopCard);
        });
        body.appendChild(stopsEl);

        // Add stop search box
        if (!searchState.has(trip.id)) {
          searchState.set(trip.id, { query: '', results: [], loading: false, error: '', empty: false, searchGen: 0, searchAbort: null });
        }
        const st = searchState.get(trip.id);
        const qInput = el('input', {
          type: 'text',
          id: `city-search-${trip.id}`,
          className: 'input',
          placeholder: 'Search city to add (e.g. Kyoto, Goa, Rome)…',
          value: st.query,
          maxlength: '100',
          'aria-label': `Search city to add to ${trip.name}`,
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
          'aria-label': st.loading ? 'Searching places' : `Search cities for ${trip.name}`,
          onClick: () => runCitySearch(trip.id),
        });

        const searchWrap = el('div', { className: 'search-wrap' }, [el('div', { className: 'search-row' }, [qInput, searchBtn])]);
        if (st.error) {
          searchWrap.appendChild(
            el('div', { className: 'status-banner error', role: 'alert', text: st.error })
          );
        } else if (st.empty) {
          searchWrap.appendChild(
            el('div', { className: 'status-banner neutral', role: 'status', text: 'No matching places found.' })
          );
        }
        if (st.results.length > 0) {
          const resBox = el('div', { className: 'search-results', role: 'region', 'aria-label': 'Place search results' });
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
                  st.empty = false;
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
      st.empty = false;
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
    st.empty = false;
    renderSidebar();
    try {
      const results = await searchPlaces(query, { signal: abortCtrl.signal });
      if (searchState.get(tripId) !== st || st.searchGen !== gen || abortCtrl.signal.aborted) return;
      st.results = results;
      st.empty = results.length === 0;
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
      st.empty = false;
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

    const makeSection = (id, title) => {
      const headingId = `section-title-${id}`;
      const section = el('section', { className: 'style-section', 'aria-labelledby': headingId }, [
        el('h2', { id: headingId, className: 'style-section-title', text: title }),
      ]);
      frag.appendChild(section);
      return section;
    };

    const addField = (parent, id, labelText, inputEl, valElOrText = '', errorEl = null) => {
      let valNode = null;
      if (valElOrText && typeof valElOrText === 'object') valNode = valElOrText;
      else if (valElOrText) valNode = el('span', { className: 'field-value', text: valElOrText });
      parent.appendChild(
        el('div', { className: 'field-group' }, [
          el('label', { className: 'field-label', for: id }, [
            el('span', { text: labelText }),
            valNode,
          ]),
          inputEl,
          errorEl,
        ])
      );
    };

    const addToggle = (parent, id, label, key, onChangeOverride = null) => {
      parent.appendChild(
        el('label', { className: 'toggle-row', for: id }, [
          el('span', { text: label }),
          el('input', {
            id,
            type: 'checkbox',
            checked: onChangeOverride ? Boolean(plan[key]) : plan[key] !== false,
            onChange: onChangeOverride || ((ev) => {
              plan[key] = ev.target.checked;
              commitPlan({ rerender: false });
            }),
          }),
        ])
      );
    };

    // 1. Summary
    const summarySec = makeSection('summary', 'Summary');
    summarySec.appendChild(
      el('div', { className: 'stats-grid' }, [
        el('div', { className: 'stat-cell' }, [
          el('div', { className: 'stat-val', text: formatDistance(stats.totalKm, plan.distanceUnit) }),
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

    // 2. Titles & Timing
    const titlesSec = makeSection('titles', 'Titles & Timing');

    addField(
      titlesSec,
      'field-eyebrow',
      'Top Eyebrow',
      el('input', {
        type: 'text',
        id: 'field-eyebrow',
        className: 'input',
        value: plan.eyebrow,
        maxlength: String(LIMITS.MAX_TITLE_LEN),
        onInput: (ev) => {
          const raw = String(ev.target.value ?? '').replace(/[\u0000-\u001F\u007F]/g, '').slice(0, LIMITS.MAX_TITLE_LEN);
          plan.eyebrow = raw.trim() || `MY ${plan.year}, IN MOTION`;
          commitLiveEdit('eyebrow', { resetTime: false, persist: false, syncEngine: true });
        },
        onChange: (ev) => {
          const clean = cleanText(ev.target.value, LIMITS.MAX_TITLE_LEN) || `MY ${plan.year}, IN MOTION`;
          plan.eyebrow = clean;
          ev.target.value = clean;
          resetEditBurst();
          persistPlan({ recordHistory: false });
          syncEnginePlan(false);
        },
      })
    );

    addField(
      titlesSec,
      'field-title',
      'Hero Title',
      el('input', {
        type: 'text',
        id: 'field-title',
        className: 'input',
        value: plan.title,
        maxlength: String(LIMITS.MAX_TITLE_LEN),
        onInput: (ev) => {
          const raw = String(ev.target.value ?? '').replace(/[\u0000-\u001F\u007F]/g, '').slice(0, LIMITS.MAX_TITLE_LEN);
          plan.title = raw.trim() || `My ${plan.year}`;
          commitLiveEdit('title', { resetTime: false, persist: false, syncEngine: true });
        },
        onChange: (ev) => {
          const clean = cleanText(ev.target.value, LIMITS.MAX_TITLE_LEN) || `My ${plan.year}`;
          plan.title = clean;
          ev.target.value = clean;
          resetEditBurst();
          persistPlan({ recordHistory: false });
          syncEnginePlan(false);
        },
      })
    );

    const yearErrEl = el('div', {
      id: 'field-year-error',
      className: 'field-error',
      role: 'alert',
      style: { display: 'none' },
    });
    const yearInput = el('input', {
      type: 'number',
      id: 'field-year',
      className: 'input',
      min: '1950',
      max: '2100',
      value: String(plan.year),
      'aria-describedby': 'field-year-error',
      onInput: (ev) => {
        const y = Math.round(Number(ev.target.value));
        const valid = ev.target.value !== '' && Number.isFinite(y) && y >= 1950 && y <= 2100;
        if (!valid) {
          yearInput.setAttribute('aria-invalid', 'true');
          yearErrEl.textContent = 'Enter a year between 1950 and 2100.';
          yearErrEl.style.display = '';
        } else {
          yearInput.removeAttribute('aria-invalid');
          yearErrEl.textContent = '';
          yearErrEl.style.display = 'none';
        }
      },
      onChange: (ev) => {
        const y = Math.round(Number(ev.target.value));
        if (ev.target.value !== '' && Number.isFinite(y) && y >= 1950 && y <= 2100) {
          yearInput.removeAttribute('aria-invalid');
          yearErrEl.textContent = '';
          yearErrEl.style.display = 'none';
          plan.year = y;
          commitPlan({ rerender: false });
        } else {
          yearInput.setAttribute('aria-invalid', 'true');
          yearErrEl.textContent = 'Enter a year between 1950 and 2100.';
          yearErrEl.style.display = '';
        }
      },
    });
    addField(titlesSec, 'field-year', 'Year', yearInput, '', yearErrEl);

    const durVal = el('span', { className: 'field-value', text: `${plan.durationSec}s` });
    const durSlider = el('input', {
      id: 'slider-duration',
      type: 'range',
      className: 'range-input',
      min: String(LIMITS.MIN_DURATION_SEC),
      max: String(LIMITS.MAX_DURATION_SEC),
      step: '1',
      value: String(plan.durationSec),
      'aria-valuetext': `${plan.durationSec} seconds`,
      onInput: (ev) => {
        plan.durationSec = Number(ev.target.value);
        durVal.textContent = `${plan.durationSec}s`;
        durSlider.setAttribute('aria-valuetext', `${plan.durationSec} seconds`);
        scrubber.max = String(plan.durationSec);
        const curT = Math.min(engineReady ? engine.currentTime : 0, plan.durationSec);
        timeLabel.textContent = `${fmtTime(curT)} / ${fmtTime(plan.durationSec)}`;
        scrubber.setAttribute('aria-valuetext', `${fmtTime(curT)} of ${fmtTime(plan.durationSec)}`);
        commitLiveEdit('durationSec', { resetTime: false, persist: false, syncEngine: false });
      },
      onChange: () => {
        resetEditBurst();
        persistPlan({ recordHistory: false });
        syncEnginePlan(false);
      },
    });
    addField(titlesSec, 'slider-duration', 'Reel Duration', durSlider, durVal);

    // 3. Routes & Landmarks
    const routesSec = makeSection('routes', 'Routes & Landmarks');

    const scaleVal = el('span', { className: 'field-value', text: `${plan.vehicleScale.toFixed(2)}×` });
    const scaleSlider = el('input', {
      id: 'slider-vehicle-scale',
      type: 'range',
      className: 'range-input',
      min: '0.65',
      max: '1.50',
      step: '0.05',
      value: String(plan.vehicleScale),
      'aria-valuetext': `${plan.vehicleScale.toFixed(2)} times`,
      onInput: (ev) => {
        plan.vehicleScale = Number(ev.target.value);
        scaleVal.textContent = `${plan.vehicleScale.toFixed(2)}×`;
        scaleSlider.setAttribute('aria-valuetext', `${plan.vehicleScale.toFixed(2)} times`);
        commitLiveEdit('vehicleScale', { resetTime: false, persist: false, syncEngine: false });
        if (engineReady && !engine.exporting && !contextLost) {
          engine.renderAt(engine.currentTime);
        }
      },
      onChange: () => {
        resetEditBurst();
        persistPlan({ recordHistory: false });
      },
    });
    addField(routesSec, 'slider-vehicle-scale', '3D Vehicle Size', scaleSlider, scaleVal);

    addToggle(routesSec, 'toggle-show-monuments', 'Show 3D Landmarks', 'showMonuments', (ev) => {
      plan.showMonuments = ev.target.checked;
      commitPlan({ rerender: false });
    });

    addToggle(routesSec, 'toggle-road-routes', 'Follow Real Map Roads (OSRM)', 'useRoadRoutes', (ev) => {
      plan.useRoadRoutes = ev.target.checked;
      if (!plan.useRoadRoutes) cancelRouteFetches();
      commitPlan({ rerender: true });
      if (plan.useRoadRoutes) void enrichRoadRoutes({ quiet: true });
    });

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
    addField(routesSec, 'select-line-style', 'Route Line Style', lineStyleSel);

    const thickVal = el('span', { className: 'field-value', text: `${(plan.lineThickness ?? 1.0).toFixed(2)}×` });
    const thickSlider = el('input', {
      id: 'slider-line-thickness',
      type: 'range',
      className: 'range-input',
      min: '0.50',
      max: '2.20',
      step: '0.05',
      value: String(plan.lineThickness ?? 1.0),
      'aria-valuetext': `${(plan.lineThickness ?? 1.0).toFixed(2)} times`,
      onInput: (ev) => {
        plan.lineThickness = Number(ev.target.value);
        thickVal.textContent = `${plan.lineThickness.toFixed(2)}×`;
        thickSlider.setAttribute('aria-valuetext', `${plan.lineThickness.toFixed(2)} times`);
        commitLiveEdit('lineThickness', { resetTime: false, persist: false, syncEngine: false });
      },
      onChange: () => {
        resetEditBurst();
        persistPlan({ recordHistory: false });
        syncEnginePlan(false);
      },
    });
    addField(routesSec, 'slider-line-thickness', 'Route Line Thickness', thickSlider, thickVal);

    // 4. Format & Theme
    const formatSec = makeSection('format', 'Format & Theme');

    const arSel = el('select', {
      id: 'select-aspect-ratio',
      className: 'select',
      'aria-label': 'Export aspect ratio',
      onChange: (ev) => {
        plan.aspectRatio = ev.target.value;
        syncFrameProps();
        commitPlan({ rerender: false });
        if (typeof engine?.resize === 'function') engine.resize();
      },
    });
    ASPECT_RATIOS.forEach((opt) => {
      arSel.appendChild(el('option', { value: opt.id, text: opt.label, selected: opt.id === (plan.aspectRatio || '9:16') }));
    });
    addField(formatSec, 'select-aspect-ratio', 'Aspect Ratio', arSel);

    const unitSel = el('select', {
      id: 'select-distance-unit',
      className: 'select',
      'aria-label': 'Distance units',
      onChange: (ev) => {
        plan.distanceUnit = ev.target.value;
        commitPlan({ rerender: true });
      },
    });
    DISTANCE_UNITS.forEach((opt) => {
      unitSel.appendChild(el('option', { value: opt.id, text: opt.label, selected: opt.id === (plan.distanceUnit || 'km') }));
    });
    addField(formatSec, 'select-distance-unit', 'Distance Units', unitSel);

    const themeSel = el('select', {
      id: 'select-globe-theme',
      className: 'select',
      'aria-label': 'Globe theme preset',
      onChange: (ev) => {
        plan.globeTheme = ev.target.value;
        commitPlan({ rerender: false });
      },
    });
    GLOBE_THEMES.forEach((opt) => {
      themeSel.appendChild(el('option', { value: opt.id, text: opt.label, selected: opt.id === (plan.globeTheme || 'midnight') }));
    });
    addField(formatSec, 'select-globe-theme', 'Globe Theme', themeSel);

    const moodSel = el('select', {
      id: 'select-lighting-mood',
      className: 'select',
      'aria-label': 'Lighting mood',
      onChange: (ev) => {
        plan.lightingMood = ev.target.value;
        commitPlan({ rerender: false });
      },
    });
    LIGHTING_MOODS.forEach((opt) => {
      moodSel.appendChild(el('option', { value: opt.id, text: opt.label, selected: opt.id === (plan.lightingMood || 'auto') }));
    });
    addField(formatSec, 'select-lighting-mood', 'Lighting Mood', moodSel);

    addField(
      formatSec,
      'field-watermark',
      'Outro Watermark (optional)',
      el('input', {
        type: 'text',
        id: 'field-watermark',
        className: 'input',
        placeholder: '@yourhandle',
        value: plan.outroWatermark || '',
        maxlength: '32',
        onInput: (ev) => {
          const raw = String(ev.target.value ?? '').replace(/[\u0000-\u001F\u007F]/g, '').slice(0, 32);
          plan.outroWatermark = raw.trim();
          commitLiveEdit('outroWatermark', { resetTime: false, persist: false, syncEngine: true });
        },
        onChange: (ev) => {
          const clean = cleanText(ev.target.value, 32);
          plan.outroWatermark = clean;
          ev.target.value = clean;
          resetEditBurst();
          persistPlan({ recordHistory: false });
          syncEnginePlan(false);
        },
      })
    );

    addToggle(formatSec, 'toggle-safe-zones', 'Safe-Zone Guides (Preview Only)', 'showSafeZones', (ev) => {
      plan.showSafeZones = ev.target.checked;
      syncFrameProps();
      commitPlan({ rerender: false });
    });

    // 5. Visual Effects
    const fxSec = makeSection('effects', 'Visual Effects');
    addToggle(fxSec, 'toggle-comet-tail', 'Comet Tail & Faded Past Trips', 'cometTail');
    addToggle(fxSec, 'toggle-fan-out', 'Fan Out Repeated Corridors', 'fanOutCorridors');
    addToggle(fxSec, 'toggle-shockwaves', 'Arrival Shockwaves & Landmark Bounce', 'arrivalShockwaves');
    addToggle(fxSec, 'toggle-breadcrumb', 'From → To Pill & Leg Counter', 'showRouteBreadcrumb');
    addToggle(fxSec, 'toggle-mode-legend', 'Outro Line-Style Legend', 'showModeLegend');
    addToggle(fxSec, 'toggle-replay-wave', 'Outro Sequential Replay Wave', 'outroReplayWave');
    addToggle(fxSec, 'toggle-ambient-mood', 'Golden-Hour & Night Atmosphere', 'ambientMood');

    // 6. Export Format & Local Audio
    const exportSec = makeSection('export', 'Export Format & Audio');
    const codec = getExportFormatInfo();
    const activeAr = ASPECT_RATIO_MAP[plan.aspectRatio || '9:16'] || ASPECT_RATIO_MAP['9:16'];
    exportSec.appendChild(
      el('div', {
        id: 'codec-preflight-badge',
        className: codec.isWebmOnly || !codec.supported ? 'codec-badge warn' : 'codec-badge',
      }, [
        el('strong', { text: `Browser export: ${codec.label} · ${activeAr.w}×${activeAr.h}` }),
        el('span', {
          text: !codec.supported
            ? 'MediaRecorder is unavailable in this browser. Try Chrome, Edge, or Safari.'
            : codec.isWebmOnly
              ? 'Tip: Safari/Edge export H.264 MP4 directly; WebM plays in most editors and social uploaders.'
              : 'Hardware-friendly MP4 recording ready locally on this device.',
        }),
      ])
    );

    const audioFileInput = el('input', {
      type: 'file',
      id: 'input-audio-bed',
      className: 'hidden-input',
      accept: 'audio/*',
      onChange: () => {
        const file = audioFileInput.files?.[0];
        audioFileInput.value = '';
        if (!file) return;
        if (file.size > 25_000_000) {
          showToast('Audio file too large (max 25 MB).', true);
          return;
        }
        if (audioState.url) URL.revokeObjectURL(audioState.url);
        audioState = { url: URL.createObjectURL(file), name: cleanText(file.name, 60) || 'Audio track' };
        showToast(`Audio bed attached locally: ${audioState.name}`);
        renderSidebar();
      },
    });
    const audioRow = el('div', { className: 'audio-row' }, [
      el('button', {
        type: 'button',
        id: 'btn-attach-audio',
        className: 'btn btn-subtle',
        text: audioState.url ? 'Change Audio' : 'Attach Audio',
        onClick: () => audioFileInput.click(),
      }),
      el('span', {
        className: 'audio-name',
        text: audioState.name || 'Silent export (never uploaded)',
      }),
      audioState.url
        ? el('button', {
            type: 'button',
            id: 'btn-clear-audio',
            className: 'btn btn-danger-ghost',
            text: 'Clear',
            onClick: () => {
              if (audioState.url) URL.revokeObjectURL(audioState.url);
              audioState = { url: null, name: '' };
              renderSidebar();
            },
          })
        : null,
      audioFileInput,
    ]);
    exportSec.appendChild(audioRow);

    frag.appendChild(
      el('div', {
        className: 'privacy-note',
        text: 'Privacy-first: Your trips and optional audio stay strictly on your device in localStorage or optional URL fragment links (#plan=… / #view=…). Exported videos render locally with zero account or server storage.',
      })
    );

    return frag;
  }

  function renderSidebar() {
    sidebarScroll.replaceChildren(activeTab === 'trips' ? renderTripsTab() : renderStyleTab());
  }

  function setBackgroundInert(isInert) {
    topbar.inert = isInert;
    viewerBanner.inert = isInert;
    previewBanner.inert = isInert;
    mobileViewSwitch.inert = isInert;
    workspace.inert = isInert;
    sidebar.inert = isInert || Boolean(engine?.exporting);
  }

  function onModalKeydown(ev) {
    if (ev.key === 'Escape') {
      ev.preventDefault();
      if (showBulkModal) closeBulkModal();
      else closeSecurityModal();
      return;
    }
    if (ev.key !== 'Tab') return;
    const modalCard = modalHost.querySelector('.modal-card');
    if (!modalCard) return;
    const focusable = Array.from(
      modalCard.querySelectorAll(
        'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
      )
    );
    if (focusable.length === 0) {
      ev.preventDefault();
      return;
    }
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (ev.shiftKey) {
      if (document.activeElement === first || !modalCard.contains(document.activeElement)) {
        ev.preventDefault();
        last.focus();
      }
    } else if (document.activeElement === last || !modalCard.contains(document.activeElement)) {
      ev.preventDefault();
      first.focus();
    }
  }

  function openSecurityModal() {
    if (showSecurityModal || showBulkModal) return;
    lastFocusedBeforeModal = document.activeElement;
    showSecurityModal = true;
    setBackgroundInert(true);
    window.addEventListener('keydown', onModalKeydown);
    renderModal();
  }

  function closeSecurityModal() {
    if (!showSecurityModal) return;
    showSecurityModal = false;
    window.removeEventListener('keydown', onModalKeydown);
    setBackgroundInert(false);
    renderModal();
    if (securityBtn && securityBtn.offsetParent !== null) {
      securityBtn.focus();
    } else if (
      lastFocusedBeforeModal &&
      lastFocusedBeforeModal !== securityBtn &&
      typeof lastFocusedBeforeModal.focus === 'function' &&
      lastFocusedBeforeModal.offsetParent !== null
    ) {
      lastFocusedBeforeModal.focus();
    } else {
      moreMenuBtn.focus();
    }
    lastFocusedBeforeModal = null;
  }

  function openBulkModal() {
    if (showBulkModal || showSecurityModal) return;
    lastFocusedBeforeModal = document.activeElement;
    showBulkModal = true;
    bulkImporting = false;
    setBackgroundInert(true);
    window.addEventListener('keydown', onModalKeydown);
    renderModal();
  }

  function closeBulkModal() {
    if (!showBulkModal || bulkImporting) return;
    showBulkModal = false;
    window.removeEventListener('keydown', onModalKeydown);
    setBackgroundInert(false);
    renderModal();
    if (lastFocusedBeforeModal && typeof lastFocusedBeforeModal.focus === 'function') {
      lastFocusedBeforeModal.focus();
    }
    lastFocusedBeforeModal = null;
  }

  async function applyBulkImport(statusEl, applyBtn) {
    if (bulkImporting) return;
    let parsed;
    try {
      parsed = detectAndParseBulkInput(bulkDraftText, bulkDraftFile);
    } catch (err) {
      statusEl.className = 'status-banner error';
      statusEl.textContent = err?.message || 'Could not parse itinerary input.';
      statusEl.style.display = '';
      return;
    }

    if (plan.trips.length >= LIMITS.MAX_TRIPS) {
      statusEl.className = 'status-banner error';
      statusEl.textContent = `Maximum ${LIMITS.MAX_TRIPS} trips reached. Delete a trip first.`;
      statusEl.style.display = '';
      return;
    }

    const totalLegsExisting = plan.trips.reduce((sum, tr) => sum + Math.max(0, tr.stops.length - 1), 0);
    const maxNewStops = Math.min(LIMITS.MAX_STOPS_PER_TRIP, LIMITS.MAX_TOTAL_LEGS - totalLegsExisting + 1);
    if (maxNewStops < 2) {
      statusEl.className = 'status-banner error';
      statusEl.textContent = `Maximum ${LIMITS.MAX_TOTAL_LEGS} total legs reached across trips.`;
      statusEl.style.display = '';
      return;
    }

    const rawStops = parsed.stops.slice(0, maxNewStops);
    bulkImporting = true;
    applyBtn.disabled = true;
    const resolvedStops = [];
    let stoppedMsg = '';

    try {
      for (let i = 0; i < rawStops.length; i++) {
        const row = rawStops[i];
        let lat = row.lat;
        let lon = row.lon;
        let country = 'UN';
        if (lat === null || lon === null) {
          statusEl.className = 'status-banner';
          statusEl.textContent = `Geocoding ${i + 1}/${rawStops.length}: ${row.label}…`;
          statusEl.style.display = '';
          try {
            const hits = await searchPlaces(row.label);
            if (hits.length > 0) {
              lat = hits[0].lat;
              lon = hits[0].lon;
              country = hits[0].country || 'UN';
            }
          } catch (err) {
            const m = String(err?.message || '');
            if (/rate limit/i.test(m) || /restricted/i.test(m)) {
              stoppedMsg = m;
              break;
            }
          }
        }
        if (lat === null || lon === null) continue;
        const prev = resolvedStops[resolvedStops.length - 1];
        const autoMode = !prev
          ? 'car'
          : row.mode || (haversineKm(prev.lat, prev.lon, lat, lon) > 650 ? 'flight' : 'car');
        resolvedStops.push({
          id: genUid('s'),
          label: cleanText(row.label, LIMITS.MAX_LABEL_LEN, `Stop ${resolvedStops.length + 1}`),
          lat,
          lon,
          country,
          monument: '',
          mode: autoMode,
          routePts: null,
          distanceKm: null,
        });
      }

      if (resolvedStops.length < 2) {
        statusEl.className = 'status-banner error';
        statusEl.textContent = stoppedMsg || 'Need at least 2 resolvable stops with valid coordinates.';
        statusEl.style.display = '';
        return;
      }

      const monthIdx = rawStops.find((r) => typeof r.monthIdx === 'number')?.monthIdx ?? (plan.trips.length % 12);
      const id = genUid('trip');
      const tripColor = TRIP_PALETTE[plan.trips.length % TRIP_PALETTE.length];
      plan.trips.push({
        id,
        name: parsed.format.toUpperCase() === 'TEXT' ? `IMPORTED ${plan.trips.length + 1}` : `${parsed.format.toUpperCase()} TRACK`,
        monthIdx,
        color: tripColor,
        lineStyle: '',
        stops: resolvedStops,
      });
      expandedTripId = id;
      bulkImporting = false;
      bulkDraftText = '';
      bulkDraftFile = '';
      closeBulkModal();
      commitPlan({ rerender: true });
      showToast(
        stoppedMsg
          ? `Imported ${resolvedStops.length} stops (paused: ${stoppedMsg})`
          : `Imported ${resolvedStops.length} stops from ${parsed.format.toUpperCase()}`,
        { undoLabel: 'Undo', onUndo: performUndo }
      );
      if (plan.useRoadRoutes) void enrichRoadRoutes({ quiet: true });
    } finally {
      bulkImporting = false;
      applyBtn.disabled = false;
    }
  }

  function renderModal() {
    modalHost.replaceChildren();
    if (showBulkModal) {
      const statusEl = el('div', {
        className: 'status-banner',
        style: { display: 'none' },
        role: 'status',
        'aria-live': 'polite',
      });
      const previewEl = el('div', {
        id: 'bulk-preview-count',
        className: 'status-banner neutral',
        text: 'Paste lines like: Paris, flight, Jul, 48.8566, 2.3522 — or load a CSV/GPX/KML file.',
      });
      const textarea = el('textarea', {
        id: 'bulk-import-textarea',
        className: 'bulk-textarea',
        placeholder: 'London, car, Jun, 51.5072, -0.1276\nParis, train, Jun, 48.8566, 2.3522\nRome, flight, Jun, 41.9028, 12.4964',
        value: bulkDraftText,
        'aria-label': 'Bulk itinerary text',
        onInput: (ev) => {
          bulkDraftText = ev.target.value;
          try {
            const p = detectAndParseBulkInput(bulkDraftText, bulkDraftFile);
            previewEl.className = 'status-banner ok';
            previewEl.textContent = `Detected ${p.format.toUpperCase()} · ${p.stops.length} stop${p.stops.length === 1 ? '' : 's'}${p.needsGeocoding ? ' (missing coordinates will be geocoded)' : ' (ready offline)'}`;
          } catch {
            previewEl.className = 'status-banner neutral';
            previewEl.textContent = 'Enter at least 2 valid rows or upload a CSV, TXT, GPX, or KML file.';
          }
        },
      });
      const bulkFileInp = el('input', {
        type: 'file',
        id: 'bulk-import-file',
        className: 'hidden-input',
        accept: '.csv,.txt,.gpx,.kml,text/csv,text/plain,application/gpx+xml,application/vnd.google-earth.kml+xml',
        onChange: async () => {
          const f = bulkFileInp.files?.[0];
          bulkFileInp.value = '';
          if (!f) return;
          if (f.size > LIMITS.MAX_IMPORT_BYTES) {
            statusEl.className = 'status-banner error';
            statusEl.textContent = 'File exceeds 1.5 MB import limit.';
            statusEl.style.display = '';
            return;
          }
          bulkDraftFile = f.name;
          bulkDraftText = await f.text();
          textarea.value = bulkDraftText;
          textarea.dispatchEvent(new Event('input'));
        },
      });
      const applyBtn = el('button', {
        type: 'button',
        id: 'btn-bulk-apply',
        className: 'btn btn-primary',
        text: 'Import Trip',
        onClick: () => void applyBulkImport(statusEl, applyBtn),
      });
      const cancelBtn = el('button', {
        type: 'button',
        id: 'btn-bulk-cancel',
        className: 'btn btn-ghost',
        text: 'Cancel',
        onClick: closeBulkModal,
      });
      const closeBtn = el('button', {
        type: 'button',
        className: 'modal-close-btn',
        'aria-label': 'Close bulk import dialog',
        onClick: closeBulkModal,
      }, [el('span', { text: '×', 'aria-hidden': 'true' })]);

      modalHost.appendChild(
        el('div', {
          className: 'modal-backdrop',
          onClick: (ev) => {
            if (ev.target === ev.currentTarget) closeBulkModal();
          },
        }, [
          el('div', {
            className: 'modal-card',
            role: 'dialog',
            'aria-modal': 'true',
            'aria-labelledby': 'bulk-modal-title',
          }, [
            el('div', { className: 'modal-header' }, [
              el('h2', { id: 'bulk-modal-title', text: 'Bulk Import (CSV / Text / GPX / KML)' }),
              closeBtn,
            ]),
            textarea,
            previewEl,
            statusEl,
            el('div', { className: 'modal-footer' }, [
              el('button', {
                type: 'button',
                className: 'btn btn-subtle',
                text: 'Choose File',
                onClick: () => bulkFileInp.click(),
              }),
              bulkFileInp,
              cancelBtn,
              applyBtn,
            ]),
          ]),
        ])
      );
      textarea.focus();
      return;
    }

    if (!showSecurityModal) return;
    const gotItBtn = el('button', {
      type: 'button',
      id: 'btn-modal-got-it',
      className: 'btn btn-primary',
      text: 'Got it',
      onClick: closeSecurityModal,
    });
    const closeBtn = el('button', {
      type: 'button',
      className: 'modal-close-btn',
      'aria-label': 'Close privacy dialog',
      onClick: closeSecurityModal,
    }, [el('span', { text: '×', 'aria-hidden': 'true' })]);

    modalHost.appendChild(
      el('div', {
        className: 'modal-backdrop',
        onClick: (ev) => {
          if (ev.target === ev.currentTarget) {
            closeSecurityModal();
          }
        },
      }, [
        el('div', {
          className: 'modal-card',
          role: 'dialog',
          'aria-modal': 'true',
          'aria-labelledby': 'security-modal-title',
          'aria-describedby': 'security-modal-desc',
        }, [
          el('div', { className: 'modal-header' }, [
            el('h2', { id: 'security-modal-title', text: 'Privacy & Security' }),
            closeBtn,
          ]),
          el('p', {
            id: 'security-modal-desc',
            text: 'Travel Timeline 3D is built so anyone can safely create and export travel reels without handing over personal location history.',
          }),
          el('ul', {}, [
            el('li', { text: 'Local-only storage & audio: Plans stay in your browser localStorage. Attached audio and exported videos are mixed and recorded locally via MediaRecorder — never uploaded.' }),
            el('li', { text: 'Share links stay client-side: Plans are encoded (optionally deflate-raw compressed with strict bomb guards) in the URL fragment (#plan=… or read-only #view=…), which browsers never send in HTTP requests. Shared links do not auto-fetch /api/route.' }),
            el('li', { text: 'Hardened API proxies: /api/geocode (30 req/min) and /api/route (60 req/min) enforce HTTPS-only allowlisted origins, coordinate validation, timeouts, caching, and same-origin checks.' }),
            el('li', { text: 'Strict headers & XSS safety: Strict Content-Security-Policy (no unsafe-inline), HSTS, anti-framing headers, safe XML parsing (DOCTYPE/ENTITY blocked), schema caps, and text-only DOM rendering.' }),
          ]),
          el('div', { className: 'modal-footer' }, [gotItBtn]),
        ]),
      ])
    );

    gotItBtn.focus();
  }

  function initEngine() {
    if (isInitializingEngine) return;
    isInitializingEngine = true;
    loadingOverlay.setAttribute('role', 'status');
    loadingOverlay.setAttribute('aria-live', 'polite');
    loadingOverlay.style.display = '';
    loadingOverlay.replaceChildren(
      el('div', { className: 'spinner', 'aria-hidden': 'true' }),
      el('div', { text: 'Loading 3D Earth & borders…' })
    );

    engine
      .init(plan)
      .then(() => {
        isInitializingEngine = false;
        engineReady = true;
        loadingOverlay.style.display = 'none';
        if (pendingPlanSync) {
          flushPendingPlanSync();
        }
        const locked = Boolean(engine.exporting) || contextLost;
        playBtn.disabled = locked;
        restartBtn.disabled = locked;
        scrubber.disabled = locked;
        exportBtn.disabled = locked;
        coverPngBtn.disabled = locked;
        // Show a dynamic mid-action preview frame on load so it immediately pops
        if (!engine.exporting && !contextLost) {
          engine.seek(Math.min(plan.durationSec * 0.28, plan.durationSec - 3.5));
        }
        // Auto-fetch real road paths softly on initial load for ground legs (never auto-fetch for shared #plan=/#view= hashes)
        if (!loadedFromHash && !store.getState().isSharedPreview && plan.useRoadRoutes) {
          void enrichRoadRoutes({ quiet: true });
        }
      })
      .catch((err) => {
        isInitializingEngine = false;
        loadingOverlay.setAttribute('role', 'alert');
        loadingOverlay.setAttribute('aria-live', 'assertive');
        loadingOverlay.replaceChildren(
          el('div', { className: 'loading-error-title', text: 'Failed to load 3D globe textures.' }),
          el('div', { className: 'loading-error-detail', text: String(err?.message || err) }),
          el('button', {
            type: 'button',
            className: 'btn btn-subtle loading-retry-btn',
            text: 'Retry',
            onClick: initEngine,
          })
        );
      });
  }

  window.addEventListener('pagehide', (ev) => {
    clearTimeout(toastTimer);
    resetEditBurst();
    cancelRouteFetches();
    cancelAllSearches();
    if (!ev.persisted) {
      if (audioState.url) {
        URL.revokeObjectURL(audioState.url);
        audioState = { url: null, name: '' };
      }
      document.removeEventListener('click', onDocumentClick);
      window.removeEventListener('keydown', onGlobalKeydown);
      window.removeEventListener('keydown', onModalKeydown);
      engine.dispose();
    }
  });

  // Initial UI sync
  syncTabs();
  syncDraftBar();
  syncPreviewBanner();
  syncFrameProps();
  syncUndoRedoButtons();
  renderSidebar();

  const initialStorageError = store.getState().storageError;
  if (initialStorageError) {
    showStorageError(initialStorageError);
  }

  initEngine();
}
