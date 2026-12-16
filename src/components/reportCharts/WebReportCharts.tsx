/**
 * WebReportCharts — the "View Charts" panel of the Generate Report screen.
 *
 * Web-only: GenerateReportScreen renders this only when Platform.OS === 'web'.
 * Built from plain react-native(-web) Views plus react-native-svg for the
 * trend line (its pieces are shared with WebQualityCharts), so every axis, label and value is laid out explicitly instead
 * of relying on a chart library's auto-layout.
 *
 * Design rules followed throughout:
 *  - one value axis per chart, ticks at "nice" numbers, recessive gridlines
 *  - every bar carries a direct value label; long category names get a
 *    fixed label column (ellipsized, full name in the hover tooltip)
 *  - single-measure charts use ONE colour (colour never encodes rank)
 *  - status colours (met / short) always ship with a text label or icon
 *  - hover a row / point for the exact figures
 */
import React, { useMemo, useState } from 'react';
import { LayoutChangeEvent, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import Svg, { Circle, Line, Path, Defs, LinearGradient, Stop, Text as SvgText } from 'react-native-svg';

// ─── Palette (dark surface) ─────────────────────────────────────────────────
export const C = {
  surface: '#1D2329',
  surfaceRaised: '#232A31',
  border: '#2C343C',
  grid: '#2A3239',
  axis: '#3A444E',
  text: '#ECEFF2',
  textSecondary: '#A3AEB9',
  textMuted: '#7C8793',
  blue: '#338ced',
  orange: '#e76624',
  red: '#eb6263',
  violet: '#9887ef',
  amber: '#F2A93B',
  planned: '#46515C',
  good: '#3FA866',
  warn: '#D9A521',
  serious: '#E07B39',
  critical: '#E05252',
};

// SVG text doesn't get react-native-web's font, so it is named explicitly
// (same stack as <Text>); otherwise browsers fall back to a serif face.
export const FONT = '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif';

// ─── Number helpers ─────────────────────────────────────────────────────────
const nf = new Intl.NumberFormat('en-IN');
export const fmt = (n: number) => nf.format(Math.round(n));
const fmtHours = (n: number) => String(Math.round(n * 10) / 10);

function compact(n: number) {
  const a = Math.abs(n);
  if (a >= 1e7) return `${+(n / 1e7).toFixed(1)}Cr`;
  if (a >= 1e5) return `${+(n / 1e5).toFixed(1)}L`;
  if (a >= 1e3) return `${+(n / 1e3).toFixed(1)}k`;
  return String(+n.toFixed(1));
}

/** Ticks at 1/2/2.5/5 × 10^n, covering [0, max]. */
function niceTicks(max: number, target = 5): number[] {
  if (!(max > 0)) return [0, 1];
  const raw = max / target;
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? 10 * mag;
  const top = Math.ceil(max / step) * step;
  const ticks: number[] = [];
  for (let v = 0; v <= top + step / 2; v += step) ticks.push(+v.toFixed(6));
  return ticks;
}

export function useWidth(initial = 0) {
  const [w, setW] = useState(initial);
  const onLayout = (e: LayoutChangeEvent) => {
    const nw = Math.round(e.nativeEvent.layout.width);
    if (nw !== w) setW(nw);
  };
  return [w, onLayout] as const;
}

// ─── Card shell ─────────────────────────────────────────────────────────────
export function ChartCard({
  title,
  subtitle,
  headline,
  headlineLabel,
  legend,
  children,
  wide,
}: {
  title: string;
  subtitle: string;
  headline?: string;
  headlineLabel?: string;
  legend?: React.ReactNode;
  children: React.ReactNode;
  wide?: boolean;
}) {
  return (
    <View style={[s.card, wide && s.cardWide]}>
      <View style={s.cardHeader}>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={s.cardTitle}>{title}</Text>
          <Text style={s.cardSubtitle}>{subtitle}</Text>
        </View>
        {headline != null && (
          <View style={s.headline}>
            <Text style={s.headlineValue}>{headline}</Text>
            {headlineLabel ? <Text style={s.headlineLabel}>{headlineLabel}</Text> : null}
          </View>
        )}
      </View>
      {legend ? <View style={s.legendRow}>{legend}</View> : null}
      {children}
    </View>
  );
}

export function LegendItem({ color, label, kind = 'square' }: { color: string; label: string; kind?: 'square' | 'line' | 'dash' }) {
  return (
    <View style={s.legendItem}>
      {kind === 'square' && <View style={[s.legendSwatch, { backgroundColor: color }]} />}
      {kind === 'line' && <View style={[s.legendLine, { backgroundColor: color }]} />}
      {kind === 'dash' && <View style={[s.legendDash, { borderColor: color }]} />}
      <Text style={s.legendText}>{label}</Text>
    </View>
  );
}

export function Empty({ text }: { text: string }) {
  return (
    <View style={s.empty}>
      <Text style={s.emptyText}>{text}</Text>
    </View>
  );
}

// ─── Horizontal bar chart ───────────────────────────────────────────────────
export type BarRow = {
  key: string;
  label: string;
  value: number;
  /** Text printed at the end of the bar. */
  display: string;
  /** Extra line shown in the hover tooltip. */
  detail?: string;
  /** Per-row colour override (used for status-coloured bars). */
  color?: string;
  /** Optional comparison value drawn as a grey track behind the bar (bullet chart). */
  compare?: number;
  /** Optional trailing status badge. */
  badge?: { text: string; color: string };
};

const ROW_H = 34;
const MAX_VISIBLE_ROWS = 12;

export function HBarChart({
  rows,
  color,
  axisLabel,
  tickFormat = compact,
  minMax,
  reference,
}: {
  rows: BarRow[];
  color: string;
  axisLabel: string;
  tickFormat?: (n: number) => string;
  /** Lower bound for the axis maximum (e.g. 100 for percentages). */
  minMax?: number;
  /** A labelled vertical reference line (e.g. 100% target). */
  reference?: { value: number; label: string };
}) {
  const [width, onLayout] = useWidth();
  const [hover, setHover] = useState<string | null>(null);

  const narrow = width > 0 && width < 560;
  const labelW = narrow ? 104 : 168;
  const valueW = narrow ? 92 : 128;
  const gap = 10;

  const dataMax = Math.max(
    minMax ?? 0,
    reference?.value ?? 0,
    ...rows.map((r) => Math.max(r.value, r.compare ?? 0))
  );
  const ticks = niceTicks(dataMax, narrow ? 4 : 5);
  const axisMax = ticks[ticks.length - 1] || 1;
  const pct = (v: number) => `${Math.max(0, Math.min(100, (v / axisMax) * 100))}%`;

  const body = (
    <View>
      {rows.map((r, idx) => {
        const active = hover === r.key;
        const barColor = r.color ?? color;
        return (
          <Pressable
            key={r.key}
            onHoverIn={() => setHover(r.key)}
            onHoverOut={() => setHover((h) => (h === r.key ? null : h))}
            onPress={() => setHover((h) => (h === r.key ? null : r.key))}
            style={[s.barRow, active && s.barRowActive, active && { zIndex: 5 }]}
          >
            <Text style={[s.barLabel, { width: labelW }]} numberOfLines={1}>
              {r.label}
            </Text>
            <View style={[s.barTrack, { marginHorizontal: gap }]}>
              {/* gridlines */}
              {ticks.map((t, i) => (
                <View key={i} style={[s.gridV, { left: pct(t) as any }]} />
              ))}
              {r.compare != null && r.compare > 0 && (
                <View style={[s.compareBar, { width: pct(r.compare) as any }]} />
              )}
              <View
                style={[
                  s.bar,
                  r.compare != null ? s.barInner : null,
                  { width: pct(r.value) as any, backgroundColor: barColor, opacity: hover && !active ? 0.55 : 1 },
                ]}
              />
              {r.compare != null && r.compare > 0 && <View style={[s.compareTick, { left: pct(r.compare) as any }]} />}
              {reference && <View style={[s.refLine, { left: pct(reference.value) as any }]} />}
              {active && (
                <View style={[s.tooltip, idx === 0 && s.tooltipBelow]} pointerEvents="none">
                  <Text style={s.tooltipTitle} numberOfLines={2}>{r.label}</Text>
                  <Text style={s.tooltipValue}>{r.display}</Text>
                  {r.detail ? <Text style={s.tooltipDetail}>{r.detail}</Text> : null}
                </View>
              )}
            </View>
            <View style={[s.barValueWrap, { width: valueW }]}>
              <Text style={s.barValue} numberOfLines={1}>{r.display}</Text>
              {r.badge && (
                <Text style={[s.badge, { color: r.badge.color, borderColor: r.badge.color }]}>{r.badge.text}</Text>
              )}
            </View>
          </Pressable>
        );
      })}
    </View>
  );

  return (
    <View onLayout={onLayout}>
      {/* value axis (top) */}
      <View style={[s.axisRow, { paddingLeft: labelW + gap + 8, paddingRight: valueW + gap + 8 }]}>
        <View style={s.axisInner}>
          {ticks.map((t, i) => (
            <Text
              key={i}
              style={[
                s.tickLabel,
                { left: pct(t) as any },
                i === 0 ? s.tickFirst : i === ticks.length - 1 ? s.tickLast : s.tickMid,
              ]}
            >
              {tickFormat(t)}
            </Text>
          ))}
          {reference && (
            <Text style={[s.refLabel, { left: pct(reference.value) as any }]}>{reference.label}</Text>
          )}
        </View>
      </View>
      {rows.length > MAX_VISIBLE_ROWS ? (
        <ScrollView style={{ maxHeight: MAX_VISIBLE_ROWS * ROW_H }} nestedScrollEnabled>
          {body}
        </ScrollView>
      ) : (
        body
      )}
      <Text style={[s.axisTitle, { marginLeft: labelW + gap + 8 }]}>{axisLabel} →</Text>
      {rows.length > MAX_VISIBLE_ROWS && (
        <Text style={[s.moreRows, { marginLeft: labelW + gap + 8 }]}>
          Showing {MAX_VISIBLE_ROWS} of {rows.length} · scroll the bars to see the rest
        </Text>
      )}
    </View>
  );
}

// ─── Trend line chart ───────────────────────────────────────────────────────
export function formatDay(iso: string) {
  const d = new Date(`${iso}T00:00:00`);
  if (isNaN(d.getTime())) return iso;
  return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short' });
}

type TrendPoint = { date: string; value: number; detail?: string };

export function TrendChart({
  points,
  color,
  gradientId,
  axisTitle,
  unit,
  format = fmt,
}: {
  points: TrendPoint[];
  color: string;
  gradientId: string;
  axisTitle: string;
  /** Suffix in the tooltip, e.g. "pcs" or "h". */
  unit: string;
  format?: (n: number) => string;
}) {
  const [width, onLayout] = useWidth();
  const [hover, setHover] = useState<number | null>(null);

  const H = 260;
  const pad = { top: 22, right: 20, bottom: 34, left: 56 };
  const plotW = Math.max(0, width - pad.left - pad.right);
  const plotH = H - pad.top - pad.bottom;

  const max = Math.max(...points.map((p) => p.value), 1);
  const ticks = niceTicks(max, 4);
  const yMax = ticks[ticks.length - 1] || 1;
  const avg = points.reduce((a, p) => a + p.value, 0) / points.length;

  const x = (i: number) => pad.left + (points.length === 1 ? plotW / 2 : (i / (points.length - 1)) * plotW);
  const y = (v: number) => pad.top + plotH - (v / yMax) * plotH;

  const line = points.map((p, i) => `${i === 0 ? 'M' : 'L'}${x(i).toFixed(1)},${y(p.value).toFixed(1)}`).join(' ');
  const area = `${line} L${x(points.length - 1).toFixed(1)},${y(0)} L${x(0).toFixed(1)},${y(0)} Z`;

  // thin x labels so they never collide (~64px per label)
  const every = Math.max(1, Math.ceil(points.length / Math.max(1, Math.floor(plotW / 64))));
  const peakIdx = points.reduce((best, p, i) => (p.value > points[best].value ? i : best), 0);
  const last = points.length - 1;
  // long ranges: dots would merge into a thick band, so only the line is drawn
  const showDots = points.length === 1 || plotW / last >= 12;
  const peakAnchor = points.length > 1 && peakIdx === 0 ? 'start' : points.length > 1 && peakIdx === last ? 'end' : 'middle';
  const colW = points.length > 1 ? plotW / (points.length - 1) : plotW;

  return (
    <View onLayout={onLayout} style={{ height: H }}>
      {width > 0 && (
        <>
          <Svg width={width} height={H}>
            <Defs>
              <LinearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
                <Stop offset="0" stopColor={color} stopOpacity={0.28} />
                <Stop offset="1" stopColor={color} stopOpacity={0.02} />
              </LinearGradient>
            </Defs>
            {ticks.map((t, i) => (
              <React.Fragment key={i}>
                <Line x1={pad.left} x2={pad.left + plotW} y1={y(t)} y2={y(t)} stroke={i === 0 ? C.axis : C.grid} strokeWidth={1} />
                <SvgText fontFamily={FONT} x={pad.left - 8} y={y(t) + 4} fill={C.textMuted} fontSize={11} textAnchor="end">
                  {compact(t)}
                </SvgText>
              </React.Fragment>
            ))}
            {/* average reference */}
            <Line x1={pad.left} x2={pad.left + plotW} y1={y(avg)} y2={y(avg)} stroke={C.textMuted} strokeDasharray="4 4" strokeWidth={1} />
            <Path d={area} fill={`url(#${gradientId})`} />
            <Path d={line} stroke={color} strokeWidth={2} fill="none" strokeLinejoin="round" strokeLinecap="round" />
            {hover != null && (
              <Line x1={x(hover)} x2={x(hover)} y1={pad.top} y2={pad.top + plotH} stroke={C.textMuted} strokeWidth={1} />
            )}
            {points.map((p, i) => (showDots || hover === i || i === peakIdx) && (
              <Circle
                key={p.date}
                cx={x(i)}
                cy={y(p.value)}
                r={hover === i ? 6 : 4}
                fill={color}
                stroke={C.surface}
                strokeWidth={2}
              />
            ))}
            {/* surface-coloured outline keeps the label readable over the line */}
            <SvgText fontFamily={FONT} x={pad.left + plotW} y={y(avg) - 6} stroke={C.surface} strokeWidth={4} fill={C.surface} fontSize={11} fontWeight="600" textAnchor="end">
              {`Avg ${format(avg)}`}
            </SvgText>
            <SvgText fontFamily={FONT} x={pad.left + plotW} y={y(avg) - 6} fill={C.text} fontSize={11} fontWeight="600" textAnchor="end">
              {`Avg ${format(avg)}`}
            </SvgText>
            {/* direct label on the peak only */}
            {hover == null && (
              <SvgText fontFamily={FONT} x={x(peakIdx)} y={y(points[peakIdx].value) - 10} fill={C.text} fontSize={11} fontWeight="700" textAnchor={peakAnchor}>
                {`Peak ${format(points[peakIdx].value)}`}
              </SvgText>
            )}
            {points.map((p, i) =>
              i === last || (i % every === 0 && last - i >= every) ? (
                <SvgText fontFamily={FONT} key={`x${i}`} x={x(i)} y={H - pad.bottom + 18} fill={C.textMuted} fontSize={11} textAnchor="middle">
                  {formatDay(p.date)}
                </SvgText>
              ) : null
            )}
            <SvgText fontFamily={FONT} x={14} y={pad.top + plotH / 2} fill={C.textMuted} fontSize={11} textAnchor="middle" rotation={-90} origin={`14,${pad.top + plotH / 2}`}>
              {axisTitle}
            </SvgText>
          </Svg>
          {/* hover hit-areas: one full-height column per point */}
          {points.map((p, i) => (
            <Pressable
              key={`h${p.date}`}
              onHoverIn={() => setHover(i)}
              onHoverOut={() => setHover((h) => (h === i ? null : h))}
              onPress={() => setHover((h) => (h === i ? null : i))}
              style={{
                position: 'absolute',
                top: pad.top,
                height: plotH,
                left: x(i) - colW / 2,
                width: Math.max(colW, 12),
              }}
            />
          ))}
          {hover != null && (
            <View
              pointerEvents="none"
              style={[
                s.trendTip,
                {
                  top: Math.max(0, y(points[hover].value) - (points[hover].detail ? 80 : 64)),
                  left: Math.min(Math.max(0, x(hover) - 70), width - 140),
                },
              ]}
            >
              <Text style={s.tooltipTitle}>{formatDay(points[hover].date)}</Text>
              <Text style={s.tooltipValue}>{format(points[hover].value)} {unit}</Text>
              <Text style={s.tooltipDetail}>
                {points[hover].value >= avg ? '+' : '−'}
                {format(Math.abs(points[hover].value - avg))} {unit} vs avg
                {points[hover].detail ? `\n${points[hover].detail}` : ''}
              </Text>
            </View>
          )}
        </>
      )}
    </View>
  );
}

// ─── Panel ──────────────────────────────────────────────────────────────────
export type WebReportChartsProps = {
  lineTotals: { lineName: string; produced: number; planned: number }[];
  productionTrend: { date: string; produced: number }[];
  /** OT line-hours per production day (0 for days with no OT). */
  otTrend: { date: string; hours: number; lines: number }[];
  lossByReason: { reason: string; parts: number; pct: number }[];
  downtimeByReason: { reason: string; minutes: number }[];
  rejectionsByPart: { part: string; rejections: number }[];
  productionByPart: { part: string; produced: number }[];
  operatorDistribution: { name: string; produced: number; slots: number }[];
  formatMinutes: (m: number) => string;
};

function efficiencyStatus(pct: number) {
  if (pct >= 95) return { color: C.good, text: 'On target' };
  if (pct >= 85) return { color: C.warn, text: 'Near' };
  if (pct >= 70) return { color: C.serious, text: 'Below' };
  return { color: C.critical, text: 'Critical' };
}

export default function WebReportCharts(p: WebReportChartsProps) {
  const [width, onLayout] = useWidth();
  const twoCol = width >= 1100;

  const lineRows = useMemo<BarRow[]>(
    () =>
      [...p.lineTotals]
        .sort((a, b) => b.planned - a.planned || a.lineName.localeCompare(b.lineName))
        .map((l) => {
          const met = l.planned > 0 && l.produced >= l.planned;
          const eff = l.planned > 0 ? (l.produced / l.planned) * 100 : 0;
          return {
            key: l.lineName,
            label: l.lineName,
            value: l.produced,
            compare: l.planned,
            display: `${fmt(l.produced)} / ${fmt(l.planned)}`,
            detail: `${eff.toFixed(1)}% of plan · ${met ? 'target met' : `short by ${fmt(l.planned - l.produced)}`}`,
            badge: met ? { text: '✓ Met', color: C.good } : { text: '✗ Short', color: C.critical },
          };
        }),
    [p.lineTotals]
  );
  const linesMet = p.lineTotals.filter((l) => l.planned > 0 && l.produced >= l.planned).length;

  const effRows = useMemo<BarRow[]>(
    () =>
      p.lineTotals
        .map((l) => ({ name: l.lineName, eff: l.planned > 0 ? Math.round((l.produced / l.planned) * 1000) / 10 : 0, l }))
        .sort((a, b) => b.eff - a.eff)
        .map(({ name, eff, l }) => {
          const st = efficiencyStatus(eff);
          return {
            key: name,
            label: name,
            value: eff,
            color: st.color,
            display: `${eff}%`,
            detail: `${st.text} · ${fmt(l.produced)} of ${fmt(l.planned)} planned`,
          };
        }),
    [p.lineTotals]
  );
  const totalProduced = p.lineTotals.reduce((a, l) => a + l.produced, 0);
  const totalPlanned = p.lineTotals.reduce((a, l) => a + l.planned, 0);
  const overallEff = totalPlanned > 0 ? Math.round((totalProduced / totalPlanned) * 1000) / 10 : 0;

  const totalOt = p.otTrend.reduce((a, t) => a + t.hours, 0);
  const otDays = p.otTrend.filter((t) => t.hours > 0).length;

  const totalLoss = p.lossByReason.reduce((a, l) => a + l.parts, 0);
  const lossRows = p.lossByReason.map((l) => ({
    key: l.reason,
    label: l.reason,
    value: l.parts,
    display: `${fmt(l.parts)} · ${l.pct}%`,
    detail: `${l.pct}% of all loss parts`,
  }));

  const totalDowntime = p.downtimeByReason.reduce((a, d) => a + d.minutes, 0);
  const downtimeRows = p.downtimeByReason.map((d) => ({
    key: d.reason,
    label: d.reason,
    value: d.minutes,
    display: p.formatMinutes(d.minutes),
    detail: totalDowntime > 0 ? `${((d.minutes / totalDowntime) * 100).toFixed(1)}% of downtime` : undefined,
  }));

  const totalRej = p.rejectionsByPart.reduce((a, r) => a + r.rejections, 0);
  const rejRows = p.rejectionsByPart.map((r) => ({
    key: r.part,
    label: r.part,
    value: r.rejections,
    display: fmt(r.rejections),
    detail: totalRej > 0 ? `${((r.rejections / totalRej) * 100).toFixed(1)}% of rejections` : undefined,
  }));

  const partRows = p.productionByPart.map((r) => ({
    key: r.part,
    label: r.part,
    value: r.produced,
    display: fmt(r.produced),
    detail: totalProduced > 0 ? `${((r.produced / totalProduced) * 100).toFixed(1)}% of output` : undefined,
  }));

  const opRows = p.operatorDistribution.map((o) => ({
    key: o.name,
    label: o.name,
    value: o.produced,
    display: `${fmt(o.produced)} · ${o.slots} slot${o.slots === 1 ? '' : 's'}`,
    detail: `${fmt(o.slots > 0 ? o.produced / o.slots : 0)} pcs per slot (avg)`,
  }));

  const cardStyle = twoCol ? s.half : s.full;

  return (
    <View onLayout={onLayout} style={s.grid}>
      <View style={s.full}>
        <ChartCard
          title="Production vs Planned"
          subtitle="Produced quantity per line, against its plan"
          headline={`${linesMet}/${p.lineTotals.length}`}
          headlineLabel="lines met target"
          legend={
            <>
              <LegendItem color={C.blue} label="Produced" />
              <LegendItem color={C.planned} label="Planned" />
              <LegendItem color={C.text} label="Plan marker" kind="line" />
            </>
          }
        >
          {lineRows.length === 0 ? <Empty text="No line data for this selection." /> : <HBarChart rows={lineRows} color={C.blue} axisLabel="Pieces" />}
        </ChartCard>
      </View>

      <View style={cardStyle}>
        <ChartCard
          title="Production Trend"
          subtitle="Pieces produced per production day"
          headline={p.productionTrend.length ? fmt(totalProduced) : undefined}
          headlineLabel={`pcs over ${p.productionTrend.length} day${p.productionTrend.length === 1 ? '' : 's'}`}
          legend={
            p.productionTrend.length > 1 ? (
              <>
                <LegendItem color={C.blue} label="Produced" kind="line" />
                <LegendItem color={C.textMuted} label="Daily average" kind="dash" />
              </>
            ) : undefined
          }
        >
          {p.productionTrend.length === 0 ? (
            <Empty text="No production data for this selection." />
          ) : p.productionTrend.length === 1 ? (
            <View style={s.single}>
              <Text style={s.singleValue}>{fmt(p.productionTrend[0].produced)}</Text>
              <Text style={s.singleLabel}>pieces produced on {formatDay(p.productionTrend[0].date)}</Text>
              <Text style={s.singleHint}>Select a date range of 2+ days to see a trend.</Text>
            </View>
          ) : (
            <TrendChart
              points={p.productionTrend.map((t) => ({ date: t.date, value: t.produced }))}
              color={C.blue}
              gradientId="trendFillProduced"
              axisTitle="Pieces"
              unit="pcs"
            />
          )}
        </ChartCard>
      </View>

      <View style={cardStyle}>
        <ChartCard
          title="OT Trend"
          subtitle="Overtime line-hours per production day"
          headline={p.otTrend.length ? `${fmtHours(totalOt)} h` : undefined}
          headlineLabel={`total OT · ${otDays} day${otDays === 1 ? '' : 's'} with OT`}
          legend={
            p.otTrend.length > 1 ? (
              <>
                <LegendItem color={C.amber} label="OT hours" kind="line" />
                <LegendItem color={C.textMuted} label="Daily average" kind="dash" />
              </>
            ) : undefined
          }
        >
          {p.otTrend.length === 0 ? (
            <Empty text="No production days in this selection." />
          ) : totalOt === 0 ? (
            <Empty text="No overtime was run in this selection." />
          ) : p.otTrend.length === 1 ? (
            <View style={s.single}>
              <Text style={s.singleValue}>{fmtHours(p.otTrend[0].hours)} h</Text>
              <Text style={s.singleLabel}>
                OT on {formatDay(p.otTrend[0].date)} · {p.otTrend[0].lines} line{p.otTrend[0].lines === 1 ? '' : 's'}
              </Text>
              <Text style={s.singleHint}>Select a date range of 2+ days to see a trend.</Text>
            </View>
          ) : (
            <TrendChart
              points={p.otTrend.map((t) => ({
                date: t.date,
                value: t.hours,
                detail: t.lines > 0 ? `${t.lines} line${t.lines === 1 ? '' : 's'} on OT` : 'No OT',
              }))}
              color={C.amber}
              gradientId="trendFillOt"
              axisTitle="OT hours"
              unit="h"
              format={fmtHours}
            />
          )}
        </ChartCard>
      </View>

      <View style={cardStyle}>
        <ChartCard
          title="Efficiency by Line"
          subtitle="Produced ÷ Planned"
          headline={`${overallEff}%`}
          headlineLabel="overall"
          legend={
            <>
              <LegendItem color={C.good} label="≥ 95%" />
              <LegendItem color={C.warn} label="85–94%" />
              <LegendItem color={C.serious} label="70–84%" />
              <LegendItem color={C.critical} label="< 70%" />
              <LegendItem color={C.text} label="100% target" kind="dash" />
            </>
          }
        >
          {effRows.length === 0 ? (
            <Empty text="No line data for this selection." />
          ) : (
            <HBarChart rows={effRows} color={C.blue} axisLabel="Efficiency (%)" minMax={100} tickFormat={(n) => `${n}%`} reference={{ value: 100, label: 'Target' }} />
          )}
        </ChartCard>
      </View>

      <View style={cardStyle}>
        <ChartCard title="Loss Analysis" subtitle="Loss parts by reason, largest first" headline={fmt(totalLoss)} headlineLabel="parts lost">
          {lossRows.length === 0 ? <Empty text="No loss recorded for this selection." /> : <HBarChart rows={lossRows} color={C.orange} axisLabel="Loss parts" />}
        </ChartCard>
      </View>

      <View style={cardStyle}>
        <ChartCard title="Downtime Analysis" subtitle="Minutes stopped, by stop reason" headline={p.formatMinutes(totalDowntime)} headlineLabel="total downtime">
          {downtimeRows.length === 0 ? (
            <Empty text="No stops recorded for this selection." />
          ) : (
            <HBarChart rows={downtimeRows} color={C.violet} axisLabel="Minutes" />
          )}
        </ChartCard>
      </View>

      <View style={cardStyle}>
        <ChartCard title="Rejection Analysis" subtitle="Rejected pieces by part" headline={fmt(totalRej)} headlineLabel="rejected">
          {rejRows.length === 0 ? <Empty text="No rejections recorded for this selection." /> : <HBarChart rows={rejRows} color={C.red} axisLabel="Rejected pieces" />}
        </ChartCard>
      </View>

      <View style={s.full}>
        <ChartCard title="Part-wise Production" subtitle="Pieces produced by part" headline={String(partRows.length)} headlineLabel={partRows.length === 1 ? 'part' : 'parts'}>
          {partRows.length === 0 ? <Empty text="No production data for this selection." /> : <HBarChart rows={partRows} color={C.blue} axisLabel="Pieces" />}
        </ChartCard>
      </View>

      <View style={s.full}>
        <ChartCard
          title="Operator Distribution"
          subtitle="Pieces produced on slots each operator worked (a slot's full output counts for every operator on it)"
          headline={String(opRows.length)}
          headlineLabel={opRows.length === 1 ? 'operator' : 'operators'}
        >
          {opRows.length === 0 ? <Empty text="No operator data for this selection." /> : <HBarChart rows={opRows} color={C.blue} axisLabel="Pieces" />}
        </ChartCard>
      </View>
    </View>
  );
}

// ─── Styles ─────────────────────────────────────────────────────────────────
export const s = StyleSheet.create({
  grid: { flexDirection: 'row', flexWrap: 'wrap', marginHorizontal: -7 },
  full: { width: '100%', paddingHorizontal: 7, marginBottom: 14 },
  half: { width: '50%', paddingHorizontal: 7, marginBottom: 14 },

  card: { backgroundColor: C.surface, borderWidth: 1, borderColor: C.border, borderRadius: 12, padding: 16, flexGrow: 1 },
  cardWide: {},
  cardHeader: { flexDirection: 'row', alignItems: 'flex-start', gap: 12 },
  cardTitle: { color: C.text, fontSize: 15, fontWeight: '800' },
  cardSubtitle: { color: C.textMuted, fontSize: 12, marginTop: 3 },
  headline: { alignItems: 'flex-end' },
  headlineValue: { color: C.text, fontSize: 20, fontWeight: '800', fontVariant: ['tabular-nums'] },
  headlineLabel: { color: C.textMuted, fontSize: 11, marginTop: 1 },

  legendRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 14, marginTop: 12 },
  legendItem: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  legendSwatch: { width: 10, height: 10, borderRadius: 2 },
  legendLine: { width: 2, height: 12, borderRadius: 1 },
  legendDash: { width: 14, height: 0, borderTopWidth: 2, borderStyle: 'dashed' },
  legendText: { color: C.textSecondary, fontSize: 12, fontWeight: '600' },

  empty: { paddingVertical: 28, alignItems: 'center' },
  emptyText: { color: C.textMuted, fontSize: 12.5 },

  axisRow: { height: 22, marginTop: 14 },
  axisInner: { flex: 1, position: 'relative' },
  tickLabel: { position: 'absolute', top: 2, color: C.textMuted, fontSize: 11, fontVariant: ['tabular-nums'] },
  tickFirst: {},
  tickMid: { transform: [{ translateX: '-50%' as any }] },
  tickLast: { transform: [{ translateX: '-100%' as any }] },
  refLabel: { position: 'absolute', top: -12, color: C.text, fontSize: 10.5, fontWeight: '700', transform: [{ translateX: '-50%' as any }] },
  axisTitle: { color: C.textMuted, fontSize: 11, marginTop: 6, fontWeight: '600' },

  moreRows: { color: C.textSecondary, fontSize: 11.5, marginTop: 4 },

  barRow: { flexDirection: 'row', alignItems: 'center', height: ROW_H, paddingHorizontal: 8, borderRadius: 6 },
  barRowActive: { backgroundColor: C.surfaceRaised },
  barLabel: { color: C.textSecondary, fontSize: 12.5, textAlign: 'right', fontWeight: '600' },
  barTrack: { flex: 1, height: '100%', justifyContent: 'center', position: 'relative' },
  gridV: { position: 'absolute', top: 0, bottom: 0, width: 1, backgroundColor: C.grid },
  bar: { height: 14, borderTopRightRadius: 4, borderBottomRightRadius: 4, minWidth: 2 },
  barInner: { height: 10, position: 'absolute', left: 0 },
  compareBar: { position: 'absolute', left: 0, height: 18, backgroundColor: C.planned, borderTopRightRadius: 4, borderBottomRightRadius: 4 },
  compareTick: { position: 'absolute', width: 2, height: 24, backgroundColor: C.text, marginLeft: -1 },
  refLine: { position: 'absolute', top: 0, bottom: 0, width: 0, borderLeftWidth: 1.5, borderStyle: 'dashed', borderColor: C.text, marginLeft: -1 },
  barValueWrap: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  barValue: { color: C.text, fontSize: 12.5, fontWeight: '700', fontVariant: ['tabular-nums'], flexShrink: 1 },
  badge: { fontSize: 10, fontWeight: '800', borderWidth: 1, borderRadius: 4, paddingHorizontal: 4, paddingVertical: 1 },

  tooltip: {
    position: 'absolute',
    bottom: ROW_H - 4,
    left: 0,
    zIndex: 10,
    backgroundColor: '#0F1316',
    borderWidth: 1,
    borderColor: C.axis,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 7,
    maxWidth: 260,
  },
  tooltipBelow: { bottom: undefined, top: ROW_H - 4 },
  trendTip: {
    position: 'absolute',
    width: 140,
    backgroundColor: '#0F1316',
    borderWidth: 1,
    borderColor: C.axis,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 7,
  },
  tooltipTitle: { color: C.textSecondary, fontSize: 11, fontWeight: '600' },
  tooltipValue: { color: C.text, fontSize: 14, fontWeight: '800', marginTop: 2, fontVariant: ['tabular-nums'] },
  tooltipDetail: { color: C.textMuted, fontSize: 11, marginTop: 2 },

  single: { alignItems: 'center', paddingVertical: 34 },
  singleValue: { color: C.text, fontSize: 34, fontWeight: '800', fontVariant: ['tabular-nums'] },
  singleLabel: { color: C.textSecondary, fontSize: 12.5, marginTop: 4 },
  singleHint: { color: C.textMuted, fontSize: 11.5, marginTop: 10 },
});
