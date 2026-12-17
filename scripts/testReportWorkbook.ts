// scripts/testReportWorkbook.ts
//
// Checks for the Generate Report Excel file (src/utils/reportWorkbook.ts):
// company banner, frozen headings and the GRAPHICAL ANALYSIS charts.
//   npm run test:report-workbook
//   npm run test:report-workbook -- <folder>   (also saves the sample files)

import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { strFromU8, unzipSync } from 'fflate';
import * as XLSX from 'xlsx-js-style';
import { buildReportFile, type ReportWorkbookInput } from '../src/utils/reportWorkbook';

const outDir = process.argv[2];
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

const LINES = ['HHL-1', 'HHL-2', 'HHL-10', 'Weld & <Robot> "A"', "Operator's Cell/3"];
const PARTS = ['Bracket Assy LH', 'Bracket Assy RH', 'Frame Sub-Assembly Long Name 55100-K0R'];
const DATES = ['2026-12-14', '2026-12-15', '2026-12-16'];

function sample(): ReportWorkbookInput {
  const hourlyRows: NonNullable<ReportWorkbookInput['hourlyRows']> = [];
  DATES.forEach((productionDate, d) => LINES.forEach((lineName, l) => {
    for (let h = 0; h < 8; h++) {
      const planned = 60;
      const produced = Math.max(0, planned - ((l * 5 + h * 3 + d * 4) % 25));
      const start = 420 + h * 60;
      hourlyRows.push({
        productionDate, shift: 'A', lineName, partName: PARTS[(l + h) % 3], slotStartMinutesAbs: start, slotEndMinutesAbs: start + 60,
        planned, produced, lossParts: planned - produced, lossTimeMinutes: planned - produced,
        lossReason: produced < planned ? ['Machine breakdown', 'Material shortage'][h % 2] : null,
        rejections: h % 3, downtimeMinutes: h % 4 === 0 ? 10 : 0, supervisorName: 'Supervisor One', operatorNames: ['Operator A', 'Operator B'],
      });
    }
  }));
  const sum = (rows: typeof hourlyRows, k: 'planned' | 'produced' | 'lossParts' | 'rejections' | 'downtimeMinutes') => rows.reduce((a, r) => a + r[k], 0);
  const by = (k: 'lineName' | 'partName' | 'productionDate' | 'lossReason') => [...new Set(hourlyRows.map((r) => r[k]))].filter(Boolean)
    .map((v) => ({ v: v as string, rows: hourlyRows.filter((r) => r[k] === v) }));
  const planned = sum(hourlyRows, 'planned');
  const produced = sum(hourlyRows, 'produced');
  return {
    filters: { fromDate: DATES[0], toDate: DATES[2], plant: 'Bawal 1', workshop: null, division: null, lineName: null, partFilter: null, shiftFilter: 'All' },
    summary: {
      totalProduction: produced, plannedTotal: planned, efficiency: Math.round((produced / planned) * 1000) / 10, lossParts: planned - produced,
      lossTimeMinutes: planned - produced, rejections: sum(hourlyRows, 'rejections'), downtimeMinutes: sum(hourlyRows, 'downtimeMinutes'), count: hourlyRows.length, otHours: 7.5,
    },
    detailRows: hourlyRows.map((r) => ({ ...r, plant: 'Bawal 1', workshop: 'Assembly', division: 'Div-1', slot: '7:00 - 8:00', operatorCount: 2, operatorNames: r.operatorNames.join(', ') })),
    lineSummaryRows: by('lineName').map(({ v, rows }) => ({
      lineName: v, dateLabel: '14 Dec', shift: 'A', records: rows.length, totalProduction: sum(rows, 'produced'), totalExpected: sum(rows, 'planned'),
      lossParts: sum(rows, 'lossParts'), lossTimeMinutes: 10, rejections: sum(rows, 'rejections'), downtimeMinutes: 20, otHours: 1.5, operatorCount: 2, operatorNames: ['Operator A', 'Operator B'],
    })),
    hourlyRows,
    partWiseRows: hourlyRows.map((r) => ({ ...r, division: 'Div-1' })),
    graphData: {
      lineTotals: by('lineName').map(({ v, rows }) => ({ lineName: v, produced: sum(rows, 'produced'), planned: sum(rows, 'planned') })),
      productionTrend: by('productionDate').map(({ v, rows }) => ({ date: v, produced: sum(rows, 'produced') })),
      otTrend: DATES.map((date, i) => ({ date, hours: i * 2.5, lines: i })),
      lossByReason: by('lossReason').map(({ v, rows }) => ({ reason: v, parts: sum(rows, 'lossParts'), pct: 50 })),
      downtimeByReason: [{ reason: 'Machine breakdown', minutes: 220 }, { reason: 'Tea break', minutes: 80 }],
      rejectionsByPart: by('partName').map(({ v, rows }) => ({ part: v, rejections: sum(rows, 'rejections') })),
      productionByPart: by('partName').map(({ v, rows }) => ({ part: v, produced: sum(rows, 'produced') })),
      operatorDistribution: Array.from({ length: 70 }, (_, i) => ({ name: `Operator ${i + 1}`, produced: 4000 - i * 45, slots: 24 })),
    },
  };
}

function open(input: ReportWorkbookInput, file: string) {
  const bytes = buildReportFile(input);
  if (outDir) {
    mkdirSync(outDir, { recursive: true });
    writeFileSync(join(outDir, file), bytes);
  }
  const files = unzipSync(bytes);
  const wb = XLSX.read(bytes, { type: 'array' });
  const xml = (name: string) => strFromU8(files[`xl/worksheets/sheet${wb.SheetNames.indexOf(name) + 1}.xml`]);
  const charts = Object.keys(files).filter((f) => f.startsWith('xl/charts/')).map((f) => strFromU8(files[f]));
  return { wb, files, xml, charts };
}
const pane = (xml: string) => /<pane[^>]*>/.exec(xml)?.[0] ?? '';

const short = open(sample(), 'report-short.xlsx');
const longInput: ReportWorkbookInput = {
  ...sample(),
  linePeriodRows: LINES.map((lineName) => {
    const day = { totalProduction: 90, totalExpected: 100, lossParts: 10, lossTimeMinutes: 12, rejections: 4, downtimeMinutes: 15, otHours: 1.5 };
    const total = Object.fromEntries(Object.entries(day).map(([k, v]) => [k, v * DATES.length])) as typeof day;
    return { lineId: lineName, lineName, plant: 'Bawal 1', workshop: 'Assembly', division: null, ...total, days: DATES.map((date) => ({ date, shifts: ['A', 'B'], ...day })) };
  }),
};
const long = open(longInput, 'report-long.xlsx');

test('sheets, short and long range', () => {
  assert.deepEqual(short.wb.SheetNames.slice(0, 6), ['SUMMARY', 'GRAPHICAL ANALYSIS', 'DETAILED RECORDS', 'LINE SUMMARY', 'PART WISE - WELDING', 'HOURLY REPORT']);
  assert.equal(short.wb.SheetNames.length, 6 + LINES.length);
  assert.deepEqual(long.wb.SheetNames, ['SUMMARY', 'GRAPHICAL ANALYSIS', 'LINE SUMMARY', 'PART WISE - WELDING', '14-Dec-2026', '15-Dec-2026', '16-Dec-2026']);
});

test('no sheet name has an apostrophe (Excel would refuse the file)', () => {
  assert.ok(!short.wb.SheetNames.some((n) => n.includes("'")));
});

test('company name on top of every sheet', () => {
  for (const { wb } of [short, long]) for (const n of wb.SheetNames) assert.equal(wb.Sheets[n].A1.v, 'Technico Industries Limited', n);
});

test('every sheet freezes its heading rows; table sheets their heading columns', () => {
  for (const { wb, xml } of [short, long]) for (const n of wb.SheetNames) {
    const p = pane(xml(n));
    assert.match(p, /ySplit="\d+".*state="frozen"/, n);
    if (n !== 'GRAPHICAL ANALYSIS') assert.match(p, /xSplit="\d+"/, n);
    assert.ok(Number(/ySplit="(\d+)"/.exec(p)![1]) <= 5, `${n}: frozen rows leave room for data`);
  }
  assert.match(pane(short.xml('DETAILED RECORDS')), /xSplit="6" ySplit="4"/);
});

test('columns are frozen up to Division, and no merge crosses the frozen edge', () => {
  for (const [book, n] of [[long, 'LINE SUMMARY'], [long, '15-Dec-2026'], [long, 'PART WISE - WELDING']] as const) {
    const p = pane(book.xml(n));
    const x = Number(/xSplit="(\d+)"/.exec(p)![1]);
    const y = Number(/ySplit="(\d+)"/.exec(p)![1]);
    assert.equal(book.wb.Sheets[n][XLSX.utils.encode_cell({ r: y - 1, c: x - 1 })].v, 'Division', n);
  }
  for (const { wb, xml } of [short, long]) for (const n of wb.SheetNames) {
    const x = Number(/xSplit="(\d+)"/.exec(pane(xml(n)))?.[1] ?? 0);
    for (const m of wb.Sheets[n]['!merges'] ?? []) assert.ok(!x || m.e.c < x || m.s.c >= x, n);
  }
});

test('the frozen rows end exactly at the table header', () => {
  const header: [string, string][] = [['DETAILED RECORDS', 'Production Date'], ['LINE SUMMARY', 'Line'], ['PART WISE - WELDING', 'Part/Model'], ['HOURLY REPORT', 'Date'], ['HOURLY - HHL-1', 'Date']];
  for (const [n, text] of header) {
    const y = /ySplit="(\d+)"/.exec(pane(short.xml(n)))![1];
    assert.equal(short.wb.Sheets[n][`A${y}`].v, text, n);
  }
});

test('long range: LINE SUMMARY is date wise with line and grand totals, no hourly sheets', () => {
  const rows = XLSX.utils.sheet_to_json<(string | number)[]>(long.wb.Sheets['LINE SUMMARY'], { header: 1 });
  assert.deepEqual(rows[3].slice(0, 2).concat(rows[3].slice(6, 9)), ['GRAND TOTAL', '5 lines', 1350, 1500, 90]);
  assert.deepEqual(rows.slice(5, 9).map((r) => [r[0], r[1], r[2], r[6]]), [
    ['HHL-1', '14-Dec-2026', 'A, B', 90], ['HHL-1', '15-Dec-2026', 'A, B', 90], ['HHL-1', '16-Dec-2026', 'A, B', 90], ['HHL-1', 'TOTAL', '3 days', 270],
  ]);
  assert.equal(rows.length, 5 + LINES.length * (DATES.length + 1));
  assert.ok(!long.wb.SheetNames.some((n) => /HOURLY|DETAILED/.test(n)));
});

test('long range: one sheet per date, with that date only and its total', () => {
  const rows = XLSX.utils.sheet_to_json<(string | number)[]>(long.wb.Sheets['15-Dec-2026'], { header: 1 });
  assert.equal(rows[1][0], 'LINE SUMMARY — 15-Dec-2026');
  assert.deepEqual([rows[3][0], rows[3][1], rows[3][5], rows[3][6]], ['TOTAL', '5 lines', 450, 500]);
  assert.deepEqual(rows.slice(5).map((r) => r[0]), LINES);
});

test('hourly totals match the summary', () => {
  const ws = short.wb.Sheets['HOURLY REPORT'];
  const s = sample().summary;
  assert.deepEqual([ws.H4.v, ws.I4.v, ws.J4.v, ws.K4.v], [s.plannedTotal, s.totalProduction, s.efficiency, s.rejections]);
});

test('summary + all nine dashboard charts, each pointing at its own table', () => {
  assert.equal(short.charts.length, 10);
  const ws = short.wb.Sheets['GRAPHICAL ANALYSIS'];
  const decode = (t: string) => t.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
  for (const xml of short.charts) {
    const refs = [...xml.matchAll(/<c:f>'GRAPHICAL ANALYSIS'!([^<]+)<\/c:f><c:(?:str|num)Cache>(.*?)<\/c:(?:str|num)Cache>/g)];
    assert.ok(refs.length >= 3);
    for (const [, ref, cache] of refs) {
      const range = XLSX.utils.decode_range(ref.replace(/\$/g, ''));
      const cells = Array.from({ length: range.e.r - range.s.r + 1 }, (_, i) => String(ws[XLSX.utils.encode_cell({ r: range.s.r + i, c: range.s.c })].v));
      assert.deepEqual([...cache.matchAll(/<c:v>(.*?)<\/c:v>/g)].map((m) => decode(m[1])), cells, ref);
    }
  }
});

test('charts do not overlap each other', () => {
  const xml = strFromU8(short.files['xl/drawings/drawing1.xml']);
  const spans = [...xml.matchAll(/<xdr:row>(\d+)<.*?cy="(\d+)"/g)].map((m) => [Number(m[1]), Number(m[1]) + Number(m[2]) / 9525 / 20]);
  spans.forEach(([top], i) => { if (i) assert.ok(top > spans[i - 1][1], `chart ${i + 1}`); });
});

test('empty sections and a single day', () => {
  const input = sample();
  const day = open({
    ...input,
    graphData: { ...input.graphData, productionTrend: [{ date: DATES[0], produced: 10 }], otTrend: [{ date: DATES[0], hours: 0, lines: 0 }], rejectionsByPart: [], downtimeByReason: [], lossByReason: [], operatorDistribution: [] },
  }, 'report-day.xlsx');
  assert.equal(day.charts.length, 5);
  assert.ok(!day.charts.some((c) => c.includes('<c:lineChart>')), 'one day is a bar, not a trend line');
});

console.log(`\n${passed} checks passed`);
