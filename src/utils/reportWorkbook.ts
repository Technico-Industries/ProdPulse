// src/utils/reportWorkbook.ts
//
// Builds the Generate Report workbook: SUMMARY / GRAPHICAL ANALYSIS /
// DETAILED RECORDS / LINE SUMMARY / PART WISE - WELDING / HOURLY REPORT /
// HOURLY - <line> per line. Long-range reports have one sheet per date
// instead of the detailed and hourly ones. It only formats data the screen already has and
// never queries Firestore. Pure (no react-native import) so it can be checked
// from node — npm run test:report-workbook. Saving and sharing the file is
// reportExcelExport.ts.
//
// Every sheet starts with the company banner (writeBanner) and keeps its
// heading rows and heading columns frozen. So anything above a table's header
// row is always on screen: keep it short.
//
// Styling note: the plain `xlsx` package strips cell styles on write;
// `xlsx-js-style` is a drop-in fork that honours a cell's `.s` style object.
// Frozen panes and charts, which neither can write, are added by excelPackage.

import * as XLSX from 'xlsx-js-style';
import { writeWorkbook, type SheetChart, type SheetView } from './excelPackage';
import { buildGraphSheet, GRAPH_SHEET_NAME, type ExcelGraphData } from './reportGraphSheet';
import { COLOR, dataCellStyle, formatDateLabel, num, safe, setCell, STYLE, thinBorder, writeBanner } from './reportExcelStyle';

// ── Shapes this file needs — intentionally structural (not imported from
// GenerateReportScreen.tsx), so this stays a standalone, reusable helper.
// The screen's ProductionRecord/LineDayBreakdown rows already satisfy these
// once mapped to plain values (see the mapping done in the screen).

export interface ExcelFilters {
  fromDate: string;
  toDate: string;
  plant: string | null;
  workshop: string | null;
  division: string | null;
  lineName: string | null;
  partFilter: string | null;
  shiftFilter: string;
}

export interface ExcelSummary {
  totalProduction: number;
  plannedTotal: number;
  efficiency: number;
  lossParts: number;
  lossTimeMinutes: number;
  rejections: number;
  downtimeMinutes: number;
  count: number;
  // OT hours across the report's line-shifts (utils/otHours).
  otHours?: number;
}

export interface ExcelDetailRow {
  productionDate: string | null;
  shift: string | null;
  plant: string | null;
  workshop: string | null;
  division: string | null;
  lineName: string | null;
  partName: string | null;
  slot: string | null;
  produced: number | null;
  planned: number | null;
  lossParts: number | null;
  lossTimeMinutes: number | null;
  lossReason: string | null;
  rejections: number | null;
  downtimeMinutes: number;
  supervisorName: string | null;
  operatorCount: number;
  operatorNames: string;
}

export interface ExcelLineSummaryRow {
  lineName: string;
  dateLabel: string;
  shift: string | null;
  records: number;
  totalProduction: number;
  totalExpected: number;
  lossParts: number;
  lossTimeMinutes: number;
  rejections: number;
  downtimeMinutes: number;
  // The line's OT hours on that date + shift (utils/otHours).
  otHours?: number;
  operatorCount: number;
  operatorNames: string[];
}

// One line on one production date, all its shifts together.
export interface ExcelLineDayRow {
  date: string;
  shifts: string[];
  totalProduction: number;
  totalExpected: number;
  lossParts: number;
  lossTimeMinutes: number;
  rejections: number;
  downtimeMinutes: number;
  otHours: number;
}

// One line over the whole report period (long-range reports): its totals and
// the days they are made of, oldest first.
export interface ExcelLinePeriodRow extends Omit<ExcelLineDayRow, 'date' | 'shifts'> {
  lineId: string;
  lineName: string;
  plant: string | null;
  workshop: string | null;
  division: string | null;
  days: ExcelLineDayRow[];
}

// One row per already-loaded productionRecords doc — the raw material the
// HOURLY REPORT / HOURLY - <line> sheets group into hour buckets. Deliberately
// close to ExcelDetailRow's shape (same source, same screen-side mapping
// pattern) but keeps a few fields un-flattened (operatorNames as a list
// rather than a joined string, lossReason left as the resolved
// lossReasonLabel/deriveReasonFromStops chain rather than safe()'d text) so
// this file can de-duplicate/combine them correctly *per hour group* instead
// of per record. `lossParts` is expected to already carry the same
// `r.lossParts ?? Math.max(0, expectedParts - producedThisSlot)` fallback the
// screen's SUMMARY/BY LINE aggregates use — that's what lets hourly totals
// reconcile with the SUMMARY sheet (the flat DETAILED RECORDS sheet, by
// contrast, intentionally shows the raw un-fallback-applied value and is
// left untouched).
export interface ExcelHourlySourceRow {
  productionDate: string | null;
  shift: string | null;
  lineName: string | null;
  partName: string | null;
  // Minutes-since-midnight-of-shift-start, same "abs minutes" convention
  // RecordProductionScreen stamps onto every slot (SHIFT_A_START = 7*60,
  // SHIFT_B_START = 19*60, can run past 1440 for an overnight Shift B).
  // null when a record genuinely has no slot timing.
  slotStartMinutesAbs: number | null;
  slotEndMinutesAbs: number | null;
  // Nominal clock hour the slot belongs to (records saved after the lunch
  // schedule fix). The 1–2 PM slot starts at 12:45, so its own start would
  // floor into the 12 PM bucket — this keeps it in 1 PM. null on older records.
  hourStartMinutesAbs?: number | null;
  planned: number;
  produced: number;
  lossParts: number;
  lossTimeMinutes: number;
  lossReason: string | null;
  rejections: number;
  downtimeMinutes: number;
  supervisorName: string | null;
  operatorNames: string[];
}
// Mirrors RecordProductionScreen's own `formatAbsMinutesToAmPm` — same
// "abs minutes" convention, reimplemented locally rather than imported
// since this file is intentionally standalone (see the shapes note above).
function formatAbsMinutesToAmPm(mAbs: number): string {
  const m = ((mAbs % 1440) + 1440) % 1440;
  const hh = Math.floor(m / 60);
  const mm = m % 60;
  const suffix = hh >= 12 ? 'PM' : 'AM';
  const hour12 = hh % 12 === 0 ? 12 : hh % 12;
  return `${String(hour12).padStart(2, '0')}:${String(mm).padStart(2, '0')} ${suffix}`;
}

// RecordProductionScreen builds slots as (up to) 60 wall-clock-minute
// windows starting exactly on the shift's start minute (7:00 for Shift A,
// 19:00 for Shift B), so flooring a slot's own start to the hour recovers
// the same hourly window the app already works in — including for the
// partial first/changeover-split slots, whose start still falls inside the
// hour it belongs to.
function hourBucketStart(slotStartMinutesAbs: number | null): number | null {
  if (typeof slotStartMinutesAbs !== 'number' || isNaN(slotStartMinutesAbs)) return null;
  return Math.floor(slotStartMinutesAbs / 60) * 60;
}

// `firstStartAbs` is the earliest slot start recorded in the hour: when it
// falls inside the hour (a session whose production started mid-hour, e.g.
// 14:15), the label starts there instead of on the hour.
function hourRangeLabel(hourStartAbs: number | null, firstStartAbs: number | null = null): string {
  if (hourStartAbs == null) return '—';
  const from = firstStartAbs != null && firstStartAbs > hourStartAbs && firstStartAbs < hourStartAbs + 60
    ? firstStartAbs
    : hourStartAbs;
  return `${formatAbsMinutesToAmPm(from)} - ${formatAbsMinutesToAmPm(hourStartAbs + 60)}`;
}
type BuiltSheet = { ws: XLSX.WorkSheet; view: SheetView };

// "23-Jul-2026 to 25-Jul-2026  ·  Plant: Bawal 1  ·  Shift: A"
function filterText(filters: ExcelFilters): string {
  const picked: [string, string | null][] = [
    ['Plant', filters.plant], ['Workshop', filters.workshop], ['Division', filters.division],
    ['Line', filters.lineName], ['Part/Model', filters.partFilter], ['Shift', filters.shiftFilter],
  ];
  return [
    filters.fromDate === filters.toDate
      ? formatDateLabel(filters.fromDate)
      : `${formatDateLabel(filters.fromDate)} to ${formatDateLabel(filters.toDate)}`,
    ...picked.filter(([, v]) => !!v).map(([k, v]) => `${k}: ${v}`),
  ].join('  ·  ');
}

// ── Table sheets ─────────────────────────────────────────────────────────
// Banner, optional totals row, header row, zebra body with filters. Frozen
// below the header and after the first `freezeCols` heading columns.

type Column = { header: string; wch: number; fmt?: string };

function buildTableSheet(opts: {
  title: string;
  subtitle: string;
  columns: Column[];
  rows: (string | number)[][];
  freezeCols: number;
  // Written above the header row, so it stays visible while scrolling.
  totals?: (string | number)[];
  // Indexes into `rows` to highlight as subtotals.
  subtotalRows?: Set<number>;
}): BuiltSheet {
  const { title, subtitle, columns, rows, freezeCols, totals, subtotalRows } = opts;
  const ws: XLSX.WorkSheet = {};
  let r = writeBanner(ws, columns.length, title, subtitle);
  const heights = [...(ws['!rows'] ?? [])];

  if (totals) {
    totals.forEach((v, c) => setCell(ws, r, c, v, STYLE.totalRow, columns[c].fmt));
    heights[r] = { hpx: 22 };
    r++;
  }
  const headerRow = r;
  columns.forEach((col, c) => setCell(ws, headerRow, c, col.header, STYLE.tableHeader));
  heights[headerRow] = { hpx: 24 };
  rows.forEach((row, i) => {
    const style = subtotalRows?.has(i) ? STYLE.totalRow : dataCellStyle(i % 2 === 1);
    row.forEach((v, c) => setCell(ws, headerRow + 1 + i, c, v, style, columns[c].fmt));
  });

  const header = { s: { r: headerRow, c: 0 }, e: { r: headerRow, c: columns.length - 1 } };
  ws['!ref'] = XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: headerRow + rows.length, c: columns.length - 1 } });
  // `wch` is the minimum; long names widen their column, less so for the
  // frozen ones, which must leave room for the scrolling part.
  ws['!cols'] = columns.map(({ wch }, c) => {
    const longest = rows.reduce((n, row) => Math.max(n, typeof row[c] === 'string' ? row[c].length : 0), 0);
    return { wch: Math.max(wch, Math.min(longest + 2, c < freezeCols ? 24 : 45)) };
  });
  ws['!rows'] = heights;
  ws['!autofilter'] = { ref: XLSX.utils.encode_range(header) };
  return { ws, view: { freezeRows: headerRow + 1, freezeCols } };
}

const INT = '#,##0';
const PCT = '0.0"%"';
const MIN = '#,##0" min"';
const HOURS = '0.0" h"';
const efficiencyPct = (produced: number, planned: number) => (planned > 0 ? Math.round((produced / planned) * 1000) / 10 : 0);

// ── SUMMARY sheet ────────────────────────────────────────────────────────

function buildSummarySheet(filters: ExcelFilters, summary: ExcelSummary): BuiltSheet {
  const ws: XLSX.WorkSheet = {};
  const bannerRows = writeBanner(
    ws, 4, 'PRODUCTION REPORT',
    `${formatDateLabel(filters.fromDate)} to ${formatDateLabel(filters.toDate)}`
  );
  let r = bannerRows + 1;

  // Filter information — clean 4-column Label | Value | Label | Value grid.
  const filterPairs: [string, string][] = [
    ['Plant', safe(filters.plant)],
    ['Workshop', safe(filters.workshop)],
    ['Division', safe(filters.division)],
    ['Line', safe(filters.lineName)],
    ['Part/Model', safe(filters.partFilter)],
    ['Shift', safe(filters.shiftFilter)],
  ];
  for (let i = 0; i < filterPairs.length; i += 2) {
    const [label1, value1] = filterPairs[i];
    const [label2, value2] = filterPairs[i + 1];
    setCell(ws, r, 0, label1, STYLE.filterLabel);
    setCell(ws, r, 1, value1, STYLE.filterValue);
    setCell(ws, r, 2, label2, STYLE.filterLabel);
    setCell(ws, r, 3, value2, STYLE.filterValue);
    r++;
  }
  r += 2; // spacing before summary section

  // PRODUCTION SUMMARY — section heading across the table width,
  // then a bold Metric | Value header and the KPI rows.
  setCell(ws, r, 0, 'PRODUCTION SUMMARY', { ...STYLE.sectionHeading, alignment: { horizontal: 'left', vertical: 'center', indent: 1 } });
  setCell(ws, r, 1, '', STYLE.sectionHeading);
  r++;

  setCell(ws, r, 0, 'Metric', STYLE.tableHeader);
  setCell(ws, r, 1, 'Value', STYLE.tableHeader);
  r++;

  const metrics: [string, number, string][] = [
    ['Total Produced', num(summary.totalProduction), INT],
    ['Planned', num(summary.plannedTotal), INT],
    ['Efficiency (%)', num(summary.efficiency), PCT],
    ['Loss Parts', num(summary.lossParts), INT],
    ['Time Loss (min)', num(summary.lossTimeMinutes), MIN],
    ['Rejections', num(summary.rejections), INT],
    ['Downtime (min)', num(summary.downtimeMinutes), MIN],
    ['OT Hours', num(summary.otHours ?? 0), HOURS],
    ['Slots Recorded', num(summary.count), INT],
  ];
  metrics.forEach(([label, value, fmt]) => {
    setCell(ws, r, 0, label, STYLE.metricLabel);
    setCell(ws, r, 1, value, STYLE.kpiValue, fmt);
    r++;
  });
  ws['!ref'] = XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: r - 1, c: 3 } });
  ws['!cols'] = [{ wch: 20 }, { wch: 26 }, { wch: 18 }, { wch: 24 }];
  return { ws, view: { freezeRows: bannerRows, freezeCols: 1 } };
}

// ── DETAILED RECORDS sheet ───────────────────────────────────────────────

function buildDetailedRecordsSheet(filters: ExcelFilters, rows: ExcelDetailRow[]): BuiltSheet {
  return buildTableSheet({
    title: 'DETAILED RECORDS',
    subtitle: filterText(filters),
    freezeCols: 6, // Production Date … Line
    columns: [
      { header: 'Production Date', wch: 17 }, { header: 'Shift', wch: 8 }, { header: 'Plant', wch: 10 },
      { header: 'Workshop', wch: 12 }, { header: 'Division', wch: 11 }, { header: 'Line', wch: 14 },
      { header: 'Part/Model', wch: 22 }, { header: 'Slot', wch: 20 }, { header: 'Produced', wch: 11, fmt: INT },
      { header: 'Planned', wch: 11, fmt: INT }, { header: 'Loss Parts', wch: 12, fmt: INT }, { header: 'Loss Time', wch: 12, fmt: MIN },
      { header: 'Loss Reason', wch: 24 }, { header: 'Rejections', wch: 13, fmt: INT }, { header: 'Downtime', wch: 12, fmt: MIN },
      { header: 'Supervisor', wch: 18 }, { header: 'Operator Count', wch: 17, fmt: INT }, { header: 'Operator Names', wch: 40 },
    ],
    rows: rows.map((r) => [
      safe(r.productionDate), safe(r.shift), safe(r.plant), safe(r.workshop), safe(r.division), safe(r.lineName),
      safe(r.partName), safe(r.slot), num(r.produced), num(r.planned), num(r.lossParts), num(r.lossTimeMinutes),
      safe(r.lossReason), num(r.rejections), num(r.downtimeMinutes), safe(r.supervisorName),
      num(r.operatorCount), safe(r.operatorNames),
    ]),
  });
}

// ── LINE SUMMARY sheet ───────────────────────────────────────────────────

function buildLineSummarySheet(filters: ExcelFilters, rows: ExcelLineSummaryRow[]): BuiltSheet {
  return buildTableSheet({
    title: 'LINE SUMMARY',
    subtitle: filterText(filters),
    freezeCols: 3, // Line, Date, Shift
    columns: [
      { header: 'Line', wch: 16 }, { header: 'Date', wch: 12 }, { header: 'Shift', wch: 8 }, { header: 'Records', wch: 11, fmt: INT },
      { header: 'Produced', wch: 11, fmt: INT }, { header: 'Planned', wch: 11, fmt: INT }, { header: 'Efficiency', wch: 12, fmt: PCT },
      { header: 'Loss Parts', wch: 12, fmt: INT }, { header: 'Loss Time', wch: 12, fmt: MIN }, { header: 'Rejections', wch: 13, fmt: INT },
      { header: 'Downtime', wch: 12, fmt: MIN }, { header: 'OT Hours', wch: 11, fmt: HOURS },
      { header: 'Operator Count', wch: 17, fmt: INT }, { header: 'Operator Names', wch: 40 },
    ],
    rows: rows.map((b) => [
      safe(b.lineName), safe(b.dateLabel), safe(b.shift), num(b.records), num(b.totalProduction),
      num(b.totalExpected), efficiencyPct(b.totalProduction, b.totalExpected), num(b.lossParts), num(b.lossTimeMinutes),
      num(b.rejections), num(b.downtimeMinutes), num(b.otHours ?? 0), num(b.operatorCount), safe(b.operatorNames.join(', ')),
    ]),
  });
}

type LineTotals = Omit<ExcelLineDayRow, 'date' | 'shifts'>;

const LINE_TOTAL_COLUMNS: Column[] = [
  { header: 'Plant', wch: 10 }, { header: 'Workshop', wch: 13 }, { header: 'Division', wch: 11 },
  { header: 'Produced', wch: 12, fmt: INT }, { header: 'Planned', wch: 12, fmt: INT }, { header: 'Efficiency', wch: 12, fmt: PCT },
  { header: 'Loss Parts', wch: 12, fmt: INT }, { header: 'Loss Time', wch: 13, fmt: MIN }, { header: 'Rejections', wch: 13, fmt: INT },
  { header: 'Downtime', wch: 13, fmt: MIN }, { header: 'OT Hours', wch: 12, fmt: HOURS },
];

const lineTotalValues = (t: LineTotals): (string | number)[] => [
  num(t.totalProduction), num(t.totalExpected), efficiencyPct(t.totalProduction, t.totalExpected), num(t.lossParts),
  num(t.lossTimeMinutes), num(t.rejections), num(t.downtimeMinutes), num(t.otHours),
];

function sumLineTotals(items: LineTotals[]): LineTotals {
  const sum = (k: keyof LineTotals) => items.reduce((a, t) => a + num(t[k]), 0);
  return {
    totalProduction: sum('totalProduction'), totalExpected: sum('totalExpected'), lossParts: sum('lossParts'),
    lossTimeMinutes: sum('lossTimeMinutes'), rejections: sum('rejections'), downtimeMinutes: sum('downtimeMinutes'), otHours: sum('otHours'),
  };
}

const counted = (n: number, noun: string) => `${n} ${noun}${n === 1 ? '' : 's'}`;

// Long-range reports: one row per line and date, then the line's total — no
// hours. Filtering on a line keeps its total; the grand total is on top.
function buildLinePeriodSheet(filters: ExcelFilters, lines: ExcelLinePeriodRow[]): BuiltSheet {
  const rows: (string | number)[][] = [];
  const subtotalRows = new Set<number>();
  lines.forEach((t) => {
    const place = [safe(t.plant), safe(t.workshop), safe(t.division)];
    t.days.forEach((d) => rows.push([safe(t.lineName), formatDateLabel(d.date), safe(d.shifts.join(', ')), ...place, ...lineTotalValues(d)]));
    subtotalRows.add(rows.length);
    rows.push([safe(t.lineName), 'TOTAL', counted(t.days.length, 'day'), ...place, ...lineTotalValues(t)]);
  });
  return buildTableSheet({
    title: 'LINE SUMMARY — DATE WISE',
    subtitle: filterText(filters),
    freezeCols: 6, // Line … Division
    columns: [{ header: 'Line', wch: 14 }, { header: 'Date', wch: 13 }, { header: 'Shift', wch: 9 }, ...LINE_TOTAL_COLUMNS],
    totals: ['GRAND TOTAL', counted(lines.length, 'line'), '', '', '', '', ...lineTotalValues(sumLineTotals(lines))],
    rows,
    subtotalRows,
  });
}

// Long-range reports: one sheet per production date — every line that ran
// that day, with the day's total on top.
function buildDateSheet(filters: ExcelFilters, date: string, lines: ExcelLinePeriodRow[]): BuiltSheet {
  const onDate = lines.flatMap((line) => line.days.filter((d) => d.date === date).map((day) => ({ line, day })));
  return buildTableSheet({
    title: `LINE SUMMARY — ${dateSheetName(date)}`,
    subtitle: filterText({ ...filters, fromDate: date, toDate: date }),
    freezeCols: 5, // Line … Division
    columns: [{ header: 'Line', wch: 14 }, { header: 'Shift', wch: 10 }, ...LINE_TOTAL_COLUMNS],
    totals: ['TOTAL', counted(onDate.length, 'line'), '', '', '', ...lineTotalValues(sumLineTotals(onDate.map((x) => x.day)))],
    rows: onDate.map(({ line, day }) => [
      safe(line.lineName), safe(day.shifts.join(', ')), safe(line.plant), safe(line.workshop), safe(line.division), ...lineTotalValues(day),
    ]),
  });
}

// "14-Dec-2026"; records without a production date share one sheet.
const dateSheetName = (date: string) => (/^\d{4}-\d{2}-\d{2}$/.test(date) ? formatDateLabel(date) : 'NO DATE');

// ── HOURLY REPORT / HOURLY - <line> sheets ──────────────────────────────
// Groups the same already-loaded records (via ExcelHourlySourceRow) into
// productionDate + shift + line + hour buckets. No new data source, no
// invented hours — a bucket only exists if at least one record's slot
// timing falls inside it; records with no usable slot timing land in a
// single "—" hour bucket per date/shift/line instead of being dropped, so
// nothing is silently lost.

type HourlyGroup = {
  productionDate: string | null;
  shift: string | null;
  lineName: string | null;
  hourStartAbs: number | null;
  // Earliest slotStartMinutesAbs among the group's records (see hourRangeLabel).
  firstStartAbs: number | null;
  partNames: Set<string>;
  planned: number;
  produced: number;
  lossParts: number;
  lossTimeMinutes: number;
  rejections: number;
  downtimeMinutes: number;
  supervisors: Set<string>;
  operators: Set<string>;
  reasons: Set<string>;
};

function aggregateHourly(rows: ExcelHourlySourceRow[]): HourlyGroup[] {
  const map = new Map<string, HourlyGroup>();
  rows.forEach((row) => {
    const hourStartAbs = typeof row.hourStartMinutesAbs === 'number'
      ? row.hourStartMinutesAbs
      : hourBucketStart(row.slotStartMinutesAbs);
    const key = [row.productionDate ?? '\u0000', row.shift ?? '\u0000', row.lineName ?? '\u0000', hourStartAbs ?? 'x'].join('__');
    let g = map.get(key);
    if (!g) {
      g = {
        productionDate: row.productionDate,
        shift: row.shift,
        lineName: row.lineName,
        hourStartAbs,
        firstStartAbs: null,
        partNames: new Set(),
        planned: 0,
        produced: 0,
        lossParts: 0,
        lossTimeMinutes: 0,
        rejections: 0,
        downtimeMinutes: 0,
        supervisors: new Set(),
        operators: new Set(),
        reasons: new Set(),
      };
      map.set(key, g);
    }
    if (typeof row.slotStartMinutesAbs === 'number' && !isNaN(row.slotStartMinutesAbs)) {
      g.firstStartAbs = g.firstStartAbs == null ? row.slotStartMinutesAbs : Math.min(g.firstStartAbs, row.slotStartMinutesAbs);
    }
    if (row.partName) g.partNames.add(row.partName);
    g.planned += row.planned;
    g.produced += row.produced;
    g.lossParts += row.lossParts;
    g.lossTimeMinutes += row.lossTimeMinutes;
    g.rejections += row.rejections;
    g.downtimeMinutes += row.downtimeMinutes;
    if (row.supervisorName) g.supervisors.add(row.supervisorName);
    row.operatorNames.forEach((n) => { if (n) g!.operators.add(n); });
    // lossReason may itself already be a comma-joined multi-reason string
    // (deriveReasonFromStops joins unique stop reasons) — split it back out
    // so combining across records in the same hour still de-duplicates
    // correctly instead of collecting "A, B" and "B, C" as two blobs.
    if (row.lossReason) {
      row.lossReason.split(',').map((s) => s.trim()).filter(Boolean).forEach((r) => g!.reasons.add(r));
    }
  });
  return Array.from(map.values());
}

// Date ascending, then Shift, then Hour ascending — buckets with no usable
// slot timing (hourStartAbs === null) sort last within their date+shift.
function sortHourlyGroups(groups: HourlyGroup[]): HourlyGroup[] {
  return [...groups].sort((a, b) => {
    const da = a.productionDate ?? '';
    const db = b.productionDate ?? '';
    if (da !== db) return da < db ? -1 : 1;
    const sa = a.shift ?? '';
    const sb = b.shift ?? '';
    if (sa !== sb) return sa < sb ? -1 : 1;
    const ha = a.hourStartAbs ?? Number.POSITIVE_INFINITY;
    const hb = b.hourStartAbs ?? Number.POSITIVE_INFINITY;
    if (ha !== hb) return ha - hb;
    return (a.lineName ?? '').localeCompare(b.lineName ?? '');
  });
}

function hourlyEfficiency(g: HourlyGroup): number {
  return g.planned > 0 ? Math.round((g.produced / g.planned) * 1000) / 10 : 0;
}

function hourlySupervisorText(g: HourlyGroup): string {
  return g.supervisors.size > 0 ? Array.from(g.supervisors).join(', ') : '—';
}

function hourlyOperatorsText(g: HourlyGroup): string {
  return g.operators.size > 0 ? Array.from(g.operators).join(', ') : '—';
}

function hourlyReasonText(g: HourlyGroup): string {
  if (g.reasons.size > 0) return Array.from(g.reasons).join(', ');
  return g.lossParts > 0 ? 'Unspecified' : '—';
}

function hourlyPartText(g: HourlyGroup): string {
  return g.partNames.size > 0 ? Array.from(g.partNames).join(', ') : '—';
}

// Excel sheet names: max 31 chars, no \ / ? * [ ] : — sanitize a line name
// into a safe, unique "HOURLY - <line>" sheet title.
function hourlySheetName(lineName: string, used: Set<string>): string {
  // Straight apostrophes too: the library doesn't escape them in the sheet's
  // filter reference, and Excel then refuses to open the file.
  const cleaned = lineName.replace(/[\\/?*[\]:]/g, '-').replace(/'/g, '’').trim() || 'Line';
  let base = `HOURLY - ${cleaned}`.slice(0, 31);
  let name = base;
  let n = 2;
  while (used.has(name.toUpperCase())) {
    const suffix = ` (${n})`;
    name = `${base.slice(0, 31 - suffix.length)}${suffix}`;
    n++;
  }
  used.add(name.toUpperCase());
  return name;
}
// Totals for the row above the hourly table. Built from the
// same hourly groups as the table below it (not re-derived from `records`),
// so there is exactly one calculation path and it can't drift from the
// table it summarizes. It's also, by construction, the same sums the
// screen's own `summary` uses — SUMMARY sheet totals should reconcile.
function hourlyKpis(groups: HourlyGroup[]) {
  let planned = 0, produced = 0, rejections = 0, lossParts = 0, lossTimeMinutes = 0, downtimeMinutes = 0;
  groups.forEach((g) => {
    planned += g.planned;
    produced += g.produced;
    rejections += g.rejections;
    lossParts += g.lossParts;
    lossTimeMinutes += g.lossTimeMinutes;
    downtimeMinutes += g.downtimeMinutes;
  });
  const efficiency = planned > 0 ? Math.round((produced / planned) * 1000) / 10 : 0;
  return {
    hours: groups.length,
    planned,
    produced,
    efficiency,
    rejections,
    lossParts: Math.round(lossParts),
    lossTimeMinutes: Math.round(lossTimeMinutes),
    downtimeMinutes: Math.round(downtimeMinutes),
  };
}
const HOURLY_VALUE_COLUMNS: Column[] = [
  { header: 'Planned', wch: 11, fmt: INT }, { header: 'Produced', wch: 11, fmt: INT }, { header: 'Efficiency', wch: 12, fmt: PCT },
  { header: 'Rejections', wch: 13, fmt: INT }, { header: 'Loss Parts', wch: 12, fmt: INT }, { header: 'Loss Time (min)', wch: 17, fmt: MIN },
  { header: 'Loss Reason', wch: 26 }, { header: 'Downtime (min)', wch: 17, fmt: MIN },
];

const hourlyValues = (g: HourlyGroup): (string | number)[] => [
  num(g.planned), num(g.produced), hourlyEfficiency(g), num(g.rejections), Math.round(g.lossParts),
  Math.round(g.lossTimeMinutes), hourlyReasonText(g), Math.round(g.downtimeMinutes),
];

// Sits right above the header, so each total is over its own column and stays
// visible while scrolling. `headingCount` is the number of non-value columns.
function hourlyTotals(groups: HourlyGroup[], headingCount: number): (string | number)[] {
  const k = hourlyKpis(groups);
  return [
    'TOTAL', `${k.hours} hrs`, ...Array.from({ length: headingCount - 2 }, () => ''),
    k.planned, k.produced, k.efficiency, k.rejections, k.lossParts, k.lossTimeMinutes, '', k.downtimeMinutes,
  ];
}

// ── HOURLY REPORT (all filtered lines) ───────────────────────────────────

function buildHourlyReportSheet(filters: ExcelFilters, hourlyRows: ExcelHourlySourceRow[]): BuiltSheet {
  const groups = sortHourlyGroups(aggregateHourly(hourlyRows));
  const headings: Column[] = [
    { header: 'Date', wch: 13 }, { header: 'Shift', wch: 9 }, { header: 'Line', wch: 14 }, { header: 'Hour', wch: 22 },
    { header: 'Part/Model', wch: 22 }, { header: 'Supervisor', wch: 20 }, { header: 'Operator(s)', wch: 28 },
  ];
  return buildTableSheet({
    title: 'HOURLY PRODUCTION REPORT',
    subtitle: filterText(filters),
    freezeCols: 4, // Date, Shift, Line, Hour
    columns: [...headings, ...HOURLY_VALUE_COLUMNS],
    totals: hourlyTotals(groups, headings.length),
    rows: groups.map((g) => [
      formatDateLabel(g.productionDate), safe(g.shift), safe(g.lineName), hourRangeLabel(g.hourStartAbs, g.firstStartAbs),
      hourlyPartText(g), hourlySupervisorText(g), hourlyOperatorsText(g), ...hourlyValues(g),
    ]),
  });
}

// ── HOURLY - <line> (one line only) ──────────────────────────────────────

function buildHourlyLineSheet(filters: ExcelFilters, lineName: string, lineHourlyRows: ExcelHourlySourceRow[]): BuiltSheet {
  const groups = sortHourlyGroups(aggregateHourly(lineHourlyRows));
  const partNames = Array.from(new Set(lineHourlyRows.map((r) => r.partName).filter((p): p is string => !!p)));
  const headings: Column[] = [
    { header: 'Date', wch: 13 }, { header: 'Shift', wch: 9 }, { header: 'Hour', wch: 22 },
    { header: 'Supervisor', wch: 20 }, { header: 'Operators', wch: 28 },
  ];
  return buildTableSheet({
    title: `HOURLY PRODUCTION REPORT — ${lineName}`,
    subtitle: filterText({ ...filters, lineName, partFilter: partNames.join(', ') || null }),
    freezeCols: 3, // Date, Shift, Hour
    columns: [...headings, ...HOURLY_VALUE_COLUMNS],
    totals: hourlyTotals(groups, headings.length),
    rows: groups.map((g) => [
      formatDateLabel(g.productionDate), safe(g.shift), hourRangeLabel(g.hourStartAbs, g.firstStartAbs),
      hourlySupervisorText(g), hourlyOperatorsText(g), ...hourlyValues(g),
    ]),
  });
}

// ── PART WISE - WELDING sheet ───────────────────────────────────────────
// Bawal 1 → Welding only (a line there can run several parts at once —
// utils/weldingMultiPart). One block per part: a row for every line that
// produced it, then the part's total; a grand total closes the sheet.
// Same already-loaded records as the other sheets, same lossParts fallback
// as the SUMMARY / HOURLY sheets, so the totals reconcile with them.

export interface ExcelPartWiseSourceRow {
  partName: string | null;
  lineName: string | null;
  division: string | null;
  productionDate: string | null;
  shift: string | null;
  planned: number;
  produced: number;
  lossParts: number;
  lossTimeMinutes: number;
  rejections: number;
  downtimeMinutes: number;
}

type PartWiseTotals = {
  slots: number;
  produced: number;
  planned: number;
  lossParts: number;
  lossTimeMinutes: number;
  rejections: number;
  downtimeMinutes: number;
  days: Set<string>;
  shifts: Set<string>;
  divisions: Set<string>;
};

const emptyPartWiseTotals = (): PartWiseTotals => ({
  slots: 0, produced: 0, planned: 0, lossParts: 0, lossTimeMinutes: 0, rejections: 0, downtimeMinutes: 0,
  days: new Set(), shifts: new Set(), divisions: new Set(),
});

function addPartWise(t: PartWiseTotals, r: ExcelPartWiseSourceRow) {
  t.slots += 1;
  t.produced += num(r.produced);
  t.planned += num(r.planned);
  t.lossParts += num(r.lossParts);
  t.lossTimeMinutes += num(r.lossTimeMinutes);
  t.rejections += num(r.rejections);
  t.downtimeMinutes += num(r.downtimeMinutes);
  if (r.productionDate) t.days.add(r.productionDate);
  if (r.shift) t.shifts.add(r.shift);
  if (r.division) t.divisions.add(r.division);
}

function mergePartWise(into: PartWiseTotals, t: PartWiseTotals) {
  into.slots += t.slots;
  into.produced += t.produced;
  into.planned += t.planned;
  into.lossParts += t.lossParts;
  into.lossTimeMinutes += t.lossTimeMinutes;
  into.rejections += t.rejections;
  into.downtimeMinutes += t.downtimeMinutes;
  t.days.forEach((d) => into.days.add(d));
  t.shifts.forEach((s) => into.shifts.add(s));
  t.divisions.forEach((d) => into.divisions.add(d));
}

const PART_WISE_HEADERS = [
  'Part/Model', 'Line', 'Division', 'Shift', 'Days', 'Slots', 'Produced', 'Planned',
  'Efficiency', 'Loss Parts', 'Loss Time', 'Rejections', 'Downtime',
];

const byName = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });

function buildPartWiseSheet(filters: ExcelFilters, rows: ExcelPartWiseSourceRow[]): BuiltSheet {
  const ws: XLSX.WorkSheet = {};
  const width = PART_WISE_HEADERS.length;
  let r = writeBanner(ws, width, 'PART WISE REPORT — WELDING (BAWAL 1)', filterText(filters));

  const headerRow = r;
  PART_WISE_HEADERS.forEach((h, c) => setCell(ws, r, c, h, STYLE.tableHeader));
  r++;

  // part → line → totals
  const byPart = new Map<string, Map<string, PartWiseTotals>>();
  rows.forEach((row) => {
    const part = row.partName?.trim() || 'Unknown part';
    const line = row.lineName?.trim() || 'Unknown line';
    const lines = byPart.get(part) ?? new Map<string, PartWiseTotals>();
    const t = lines.get(line) ?? emptyPartWiseTotals();
    addPartWise(t, row);
    lines.set(line, t);
    byPart.set(part, lines);
  });

  const eff = (t: PartWiseTotals) => (t.planned > 0 ? Math.round((t.produced / t.planned) * 1000) / 10 : 0);
  const grandStyle = {
    font: { bold: true, sz: 12, color: { rgb: COLOR.headerText } },
    fill: { patternType: 'solid', fgColor: { rgb: COLOR.navy } },
    alignment: { horizontal: 'center', vertical: 'center' },
    border: thinBorder,
  };
  const joined = (s: Set<string>) => (s.size ? Array.from(s).sort(byName).join(', ') : '—');
  const writeRow = (label: string, line: string, t: PartWiseTotals, style: any) => {
    const values: (string | number)[] = [
      label, line, joined(t.divisions), joined(t.shifts), t.days.size, t.slots, t.produced, t.planned,
      eff(t), t.lossParts, t.lossTimeMinutes, t.rejections, Math.round(t.downtimeMinutes * 100) / 100,
    ];
    const fmts = ['', '', '', '', '#,##0', '#,##0', '#,##0', '#,##0', '0.0"%"', '#,##0', '#,##0" min"', '#,##0', '#,##0" min"'];
    values.forEach((v, c) => setCell(ws, r, c, v, style, fmts[c] || undefined));
    r++;
  };

  const grand = emptyPartWiseTotals();
  Array.from(byPart.keys()).sort(byName).forEach((part) => {
    const lines = byPart.get(part)!;
    const partTotal = emptyPartWiseTotals();
    Array.from(lines.keys()).sort(byName).forEach((line, i) => {
      const t = lines.get(line)!;
      writeRow(part, line, t, dataCellStyle(i % 2 === 1));
      mergePartWise(partTotal, t);
      mergePartWise(grand, t);
    });
    writeRow(`Total — ${part}`, `${lines.size} line${lines.size === 1 ? '' : 's'}`, partTotal, STYLE.totalRow);
  });
  if (byPart.size) writeRow('GRAND TOTAL', `${byPart.size} part${byPart.size === 1 ? '' : 's'}`, grand, grandStyle);
  else {
    setCell(ws, r, 0, 'No welding production in the selected filters.', STYLE.subtitle);
    r++;
  }

  ws['!ref'] = XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: Math.max(headerRow, r - 1), c: width - 1 } });
  // Room for the "Total — <part>" rows.
  const longestPart = Math.max(0, ...Array.from(byPart.keys(), (part) => part.length));
  ws['!cols'] = [
    { wch: Math.max(26, Math.min(50, longestPart + 12)) }, { wch: 18 }, { wch: 12 }, { wch: 8 }, { wch: 7 }, { wch: 7 }, { wch: 11 }, { wch: 11 },
    { wch: 11 }, { wch: 11 }, { wch: 11 }, { wch: 11 }, { wch: 11 },
  ];
  return { ws, view: { freezeRows: headerRow + 1, freezeCols: 3 } }; // Part … Division
}
export interface ReportWorkbookInput {
  filters: ExcelFilters;
  summary: ExcelSummary;
  detailRows: ExcelDetailRow[];
  lineSummaryRows: ExcelLineSummaryRow[];
  // The screen's chart aggregates, for the GRAPHICAL ANALYSIS sheet.
  graphData: ExcelGraphData;
  // Optional — omitting it (or passing []) just skips the HOURLY sheets.
  hourlyRows?: ExcelHourlySourceRow[];
  // Optional — Bawal 1 Welding records only; the PART WISE - WELDING sheet
  // is added when there are any.
  partWiseRows?: ExcelPartWiseSourceRow[];
  // Optional — long-range reports. When given, LINE SUMMARY is date
  // wise per line, every date also gets its own sheet, and the DETAILED RECORDS and HOURLY sheets are left out.
  linePeriodRows?: ExcelLinePeriodRow[];
}

export function reportFileName(filters: ExcelFilters) {
  return `Production_Report_${filters.fromDate}_to_${filters.toDate}.xlsx`;
}

/** The complete .xlsx file. */
export function buildReportFile(input: ReportWorkbookInput): Uint8Array {
  const { filters, summary, detailRows, lineSummaryRows, graphData, hourlyRows = [], partWiseRows = [], linePeriodRows } = input;

  const wb = XLSX.utils.book_new();
  const views: Record<string, SheetView> = {};
  const charts: Record<string, SheetChart[]> = {};
  const add = (name: string, { ws, view }: BuiltSheet) => {
    XLSX.utils.book_append_sheet(wb, ws, name);
    views[name] = view;
  };

  add('SUMMARY', buildSummarySheet(filters, summary));

  const graph = buildGraphSheet(filterText(filters), summary, graphData);
  // No heading columns here — each section has its own table and chart.
  add(GRAPH_SHEET_NAME, { ws: graph.ws, view: { freezeRows: graph.headerRows, hideGridLines: true } });
  charts[GRAPH_SHEET_NAME] = graph.charts;

  if (linePeriodRows) {
    add('LINE SUMMARY', buildLinePeriodSheet(filters, linePeriodRows));
  } else {
    add('DETAILED RECORDS', buildDetailedRecordsSheet(filters, detailRows));
    add('LINE SUMMARY', buildLineSummarySheet(filters, lineSummaryRows));
  }
  if (partWiseRows.length > 0) add('PART WISE - WELDING', buildPartWiseSheet(filters, partWiseRows));

  if (linePeriodRows) {
    const dates = Array.from(new Set(linePeriodRows.flatMap((t) => t.days.map((d) => d.date)))).sort();
    dates.forEach((date) => add(dateSheetName(date), buildDateSheet(filters, date, linePeriodRows)));
  }

  if (!linePeriodRows && hourlyRows.length > 0) {
    add('HOURLY REPORT', buildHourlyReportSheet(filters, hourlyRows));

    // One sheet per line actually present in the filtered data — never
    // invented, and alphabetically ordered (with numeric-aware comparison
    // so "HHL-2" sorts before "HHL-10") for a stable, readable tab order.
    const lineNames = Array.from(new Set(hourlyRows.map((r) => r.lineName).filter((n): n is string => !!n))).sort(byName);
    const usedSheetNames = new Set<string>(wb.SheetNames.map((n) => n.toUpperCase()));
    lineNames.forEach((lineName) => {
      const lineRows = hourlyRows.filter((r) => r.lineName === lineName);
      add(hourlySheetName(lineName, usedSheetNames), buildHourlyLineSheet(filters, lineName, lineRows));
    });
  }

  return writeWorkbook(wb, views, charts);
}
