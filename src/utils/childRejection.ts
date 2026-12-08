// src/utils/childRejection.ts
//
// Child-part rejection capture (Plating / Stamping / Welding / BOP), pure logic only:
// no React, no Firebase, so scripts/testChildRejection.ts can run it in node.
//
// Data model (written by scripts/importChildParts.ts and the entry screen):
//   childParts/{partNo}               master list, one doc per child part
//   childPartLayouts/default          the source sheet's row layout (export)
//   childRejections/{plant|process|YYYY-MM-DD|shift}
//       { plant, process, productionDate, shift, items: {partNo: qty},
//         total, updatedBy, updatedAt }
// Quantities are per child part. Model is only used for grouping.

import { productionDayKeyFor, PRODUCTION_DAY_CUTOVER_MINUTES } from './productionDay';

export type ChildProcess = 'plating' | 'stamping' | 'welding' | 'bop';
export type ChildShift = 'A' | 'B';

export const CHILD_PROCESSES: { key: ChildProcess; label: string }[] = [
  { key: 'plating', label: 'Plating' },
  { key: 'stamping', label: 'Stamping' },
  { key: 'welding', label: 'Welding' },
  { key: 'bop', label: 'BOP' },
];
export const CHILD_SHIFTS: ChildShift[] = ['A', 'B'];

export function processLabel(p: ChildProcess): string {
  return CHILD_PROCESSES.find((x) => x.key === p)?.label ?? p;
}

export function isChildProcess(v: unknown): v is ChildProcess {
  return v === 'plating' || v === 'stamping' || v === 'welding' || v === 'bop';
}

// BOP was added after the existing child-part master list. It uses that same
// list, while still honouring any process-specific parts configured later.
export function partSupportsProcess(part: Pick<ChildPart, 'processes'>, process: ChildProcess): boolean {
  return process === 'bop' || part.processes.includes(process);
}

export interface ChildPart {
  partNo: string;
  partName: string;
  assyPartCodes: string[];
  models: string[];
  sections: string[];
  category: string;
  processes: ChildProcess[];
  plant: string;
  active: boolean;
  sortOrder: number;
}

export type LayoutRow =
  | { kind: 'title'; text: string }
  | { kind: 'header' }
  | { kind: 'blank' }
  | {
      kind: 'part';
      sNo: string;
      section: string;
      model: string;
      category: string;
      assy: string;
      partNo: string;
      partName: string;
      modelStart: boolean;
      categoryStart: boolean;
      assyStart: boolean;
      first: boolean;
    };

export interface ChildPartLayout {
  plant: string;
  rows: LayoutRow[];
}

export type Items = Record<string, number>;

export interface ChildRejectionDoc {
  plant: string;
  process: ChildProcess;
  productionDate: string;
  shift: ChildShift;
  items: Items;
  total: number;
}

// ── Ids and defaults ─────────────────────────────────────────────────────────

// The plant keeps its space ("Bawal 1|plating|2026-12-05|A"): spaces and "|"
// are valid in document ids, and the plant never appears in a field path.
export function childRejectionDocId(plant: string, process: ChildProcess, productionDate: string, shift: ChildShift): string {
  return `${plant}|${process}|${productionDate}|${shift}`;
}

// Shift A owns the production day from the 6:30 AM cutover until 7:00 PM;
// Shift B from 7:00 PM until the next 6:30 AM, on the same production date
// (utils/productionDay). So a Shift B entry at 2:00 AM lands on the
// evening's date, exactly like Record Production.
export const SHIFT_B_DEFAULT_FROM_MINUTES = 19 * 60;

export function defaultEntryDateShift(nowMs: number): { productionDate: string; shift: ChildShift } {
  const d = new Date(nowMs);
  const minutes = d.getHours() * 60 + d.getMinutes();
  const shift: ChildShift =
    minutes >= PRODUCTION_DAY_CUTOVER_MINUTES && minutes < SHIFT_B_DEFAULT_FROM_MINUTES ? 'A' : 'B';
  return { productionDate: productionDayKeyFor(nowMs), shift };
}

export const MAX_CHILD_QTY = 99999;

export function clampQty(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(MAX_CHILD_QTY, Math.floor(n)));
}

export function sanitizeItems(raw: unknown): Items {
  const out: Items = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v === 'number' && Number.isFinite(v) && v > 0) out[k] = Math.floor(v);
  }
  return out;
}

export function sumItems(items: Items): number {
  let t = 0;
  for (const v of Object.values(items)) if (v > 0) t += v;
  return t;
}

// Server items with not-yet-synced quantities laid over them. A pending 0
// removes the part.
export function overlayItems(server: Items, pending: Items): Items {
  const out: Items = { ...server };
  for (const [p, q] of Object.entries(pending)) {
    if (q > 0) out[p] = q;
    else delete out[p];
  }
  return out;
}

// ── Outbox (pure state; persistence + Firestore live in services/) ──────────
//
// One entry per (user, doc, part): "set items.<partNo> = qty". Setting a qty
// again replaces the entry, so the outbox never grows past one entry per part
// and replay is idempotent. `seq` tells a flush whether the entry changed
// while its write was in flight (then the newer value stays queued).

export interface OutboxEntry {
  uid: string;
  docId: string;
  plant: string;
  process: ChildProcess;
  productionDate: string;
  shift: ChildShift;
  partNo: string;
  qty: number;
  seq: number;
  queuedAtMs: number;
}

export interface OutboxFailure {
  uid: string;
  docId: string;
  code: string;
  message: string;
  atMs: number;
}

export interface OutboxState {
  version: 1;
  nextSeq: number;
  entries: OutboxEntry[];
  failures: OutboxFailure[];
}

export const EMPTY_OUTBOX: OutboxState = { version: 1, nextSeq: 1, entries: [], failures: [] };

const entryKey = (e: { uid: string; docId: string; partNo: string }) => `${e.uid}\u0000${e.docId}\u0000${e.partNo}`;

export function parseOutbox(raw: string | null): OutboxState {
  if (!raw) return EMPTY_OUTBOX;
  try {
    const v = JSON.parse(raw);
    if (v?.version !== 1 || !Array.isArray(v.entries)) return EMPTY_OUTBOX;
    const entries = (v.entries as OutboxEntry[]).filter(
      (e) => e && typeof e.uid === 'string' && typeof e.docId === 'string' && typeof e.partNo === 'string' &&
        typeof e.qty === 'number' && isChildProcess(e.process) && (e.shift === 'A' || e.shift === 'B'),
    );
    const failures = Array.isArray(v.failures) ? (v.failures as OutboxFailure[]) : [];
    const maxSeq = entries.reduce((m, e) => Math.max(m, e.seq || 0), 0);
    return { version: 1, nextSeq: Math.max(Number(v.nextSeq) || 1, maxSeq + 1), entries, failures };
  } catch {
    return EMPTY_OUTBOX;
  }
}

export function enqueueQty(
  state: OutboxState,
  e: Omit<OutboxEntry, 'seq' | 'queuedAtMs' | 'docId'>,
  nowMs: number,
): OutboxState {
  const docId = childRejectionDocId(e.plant, e.process, e.productionDate, e.shift);
  const entry: OutboxEntry = { ...e, docId, qty: clampQty(e.qty), seq: state.nextSeq, queuedAtMs: nowMs };
  const k = entryKey(entry);
  return {
    ...state,
    nextSeq: state.nextSeq + 1,
    entries: [...state.entries.filter((x) => entryKey(x) !== k), entry],
  };
}

export function pendingItemsFor(state: OutboxState, uid: string, docId: string): Items {
  const out: Items = {};
  for (const e of state.entries) if (e.uid === uid && e.docId === docId) out[e.partNo] = e.qty;
  return out;
}

export interface FlushBatch {
  docId: string;
  plant: string;
  process: ChildProcess;
  productionDate: string;
  shift: ChildShift;
  items: Items; // qty 0 = remove the part
  seqs: Record<string, number>; // partNo -> seq that was sent
}

// Batches this user may send now: one per document, skipping documents whose
// last write was rejected (they wait for Retry or Discard).
export function batchesToFlush(state: OutboxState, uid: string): FlushBatch[] {
  const blocked = new Set(state.failures.filter((f) => f.uid === uid).map((f) => f.docId));
  const byDoc = new Map<string, FlushBatch>();
  for (const e of state.entries) {
    if (e.uid !== uid || blocked.has(e.docId)) continue;
    let b = byDoc.get(e.docId);
    if (!b) {
      b = { docId: e.docId, plant: e.plant, process: e.process, productionDate: e.productionDate, shift: e.shift, items: {}, seqs: {} };
      byDoc.set(e.docId, b);
    }
    b.items[e.partNo] = e.qty;
    b.seqs[e.partNo] = e.seq;
  }
  return [...byDoc.values()];
}

// Drop the entries a successful write carried, unless they were set again
// meanwhile (newer seq) — those still have to go.
export function ackBatch(state: OutboxState, uid: string, batch: FlushBatch): OutboxState {
  return {
    ...state,
    entries: state.entries.filter(
      (e) => !(e.uid === uid && e.docId === batch.docId && batch.seqs[e.partNo] === e.seq),
    ),
  };
}

export function failBatch(state: OutboxState, uid: string, docId: string, code: string, message: string, nowMs: number): OutboxState {
  return {
    ...state,
    failures: [...state.failures.filter((f) => !(f.uid === uid && f.docId === docId)), { uid, docId, code, message, atMs: nowMs }],
  };
}

export function clearFailure(state: OutboxState, uid: string, docId: string): OutboxState {
  return { ...state, failures: state.failures.filter((f) => !(f.uid === uid && f.docId === docId)) };
}

export function discardDoc(state: OutboxState, uid: string, docId: string): OutboxState {
  return {
    ...clearFailure(state, uid, docId),
    entries: state.entries.filter((e) => !(e.uid === uid && e.docId === docId)),
  };
}

export function outboxCounts(state: OutboxState, uid: string | null) {
  const mine = state.entries.filter((e) => e.uid === uid);
  return {
    mine: mine.length,
    others: state.entries.length - mine.length,
    failedDocs: state.failures.filter((f) => f.uid === uid).length,
  };
}

// Firestore error codes: these will never succeed by retrying the same write.
const REJECT_CODES = new Set(['permission-denied', 'invalid-argument', 'not-found', 'already-exists', 'out-of-range', 'failed-precondition']);

export function classifyWriteError(err: unknown): { kind: 'retry' | 'reject'; code: string; message: string } {
  const code = typeof (err as any)?.code === 'string' ? (err as any).code.replace(/^firestore\//, '') : 'unknown';
  const raw = err instanceof Error ? err.message : String(err);
  if (REJECT_CODES.has(code)) {
    const message =
      code === 'permission-denied'
        ? 'The server refused this entry (permission denied). Only active supervisor accounts can record child-part rejections.'
        : `The server rejected this entry (${code}): ${raw}`;
    return { kind: 'reject', code, message };
  }
  return { kind: 'retry', code, message: raw };
}

// ── Month grid (report) ──────────────────────────────────────────────────────

export function monthDays(month: string): string[] {
  const [y, m] = month.split('-').map(Number);
  const n = new Date(y, m, 0).getDate();
  return Array.from({ length: n }, (_, i) => `${month}-${String(i + 1).padStart(2, '0')}`);
}

export function shiftMonth(month: string, delta: number): string {
  const [y, m] = month.split('-').map(Number);
  const d = new Date(y, m - 1 + delta, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

export const cellKey = (date: string, shift: ChildShift) => `${date}|${shift}`;

export interface MonthGrid {
  days: string[];
  // partNo -> cellKey -> qty
  byPart: Map<string, Map<string, number>>;
  partTotal: Map<string, number>;
  columnTotal: Map<string, number>; // cellKey -> qty
  grandTotal: number;
  unknownParts: string[]; // in rejections but not in childParts
}

export function buildMonthGrid(month: string, docs: ChildRejectionDoc[], knownParts: Set<string>): MonthGrid {
  const days = monthDays(month);
  const inMonth = new Set(days);
  const byPart = new Map<string, Map<string, number>>();
  const partTotal = new Map<string, number>();
  const columnTotal = new Map<string, number>();
  const unknown = new Set<string>();
  let grandTotal = 0;
  for (const d of docs) {
    if (!inMonth.has(d.productionDate)) continue;
    const ck = cellKey(d.productionDate, d.shift);
    // Totals come from items, never the stored `total` (see data model).
    for (const [p, q] of Object.entries(sanitizeItems(d.items))) {
      if (!knownParts.has(p)) unknown.add(p);
      let row = byPart.get(p);
      if (!row) byPart.set(p, (row = new Map()));
      row.set(ck, (row.get(ck) ?? 0) + q);
      partTotal.set(p, (partTotal.get(p) ?? 0) + q);
      columnTotal.set(ck, (columnTotal.get(ck) ?? 0) + q);
      grandTotal += q;
    }
  }
  return { days, byPart, partTotal, columnTotal, grandTotal, unknownParts: [...unknown].sort() };
}

// ── Grouping (entry screen + report) ─────────────────────────────────────────

export interface PartGroup {
  key: string;
  title: string; // model, or the sheet section when the part has no model
  parts: ChildPart[];
}

// A part listed under several models appears in each of those groups; its
// quantity is the same everywhere (rejections are per part, not per model).
export function groupPartsByModel(parts: ChildPart[]): PartGroup[] {
  const groups = new Map<string, PartGroup>();
  const sorted = [...parts].sort((a, b) => a.sortOrder - b.sortOrder);
  for (const p of sorted) {
    const titles = p.models.length ? p.models : [`${p.sections[0] ?? 'Other'} (no model)`];
    for (const t of titles) {
      let g = groups.get(t);
      if (!g) groups.set(t, (g = { key: t, title: t, parts: [] }));
      g.parts.push(p);
    }
  }
  return [...groups.values()];
}

export function matchesSearch(p: ChildPart, q: string): boolean {
  const s = q.trim().toLowerCase();
  if (!s) return true;
  return [p.partNo, p.partName, ...p.assyPartCodes, ...p.models, ...p.sections].some((x) => x.toLowerCase().includes(s));
}

export function sanitizeChildPart(id: string, d: any): ChildPart | null {
  if (!d || typeof d !== 'object') return null;
  const arr = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
  return {
    partNo: typeof d.partNo === 'string' ? d.partNo : id,
    partName: typeof d.partName === 'string' ? d.partName : '',
    assyPartCodes: arr(d.assyPartCodes),
    models: arr(d.models),
    sections: arr(d.sections),
    category: typeof d.category === 'string' ? d.category : '',
    processes: arr(d.processes).filter(isChildProcess),
    plant: typeof d.plant === 'string' ? d.plant : '',
    active: d.active !== false,
    sortOrder: typeof d.sortOrder === 'number' ? d.sortOrder : Number.MAX_SAFE_INTEGER,
  };
}
