import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { LIMITS, STORAGE_KEY } from '../src/core/constants.js';
import { clonePreset } from '../src/core/presets.js';
import {
  DRAFTS_STORAGE_KEY,
  MAX_DRAFTS,
  MAX_HISTORY,
  createStore,
  loadDraftStore,
  safeReadJSON,
  safeWriteJSON,
} from '../src/core/store.js';

function createMemoryStorage(initialEntries = {}, options = {}) {
  const map = new Map(Object.entries(initialEntries));
  let setItemCalls = 0;
  let getItemCalls = 0;
  let throwOnSet = options.throwOnSet || null;
  let throwOnGet = options.throwOnGet || null;

  return {
    getItem(key) {
      getItemCalls += 1;
      if (throwOnGet) {
        const err = typeof throwOnGet === 'function' ? throwOnGet(key, getItemCalls) : throwOnGet;
        if (err) throw err;
      }
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, value) {
      setItemCalls += 1;
      if (throwOnSet) {
        const err = typeof throwOnSet === 'function' ? throwOnSet(key, value, setItemCalls) : throwOnSet;
        if (err) throw err;
      }
      map.set(key, String(value));
    },
    removeItem(key) {
      map.delete(key);
    },
    get setItemCalls() {
      return setItemCalls;
    },
    get getItemCalls() {
      return getItemCalls;
    },
    resetCounts() {
      setItemCalls = 0;
      getItemCalls = 0;
    },
    setThrowOnSet(errOrFn) {
      throwOnSet = errOrFn;
    },
    setThrowOnGet(errOrFn) {
      throwOnGet = errOrFn;
    },
    rawGet(key) {
      return map.has(key) ? map.get(key) : null;
    },
    rawSet(key, value) {
      map.set(key, String(value));
    },
    has(key) {
      return map.has(key);
    },
  };
}

function makeQuotaError(name = 'QuotaExceededError') {
  const err = new Error('Storage quota exceeded');
  err.name = name;
  return err;
}

function makeClock(start = 1_700_000_000_000) {
  let t = start;
  return () => {
    t += 1000;
    return t;
  };
}

function makeIdGen(prefix = 'id') {
  let n = 0;
  return () => {
    n += 1;
    return `${prefix}_${n}`;
  };
}

function makePlanWithRoutes(title = 'Route Plan') {
  const plan = clonePreset('starter');
  plan.title = title;
  plan.trips[0].stops[1].routePts = [
    [-74.006, 40.7128],
    [-72.9279, 41.3083],
    [-71.0589, 42.3601],
  ];
  plan.trips[0].stops[1].distanceKm = 346.5;
  return plan;
}

function hasAnyRoutePts(plan) {
  return plan.trips.some((trip) =>
    trip.stops.some((stop) => Object.prototype.hasOwnProperty.call(stop, 'routePts') && stop.routePts != null),
  );
}

describe('store: safe storage helpers', () => {
  it('safeReadJSON returns unavailable error for null or missing storage', () => {
    const nullRes = safeReadJSON(null, 'k');
    assert.equal(nullRes.ok, false);
    assert.equal(nullRes.value, null);
    assert.match(nullRes.error, /unavailable/i);

    const badRes = safeReadJSON({}, 'k');
    assert.equal(badRes.ok, false);
    assert.equal(badRes.value, null);
    assert.match(badRes.error, /unavailable/i);
  });

  it('safeReadJSON returns null value for missing keys and parses valid JSON', () => {
    const storage = createMemoryStorage({ good: JSON.stringify({ a: 1 }) });

    const missing = safeReadJSON(storage, 'missing');
    assert.deepEqual(missing, { ok: true, value: null, error: null });

    const good = safeReadJSON(storage, 'good');
    assert.deepEqual(good, { ok: true, value: { a: 1 }, error: null });
  });

  it('safeReadJSON handles corrupt JSON and getItem exceptions', () => {
    const storage = createMemoryStorage({ broken: '{not valid json' });
    const corrupt = safeReadJSON(storage, 'broken');
    assert.equal(corrupt.ok, false);
    assert.equal(corrupt.value, null);
    assert.ok(corrupt.error);

    storage.setThrowOnGet(() => new Error('SecurityError denied'));
    const denied = safeReadJSON(storage, 'broken');
    assert.equal(denied.ok, false);
    assert.equal(denied.value, null);
    assert.equal(denied.error, 'SecurityError denied');
  });

  it('safeWriteJSON returns unavailable error for null or invalid storage', () => {
    const nullRes = safeWriteJSON(null, 'k', { a: 1 });
    assert.equal(nullRes.ok, false);
    assert.match(nullRes.error, /unavailable/i);

    const badRes = safeWriteJSON({ getItem: () => null }, 'k', { a: 1 });
    assert.equal(badRes.ok, false);
    assert.match(badRes.error, /unavailable/i);
  });

  it('safeWriteJSON persists valid JSON and formats QuotaExceededError variants', () => {
    const storage = createMemoryStorage();
    const okRes = safeWriteJSON(storage, 'item', { hello: 'world' });
    assert.deepEqual(okRes, { ok: true, error: null });
    assert.deepEqual(JSON.parse(storage.rawGet('item')), { hello: 'world' });

    storage.setThrowOnSet(() => makeQuotaError('QuotaExceededError'));
    const q1 = safeWriteJSON(storage, 'item', { hello: 'again' });
    assert.equal(q1.ok, false);
    assert.match(q1.error, /quota exceeded/i);

    storage.setThrowOnSet(() => makeQuotaError('NS_ERROR_DOM_QUOTA_REACHED'));
    const q2 = safeWriteJSON(storage, 'item', { hello: 'again' });
    assert.equal(q2.ok, false);
    assert.match(q2.error, /quota exceeded/i);

    storage.setThrowOnSet(() => Object.assign(new Error('full'), { code: 22 }));
    const q3 = safeWriteJSON(storage, 'item', { hello: 'again' });
    assert.equal(q3.ok, false);
    assert.match(q3.error, /quota exceeded/i);

    storage.setThrowOnSet(() => Object.assign(new Error('full'), { code: 1014 }));
    const q4 = safeWriteJSON(storage, 'item', { hello: 'again' });
    assert.equal(q4.ok, false);
    assert.match(q4.error, /quota exceeded/i);
  });
});

describe('store: legacy migration and recovery', () => {
  it('migrates STORAGE_KEY to DRAFTS_STORAGE_KEY while preserving legacy key and stripping routePts', () => {
    const legacyPlan = makePlanWithRoutes('Legacy 2026');
    const legacyRaw = JSON.stringify(legacyPlan);
    const storage = createMemoryStorage({ [STORAGE_KEY]: legacyRaw });

    const loaded = loadDraftStore(storage, {
      now: makeClock(),
      genId: makeIdGen('mig'),
      persistMigration: true,
    });

    assert.equal(loaded.ok, true);
    assert.equal(loaded.migrated, true);
    assert.equal(loaded.storageError, null);
    assert.equal(loaded.drafts.length, 1);
    assert.equal(loaded.activeDraftId, 'mig_1');
    assert.equal(loaded.drafts[0].name, 'Legacy 2026');
    assert.equal(hasAnyRoutePts(loaded.drafts[0].plan), true);

    // Legacy key must be preserved verbatim
    assert.equal(storage.rawGet(STORAGE_KEY), legacyRaw);

    // New drafts key must contain stripped routePts
    const envelope = JSON.parse(storage.rawGet(DRAFTS_STORAGE_KEY));
    assert.equal(envelope.version, 1);
    assert.equal(envelope.activeDraftId, 'mig_1');
    assert.equal(envelope.drafts.length, 1);
    assert.equal(hasAnyRoutePts(envelope.drafts[0].plan), false);
    assert.equal(envelope.drafts[0].plan.trips[0].stops[1].distanceKm, 346.5);
  });

  it('recovers from corrupt DRAFTS_STORAGE_KEY via legacy STORAGE_KEY', () => {
    const legacyPlan = clonePreset('starter');
    legacyPlan.title = 'Recovered Plan';
    const legacyRaw = JSON.stringify(legacyPlan);

    const cases = [
      '{corrupt-json',
      JSON.stringify({ version: 1, drafts: 'not-an-array' }),
      JSON.stringify({ version: 99, activeDraftId: 'a', drafts: [{ id: 'a', name: 'Future', updatedAt: 1, plan: legacyPlan }] }),
      JSON.stringify({ version: 1, activeDraftId: 'a', drafts: [{ id: 'a', name: 'Invalid', updatedAt: 1, plan: { trips: [] } }] }),
    ];

    for (const badEnvelope of cases) {
      const storage = createMemoryStorage({
        [DRAFTS_STORAGE_KEY]: badEnvelope,
        [STORAGE_KEY]: legacyRaw,
      });

      const loaded = loadDraftStore(storage, { now: makeClock(), genId: makeIdGen('rec') });
      assert.equal(loaded.ok, true);
      assert.equal(loaded.migrated, true);
      assert.equal(loaded.storageError, null);
      assert.equal(loaded.drafts.length, 1);
      assert.equal(loaded.drafts[0].plan.title, 'Recovered Plan');
      assert.equal(storage.rawGet(STORAGE_KEY), legacyRaw);

      const healed = JSON.parse(storage.rawGet(DRAFTS_STORAGE_KEY));
      assert.equal(healed.drafts.length, 1);
      assert.equal(healed.drafts[0].name, 'Recovered Plan');
    }
  });

  it('surfaces migration write errors while still returning the migrated plan', () => {
    const storage = createMemoryStorage({
      [STORAGE_KEY]: JSON.stringify(clonePreset('starter')),
    });
    storage.setThrowOnSet(() => makeQuotaError());

    const loaded = loadDraftStore(storage, { now: makeClock(), genId: makeIdGen('qmig') });
    assert.equal(loaded.ok, true);
    assert.equal(loaded.migrated, true);
    assert.equal(loaded.drafts.length, 1);
    assert.match(loaded.storageError, /quota exceeded/i);
  });

  it('does not persist migration when persistMigration is false', () => {
    const storage = createMemoryStorage({
      [STORAGE_KEY]: JSON.stringify(clonePreset('starter')),
    });

    const loaded = loadDraftStore(storage, {
      now: makeClock(),
      genId: makeIdGen('ro'),
      persistMigration: false,
    });
    assert.equal(loaded.ok, true);
    assert.equal(loaded.migrated, true);
    assert.equal(storage.setItemCalls, 0);
    assert.equal(storage.has(DRAFTS_STORAGE_KEY), false);
  });

  it('reports error when DRAFTS_STORAGE_KEY is corrupt and no valid legacy key exists', () => {
    const storage = createMemoryStorage({ [DRAFTS_STORAGE_KEY]: '{broken' });
    const loaded = loadDraftStore(storage);
    assert.equal(loaded.ok, false);
    assert.deepEqual(loaded.drafts, []);
    assert.ok(loaded.storageError);

    const bothBad = createMemoryStorage({
      [DRAFTS_STORAGE_KEY]: '{broken',
      [STORAGE_KEY]: '{also-broken',
    });
    const loadedBoth = loadDraftStore(bothBad);
    assert.equal(loadedBoth.ok, false);
    assert.deepEqual(loadedBoth.drafts, []);
    assert.ok(loadedBoth.storageError);
  });
});

describe('store: draft ID sanitization', () => {
  it('sanitizes prototype-polluting draft IDs and activeDraftId', () => {
    const planA = clonePreset('starter');
    planA.title = 'Proto';
    const planB = clonePreset('starter');
    planB.title = 'Ctor';
    const planC = clonePreset('starter');
    planC.title = 'Prototype';
    const planD = clonePreset('starter');
    planD.title = 'BadChars';

    const envelope = {
      version: 1,
      activeDraftId: '__proto__',
      drafts: [
        { id: '__proto__', name: 'One', updatedAt: 4000, plan: planA },
        { id: 'constructor', name: 'Two', updatedAt: 3000, plan: planB },
        { id: 'prototype', name: 'Three', updatedAt: 2000, plan: planC },
        { id: 'bad/id with spaces', name: 'Four', updatedAt: 1000, plan: planD },
      ],
    };

    const storage = createMemoryStorage({
      [DRAFTS_STORAGE_KEY]: JSON.stringify(envelope),
    });

    const loaded = loadDraftStore(storage, { now: makeClock(), genId: makeIdGen('safe') });
    assert.equal(loaded.ok, true);
    assert.equal(loaded.drafts.length, 4);

    const forbidden = new Set(['__proto__', 'constructor', 'prototype']);
    for (const entry of loaded.drafts) {
      assert.equal(forbidden.has(entry.id), false, `unsafe id leaked: ${entry.id}`);
      assert.match(entry.id, /^[a-zA-Z0-9_-]{1,48}$/);
    }
    assert.equal(forbidden.has(loaded.activeDraftId), false);
    assert.equal(loaded.activeDraftId, loaded.drafts[0].id);

    // Ensure Object.prototype was never mutated
    assert.equal(({}).polluted, undefined);
    assert.equal(({}).constructor, Object);
    assert.equal(Object.getPrototypeOf({}), Object.prototype);
  });

  it('replaces forbidden IDs returned by a custom genId and deduplicates colliding IDs', () => {
    const plan = clonePreset('starter');
    const envelope = {
      version: 1,
      activeDraftId: 'dup',
      drafts: [
        { id: '__proto__', name: 'FromBadGen', updatedAt: 3000, plan },
        { id: 'dup', name: 'Dup 1', updatedAt: 2000, plan },
        { id: 'dup', name: 'Dup 2', updatedAt: 1000, plan },
      ],
    };

    const storage = createMemoryStorage({
      [DRAFTS_STORAGE_KEY]: JSON.stringify(envelope),
    });

    const badSeq = ['__proto__', 'constructor', 'prototype'];
    let i = 0;
    const loaded = loadDraftStore(storage, {
      genId: () => badSeq[i++ % badSeq.length],
    });

    const ids = loaded.drafts.map((d) => d.id);
    assert.equal(new Set(ids).size, 3);
    for (const id of ids) {
      assert.equal(['__proto__', 'constructor', 'prototype'].includes(id), false);
    }
    assert.ok(ids.includes('dup'));
    assert.ok(ids.includes('dup_2'));
  });
});

describe('store: shared preview isolation', () => {
  it('never writes to storage or mutates saved drafts during preview load, setPlan, undo, redo, or exit', () => {
    const savedPlan = clonePreset('starter');
    savedPlan.title = 'Saved Draft';
    const initialEnvelope = JSON.stringify({
      version: 1,
      activeDraftId: 'saved_1',
      drafts: [{ id: 'saved_1', name: 'Saved Draft', updatedAt: 1000, plan: savedPlan }],
    });
    const storage = createMemoryStorage({ [DRAFTS_STORAGE_KEY]: initialEnvelope });

    const sharedPlan = clonePreset('europe-japan');
    sharedPlan.title = 'Shared Link';

    const store = createStore({
      initialPlan: sharedPlan,
      isSharedPreview: true,
      storage,
      now: makeClock(),
      genId: makeIdGen('p'),
    });

    assert.equal(store.getState().isSharedPreview, true);
    assert.equal(store.getState().plan.title, 'Shared Link');
    assert.equal(storage.setItemCalls, 0);

    const edit1 = clonePreset('europe-japan');
    edit1.title = 'Shared Edit 1';
    const setRes1 = store.setPlan(edit1);
    assert.deepEqual(setRes1, { ok: true, error: null });
    assert.equal(store.getState().dirty, true);
    assert.equal(store.getState().canUndo, true);
    assert.equal(storage.setItemCalls, 0);

    const undoRes = store.undo();
    assert.deepEqual(undoRes, { ok: true, error: null });
    assert.equal(store.getState().plan.title, 'Shared Link');
    assert.equal(store.getState().canRedo, true);
    assert.equal(storage.setItemCalls, 0);

    const redoRes = store.redo();
    assert.deepEqual(redoRes, { ok: true, error: null });
    assert.equal(store.getState().plan.title, 'Shared Edit 1');
    assert.equal(storage.setItemCalls, 0);

    // Saved draft metadata and raw storage remain completely untouched
    const drafts = store.getDrafts();
    assert.equal(drafts.length, 1);
    assert.equal(drafts[0].id, 'saved_1');
    assert.equal(drafts[0].name, 'Saved Draft');
    assert.equal(storage.rawGet(DRAFTS_STORAGE_KEY), initialEnvelope);

    const exitRes = store.exitSharedPreview();
    assert.deepEqual(exitRes, { ok: true, error: null });
    const afterExit = store.getState();
    assert.equal(afterExit.isSharedPreview, false);
    assert.equal(afterExit.activeDraftId, 'saved_1');
    assert.equal(afterExit.plan.title, 'Saved Draft');
    assert.equal(afterExit.dirty, false);
    assert.equal(afterExit.canUndo, false);
    assert.equal(afterExit.canRedo, false);
    assert.equal(storage.setItemCalls, 0);
  });

  it('does not trigger migration write when opening a shared preview with only a legacy key', () => {
    const legacyPlan = clonePreset('starter');
    legacyPlan.title = 'Legacy Saved';
    const storage = createMemoryStorage({ [STORAGE_KEY]: JSON.stringify(legacyPlan) });

    const sharedPlan = clonePreset('india-highlights');
    const store = createStore({
      initialPlan: sharedPlan,
      isSharedPreview: true,
      storage,
      now: makeClock(),
      genId: makeIdGen('sp'),
    });

    assert.equal(storage.setItemCalls, 0);
    assert.equal(storage.has(DRAFTS_STORAGE_KEY), false);
    assert.equal(store.getState().isSharedPreview, true);
    assert.equal(store.getState().plan.title, 'Incredible India');

    const exitRes = store.exitSharedPreview();
    assert.deepEqual(exitRes, { ok: true, error: null });
    assert.equal(store.getState().plan.title, 'Legacy Saved');
    assert.equal(storage.setItemCalls, 0);
  });

  it('saveSharedAsDraft promotes preview, clears isSharedPreview, and strips routePts on persist', () => {
    const savedPlan = clonePreset('starter');
    savedPlan.title = 'Existing';
    const storage = createMemoryStorage({
      [DRAFTS_STORAGE_KEY]: JSON.stringify({
        version: 1,
        activeDraftId: 'old_1',
        drafts: [{ id: 'old_1', name: 'Existing', updatedAt: 1000, plan: savedPlan }],
      }),
    });

    const sharedPlan = makePlanWithRoutes('Promoted Shared');
    const store = createStore({
      initialPlan: sharedPlan,
      isSharedPreview: true,
      storage,
      now: makeClock(),
      genId: makeIdGen('new'),
    });

    const edited = store.getState().plan;
    edited.title = 'Promoted Edited';
    store.setPlan(edited);

    const res = store.saveSharedAsDraft('My Copy');
    assert.equal(res.ok, true);
    assert.equal(res.draftId, 'new_1');
    assert.equal(res.error, null);

    const state = store.getState();
    assert.equal(state.isSharedPreview, false);
    assert.equal(state.activeDraftId, 'new_1');
    assert.equal(state.plan.title, 'Promoted Edited');
    assert.equal(state.dirty, false);
    assert.equal(state.canUndo, false);
    assert.equal(state.canRedo, false);
    assert.equal(state.drafts.length, 2);
    assert.equal(state.drafts[0].name, 'My Copy');

    const persisted = JSON.parse(storage.rawGet(DRAFTS_STORAGE_KEY));
    const savedEntry = persisted.drafts.find((d) => d.id === 'new_1');
    assert.ok(savedEntry);
    assert.equal(hasAnyRoutePts(savedEntry.plan), false);
  });

  it('saveSharedAsDraft returns error when not in shared preview mode', () => {
    const storage = createMemoryStorage();
    const store = createStore({ initialPlan: clonePreset('starter'), storage });
    const res = store.saveSharedAsDraft('Should Fail');
    assert.equal(res.ok, false);
    assert.equal(res.draftId, null);
    assert.match(res.error, /not in shared preview/i);
  });

  it('saveSharedAsDraft enforces MAX_DRAFTS limit', () => {
    const basePlan = clonePreset('starter');
    const drafts = [];
    for (let i = 0; i < MAX_DRAFTS; i++) {
      drafts.push({ id: `d_${i}`, name: `Draft ${i}`, updatedAt: 1000 + i, plan: basePlan });
    }
    const storage = createMemoryStorage({
      [DRAFTS_STORAGE_KEY]: JSON.stringify({
        version: 1,
        activeDraftId: 'd_0',
        drafts,
      }),
    });

    const shared = clonePreset('india-highlights');
    const store = createStore({
      initialPlan: shared,
      isSharedPreview: true,
      storage,
      now: makeClock(),
      genId: makeIdGen('over'),
    });

    const res = store.saveSharedAsDraft('Eleventh');
    assert.equal(res.ok, false);
    assert.equal(res.draftId, null);
    assert.match(res.error, new RegExp(`maximum of ${MAX_DRAFTS}`, 'i'));
    assert.equal(store.getState().isSharedPreview, true);
    assert.equal(store.getDrafts().length, MAX_DRAFTS);
    assert.equal(storage.setItemCalls, 0);
  });

  it('saveSharedAsDraft rolls back cleanly on QuotaExceededError', () => {
    const savedPlan = clonePreset('starter');
    savedPlan.title = 'Original Draft';
    const initialEnvelope = JSON.stringify({
      version: 1,
      activeDraftId: 'orig_1',
      drafts: [{ id: 'orig_1', name: 'Original Draft', updatedAt: 1000, plan: savedPlan }],
    });
    const storage = createMemoryStorage({ [DRAFTS_STORAGE_KEY]: initialEnvelope });

    const sharedPlan = clonePreset('europe-japan');
    sharedPlan.title = 'Shared Preview';
    const store = createStore({
      initialPlan: sharedPlan,
      isSharedPreview: true,
      storage,
      now: makeClock(),
      genId: makeIdGen('rb'),
    });

    // Build history in preview mode so we can verify rollback preserves it too
    const edited = store.getState().plan;
    edited.title = 'Shared Edited';
    store.setPlan(edited);

    storage.setThrowOnSet(() => makeQuotaError());
    const res = store.saveSharedAsDraft('Won’t Fit');
    assert.equal(res.ok, false);
    assert.equal(res.draftId, null);
    assert.match(res.error, /quota exceeded/i);

    const state = store.getState();
    assert.equal(state.isSharedPreview, true);
    assert.equal(state.activeDraftId, 'orig_1');
    assert.equal(state.plan.title, 'Shared Edited');
    assert.equal(state.canUndo, true);
    assert.equal(state.drafts.length, 1);
    assert.equal(state.dirty, true);
    assert.match(state.storageError, /quota exceeded/i);
    assert.equal(storage.rawGet(DRAFTS_STORAGE_KEY), initialEnvelope);
  });

  it('exitSharedPreview is a no-op when not in shared preview and errors when no saved drafts exist', () => {
    const storage = createMemoryStorage();
    const normalStore = createStore({ initialPlan: clonePreset('starter'), storage });
    assert.deepEqual(normalStore.exitSharedPreview(), { ok: true, error: null });

    const emptySharedStore = createStore({
      initialPlan: clonePreset('starter'),
      isSharedPreview: true,
      storage: createMemoryStorage(),
    });
    const failExit = emptySharedStore.exitSharedPreview();
    assert.equal(failExit.ok, false);
    assert.match(failExit.error, /no saved draft/i);
  });
});

describe('store: undo and redo', () => {
  it('caps undo history at MAX_HISTORY (50)', () => {
    assert.equal(MAX_HISTORY, 50);
    const storage = createMemoryStorage();
    const initial = clonePreset('starter');
    initial.title = 'Title 0';
    const store = createStore({ initialPlan: initial, storage, now: makeClock(), genId: makeIdGen('h') });

    const totalEdits = MAX_HISTORY + 10;
    for (let i = 1; i <= totalEdits; i++) {
      const next = store.getState().plan;
      next.title = `Title ${i}`;
      store.setPlan(next);
    }

    let undoCount = 0;
    while (store.getState().canUndo) {
      const res = store.undo();
      assert.equal(res.ok, true);
      undoCount += 1;
    }
    assert.equal(undoCount, MAX_HISTORY);
    assert.equal(store.getState().plan.title, `Title ${totalEdits - MAX_HISTORY}`);

    const extraUndo = store.undo();
    assert.equal(extraUndo.ok, false);
    assert.match(extraUndo.error, /nothing to undo/i);

    // Redo all the way back
    let redoCount = 0;
    while (store.getState().canRedo) {
      const res = store.redo();
      assert.equal(res.ok, true);
      redoCount += 1;
    }
    assert.equal(redoCount, MAX_HISTORY);
    assert.equal(store.getState().plan.title, `Title ${totalEdits}`);

    const extraRedo = store.redo();
    assert.equal(extraRedo.ok, false);
    assert.match(extraRedo.error, /nothing to redo/i);
  });

  it('clears redo stack on branching mutation and preserves stack when recordHistory is false', () => {
    const storage = createMemoryStorage();
    const p0 = clonePreset('starter');
    p0.title = 'v0';
    const store = createStore({ initialPlan: p0, storage, now: makeClock(), genId: makeIdGen('b') });

    const p1 = store.getState().plan;
    p1.title = 'v1';
    store.setPlan(p1);

    const p2 = store.getState().plan;
    p2.title = 'v2';
    store.setPlan(p2);

    store.undo();
    assert.equal(store.getState().plan.title, 'v1');
    assert.equal(store.getState().canRedo, true);

    // Non-recorded update must not wipe redo stack
    const transient = store.getState().plan;
    transient.title = 'v1-transient';
    store.setPlan(transient, { recordHistory: false, persist: false });
    assert.equal(store.getState().canRedo, true);
    assert.equal(store.getState().dirty, true);

    // Recorded branching mutation must clear redo stack
    const branch = store.getState().plan;
    branch.title = 'v2-branch';
    store.setPlan(branch, { recordHistory: true });
    assert.equal(store.getState().canRedo, false);
    assert.equal(store.redo().ok, false);
  });

  it('preserves in-memory routePts across undo and redo while stripping routePts in storage', () => {
    const storage = createMemoryStorage();
    const p0 = makePlanWithRoutes('With Routes v0');
    const store = createStore({ initialPlan: p0, storage, now: makeClock(), genId: makeIdGen('r') });

    const ptsV0 = [
      [-74.006, 40.7128],
      [-72.9279, 41.3083],
      [-71.0589, 42.3601],
    ];
    const ptsV1 = [
      [-74.006, 40.7128],
      [-73.2, 41.1],
      [-72.1, 41.7],
      [-71.0589, 42.3601],
    ];

    const p1 = store.getState().plan;
    p1.title = 'With Routes v1';
    p1.trips[0].stops[1].routePts = ptsV1;
    store.setPlan(p1);

    // Storage must strip routePts
    const storedAfterSet = JSON.parse(storage.rawGet(DRAFTS_STORAGE_KEY));
    assert.equal(hasAnyRoutePts(storedAfterSet.drafts[0].plan), false);

    store.undo();
    assert.deepEqual(store.getState().plan.trips[0].stops[1].routePts, ptsV0);
    const storedAfterUndo = JSON.parse(storage.rawGet(DRAFTS_STORAGE_KEY));
    assert.equal(hasAnyRoutePts(storedAfterUndo.drafts[0].plan), false);

    store.redo();
    assert.deepEqual(store.getState().plan.trips[0].stops[1].routePts, ptsV1);
    const storedAfterRedo = JSON.parse(storage.rawGet(DRAFTS_STORAGE_KEY));
    assert.equal(hasAnyRoutePts(storedAfterRedo.drafts[0].plan), false);
  });
});

describe('store: draft CRUD', () => {
  it('createDraft, switchDraft, renameDraft, duplicateDraft, and deleteDraft work end-to-end', () => {
    const storage = createMemoryStorage();
    const first = clonePreset('starter');
    first.title = 'First Draft';

    const store = createStore({
      initialPlan: first,
      storage,
      now: makeClock(1_700_000_000_000),
      genId: makeIdGen('d'),
    });

    assert.equal(store.getState().activeDraftId, 'd_1');
    assert.equal(store.getDrafts().length, 1);

    // createDraft
    const second = clonePreset('europe-japan');
    second.title = 'Second Draft';
    const created = store.createDraft(second, 'Europe Custom');
    assert.equal(created.ok, true);
    assert.equal(created.draftId, 'd_2');
    assert.equal(store.getState().activeDraftId, 'd_2');
    assert.equal(store.getDrafts().length, 2);
    assert.equal(store.getDrafts()[0].id, 'd_2');
    assert.equal(store.getDrafts()[0].name, 'Europe Custom');

    // createDraft rejects invalid plan
    const invalidCreate = store.createDraft({ trips: [] }, 'Bad');
    assert.equal(invalidCreate.ok, false);
    assert.equal(invalidCreate.draftId, null);

    // switchDraft
    const edit = store.getState().plan;
    edit.title = 'Edited Second';
    store.setPlan(edit);
    assert.equal(store.getState().canUndo, true);

    const switched = store.switchDraft('d_1');
    assert.deepEqual(switched, { ok: true, error: null });
    assert.equal(store.getState().activeDraftId, 'd_1');
    assert.equal(store.getState().plan.title, 'First Draft');
    assert.equal(store.getState().canUndo, false);
    assert.equal(store.switchDraft('missing_id').ok, false);

    // renameDraft rejects blank/control-only names and accepts valid trimmed name
    assert.equal(store.renameDraft('d_1', '').ok, false);
    assert.equal(store.renameDraft('d_1', '   \t\n  ').ok, false);
    assert.equal(store.renameDraft('d_1', '\u0000\u0007').ok, false);
    assert.equal(store.renameDraft('d_1', null).ok, false);
    assert.equal(store.renameDraft('missing_id', 'Valid').ok, false);

    const renamed = store.renameDraft('d_1', '  Renamed First  ');
    assert.deepEqual(renamed, { ok: true, error: null });
    assert.equal(store.getDrafts().find((d) => d.id === 'd_1').name, 'Renamed First');

    // duplicateDraft caps name length to LIMITS.MAX_LABEL_LEN
    const longName = 'A'.repeat(LIMITS.MAX_LABEL_LEN + 20);
    assert.equal(store.renameDraft('d_1', longName).ok, true);
    assert.equal(store.getDrafts().find((d) => d.id === 'd_1').name.length, LIMITS.MAX_LABEL_LEN);

    const dup = store.duplicateDraft('d_1');
    assert.equal(dup.ok, true);
    assert.equal(dup.draftId, 'd_3');
    const dupMeta = store.getDrafts().find((d) => d.id === 'd_3');
    assert.ok(dupMeta.name.length <= LIMITS.MAX_LABEL_LEN);
    assert.equal(dupMeta.name, 'A'.repeat(LIMITS.MAX_LABEL_LEN));
    assert.equal(store.duplicateDraft('missing_id').ok, false);

    // Short duplicate gets "(Copy)" suffix
    store.renameDraft('d_2', 'Trip Alpha');
    const dupShort = store.duplicateDraft('d_2');
    assert.equal(dupShort.ok, true);
    assert.equal(store.getDrafts().find((d) => d.id === dupShort.draftId).name, 'Trip Alpha (Copy)');

    // deleteDraft active switches to most recently updated remaining draft
    assert.equal(store.getState().activeDraftId, dupShort.draftId);
    assert.deepEqual(store.deleteDraft(dupShort.draftId), { ok: true, error: null });
    assert.equal(store.getState().activeDraftId, 'd_2');
    assert.equal(store.deleteDraft('missing_id').ok, false);

    // Delete until only one draft remains, then verify deleting the last draft is blocked
    assert.equal(store.deleteDraft('d_3').ok, true);
    assert.equal(store.deleteDraft('d_2').ok, true);
    assert.equal(store.getDrafts().length, 1);

    const lastDelete = store.deleteDraft('d_1');
    assert.equal(lastDelete.ok, false);
    assert.match(lastDelete.error, /last remaining draft/i);
    assert.equal(store.getDrafts().length, 1);
  });

  it('deleteDraft rolls back cleanly on QuotaExceededError', () => {
    const planA = clonePreset('starter');
    planA.title = 'Draft A';
    const planB = clonePreset('europe-japan');
    planB.title = 'Draft B';

    const storage = createMemoryStorage();
    const store = createStore({
      initialPlan: planA,
      storage,
      now: makeClock(),
      genId: makeIdGen('del'),
    });
    const created = store.createDraft(planB, 'Draft B');
    assert.equal(created.ok, true);

    const edited = store.getState().plan;
    edited.title = 'Draft B Edited';
    store.setPlan(edited);

    const snapshotBefore = storage.rawGet(DRAFTS_STORAGE_KEY);
    storage.setThrowOnSet(() => makeQuotaError());

    const res = store.deleteDraft(created.draftId);
    assert.equal(res.ok, false);
    assert.match(res.error, /quota exceeded/i);

    const state = store.getState();
    assert.equal(state.drafts.length, 2);
    assert.equal(state.activeDraftId, created.draftId);
    assert.equal(state.plan.title, 'Draft B Edited');
    assert.equal(state.canUndo, true);
    assert.match(state.storageError, /quota exceeded/i);
    assert.equal(storage.rawGet(DRAFTS_STORAGE_KEY), snapshotBefore);
  });

  it('renameDraft and createDraft roll back cleanly on QuotaExceededError', () => {
    const storage = createMemoryStorage();
    const store = createStore({
      initialPlan: clonePreset('starter'),
      storage,
      now: makeClock(),
      genId: makeIdGen('rb'),
    });
    assert.equal(store.renameDraft('rb_1', 'Original Name').ok, true);
    const snapshot = storage.rawGet(DRAFTS_STORAGE_KEY);

    storage.setThrowOnSet(() => makeQuotaError());

    const renameFail = store.renameDraft('rb_1', 'New Name');
    assert.equal(renameFail.ok, false);
    assert.match(renameFail.error, /quota exceeded/i);
    assert.equal(store.getDrafts()[0].name, 'Original Name');

    const createFail = store.createDraft(clonePreset('europe-japan'), 'Second');
    assert.equal(createFail.ok, false);
    assert.equal(createFail.draftId, null);
    assert.match(createFail.error, /quota exceeded/i);
    assert.equal(store.getDrafts().length, 1);
    assert.equal(store.getState().activeDraftId, 'rb_1');
    assert.equal(storage.rawGet(DRAFTS_STORAGE_KEY), snapshot);
  });

  it('createDraft enforces MAX_DRAFTS limit and switchDraft surfaces storage write errors', () => {
    const storage = createMemoryStorage();
    const store = createStore({
      initialPlan: clonePreset('starter'),
      storage,
      now: makeClock(),
      genId: makeIdGen('cap'),
    });

    for (let i = 2; i <= MAX_DRAFTS; i++) {
      const res = store.createDraft(clonePreset('starter'), `Draft ${i}`);
      assert.equal(res.ok, true);
    }
    assert.equal(store.getDrafts().length, MAX_DRAFTS);

    const overflow = store.createDraft(clonePreset('starter'), 'Overflow');
    assert.equal(overflow.ok, false);
    assert.equal(overflow.draftId, null);
    assert.match(overflow.error, new RegExp(`maximum of ${MAX_DRAFTS}`, 'i'));

    // switchDraft switches in memory even when persistence fails, surfacing storageError
    storage.setThrowOnSet(() => makeQuotaError());
    const sw = store.switchDraft('cap_1');
    assert.equal(sw.ok, false);
    assert.match(sw.error, /quota exceeded/i);
    assert.equal(store.getState().activeDraftId, 'cap_1');
    assert.match(store.getState().storageError, /quota exceeded/i);
  });
});
