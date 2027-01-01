import { LIMITS, STORAGE_KEY } from './constants.js';
import { validatePlan, stripRoutesForStorage } from './schema.js';

export const DRAFTS_STORAGE_KEY = 'travel_timeline_3d_drafts_v1';
export const MAX_DRAFTS = 10;
export const MAX_HISTORY = 50;

const DRAFTS_SCHEMA_VERSION = 1;
const MAX_DRAFT_NAME_LEN = LIMITS.MAX_LABEL_LEN;
const DRAFT_ID_RE = /^[a-zA-Z0-9_-]{1,48}$/;
const FORBIDDEN_IDS = new Set(['__proto__', 'constructor', 'prototype']);

function getDefaultStorage() {
  try {
    return typeof globalThis !== 'undefined' && globalThis.localStorage
      ? globalThis.localStorage
      : null;
  } catch {
    return null;
  }
}

function resolveStorage(storage) {
  return storage === undefined ? getDefaultStorage() : storage;
}

function isQuotaError(err) {
  if (!err || typeof err !== 'object') return false;
  return (
    err.name === 'QuotaExceededError' ||
    err.name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
    err.code === 22 ||
    err.code === 1014
  );
}

function formatStorageError(err, fallback) {
  if (isQuotaError(err)) {
    return 'Storage quota exceeded. Delete old drafts or export JSON to keep your changes.';
  }
  if (err && typeof err.message === 'string' && err.message.trim()) {
    return err.message.trim();
  }
  return fallback;
}

function clonePlan(plan) {
  if (typeof structuredClone === 'function') {
    return structuredClone(plan);
  }
  return JSON.parse(JSON.stringify(plan));
}

function cleanDraftName(value, fallback = 'Untitled Draft') {
  if (typeof value !== 'string') return fallback;
  const cleaned = value.replace(/[\u0000-\u001F\u007F]/g, '').trim().slice(0, MAX_DRAFT_NAME_LEN);
  return cleaned || fallback;
}

function defaultGenId(prefix = 'draft') {
  const rand = Math.random().toString(36).slice(2, 9);
  const stamp = Date.now().toString(36).slice(-4);
  return `${prefix}_${rand}${stamp}`;
}

function makeSafeDraftId(rawId, seenMap, genId = defaultGenId) {
  let candidate =
    typeof rawId === 'string' && DRAFT_ID_RE.test(rawId) && !FORBIDDEN_IDS.has(rawId)
      ? rawId
      : '';
  if (!candidate) {
    const generated = genId();
    candidate =
      typeof generated === 'string' && DRAFT_ID_RE.test(generated) && !FORBIDDEN_IDS.has(generated)
        ? generated
        : defaultGenId('draft');
  }
  if (!seenMap.has(candidate)) return candidate;

  const base = candidate.slice(0, 40);
  let n = 2;
  while (seenMap.has(`${base}_${n}`)) {
    n += 1;
  }
  return `${base}_${n}`;
}

function toDraftMeta(entry) {
  return {
    id: entry.id,
    name: entry.name,
    year: entry.plan.year,
    updatedAt: entry.updatedAt,
  };
}

function sortDraftEntries(draftsMap) {
  return Array.from(draftsMap.values()).sort((a, b) => b.updatedAt - a.updatedAt);
}

function serializeDraftStore(activeDraftId, draftsMap) {
  const ordered = sortDraftEntries(draftsMap).slice(0, MAX_DRAFTS);
  const resolvedActive =
    activeDraftId && draftsMap.has(activeDraftId)
      ? activeDraftId
      : ordered[0]?.id ?? null;

  return {
    version: DRAFTS_SCHEMA_VERSION,
    activeDraftId: resolvedActive,
    drafts: ordered.map((entry) => ({
      id: entry.id,
      name: entry.name,
      updatedAt: entry.updatedAt,
      plan: stripRoutesForStorage(entry.plan),
    })),
  };
}

export function safeReadJSON(storage, key) {
  const target = resolveStorage(storage);
  if (!target || typeof target.getItem !== 'function') {
    return { ok: false, value: null, error: 'Storage is unavailable.' };
  }
  try {
    const raw = target.getItem(key);
    if (raw === null || raw === undefined) {
      return { ok: true, value: null, error: null };
    }
    return { ok: true, value: JSON.parse(raw), error: null };
  } catch (err) {
    return {
      ok: false,
      value: null,
      error: formatStorageError(err, 'Failed to read saved data.'),
    };
  }
}

export function safeWriteJSON(storage, key, value) {
  const target = resolveStorage(storage);
  if (!target || typeof target.setItem !== 'function') {
    return { ok: false, error: 'Storage is unavailable.' };
  }
  try {
    target.setItem(key, JSON.stringify(value));
    return { ok: true, error: null };
  } catch (err) {
    return {
      ok: false,
      error: formatStorageError(err, 'Failed to save data.'),
    };
  }
}

function parseDraftEnvelope(raw, now, genId) {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.drafts)) {
    return null;
  }
  if (typeof raw.version === 'number' && raw.version > DRAFTS_SCHEMA_VERSION) {
    return null;
  }

  const draftsMap = new Map();
  let preferredActiveId =
    typeof raw.activeDraftId === 'string' &&
    DRAFT_ID_RE.test(raw.activeDraftId) &&
    !FORBIDDEN_IDS.has(raw.activeDraftId)
      ? raw.activeDraftId
      : null;

  for (const item of raw.drafts) {
    if (!item || typeof item !== 'object') continue;
    let plan;
    try {
      plan = validatePlan(item.plan);
    } catch {
      continue;
    }
    const id = makeSafeDraftId(item.id, draftsMap, genId);
    const updatedAt =
      typeof item.updatedAt === 'number' && Number.isFinite(item.updatedAt) && item.updatedAt >= 0
        ? item.updatedAt
        : now();
    const name = cleanDraftName(item.name, plan.title);
    draftsMap.set(id, { id, name, updatedAt, plan });
  }

  if (draftsMap.size === 0) return null;

  const sorted = sortDraftEntries(draftsMap).slice(0, MAX_DRAFTS);
  const cappedMap = new Map();
  for (const entry of sorted) {
    cappedMap.set(entry.id, entry);
  }
  const activeDraftId =
    preferredActiveId && cappedMap.has(preferredActiveId)
      ? preferredActiveId
      : sorted[0].id;

  return { activeDraftId, draftsMap: cappedMap };
}

export function loadDraftStore(
  storage,
  { now = () => Date.now(), genId = defaultGenId, persistMigration = true } = {},
) {
  const target = resolveStorage(storage);
  let storageError = null;

  const draftsRes = safeReadJSON(target, DRAFTS_STORAGE_KEY);
  if (!draftsRes.ok) {
    storageError = draftsRes.error;
  } else if (draftsRes.value !== null) {
    const parsed = parseDraftEnvelope(draftsRes.value, now, genId);
    if (parsed) {
      return {
        ok: true,
        activeDraftId: parsed.activeDraftId,
        drafts: sortDraftEntries(parsed.draftsMap),
        migrated: false,
        storageError: null,
      };
    }
    storageError = 'Saved drafts data was invalid.';
  }

  // Fallback / lossless migration from legacy single-plan storage key
  const legacyRes = safeReadJSON(target, STORAGE_KEY);
  if (!legacyRes.ok) {
    return {
      ok: false,
      activeDraftId: null,
      drafts: [],
      migrated: false,
      storageError: storageError || legacyRes.error,
    };
  }

  if (legacyRes.value !== null) {
    try {
      const plan = validatePlan(legacyRes.value);
      const draftsMap = new Map();
      const id = makeSafeDraftId(null, draftsMap, genId);
      const entry = {
        id,
        name: cleanDraftName(plan.title, `My ${plan.year}`),
        updatedAt: now(),
        plan,
      };
      draftsMap.set(id, entry);

      let migrationWriteError = null;
      if (persistMigration) {
        const writeRes = safeWriteJSON(
          target,
          DRAFTS_STORAGE_KEY,
          serializeDraftStore(id, draftsMap),
        );
        if (!writeRes.ok) migrationWriteError = writeRes.error;
      }

      return {
        ok: true,
        activeDraftId: id,
        drafts: [entry],
        migrated: true,
        storageError: migrationWriteError,
      };
    } catch (err) {
      return {
        ok: false,
        activeDraftId: null,
        drafts: [],
        migrated: false,
        storageError:
          storageError ||
          (err && typeof err.message === 'string' ? err.message : 'Legacy plan data was invalid.'),
      };
    }
  }

  return {
    ok: !storageError,
    activeDraftId: null,
    drafts: [],
    migrated: false,
    storageError,
  };
}

export function createStore({
  initialPlan,
  isSharedPreview = false,
  storage,
  now = () => Date.now(),
  genId = defaultGenId,
} = {}) {
  const storageAdapter = resolveStorage(storage);
  const loaded = loadDraftStore(storageAdapter, {
    now,
    genId,
    // Never write to localStorage when opening a shared preview link
    persistMigration: !isSharedPreview,
  });

  const draftsMap = new Map();
  for (const entry of loaded.drafts) {
    draftsMap.set(entry.id, {
      id: entry.id,
      name: entry.name,
      updatedAt: entry.updatedAt,
      plan: clonePlan(entry.plan),
    });
  }

  let activeDraftId = loaded.activeDraftId;
  let sharedPreview = Boolean(isSharedPreview);
  let storageError = loaded.storageError;
  let dirty = false;
  let currentPlan = null;
  let past = [];
  let future = [];

  if (sharedPreview) {
    if (!initialPlan) {
      throw new Error('initialPlan is required when creating a store in shared preview mode.');
    }
    currentPlan = clonePlan(validatePlan(initialPlan));
  } else if (draftsMap.size > 0 && activeDraftId && draftsMap.has(activeDraftId)) {
    currentPlan = clonePlan(draftsMap.get(activeDraftId).plan);
  } else {
    if (!initialPlan) {
      throw new Error('initialPlan is required when no saved drafts exist.');
    }
    const validated = validatePlan(initialPlan);
    const id = makeSafeDraftId(null, draftsMap, genId);
    const entry = {
      id,
      name: cleanDraftName(validated.title, `My ${validated.year}`),
      updatedAt: now(),
      plan: clonePlan(validated),
    };
    draftsMap.set(id, entry);
    activeDraftId = id;
    currentPlan = clonePlan(validated);
  }

  function resetHistory() {
    past = [];
    future = [];
  }

  function pushPast(snapshot) {
    past.push(clonePlan(snapshot));
    if (past.length > MAX_HISTORY) {
      past.splice(0, past.length - MAX_HISTORY);
    }
  }

  function persistDrafts() {
    const res = safeWriteJSON(
      storageAdapter,
      DRAFTS_STORAGE_KEY,
      serializeDraftStore(activeDraftId, draftsMap),
    );
    if (res.ok) {
      storageError = null;
      dirty = false;
    } else {
      storageError = res.error;
      dirty = true;
    }
    return res;
  }

  function getDrafts() {
    return sortDraftEntries(draftsMap).map(toDraftMeta);
  }

  function getState() {
    return {
      plan: clonePlan(currentPlan),
      drafts: getDrafts(),
      activeDraftId,
      isSharedPreview: sharedPreview,
      dirty,
      canUndo: past.length > 0,
      canRedo: future.length > 0,
      storageError,
    };
  }

  function setPlan(nextPlan, { recordHistory = true, persist = true, validate = false } = {}) {
    let resolved = nextPlan;
    if (validate) {
      try {
        resolved = validatePlan(nextPlan);
      } catch (err) {
        return {
          ok: false,
          error: err && typeof err.message === 'string' ? err.message : 'Invalid plan.',
        };
      }
    }

    if (recordHistory) {
      pushPast(currentPlan);
      future = [];
    }

    currentPlan = clonePlan(resolved);

    // CRITICAL: Shared previews are isolated and must never overwrite saved drafts.
    if (sharedPreview) {
      dirty = true;
      return { ok: true, error: null };
    }

    if (activeDraftId && draftsMap.has(activeDraftId)) {
      const existing = draftsMap.get(activeDraftId);
      draftsMap.set(activeDraftId, {
        ...existing,
        updatedAt: now(),
        plan: clonePlan(currentPlan),
      });
    }

    if (persist) {
      return persistDrafts();
    }

    dirty = true;
    return { ok: true, error: null };
  }

  function undo() {
    if (past.length === 0) {
      return { ok: false, error: 'Nothing to undo.' };
    }
    future.push(clonePlan(currentPlan));
    if (future.length > MAX_HISTORY) {
      future.splice(0, future.length - MAX_HISTORY);
    }
    currentPlan = past.pop();

    if (sharedPreview) {
      dirty = true;
      return { ok: true, error: null };
    }

    if (activeDraftId && draftsMap.has(activeDraftId)) {
      const existing = draftsMap.get(activeDraftId);
      draftsMap.set(activeDraftId, {
        ...existing,
        updatedAt: now(),
        plan: clonePlan(currentPlan),
      });
    }

    return persistDrafts();
  }

  function redo() {
    if (future.length === 0) {
      return { ok: false, error: 'Nothing to redo.' };
    }
    pushPast(currentPlan);
    currentPlan = future.pop();

    if (sharedPreview) {
      dirty = true;
      return { ok: true, error: null };
    }

    if (activeDraftId && draftsMap.has(activeDraftId)) {
      const existing = draftsMap.get(activeDraftId);
      draftsMap.set(activeDraftId, {
        ...existing,
        updatedAt: now(),
        plan: clonePlan(currentPlan),
      });
    }

    return persistDrafts();
  }

  function createDraft(plan, name) {
    if (draftsMap.size >= MAX_DRAFTS) {
      return {
        ok: false,
        draftId: null,
        error: `Maximum of ${MAX_DRAFTS} drafts reached. Delete a draft first.`,
      };
    }

    let validated;
    try {
      validated = validatePlan(plan);
    } catch (err) {
      return {
        ok: false,
        draftId: null,
        error: err && typeof err.message === 'string' ? err.message : 'Invalid plan.',
      };
    }

    const id = makeSafeDraftId(null, draftsMap, genId);
    const entry = {
      id,
      name: cleanDraftName(name, validated.title),
      updatedAt: now(),
      plan: clonePlan(validated),
    };

    const prevActiveId = activeDraftId;
    const prevPlan = currentPlan;
    const prevShared = sharedPreview;
    const prevPast = past;
    const prevFuture = future;

    draftsMap.set(id, entry);
    activeDraftId = id;
    currentPlan = clonePlan(validated);
    sharedPreview = false;
    resetHistory();

    const res = persistDrafts();
    if (!res.ok) {
      draftsMap.delete(id);
      activeDraftId = prevActiveId;
      currentPlan = prevPlan;
      sharedPreview = prevShared;
      past = prevPast;
      future = prevFuture;
      return { ok: false, draftId: null, error: res.error };
    }

    return { ok: true, draftId: id, error: null };
  }

  function switchDraft(draftId) {
    const target = draftsMap.get(draftId);
    if (!target) {
      return { ok: false, error: 'Draft not found.' };
    }

    activeDraftId = target.id;
    currentPlan = clonePlan(target.plan);
    sharedPreview = false;
    resetHistory();

    const res = persistDrafts();
    if (!res.ok) {
      // Still allow switching in memory when storage is read-only/unavailable
      // while surfacing the storageError on state.
      return { ok: false, error: res.error };
    }
    return { ok: true, error: null };
  }

  function renameDraft(draftId, name) {
    const target = draftsMap.get(draftId);
    if (!target) {
      return { ok: false, error: 'Draft not found.' };
    }
    const cleaned =
      typeof name === 'string'
        ? name.replace(/[\u0000-\u001F\u007F]/g, '').trim().slice(0, MAX_DRAFT_NAME_LEN)
        : '';
    if (!cleaned) {
      return { ok: false, error: 'Draft name cannot be empty.' };
    }

    const prevEntry = target;
    draftsMap.set(draftId, {
      ...target,
      name: cleaned,
      updatedAt: now(),
    });

    const res = persistDrafts();
    if (!res.ok) {
      draftsMap.set(draftId, prevEntry);
      return { ok: false, error: res.error };
    }

    return { ok: true, error: null };
  }

  function duplicateDraft(draftId) {
    const target = draftsMap.get(draftId);
    if (!target) {
      return { ok: false, draftId: null, error: 'Draft not found.' };
    }
    const baseName = `${target.name} (Copy)`;
    return createDraft(target.plan, baseName);
  }

  function deleteDraft(draftId) {
    const target = draftsMap.get(draftId);
    if (!target) {
      return { ok: false, error: 'Draft not found.' };
    }
    if (draftsMap.size <= 1) {
      return { ok: false, error: 'Cannot delete the last remaining draft.' };
    }

    const prevActiveId = activeDraftId;
    const prevPlan = currentPlan;
    const prevPast = past;
    const prevFuture = future;

    draftsMap.delete(draftId);

    if (activeDraftId === draftId) {
      const next = sortDraftEntries(draftsMap)[0];
      activeDraftId = next.id;
      if (!sharedPreview) {
        currentPlan = clonePlan(next.plan);
        resetHistory();
      }
    }

    const res = persistDrafts();
    if (!res.ok) {
      draftsMap.set(draftId, target);
      activeDraftId = prevActiveId;
      currentPlan = prevPlan;
      past = prevPast;
      future = prevFuture;
      return { ok: false, error: res.error };
    }

    return { ok: true, error: null };
  }

  function saveSharedAsDraft(name) {
    if (!sharedPreview) {
      return { ok: false, draftId: null, error: 'Not in shared preview mode.' };
    }
    return createDraft(currentPlan, name || currentPlan.title);
  }

  function exitSharedPreview() {
    if (!sharedPreview) {
      return { ok: true, error: null };
    }
    const fallback =
      (activeDraftId && draftsMap.has(activeDraftId) ? draftsMap.get(activeDraftId) : null) ||
      sortDraftEntries(draftsMap)[0] ||
      null;
    if (!fallback) {
      return { ok: false, error: 'No saved draft available.' };
    }

    activeDraftId = fallback.id;
    currentPlan = clonePlan(fallback.plan);
    sharedPreview = false;
    resetHistory();
    dirty = false;
    return { ok: true, error: null };
  }

  return {
    getState,
    getDrafts,
    setPlan,
    undo,
    redo,
    createDraft,
    switchDraft,
    renameDraft,
    duplicateDraft,
    deleteDraft,
    saveSharedAsDraft,
    exitSharedPreview,
  };
}
