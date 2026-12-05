// src/services/childRejectionQueries.ts
//
// Firestore reads for child-part rejections. Writes go through
// services/childRejectionOutbox.ts only.

import AsyncStorage from '@react-native-async-storage/async-storage';
import { collection, doc, getDoc, getDocs, onSnapshot, query, where } from 'firebase/firestore';
import { db } from './firebase';
import { withTimeout } from '../utils/productionDraft';
import {
  isChildProcess,
  monthDays,
  sanitizeChildPart,
  sanitizeItems,
  type ChildPart,
  type ChildPartLayout,
  type ChildProcess,
  type ChildRejectionDoc,
  type Items,
  type LayoutRow,
} from '../utils/childRejection';

const PARTS_CACHE_KEY = (plant: string) => `prodpulse.childParts.v1.${plant}`;
const READ_TIMEOUT_MS = 15_000;

// The part list for a plant (active parts only), sorted as in the sheet.
// Cached on the device so the entry screen still opens offline.
export async function loadChildParts(plant: string): Promise<{ parts: ChildPart[]; fromCache: boolean }> {
  try {
    const snap = await withTimeout(getDocs(query(collection(db, 'childParts'), where('plant', '==', plant))), READ_TIMEOUT_MS, 'child parts');
    const parts = snap.docs
      .map((d) => sanitizeChildPart(d.id, d.data()))
      .filter((p): p is ChildPart => !!p && p.active)
      .sort((a, b) => a.sortOrder - b.sortOrder);
    AsyncStorage.setItem(PARTS_CACHE_KEY(plant), JSON.stringify(parts)).catch(() => {});
    return { parts, fromCache: false };
  } catch (err) {
    const raw = await AsyncStorage.getItem(PARTS_CACHE_KEY(plant)).catch(() => null);
    if (raw) {
      try {
        const cached = (JSON.parse(raw) as unknown[])
          .map((p: any) => sanitizeChildPart(p?.partNo ?? '', p))
          .filter((p): p is ChildPart => !!p && !!p.partNo);
        if (cached.length) return { parts: cached, fromCache: true };
      } catch {
        // fall through to the original error
      }
    }
    throw err;
  }
}

export async function loadChildPartLayout(): Promise<ChildPartLayout | null> {
  const snap = await withTimeout(getDoc(doc(db, 'childPartLayouts', 'default')), READ_TIMEOUT_MS, 'layout');
  if (!snap.exists()) return null;
  const d = snap.data();
  const rows = Array.isArray(d.rows) ? (d.rows as LayoutRow[]).filter((r) => r && typeof r.kind === 'string') : [];
  return { plant: typeof d.plant === 'string' ? d.plant : '', rows };
}

function toRejectionDoc(d: any): ChildRejectionDoc | null {
  if (!d || !isChildProcess(d.process) || (d.shift !== 'A' && d.shift !== 'B') || typeof d.productionDate !== 'string') return null;
  const items = sanitizeItems(d.items);
  return {
    plant: String(d.plant ?? ''),
    process: d.process,
    productionDate: d.productionDate,
    shift: d.shift,
    items,
    total: typeof d.total === 'number' ? d.total : 0,
  };
}

// One month of one process for a plant. Uses the (plant, process,
// productionDate) composite index in firestore.indexes.json.
export async function loadMonthRejections(plant: string, process: ChildProcess, month: string): Promise<ChildRejectionDoc[]> {
  const days = monthDays(month);
  const q = query(
    collection(db, 'childRejections'),
    where('plant', '==', plant),
    where('process', '==', process),
    where('productionDate', '>=', days[0]),
    where('productionDate', '<=', days[days.length - 1]),
  );
  const snap = await withTimeout(getDocs(q), READ_TIMEOUT_MS, 'month rejections');
  return snap.docs.map((d) => toRejectionDoc(d.data())).filter((x): x is ChildRejectionDoc => !!x);
}

// Live server items of one entry document (the entry screen overlays the
// outbox on top of this).
export function subscribeRejectionItems(
  docId: string,
  onItems: (items: Items, meta: { exists: boolean; fromCache: boolean }) => void,
  onError: (err: unknown) => void,
): () => void {
  return onSnapshot(
    doc(db, 'childRejections', docId),
    { includeMetadataChanges: true },
    (snap) => onItems(snap.exists() ? sanitizeItems(snap.data()?.items) : {}, { exists: snap.exists(), fromCache: snap.metadata.fromCache }),
    onError,
  );
}
