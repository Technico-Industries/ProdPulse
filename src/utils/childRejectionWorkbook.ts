// src/utils/childRejectionWorkbook.ts
//
// Builds the child-part rejection month workbook. Pure (xlsx-js-style only,
// no React Native), so scripts/testChildRejection.ts can open the result.
//
// Tab 1 "<Process> Rejection" reproduces the source sheet ("Rejection
// Sheet.xlsx") from childPartLayouts/default: title rows, repeated header
// rows with the month's dates (two columns each) over A SHIFT / B SHIFT,
// merged Model / Category / Parts Code cells, and all part rows. A part that
// appears on several rows carries its quantity on its FIRST row only, so
// column and row totals never count it twice. A Total column and a TOTAL row
// are added at the end.
//
// Tab 2 "Summary by part": one row per unique child part with the same
// day × shift columns and totals.
//
// Parts found in the month's entries but missing from the layout or part list
// are appended under "Not in layout" so the totals always reconcile.

import * as XLSX from 'xlsx-js-style';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import {
  CHILD_SHIFTS,
  cellKey,
  partSupportsProcess,
  processLabel,
  type ChildPart,
  type ChildProcess,
  type LayoutRow,
  type MonthGrid,
} from './childRejection';

const FILL_HEADER = '95B3D7'; // the source sheet's header colour
const FILL_TITLE = 'DCE6F1';
const FILL_TOTAL = 'FCE4B6';
const FILL_REPEAT = 'F2F2F2';
const BORDER = 'A6A6A6';

const border = {
  top: { style: 'thin', color: { rgb: BORDER } },
  bottom: { style: 'thin', color: { rgb: BORDER } },
  left: { style: 'thin', color: { rgb: BORDER } },
  right: { style: 'thin', color: { rgb: BORDER } },
};

const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
export function monthTitle(month: string): string {
  const [y, m] = month.split('-').map(Number);
  return `${MONTH_NAMES[m - 1]} ${y}`;
}

// Excel serial for a local calendar date (what the source sheet stores).
function excelDate(key: string): number {
  const [y, m, d] = key.split('-').map(Number);
  return Date.UTC(y, m - 1, d) / 86_400_000 + 25_569;
}

const swapProcess = (text: string, label: string) => text.replace(/\b(plating|stamping|welding)\b/gi, label);

type Cell = XLSX.CellObject;
type Style = Record<string, unknown>;
type PartLayoutRow = Extract<LayoutRow, { kind: 'part' }>;

interface SheetBuilder {
  ws: XLSX.WorkSheet;
  merges: XLSX.Range[];
  row: number; // next 0-based row
}

function newSheet(): SheetBuilder {
  return { ws: {}, merges: [], row: 0 };
}

function put(b: SheetBuilder, r: number, c: number, v: string | number | null, s: Style = {}, z?: string) {
  const cell: Cell = v === null || v === '' ? { t: 's', v: '' } : typeof v === 'number' ? { t: 'n', v } : { t: 's', v };
  if (z) cell.z = z;
  (cell as any).s = s;
  b.ws[XLSX.utils.encode_cell({ r, c })] = cell;
}

const center = { horizontal: 'center', vertical: 'center', wrapText: true };
const headerStyle: Style = { font: { bold: true, sz: 10 }, fill: { patternType: 'solid', fgColor: { rgb: FILL_HEADER } }, alignment: center, border };
const titleStyle: Style = { font: { bold: true, sz: 12 }, fill: { patternType: 'solid', fgColor: { rgb: FILL_TITLE } }, alignment: { vertical: 'center' } };
const textStyle: Style = { font: { sz: 10 }, alignment: { vertical: 'center', wrapText: true }, border };
const codeStyle: Style = { font: { sz: 10 }, alignment: { horizontal: 'center', vertical: 'center', wrapText: true }, border };
const qtyStyle: Style = { font: { sz: 10 }, alignment: { horizontal: 'center', vertical: 'center' }, border };
const repeatStyle: Style = { ...qtyStyle, fill: { patternType: 'solid', fgColor: { rgb: FILL_REPEAT } } };
const totalStyle: Style = { font: { bold: true, sz: 10 }, fill: { patternType: 'solid', fgColor: { rgb: FILL_TOTAL } }, alignment: center, border };
const activeFill: Style = { fill: { patternType: 'solid', fgColor: { rgb: 'E2F0D9' } } };
const REPORT_PROCESSES: ChildProcess[] = ['plating', 'welding', 'stamping', 'bop'];

export interface WorkbookInput {
  plant: string;
  process: ChildProcess;
  month: string; // YYYY-MM
  layoutRows: LayoutRow[] | null; // null -> tab 1 falls back to the part list order
  parts: ChildPart[]; // all parts of the plant (any process)
  grid: MonthGrid;
  onlyWithRejections?: boolean;
}

export interface MultiProcessWorkbookInput {
  plant: string;
  month: string;
  layoutRows: LayoutRow[] | null;
  parts: ChildPart[];
  grids: Record<ChildProcess, MonthGrid>;
  onlyWithRejections?: boolean;
}

// Columns after the fixed ones: two per day, then Total.
function dayColumns(firstCol: number, grid: MonthGrid) {
  const cols: { key: string; col: number }[] = [];
  grid.days.forEach((d, i) => CHILD_SHIFTS.forEach((s, j) => cols.push({ key: cellKey(d, s), col: firstCol + i * 2 + j })));
  return { cols, totalCol: firstCol + grid.days.length * 2 };
}

function writeDateHeader(b: SheetBuilder, fixed: string[], grid: MonthGrid, firstCol: number) {
  const r = b.row;
  fixed.forEach((h, c) => {
    put(b, r, c, h, headerStyle);
    put(b, r + 1, c, '', headerStyle);
    b.merges.push({ s: { r, c }, e: { r: r + 1, c } });
  });
  grid.days.forEach((d, i) => {
    const c = firstCol + i * 2;
    put(b, r, c, excelDate(d), headerStyle, 'dd-mmm');
    put(b, r, c + 1, '', headerStyle);
    b.merges.push({ s: { r, c }, e: { r, c: c + 1 } });
    put(b, r + 1, c, 'A SHIFT', headerStyle);
    put(b, r + 1, c + 1, 'B SHIFT', headerStyle);
  });
  const { totalCol } = dayColumns(firstCol, grid);
  put(b, r, totalCol, 'Total', headerStyle);
  put(b, r + 1, totalCol, '', headerStyle);
  b.merges.push({ s: { r, c: totalCol }, e: { r: r + 1, c: totalCol } });
  b.row += 2;
}

function writeQtyCells(b: SheetBuilder, r: number, partNo: string | null, grid: MonthGrid, firstCol: number, style: Style, highlight = false) {
  const { cols, totalCol } = dayColumns(firstCol, grid);
  const row = partNo ? grid.byPart.get(partNo) : undefined;
  const cellStyle = highlight ? { ...style, ...activeFill } : style;
  for (const { key, col } of cols) {
    const q = row?.get(key) ?? 0;
    put(b, r, col, q, cellStyle);
  }
  const t = partNo ? grid.partTotal.get(partNo) ?? 0 : 0;
  put(b, r, totalCol, t, partNo ? { ...cellStyle, font: { bold: true, sz: 10 } } : cellStyle);
}

function writeTotalRow(b: SheetBuilder, labelCols: number, grid: MonthGrid, firstCol: number) {
  const r = b.row;
  for (let c = 0; c < labelCols; c++) put(b, r, c, c === 0 ? 'TOTAL' : '', totalStyle);
  b.merges.push({ s: { r, c: 0 }, e: { r, c: labelCols - 1 } });
  const { cols, totalCol } = dayColumns(firstCol, grid);
  for (const { key, col } of cols) {
    const q = grid.columnTotal.get(key) ?? 0;
    put(b, r, col, q > 0 ? q : '', totalStyle);
  }
  put(b, r, totalCol, grid.grandTotal, totalStyle);
  b.row++;
}

function finish(b: SheetBuilder, lastCol: number, widths: number[]) {
  b.ws['!ref'] = XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: Math.max(0, b.row - 1), c: lastCol } });
  b.ws['!merges'] = b.merges;
  b.ws['!cols'] = widths.map((wch) => ({ wch }));
  return b.ws;
}

// Runs of a merged column (model / category / assy) within consecutive part rows.
function mergeRuns(b: SheetBuilder, rows: { r: number; start: boolean }[], c: number) {
  let runStart: number | null = null;
  let prevR: number | null = null;
  const close = () => {
    if (runStart !== null && prevR !== null && prevR > runStart) b.merges.push({ s: { r: runStart, c }, e: { r: prevR, c } });
  };
  for (const { r, start } of rows) {
    if (start || prevR === null || r !== prevR + 1) {
      close();
      runStart = r;
    }
    prevR = r;
  }
  close();
}

// Preserve the source layout's titles and headers immediately before a shown
// part, while dropping parts whose monthly total is zero. Promote the first
// remaining item in each run so merged labels still render correctly.
function rowsWithRejections(rows: LayoutRow[], grid: MonthGrid): LayoutRow[] {
  const out: LayoutRow[] = [];
  let pending: LayoutRow[] = [];
  let previous: PartLayoutRow | null = null;
  let resetGroup = true;

  for (const row of rows) {
    if (row.kind !== 'part') {
      if (row.kind === 'title') pending = [row];
      else pending.push(row);
      if (row.kind === 'title' || row.kind === 'header') resetGroup = true;
      continue;
    }
    if ((grid.partTotal.get(row.partNo) ?? 0) === 0) continue;

    out.push(...pending);
    pending = [];
    const startsNewRun: boolean = resetGroup || !previous;
    const kept: PartLayoutRow = {
      ...row,
      modelStart: startsNewRun || row.model !== previous?.model,
      categoryStart: startsNewRun || row.category !== previous?.category,
      assyStart: startsNewRun || row.assy !== previous?.assy,
    };
    out.push(kept);
    previous = kept;
    resetGroup = false;
  }
  return out;
}

function layoutSheet(input: WorkbookInput): XLSX.WorkSheet {
  const { plant, process, month, grid } = input;
  const label = processLabel(process);
  const FIXED = ['S.No', 'Models', 'Category', 'Parts Code', 'Parts No', 'Parts Name'];
  const firstCol = FIXED.length;
  const b = newSheet();
  const partByNo = new Map(input.parts.map((p) => [p.partNo, p]));

  // Without a stored layout, fall back to one row per part in sheet order.
  const sourceRows: LayoutRow[] =
    input.layoutRows ??
    input.parts
      .filter((p) => partSupportsProcess(p, process))
      .sort((a, z) => a.sortOrder - z.sortOrder)
      .map((p) => ({
        kind: 'part', sNo: '', section: p.sections[0] ?? '', model: p.models.join(' / '), category: p.category,
        assy: p.assyPartCodes.join(', '), partNo: p.partNo, partName: p.partName,
        modelStart: true, categoryStart: true, assyStart: true, first: true,
      }));
  const rows = input.onlyWithRejections ? rowsWithRejections(sourceRows, grid) : sourceRows;

  const firstPart = rows.find((r) => r.kind === 'part');
  const firstSection = firstPart && firstPart.kind === 'part' ? firstPart.section : '';
  const titleRow = (text: string) => {
    put(b, b.row, 0, text, titleStyle);
    for (let c = 1; c < firstCol; c++) put(b, b.row, c, '', titleStyle);
    b.merges.push({ s: { r: b.row, c: 0 }, e: { r: b.row, c: firstCol - 1 } });
    b.row++;
  };
  titleRow(`${firstSection} ${label}  Childe Parts Rejection — ${plant}, ${monthTitle(month)}`.trim());
  writeDateHeader(b, FIXED, grid, firstCol);

  const partRowsForMerge: { r: number; model: boolean; category: boolean; assy: boolean }[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (row.kind === 'title') {
      titleRow(swapProcess(row.text, label));
    } else if (row.kind === 'header') {
      writeDateHeader(b, FIXED, grid, firstCol);
      if (rows[i + 1]?.kind === 'blank') i++; // the shift row was written with the header
    } else if (row.kind === 'blank') {
      b.row++;
    } else {
      const r = b.row;
      const first = row.first && !seen.has(row.partNo);
      const hasRejections = (grid.partTotal.get(row.partNo) ?? 0) > 0;
      seen.add(row.partNo);
      const name = partByNo.get(row.partNo)?.partName || row.partName;
      const rowCodeStyle = hasRejections ? { ...codeStyle, ...activeFill } : codeStyle;
      const rowTextStyle = hasRejections ? { ...textStyle, ...activeFill } : textStyle;
      put(b, r, 0, row.sNo ? Number(row.sNo) || row.sNo : '', rowCodeStyle);
      put(b, r, 1, row.modelStart ? row.model : '', rowCodeStyle);
      put(b, r, 2, row.categoryStart ? row.category : '', rowCodeStyle);
      put(b, r, 3, row.assyStart ? row.assy : '', rowCodeStyle);
      put(b, r, 4, row.partNo, rowCodeStyle);
      put(b, r, 5, name, rowTextStyle);
      writeQtyCells(b, r, first ? row.partNo : null, grid, firstCol, first ? qtyStyle : repeatStyle, hasRejections);
      partRowsForMerge.push({ r, model: row.modelStart, category: row.categoryStart, assy: row.assyStart });
      b.row++;
    }
  }
  mergeRuns(b, partRowsForMerge.map((x) => ({ r: x.r, start: x.model })), 1);
  mergeRuns(b, partRowsForMerge.map((x) => ({ r: x.r, start: x.category })), 2);
  mergeRuns(b, partRowsForMerge.map((x) => ({ r: x.r, start: x.assy })), 3);

  const missing = [...grid.byPart.keys()].filter((p) => !seen.has(p)).sort();
  if (missing.length) {
    b.row++;
    titleRow('Not in layout (entered, but missing from the sheet layout)');
    for (const p of missing) {
      const r = b.row;
      for (let c = 0; c < 4; c++) put(b, r, c, '', codeStyle);
      put(b, r, 4, p, codeStyle);
      put(b, r, 5, partByNo.get(p)?.partName ?? '', textStyle);
      writeQtyCells(b, r, p, grid, firstCol, qtyStyle, true);
      b.row++;
    }
  }

  b.row++;
  writeTotalRow(b, firstCol, grid, firstCol);
  const { totalCol } = dayColumns(firstCol, grid);
  return finish(b, totalCol, [5, 12, 9.5, 14, 15.5, 40, ...grid.days.flatMap(() => [7, 7]), 9]);
}

function summarySheet(input: WorkbookInput): XLSX.WorkSheet {
  const { plant, process, month, grid } = input;
  const FIXED = ['Parts No', 'Parts Name', 'Models', 'Parts Code'];
  const firstCol = FIXED.length;
  const b = newSheet();
  put(b, 0, 0, `Summary by part — ${processLabel(process)} — ${plant}, ${monthTitle(month)}`, titleStyle);
  for (let c = 1; c < firstCol; c++) put(b, 0, c, '', titleStyle);
  b.merges.push({ s: { r: 0, c: 0 }, e: { r: 0, c: firstCol - 1 } });
  b.row = 1;
  writeDateHeader(b, FIXED, grid, firstCol);

  const parts = input.parts.filter((p) => partSupportsProcess(p, process)).sort((a, z) => a.sortOrder - z.sortOrder);
  const listed = new Set(parts.map((p) => p.partNo));
  const extra = [...grid.byPart.keys()].filter((p) => !listed.has(p)).sort();
  for (const p of parts) {
    const r = b.row;
    const hasRejections = (grid.partTotal.get(p.partNo) ?? 0) > 0;
    put(b, r, 0, p.partNo, hasRejections ? { ...codeStyle, ...activeFill } : codeStyle);
    put(b, r, 1, p.partName, hasRejections ? { ...textStyle, ...activeFill } : textStyle);
    put(b, r, 2, p.models.join(', ') || (p.sections[0] ? `${p.sections[0]} (no model)` : ''), hasRejections ? { ...textStyle, ...activeFill } : textStyle);
    put(b, r, 3, p.assyPartCodes.join(', '), hasRejections ? { ...codeStyle, ...activeFill } : codeStyle);
    writeQtyCells(b, r, p.partNo, grid, firstCol, qtyStyle, hasRejections);
    b.row++;
  }
  for (const p of extra) {
    const r = b.row;
    put(b, r, 0, p, codeStyle);
    put(b, r, 1, '(not in part list)', textStyle);
    put(b, r, 2, '', textStyle);
    put(b, r, 3, '', codeStyle);
    writeQtyCells(b, r, p, grid, firstCol, qtyStyle);
    b.row++;
  }
  writeTotalRow(b, firstCol, grid, firstCol);
  const { totalCol } = dayColumns(firstCol, grid);
  return finish(b, totalCol, [15.5, 40, 22, 18, ...grid.days.flatMap(() => [7, 7]), 9]);
}

export function buildChildRejectionWorkbook(input: WorkbookInput): XLSX.WorkBook {
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, layoutSheet(input), `${processLabel(input.process)} Rejection`.slice(0, 31));
  XLSX.utils.book_append_sheet(wb, summarySheet(input), 'Summary by part');
  return wb;
}

function overviewSheet(input: MultiProcessWorkbookInput): XLSX.WorkSheet {
  const b = newSheet();
  const headers = ['Date', ...REPORT_PROCESSES.map(processLabel), 'Total'];
  put(b, b.row, 0, `Child Part Rejection Overview — ${input.plant}, ${monthTitle(input.month)}`, titleStyle);
  for (let c = 1; c < headers.length; c++) put(b, b.row, c, '', titleStyle);
  b.merges.push({ s: { r: b.row, c: 0 }, e: { r: b.row, c: headers.length - 1 } });
  b.row++;

  headers.forEach((header, c) => put(b, b.row, c, header, headerStyle));
  b.row++;

  for (const day of input.grids.plating.days) {
    const r = b.row;
    put(b, r, 0, excelDate(day), codeStyle, 'dd-mmm');
    let dayTotal = 0;
    REPORT_PROCESSES.forEach((process, i) => {
      const grid = input.grids[process];
      const total = CHILD_SHIFTS.reduce((sum, shift) => sum + (grid.columnTotal.get(cellKey(day, shift)) ?? 0), 0);
      put(b, r, i + 1, total, qtyStyle);
      dayTotal += total;
    });
    put(b, r, headers.length - 1, dayTotal, totalStyle);
    b.row++;
  }

  const totalRow = b.row;
  put(b, totalRow, 0, 'MONTH TOTAL', totalStyle);
  let monthTotal = 0;
  REPORT_PROCESSES.forEach((process, i) => {
    const total = input.grids[process].grandTotal;
    put(b, totalRow, i + 1, total, totalStyle);
    monthTotal += total;
  });
  put(b, totalRow, headers.length - 1, monthTotal, totalStyle);
  b.row++;
  return finish(b, headers.length - 1, [15, ...headers.slice(1).map(() => 14)]);
}

// The monthly report needs one worksheet per process. Keep using layoutSheet
// for each tab so every sheet retains the imported source-sheet structure.
export function buildChildRejectionReportWorkbook(input: MultiProcessWorkbookInput): XLSX.WorkBook {
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, overviewSheet(input), 'Overview');
  for (const process of REPORT_PROCESSES) {
    const sheetInput: WorkbookInput = { ...input, process, grid: input.grids[process] };
    XLSX.utils.book_append_sheet(wb, layoutSheet(sheetInput), `${processLabel(process)} Rejection`.slice(0, 31));
  }
  return wb;
}

// xlsx-js-style does not write frozen panes itself. Add the standard worksheet
// view XML after it creates the workbook, keeping A:F and rows 1:3 visible.
export function writeChildRejectionWorkbookWithFrozenPanes(wb: XLSX.WorkBook): Uint8Array {
  const source = new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx' }));
  const files = unzipSync(source);
  const sheetViews = '<sheetViews><sheetView workbookViewId="0"><pane xSplit="6" ySplit="3" topLeftCell="G4" activePane="bottomRight" state="frozen"/><selection pane="bottomRight" activeCell="G4" sqref="G4"/></sheetView></sheetViews>';

  for (const [path, contents] of Object.entries(files)) {
    if (!/^xl\/worksheets\/sheet\d+\.xml$/.test(path)) continue;
    const xml = strFromU8(contents);
    const withFrozenPanes = /<sheetViews>[\s\S]*?<\/sheetViews>/.test(xml)
      ? xml.replace(/<sheetViews>[\s\S]*?<\/sheetViews>/, sheetViews)
      : xml.replace(/<worksheet[^>]*>/, `$&${sheetViews}`);
    files[path] = strToU8(withFrozenPanes);
  }
  return zipSync(files);
}

export function childRejectionFileName(plant: string, process: ChildProcess, month: string): string {
  return `Child_Rejection_${processLabel(process)}_${plant.replace(/\s+/g, '')}_${month}.xlsx`;
}

export function childRejectionReportFileName(plant: string, month: string): string {
  return `Child_Rejection_Report_${plant.replace(/\s+/g, '')}_${month}.xlsx`;
}
