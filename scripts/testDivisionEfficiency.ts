// npm run test:division-efficiency
import assert from 'node:assert/strict';
import { buildDivisionEfficiency, DivisionEfficiencyRecord } from '../src/utils/divisionEfficiency';

const rec = (
  plant: string | null, workshop: string | null, division: string | null, lineId: string | null,
  producedThisSlot: number | null, expectedParts: number | null,
): DivisionEfficiencyRecord => ({ plant, workshop, division, lineId, producedThisSlot, expectedParts });

const records = [
  rec('Bawal 1', 'Assembly Shop', 'Side Door', 'L1', 90, 100),
  rec('Bawal 1', 'assembly shop ', ' side door', 'L2', 10, 100), // case/space drift → same group
  rec('Bawal 2', 'Assembly Shop', 'Side Door', 'L3', 95, 100), // other plant → own group
  rec('Bawal 1', 'Press Shop', null, 'L4', 120, 100),
  rec('Bawal 1', 'Welding Shop', 'Div-1', 'L5', 40, null), // no target
  rec(null, null, null, null, null, 50),
];
const out = buildDivisionEfficiency(records);

assert.deepEqual(
  out.map((d) => [d.label, d.detail, d.efficiency, d.lineCount]),
  [
    ['No division', '', 0, 0],
    ['Side Door', 'Assembly Shop · Bawal 1', 50, 2],
    ['Side Door', 'Assembly Shop · Bawal 2', 95, 1],
    ['Press Shop', 'Bawal 1', 120, 1],
    ['Div-1', 'Welding Shop · Bawal 1', null, 1],
  ],
);
// Groups add up to the overview totals.
assert.equal(out.reduce((s, d) => s + d.produced, 0), 355);
assert.equal(out.reduce((s, d) => s + d.target, 0), 450);
// Weighted by target, not an average of slot percentages; one decimal.
assert.equal(buildDivisionEfficiency([rec('P', 'W', 'D', 'L', 1, 3), rec('P', 'W', 'D', 'L', 300, 300)])[0].efficiency, 99.3);
assert.deepEqual(buildDivisionEfficiency([]), []);
console.log('division efficiency: all checks passed');
