/**
 * WebQualityCharts — the "Graphical Analysis" panel of the Quality Analysis
 * screen on web. Mobile keeps its own charts in QualityAnalysisScreen.
 *
 * Uses the same building blocks as the Generate Report charts
 * (WebReportCharts), so both screens read as one system. Every quantity here
 * is rejected pieces from the filtered rejectionRecords.
 */
import React from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import Svg, { Circle, Line, Path, Rect, Text as SvgText } from 'react-native-svg';
import { BarRow, C, ChartCard, Empty, FONT, HBarChart, LegendItem, TrendChart, fmt, formatDay, s, useWidth } from './WebReportCharts';

export type QtyRow = { label: string; qty: number };

export type WebQualityChartsProps = {
  summary: { totalRecords: number; totalQty: number; uniqueDefects: number; uniqueParts: number; uniqueLines: number };
  /** Rejected pieces per day that has any, oldest first. */
  trend: { dateKey: string; qty: number }[];
  /** The searched period (YYYY-MM-DD); days in it without rejections plot as 0. */
  fromDate: string;
  toDate: string;
  /** Every defect, largest first. */
  defects: QtyRow[];
  byPlant: QtyRow[];
  byWorkshop: QtyRow[];
  byDivision: QtyRow[];
  byStage: QtyRow[];
  byLine: QtyRow[];
  byPart: QtyRow[];
};

const PARETO_MAX = 10;
const pctOf = (qty: number, total: number) => (total > 0 ? (qty / total) * 100 : 0);
const pctText = (p: number) => `${p.toFixed(1)}%`;
const plural = (n: number, one: string, many = `${one}s`) => `${fmt(n)} ${n === 1 ? one : many}`;

// One point per calendar day from `from` to `to`, so the time axis is even
// and quiet days show as 0 instead of disappearing.
function fillDays(trend: { dateKey: string; qty: number }[], from: string, to: string) {
  const qtyByDay = new Map(trend.map((t) => [t.dateKey, t.qty]));
  const out: { date: string; value: number }[] = [];
  const end = Date.parse(`${to}T00:00:00Z`);
  for (let t = Date.parse(`${from}T00:00:00Z`); t <= end; t += 86400000) {
    const date = new Date(t).toISOString().slice(0, 10);
    out.push({ date, value: qtyByDay.get(date) ?? 0 });
  }
  return out;
}

// ─── Pareto ─────────────────────────────────────────────────────────────────
// Bars and line share ONE axis: % of all rejected pieces. A bar is a defect's
// own share, the line is the running total of those shares.
function ParetoChart({ defects, total }: { defects: QtyRow[]; total: number }) {
  const [width, onLayout] = useWidth();
  const pad = { top: 24, right: 46, bottom: 8, left: 52 };
  const plotH = 260;
  const H = pad.top + plotH + pad.bottom;
  const innerW = Math.max(width, pad.left + pad.right + defects.length * 84);
  const colW = (innerW - pad.left - pad.right) / defects.length;
  const barW = Math.min(44, colW * 0.5);

  let running = 0;
  const cols = defects.map((d, i) => {
    const before = pctOf(running, total);
    running += d.qty;
    return {
      ...d,
      share: pctOf(d.qty, total),
      cum: pctOf(running, total),
      // The defects that together reach 80% of all rejections.
      vital: before < 80,
      cx: pad.left + colW * (i + 0.5),
    };
  });
  const y = (p: number) => pad.top + plotH * (1 - p / 100);
  const line = cols.map((c, i) => `${i ? 'L' : 'M'}${c.cx.toFixed(1)},${y(c.cum).toFixed(1)}`).join(' ');

  return (
    <View onLayout={onLayout} style={{ marginTop: 12 }}>
      {width > 0 && (
        <ScrollView horizontal showsHorizontalScrollIndicator={innerW > width}>
          <View style={{ width: innerW }}>
            <Svg width={innerW} height={H}>
              {[0, 20, 40, 60, 80, 100].map((t) => (
                <React.Fragment key={t}>
                  <Line x1={pad.left} x2={innerW - pad.right} y1={y(t)} y2={y(t)} stroke={t === 0 ? C.axis : C.grid} strokeWidth={1} />
                  <SvgText fontFamily={FONT} x={pad.left - 8} y={y(t) + 4} fill={C.textMuted} fontSize={11} textAnchor="end">{`${t}%`}</SvgText>
                </React.Fragment>
              ))}
              <Line x1={pad.left} x2={innerW - pad.right} y1={y(80)} y2={y(80)} stroke={C.text} strokeWidth={1.5} strokeDasharray="5 4" />
              <SvgText fontFamily={FONT} x={innerW - pad.right + 6} y={y(80) + 4} fill={C.text} fontSize={11} fontWeight="700">80%</SvgText>
              {cols.map((c) => (
                <Rect key={c.label} x={c.cx - barW / 2} y={y(c.share)} width={barW} height={Math.max(1, y(0) - y(c.share))} rx={3} fill={c.vital ? C.red : C.planned} />
              ))}
              <Path d={line} stroke={C.blue} strokeWidth={2} fill="none" strokeLinejoin="round" />
              {cols.map((c) => (
                <React.Fragment key={c.label}>
                  <Circle cx={c.cx} cy={y(c.cum)} r={4.5} fill={C.blue} stroke={C.surface} strokeWidth={2} />
                  {/* surface-coloured outline keeps the figure readable over the 80% line */}
                  <SvgText fontFamily={FONT} x={c.cx} y={y(c.cum) - 10} stroke={C.surface} strokeWidth={4} fill={C.surface} fontSize={11.5} fontWeight="700" textAnchor="middle">{pctText(c.cum)}</SvgText>
                  <SvgText fontFamily={FONT} x={c.cx} y={y(c.cum) - 10} fill={C.text} fontSize={11.5} fontWeight="700" textAnchor="middle">{pctText(c.cum)}</SvgText>
                </React.Fragment>
              ))}
            </Svg>
            <View style={{ flexDirection: 'row', paddingLeft: pad.left, paddingRight: pad.right }}>
              {cols.map((c) => (
                <View key={c.label} style={[q.paretoLabel, { width: colW }]}>
                  <Text style={q.paretoName} numberOfLines={2}>{c.label}</Text>
                  <Text style={q.paretoQty}>{fmt(c.qty)} pcs</Text>
                  <Text style={q.paretoShare}>{pctText(c.share)}</Text>
                </View>
              ))}
            </View>
          </View>
        </ScrollView>
      )}
      <Text style={[s.axisTitle, { marginLeft: pad.left }]}>% of all rejected pieces ↑ · Defects, largest first →</Text>
    </View>
  );
}

// ─── Ranked breakdown ("Rejections by X") ───────────────────────────────────
function Breakdown({ title, noun, rows, total }: { title: string; noun: string; rows: QtyRow[]; total: number }) {
  const bars: BarRow[] = rows.map((r) => {
    const share = pctText(pctOf(r.qty, total));
    return { key: r.label, label: r.label, value: r.qty, display: `${fmt(r.qty)} · ${share}`, detail: `${share} of all rejected pieces` };
  });
  return (
    <ChartCard
      title={title}
      subtitle={`Rejected pieces and share of total, by ${noun}`}
      headline={rows.length > 1 ? pctText(pctOf(rows[0].qty, total)) : undefined}
      headlineLabel={rows.length > 1 ? `highest: ${rows[0].label.length > 24 ? `${rows[0].label.slice(0, 23)}…` : rows[0].label}` : undefined}
    >
      {rows.length === 0 || total === 0 ? (
        <Empty text="No rejected pieces in this selection." />
      ) : rows.length === 1 ? (
        <View style={s.single}>
          <Text style={s.singleValue}>{fmt(rows[0].qty)}</Text>
          <Text style={s.singleLabel}>rejected pieces, all under {rows[0].label}</Text>
        </View>
      ) : (
        <HBarChart rows={bars} color={C.red} axisLabel="Rejected pieces" />
      )}
    </ChartCard>
  );
}

// ─── Panel ──────────────────────────────────────────────────────────────────
export default function WebQualityCharts(p: WebQualityChartsProps) {
  const [width, onLayout] = useWidth();
  const cell = width >= 1100 ? s.half : s.full;
  const total = p.summary.totalQty;

  const days = fillDays(p.trend, p.fromDate, p.toDate);
  const daysWithRejections = days.filter((d) => d.value > 0).length;

  const topDefects = p.defects.slice(0, PARETO_MAX);
  let running = 0;
  const vitalCount = p.defects.filter((d) => {
    const vital = pctOf(running, total) < 80;
    running += d.qty;
    return vital;
  }).length;

  const tiles = [
    { label: 'Rejected pieces', value: total },
    { label: 'Rejection records', value: p.summary.totalRecords },
    { label: 'Defect types', value: p.summary.uniqueDefects },
    { label: 'Parts affected', value: p.summary.uniqueParts },
    { label: 'Lines affected', value: p.summary.uniqueLines },
  ];

  const breakdowns = [
    { title: 'Rejections by Plant', noun: 'plant', rows: p.byPlant },
    { title: 'Rejections by Workshop', noun: 'workshop', rows: p.byWorkshop },
    { title: 'Rejections by Stage', noun: 'inspection stage', rows: p.byStage },
    { title: 'Rejections by Division', noun: 'division', rows: p.byDivision },
    { title: 'Rejections by Line', noun: 'line', rows: p.byLine },
    { title: 'Rejections by Part', noun: 'part', rows: p.byPart },
  ];

  return (
    <View onLayout={onLayout} style={[s.grid, { marginTop: 18 }]}>
      <View style={[s.full, q.tiles]}>
        {tiles.map((t) => (
          <View key={t.label} style={q.tile}>
            <Text style={q.tileLabel}>{t.label}</Text>
            <Text style={q.tileValue}>{fmt(t.value)}</Text>
          </View>
        ))}
      </View>

      <View style={s.full}>
        <ChartCard
          title="Rejection Trend"
          subtitle={`Rejected pieces per day, ${formatDay(p.fromDate)}${days.length > 1 ? ` to ${formatDay(p.toDate)}` : ''}`}
          headline={fmt(total)}
          headlineLabel={`pcs · rejections on ${daysWithRejections} of ${plural(days.length, 'day')}`}
          legend={
            days.length > 1 ? (
              <>
                <LegendItem color={C.red} label="Rejected pieces" kind="line" />
                <LegendItem color={C.textMuted} label="Daily average" kind="dash" />
              </>
            ) : undefined
          }
        >
          {total === 0 ? (
            <Empty text="No rejected pieces in this selection." />
          ) : days.length === 1 ? (
            <View style={s.single}>
              <Text style={s.singleValue}>{fmt(days[0].value)}</Text>
              <Text style={s.singleLabel}>rejected pieces on {formatDay(days[0].date)}</Text>
              <Text style={s.singleHint}>Search a date range of 2+ days to see a trend.</Text>
            </View>
          ) : (
            <TrendChart points={days} color={C.red} gradientId="trendFillRejected" axisTitle="Rejected pieces" unit="pcs" />
          )}
        </ChartCard>
      </View>

      <View style={s.full}>
        <ChartCard
          title="Defect Pareto"
          subtitle={
            p.defects.length > PARETO_MAX
              ? `Top ${PARETO_MAX} of ${p.defects.length} defects; percentages are of all rejected pieces`
              : 'Each defect’s share of all rejected pieces, with the running total'
          }
          headline={total > 0 ? `${vitalCount} of ${p.defects.length}` : undefined}
          headlineLabel={`${p.defects.length === 1 ? 'defect makes' : 'defects make'} up 80%+ of rejections`}
          legend={
            <>
              <LegendItem color={C.red} label="Defects making up the first 80%" />
              {vitalCount < topDefects.length && <LegendItem color={C.planned} label="Other defects" />}
              <LegendItem color={C.blue} label="Running total %" kind="line" />
              <LegendItem color={C.text} label="80% mark" kind="dash" />
            </>
          }
        >
          {total === 0 ? <Empty text="No rejected pieces in this selection." /> : <ParetoChart defects={topDefects} total={total} />}
        </ChartCard>
      </View>

      {breakdowns.map((b) => (
        <View key={b.title} style={cell}>
          <Breakdown {...b} total={total} />
        </View>
      ))}
    </View>
  );
}

const q = StyleSheet.create({
  tiles: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 },
  tile: {
    flexGrow: 1, flexBasis: 150, backgroundColor: C.surface, borderWidth: 1, borderColor: C.border,
    borderRadius: 12, paddingVertical: 14, paddingHorizontal: 16,
  },
  tileLabel: { color: C.textSecondary, fontSize: 12, fontWeight: '600' },
  tileValue: { color: C.text, fontSize: 26, fontWeight: '800', marginTop: 4 },

  paretoLabel: { alignItems: 'center', paddingHorizontal: 4 },
  paretoName: { color: C.textSecondary, fontSize: 12, fontWeight: '600', textAlign: 'center', minHeight: 32 },
  paretoQty: { color: C.text, fontSize: 12.5, fontWeight: '700', marginTop: 2 },
  paretoShare: { color: C.textMuted, fontSize: 11.5, marginTop: 1 },
});
