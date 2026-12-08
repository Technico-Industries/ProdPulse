// scripts/testChildRejection.ts
//
// Checks for child-part rejection capture: doc ids, date/shift defaults, the
// offline outbox state machine, error classification, the month grid, and
// the Excel workbook. Plain node:assert script:
//   npm run test:child-rejection
//
// If "../Rejection Sheet.xlsx" (next to the repo) exists, the workbook is also
// built from the real sheet's layout via scripts/importChildParts.ts.

import assert from 'node:assert/strict';
import * as fs from 'fs';
import * as path from 'path';
import * as XLSX from 'xlsx-js-style';
import { strFromU8, unzipSync } from 'fflate';
import {
  EMPTY_OUTBOX,
  ackBatch,
  batchesToFlush,
  buildMonthGrid,
  cellKey,
  childRejectionDocId,
  clampQty,
  classifyWriteError,
  defaultEntryDateShift,
  discardDoc,
  enqueueQty,
  failBatch,
  clearFailure,
  groupPartsByModel,
  matchesSearch,
  monthDays,
  outboxCounts,
  overlayItems,
  parseOutbox,
  pendingItemsFor,
  shiftMonth,
  sumItems,
  type ChildPart,
  type ChildRejectionDoc,
  type LayoutRow,
} from '../src/utils/childRejection';
import {
  buildChildRejectionReportWorkbook,
  buildChildRejectionWorkbook,
  childRejectionFileName,
  childRejectionReportFileName,
  writeChildRejectionWorkbookWithFrozenPanes,
} from '../src/utils/childRejectionWorkbook';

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

const at = (y: number, m: number, d: number, hh: number, mm = 0) => new Date(y, m - 1, d, hh, mm).getTime();
const base = { uid: 'sup1', plant: 'Bawal 1', process: 'plating' as const, productionDate: '2026-12-05', shift: 'A' as const };
const DOC = 'Bawal 1|plating|2026-12-05|A';

console.log('ids and defaults');
test('doc id keeps the plant space', () => {
  assert.equal(childRejectionDocId('Bawal 1', 'plating', '2026-12-05', 'A'), DOC);
});
test('07:00 is Shift A of the same day', () => {
  assert.deepEqual(defaultEntryDateShift(at(2026, 12, 5, 7)), { productionDate: '2026-12-05', shift: 'A' });
});
test('06:30 cutover starts Shift A', () => {
  assert.deepEqual(defaultEntryDateShift(at(2026, 12, 5, 6, 30)), { productionDate: '2026-12-05', shift: 'A' });
});
test('18:59 is still Shift A, 19:00 is Shift B', () => {
  assert.equal(defaultEntryDateShift(at(2026, 12, 5, 18, 59)).shift, 'A');
  assert.deepEqual(defaultEntryDateShift(at(2026, 12, 5, 19)), { productionDate: '2026-12-05', shift: 'B' });
});
test('02:00 belongs to the previous evening\'s Shift B', () => {
  assert.deepEqual(defaultEntryDateShift(at(2026, 12, 6, 2)), { productionDate: '2026-12-05', shift: 'B' });
});
test('06:29 is still the previous production day', () => {
  assert.deepEqual(defaultEntryDateShift(at(2026, 12, 6, 6, 29)), { productionDate: '2026-12-05', shift: 'B' });
});
test('quantities are clamped to whole, non-negative numbers', () => {
  assert.equal(clampQty(-3), 0);
  assert.equal(clampQty(2.9), 2);
  assert.equal(clampQty(NaN), 0);
  assert.equal(clampQty(1e9), 99999);
});

console.log('outbox');
test('setting the same part again replaces the entry (one per part)', () => {
  let s = enqueueQty(EMPTY_OUTBOX, { ...base, partNo: 'P1', qty: 1 }, 1);
  s = enqueueQty(s, { ...base, partNo: 'P1', qty: 2 }, 2);
  s = enqueueQty(s, { ...base, partNo: 'P2', qty: 5 }, 3);
  assert.equal(s.entries.length, 2);
  assert.deepEqual(pendingItemsFor(s, 'sup1', DOC), { P1: 2, P2: 5 });
});
test('one batch per document, with every part of it', () => {
  let s = enqueueQty(EMPTY_OUTBOX, { ...base, partNo: 'P1', qty: 1 }, 1);
  s = enqueueQty(s, { ...base, shift: 'B', partNo: 'P1', qty: 4 }, 2);
  s = enqueueQty(s, { ...base, partNo: 'P2', qty: 0 }, 3);
  const b = batchesToFlush(s, 'sup1');
  assert.equal(b.length, 2);
  assert.deepEqual(b.find((x) => x.shift === 'A')!.items, { P1: 1, P2: 0 });
});
test('ack removes only what was sent; a newer value stays queued', () => {
  let s = enqueueQty(EMPTY_OUTBOX, { ...base, partNo: 'P1', qty: 1 }, 1);
  s = enqueueQty(s, { ...base, partNo: 'P2', qty: 2 }, 2);
  const [batch] = batchesToFlush(s, 'sup1');
  s = enqueueQty(s, { ...base, partNo: 'P1', qty: 7 }, 3); // changed while in flight
  s = ackBatch(s, 'sup1', batch);
  assert.deepEqual(pendingItemsFor(s, 'sup1', DOC), { P1: 7 });
});
test('entries of another user are held, not sent', () => {
  let s = enqueueQty(EMPTY_OUTBOX, { ...base, partNo: 'P1', qty: 1 }, 1);
  s = enqueueQty(s, { ...base, uid: 'sup2', partNo: 'P9', qty: 3 }, 2);
  assert.deepEqual(batchesToFlush(s, 'sup1').map((b) => Object.keys(b.items)), [['P1']]);
  assert.deepEqual(outboxCounts(s, 'sup1'), { mine: 1, others: 1, failedDocs: 0 });
  assert.deepEqual(pendingItemsFor(s, 'sup1', DOC), { P1: 1 });
});
test('a rejected document is not retried until Retry, and Discard drops it', () => {
  let s = enqueueQty(EMPTY_OUTBOX, { ...base, partNo: 'P1', qty: 1 }, 1);
  s = failBatch(s, 'sup1', DOC, 'permission-denied', 'no', 5);
  assert.equal(batchesToFlush(s, 'sup1').length, 0);
  assert.equal(outboxCounts(s, 'sup1').failedDocs, 1);
  assert.equal(batchesToFlush(clearFailure(s, 'sup1', DOC), 'sup1').length, 1);
  const d = discardDoc(s, 'sup1', DOC);
  assert.equal(d.entries.length, 0);
  assert.equal(d.failures.length, 0);
});
test('outbox survives a JSON round trip and rejects garbage', () => {
  let s = enqueueQty(EMPTY_OUTBOX, { ...base, partNo: 'P1', qty: 3 }, 1);
  const back = parseOutbox(JSON.stringify(s));
  assert.deepEqual(back.entries, s.entries);
  assert.ok(back.nextSeq > s.entries[0].seq);
  assert.deepEqual(parseOutbox('not json'), EMPTY_OUTBOX);
  assert.deepEqual(parseOutbox(JSON.stringify({ version: 9 })), EMPTY_OUTBOX);
});
test('pending values overlay the server; pending 0 removes a part', () => {
  assert.deepEqual(overlayItems({ P1: 2, P2: 3 }, { P2: 0, P3: 1 }), { P1: 2, P3: 1 });
  assert.equal(sumItems({ P1: 2, P3: 1 }), 3);
});
test('permission-denied is final; offline errors are retried', () => {
  assert.equal(classifyWriteError({ code: 'permission-denied', message: 'x' }).kind, 'reject');
  assert.equal(classifyWriteError({ code: 'invalid-argument', message: 'x' }).kind, 'reject');
  assert.equal(classifyWriteError({ code: 'unavailable', message: 'x' }).kind, 'retry');
  assert.equal(classifyWriteError(new Error('child rejection write timed out')).kind, 'retry');
});

console.log('month grid');
const part = (partNo: string, models: string[], sortOrder: number, extra: Partial<ChildPart> = {}): ChildPart => ({
  partNo, partName: `Name ${partNo}`, assyPartCodes: [`A-${partNo}`], models, sections: ['Hood Hinge'], category: '',
  processes: ['plating', 'stamping', 'welding', 'bop'], plant: 'Bawal 1', active: true, sortOrder, ...extra,
});
const parts = [part('P1', ['M1'], 0), part('P2', ['M1', 'M2'], 1), part('P3', [], 2, { sections: ['Non MSIL'] })];
const rej = (date: string, shift: 'A' | 'B', items: Record<string, number>): ChildRejectionDoc =>
  ({ plant: 'Bawal 1', process: 'plating', productionDate: date, shift, items, total: 999 });
const docs = [
  rej('2026-12-01', 'A', { P1: 2, P2: 1 }),
  rej('2026-12-01', 'B', { P2: 4 }),
  rej('2026-12-31', 'A', { P3: 1, ZZ9: 2 }),
  rej('2026-11-30', 'A', { P1: 50 }), // outside the month
];
const grid = buildMonthGrid('2026-12', docs, new Set(parts.map((p) => p.partNo)));
test('month helpers', () => {
  assert.equal(monthDays('2026-02').length, 28);
  assert.equal(monthDays('2028-02').length, 29);
  assert.equal(shiftMonth('2026-01', -1), '2025-12');
  assert.equal(shiftMonth('2026-12', 1), '2027-01');
});
test('cells, part, column and grand totals come from items (stored total ignored)', () => {
  assert.equal(grid.byPart.get('P2')!.get(cellKey('2026-12-01', 'B')), 4);
  assert.equal(grid.partTotal.get('P2'), 5);
  assert.equal(grid.columnTotal.get(cellKey('2026-12-01', 'A')), 3);
  assert.equal(grid.grandTotal, 10);
  assert.deepEqual(grid.unknownParts, ['ZZ9']);
});
test('grouping by model: shared part in each model, no-model parts by section', () => {
  const g = groupPartsByModel(parts);
  assert.deepEqual(g.map((x) => [x.title, x.parts.map((p) => p.partNo)]), [
    ['M1', ['P1', 'P2']],
    ['M2', ['P2']],
    ['Non MSIL (no model)', ['P3']],
  ]);
});
test('search matches part no, name, assy and model', () => {
  assert.ok(matchesSearch(parts[1], 'm2'));
  assert.ok(matchesSearch(parts[0], 'a-p1'));
  assert.ok(!matchesSearch(parts[0], 'xyz'));
});

console.log('excel workbook');
function readBack(wb: XLSX.WorkBook) {
  const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
  return XLSX.read(buf, { type: 'buffer' });
}
const sumCol = (ws: XLSX.WorkSheet, col: number, fromRow: number, toRow: number) => {
  let t = 0;
  for (let r = fromRow; r <= toRow; r++) {
    const v = ws[XLSX.utils.encode_cell({ r, c: col })]?.v;
    if (typeof v === 'number') t += v;
  }
  return t;
};
test('synthetic layout: repeat rows carry no qty, totals reconcile, file round-trips', () => {
  const layoutRows: LayoutRow[] = [
    { kind: 'part', sNo: '1', section: 'Hood Hinge', model: 'M1', category: '', assy: 'A1', partNo: 'P1', partName: 'n', modelStart: true, categoryStart: false, assyStart: true, first: true },
    { kind: 'part', sNo: '', section: 'Hood Hinge', model: 'M1', category: '', assy: 'A1', partNo: 'P2', partName: 'n', modelStart: false, categoryStart: false, assyStart: false, first: true },
    { kind: 'title', text: 'Non MSIL Plating  Childe Parts Rejection' },
    { kind: 'header' },
    { kind: 'blank' },
    { kind: 'part', sNo: '2', section: 'Non MSIL', model: 'M2', category: '', assy: 'A2', partNo: 'P2', partName: 'n', modelStart: true, categoryStart: false, assyStart: true, first: false },
    { kind: 'part', sNo: '', section: 'Non MSIL', model: 'M2', category: '', assy: 'A3', partNo: 'P3', partName: 'n', modelStart: false, categoryStart: false, assyStart: true, first: true },
  ];
  const wb = readBack(buildChildRejectionWorkbook({ plant: 'Bawal 1', process: 'stamping', month: '2026-12', layoutRows, parts, grid }));
  assert.deepEqual(wb.SheetNames, ['Stamping Rejection', 'Summary by part']);
  const ws = wb.Sheets['Stamping Rejection'];
  const range = XLSX.utils.decode_range(ws['!ref']!);
  const totalCol = 6 + 31 * 2;
  assert.equal(range.e.c, totalCol);
  assert.equal(ws['A1'].v.includes('Stamping'), true);
  assert.equal(ws['G2'].v, 46357); // 01-Dec-2026, same serial as the source sheet
  assert.equal(ws['G3'].v, 'A SHIFT');
  // title row swapped to the exported process
  const texts = Object.values(ws).map((c: any) => c?.v).filter((v) => typeof v === 'string');
  assert.ok(texts.includes('Non MSIL Stamping  Childe Parts Rejection'));
  // the repeated P2 row (first: false) has a zero total, so every empty
  // rejection cell has an explicit default value without duplicating totals.
  let p2Rows = 0;
  let p2WithTotal = 0;
  for (let r = 0; r <= range.e.r; r++) {
    if (ws[XLSX.utils.encode_cell({ r, c: 4 })]?.v === 'P2') {
      p2Rows++;
      if (typeof ws[XLSX.utils.encode_cell({ r, c: totalCol })]?.v === 'number') p2WithTotal++;
    }
  }
  assert.equal(p2Rows, 2);
  assert.equal(p2WithTotal, 2);
  // unknown part appended, and the grand total cell = sum of the part rows' totals
  assert.ok(texts.includes('ZZ9'));
  const lastRow = range.e.r;
  assert.equal(ws[XLSX.utils.encode_cell({ r: lastRow, c: 0 })].v, 'TOTAL');
  assert.equal(ws[XLSX.utils.encode_cell({ r: lastRow, c: totalCol })].v, 10);
  assert.equal(sumCol(ws, totalCol, 3, lastRow - 1), 10);
  // model merge over the two M1 rows
  assert.ok((ws['!merges'] ?? []).some((m) => m.s.c === 1 && m.s.r === 3 && m.e.r === 4));

  const sum = wb.Sheets['Summary by part'];
  const sr = XLSX.utils.decode_range(sum['!ref']!);
  const sTotalCol = 4 + 31 * 2;
  assert.equal(sum[XLSX.utils.encode_cell({ r: sr.e.r, c: sTotalCol })].v, 10);
  assert.equal(sumCol(sum, sTotalCol, 3, sr.e.r - 1), 10);
  assert.equal(sr.e.r - 3, parts.length + 1); // 3 parts + ZZ9
});
test('file name', () => {
  assert.equal(childRejectionFileName('Bawal 1', 'welding', '2026-12'), 'Child_Rejection_Welding_Bawal1_2026-12.xlsx');
  assert.equal(childRejectionReportFileName('Bawal 1', '2026-12'), 'Child_Rejection_Report_Bawal1_2026-12.xlsx');
});
test('monthly report contains a laid-out sheet for every process', () => {
  const empty = buildMonthGrid('2026-12', [], new Set(parts.map((p) => p.partNo)));
  const wb = readBack(buildChildRejectionReportWorkbook({
    plant: 'Bawal 1',
    month: '2026-12',
    layoutRows: null,
    parts,
    grids: { plating: grid, welding: empty, stamping: empty, bop: empty },
  }));
  assert.deepEqual(wb.SheetNames, ['Overview', 'Plating Rejection', 'Welding Rejection', 'Stamping Rejection', 'BOP Rejection']);
  const platingRange = XLSX.utils.decode_range(wb.Sheets['Plating Rejection']['!ref']!);
  const weldingRange = XLSX.utils.decode_range(wb.Sheets['Welding Rejection']['!ref']!);
  assert.equal(wb.Sheets['Plating Rejection'][XLSX.utils.encode_cell({ r: platingRange.e.r, c: platingRange.e.c })].v, 10);
  assert.equal(wb.Sheets['Welding Rejection'][XLSX.utils.encode_cell({ r: weldingRange.e.r, c: weldingRange.e.c })].v, 0);
  const overview = wb.Sheets.Overview;
  assert.equal(overview.A3.v, 46357); // 01-Dec-2026
  assert.deepEqual([overview.B3.v, overview.C3.v, overview.D3.v, overview.E3.v, overview.F3.v], [7, 0, 0, 0, 7]);
  assert.deepEqual([overview.A34.v, overview.B34.v, overview.C34.v, overview.D34.v, overview.E34.v, overview.F34.v], ['MONTH TOTAL', 10, 0, 0, 0, 10]);
});
test('Excel panes keep part details and date headers visible while scrolling', () => {
  const frozen = writeChildRejectionWorkbookWithFrozenPanes(buildChildRejectionWorkbook({
    plant: 'Bawal 1', process: 'plating', month: '2026-12', layoutRows: null, parts, grid,
  }));
  const xml = strFromU8(unzipSync(frozen)['xl/worksheets/sheet1.xml']);
  assert.match(xml, /<pane xSplit="6" ySplit="3" topLeftCell="G4" activePane="bottomRight" state="frozen"\/>/);
});
test('filtered export omits zero-total parts but keeps their sheet context', () => {
  const layoutRows: LayoutRow[] = [
    { kind: 'title', text: 'Hood Hinge Plating Childe Parts Rejection' },
    { kind: 'header' },
    { kind: 'part', sNo: '1', section: 'Hood Hinge', model: 'M1', category: '', assy: 'A1', partNo: 'P1', partName: 'n', modelStart: true, categoryStart: true, assyStart: true, first: true },
    { kind: 'part', sNo: '2', section: 'Hood Hinge', model: 'M1', category: '', assy: 'A2', partNo: 'P2', partName: 'n', modelStart: false, categoryStart: false, assyStart: true, first: true },
  ];
  const activeOnly = buildMonthGrid('2026-12', [rej('2026-12-01', 'A', { P1: 2 })], new Set(parts.map((p) => p.partNo)));
  const wb = readBack(buildChildRejectionWorkbook({
    plant: 'Bawal 1', process: 'plating', month: '2026-12', layoutRows, parts, grid: activeOnly, onlyWithRejections: true,
  }));
  const values = Object.values(wb.Sheets['Plating Rejection']).map((cell: any) => cell?.v);
  assert.ok(values.includes('P1'));
  assert.ok(!values.includes('P2'));
  assert.ok(values.includes('Models'));
});

const SHEET = path.resolve(__dirname, '..', '..', 'Rejection Sheet.xlsx');
if (fs.existsSync(SHEET)) {
  console.log('excel workbook from the real sheet');
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const imp = require('./importChildParts') as typeof import('./importChildParts');
  const src = XLSX.readFile(SHEET);
  const sheets = imp.SHEETS.map((s) => imp.readSheet(src, s.name, s.process));
  const partRows = sheets.flatMap((s) => s.out.filter((r: any) => r.kind === 'part')) as any[];
  const { docs: realDocs } = imp.buildDocs(partRows, 'Bawal 1');
  const layout = imp.buildLayout(sheets[0].out, realDocs, 'Bawal 1', SHEET);
  const realParts = realDocs as ChildPart[];
  test('import: 166 parts, 192 part rows, corrections applied', () => {
    assert.equal(realParts.length, 166);
    assert.equal(layout.partRowCount, 192);
    assert.ok(realParts.some((p) => p.partNo === 'HHB0372-TW'));
    assert.equal(realParts.find((p) => p.partNo === 'HHB0270-TW')!.partName, 'BRACKET (HOOD) (YHB)');
  });
  test('real layout: same row structure as the source sheet, totals reconcile', () => {
    // Every part gets 1 on 2026-12-01 A; repeats must not double it.
    const items = Object.fromEntries(realParts.map((p) => [p.partNo, 1]));
    const g = buildMonthGrid('2026-12', [rej('2026-12-01', 'A', items)], new Set(realParts.map((p) => p.partNo)));
    const wb = readBack(buildChildRejectionWorkbook({ plant: 'Bawal 1', process: 'plating', month: '2026-12', layoutRows: layout.rows as LayoutRow[], parts: realParts, grid: g }));
    const ws = wb.Sheets['Plating Rejection'];
    const range = XLSX.utils.decode_range(ws['!ref']!);
    // Rows 1..213 match the source sheet; then a spacer row and TOTAL.
    const srcWs = src.Sheets['Plating Rejection'];
    const srcRange = XLSX.utils.decode_range(srcWs['!ref']!);
    for (let r = 0; r <= srcRange.e.r; r++) {
      const a = srcWs[XLSX.utils.encode_cell({ r, c: 4 })]?.v ?? '';
      const b = ws[XLSX.utils.encode_cell({ r, c: 4 })]?.v ?? '';
      const fixed = r === 192 ? 'HHB0372-TW' : String(a).trim(); // row 193 correction
      assert.equal(String(b), fixed, `row ${r + 1} part no`);
    }
    assert.equal(range.e.r, srcRange.e.r + 2);
    assert.equal(ws[XLSX.utils.encode_cell({ r: range.e.r, c: 6 + 62 })].v, 166);
    assert.equal(ws[XLSX.utils.encode_cell({ r: range.e.r, c: 6 })].v, 166); // 01-Dec A column
  });
} else {
  console.log(`(skipped real-sheet checks: ${SHEET} not found)`);
}

console.log(`\n${passed} passed`);
