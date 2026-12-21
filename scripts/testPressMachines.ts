// scripts/testPressMachines.ts
//
// Checks for Press Shop machine-wise strokes (src/utils/pressMachines.ts) and
// for them travelling through sync, restore and deleted cards.
// Plain node:assert script:  npm run test:press-machines

import assert from 'node:assert/strict';
import {
  expectedStrokes, lineCycleTime, machineKey, machineRecords, machineTotals, missingMachines, parseMachines,
} from '../src/utils/pressMachines';
import {
  RestoreRecord, SyncState, cleanSyncState, emptySyncState, planSessionSync, productionRecordId, resolveRestore,
} from '../src/utils/productionDraft';
import { deleteSlotWithBackup, restoreDeletedSlot } from '../src/utils/slotRecovery';

let passed = 0;
function test(name: string, fn: () => void) {
  try {
    fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (e) {
    console.error(`  ✗ ${name}`);
    throw e;
  }
}

const A = { id: 'a', name: 'P-1', cycleTimeSeconds: 7 };
const B = { id: 'b', name: 'P-2', cycleTimeSeconds: 11 };
const k = machineKey;
const state = (over: Partial<SyncState> = {}): SyncState => ({ ...emptySyncState(), ...over });
const DEVICE = { deviceId: 'd', nowMs: 1 };

test('parseMachines keeps valid machines only', () => {
  assert.deepEqual(
    parseMachines([A, { name: ' X ', cycleTimeSeconds: '5' }, { name: '', cycleTimeSeconds: 5 }, { id: 'z', name: 'Z', cycleTimeSeconds: 0 }, A]),
    [A, { id: 'm2', name: 'X', cycleTimeSeconds: 5 }]
  );
  assert.deepEqual(parseMachines(undefined), []);
});

test('targets: line target is the sum of the machine targets', () => {
  assert.equal(expectedStrokes([A, B], 60), 514 + 327);
  assert.equal(expectedStrokes([A, B], 0), 0);
  assert.equal(lineCycleTime([{ ...A, cycleTimeSeconds: 10 }, { ...B, cycleTimeSeconds: 10 }]), 5);
  assert.equal(lineCycleTime([]), 0);
});

test('totals: sum of strokes, blank ignored, 0 counts, changeover keys untouched', () => {
  const map = { [k(1, 'a')]: 100, [k(1, 'b')]: 50, [k(2, 'a')]: null, [k(3, 'a')]: 0, [k(3, 'b')]: null, '4:before': 9 };
  assert.deepEqual(machineTotals(map), { '1': 150, '2': null, '3': 0 });
  assert.deepEqual(missingMachines([A, B], map, 3), [B]);
  assert.deepEqual(missingMachines([A, B], map, 11), [A, B]); // slot 1 never matches slot 11
});

test('record rows carry each machine\'s strokes and target', () => {
  assert.deepEqual(machineRecords([A, B], { [k(1, 'a')]: 100 }, 1, 60), [
    { ...A, strokes: 100, expectedStrokes: 514 },
    { ...B, strokes: null, expectedStrokes: 327 },
  ]);
});

test('two devices enter different machines of one hour: both kept, total re-summed, no conflict', () => {
  const local = state({ producedSegment: { [k(1, 'a')]: 100 }, producedBySlot: { '1': 100 } });
  const remote = state({ producedSegment: { [k(1, 'b')]: 50 }, producedBySlot: { '1': 50 } });
  const r = planSessionSync({ revision: 1, state: state() }, local, { revision: 2, state: remote }, DEVICE);
  assert.deepEqual(r.merged.producedSegment, { [k(1, 'a')]: 100, [k(1, 'b')]: 50 });
  assert.equal(r.merged.producedBySlot['1'], 150);
  assert.equal(r.conflicts.length, 0);
  assert.deepEqual(r.merged.syncConflicts, {});
});

test('two devices enter the same machine differently: one conflict, on that machine', () => {
  const local = state({ producedSegment: { [k(1, 'a')]: 100 }, producedBySlot: { '1': 100 } });
  const remote = state({ producedSegment: { [k(1, 'a')]: 90 }, producedBySlot: { '1': 90 } });
  const r = planSessionSync({ revision: 1, state: state() }, local, { revision: 2, state: remote }, DEVICE);
  assert.deepEqual(r.conflicts.map((c) => [c.field, c.key]), [['producedSegment', k(1, 'a')]]);
  assert.equal(r.merged.producedBySlot['1'], 90);
});

test('a clash on a single-count hour is still a conflict', () => {
  const r = planSessionSync(
    { revision: 1, state: state() },
    state({ producedBySlot: { '1': 5 } }),
    { revision: 2, state: state({ producedBySlot: { '1': 6 } }) },
    DEVICE
  );
  assert.deepEqual(r.conflicts.map((c) => c.field), ['producedBySlot']);
});

test('stored draft state with strokes is accepted', () => {
  const s = state({ producedSegment: { [k(1, 'a')]: 100 }, producedBySlot: { '1': 100 } });
  assert.deepEqual(cleanSyncState(JSON.parse(JSON.stringify(s)))?.producedSegment, s.producedSegment);
});

const identity = { productionDate: '2026-10-21', lineId: 'L1', shift: 'A' };
const restore = (server: SyncState) => {
  const record: RestoreRecord = {
    id: productionRecordId({ ...identity, slotIndex: 1, segment: 'full' }),
    slotIndex: 1, partSegment: null, producedThisSlot: 150, rejections: 0,
    lossReasonCode: null, lossReasonLabel: null, lossReasonNote: null,
    createdAtMs: 10, updatedAtMs: 10, machineStrokes: { a: 100, b: 50 },
  };
  return resolveRestore({
    server, serverRevision: 1, draft: null, records: [record], identity, sessionStartedAtMs: null,
    splitSlotsFor: () => new Set<number>(), deviceId: null, nowMs: 1,
  }).state;
};

test('an hour missing from the session is refilled from its record, machine by machine', () => {
  const s = restore(state());
  assert.deepEqual(s.producedSegment, { [k(1, 'a')]: 100, [k(1, 'b')]: 50 });
  assert.equal(s.producedBySlot['1'], 150);
  assert.deepEqual(s.savedSlotIndices, [1]);
});

test('an hour the session already has is not overwritten by its record', () => {
  const s = restore(state({ producedSegment: { [k(1, 'a')]: 70 }, producedBySlot: { '1': 70 } }));
  assert.deepEqual(s.producedSegment, { [k(1, 'a')]: 70 });
  assert.equal(s.producedBySlot['1'], 70);
});

test('deleted card: strokes are cleared, backed up and restored with their total', () => {
  const s = state({
    producedSegment: { [k(1, 'a')]: 100, [k(1, 'b')]: 50, [k(11, 'a')]: 7 },
    producedBySlot: { '1': 150, '11': 7 },
  });
  const del = deleteSlotWithBackup(s, 1, { label: null, startMinutesAbs: null, endMinutesAbs: null }, 1);
  assert.deepEqual(del.producedSegment, { [k(11, 'a')]: 7 });
  const back = restoreDeletedSlot(del, 1).state;
  assert.deepEqual(back.producedSegment, s.producedSegment);
  assert.deepEqual(back.producedBySlot, s.producedBySlot);
  // One machine re-entered since the delete: kept, and the total follows.
  const newer = restoreDeletedSlot(
    {
      ...del,
      producedSegment: { ...del.producedSegment, [k(1, 'a')]: 80 },
      producedBySlot: { ...del.producedBySlot, '1': 80 },
    },
    1
  ).state;
  assert.equal(newer.producedBySlot['1'], 130);
});

console.log(`\n${passed} passed`);
