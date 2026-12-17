// src/utils/reportExcelStyle.ts
//
// Cell styles and small sheet helpers shared by the Generate Report workbook
// builders (reportWorkbook.ts, reportGraphSheet.ts).

import * as XLSX from 'xlsx-js-style';

// Null/empty-safe display value — every cell goes through this or `num()`
// so a missing field never renders as "undefined"/"null" text in the sheet.
export const safe = (v: string | null | undefined) => (v === null || v === undefined || v === '' ? '—' : v);
export const num = (v: number | null | undefined) => (typeof v === 'number' && !isNaN(v) ? v : 0);

// Parses the screen's `YYYY-MM-DD` filter strings into `DD-MMM-YYYY` for
// display (e.g. "2026-07-23" -> "23-Jul-2026"). Built from string slicing
// rather than `Date` to avoid any local-timezone day-shift surprises.
const MONTH_ABBR = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export function formatDateLabel(iso: string | null | undefined): string {
  if (!iso) return '—';
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  if (!m) return iso;
  const monthIdx = parseInt(m[2], 10) - 1;
  if (monthIdx < 0 || monthIdx > 11) return iso;
  return `${m[3]}-${MONTH_ABBR[monthIdx]}-${m[1]}`;
}
// ── Professional report styling ──────────────────────────────────────────
// A small, consistent palette + a handful of reusable style presets, used
// across all sheets so the workbook reads as one designed report
// rather than three separately-formatted tables. `.s` is typed `any` by
// xlsx-js-style, so these are plain object literals mirroring the OpenXML
// style shape (font / fill / alignment / border).

export const COLOR = {
  navy: '1F3B57',
  steel: '2F5C8A',
  headerFill: '2F5C8A',
  headerText: 'FFFFFF',
  sectionFill: '1F3B57',
  sectionText: 'FFFFFF',
  labelFill: 'DCE6F1',
  zebraFill: 'F4F7FB',
  border: 'B7C4D4',
  bodyText: '222222',
  subtleText: '5B6B7C',
};

export const thinBorder = {
  top: { style: 'thin', color: { rgb: COLOR.border } },
  bottom: { style: 'thin', color: { rgb: COLOR.border } },
  left: { style: 'thin', color: { rgb: COLOR.border } },
  right: { style: 'thin', color: { rgb: COLOR.border } },
};

export const STYLE = {
  company: {
    font: { bold: true, sz: 26, color: { rgb: COLOR.sectionText } },
    fill: { patternType: 'solid', fgColor: { rgb: COLOR.navy } },
    alignment: { horizontal: 'left', vertical: 'center', indent: 1 },
  },
  title: {
    font: { bold: true, sz: 15, color: { rgb: COLOR.navy } },
    alignment: { horizontal: 'left', vertical: 'center', indent: 1 },
  },
  subtitle: {
    font: { italic: true, sz: 11, color: { rgb: COLOR.subtleText } },
    alignment: { horizontal: 'left', vertical: 'center', indent: 1 },
  },
  filterLabel: {
    font: { bold: true, sz: 11, color: { rgb: COLOR.navy } },
    fill: { patternType: 'solid', fgColor: { rgb: COLOR.labelFill } },
    alignment: { horizontal: 'left', vertical: 'center', indent: 1 },
    border: thinBorder,
  },
  filterValue: {
    font: { sz: 11, color: { rgb: COLOR.bodyText } },
    alignment: { horizontal: 'center', vertical: 'center' },
    border: thinBorder,
  },
  sectionHeading: {
    font: { bold: true, sz: 13, color: { rgb: COLOR.sectionText } },
    fill: { patternType: 'solid', fgColor: { rgb: COLOR.sectionFill } },
    alignment: { horizontal: 'center', vertical: 'center' },
  },
  tableHeader: {
    font: { bold: true, sz: 11, color: { rgb: COLOR.headerText } },
    fill: { patternType: 'solid', fgColor: { rgb: COLOR.headerFill } },
    alignment: { horizontal: 'center', vertical: 'center' },
    border: thinBorder,
  },
  totalRow: {
    font: { bold: true, sz: 11, color: { rgb: COLOR.navy } },
    fill: { patternType: 'solid', fgColor: { rgb: COLOR.labelFill } },
    alignment: { horizontal: 'center', vertical: 'center' },
    border: thinBorder,
  },
  metricLabel: {
    font: { bold: true, sz: 11, color: { rgb: COLOR.bodyText } },
    alignment: { horizontal: 'left', vertical: 'center', indent: 1 },
    border: thinBorder,
  },
  kpiValue: {
    font: { bold: true, sz: 12, color: { rgb: COLOR.navy } },
    alignment: { horizontal: 'center', vertical: 'center' },
    border: thinBorder,
  },
};

export function dataCellStyle(zebra: boolean) {
  return {
    font: { sz: 10.5, color: { rgb: COLOR.bodyText } },
    alignment: { horizontal: 'center', vertical: 'center', wrapText: false },
    border: thinBorder,
    ...(zebra ? { fill: { patternType: 'solid', fgColor: { rgb: COLOR.zebraFill } } } : {}),
  };
}

// Writes one styled cell at (r, c). `fmt` is an Excel number-format code
// (e.g. '#,##0' or '0.0"%"') applied only to numeric values.
export function setCell(ws: XLSX.WorkSheet, r: number, c: number, value: string | number, style?: any, fmt?: string) {
  const addr = XLSX.utils.encode_cell({ r, c });
  const cell: any = { v: value, t: typeof value === 'number' ? 'n' : 's' };
  if (fmt && typeof value === 'number') cell.z = fmt;
  if (style) cell.s = style;
  ws[addr] = cell;
}

// Applies a style to every already-populated cell in a header row (used
// after aoa_to_sheet, which creates cells but no styling).
export function styleHeaderRow(ws: XLSX.WorkSheet, rowIdx: number, colCount: number, style: any) {
  for (let c = 0; c < colCount; c++) {
    const addr = XLSX.utils.encode_cell({ r: rowIdx, c });
    if (ws[addr]) ws[addr].s = style;
  }
}

// Applies zebra-striped body styling to a block of already-populated data
// rows produced by aoa_to_sheet.
export function styleDataRows(ws: XLSX.WorkSheet, startRow: number, rowCount: number, colCount: number) {
  for (let i = 0; i < rowCount; i++) {
    const r = startRow + i;
    const style = dataCellStyle(i % 2 === 1);
    for (let c = 0; c < colCount; c++) {
      const addr = XLSX.utils.encode_cell({ r, c });
      if (ws[addr]) ws[addr].s = style;
    }
  }
}

// Applies a number format to one column across a block of data rows,
// without disturbing whatever style was already set on those cells.
export function setColumnNumFmt(ws: XLSX.WorkSheet, col: number, startRow: number, rowCount: number, fmt: string) {
  for (let i = 0; i < rowCount; i++) {
    const addr = XLSX.utils.encode_cell({ r: startRow + i, c: col });
    const cell = ws[addr];
    if (cell && cell.t === 'n') cell.z = fmt;
  }
}

export const COMPANY_NAME = 'Technico Industries Limited';

// The top of every sheet: company name, sheet title, then dates / filters.
// Left-aligned so it stays in view beside the frozen columns, and not merged:
// a merge across the edge of the frozen columns breaks scrolling and selecting
// (Google Sheets won't freeze at all). The text just runs over the blank cells.
// Returns the number of rows written — always inside the frozen rows.
export function writeBanner(ws: XLSX.WorkSheet, width: number, title: string, subtitle: string): number {
  const lines: [string, any][] = [[COMPANY_NAME, STYLE.company], [title, STYLE.title], [subtitle, STYLE.subtitle]];
  lines.forEach(([text, style], r) => {
    for (let c = 0; c < width; c++) setCell(ws, r, c, c === 0 ? text : '', style);
  });
  ws['!rows'] = [{ hpx: 46 }, { hpx: 26 }, { hpx: 20 }];
  return lines.length;
}
