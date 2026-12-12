// scripts/testOtHours.ts — OT hours per line + shift + day (utils/otHours).
// Plain node:assert script:  npx tsx scripts/testOtHours.ts

import assert from 'node:assert/strict';
import { otHoursByLineShift, otHoursTotal, workedOtHours } from '../src/utils/otHours';
import { ASSEMBLY_SCHEDULE, shiftWindow } from '../src/utils/productionSchedule';

let passed = 0;
function test(name: string, fn: () => void) {
  fn();
  passed++;
  console.log(`  ✓ ${name}`);
}

const endA = shiftWindow('A', 0, ASSEMBLY_SCHEDULE).end;
const rec = (o: object) => ({ lineId: 'L1', shift: 'A', productionDate: '2026-12-12', ...o });

test('a normal-shift slot is not OT', () => {
  assert.equal(workedOtHours(rec({ slotEndMinutesAbs: endA })), 0);
});

test('slots past the shift end count as OT, up to the latest one', () => {
  assert.equal(workedOtHours(rec({ slotEndMinutesAbs: endA + 60 })), 1);
  assert.equal(otHoursByLineShift([rec({ slotEndMinutesAbs: endA + 60 }), rec({ slotEndMinutesAbs: endA + 120 })])[0].otHours, 2);
});

test('stored otHours wins when larger, and is counted once per line + shift', () => {
  const recs = [rec({ otHours: 3, slotEndMinutesAbs: endA }), rec({ otHours: 3, trackIndex: 2 }), rec({ lineId: 'L2', otHours: 1 })];
  assert.deepEqual(otHoursTotal(recs), { hours: 4, lineShifts: 2 });
});

test('running sessions add their OT; shifts are separate', () => {
  const t = otHoursTotal([rec({ otHours: 2 })], [{ lineId: 'L1', shift: 'B', productionDate: '2026-12-12', otHours: 1 }]);
  assert.deepEqual(t, { hours: 3, lineShifts: 2 });
});

console.log(`\n${passed} passed`);
