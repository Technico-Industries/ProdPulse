// src/screens/QualityOverviewScreen.tsx
//
// Quality Control MAIN dashboard — a summary of the Quality Report.
//
// ─── SOURCE OF TRUTH ─────────────────────────────────────────────────────────
// The existing Quality Report is QualityAnalysisScreen. It reads ONLY the
// `rejectionRecords` collection (written by RecordRejectionScreen), with a
// From/To range on the record's `date` string field, and computes every
// figure by summing `rejectionQty`. This dashboard does exactly the same:
//
//   one query  : rejectionRecords where date >= from && date <= to
//   total      : Σ rejectionQty                       (report "Total Rejection Qty")
//   records    : number of rejection docs             (report "Total Records")
//   groupings  : aggregateQty(records, keyFn) — the report's own helper,
//                Σ rejectionQty per key, sorted high → low
//
// No productionRecords, no production quantity, no Quality % / Rejection
// Rate — the Quality Report has no production denominator, so those
// figures aren't part of it and aren't invented here.
//
// Every section below (division → line tree, defect donut, stage,
// part, plant/workshop, daily totals, recent entries) is
// aggregated in memory from that single result set. Expanding a division
// never touches Firestore.
//
// ─── FIELDS (RecordRejectionScreen's schema, unchanged) ──────────────────────
//   date, plant, workshop, division, lineId, lineName, partName, stage,
//   rejectionQty, defect, remarks, reportedBy.name, createdAt
//
// Division is stamped on the record itself. RecordRejectionScreen only asks
// for (and stores) a division under the Assembly workshop, so other
// workshops' records carry division: null. The report charts those as
// "Unspecified"; here they're labelled by their workshop instead
// ("Welding Shop · no division") so the ranking stays readable — the
// grouping and totals are otherwise identical.

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  View,
  Text,
  Pressable,
  StyleSheet,
  ScrollView,
  RefreshControl,
  TextInput,
  Modal,
  ActivityIndicator,
  useWindowDimensions,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import WebRefreshButton from '../components/WebRefreshButton';
import { PROD_AI_BUTTON_CLEARANCE } from '../utils/prodAIPanelLayout';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useNavigation } from '@react-navigation/native';
import { collection, getDocs, query, where } from 'firebase/firestore';
import { PieChart } from 'react-native-gifted-charts';
import { db } from '../services/firebase';
import AppDrawer from '../components/AppDrawer';
import { QUALITY_MENU_ITEMS } from '../constants/qualityMenu';
import { PLANTS, WORKSHOPS, DIVISIONS } from '../constants/lineOptions';

// ─── Types (QualityAnalysisScreen's RejectionRecord, same mapping) ────────────

interface RejectionRecord {
  id: string;
  date: string | null;
  shift: string | null;
  plant: string | null;
  workshop: string | null;
  division: string | null;
  lineId: string | null;
  lineName: string | null;
  partName: string | null;
  stage: string | null;
  rejectionQty: number;
  defect: string | null;
  remarks: string | null;
  reportedByName: string | null;
  createdAtMs: number | null;
}

interface DateRange {
  from: string;
  to: string;
}

// Same palette QualityAnalysisScreen's charts use.
const SLICE_COLORS = ['#D64545', '#F2A93B', '#3E7CB1', '#4C9A6A', '#8A5CF5', '#E8C547', '#E0793C', '#5C6670'];
// Donut shows the top defects individually; the remainder is folded into
// one "Other defects" slice so the ring always sums to the total.
const DONUT_TOP = 7;

// ─── Helpers ──────────────────────────────────────────────────────────────────

function pad2(n: number) {
  return String(n).padStart(2, '0');
}

function todayStr() {
  const d = new Date();
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function dateStrDaysAgo(days: number) {
  const d = new Date();
  d.setDate(d.getDate() - days);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

// The day `days` after (or before, if negative) a YYYY-MM-DD date, local time.
function shiftDateStr(s: string, days: number) {
  const [y, m, d] = s.split('-').map(Number);
  const next = new Date(y, m - 1, d + days);
  return `${next.getFullYear()}-${pad2(next.getMonth() + 1)}-${pad2(next.getDate())}`;
}

function isValidDateStr(s: string) {
  return /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(new Date(`${s}T00:00:00`).getTime());
}

function formatDateInputValue(raw: string): string {
  const digits = raw.replace(/\D/g, '').slice(0, 8);
  const year = digits.slice(0, 4);
  const month = digits.slice(4, 6);
  const day = digits.slice(6, 8);
  let out = year;
  if (month) out += `-${month}`;
  if (day) out += `-${day}`;
  return out;
}

// "2026-10-05" → "05 Oct 2026", from the string's own parts (no UTC shift).
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
function prettyDate(s: string): string {
  if (!isValidDateStr(s)) return s;
  const [y, m, d] = s.split('-');
  return `${d} ${MONTHS[Number(m) - 1]} ${y}`;
}

function rangeLabel(r: DateRange): string {
  return r.from === r.to ? prettyDate(r.from) : `${prettyDate(r.from)} – ${prettyDate(r.to)}`;
}

function formatInt(n: number) {
  return Math.round(n).toLocaleString();
}

function pct(part: number, whole: number) {
  return whole > 0 ? Math.round((part / whole) * 1000) / 10 : 0;
}

// QualityAnalysisScreen's sameStr: an unset record field never excludes it.
function sameStr(a: string | null | undefined, b: string | null | undefined) {
  if (!a || !b) return true;
  return String(a).toLowerCase() === String(b).toLowerCase();
}

// QualityAnalysisScreen's aggregateQty — Σ rejectionQty per key, high → low.
// Extended only with a record count, which the report's Excel export also
// tabulates per group.
function aggregateQty(records: RejectionRecord[], keyFn: (r: RejectionRecord) => string | null) {
  const map = new Map<string, { qty: number; count: number }>();
  records.forEach((r) => {
    const key = keyFn(r) || 'Unspecified';
    const cur = map.get(key) ?? { qty: 0, count: 0 };
    cur.qty += r.rejectionQty || 0;
    cur.count += 1;
    map.set(key, cur);
  });
  return Array.from(map.entries())
    .map(([label, v]) => ({ label, qty: v.qty, count: v.count }))
    .sort((a, b) => b.qty - a.qty || a.label.localeCompare(b.label));
}

function divisionLabel(r: RejectionRecord): string {
  if (r.division && r.division.trim()) return r.division.trim();
  return r.workshop ? `${r.workshop} · no division` : 'Unspecified';
}

function lineLabel(r: RejectionRecord): string {
  return r.lineName || r.lineId || 'Unspecified line';
}

// ─── Date range modal ─────────────────────────────────────────────────────────

const PRESETS: { label: string; get: () => DateRange }[] = [
  { label: 'Today', get: () => ({ from: todayStr(), to: todayStr() }) },
  { label: 'Yesterday', get: () => ({ from: dateStrDaysAgo(1), to: dateStrDaysAgo(1) }) },
  { label: 'Last 7 days', get: () => ({ from: dateStrDaysAgo(6), to: todayStr() }) },
  // QualityAnalysisScreen's own default window.
  { label: 'Last 30 days', get: () => ({ from: dateStrDaysAgo(30), to: todayStr() }) },
];

function DateRangeModal({
  visible,
  value,
  onClose,
  onApply,
}: {
  visible: boolean;
  value: DateRange;
  onClose: () => void;
  onApply: (next: DateRange) => void;
}) {
  const [from, setFrom] = useState(value.from);
  const [to, setTo] = useState(value.to);

  useEffect(() => {
    if (visible) {
      setFrom(value.from);
      setTo(value.to);
    }
  }, [visible, value]);

  const bothValid = isValidDateStr(from) && isValidDateStr(to);
  const ordered = bothValid && from <= to;
  const hint = !bothValid
    ? 'Enter both dates as YYYY-MM-DD.'
    : !ordered
    ? '"From" date must be on or before "To" date.'
    : rangeLabel({ from, to });

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <Pressable style={styles.modalScrim} onPress={onClose}>
        <Pressable style={styles.modalCard} onPress={(e) => e.stopPropagation()}>
          <Text style={styles.modalTitle}>Report Period</Text>

          <View style={styles.presetRow}>
            {PRESETS.map((p) => {
              const v = p.get();
              const active = from === v.from && to === v.to;
              return (
                <Pressable
                  key={p.label}
                  onPress={() => {
                    setFrom(v.from);
                    setTo(v.to);
                  }}
                  style={[styles.presetChip, active && styles.presetChipActive]}
                >
                  <Text style={[styles.presetChipText, active && styles.presetChipTextActive]}>{p.label}</Text>
                </Pressable>
              );
            })}
          </View>

          <View style={styles.modalFields}>
            {[
              { label: 'FROM', value: from, set: setFrom },
              { label: 'TO', value: to, set: setTo },
            ].map((f) => (
              <View key={f.label} style={{ flex: 1, gap: 6 }}>
                <Text style={styles.modalFieldLabel}>{f.label}</Text>
                <View style={styles.modalInputRow}>
                  <Ionicons name="calendar-outline" size={15} color="#5C6670" />
                  <TextInput
                    style={styles.modalInput}
                    value={f.value}
                    onChangeText={(t) => f.set(formatDateInputValue(t))}
                    placeholder="YYYY-MM-DD"
                    placeholderTextColor="#5C6670"
                    keyboardType="number-pad"
                    maxLength={10}
                  />
                </View>
              </View>
            ))}
          </View>
          <Text style={[styles.modalHint, bothValid && !ordered && { color: '#F0A8A8' }]}>{hint}</Text>

          <View style={styles.modalActions}>
            <Pressable onPress={onClose} style={[styles.modalBtn, styles.modalBtnGhost]}>
              <Text style={styles.modalBtnGhostText}>Cancel</Text>
            </Pressable>
            <Pressable
              onPress={() => {
                if (ordered) onApply({ from, to });
              }}
              disabled={!ordered}
              style={[styles.modalBtn, styles.modalBtnPrimary, !ordered && styles.modalBtnDisabled]}
            >
              <Text style={styles.modalBtnPrimaryText}>Apply</Text>
            </Pressable>
          </View>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

// ─── Saved filters ────────────────────────────────────────────────────────────
//
// Report period + Plant/Shift/Workshop/Division survive a page reload / app
// restart until the user changes them. Same AsyncStorage approach
// (localStorage on web) as AdminOverviewScreen.

const PREFS_KEY = 'prodpulse.qualityOverview.filters.v1';

interface SavedFilters {
  range: DateRange;
  shift: string | null;
  plant: string | null;
  workshop: string | null;
  division: string | null;
}

// ─── Small presentational pieces ──────────────────────────────────────────────

// Compact dropdown for the dashboard filter row: a box showing the current
// value that opens a list (with an "All" option) in a modal.
function FilterDropdown({
  label,
  allLabel,
  value,
  options,
  onChange,
  formatOption = (o) => o,
  disabled = false,
  half = false,
}: {
  label: string;
  allLabel: string;
  value: string | null;
  options: readonly string[];
  onChange: (next: string | null) => void;
  formatOption?: (o: string) => string;
  disabled?: boolean;
  // Two per row on narrow screens. A chosen value then replaces the label, so
  // it isn't cut off; the accessible name keeps both.
  half?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const items: (string | null)[] = [null, ...options];
  return (
    <>
      <Pressable
        onPress={() => setOpen(true)}
        disabled={disabled}
        style={({ pressed }) => [
          styles.filterBox,
          half && styles.filterBoxHalf,
          value !== null && styles.filterBoxActive,
          disabled && styles.filterBoxDisabled,
          pressed && styles.pressed,
        ]}
        accessibilityRole="button"
        accessibilityLabel={`${label}: ${value ? formatOption(value) : allLabel}`}
      >
        {half && value !== null ? null : <Text style={styles.filterLabel}>{label}</Text>}
        <Text style={[styles.filterBoxText, half && value !== null && styles.filterBoxTextAlone]} numberOfLines={1}>
          {value ? formatOption(value) : 'All'}
        </Text>
        <Ionicons name="chevron-down" size={14} color={value !== null ? '#4C9A6A' : '#8A96A3'} />
      </Pressable>

      <Modal visible={open} transparent animationType="fade" onRequestClose={() => setOpen(false)}>
        <Pressable style={styles.modalScrim} onPress={() => setOpen(false)}>
          <Pressable style={styles.modalCard} onPress={(e) => e.stopPropagation()}>
            <Text style={styles.modalTitle}>Select {label}</Text>
            <ScrollView style={{ maxHeight: 360 }}>
              {items.map((o) => {
                const active = value === o;
                return (
                  <Pressable
                    key={o ?? 'all'}
                    onPress={() => {
                      onChange(o);
                      setOpen(false);
                    }}
                    style={({ pressed }) => [styles.filterOption, active && styles.filterOptionActive, pressed && styles.pressed]}
                  >
                    <Text style={[styles.filterOptionText, active && styles.filterOptionTextActive]}>
                      {o ? formatOption(o) : allLabel}
                    </Text>
                    {active ? <Ionicons name="checkmark" size={16} color="#4C9A6A" /> : null}
                  </Pressable>
                );
              })}
            </ScrollView>
          </Pressable>
        </Pressable>
      </Modal>
    </>
  );
}

function HeroStat({ label, value }: { label: string; value: number }) {
  return (
    <View style={styles.heroStat}>
      <Text style={styles.heroStatValue}>{formatInt(value)}</Text>
      <Text style={styles.heroStatLabel}>{label}</Text>
    </View>
  );
}

function ShareBar({ share }: { share: number }) {
  return (
    <View style={styles.shareTrack}>
      <View style={[styles.shareFill, { width: `${Math.min(100, Math.max(0, share))}%` }]} />
    </View>
  );
}

// A compact list card: label · share · qty over a bar of its share of the total.
function RankedCard({
  title,
  rows,
  total,
  limit,
  limitWord = 'Top',
  basis,
}: {
  title: string;
  rows: { label: string; qty: number; count: number }[];
  total: number;
  limit?: number;
  limitWord?: string;
  basis: `${number}%`;
}) {
  const shown = limit ? rows.slice(0, limit) : rows;
  return (
    <View style={[styles.card, styles.rankCard, { flexBasis: basis }]}>
      <View style={styles.blockHeader}>
        <Text style={styles.sectionTitle}>{title}</Text>
        {limit && rows.length > limit ? <Text style={styles.cardMeta}>{limitWord} {limit} of {rows.length}</Text> : null}
      </View>
      {shown.map((r) => (
        <View key={r.label} style={styles.rankItem}>
          <View style={styles.rankRow}>
            <Text style={styles.rankLabel} numberOfLines={2}>
              {r.label}
            </Text>
            <Text style={styles.shareText}>{pct(r.qty, total)}%</Text>
            <Text style={styles.rankQty}>{formatInt(r.qty)}</Text>
          </View>
          <ShareBar share={pct(r.qty, total)} />
        </View>
      ))}
    </View>
  );
}

// ─── Screen ───────────────────────────────────────────────────────────────────

export default function QualityOverviewScreen() {
  const navigation = useNavigation<any>();
  const { width } = useWindowDimensions();

  const [drawerOpen, setDrawerOpen] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [range, setRange] = useState<DateRange>({ from: todayStr(), to: todayStr() });
  // Client-side, over the fetched set — the same Shift/Plant/Workshop/Division
  // filters the report has. Division only exists under the Assembly workshop.
  const [shift, setShift] = useState<string | null>(null);
  const [plant, setPlant] = useState<string | null>(null);
  const [workshop, setWorkshop] = useState<string | null>(null);
  const [division, setDivision] = useState<string | null>(null);
  const showDivision = !workshop || workshop.toLowerCase().includes('assembly');

  // ── Restore saved filters once, on mount. The first fetch waits for this so
  // it never loads today's data only to replace it with the saved period's.
  const [prefsLoaded, setPrefsLoaded] = useState(false);
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const raw = await AsyncStorage.getItem(PREFS_KEY);
        if (!cancelled && raw) {
          const saved: Partial<SavedFilters> = JSON.parse(raw);
          const r = saved.range;
          if (r && isValidDateStr(r.from) && isValidDateStr(r.to) && r.from <= r.to) setRange({ from: r.from, to: r.to });
          if (saved.shift === 'A' || saved.shift === 'B') setShift(saved.shift);
          if (saved.plant && PLANTS.includes(saved.plant)) setPlant(saved.plant);
          if (saved.workshop && WORKSHOPS.includes(saved.workshop)) setWorkshop(saved.workshop);
          if (saved.division && DIVISIONS.includes(saved.division)) setDivision(saved.division);
        }
      } catch (e) {
        console.warn('[QualityOverview] could not restore saved filters', e);
      } finally {
        if (!cancelled) setPrefsLoaded(true);
      }
    })();
    return () => { cancelled = true; };
  }, []);

  // ── Persist on every change (after the restore, so the initial defaults
  // never overwrite what was stored).
  useEffect(() => {
    if (!prefsLoaded) return;
    const payload: SavedFilters = { range, shift, plant, workshop, division };
    AsyncStorage.setItem(PREFS_KEY, JSON.stringify(payload)).catch((e) =>
      console.warn('[QualityOverview] could not save filters', e)
    );
  }, [prefsLoaded, range, shift, plant, workshop, division]);

  // null while loading, so a new period never shows the previous one's data.
  const [records, setRecords] = useState<RejectionRecord[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [refreshing, setRefreshing] = useState(false);

  // Drops a slow response for a previously selected period.
  const requestId = useRef(0);

  // The Quality Report's exact query (QualityAnalysisScreen.handleSearch).
  // `silent` (pull-to-refresh) keeps the current period's data on screen
  // until the fresh result replaces it.
  const fetchRange = useCallback(async (r: DateRange, silent = false) => {
    const id = ++requestId.current;
    setLoadError(null);
    if (!silent) {
      setLoading(true);
      setRecords(null);
    }
    try {
      const snap = await getDocs(
        query(collection(db, 'rejectionRecords'), where('date', '>=', r.from), where('date', '<=', r.to))
      );
      if (id !== requestId.current) return;
      setRecords(
        snap.docs.map((d) => {
          const data: any = d.data();
          return {
            id: d.id,
            date: data.date ?? null,
            shift: data.shift ?? null,
            plant: data.plant ?? null,
            workshop: data.workshop ?? null,
            division: data.division ?? null,
            lineId: data.lineId ?? null,
            lineName: data.lineName ?? null,
            partName: data.partName ?? null,
            stage: data.stage ?? null,
            rejectionQty: data.rejectionQty ?? 0,
            defect: data.defect ?? null,
            remarks: data.remarks ?? null,
            reportedByName: data.submittedBy?.name ?? data.reportedBy?.name ?? null,
            createdAtMs: data.createdAt?.toMillis ? data.createdAt.toMillis() : null,
          };
        })
      );
    } catch (e) {
      if (id !== requestId.current) return;
      console.error('[QualityOverview] rejectionRecords fetch failed', e);
      setLoadError('Unable to load quality report.');
    } finally {
      if (id === requestId.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!prefsLoaded) return;
    fetchRange(range);
  }, [prefsLoaded, range, fetchRange]);

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      await fetchRange(range, true);
    } finally {
      setRefreshing(false);
    }
  }, [fetchRange, range]);

  const filtered = useMemo(
    () =>
      (records ?? []).filter(
        (r) =>
          (!shift || r.shift === shift) &&
          (!plant || sameStr(r.plant, plant)) &&
          (!workshop || sameStr(r.workshop, workshop)) &&
          (!division || sameStr(r.division, division))
      ),
    [records, shift, plant, workshop, division]
  );

  // ── Summary — the report's own summary cards.
  const summary = useMemo(() => {
    const totalQty = filtered.reduce((s, r) => s + (r.rejectionQty || 0), 0);
    return {
      totalQty,
      totalRecords: filtered.length,
      uniqueDefects: new Set(filtered.map((r) => r.defect).filter(Boolean)).size,
      uniqueParts: new Set(filtered.map((r) => r.partName).filter(Boolean)).size,
      uniqueLines: new Set(filtered.map((r) => r.lineId ?? r.lineName).filter(Boolean)).size,
    };
  }, [filtered]);

  // ── Division → line tree, both levels high → low.
  const divisions = useMemo(() => {
    const byDiv = new Map<string, RejectionRecord[]>();
    filtered.forEach((r) => {
      const key = divisionLabel(r);
      const list = byDiv.get(key);
      if (list) list.push(r);
      else byDiv.set(key, [r]);
    });
    return Array.from(byDiv.entries())
      .map(([label, recs]) => {
        const lines = aggregateQty(recs, lineLabel).map((l) => ({
          ...l,
          parts: Array.from(
            new Set(recs.filter((r) => lineLabel(r) === l.label).map((r) => r.partName).filter(Boolean) as string[])
          ),
        }));
        return { label, qty: recs.reduce((s, r) => s + (r.rejectionQty || 0), 0), count: recs.length, lines };
      })
      .sort((a, b) => b.qty - a.qty || a.label.localeCompare(b.label));
  }, [filtered]);

  // Highest division opens by default each time the data changes.
  useEffect(() => {
    setExpanded(divisions.length ? new Set([divisions[0].label]) : new Set());
  }, [divisions]);

  const toggle = (label: string) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(label)) next.delete(label);
      else next.add(label);
      return next;
    });

  // ── Defect distribution.
  const byDefect = useMemo(() => aggregateQty(filtered, (r) => r.defect), [filtered]);
  const donutSlices = useMemo(() => {
    const top = byDefect.slice(0, DONUT_TOP).map((d, i) => ({ ...d, color: SLICE_COLORS[i] }));
    const rest = byDefect.slice(DONUT_TOP);
    if (rest.length) {
      top.push({
        label: `Other defects (${rest.length} types)`,
        qty: rest.reduce((s, d) => s + d.qty, 0),
        count: rest.reduce((s, d) => s + d.count, 0),
        color: SLICE_COLORS[DONUT_TOP],
      });
    }
    return top.filter((s) => s.qty > 0);
  }, [byDefect]);

  // ── Remaining Quality Report breakdowns.
  const byStage = useMemo(() => aggregateQty(filtered, (r) => r.stage), [filtered]);
  const byPart = useMemo(() => aggregateQty(filtered, (r) => r.partName), [filtered]);
  const byPlant = useMemo(() => aggregateQty(filtered, (r) => r.plant), [filtered]);
  const byWorkshop = useMemo(() => aggregateQty(filtered, (r) => r.workshop), [filtered]);
  const byDate = useMemo(
    () =>
      aggregateQty(filtered, (r) => r.date)
        .filter((d) => d.label !== 'Unspecified')
        .sort((a, b) => b.label.localeCompare(a.label))
        .map((d) => ({ ...d, label: prettyDate(d.label) })),
    [filtered]
  );
  const recent = useMemo(
    () => filtered.slice().sort((a, b) => (b.createdAtMs ?? 0) - (a.createdAtMs ?? 0)).slice(0, 5),
    [filtered]
  );

  // ── Responsive layout — percentage bases in wrapping rows; cards grow to
  // fill each row, so nothing overflows.
  const isWide = width >= 760;
  const donutRadius = isWide ? 80 : Math.max(64, Math.min(80, (width - 48) / 4));

  const isMultiDay = range.from !== range.to;
  const showPlantCard = !plant && byPlant.length > 1;
  const infoCards = 3 + (showPlantCard ? 1 : 0) + (isMultiDay ? 1 : 0);
  const infoColumns = width >= 1000 ? (infoCards === 4 ? 4 : 3) : width >= 600 ? 2 : 1;
  const infoBasis = `${infoColumns === 1 ? 100 : Math.floor(94 / infoColumns)}%` as const;
  // The day arrows move a single-day period; no stepping into the future.
  const canStepForward = range.to < todayStr();
  const stepDay = (days: number) => {
    const next = shiftDateStr(range.from, days);
    setRange({ from: next, to: next });
  };
  const clearFilters = () => {
    setShift(null);
    setPlant(null);
    setWorkshop(null);
    setDivision(null);
  };
  const activeFilters = [shift ? `Shift ${shift}` : null, plant, workshop, division].filter(Boolean) as string[];
  const isEmptyPeriod = !loading && !loadError && records !== null && records.length === 0;
  const isEmptyPlant = !loading && !loadError && records !== null && records.length > 0 && filtered.length === 0;

  return (
    <View style={styles.root}>
      {/* ── Header ───────────────────────────────────────────────────── */}
      <View style={styles.header}>
        <Pressable
          onPress={() => setDrawerOpen(true)}
          hitSlop={12}
          style={({ pressed }) => [styles.hamburger, pressed && styles.pressed]}
          accessibilityRole="button"
          accessibilityLabel="Open menu"
        >
          <Ionicons name="menu" size={22} color="#ECEFF2" />
        </Pressable>
        <View style={{ flex: 1 }}>
          <Text style={styles.brand}>ProdPulse</Text>
          <Text style={styles.brandSub} numberOfLines={1}>Quality Report</Text>
        </View>
        <WebRefreshButton onRefresh={onRefresh} refreshing={refreshing} />
        <View style={styles.rolePill}>
          <Text style={styles.rolePillText}>QUALITY</Text>
        </View>
      </View>

      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={styles.scroll}
        showsVerticalScrollIndicator={false}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor="#4C9A6A" colors={['#4C9A6A']} />}
      >
        {/* ── Toolbar: period + filters ──────────────────────────────── */}
        <View style={styles.toolbar}>
          <View style={styles.dateRow}>
            <View style={styles.stepper}>
            {!isMultiDay ? (
              <Pressable
                onPress={() => stepDay(-1)}
                style={({ pressed }) => [styles.stepButton, pressed && styles.pressed]}
                accessibilityRole="button"
                accessibilityLabel="Previous day"
              >
                <Ionicons name="chevron-back" size={18} color="#ECEFF2" />
              </Pressable>
            ) : null}
            <Pressable
              onPress={() => setPickerOpen(true)}
              style={({ pressed }) => [styles.dateButton, !isMultiDay && styles.dateButtonStepped, pressed && styles.pressed]}
              accessibilityRole="button"
              accessibilityLabel={`Change report period, currently ${rangeLabel(range)}`}
            >
              <Ionicons name="calendar-outline" size={16} color="#4C9A6A" />
              <Text style={styles.dateButtonText}>{rangeLabel(range)}</Text>
              {isMultiDay ? <Ionicons name="chevron-down" size={16} color="#8A96A3" /> : null}
            </Pressable>
            {!isMultiDay ? (
              <Pressable
                onPress={() => stepDay(1)}
                disabled={!canStepForward}
                style={({ pressed }) => [styles.stepButton, pressed && styles.pressed, !canStepForward && styles.stepDisabled]}
                accessibilityRole="button"
                accessibilityLabel="Next day"
                accessibilityState={{ disabled: !canStepForward }}
              >
                <Ionicons name="chevron-forward" size={18} color="#ECEFF2" />
              </Pressable>
            ) : null}
            </View>
            {range.from === todayStr() && range.to === todayStr() ? (
              <View style={styles.relPill}>
                <Text style={styles.relPillText}>Today</Text>
              </View>
            ) : (
              <Pressable onPress={() => setRange({ from: todayStr(), to: todayStr() })} style={styles.linkButton} hitSlop={8} accessibilityRole="button">
                <Text style={styles.linkText}>Jump to today</Text>
              </Pressable>
            )}
          </View>
          <View style={styles.filterRow}>
            <FilterDropdown half={!isWide} label="Plant" allLabel="All plants" value={plant} options={PLANTS} onChange={setPlant} />
            <FilterDropdown
              half={!isWide}
              label="Shift"
              allLabel="All shifts"
              value={shift}
              options={['A', 'B']}
              formatOption={(o) => `Shift ${o}`}
              onChange={setShift}
            />
            <FilterDropdown
              half={!isWide}
              label="Workshop"
              allLabel="All workshops"
              value={workshop}
              options={WORKSHOPS}
              onChange={(w) => {
                setWorkshop(w);
                if (w && !w.toLowerCase().includes('assembly')) setDivision(null);
              }}
            />
            <FilterDropdown
              half={!isWide}
              label="Division"
              allLabel="All divisions"
              value={division}
              options={DIVISIONS}
              onChange={setDivision}
              disabled={!showDivision}
            />
            {activeFilters.length ? (
              <Pressable onPress={clearFilters} style={styles.linkButton} hitSlop={8} accessibilityRole="button">
                <Text style={styles.linkText}>Clear filters</Text>
              </Pressable>
            ) : null}
          </View>
        </View>

        {loading ? (
          <View style={styles.stateBlock}>
            <View style={[styles.card, styles.skeletonHero]} />
            <View style={[styles.mainRow, !isWide && styles.mainRowStacked, styles.fullWidth]}>
              <View style={[styles.card, styles.skeletonHalf, isWide && { flex: 3 }]} />
              <View style={[styles.card, styles.skeletonHalf, isWide && { flex: 2 }]} />
            </View>
            <View style={styles.loadingRow}>
              <ActivityIndicator size="small" color="#4C9A6A" />
              <Text style={styles.stateText}>Loading quality report…</Text>
            </View>
          </View>
        ) : loadError ? (
          <View style={styles.stateCard}>
            <View style={[styles.stateIcon, { borderColor: '#D64545', backgroundColor: '#D6454522' }]}>
              <Ionicons name="cloud-offline-outline" size={30} color="#D64545" />
            </View>
            <Text style={styles.stateTitle}>Unable to load quality report.</Text>
            <Text style={styles.stateText}>Check your connection and try again.</Text>
            <Pressable
              onPress={() => fetchRange(range)}
              style={({ pressed }) => [styles.retryButton, pressed && styles.pressed]}
              accessibilityRole="button"
              accessibilityLabel="Retry"
            >
              <Ionicons name="refresh" size={16} color="#ECEFF2" />
              <Text style={styles.retryText}>Retry</Text>
            </Pressable>
          </View>
        ) : isEmptyPeriod || isEmptyPlant ? (
          <View style={styles.stateCard}>
            <View style={[styles.stateIcon, { borderColor: '#5C6670', backgroundColor: '#5C667022' }]}>
              <Ionicons name="document-text-outline" size={30} color="#8A96A3" />
            </View>
            <Text style={styles.stateTitle}>{isEmptyPlant ? 'No records match these filters' : 'No rejections recorded'}</Text>
            <Text style={styles.stateText}>
              {isEmptyPlant
                ? `${records?.length} rejection records exist for this period, but none match ${activeFilters.join(' · ')}.`
                : 'No quality/rejection records were found for the selected period.'}
            </Text>
            <Text style={styles.stateDate}>{rangeLabel(range)}</Text>
            {isEmptyPlant ? (
              <Pressable
                onPress={clearFilters}
                style={({ pressed }) => [styles.retryButton, pressed && styles.pressed]}
                accessibilityRole="button"
              >
                <Ionicons name="close-circle-outline" size={16} color="#ECEFF2" />
                <Text style={styles.retryText}>Clear filters</Text>
              </Pressable>
            ) : null}
          </View>
        ) : (
          <>
            {/* ── Total rejections + the report's summary counts ───── */}
            <View style={[styles.card, styles.heroCard, isWide && styles.heroCardWide]}>
              <View style={styles.heroMain}>
                <Text style={styles.sectionTitle}>Total rejections</Text>
                <View style={styles.heroFigure}>
                  <Text style={styles.heroValue}>{formatInt(summary.totalQty)}</Text>
                  <Text style={styles.heroUnit}>rejected {summary.totalQty === 1 ? 'part' : 'parts'}</Text>
                </View>
                {/* The scope makes a filtered total unmistakable. */}
                <Text style={[styles.heroScope, activeFilters.length > 0 && styles.heroScopeFiltered]}>
                  {[activeFilters.length ? activeFilters.join(' · ') : 'All plants', rangeLabel(range)].join(' · ')}
                </Text>
              </View>
              <View style={[styles.heroStats, isWide && styles.heroStatsWide]}>
                <HeroStat label="Records" value={summary.totalRecords} />
                <HeroStat label="Defect types" value={summary.uniqueDefects} />
                <HeroStat label="Lines affected" value={summary.uniqueLines} />
                <HeroStat label="Parts affected" value={summary.uniqueParts} />
              </View>
            </View>

            {/* ── Division ranking + defect donut ──────────────────── */}
            <View style={[styles.mainRow, !isWide && styles.mainRowStacked]}>
              <View style={[styles.block, isWide && { flex: 3 }]}>
                <View style={styles.blockHeader}>
                  <Text style={styles.sectionTitle}>Rejections by division</Text>
                  <Text style={styles.cardMeta}>Highest first</Text>
                </View>
                {divisions.map((d) => {
                  const open = expanded.has(d.label);
                  const share = pct(d.qty, summary.totalQty);
                  return (
                    <View key={d.label} style={[styles.divCard, open && styles.divCardOpen]}>
                      <Pressable
                        onPress={() => toggle(d.label)}
                        style={({ pressed }) => [styles.divHeader, pressed && styles.pressed]}
                        accessibilityRole="button"
                        accessibilityState={{ expanded: open }}
                        accessibilityLabel={`${d.label}, ${d.qty} rejections. ${open ? 'Collapse' : 'Expand'}`}
                      >
                        <Ionicons name={open ? 'chevron-down' : 'chevron-forward'} size={18} color="#8A96A3" />
                        <View style={{ flex: 1 }}>
                          <Text style={styles.divName} numberOfLines={2}>
                            {d.label}
                          </Text>
                          <Text style={styles.divMeta}>
                            {d.lines.length} {d.lines.length === 1 ? 'line' : 'lines'} · {share}% of total
                          </Text>
                        </View>
                        <View style={{ alignItems: 'flex-end' }}>
                          <Text style={styles.divQty}>{formatInt(d.qty)}</Text>
                          <Text style={styles.divQtyUnit}>rejects</Text>
                        </View>
                      </Pressable>
                      <View style={styles.divBar}>
                        <ShareBar share={share} />
                      </View>
                      {open ? (
                        <View style={styles.lineList}>
                          {d.lines.map((l, i) => (
                            <View key={l.label} style={[styles.lineRow, i > 0 && styles.rowBorder]}>
                              <View style={{ flex: 1 }}>
                                <Text style={styles.lineName} numberOfLines={1}>
                                  {l.label}
                                </Text>
                                <Text style={styles.lineSub} numberOfLines={1}>
                                  {[l.parts.join(', '), `${l.count} ${l.count === 1 ? 'entry' : 'entries'}`]
                                    .filter(Boolean)
                                    .join(' · ')}
                                </Text>
                              </View>
                              <Text style={styles.lineQty}>{formatInt(l.qty)}</Text>
                            </View>
                          ))}
                        </View>
                      ) : null}
                    </View>
                  );
                })}
              </View>

              <View style={[styles.block, isWide && { flex: 2 }]}>
                <Text style={styles.sectionTitle}>Defect types</Text>
                <View style={[styles.card, styles.donutCard]}>
                  <PieChart
                    data={donutSlices.map((s) => ({ value: s.qty, color: s.color }))}
                    donut
                    radius={donutRadius}
                    innerRadius={donutRadius * 0.64}
                    innerCircleColor="#1D2329"
                    centerLabelComponent={() => (
                      <View style={{ alignItems: 'center' }}>
                        <Text style={styles.donutCenterValue}>{pct(donutSlices[0]?.qty ?? 0, summary.totalQty)}%</Text>
                        <Text style={styles.donutCenterLabel}>top defect</Text>
                      </View>
                    )}
                  />
                  <View style={styles.legend}>
                    {donutSlices.map((s) => (
                      <View key={s.label} style={styles.legendRow}>
                        <View style={[styles.legendDot, { backgroundColor: s.color }]} />
                        <Text style={styles.legendText} numberOfLines={2}>
                          {s.label}
                        </Text>
                        <Text style={styles.shareText}>{pct(s.qty, summary.totalQty)}%</Text>
                        <Text style={styles.legendValue}>{formatInt(s.qty)}</Text>
                      </View>
                    ))}
                  </View>
                </View>
              </View>
            </View>

            {/* ── Remaining Quality Report breakdowns ──────────────── */}
            <View style={styles.grid}>
              <RankedCard title="By stage" rows={byStage} total={summary.totalQty} basis={infoBasis} />
              <RankedCard title="Top parts" rows={byPart} total={summary.totalQty} limit={5} basis={infoBasis} />
              {showPlantCard ? <RankedCard title="By plant" rows={byPlant} total={summary.totalQty} basis={infoBasis} /> : null}
              <RankedCard title="By workshop" rows={byWorkshop} total={summary.totalQty} basis={infoBasis} />
              {isMultiDay ? (
                <RankedCard title="Daily rejections" rows={byDate} total={summary.totalQty} limit={7} limitWord="Latest" basis={infoBasis} />
              ) : null}
            </View>

            {/* ── Latest entries ───────────────────────────────────── */}
            <View style={styles.block}>
              <View style={styles.blockHeader}>
                <Text style={styles.sectionTitle}>Latest entries</Text>
                <Pressable
                  onPress={() => navigation.navigate('QualityAnalysis')}
                  hitSlop={8}
                  style={styles.linkButton}
                  accessibilityRole="button"
                  accessibilityLabel="Open the full Quality Report"
                >
                  <Text style={styles.linkText}>Full Quality Report</Text>
                  <Ionicons name="chevron-forward" size={14} color="#6BA6D8" />
                </Pressable>
              </View>
              <View style={styles.card}>
                {recent.map((r, i) => (
                  <View key={r.id} style={[styles.entryRow, i > 0 && styles.rowBorder]}>
                    <View style={{ flex: 1, gap: 2 }}>
                      <Text style={styles.entryTitle} numberOfLines={2}>
                        {r.defect || '—'} · {r.lineName || '—'}
                      </Text>
                      <Text style={styles.entryMeta} numberOfLines={2}>
                        {[
                          r.partName,
                          r.stage,
                          isMultiDay && r.date ? prettyDate(r.date) : null,
                          r.reportedByName ? `by ${r.reportedByName}` : null,
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </Text>
                      {r.remarks ? (
                        <Text style={styles.entryRemarks} numberOfLines={2}>
                          "{r.remarks}"
                        </Text>
                      ) : null}
                    </View>
                    <Text style={styles.entryQty}>{formatInt(r.rejectionQty || 0)}</Text>
                  </View>
                ))}
              </View>
            </View>
          </>
        )}
      </ScrollView>

      <DateRangeModal
        visible={pickerOpen}
        value={range}
        onClose={() => setPickerOpen(false)}
        onApply={(next) => {
          setPickerOpen(false);
          if (next.from !== range.from || next.to !== range.to) setRange(next);
        }}
      />

      <AppDrawer
        visible={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        items={QUALITY_MENU_ITEMS}
        dashboardSubtitle="Quality report summary"
      />
    </View>
  );
}

// ─── Styles — ProdPulse palette, same tokens as the other overviews ───────────

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#14181C' },

  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
    paddingTop: 10,
    paddingBottom: 10,
    borderBottomWidth: 1,
    borderBottomColor: '#2C343C',
  },
  hamburger: {
    width: 40,
    height: 40,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#2C343C',
    backgroundColor: '#1D2329',
    alignItems: 'center',
    justifyContent: 'center',
  },
  pressed: { backgroundColor: '#242B32', borderColor: '#3A434C' },
  brand: { color: '#ECEFF2', fontSize: 16, fontWeight: '900', letterSpacing: 0.3 },
  brandSub: { color: '#8A96A3', fontSize: 11.5, marginTop: 1 },
  rolePill: {
    borderWidth: 1,
    borderColor: '#4C9A6A',
    backgroundColor: '#4C9A6A22',
    borderRadius: 20,
    paddingHorizontal: 8,
    paddingVertical: 3,
  },
  rolePillText: { color: '#4C9A6A', fontSize: 10, fontWeight: '900', letterSpacing: 1 },

  // Bottom padding clears the pager's page tabs and the floating Prod AI
  // button (admin). Capped width keeps cards readable on large monitors.
  scroll: {
    width: '100%',
    maxWidth: 1280,
    alignSelf: 'center',
    paddingHorizontal: 12,
    paddingTop: 12,
    paddingBottom: PROD_AI_BUTTON_CLEARANCE,
    gap: 12,
  },
  fullWidth: { width: '100%' },
  sectionTitle: { color: '#ECEFF2', fontSize: 14, fontWeight: '700' },
  block: { gap: 8 },
  blockHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 },
  rowBorder: { borderTopWidth: 1, borderTopColor: '#2C343C' },
  linkButton: { flexDirection: 'row', alignItems: 'center', gap: 2, minHeight: 32, paddingHorizontal: 4 },
  linkText: { color: '#6BA6D8', fontSize: 12.5, fontWeight: '700' },

  // Toolbar: period + filters
  toolbar: { gap: 8 },
  dateRow: { flexDirection: 'row', alignItems: 'center', gap: 10, flexWrap: 'wrap' },
  stepper: {
    flexDirection: 'row',
    flexShrink: 1,
    backgroundColor: '#1D2329',
    borderWidth: 1,
    borderColor: '#2C343C',
    borderRadius: 10,
    overflow: 'hidden',
  },
  stepButton: { width: 40, height: 40, alignItems: 'center', justifyContent: 'center' },
  stepDisabled: { opacity: 0.3 },
  dateButton: { flexDirection: 'row', alignItems: 'center', gap: 7, height: 40, paddingHorizontal: 12, flexShrink: 1 },
  dateButtonStepped: { borderLeftWidth: 1, borderRightWidth: 1, borderColor: '#2C343C' },
  dateButtonText: { color: '#ECEFF2', fontSize: 14, fontWeight: '700', flexShrink: 1, fontVariant: ['tabular-nums'] },
  relPill: {
    borderWidth: 1,
    borderColor: '#4C9A6A',
    backgroundColor: '#4C9A6A22',
    borderRadius: 16,
    paddingHorizontal: 9,
    paddingVertical: 4,
  },
  relPillText: { color: '#6DBB8B', fontSize: 11.5, fontWeight: '800' },
  presetRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  filterRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 },
  filterLabel: { color: '#8A96A3', fontSize: 12, fontWeight: '600' },
  filterBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    height: 40,
    flexGrow: 1,
    flexShrink: 1,
    minWidth: 150,
    paddingHorizontal: 11,
    borderWidth: 1,
    borderColor: '#2C343C',
    backgroundColor: '#1D2329',
    borderRadius: 10,
  },
  filterBoxHalf: { flexBasis: '40%' },
  filterBoxTextAlone: { textAlign: 'left' },
  filterBoxActive: { borderColor: '#4C9A6A', backgroundColor: '#4C9A6A1F' },
  filterBoxDisabled: { opacity: 0.4 },
  filterBoxText: { flex: 1, color: '#ECEFF2', fontSize: 12.5, fontWeight: '700', textAlign: 'right' },
  filterOptionTextActive: { color: '#6DBB8B', fontWeight: '700' },
  filterOption: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 8,
    paddingVertical: 8,
    borderRadius: 8,
  },
  filterOptionActive: { backgroundColor: '#4C9A6A18' },
  filterOptionText: { color: '#ECEFF2', fontSize: 13 },
  presetChip: {
    borderWidth: 1,
    borderColor: '#2C343C',
    backgroundColor: '#1D2329',
    borderRadius: 16,
    paddingHorizontal: 9,
    paddingVertical: 5,
  },
  presetChipActive: { borderColor: '#4C9A6A', backgroundColor: '#4C9A6A22' },
  presetChipText: { color: '#8A96A3', fontSize: 11.5, fontWeight: '600' },
  presetChipTextActive: { color: '#4C9A6A' },

  // Hero
  heroCard: { padding: 16, gap: 16 },
  heroCardWide: { flexDirection: 'row', alignItems: 'center', padding: 20 },
  heroMain: { flex: 1 },
  heroFigure: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', columnGap: 10, marginTop: 6 },
  heroValue: { color: '#ECEFF2', fontSize: 48, fontWeight: '800', letterSpacing: -1.5, fontVariant: ['tabular-nums'] },
  heroUnit: { color: '#A3AEB9', fontSize: 14 },
  heroScope: { color: '#A3AEB9', fontSize: 12, marginTop: 8 },
  heroScopeFiltered: { color: '#6DBB8B', fontWeight: '700' },
  heroStats: { flexDirection: 'row', flexWrap: 'wrap', rowGap: 12, borderTopWidth: 1, borderTopColor: '#2C343C', paddingTop: 14 },
  heroStatsWide: { flex: 1, borderTopWidth: 0, paddingTop: 0, borderLeftWidth: 1, borderLeftColor: '#2C343C', paddingLeft: 20 },
  heroStat: { width: '50%', gap: 2 },
  heroStatValue: { color: '#ECEFF2', fontSize: 22, fontWeight: '800', fontVariant: ['tabular-nums'] },
  heroStatLabel: { color: '#A3AEB9', fontSize: 12 },

  // Division ranking + donut
  mainRow: { flexDirection: 'row', gap: 12, alignItems: 'flex-start' },
  mainRowStacked: { flexDirection: 'column', alignItems: 'stretch' },
  divCard: {
    backgroundColor: '#1D2329',
    borderWidth: 1,
    borderColor: '#2C343C',
    borderRadius: 12,
    overflow: 'hidden',
  },
  divCardOpen: { borderColor: '#3A434C' },
  divHeader: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12, paddingTop: 11, paddingBottom: 9 },
  divName: { color: '#ECEFF2', fontSize: 14, fontWeight: '700' },
  divMeta: { color: '#A3AEB9', fontSize: 11.5, marginTop: 2 },
  divQty: { color: '#ECEFF2', fontSize: 18, fontWeight: '800', fontVariant: ['tabular-nums'] },
  divQtyUnit: { color: '#A3AEB9', fontSize: 11 },
  divBar: { paddingHorizontal: 12, paddingBottom: 12 },
  shareTrack: { height: 5, borderRadius: 3, backgroundColor: '#2C343C', overflow: 'hidden' },
  shareFill: { height: 5, borderRadius: 3, backgroundColor: '#D64545' },
  shareText: { color: '#A3AEB9', fontSize: 12, fontVariant: ['tabular-nums'] },
  lineList: { paddingRight: 12, paddingLeft: 38, paddingVertical: 2, backgroundColor: '#191E23' },
  lineRow: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 8 },
  lineName: { color: '#ECEFF2', fontSize: 13, fontWeight: '600' },
  lineSub: { color: '#A3AEB9', fontSize: 11.5, marginTop: 1 },
  lineQty: { color: '#ECEFF2', fontSize: 14, fontWeight: '700', fontVariant: ['tabular-nums'] },

  card: {
    backgroundColor: '#1D2329',
    borderWidth: 1,
    borderColor: '#2C343C',
    borderRadius: 12,
    padding: 14,
  },
  cardMeta: { color: '#A3AEB9', fontSize: 11.5 },

  donutCard: { alignItems: 'center' },
  donutCenterValue: { color: '#ECEFF2', fontSize: 22, fontWeight: '800', fontVariant: ['tabular-nums'] },
  donutCenterLabel: { color: '#A3AEB9', fontSize: 11.5 },
  legend: { alignSelf: 'stretch', marginTop: 14, gap: 8 },
  legendRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  legendDot: { width: 10, height: 10, borderRadius: 5 },
  legendText: { color: '#ECEFF2', fontSize: 12.5, flex: 1 },
  legendValue: {
    color: '#ECEFF2',
    fontSize: 13,
    fontWeight: '700',
    minWidth: 40,
    textAlign: 'right',
    fontVariant: ['tabular-nums'],
  },

  // Ranked cards
  rankCard: { flexGrow: 1, gap: 10 },
  rankItem: { gap: 5 },
  rankRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  rankLabel: { color: '#ECEFF2', fontSize: 12.5, flex: 1 },
  rankQty: {
    color: '#ECEFF2',
    fontSize: 13,
    fontWeight: '700',
    minWidth: 40,
    textAlign: 'right',
    fontVariant: ['tabular-nums'],
  },

  // Latest entries
  entryRow: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 9 },
  entryTitle: { color: '#ECEFF2', fontSize: 13, fontWeight: '700' },
  entryMeta: { color: '#A3AEB9', fontSize: 11.5 },
  entryRemarks: { color: '#A3AEB9', fontSize: 11.5, fontStyle: 'italic' },
  entryQty: { color: '#ECEFF2', fontSize: 15, fontWeight: '800', fontVariant: ['tabular-nums'] },

  // Loading / empty / error
  stateBlock: { gap: 12, alignItems: 'center' },
  skeletonHero: { width: '100%', height: 150 },
  skeletonHalf: { height: 200 },
  loadingRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  stateCard: {
    backgroundColor: '#1D2329',
    borderWidth: 1,
    borderColor: '#2C343C',
    borderRadius: 14,
    paddingVertical: 25,
    paddingHorizontal: 17,
    alignItems: 'center',
    gap: 6,
  },
  stateIcon: {
    width: 64,
    height: 64,
    borderRadius: 32,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 4,
  },
  stateTitle: { color: '#ECEFF2', fontSize: 15, fontWeight: '800', textAlign: 'center' },
  stateText: { color: '#8A96A3', fontSize: 12, textAlign: 'center' },
  stateDate: { color: '#ECEFF2', fontSize: 13, fontWeight: '800' },
  retryButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    borderWidth: 1,
    borderColor: '#2C343C',
    backgroundColor: '#14181C',
    borderRadius: 9,
    paddingHorizontal: 18,
    paddingVertical: 10,
    marginTop: 8,
  },
  retryText: { color: '#ECEFF2', fontSize: 12.5, fontWeight: '700' },

  // Period modal
  modalScrim: {
    flex: 1,
    backgroundColor: '#000000AA',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
  },
  modalCard: {
    width: '100%',
    maxWidth: 420,
    backgroundColor: '#1A1F25',
    borderWidth: 1,
    borderColor: '#2C343C',
    borderRadius: 14,
    padding: 18,
    gap: 12,
  },
  modalTitle: { color: '#ECEFF2', fontSize: 16.5, fontWeight: '800' },
  modalFields: { flexDirection: 'row', gap: 10 },
  modalFieldLabel: { color: '#5C6670', fontSize: 10.5, fontWeight: '800', letterSpacing: 1.2 },
  modalInputRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderWidth: 1,
    borderColor: '#2C343C',
    backgroundColor: '#14181C',
    borderRadius: 10,
    paddingHorizontal: 10,
  },
  modalInput: { flex: 1, minWidth: 0, height: 44, color: '#ECEFF2', fontSize: 14.5 },
  modalHint: { color: '#5C6670', fontSize: 12 },
  modalActions: { flexDirection: 'row', gap: 10, justifyContent: 'flex-end', marginTop: 2 },
  modalBtn: { borderRadius: 9, paddingHorizontal: 18, paddingVertical: 10 },
  modalBtnGhost: { borderWidth: 1, borderColor: '#2C343C' },
  modalBtnGhostText: { color: '#8A96A3', fontSize: 13.5, fontWeight: '700' },
  modalBtnPrimary: { backgroundColor: '#4C9A6A' },
  modalBtnPrimaryText: { color: '#0E1216', fontSize: 13.5, fontWeight: '800' },
  modalBtnDisabled: { opacity: 0.4 },
});
