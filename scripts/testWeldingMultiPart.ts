// scripts/testWeldingMultiPart.ts
//
// Bawal 1 → Welding: one line can run several parts at once, each as its own
// session "track" (utils/weldingMultiPart). Two parts saved for the same hour
// must each keep their own record and both be counted; single-part lines and
// every other workshop must be untouched.
// Plain node:assert script:  npm run test:welding-multi-part

import assert from 'node:assert/strict';
import { isMultiPartWeldingLine, trackFields, trackOf, trackSessionDocId } from '../src/utils/weldingMultiPart';
import { pickSlotRecords, productionRecordId } from '../src/utils/productionDraft';
import { EfficiencyRecord, SlotBar, dedupeSlotRecords, efficiencyOf, lastSlotByPart, recordsForSession } from '../src/utils/lineEfficiency';
import { mapProductionRecord } from '../src/utils/modelPartProduction';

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

const base = { productionDate: '2026-12-12', lineId: 'L1', shift: 'A', slotIndex: 2, segment: 'full' as const };

test('only Bawal 1 Welding lines run several parts', () => {
  assert.equal(isMultiPartWeldingLine({ plant: 'Bawal 1', workshop: 'Welding Shop' }), true);
  assert.equal(isMultiPartWeldingLine({ plant: 'Bawal - 1', workshop: 'Welding' }), true);
  assert.equal(isMultiPartWeldingLine({ plant: 'Bawal 2', workshop: 'Welding Shop' }), false);
  assert.equal(isMultiPartWeldingLine({ plant: 'Bawal 1', workshop: 'Assembly Shop' }), false);
  assert.equal(isMultiPartWeldingLine({ plant: 'Bawal 1', workshop: 'Press Shop' }), false);
  assert.equal(isMultiPartWeldingLine(null), false);
});

test('track 1 keeps the line id and record ids; later tracks get their own', () => {
  assert.equal(trackSessionDocId('L1', 1), 'L1');
  assert.equal(trackSessionDocId('L1', 3), 'L1__t3');
  assert.equal(productionRecordId(base), 'pr|2026-12-12|L1|A|2|full');
  assert.equal(productionRecordId({ ...base, track: 1 }), 'pr|2026-12-12|L1|A|2|full');
  assert.equal(productionRecordId({ ...base, track: 2 }), 'pr|2026-12-12|L1|A|2|full|t2');
  assert.deepEqual(trackFields(1), {});
  assert.deepEqual(trackFields(2), { trackIndex: 2 });
  assert.equal(trackOf({}), 1);
  assert.equal(trackOf({ trackIndex: 2 }), 2);
  assert.equal(trackOf({ trackIndex: 0 }), 1);
});

const rec = (track: number, produced: number, expected: number): EfficiencyRecord & { id: string } => ({
  id: productionRecordId({ ...base, track }),
  lineId: 'L1', shift: 'A', productionDate: '2026-12-12',
  slotIndex: 2, partSegment: null, producedThisSlot: produced, expectedParts: expected,
  trackIndex: track > 1 ? track : null, createdAtMs: 1, updatedAtMs: 1,
});

test('two parts in the same hour are both kept and counted', () => {
  const kept = dedupeSlotRecords([rec(1, 40, 50), rec(2, 30, 30)]);
  assert.equal(kept.length, 2);
  assert.deepEqual(efficiencyOf(kept).actual, 70);
});

test('a real duplicate of one part is still collapsed', () => {
  const legacy = { ...rec(2, 25, 30), id: 'random-legacy-id', createdAtMs: 0 };
  const kept = dedupeSlotRecords([rec(2, 30, 30), legacy]);
  assert.equal(kept.length, 1);
  assert.equal(kept[0].producedThisSlot, 30);
});

test('a part\'s session sees only its own records; a line-level view sees all', () => {
  const session = { lineId: 'L1', lineName: null, shift: 'A', productionDate: '2026-12-12', lineStopped: false, stopsBySlot: null, startedAtMs: null, updatedAtMs: null };
  const records = [rec(1, 40, 50), rec(2, 30, 30)];
  assert.equal(efficiencyOf(recordsForSession({ ...session, trackIndex: 2 }, records)).actual, 30);
  assert.equal(efficiencyOf(recordsForSession({ ...session, trackIndex: 1 }, records)).actual, 40);
  assert.equal(efficiencyOf(recordsForSession(session, records)).actual, 70);
});

test('restore picks the track\'s own canonical record', () => {
  const r = { id: productionRecordId({ ...base, track: 2 }), slotIndex: 2, partSegment: null, producedThisSlot: 30, rejections: 0, lossReasonCode: null, lossReasonLabel: null, lossReasonNote: null, createdAtMs: 1, updatedAtMs: 1 };
  const picked = pickSlotRecords([r], { productionDate: '2026-12-12', lineId: 'L1', shift: 'A', track: 2 }, null);
  assert.equal(picked.get(2)?.full?.id, r.id);
});

test('report records carry the track', () => {
  assert.equal(mapProductionRecord('x', { trackIndex: 2 }).trackIndex, 2);
  assert.equal(mapProductionRecord('x', {}).trackIndex, null);
});

test('last slot is shown per part, not as one summed figure', () => {
  const bar = (index: number, endAbs: number): SlotBar => ({ index, label: '', startAbs: endAbs - 60, endAbs, state: 'saved', actual: null, target: null });
  const slots = [bar(1, 540), bar(2, 600)];
  const rec = (slotIndex: number, track: number, pcs: number, partName: string): EfficiencyRecord => ({ lineId: 'L1', shift: 'A', productionDate: '2026-12-12', expectedParts: 60, producedThisSlot: pcs, slotIndex, trackIndex: track === 1 ? null : track, partName });
  const recs = [rec(1, 1, 50, 'A'), rec(1, 2, 40, 'B'), rec(2, 1, 60, 'A'), rec(2, 2, 55, 'B')];
  assert.deepEqual(lastSlotByPart(slots, recs), [{ partName: 'A', pcs: 60 }, { partName: 'B', pcs: 55 }]);
  // One part only: unchanged single figure.
  assert.deepEqual(lastSlotByPart(slots, recs.filter((r) => r.trackIndex == null)), []);
});

console.log(`\n${passed} passed`);
