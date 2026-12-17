// src/utils/reportGraphSheet.ts
//
// GRAPHICAL ANALYSIS sheet of the Generate Report export: the report summary
// and every chart of the screen's "View Charts" panel (WebReportCharts), as
// native Excel charts. Each section has its figures in a table on the left
// and the chart drawn from that table on the right.

import * as XLSX from 'xlsx-js-style';
import type { SheetChart } from './excelPackage';
import { dataCellStyle, formatDateLabel, setCell, STYLE, writeBanner } from './reportExcelStyle';
import type { ExcelSummary } from './reportWorkbook';

/** The same aggregates the screen hands to WebReportCharts. */
export interface ExcelGraphData {
  lineTotals: { lineName: string; produced: number; planned: number }[];
  productionTrend: { date: string; produced: number }[];
  otTrend: { date: string; hours: number; lines: number }[];
  lossByReason: { reason: string; parts: number; pct: number }[];
  downtimeByReason: { reason: string; minutes: number }[];
  rejectionsByPart: { part: string; rejections: number }[];
  productionByPart: { part: string; produced: number }[];
  operatorDistribution: { name: string; produced: number; slots: number }[];
}

export const GRAPH_SHEET_NAME = 'GRAPHICAL ANALYSIS';

// Same hues as the on-screen charts, stepped for a white background.
const COLOR = {
  blue: '257DE0', planned: 'A9B4C0', orange: 'F47230', violet: '6A4CE2', red: 'EC4647', amber: 'B87A00', average: '7C8793',
  good: '2E8B57', warn: 'C99700', serious: 'D96B27', critical: 'C93A3A',
};

const TABLE_COLS = 4;
const CHART_COL = 5;
const CHART_COLS = 12;
const COL_PX = 64;
// The width Excel shows as COL_PX pixels (the library adds its own padding).
const CHART_COL_WCH = 8.31;
const ROW_PX = 20;
const CHART_W = CHART_COLS * COL_PX;
// Past this many bars a chart stops being readable; its table still lists all.
const MAX_BARS = 60;

const INT = '#,##0';
const PCT = '0.0"%"';
const HOURS = '0.0" h"';
const MIN = '#,##0" min"';

const pct1 = (part: number, total: number) => (total > 0 ? Math.round((part / total) * 1000) / 10 : 0);
const round1 = (n: number) => Math.round(n * 10) / 10;

// Same bands as the screen's "Efficiency by Line" chart.
function efficiencyStatus(pct: number) {
  if (pct >= 95) return { color: COLOR.good, text: 'On target' };
  if (pct >= 85) return { color: COLOR.warn, text: 'Near' };
  if (pct >= 70) return { color: COLOR.serious, text: 'Below' };
  return { color: COLOR.critical, text: 'Critical' };
}

type Section = {
  title: string;
  headline: string;
  headers: string[];
  formats: (string | undefined)[];
  rows: (string | number)[][];
  empty: string;
  // Absent → table only.
  chart?: {
    title?: string;
    axisTitle: string;
    format: string;
    series: { col: number; color: string; pointColors?: string[]; dashed?: boolean; labels?: boolean }[];
    trend?: boolean;
    /** Chart only the first n rows (default: all, up to MAX_BARS). */
    rows?: number;
    axisMax?: number;
  };
};

export function buildGraphSheet(
  subtitle: string,
  summary: ExcelSummary,
  data: ExcelGraphData
): { ws: XLSX.WorkSheet; charts: SheetChart[]; headerRows: number } {
  const ws: XLSX.WorkSheet = {};
  const merges: XLSX.Range[] = [];
  const charts: SheetChart[] = [];
  const width = CHART_COL + CHART_COLS;
  const headerRows = writeBanner(ws, merges, width, 'GRAPHICAL ANALYSIS', subtitle);
  let r = headerRows + 1;

  const addSection = (s: Section) => {
    for (let c = 0; c < width; c++) setCell(ws, r, c, '', STYLE.sectionHeading);
    setCell(ws, r, 0, `${s.title}  —  ${s.headline}`, { ...STYLE.sectionHeading, alignment: { horizontal: 'left', vertical: 'center', indent: 1 } });
    merges.push({ s: { r, c: 0 }, e: { r, c: width - 1 } });
    r++;

    if (s.rows.length === 0) {
      setCell(ws, r, 0, s.empty, { ...STYLE.subtitle, alignment: { horizontal: 'left', vertical: 'center', indent: 1 } });
      merges.push({ s: { r, c: 0 }, e: { r, c: width - 1 } });
      r += 3;
      return;
    }

    const top = r;
    s.headers.forEach((h, c) => setCell(ws, top, c, h, STYLE.tableHeader));
    s.rows.forEach((row, i) => {
      const style = dataCellStyle(i % 2 === 1);
      row.forEach((v, c) =>
        setCell(ws, top + 1 + i, c, v, c === 0 ? { ...style, alignment: { ...style.alignment, horizontal: 'left', indent: 1 } } : style, s.formats[c])
      );
    });

    let chartRows = 0;
    if (s.chart) {
      const ch = s.chart;
      // One day is a single value, not a trend — drawn as a bar.
      const line = !!ch.trend && s.rows.length > 1;
      const all = ch.rows ?? s.rows.length;
      const count = line ? all : Math.min(all, MAX_BARS);
      const rows = s.rows.slice(0, count);
      const series = ch.trend && !line ? ch.series.filter((x) => !x.dashed) : ch.series;
      const height = line ? 320 : Math.max(220, 110 + count * (series.length > 1 ? 36 : 24));
      charts.push({
        title: `${ch.title ?? s.title}${count < all ? ` (top ${count} of ${all})` : ''}`,
        kind: line ? 'line' : 'bar',
        firstRow: top + 1,
        categoryCol: 0,
        categories: rows.map((row) => String(row[0])),
        series: series.map((x) => ({
          name: s.headers[x.col],
          col: x.col,
          values: rows.map((row) => Number(row[x.col])),
          color: x.color,
          pointColors: x.pointColors?.slice(0, count),
          dashed: x.dashed,
          // Every bar is labelled; a long trend would just be a wall of numbers.
          labels: x.labels ?? (!line || (!x.dashed && count <= 14)),
        })),
        format: ch.format,
        axisTitle: ch.axisTitle,
        axisMax: ch.axisMax,
        anchor: { row: top, col: CHART_COL },
        width: CHART_W,
        height,
      });
      chartRows = Math.ceil(height / ROW_PX);
    }
    r = top + Math.max(s.rows.length + 1, chartRows) + 2;
  };

  // ── Summary cards
  const piecesRows: (string | number)[][] = [
    ['Planned', summary.plannedTotal],
    ['Total Produced', summary.totalProduction],
    ['Loss Parts', summary.lossParts],
    ['Rejections', summary.rejections],
  ];
  const sectionStart = r;
  addSection({
    title: 'Report Summary',
    headline: `${summary.efficiency}% efficiency`,
    headers: ['Metric', 'Pieces'],
    formats: [undefined, INT],
    rows: piecesRows,
    empty: '',
    chart: {
      title: 'Planned, Produced, Loss and Rejections',
      axisTitle: 'Pieces', format: INT,
      series: [{ col: 1, color: COLOR.blue, pointColors: [COLOR.planned, COLOR.blue, COLOR.orange, COLOR.red] }],
    },
  });
  // The cards that aren't piece counts go under them, beside the same chart.
  const others: [string, number, string][] = [
    ['Efficiency', summary.efficiency, PCT],
    ['Time Loss', summary.lossTimeMinutes, MIN],
    ['Downtime', summary.downtimeMinutes, MIN],
    ['OT Hours', summary.otHours ?? 0, HOURS],
    ['Slots Recorded', summary.count, INT],
  ];
  const othersTop = sectionStart + 2 + piecesRows.length;
  setCell(ws, othersTop, 0, 'Metric', STYLE.tableHeader);
  setCell(ws, othersTop, 1, 'Value', STYLE.tableHeader);
  others.forEach(([label, value, fmt], i) => {
    const style = dataCellStyle(i % 2 === 1);
    setCell(ws, othersTop + 1 + i, 0, label, { ...style, alignment: { ...style.alignment, horizontal: 'left', indent: 1 } });
    setCell(ws, othersTop + 1 + i, 1, value, style, fmt);
  });
  r = Math.max(r, othersTop + others.length + 3);

  // ── Production vs Planned
  const lines = [...data.lineTotals].sort((a, b) => b.planned - a.planned || a.lineName.localeCompare(b.lineName));
  const met = (l: { produced: number; planned: number }) => l.planned > 0 && l.produced >= l.planned;
  addSection({
    title: 'Production vs Planned',
    headline: `${lines.filter(met).length} of ${lines.length} lines met target`,
    headers: ['Line', 'Produced', 'Planned', 'Target'],
    formats: [undefined, INT, INT, undefined],
    rows: lines.map((l) => [l.lineName, l.produced, l.planned, met(l) ? '✓ Met' : '✗ Short']),
    empty: 'No line data for this selection.',
    chart: { axisTitle: 'Pieces', format: INT, series: [{ col: 1, color: COLOR.blue }, { col: 2, color: COLOR.planned }] },
  });

  // ── Production Trend
  const produced = data.productionTrend.reduce((a, t) => a + t.produced, 0);
  const days = data.productionTrend.length;
  addSection({
    title: 'Production Trend',
    headline: `${Math.round(produced).toLocaleString('en-US')} pcs over ${days} day${days === 1 ? '' : 's'}`,
    headers: ['Date', 'Produced', 'Daily average'],
    formats: [undefined, INT, INT],
    rows: data.productionTrend.map((t) => [formatDateLabel(t.date), t.produced, round1(produced / days)]),
    empty: 'No production data for this selection.',
    chart: { trend: true, axisTitle: 'Pieces', format: INT, series: [{ col: 1, color: COLOR.blue }, { col: 2, color: COLOR.average, dashed: true }] },
  });

  // ── OT Trend
  const ot = data.otTrend.reduce((a, t) => a + t.hours, 0);
  const otDays = data.otTrend.filter((t) => t.hours > 0).length;
  addSection({
    title: 'OT Trend',
    headline: `${round1(ot)} h total OT, ${otDays} day${otDays === 1 ? '' : 's'} with OT`,
    headers: ['Date', 'OT hours', 'Daily average', 'Lines on OT'],
    formats: [undefined, HOURS, HOURS, INT],
    rows: ot > 0 ? data.otTrend.map((t) => [formatDateLabel(t.date), t.hours, round1(ot / data.otTrend.length), t.lines]) : [],
    empty: 'No overtime was run in this selection.',
    chart: { trend: true, axisTitle: 'OT hours', format: HOURS, series: [{ col: 1, color: COLOR.amber }, { col: 2, color: COLOR.average, dashed: true }] },
  });

  // ── Efficiency by Line
  const eff = lines.map((l) => ({ name: l.lineName, pct: pct1(l.produced, l.planned) })).sort((a, b) => b.pct - a.pct);
  const plannedAll = lines.reduce((a, l) => a + l.planned, 0);
  addSection({
    title: 'Efficiency by Line',
    headline: `${pct1(lines.reduce((a, l) => a + l.produced, 0), plannedAll)}% overall  (target 100%)`,
    headers: ['Line', 'Efficiency', 'Status'],
    formats: [undefined, PCT, undefined],
    rows: eff.map((e) => [e.name, e.pct, efficiencyStatus(e.pct).text]),
    empty: 'No line data for this selection.',
    chart: {
      title: 'Efficiency by Line  (green ≥ 95%, yellow 85–94%, orange 70–84%, red < 70%)',
      axisTitle: 'Produced ÷ Planned', format: PCT,
      // At least 0–100%, so a low result can't look like a full bar; a little
      // headroom keeps the label outside the bar.
      axisMax: eff.some((e) => e.pct > 100) ? undefined : 110,
      series: [{ col: 1, color: COLOR.blue, pointColors: eff.map((e) => efficiencyStatus(e.pct).color) }],
    },
  });

  // ── Loss / Downtime / Rejections
  const loss = data.lossByReason.reduce((a, l) => a + l.parts, 0);
  addSection({
    title: 'Loss Analysis',
    headline: `${Math.round(loss).toLocaleString('en-US')} parts lost`,
    headers: ['Reason', 'Loss parts', '% of loss'],
    formats: [undefined, INT, PCT],
    rows: data.lossByReason.map((l) => [l.reason, l.parts, l.pct]),
    empty: 'No loss recorded for this selection.',
    chart: { axisTitle: 'Loss parts', format: INT, series: [{ col: 1, color: COLOR.orange }] },
  });

  const downtime = data.downtimeByReason.reduce((a, d) => a + d.minutes, 0);
  addSection({
    title: 'Downtime Analysis',
    headline: `${downtime.toLocaleString('en-US')} min stopped`,
    headers: ['Stop reason', 'Minutes', '% of downtime'],
    formats: [undefined, INT, PCT],
    rows: data.downtimeByReason.map((d) => [d.reason, d.minutes, pct1(d.minutes, downtime)]),
    empty: 'No stops recorded for this selection.',
    chart: { axisTitle: 'Minutes', format: INT, series: [{ col: 1, color: COLOR.violet }] },
  });

  const rejections = data.rejectionsByPart.reduce((a, p) => a + p.rejections, 0);
  addSection({
    title: 'Rejection Analysis',
    headline: `${rejections.toLocaleString('en-US')} rejected`,
    headers: ['Part/Model', 'Rejections', '% of rejections'],
    formats: [undefined, INT, PCT],
    rows: data.rejectionsByPart.map((p) => [p.part, p.rejections, pct1(p.rejections, rejections)]),
    empty: 'No rejections recorded for this selection.',
    chart: { axisTitle: 'Rejected pieces', format: INT, series: [{ col: 1, color: COLOR.red }] },
  });

  // ── Parts / Operators
  const partCount = data.productionByPart.length;
  addSection({
    title: 'Part-wise Production',
    headline: `${partCount} part${partCount === 1 ? '' : 's'}`,
    headers: ['Part/Model', 'Produced', '% of output'],
    formats: [undefined, INT, PCT],
    rows: data.productionByPart.map((p) => [p.part, p.produced, pct1(p.produced, produced)]),
    empty: 'No production data for this selection.',
    chart: { axisTitle: 'Pieces', format: INT, series: [{ col: 1, color: COLOR.blue }] },
  });

  const opCount = data.operatorDistribution.length;
  addSection({
    title: 'Operator Distribution',
    headline: `${opCount} operator${opCount === 1 ? '' : 's'}  (a slot's full output counts for every operator on it)`,
    headers: ['Operator', 'Produced', 'Slots', 'Pcs per slot'],
    formats: [undefined, INT, INT, '#,##0.0'],
    rows: data.operatorDistribution.map((o) => [o.name, o.produced, o.slots, o.slots > 0 ? round1(o.produced / o.slots) : 0]),
    empty: 'No operator data for this selection.',
    chart: { axisTitle: 'Pieces', format: INT, series: [{ col: 1, color: COLOR.blue }] },
  });

  ws['!ref'] = XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r, c: width - 1 } });
  ws['!merges'] = merges;
  ws['!cols'] = [
    { wch: 42 },
    ...Array.from({ length: TABLE_COLS - 1 }, () => ({ wch: 16 })),
    { wch: 3 },
    ...Array.from({ length: CHART_COLS }, () => ({ wch: CHART_COL_WCH })),
  ];
  return { ws, charts, headerRows };
}
