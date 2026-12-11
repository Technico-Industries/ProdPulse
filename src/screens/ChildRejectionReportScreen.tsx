// ChildRejectionReportScreen.tsx
//
// Admin month report of child-part rejections: part × day × shift (A/B) grid
// for one plant and process, with part (row), model (group) and day/shift
// (column) totals, a month total per process, and an Excel export in the
// layout of the source "Rejection Sheet.xlsx" (+ a "Summary by part" tab).
//
// Read-only. Totals are always computed from each document's `items`, never
// from its stored `total`. App.tsx gates this route to admins.

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  View,
  Text,
  Pressable,
  StyleSheet,
  ScrollView,
  ActivityIndicator,
  Alert,
  Platform,
  Switch,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useNavigation } from '@react-navigation/native';
import { useAuthStore } from '../stores/authStore';
import { PLANTS } from '../constants/lineOptions';
import { loadChildPartLayout, loadChildParts, loadMonthRejections } from '../services/childRejectionQueries';
import {
  CHILD_PROCESSES,
  CHILD_SHIFTS,
  buildMonthGrid,
  cellKey,
  groupPartsByModel,
  partSupportsProcess,
  processLabel,
  shiftMonth,
  type ChildPart,
  type ChildPartLayout,
  type ChildProcess,
  type ChildRejectionDoc,
} from '../utils/childRejection';
import { monthTitle } from '../utils/childRejectionWorkbook';
import { emailChildRejectionsExcel, exportChildRejectionsToExcel } from '../utils/childRejectionExcelExport';
import { productionDayKeyFor } from '../utils/productionDay';

const LEFT_W = 210;
const CELL_W = 38;
const TOTAL_W = 56;
const ROW_H = 40;
const WEEKDAY = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];
const DAY_W = CELL_W * CHILD_SHIFTS.length;
// The full grid is parts × days × shifts cells; mounting all of them at once
// runs phones out of memory. Only the rows and day columns near the viewport
// are rendered (fixed row height / column width make this exact); spacers keep
// the scroll extents. Scroll positions are bucketed so state only changes
// when the window needs to move.
const ROW_BUCKET = 10;
const ROW_OVERSCAN = 15;
const DAY_BUCKET = 3;
const DAY_OVERSCAN = 4;

function notify(title: string, message: string) {
  if (Platform.OS === 'web') window.alert(`${title}\n\n${message}`);
  else Alert.alert(title, message);
}

function loadErrorMessage(err: any): string {
  if (err?.code === 'failed-precondition') {
    return 'The database index for this report is not deployed yet (childRejections: plant, process, productionDate in firestore.indexes.json).';
  }
  if (err?.code === 'permission-denied') return 'You do not have access to child-part rejections.';
  return 'Could not load the report. Check your connection and try again.';
}

type GridRow =
  | { kind: 'group'; key: string; title: string; subtotal: number; byCell: Map<string, number> }
  | { kind: 'part'; key: string; part: ChildPart | null; partNo: string };

function Chip({ label, selected, onPress }: { label: string; selected: boolean; onPress: () => void }) {
  return (
    <Pressable onPress={onPress} style={[styles.chip, selected && styles.chipSelected]} accessibilityRole="button" accessibilityState={{ selected }}>
      <Text style={[styles.chipText, selected && styles.chipTextSelected]}>{label}</Text>
    </Pressable>
  );
}

export default function ChildRejectionReportScreen() {
  const navigation = useNavigation<any>();
  const user = useAuthStore((s) => s.user);

  const [plant, setPlant] = useState<string>(user?.plant && PLANTS.includes(user.plant) ? user.plant : PLANTS[0]);
  const [process, setProcess] = useState<ChildProcess>('plating');
  const [month, setMonth] = useState(() => productionDayKeyFor(Date.now()).slice(0, 7));
  const [onlyWithRejections, setOnlyWithRejections] = useState(true);
  const [yBucket, setYBucket] = useState(0);
  const [xBucket, setXBucket] = useState(0);
  const [viewportH, setViewportH] = useState(900);
  const [viewportW, setViewportW] = useState(400);
  const [gridY, setGridY] = useState(0);

  const [parts, setParts] = useState<ChildPart[] | null>(null);
  const [layout, setLayout] = useState<ChildPartLayout | null | undefined>(undefined);
  const [docsByProcess, setDocsByProcess] = useState<Record<ChildProcess, ChildRejectionDoc[]> | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const [emailing, setEmailing] = useState(false);

  useEffect(() => {
    loadChildPartLayout()
      .then(setLayout)
      .catch((e) => {
        console.error('[ChildRejectionReport] layout', e);
        setLayout(null);
      });
  }, []);

  const load = useCallback(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    setDocsByProcess(null);
    Promise.all([
      loadChildParts(plant),
      Promise.all(CHILD_PROCESSES.map((p) => loadMonthRejections(plant, p.key, month))),
    ])
      .then(([{ parts: p }, docs]) => {
        if (cancelled) return;
        setParts(p);
        setDocsByProcess(Object.fromEntries(CHILD_PROCESSES.map((p, i) => [p.key, docs[i]])) as Record<ChildProcess, ChildRejectionDoc[]>);
      })
      .catch((e) => {
        console.error('[ChildRejectionReport] load', e);
        if (!cancelled) setError(loadErrorMessage(e));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [plant, month]);
  useEffect(load, [load]);

  const knownParts = useMemo(() => new Set((parts ?? []).map((p) => p.partNo)), [parts]);
  const grids = useMemo(() => {
    if (!docsByProcess) return null;
    return Object.fromEntries(CHILD_PROCESSES.map((p) => [p.key, buildMonthGrid(month, docsByProcess[p.key], knownParts)])) as Record<
      ChildProcess,
      ReturnType<typeof buildMonthGrid>
    >;
  }, [docsByProcess, month, knownParts]);
  const grid = grids?.[process] ?? null;

  const columns = useMemo(
    () => (grid ? grid.days.flatMap((d) => CHILD_SHIFTS.map((s) => ({ key: cellKey(d, s), day: d, shift: s }))) : []),
    [grid],
  );

  const rows: GridRow[] = useMemo(() => {
    if (!grid || !parts) return [];
    const forProcess = parts.filter((p) => partSupportsProcess(p, process));
    const out: GridRow[] = [];
    for (const g of groupPartsByModel(forProcess)) {
      const shown = g.parts.filter((p) => !onlyWithRejections || (grid.partTotal.get(p.partNo) ?? 0) > 0);
      if (!shown.length) continue;
      const byCell = new Map<string, number>();
      let subtotal = 0;
      for (const p of g.parts) {
        const row = grid.byPart.get(p.partNo);
        if (!row) continue;
        for (const [k, q] of row) byCell.set(k, (byCell.get(k) ?? 0) + q);
        subtotal += grid.partTotal.get(p.partNo) ?? 0;
      }
      out.push({ kind: 'group', key: `g:${g.key}`, title: g.title, subtotal, byCell });
      for (const p of shown) out.push({ kind: 'part', key: `${g.key}|${p.partNo}`, part: p, partNo: p.partNo });
    }
    if (grid.unknownParts.length) {
      const byCell = new Map<string, number>();
      let subtotal = 0;
      for (const p of grid.unknownParts) {
        for (const [k, q] of grid.byPart.get(p) ?? []) byCell.set(k, (byCell.get(k) ?? 0) + q);
        subtotal += grid.partTotal.get(p) ?? 0;
      }
      out.push({ kind: 'group', key: 'g:unknown', title: 'Not in part list', subtotal, byCell });
      for (const p of grid.unknownParts) out.push({ kind: 'part', key: `unknown|${p}`, part: null, partNo: p });
    }
    return out;
  }, [grid, parts, process, onlyWithRejections]);

  const multiModelParts = useMemo(
    () => (parts ?? []).filter((p) => partSupportsProcess(p, process) && p.models.length > 1 && (grid?.partTotal.get(p.partNo) ?? 0) > 0).length,
    [parts, process, grid],
  );

  async function onExport() {
    if (!grids || !parts) return;
    setExporting(true);
    try {
      await exportChildRejectionsToExcel({ plant, month, layoutRows: layout?.rows ?? null, parts, grids, onlyWithRejections });
    } catch (e: any) {
      console.error('[ChildRejectionReport] export', e);
      notify('Export failed', e?.message ?? 'Could not create the Excel file.');
    } finally {
      setExporting(false);
    }
  }

  async function onEmail() {
    if (!grids || !parts) return;
    setEmailing(true);
    try {
      await emailChildRejectionsExcel({ plant, month, layoutRows: layout?.rows ?? null, parts, grids, onlyWithRejections });
    } catch (e: any) {
      console.error('[ChildRejectionReport] email', e);
      notify('Email failed', e?.message ?? 'Could not compose the email.');
    } finally {
      setEmailing(false);
    }
  }

  // Visible window of rows and days (see ROW_BUCKET / DAY_BUCKET above).
  const rowsTop = gridY + 1 + ROW_H * 2;
  const rowStart = Math.min(rows.length, Math.max(0, Math.floor((yBucket - rowsTop) / ROW_H) - ROW_OVERSCAN));
  const rowEnd = Math.min(rows.length, Math.max(0, Math.floor((yBucket - rowsTop + viewportH) / ROW_H) + ROW_BUCKET + ROW_OVERSCAN));
  const visibleRows = rows.slice(rowStart, rowEnd);
  const topPad = rowStart * ROW_H;
  const bottomPad = (rows.length - rowEnd) * ROW_H;
  const dayCount = grid?.days.length ?? 0;
  const dayStart = Math.min(dayCount, Math.max(0, Math.floor(xBucket / DAY_W) - DAY_OVERSCAN));
  const dayEnd = Math.min(dayCount, Math.floor((xBucket + viewportW) / DAY_W) + DAY_BUCKET + DAY_OVERSCAN);
  const visibleDays = grid ? grid.days.slice(dayStart, dayEnd) : [];
  const visibleColumns = columns.slice(dayStart * CHILD_SHIFTS.length, dayEnd * CHILD_SHIFTS.length);
  const leftPadW = dayStart * DAY_W;
  const rightPadW = (dayCount - dayEnd) * DAY_W;

  const today = productionDayKeyFor(Date.now());
  const thisMonth = today.slice(0, 7);

  return (
    <View style={styles.safeArea}>
      <ScrollView
        contentContainerStyle={styles.scroll}
        scrollEventThrottle={32}
        onLayout={(e) => setViewportH(e.nativeEvent.layout.height)}
        onScroll={(e) => {
          const step = ROW_H * ROW_BUCKET;
          setYBucket(Math.floor(e.nativeEvent.contentOffset.y / step) * step);
        }}
      >
        <Pressable onPress={() => navigation.goBack()} style={styles.backButton} hitSlop={12}>
          <Ionicons name="arrow-back" size={22} color="#8A96A3" />
          <Text style={styles.backText}>Back</Text>
        </Pressable>
        <Text style={styles.title}>Child Part Rejection Report</Text>
        <Text style={styles.subtitle}>Monthly rejections per child part, day and shift</Text>

        <Text style={styles.sectionLabel}>PLANT</Text>
        <View style={styles.chipsRow}>
          {PLANTS.map((p) => <Chip key={p} label={p} selected={plant === p} onPress={() => setPlant(p)} />)}
        </View>

        <Text style={styles.sectionLabel}>MONTH</Text>
        <View style={styles.monthRow}>
          <Pressable onPress={() => setMonth(shiftMonth(month, -1))} style={styles.navBtn} accessibilityLabel="Previous month">
            <Ionicons name="chevron-back" size={20} color="#ECEFF2" />
          </Pressable>
          <Text style={styles.monthText}>{monthTitle(month)}</Text>
          <Pressable
            onPress={() => setMonth(shiftMonth(month, 1))}
            disabled={month >= thisMonth}
            style={[styles.navBtn, month >= thisMonth && styles.disabled]}
            accessibilityLabel="Next month"
          >
            <Ionicons name="chevron-forward" size={20} color="#ECEFF2" />
          </Pressable>
        </View>

        <Text style={styles.sectionLabel}>PROCESS · MONTH TOTAL</Text>
        <View style={styles.cardsRow}>
          {CHILD_PROCESSES.map((p) => {
            const selected = process === p.key;
            return (
              <Pressable
                key={p.key}
                onPress={() => setProcess(p.key)}
                style={[styles.card, selected && styles.cardSelected]}
                accessibilityRole="button"
                accessibilityState={{ selected }}
              >
                <Text style={[styles.cardLabel, selected && { color: '#F2A93B' }]}>{p.label}</Text>
                <Text style={styles.cardValue}>{grids ? grids[p.key].grandTotal.toLocaleString() : '—'}</Text>
              </Pressable>
            );
          })}
        </View>

        <View style={styles.toolbar}>
          <View style={styles.switchRow}>
            <Switch
              value={onlyWithRejections}
              onValueChange={setOnlyWithRejections}
              trackColor={{ true: '#F2A93B88', false: '#2C343C' }}
              thumbColor={onlyWithRejections ? '#F2A93B' : '#8A96A3'}
              accessibilityLabel="Only parts with rejections"
            />
            <Text style={styles.switchLabel}>Only parts with rejections</Text>
          </View>
          <View style={styles.exportActions}>
            <Pressable
              onPress={onExport}
              disabled={!grid || exporting || emailing || layout === undefined}
              style={[styles.exportBtn, (!grid || exporting || emailing || layout === undefined) && styles.disabled]}
              accessibilityRole="button"
            >
              {exporting ? <ActivityIndicator color="#14181C" size="small" /> : <Ionicons name="download-outline" size={18} color="#14181C" />}
              <Text style={styles.exportText}>Export Excel</Text>
            </Pressable>
            <Pressable
              onPress={onEmail}
              disabled={!grid || exporting || emailing || layout === undefined}
              style={[styles.emailBtn, (!grid || exporting || emailing || layout === undefined) && styles.disabled]}
              accessibilityRole="button"
            >
              {emailing ? <ActivityIndicator color="#ECEFF2" size="small" /> : <Ionicons name="mail-outline" size={18} color="#ECEFF2" />}
              <Text style={styles.emailText}>Email</Text>
            </Pressable>
          </View>
        </View>
        {layout === null ? (
          <Text style={styles.muted}>Sheet layout not found (run the import script); the export will list parts in sheet order instead.</Text>
        ) : null}

        {error ? (
          <View style={styles.errorBox}>
            <Text style={styles.errorText}>{error}</Text>
            <Pressable onPress={load} style={styles.smallBtn}><Text style={styles.smallBtnText}>Try again</Text></Pressable>
          </View>
        ) : loading || !grid ? (
          <ActivityIndicator style={{ marginTop: 24 }} color="#8A96A3" />
        ) : rows.length === 0 ? (
          <Text style={[styles.muted, { marginTop: 16 }]}>
            No {processLabel(process)} rejections recorded for {plant} in {monthTitle(month)}.
          </Text>
        ) : (
          <>
            <Text style={[styles.muted, { marginBottom: 8 }]}>
              {processLabel(process)} · {plant} · {monthTitle(month)} — total {grid.grandTotal.toLocaleString()}
              {multiModelParts ? ` · ${multiModelParts} part${multiModelParts === 1 ? ' is' : 's are'} used in more than one model and counted in each model's subtotal` : ''}
            </Text>
            <View style={styles.grid} onLayout={(e) => setGridY(e.nativeEvent.layout.y)}>
              {/* Fixed left column */}
              <View style={{ width: LEFT_W }}>
                <View style={[styles.headCell, { width: LEFT_W, height: ROW_H * 2, alignItems: 'flex-start', paddingLeft: 8 }]}>
                  <Text style={styles.headText}>Part</Text>
                </View>
                {topPad > 0 ? <View style={{ height: topPad }} /> : null}
                {visibleRows.map((r) =>
                  r.kind === 'group' ? (
                    <View key={r.key} style={[styles.groupCell, { width: LEFT_W }]}>
                      <Text style={styles.groupText} numberOfLines={1}>{r.title}</Text>
                    </View>
                  ) : (
                    <View key={r.key} style={[styles.leftCell, { width: LEFT_W }, (grid.partTotal.get(r.partNo) ?? 0) > 0 && styles.activePartCell]}>
                      <Text style={styles.partNo} numberOfLines={1}>{r.partNo}</Text>
                      <Text style={styles.partName} numberOfLines={1}>{r.part?.partName ?? 'Not in part list'}</Text>
                    </View>
                  ),
                )}
                {bottomPad > 0 ? <View style={{ height: bottomPad }} /> : null}
                <View style={[styles.totalCell, { width: LEFT_W, alignItems: 'flex-start', paddingLeft: 8 }]}>
                  <Text style={styles.totalText}>TOTAL</Text>
                </View>
              </View>

              {/* Scrolling day columns */}
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator
                scrollEventThrottle={32}
                onLayout={(e) => setViewportW(e.nativeEvent.layout.width)}
                onScroll={(e) => {
                  const step = DAY_W * DAY_BUCKET;
                  setXBucket(Math.floor(e.nativeEvent.contentOffset.x / step) * step);
                }}
              >
                <View>
                  <View style={styles.row}>
                    {leftPadW > 0 ? <View style={{ width: leftPadW }} /> : null}
                    {visibleDays.map((d) => {
                      const [y, m, dd] = d.split('-').map(Number);
                      const dow = new Date(y, m - 1, dd).getDay();
                      return (
                        <View key={d} style={[styles.headCell, { width: DAY_W }, d === today && styles.todayHead]}>
                          <Text style={styles.headText}>{dd}</Text>
                          <Text style={[styles.headSub, dow === 0 && { color: '#F0A8A8' }]}>{WEEKDAY[dow]}</Text>
                        </View>
                      );
                    })}
                    {rightPadW > 0 ? <View style={{ width: rightPadW }} /> : null}
                    <View style={[styles.headCell, { width: TOTAL_W }]}><Text style={styles.headText}>Total</Text></View>
                  </View>
                  <View style={styles.row}>
                    {leftPadW > 0 ? <View style={{ width: leftPadW }} /> : null}
                    {visibleColumns.map((c) => (
                      <View key={c.key} style={[styles.headCell, styles.shiftHead, { width: CELL_W }]}>
                        <Text style={styles.headSub}>{c.shift}</Text>
                      </View>
                    ))}
                    {rightPadW > 0 ? <View style={{ width: rightPadW }} /> : null}
                    <View style={[styles.headCell, styles.shiftHead, { width: TOTAL_W }]} />
                  </View>
                  {topPad > 0 ? <View style={{ height: topPad }} /> : null}
                  {visibleRows.map((r) => {
                    const byCell = r.kind === 'group' ? r.byCell : grid.byPart.get(r.partNo);
                    const rowTotal = r.kind === 'group' ? r.subtotal : grid.partTotal.get(r.partNo) ?? 0;
                    const isGroup = r.kind === 'group';
                    const hasRejections = !isGroup && rowTotal > 0;
                    return (
                      <View key={r.key} style={styles.row}>
                        {leftPadW > 0 ? <View style={{ width: leftPadW }} /> : null}
                        {visibleColumns.map((c) => {
                          const q = byCell?.get(c.key) ?? 0;
                          return (
                            <View key={c.key} style={[isGroup ? styles.groupCell : styles.cell, { width: CELL_W }, c.shift === 'B' && styles.cellB, hasRejections && styles.activePartCell]}>
                              <Text style={[isGroup ? styles.groupNum : styles.num, q > 0 && !isGroup && styles.numActive]}>{q}</Text>
                            </View>
                          );
                        })}
                        {rightPadW > 0 ? <View style={{ width: rightPadW }} /> : null}
                        <View style={[isGroup ? styles.groupCell : styles.cell, { width: TOTAL_W }, hasRejections && styles.activePartCell]}>
                          <Text style={[isGroup ? styles.groupNum : styles.num, styles.bold, rowTotal > 0 && !isGroup && styles.numActive]}>
                            {rowTotal}
                          </Text>
                        </View>
                      </View>
                    );
                  })}
                  {bottomPad > 0 ? <View style={{ height: bottomPad }} /> : null}
                  <View style={styles.row}>
                    {leftPadW > 0 ? <View style={{ width: leftPadW }} /> : null}
                    {visibleColumns.map((c) => {
                      const q = grid.columnTotal.get(c.key) ?? 0;
                      return (
                        <View key={c.key} style={[styles.totalCell, { width: CELL_W }]}>
                          <Text style={styles.totalText}>{q}</Text>
                        </View>
                      );
                    })}
                    {rightPadW > 0 ? <View style={{ width: rightPadW }} /> : null}
                    <View style={[styles.totalCell, { width: TOTAL_W }]}>
                      <Text style={styles.totalText}>{grid.grandTotal}</Text>
                    </View>
                  </View>
                </View>
              </ScrollView>
            </View>
          </>
        )}
      </ScrollView>
    </View>
  );
}

const cellBase = { height: ROW_H, borderRightWidth: 1, borderBottomWidth: 1, borderColor: '#2C343C', alignItems: 'center' as const, justifyContent: 'center' as const };

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: '#14181C' },
  scroll: { paddingHorizontal: 20, paddingTop: 12, paddingBottom: 40 },
  backButton: { flexDirection: 'row', alignItems: 'center', gap: 4, marginBottom: 8, alignSelf: 'flex-start' },
  backText: { color: '#8A96A3', fontSize: 15 },
  title: { color: '#ECEFF2', fontSize: 22, fontWeight: '800' },
  subtitle: { color: '#8A96A3', fontSize: 13, marginTop: 4, marginBottom: 6 },
  sectionLabel: { color: '#F2A93B', fontSize: 12, fontWeight: '800', letterSpacing: 1.4, marginBottom: 8, marginTop: 14 },
  muted: { color: '#8A96A3', fontSize: 12, marginTop: 4 },
  disabled: { opacity: 0.4 },

  chipsRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: { borderWidth: 1, borderColor: '#2C343C', backgroundColor: '#1D2329', borderRadius: 16, paddingHorizontal: 16, paddingVertical: 10, minHeight: 44, justifyContent: 'center' },
  chipSelected: { borderColor: '#F2A93B', backgroundColor: '#F2A93B22' },
  chipText: { color: '#8A96A3', fontSize: 14, fontWeight: '700' },
  chipTextSelected: { color: '#F2A93B' },

  monthRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  navBtn: { width: 44, height: 44, borderRadius: 10, borderWidth: 1, borderColor: '#2C343C', backgroundColor: '#1D2329', alignItems: 'center', justifyContent: 'center' },
  monthText: { color: '#ECEFF2', fontSize: 17, fontWeight: '800', minWidth: 150, textAlign: 'center' },

  cardsRow: { flexDirection: 'row', gap: 10, flexWrap: 'wrap' },
  card: { flexGrow: 1, minWidth: 120, borderWidth: 1, borderColor: '#2C343C', backgroundColor: '#1D2329', borderRadius: 12, padding: 12 },
  cardSelected: { borderColor: '#F2A93B', backgroundColor: '#F2A93B14' },
  cardLabel: { color: '#8A96A3', fontSize: 12, fontWeight: '800', letterSpacing: 0.6, textTransform: 'uppercase' },
  cardValue: { color: '#ECEFF2', fontSize: 24, fontWeight: '900', marginTop: 4, fontVariant: ['tabular-nums'] },

  toolbar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10, marginTop: 16, marginBottom: 8 },
  switchRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  switchLabel: { color: '#ECEFF2', fontSize: 14 },
  exportBtn: { flexDirection: 'row', alignItems: 'center', gap: 8, height: 44, paddingHorizontal: 16, borderRadius: 10, backgroundColor: '#4C9A6A' },
  exportText: { color: '#14181C', fontSize: 15, fontWeight: '900' },
  exportActions: { flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
  emailBtn: { flexDirection: 'row', alignItems: 'center', gap: 8, height: 44, paddingHorizontal: 16, borderRadius: 10, backgroundColor: '#2C5D82' },
  emailText: { color: '#ECEFF2', fontSize: 15, fontWeight: '900' },

  errorBox: { borderWidth: 1, borderColor: '#F0A8A8', backgroundColor: '#F0A8A811', borderRadius: 10, padding: 12, marginTop: 12, gap: 8 },
  errorText: { color: '#F0A8A8', fontSize: 13 },
  smallBtn: { alignSelf: 'flex-start', paddingHorizontal: 12, height: 36, borderRadius: 8, borderWidth: 1, borderColor: '#2C343C', backgroundColor: '#1D2329', justifyContent: 'center' },
  smallBtnText: { color: '#ECEFF2', fontSize: 13, fontWeight: '700' },

  grid: { flexDirection: 'row', borderTopWidth: 1, borderLeftWidth: 1, borderColor: '#2C343C', borderRadius: 4 },
  row: { flexDirection: 'row' },
  headCell: { ...cellBase, height: ROW_H, backgroundColor: '#1D2329' },
  shiftHead: { backgroundColor: '#1A1F24' },
  todayHead: { backgroundColor: '#F2A93B22' },
  headText: { color: '#ECEFF2', fontSize: 12, fontWeight: '800' },
  headSub: { color: '#8A96A3', fontSize: 10.5, fontWeight: '700' },
  leftCell: { ...cellBase, alignItems: 'flex-start', paddingHorizontal: 8 },
  partNo: { color: '#ECEFF2', fontSize: 12, fontWeight: '800', fontVariant: ['tabular-nums'] },
  partName: { color: '#8A96A3', fontSize: 10.5 },
  cell: { ...cellBase },
  cellB: { backgroundColor: '#ffffff05' },
  activePartCell: { backgroundColor: '#4C9A6A33' },
  num: { color: '#5C6670', fontSize: 12, fontVariant: ['tabular-nums'] },
  numActive: { color: '#F2A93B', fontWeight: '800' },
  bold: { fontWeight: '800' },
  groupCell: { ...cellBase, backgroundColor: '#20272E', alignItems: 'flex-start', paddingHorizontal: 8 },
  groupText: { color: '#ECEFF2', fontSize: 11.5, fontWeight: '800', textTransform: 'uppercase', letterSpacing: 0.4 },
  groupNum: { color: '#C3CBD3', fontSize: 12, fontWeight: '700', fontVariant: ['tabular-nums'], alignSelf: 'center' },
  totalCell: { ...cellBase, backgroundColor: '#F2A93B1F' },
  totalText: { color: '#F2A93B', fontSize: 12, fontWeight: '900', fontVariant: ['tabular-nums'] },
});
