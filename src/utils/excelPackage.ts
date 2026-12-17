// src/utils/excelPackage.ts
//
// Writes an xlsx-js-style workbook to bytes and adds the two things that
// library cannot write itself: frozen panes (it silently ignores `!views`)
// and native Excel charts. Both are added as standard SpreadsheetML /
// DrawingML parts after the library has produced the file. Pure — no
// react-native import, so it can be checked from plain node scripts.

import * as XLSX from 'xlsx-js-style';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';

export type SheetView = {
  /** Rows kept visible at the top / columns kept visible at the left. */
  freezeRows?: number;
  freezeCols?: number;
  hideGridLines?: boolean;
};

export type ChartSeries = {
  name: string;
  /** Column holding the values (0-based); rows come from the chart. */
  col: number;
  values: number[];
  color: string;
  /** Bar charts only: one colour per bar, overriding `color`. */
  pointColors?: string[];
  labels?: boolean;
  dashed?: boolean;
};

export type SheetChart = {
  title: string;
  kind: 'bar' | 'line';
  /** First data row (0-based) of the table on the same sheet. */
  firstRow: number;
  categoryCol: number;
  categories: string[];
  series: ChartSeries[];
  /** Number format of the axis and labels, e.g. '#,##0'. */
  format: string;
  axisTitle: string;
  axisMax?: number;
  /** Top-left cell (0-based) and size in pixels. */
  anchor: { row: number; col: number };
  width: number;
  height: number;
};

const EMU_PER_PX = 9525;
const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const REL_PKG = 'http://schemas.openxmlformats.org/package/2006/relationships';
const DML = 'http://schemas.openxmlformats.org/drawingml/2006';
const TEXT = '404B57';
const GRID = 'E3E8EE';

const esc = (s: string) =>
  s
    // Characters XML 1.0 forbids would make Excel "repair" the file.
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const solid = (rgb: string) => `<a:solidFill><a:srgbClr val="${rgb}"/></a:solidFill>`;
const textProps = (size: number, bold = false) =>
  `<c:txPr><a:bodyPr/><a:lstStyle/><a:p><a:pPr><a:defRPr sz="${size}" b="${bold ? 1 : 0}">${solid(TEXT)}</a:defRPr></a:pPr><a:endParaRPr lang="en-US"/></a:p></c:txPr>`;

function columnRef(sheetName: string, col: number, firstRow: number, count: number) {
  const c = XLSX.utils.encode_col(col);
  return esc(`'${sheetName.replace(/'/g, "''")}'!$${c}$${firstRow + 1}:$${c}$${firstRow + count}`);
}

function seriesXml(sheetName: string, chart: SheetChart, s: ChartSeries, index: number) {
  const count = chart.categories.length;
  const bar = chart.kind === 'bar';
  const shape = bar
    ? `<c:spPr>${solid(s.color)}</c:spPr><c:invertIfNegative val="0"/>`
    : `<c:spPr><a:ln w="${s.dashed ? 15875 : 25400}" cap="rnd">${solid(s.color)}${s.dashed ? '<a:prstDash val="dash"/>' : ''}<a:round/></a:ln></c:spPr>` +
      (s.dashed
        ? '<c:marker><c:symbol val="none"/></c:marker>'
        : `<c:marker><c:symbol val="circle"/><c:size val="7"/><c:spPr>${solid(s.color)}<a:ln w="9525">${solid('FFFFFF')}</a:ln></c:spPr></c:marker>`);
  const points = (bar ? s.pointColors ?? [] : [])
    .map((rgb, i) => `<c:dPt><c:idx val="${i}"/><c:invertIfNegative val="0"/><c:bubble3D val="0"/><c:spPr>${solid(rgb)}</c:spPr></c:dPt>`)
    .join('');
  const flags = (show: 0 | 1) =>
    `<c:showLegendKey val="0"/><c:showVal val="${show}"/><c:showCatName val="0"/><c:showSerName val="0"/><c:showPercent val="0"/><c:showBubbleSize val="0"/>`;
  const labels = s.labels
    ? `<c:dLbls><c:numFmt formatCode="${esc(chart.format)}" sourceLinked="0"/><c:spPr><a:noFill/><a:ln><a:noFill/></a:ln></c:spPr>${textProps(900, true)}<c:dLblPos val="${bar ? 'outEnd' : 't'}"/>${flags(1)}</c:dLbls>`
    : `<c:dLbls>${flags(0)}</c:dLbls>`;
  // Cached values let viewers that don't recalculate (previews, phones) draw it.
  const cats = chart.categories.map((v, i) => `<c:pt idx="${i}"><c:v>${esc(v)}</c:v></c:pt>`).join('');
  const vals = s.values.map((v, i) => `<c:pt idx="${i}"><c:v>${Number.isFinite(v) ? v : 0}</c:v></c:pt>`).join('');
  return (
    `<c:ser><c:idx val="${index}"/><c:order val="${index}"/>` +
    `<c:tx><c:strRef><c:f>${columnRef(sheetName, s.col, chart.firstRow - 1, 1)}</c:f><c:strCache><c:ptCount val="1"/><c:pt idx="0"><c:v>${esc(s.name)}</c:v></c:pt></c:strCache></c:strRef></c:tx>` +
    shape + points + labels +
    `<c:cat><c:strRef><c:f>${columnRef(sheetName, chart.categoryCol, chart.firstRow, count)}</c:f><c:strCache><c:ptCount val="${count}"/>${cats}</c:strCache></c:strRef></c:cat>` +
    `<c:val><c:numRef><c:f>${columnRef(sheetName, s.col, chart.firstRow, count)}</c:f><c:numCache><c:formatCode>General</c:formatCode><c:ptCount val="${count}"/>${vals}</c:numCache></c:numRef></c:val>` +
    (bar ? '' : '<c:smooth val="0"/>') +
    '</c:ser>'
  );
}

function chartXml(sheetName: string, chart: SheetChart): string {
  const bar = chart.kind === 'bar';
  const series = chart.series.map((s, i) => seriesXml(sheetName, chart, s, i)).join('');
  const plot = bar
    ? `<c:barChart><c:barDir val="bar"/><c:grouping val="clustered"/><c:varyColors val="0"/>${series}<c:gapWidth val="45"/><c:axId val="1001"/><c:axId val="1002"/></c:barChart>`
    : `<c:lineChart><c:grouping val="standard"/><c:varyColors val="0"/>${series}<c:marker val="1"/><c:axId val="1001"/><c:axId val="1002"/></c:lineChart>`;
  const axisTitle =
    `<c:title><c:tx><c:rich><a:bodyPr${bar ? '' : ' rot="-5400000" vert="horz"'}/><a:lstStyle/><a:p><a:pPr><a:defRPr sz="900" b="0">${solid(TEXT)}</a:defRPr></a:pPr><a:r><a:rPr lang="en-US" sz="900" b="0">${solid(TEXT)}</a:rPr><a:t>${esc(chart.axisTitle)}</a:t></a:r></a:p></c:rich></c:tx><c:overlay val="0"/></c:title>`;
  // Horizontal bars: first table row on top, value axis kept at the bottom.
  const catAx =
    `<c:catAx><c:axId val="1001"/><c:scaling><c:orientation val="${bar ? 'maxMin' : 'minMax'}"/></c:scaling><c:delete val="0"/><c:axPos val="${bar ? 'l' : 'b'}"/>` +
    '<c:numFmt formatCode="General" sourceLinked="0"/><c:majorTickMark val="none"/><c:minorTickMark val="none"/><c:tickLblPos val="nextTo"/>' +
    `<c:spPr><a:ln w="9525">${solid('AEB9C5')}</a:ln></c:spPr>${textProps(900)}<c:crossAx val="1002"/><c:crosses val="autoZero"/><c:auto val="0"/><c:lblAlgn val="ctr"/><c:lblOffset val="100"/>` +
    `${bar ? '<c:tickLblSkip val="1"/>' : ''}<c:noMultiLvlLbl val="1"/></c:catAx>`;
  const valAx =
    `<c:valAx><c:axId val="1002"/><c:scaling><c:orientation val="minMax"/>${chart.axisMax != null ? `<c:max val="${chart.axisMax}"/>` : ''}<c:min val="0"/></c:scaling><c:delete val="0"/><c:axPos val="${bar ? 'b' : 'l'}"/>` +
    `<c:majorGridlines><c:spPr><a:ln w="6350">${solid(GRID)}</a:ln></c:spPr></c:majorGridlines>${axisTitle}<c:numFmt formatCode="${esc(chart.format)}" sourceLinked="0"/>` +
    `<c:majorTickMark val="none"/><c:minorTickMark val="none"/><c:tickLblPos val="nextTo"/><c:spPr><a:ln><a:noFill/></a:ln></c:spPr>${textProps(900)}<c:crossAx val="1001"/><c:crosses val="${bar ? 'max' : 'autoZero'}"/><c:crossBetween val="between"/></c:valAx>`;
  const title =
    `<c:title><c:tx><c:rich><a:bodyPr/><a:lstStyle/><a:p><a:pPr><a:defRPr sz="1200" b="1">${solid('1F3B57')}</a:defRPr></a:pPr><a:r><a:rPr lang="en-US" sz="1200" b="1">${solid('1F3B57')}</a:rPr><a:t>${esc(chart.title)}</a:t></a:r></a:p></c:rich></c:tx><c:overlay val="0"/></c:title>`;
  const legend = chart.series.length > 1
    ? `<c:legend><c:legendPos val="t"/><c:overlay val="0"/>${textProps(900)}</c:legend>`
    : '';
  return (
    `${XML_HEAD}<c:chartSpace xmlns:c="${DML}/chart" xmlns:a="${DML}/main" xmlns:r="${REL}"><c:roundedCorners val="0"/>` +
    `<c:chart>${title}<c:autoTitleDeleted val="0"/><c:plotArea><c:layout/>${plot}${catAx}${valAx}</c:plotArea>${legend}<c:plotVisOnly val="0"/><c:dispBlanksAs val="gap"/></c:chart>` +
    `<c:spPr>${solid('FFFFFF')}<a:ln w="9525">${solid('B7C4D4')}</a:ln></c:spPr></c:chartSpace>`
  );
}

function drawingXml(charts: SheetChart[]): string {
  const frames = charts.map((c, i) =>
    `<xdr:oneCellAnchor><xdr:from><xdr:col>${c.anchor.col}</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${c.anchor.row}</xdr:row><xdr:rowOff>${4 * EMU_PER_PX}</xdr:rowOff></xdr:from>` +
    `<xdr:ext cx="${Math.round(c.width * EMU_PER_PX)}" cy="${Math.round(c.height * EMU_PER_PX)}"/>` +
    `<xdr:graphicFrame macro=""><xdr:nvGraphicFramePr><xdr:cNvPr id="${i + 2}" name="Chart ${i + 1}" descr="${esc(c.title)}"/><xdr:cNvGraphicFramePr/></xdr:nvGraphicFramePr>` +
    '<xdr:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/></xdr:xfrm>' +
    `<a:graphic><a:graphicData uri="${DML}/chart"><c:chart xmlns:c="${DML}/chart" r:id="rId${i + 1}"/></a:graphicData></a:graphic></xdr:graphicFrame><xdr:clientData/></xdr:oneCellAnchor>`
  ).join('');
  return `${XML_HEAD}<xdr:wsDr xmlns:xdr="${DML}/spreadsheetDrawing" xmlns:a="${DML}/main" xmlns:r="${REL}">${frames}</xdr:wsDr>`;
}

const relsXml = (items: { type: string; target: string }[]) =>
  `${XML_HEAD}<Relationships xmlns="${REL_PKG}">${items
    .map((it, i) => `<Relationship Id="rId${i + 1}" Type="${REL}/${it.type}" Target="${it.target}"/>`)
    .join('')}</Relationships>`;

function sheetViewXml(view: SheetView): string {
  const rows = view.freezeRows ?? 0;
  const cols = view.freezeCols ?? 0;
  const attrs = `${view.hideGridLines ? ' showGridLines="0"' : ''} workbookViewId="0"`;
  if (!rows && !cols) return `<sheetViews><sheetView${attrs}/></sheetViews>`;
  const cell = XLSX.utils.encode_cell({ r: rows, c: cols });
  const pane = rows && cols ? 'bottomRight' : rows ? 'bottomLeft' : 'topRight';
  return (
    `<sheetViews><sheetView${attrs}><pane${cols ? ` xSplit="${cols}"` : ''}${rows ? ` ySplit="${rows}"` : ''} topLeftCell="${cell}" activePane="${pane}" state="frozen"/>` +
    `<selection pane="${pane}" activeCell="${cell}" sqref="${cell}"/></sheetView></sheetViews>`
  );
}

/** `views` / `charts` are keyed by sheet name. */
export function writeWorkbook(
  wb: XLSX.WorkBook,
  views: Record<string, SheetView>,
  charts: Record<string, SheetChart[]> = {}
): Uint8Array {
  const files = unzipSync(new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx' })));
  let chartNo = 0;
  let drawingNo = 0;
  const overrides: string[] = [];

  // The library writes sheets as sheet1.xml, sheet2.xml… in tab order.
  wb.SheetNames.forEach((name, i) => {
    const path = `xl/worksheets/sheet${i + 1}.xml`;
    let xml = strFromU8(files[path]);
    // Empty-string cells become truly blank (keeping their style), so a long
    // heading can run over them instead of being cut at its own cell.
    xml = xml.replace(/<c r="([A-Z]+\d+)" s="(\d+)" t="str"><v><\/v><\/c>/g, '<c r="$1" s="$2"/>');
    const view = views[name];
    if (view) xml = xml.replace(/<sheetViews>[\s\S]*?<\/sheetViews>/, () => sheetViewXml(view));

    const sheetCharts = charts[name] ?? [];
    if (sheetCharts.length) {
      drawingNo++;
      const chartRels = sheetCharts.map((c) => {
        chartNo++;
        files[`xl/charts/chart${chartNo}.xml`] = strToU8(chartXml(name, c));
        overrides.push(`<Override PartName="/xl/charts/chart${chartNo}.xml" ContentType="application/vnd.openxmlformats-officedocument.drawingml.chart+xml"/>`);
        return { type: 'chart', target: `../charts/chart${chartNo}.xml` };
      });
      files[`xl/drawings/drawing${drawingNo}.xml`] = strToU8(drawingXml(sheetCharts));
      files[`xl/drawings/_rels/drawing${drawingNo}.xml.rels`] = strToU8(relsXml(chartRels));
      files[`xl/worksheets/_rels/sheet${i + 1}.xml.rels`] = strToU8(relsXml([{ type: 'drawing', target: `../drawings/drawing${drawingNo}.xml` }]));
      overrides.push(`<Override PartName="/xl/drawings/drawing${drawingNo}.xml" ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/>`);
      xml = xml.replace('</worksheet>', '<drawing r:id="rId1"/></worksheet>');
    }
    files[path] = strToU8(xml);
  });

  if (overrides.length) {
    const types = '[Content_Types].xml';
    files[types] = strToU8(strFromU8(files[types]).replace('</Types>', `${overrides.join('')}</Types>`));
  }
  return zipSync(files);
}
