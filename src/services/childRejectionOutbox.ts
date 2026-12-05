// src/services/childRejectionOutbox.ts
//
// Offline outbox for childRejections writes. Every quantity a supervisor sets
// is first stored in AsyncStorage (localStorage on web) as
// "set items.<partNo> = qty on doc {plant|process|date|shift}", then sent.
// The doc id is deterministic and each entry is an absolute set, so sending
// the same entry twice (e.g. after a crash mid-write) is harmless.
//
// Flushes: when a user signs in / the app starts, when the app returns to the
// foreground or the browser goes back online, after every change (debounced),
// and on a backoff timer while entries are waiting. There is no NetInfo
// listener: @react-native-community/netinfo is not installed and adding a
// native module would need a new native build (OTA updates could not ship it).
//
// Entries belong to the user who made them: the rules require
// updatedBy == the signed-in uid, so another user's entries stay queued until
// that user signs in again on this device.
//
// A write the server rejects (permission-denied, invalid-argument, ...) is not
// retried: its document is marked failed and the entry screen shows the error
// with Retry / Discard. Record Production does not use this outbox.

import { AppState, Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { deleteField, doc, runTransaction, serverTimestamp } from 'firebase/firestore';
import { db } from './firebase';
import { withTimeout } from '../utils/productionDraft';
import {
  ackBatch,
  batchesToFlush,
  classifyWriteError,
  clearFailure,
  discardDoc,
  EMPTY_OUTBOX,
  enqueueQty,
  failBatch,
  overlayItems,
  parseOutbox,
  sanitizeItems,
  sumItems,
  type ChildProcess,
  type ChildShift,
  type FlushBatch,
  type OutboxState,
} from '../utils/childRejection';

const STORAGE_KEY = 'prodpulse.childRejectionOutbox.v1';
const WRITE_TIMEOUT_MS = 20_000;
const SAVE_DEBOUNCE_MS = 600;
const BACKOFF_MS = [5_000, 15_000, 30_000, 60_000, 120_000];

export interface OutboxStatus {
  state: OutboxState;
  loaded: boolean;
  flushing: boolean;
  // Last transient problem (offline, timeout). Cleared by the next success.
  lastRetryError: string | null;
  lastSyncedAtMs: number | null;
}

type Listener = (s: OutboxStatus) => void;

let status: OutboxStatus = { state: EMPTY_OUTBOX, loaded: false, flushing: false, lastRetryError: null, lastSyncedAtMs: null };
let uid: string | null = null;
let loadPromise: Promise<void> | null = null;
let persistChain: Promise<void> = Promise.resolve();
let flushing: Promise<void> | null = null;
let flushAgain = false;
let debounceTimer: ReturnType<typeof setTimeout> | null = null;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let backoffStep = 0;
let listenersAttached = false;
const listeners = new Set<Listener>();

function emit() {
  for (const l of listeners) l(status);
}

function setStatus(patch: Partial<OutboxStatus>) {
  status = { ...status, ...patch };
  emit();
}

// Every mutation goes through here: memory first (the UI reads it at once),
// then storage, in order. Storage is written only after the stored outbox
// was loaded and merged, and always with the state as it is at write time,
// so an early change can never overwrite entries still on disk.
function mutate(fn: (s: OutboxState) => OutboxState) {
  setStatus({ state: fn(status.state) });
  const loaded = load();
  persistChain = persistChain
    .then(() => loaded)
    .then(() => AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(status.state)))
    .catch((e) => console.error('[childRejectionOutbox] could not persist the outbox', e));
}

function load(): Promise<void> {
  if (!loadPromise) {
    loadPromise = AsyncStorage.getItem(STORAGE_KEY)
      .then((raw) => {
        // Anything queued before the load finished is kept on top of storage.
        const stored = parseOutbox(raw);
        const early = status.state.entries;
        let merged: OutboxState = { ...stored, failures: [...stored.failures, ...status.state.failures] };
        merged.nextSeq = Math.max(stored.nextSeq, status.state.nextSeq);
        for (const e of early) merged = enqueueQty(merged, e, e.queuedAtMs);
        status = { ...status, state: merged, loaded: true };
        emit();
      })
      .catch((e) => {
        console.error('[childRejectionOutbox] could not read the outbox', e);
        setStatus({ loaded: true });
      });
  }
  return loadPromise;
}

function attachListeners() {
  if (listenersAttached) return;
  listenersAttached = true;
  AppState.addEventListener('change', (s) => {
    if (s === 'active') void flushNow();
  });
  if (Platform.OS === 'web' && typeof window !== 'undefined') {
    window.addEventListener('online', () => void flushNow());
  }
}

function scheduleRetry() {
  if (retryTimer) clearTimeout(retryTimer);
  retryTimer = null;
  if (!uid || !batchesToFlush(status.state, uid).length) {
    backoffStep = 0;
    return;
  }
  const delay = BACKOFF_MS[Math.min(backoffStep, BACKOFF_MS.length - 1)];
  backoffStep++;
  retryTimer = setTimeout(() => {
    retryTimer = null;
    void flushNow();
  }, delay);
}

async function sendBatch(user: string, b: FlushBatch): Promise<void> {
  const ref = doc(db, 'childRejections', b.docId);
  await withTimeout(
    runTransaction(db, async (tx) => {
      const snap = await tx.get(ref);
      const server = snap.exists() ? sanitizeItems(snap.data()?.items) : {};
      // total is recomputed from the items the doc will hold after this write.
      const total = sumItems(overlayItems(server, b.items));
      const itemsPatch: Record<string, unknown> = {};
      for (const [p, q] of Object.entries(b.items)) itemsPatch[p] = q > 0 ? q : deleteField();
      tx.set(
        ref,
        {
          plant: b.plant,
          process: b.process,
          productionDate: b.productionDate,
          shift: b.shift,
          items: itemsPatch,
          total,
          updatedBy: user,
          updatedAt: serverTimestamp(),
        },
        { merge: true },
      );
    }),
    WRITE_TIMEOUT_MS,
    'child rejection write',
  );
}

async function runFlush(): Promise<void> {
  await load();
  const user = uid;
  if (!user) return;
  setStatus({ flushing: true });
  let hadRetryError = false;
  try {
    for (const b of batchesToFlush(status.state, user)) {
      if (uid !== user) break; // signed out mid-flush: leave the rest queued
      try {
        await sendBatch(user, b);
        mutate((s) => ackBatch(s, user, b));
        setStatus({ lastSyncedAtMs: Date.now(), lastRetryError: null });
      } catch (err) {
        const c = classifyWriteError(err);
        if (c.kind === 'reject') {
          console.error('[childRejectionOutbox] write rejected', b.docId, c.code, err);
          mutate((s) => failBatch(s, user, b.docId, c.code, c.message, Date.now()));
        } else {
          hadRetryError = true;
          setStatus({ lastRetryError: navigatorOffline() ? 'Offline' : c.message });
          break; // offline / timeout: the remaining documents would fail too
        }
      }
    }
  } finally {
    setStatus({ flushing: false });
  }
  if (!hadRetryError) backoffStep = 0;
  scheduleRetry();
}

function navigatorOffline(): boolean {
  return Platform.OS === 'web' && typeof navigator !== 'undefined' && navigator.onLine === false;
}

// ── Public API ──────────────────────────────────────────────────────────────

export function flushNow(): Promise<void> {
  if (flushing) {
    flushAgain = true;
    return flushing;
  }
  flushing = runFlush().finally(() => {
    flushing = null;
    if (flushAgain) {
      flushAgain = false;
      void flushNow();
    }
  });
  return flushing;
}

// Called from App.tsx whenever the signed-in user changes (null = signed out).
export function setOutboxUser(next: string | null) {
  if (uid === next) return;
  uid = next;
  backoffStep = 0;
  attachListeners();
  emit();
  if (next) void flushNow();
  else if (retryTimer) {
    clearTimeout(retryTimer);
    retryTimer = null;
  }
}

export function setQty(e: {
  uid: string;
  plant: string;
  process: ChildProcess;
  productionDate: string;
  shift: ChildShift;
  partNo: string;
  qty: number;
}) {
  void load();
  mutate((s) => enqueueQty(s, e, Date.now()));
  if (debounceTimer) clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => {
    debounceTimer = null;
    backoffStep = 0;
    void flushNow();
  }, SAVE_DEBOUNCE_MS);
}

export function retryDoc(user: string, docId: string) {
  mutate((s) => clearFailure(s, user, docId));
  backoffStep = 0;
  void flushNow();
}

export function discardDocEntries(user: string, docId: string) {
  mutate((s) => discardDoc(s, user, docId));
}

export function subscribeOutbox(l: Listener): () => void {
  listeners.add(l);
  l(status);
  void load();
  return () => listeners.delete(l);
}

export function currentOutboxUser(): string | null {
  return uid;
}
