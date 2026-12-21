// src/screens/AdminOverviewScreen.tsx
//
// Admin MAIN dashboard — a digital production overview for ONE selected day.
//
// Deliberately chart-free: production against target, quality, one row of
// operations tiles, then efficiency per division. Each figure appears once. The analytics screens (KPIAnalysis / GenerateReport /
// QualityAnalysis) keep their charts; they're reachable from the hamburger
// drawer (src/components/AppDrawer.tsx).
//
// DATA SOURCE — the real `productionRecords` collection written by
// RecordProductionScreen. Same collection, same production-date range
// (services/productionRecordQueries) and same per-record field names
// GenerateReportScreen and KPIAnalysisScreen already use. Nothing here reads
// sampleProductionRecords (the seed script's collection) or any mock data.
//
// ONE Firestore read per date change. Every KPI below is then computed
// locally from that result set — no per-KPI and no per-line queries.
//
// FORMULAS are the project's existing ones, not new inventions:
//   totalProduction  = Σ producedThisSlot          (GenerateReportScreen summary)
//   plannedTotal     = Σ expectedParts             (GenerateReportScreen summary)
//   lossParts        = Σ lossParts ?? max(0, expected - produced)
//   downtimeMinutes  = every stop of the day's sessions, each once and in
//                      full: live activeSessions (a running stop up to
//                      now), admin-ended archives and Finalize's
//                      shiftSummaries, with record stopEvents only for
//                      stops none of those hold (utils/downtime
//                      collectDowntimeIntervals — the same rule Generate
//                      Report uses, so the two always agree).
//   efficiency       = produced / expected * 100   (GenerateReportScreen summary)
//   achievementPct   = actual / plan * 100         (KPIAnalysisScreen totals — same figure)
//   goodParts        = Σ producedThisSlot  (KPIAnalysisScreen: produced is the GOOD output)
//   rejected         = Σ rejections        (Record Production's rejection counter)
//   inspected        = goodParts + rejected
//   rejectionPct     = rejected / inspected * 100  (KPIAnalysisScreen formula)
//   qualityPct       = 100 - rejectionPct          (see src/utils/qualityMetrics.ts)
// The quality figures use only records that carry the counter (legacy ones
// without it are left out). rejectionRecords (Record Rejection screen) are
// not added — they may log the same parts.
//   operatorHours    = Σ operatorCount × productiveMinutes / 60  (KPIAnalysisScreen byLine)
//   pcsPerManHour    = actual / operatorHours      (KPIAnalysisScreen totals)

import React, { useCallback, useEffect, useMemo, useState } from 'react';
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
import LiveDashboardButton from '../components/LiveDashboardButton';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { collection, getDocs, onSnapshot } from 'firebase/firestore';
import { db } from '../services/firebase';
import { fetchProductionRecordsForDateRange } from '../services/productionRecordQueries';
import { PLANTS, WORKSHOPS, DIVISIONS, WELDING_DIVISIONS, divisionsForWorkshop, workshopHasDivisions } from '../constants/lineOptions';
import AppDrawer from '../components/AppDrawer';
import { PROD_AI_BUTTON_CLEARANCE } from '../utils/prodAIPanelLayout';
import { ADMIN_MENU_ITEMS } from '../constants/adminMenu';
import { counterQuality } from '../utils/qualityMetrics';
import { buildDivisionEfficiency } from '../utils/divisionEfficiency';
import { otHoursTotal } from '../utils/otHours';
import {
  DowntimeSessionLike,
  DowntimeSessionSource,
  DowntimeSummarySource,
  collectDowntimeIntervals,
  formatDowntimeMinutes,
  isAnyStopRunning,
  totalDowntimeMinutes,
} from '../utils/downtime';
import { fetchDowntimeSourcesForDateRange } from '../services/downtimeSources';

// ─── Types ────────────────────────────────────────────────────────────────────
// Same field set the other production screens map off each Firestore doc.

interface StopEventRecord {
  reason: string;
  durationMinutes?: number | null;
}

// The authoritative plant / workshop / division for a line, read from the
// `productionLines` collection. See the resolution note on `resolvedRecords`.
interface Line {
  id: string;
  plant: string | null;
  workshop: string | null;
  division: string | null;
  lineName: string | null;
}

interface ProductionRecord {
  id: string;
  shift: 'A' | 'B';
  plant: string | null;
  workshop: string | null;
  division: string | null;
  lineId: string | null;
  lineName: string | null;
  partName: string | null;
  productionDate: string | null;
  expectedParts: number | null;
  producedThisSlot: number | null;
  lossParts: number | null;
  rejections: number | null;
  stopEvents: StopEventRecord[] | null;
  operatorCount: number;
  productiveMinutes: number | null;
  createdAtMs: number | null;
  // OT hours (utils/otHours): stored on newer records, else from the slot window.
  otHours: number | null;
  slotEndMinutesAbs: number | null;
  hourStartMinutesAbs: number | null;
}

// ─── Date helpers (identical to GenerateReportScreen's) ───────────────────────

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

// Auto-inserts the dashes as the admin types — same helper and the same
// YYYY-MM-DD grouping as GenerateReportScreen, because the value feeds the
// same `new Date(`${s}T00:00:00`)` → Timestamp conversion.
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

// "2026-10-05" → "05 Oct 2026". Built from the string's own parts rather
// than Date.toLocaleDateString, so there's no UTC-parse day shift.
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
function prettyDate(s: string): string {
  if (!isValidDateStr(s)) return s;
  const [y, m, d] = s.split('-');
  return `${d} ${MONTHS[Number(m) - 1]} ${y}`;
}

function round1(n: number) {
  return Math.round(n * 10) / 10;
}

function formatInt(n: number) {
  return Math.round(n).toLocaleString();
}

// Downtime display — see formatDowntimeMinutes for the rounding policy
// ("4.2 min" under an hour, "1h 5m" after).
const formatMinutes = formatDowntimeMinutes;

// Case/whitespace-insensitive equality — same helper GenerateReportScreen
// and KPIAnalysisScreen compare filter values with, so "matches" means the
// same thing on all three screens even when hand-edited Firestore data
// drifts in case or trailing spaces.
function sameValue(a: string | null | undefined, b: string | null | undefined) {
  if (a == null || b == null) return false;
  return String(a).trim().toLowerCase() === String(b).trim().toLowerCase();
}

// Division only applies under the Assembly workshop — matched by substring
// rather than an exact label, exactly as GenerateReportScreen does it.
function isAssemblyWorkshop(w: string | null) {
  // Workshops with a Division filter: Assembly, and Welding (Div-1 … Div-5).
  return workshopHasDivisions(w);
}

// ─── Saved selection ──────────────────────────────────────────────────────────
//
// Date + Plant + Workshop + Division survive a page reload / app restart, so
// the admin lands back on exactly the view they left. Stored in
// AsyncStorage (localStorage on web — the same dependency firebase.ts
// already uses for auth persistence), under one versioned key so the shape
// can change later without reading a stale object.

const PREFS_KEY = 'prodpulse.adminOverview.selection.v1';

interface SavedSelection {
  selectedDate: string;
  plant: string | null;
  workshop: string | null;
  division: string | null;
}

// Shared colour bands — the same thresholds GenerateReportScreen and
// KPIAnalysisScreen already colour their stat cards with.
function efficiencyColor(pct: number) {
  return pct >= 85 ? '#4C9A6A' : pct >= 60 ? '#F2A93B' : '#D64545';
}
function rejectionColor(pct: number) {
  return pct <= 2 ? '#4C9A6A' : pct <= 5 ? '#F2A93B' : '#D64545';
}

// ─── Date picker modal ────────────────────────────────────────────────────────

function DatePickerModal({
  visible,
  value,
  onClose,
  onApply,
}: {
  visible: boolean;
  value: string;
  onClose: () => void;
  onApply: (next: string) => void;
}) {
  const [draft, setDraft] = useState(value);

  useEffect(() => {
    if (visible) setDraft(value);
  }, [visible, value]);

  const valid = isValidDateStr(draft);

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <Pressable style={styles.modalScrim} onPress={onClose}>
        <Pressable style={styles.modalCard} onPress={(e) => e.stopPropagation()}>
          <Text style={styles.modalTitle}>Select Date</Text>

          <View style={styles.presetRow}>
            {[
              { label: 'Today', get: todayStr },
              { label: 'Yesterday', get: () => dateStrDaysAgo(1) },
              { label: '7 days ago', get: () => dateStrDaysAgo(7) },
            ].map((p) => {
              const v = p.get();
              const active = draft === v;
              return (
                <Pressable
                  key={p.label}
                  onPress={() => setDraft(v)}
                  style={[styles.presetChip, active && styles.presetChipActive]}
                >
                  <Text style={[styles.presetChipText, active && styles.presetChipTextActive]}>
                    {p.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          <View style={styles.modalInputRow}>
            <Ionicons name="calendar-outline" size={16} color="#5C6670" />
            <TextInput
              style={styles.modalInput}
              value={draft}
              onChangeText={(t) => setDraft(formatDateInputValue(t))}
              placeholder="YYYY-MM-DD"
              placeholderTextColor="#5C6670"
              keyboardType="number-pad"
              maxLength={10}
            />
          </View>
          <Text style={styles.modalHint}>
            {valid ? prettyDate(draft) : 'Enter the date as YYYY-MM-DD.'}
          </Text>

          <View style={styles.modalActions}>
            <Pressable onPress={onClose} style={[styles.modalBtn, styles.modalBtnGhost]}>
              <Text style={styles.modalBtnGhostText}>Cancel</Text>
            </Pressable>
            <Pressable
              onPress={() => {
                if (valid) onApply(draft);
              }}
              disabled={!valid}
              style={[styles.modalBtn, styles.modalBtnPrimary, !valid && styles.modalBtnDisabled]}
            >
              <Text style={styles.modalBtnPrimaryText}>Apply</Text>
            </Pressable>
          </View>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

// ─── Filter picker (tap-a-chip → modal list) ──────────────────────────────────
//
// Same "single box opens a modal list" pattern GenerateReportScreen and
// RecordProductionScreen use for Plant / Workshop / Division, condensed
// into a chip so three filters fit on one row on a phone.

function FilterChip({
  label,
  value,
  onPress,
}: {
  label: string;
  value: string | null;
  onPress: () => void;
}) {
  const active = !!value;
  return (
    <Pressable
      onPress={onPress}
      style={({ pressed }) => [styles.filterChip, active && styles.filterChipActive, pressed && styles.pressed]}
      accessibilityRole="button"
      accessibilityLabel={`${label}: ${value ?? 'All'}`}
    >
      <Text style={styles.filterChipLabel}>{label}</Text>
      <Text style={styles.filterChipValue} numberOfLines={1}>
        {value ?? 'All'}
      </Text>
      <Ionicons name="chevron-down" size={14} color={active ? '#3E7CB1' : '#8A96A3'} />
    </Pressable>
  );
}

function OptionPickerModal({
  visible,
  title,
  options,
  value,
  onClose,
  onSelect,
}: {
  visible: boolean;
  title: string;
  options: string[];
  value: string | null;
  onClose: () => void;
  onSelect: (next: string | null) => void;
}) {
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <Pressable style={styles.modalScrim} onPress={onClose}>
        <Pressable style={styles.modalCard} onPress={(e) => e.stopPropagation()}>
          <Text style={styles.modalTitle}>{title}</Text>
          <ScrollView style={styles.optionList} showsVerticalScrollIndicator={false}>
            {/* "All" is the cleared state — no filter applied */}
            <Pressable
              onPress={() => onSelect(null)}
              style={({ pressed }) => [styles.optionRow, value === null && styles.optionRowActive, pressed && styles.dateButtonPressed]}
            >
              <Text style={[styles.optionText, value === null && styles.optionTextActive]}>All</Text>
              {value === null ? <Ionicons name="checkmark" size={17} color="#3E7CB1" /> : null}
            </Pressable>
            {options.map((opt) => {
              const selected = sameValue(opt, value);
              return (
                <Pressable
                  key={opt}
                  onPress={() => onSelect(opt)}
                  style={({ pressed }) => [styles.optionRow, selected && styles.optionRowActive, pressed && styles.dateButtonPressed]}
                >
                  <Text style={[styles.optionText, selected && styles.optionTextActive]}>{opt}</Text>
                  {selected ? <Ionicons name="checkmark" size={17} color="#3E7CB1" /> : null}
                </Pressable>
              );
            })}
          </ScrollView>
          <View style={styles.modalActions}>
            <Pressable onPress={onClose} style={[styles.modalBtn, styles.modalBtnGhost]}>
              <Text style={styles.modalBtnGhostText}>Close</Text>
            </Pressable>
          </View>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

// ─── Status pill, breakdown line, KPI tile ────────────────────────────────────

function StatusPill({ color, text }: { color: string; text: string }) {
  return (
    <View style={[styles.statusPill, { borderColor: color + '66', backgroundColor: color + '1F' }]}>
      <View style={[styles.statusDot, { backgroundColor: color }]} />
      <Text style={styles.statusText}>{text}</Text>
    </View>
  );
}

function BreakdownLine({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.breakdownLine}>
      <Text style={styles.breakdownLabel}>{label}</Text>
      <Text style={styles.breakdownValue}>{value}</Text>
    </View>
  );
}

function KpiTile({
  icon,
  label,
  value,
  color,
  basis,
}: {
  icon: React.ComponentProps<typeof Ionicons>['name'];
  label: string;
  value: string;
  color?: string;
  basis: `${number}%`;
}) {
  return (
    <View style={[styles.kpiTile, { flexBasis: basis }]}>
      <View style={styles.kpiLabelRow}>
        <Ionicons name={icon} size={15} color="#8A96A3" />
        <Text style={styles.kpiLabel} numberOfLines={2}>
          {label}
        </Text>
      </View>
      <Text style={[styles.kpiValue, color ? { color } : null]} numberOfLines={1} adjustsFontSizeToFit>
        {value}
      </Text>
    </View>
  );
}

// ─── Screen ───────────────────────────────────────────────────────────────────

export default function AdminOverviewScreen() {
  const { width } = useWindowDimensions();

  const [drawerOpen, setDrawerOpen] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [selectedDate, setSelectedDate] = useState(todayStr());

  // Plant / Workshop / Division — null means "All". Purely client-side
  // filters over the day's single fetch, so changing one never re-queries
  // Firestore.
  const [plant, setPlant] = useState<string | null>(null);
  const [workshop, setWorkshop] = useState<string | null>(null);
  const [division, setDivision] = useState<string | null>(null);
  const [openFilter, setOpenFilter] = useState<'plant' | 'workshop' | 'division' | null>(null);

  // Saved selection is restored before the first fetch, so the dashboard
  // never flashes today/unfiltered data on its way to the stored view.
  const [prefsLoaded, setPrefsLoaded] = useState(false);

  const [allLines, setAllLines] = useState<Line[]>([]);
  const [records, setRecords] = useState<ProductionRecord[]>([]);
  // The day's finished sessions' full stop intervals (admin-ended archives,
  // Finalize shift summaries). Live sessions come from the listener below.
  const [closedSources, setClosedSources] = useState<{ ended: DowntimeSessionSource[]; summaries: DowntimeSummarySource[] }>({
    ended: [],
    summaries: [],
  });
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [hasLoaded, setHasLoaded] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  // One query per date change. Everything on this screen is derived from
  // its result set in the useMemo below.
  // `silent` (pull-to-refresh) keeps the current figures on screen instead
  // of swapping them for the loading state while the new ones arrive.
  const fetchDay = useCallback(async (dateStr: string, silent = false) => {
    if (!isValidDateStr(dateStr)) return;
    if (!silent) setLoading(true);
    setLoadError(null);
    try {
      // The selected production day, same query as GenerateReportScreen —
      // by productionDate, so an overnight Shift B (slots saved after
      // midnight included) counts on the night it started.
      const [docs, sources] = await Promise.all([
        fetchProductionRecordsForDateRange(dateStr, dateStr),
        fetchDowntimeSourcesForDateRange(dateStr, dateStr, { skipActive: true }),
      ]);
      setClosedSources({ ended: sources.endedSessions, summaries: sources.shiftSummaries });

      const mapped: ProductionRecord[] = docs.map((d) => {
        const data: any = d.data();
        return {
          id: d.id,
          shift: data.shift ?? 'A',
          plant: data.plant ?? null,
          workshop: data.workshop ?? null,
          division: data.division ?? null,
          lineId: data.lineId ?? null,
          lineName: data.lineName ?? null,
          partName: data.partName ?? null,
          productionDate: data.productionDate ?? null,
          expectedParts: data.expectedParts ?? null,
          producedThisSlot: data.producedThisSlot ?? null,
          lossParts: data.lossParts ?? null,
          rejections: data.rejections ?? null,
          stopEvents: Array.isArray(data.stopEvents) ? data.stopEvents : null,
          // Same precedence KPIAnalysisScreen uses: the stamped operator
          // roster if present, otherwise the record's own operatorCount.
          operatorCount: Array.isArray(data.operators)
            ? data.operators.length
            : data.operatorCount ?? 0,
          productiveMinutes: data.productiveMinutes ?? null,
          createdAtMs: data.createdAt?.toMillis ? data.createdAt.toMillis() : null,
          otHours: typeof data.otHours === 'number' ? data.otHours : null,
          slotEndMinutesAbs: typeof data.slotEndMinutesAbs === 'number' ? data.slotEndMinutesAbs : null,
          hourStartMinutesAbs: typeof data.hourStartMinutesAbs === 'number' ? data.hourStartMinutesAbs : null,
        };
      });
      setRecords(mapped);
    } catch (e) {
      console.error('[AdminOverview] productionRecords fetch failed', e);
      setRecords([]);
      setClosedSources({ ended: [], summaries: [] });
      setLoadError('Unable to load production data.');
    } finally {
      setLoading(false);
      setHasLoaded(true);
    }
  }, []);

  // ── Restore the saved selection once, on mount.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const raw = await AsyncStorage.getItem(PREFS_KEY);
        if (!cancelled && raw) {
          const saved: Partial<SavedSelection> = JSON.parse(raw);
          if (typeof saved.selectedDate === 'string' && isValidDateStr(saved.selectedDate)) {
            setSelectedDate(saved.selectedDate);
          }
          // Only accept values still present in lineOptions.ts — a label
          // removed from the constants shouldn't come back as a filter that
          // can never match anything.
          if (saved.plant && PLANTS.includes(saved.plant)) setPlant(saved.plant);
          if (saved.workshop && WORKSHOPS.includes(saved.workshop)) setWorkshop(saved.workshop);
          if (saved.division && (DIVISIONS.includes(saved.division) || WELDING_DIVISIONS.includes(saved.division))) setDivision(saved.division);
        }
      } catch (e) {
        console.warn('[AdminOverview] could not restore saved selection', e);
      } finally {
        if (!cancelled) setPrefsLoaded(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // ── Persist it on every change (after the restore, so the initial
  // defaults never overwrite what was stored).
  useEffect(() => {
    if (!prefsLoaded) return;
    const payload: SavedSelection = { selectedDate, plant, workshop, division };
    AsyncStorage.setItem(PREFS_KEY, JSON.stringify(payload)).catch((e) =>
      console.warn('[AdminOverview] could not save selection', e)
    );
  }, [prefsLoaded, selectedDate, plant, workshop, division]);

  // ── Division only exists under the Assembly workshop (same rule as
  // GenerateReportScreen) — clear it when the workshop moves away.
  useEffect(() => {
    if (division && (!isAssemblyWorkshop(workshop) || !divisionsForWorkshop(workshop).includes(division))) setDivision(null);
  }, [workshop, division]);

  // ── productionLines, fetched once. Not per date: the line roster doesn't
  // change between days, and it's what resolves each record's real
  // plant/workshop/division below.
  const fetchLines = useCallback(async () => {
    try {
      const snap = await getDocs(collection(db, 'productionLines'));
      setAllLines(
        snap.docs.map((d) => {
          const data: any = d.data();
          return {
            id: d.id,
            plant: data.plant ?? null,
            workshop: data.workshop ?? null,
            division: data.division ?? null,
            lineName: data.lineName ?? null,
          };
        })
      );
    } catch (e) {
      // Non-fatal: without the roster each record falls back to its own
      // stamped plant/workshop/division (see resolvedRecords).
      console.warn('[AdminOverview] productionLines fetch failed', e);
    }
  }, []);

  useEffect(() => {
    fetchLines();
  }, [fetchLines]);

  useEffect(() => {
    if (!prefsLoaded) return;
    fetchDay(selectedDate);
  }, [prefsLoaded, selectedDate, fetchDay]);

  // Pull-to-refresh: re-reads the line roster and the selected day.
  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      await Promise.all([fetchLines(), fetchDay(selectedDate, true)]);
    } finally {
      setRefreshing(false);
    }
  }, [fetchLines, fetchDay, selectedDate]);

  // ── Same fix GenerateReportScreen applies: some already-saved records
  // carry a null or mismatched plant/workshop/division (a supervisor-side
  // stamping bug), so resolve those from the authoritative productionLines
  // doc via lineId and fall back to the record's own fields only when the
  // line can't be found (e.g. since deleted).
  const resolvedRecords = useMemo(() => {
    if (allLines.length === 0) return records;
    const lineById = new Map(allLines.map((l) => [l.id, l]));
    return records.map((r) => {
      const line = r.lineId ? lineById.get(r.lineId) : undefined;
      if (!line) return r;
      return {
        ...r,
        plant: line.plant ?? r.plant,
        workshop: line.workshop ?? r.workshop,
        division: line.division ?? r.division,
        lineName: line.lineName ?? r.lineName,
      };
    });
  }, [records, allLines]);

  const filteredRecords = useMemo(
    () =>
      resolvedRecords.filter((r) => {
        if (plant && !sameValue(r.plant, plant)) return false;
        if (workshop && !sameValue(r.workshop, workshop)) return false;
        if (division && !sameValue(r.division, division)) return false;
        return true;
      }),
    [resolvedRecords, plant, workshop, division]
  );

  // ── Active sessions, live — only for downtime: their stopsBySlot holds
  // stops on slots that haven't been saved to productionRecords yet.
  const [activeSessions, setActiveSessions] = useState<(DowntimeSessionLike & {
    plant: string | null; workshop: string | null; division: string | null; otHours: number | null;
  })[]>([]);
  useEffect(() => {
    return onSnapshot(
      collection(db, 'activeSessions'),
      (snap) => {
        setActiveSessions(
          snap.docs.map((d) => {
            const data: any = d.data();
            return {
              lineId: data.lineId ?? d.id,
              productionDate: data.productionDate ?? null,
              shift: data.shift === 'B' ? 'B' : 'A',
              stopsBySlot: data.stopsBySlot && typeof data.stopsBySlot === 'object' ? data.stopsBySlot : {},
              plant: data.plant ?? null,
              workshop: data.workshop ?? null,
              division: data.division ?? null,
              otHours: typeof data.otHours === 'number' ? data.otHours : null,
            };
          })
        );
      },
      (err) => console.warn('[AdminOverview] activeSessions listener error', err)
    );
  }, []);

  // The selected day's running sessions, through the same plant/workshop/
  // division filters as the records (resolved from productionLines first).
  const filteredSessions = useMemo(() => {
    const lineById = new Map(allLines.map((l) => [l.id, l]));
    return activeSessions.filter((s) => {
      if (s.productionDate !== selectedDate) return false;
      const line = lineById.get(s.lineId);
      if (plant && !sameValue(line?.plant ?? s.plant, plant)) return false;
      if (workshop && !sameValue(line?.workshop ?? s.workshop, workshop)) return false;
      if (division && !sameValue(line?.division ?? s.division, division)) return false;
      return true;
    });
  }, [activeSessions, allLines, selectedDate, plant, workshop, division]);

  // Clock for a stopped line's live downtime; ticks only while one is stopped.
  const anyLineStopped = useMemo(() => filteredSessions.some((s) => isAnyStopRunning(s.stopsBySlot ?? {})), [filteredSessions]);
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    setNowMs(Date.now());
    if (!anyLineStopped) return;
    const id = setInterval(() => setNowMs(Date.now()), 30000);
    return () => clearInterval(id);
  }, [anyLineStopped, filteredSessions]);

  // Finished sessions of the day, through the same filters.
  const filteredClosed = useMemo(() => {
    const lineById = new Map(allLines.map((l) => [l.id, l]));
    const keep = (s: { lineId: string | null; plant: string | null; workshop: string | null; division: string | null }) => {
      const line = s.lineId ? lineById.get(s.lineId) : undefined;
      if (plant && !sameValue(line?.plant ?? s.plant, plant)) return false;
      if (workshop && !sameValue(line?.workshop ?? s.workshop, workshop)) return false;
      if (division && !sameValue(line?.division ?? s.division, division)) return false;
      return true;
    };
    return { ended: closedSources.ended.filter(keep), summaries: closedSources.summaries.filter(keep) };
  }, [closedSources, allLines, plant, workshop, division]);

  const downtimeMinutes = useMemo(
    () =>
      totalDowntimeMinutes(
        collectDowntimeIntervals(
          {
            records: filteredRecords,
            activeSessions: filteredSessions,
            endedSessions: filteredClosed.ended,
            shiftSummaries: filteredClosed.summaries,
          },
          nowMs
        )
      ),
    [filteredRecords, filteredSessions, filteredClosed, nowMs]
  );

  // ── Aggregates — all computed locally from the single fetch above.
  const metrics = useMemo(() => {
    let totalProduction = 0;
    let plannedTotal = 0;
    let lossParts = 0;
    let operatorHours = 0;
    const lineIds = new Set<string>();
    const shifts = new Set<string>();

    filteredRecords.forEach((r) => {
      const produced = r.producedThisSlot ?? 0;
      const expected = r.expectedParts ?? 0;
      totalProduction += produced;
      plannedTotal += expected;
      lossParts += r.lossParts ?? Math.max(0, expected - produced);
      operatorHours += (r.operatorCount || 0) * ((r.productiveMinutes ?? 0) / 60);
      if (r.lineId) lineIds.add(r.lineId);
      if (r.shift) shifts.add(r.shift);
    });

    const efficiency = plannedTotal > 0 ? round1((totalProduction / plannedTotal) * 100) : 0;

    return {
      totalProduction,
      plannedTotal,
      lossParts: Math.round(lossParts),
      downtimeMinutes,
      operatorHours: round1(operatorHours),
      efficiency,
      pcsPerManHour: operatorHours > 0 ? round1(totalProduction / operatorHours) : 0,
      linesRunning: lineIds.size,
      shifts: Array.from(shifts).sort(),
      recordCount: filteredRecords.length,
      // OT hours of the day: per line + shift, saved records and running sessions.
      ot: otHoursTotal(filteredRecords, filteredSessions),
    };
  }, [filteredRecords, filteredSessions, downtimeMinutes]);

  // Same filtered records and formula as the total above, per division.
  const divisions = useMemo(() => buildDivisionEfficiency(filteredRecords), [filteredRecords]);

  // ── Quality — the rejection counter on the same filtered records as
  // production. Every quality/rejection figure on screen reads from this one
  // object, so they always agree with each other.
  const quality = useMemo(() => counterQuality(filteredRecords), [filteredRecords]);
  // Only legacy records (no rejection counter) for this day / filter.
  const qcUnavailable = quality.rejectedParts === null;
  const qualityColor = quality.rejectionPct === null ? '#8A96A3' : rejectionColor(quality.rejectionPct);
  const pctText = (v: number | null) => (v === null ? '—' : `${v}%`);
  const intText = (v: number | null) => (v === null ? '—' : formatInt(v));

  // ── Responsive tile sizing. Percentage bases inside a wrapping row; the
  // tiles grow to fill it, so nothing can overflow at any breakpoint.
  const kpiColumns = width >= 1100 ? 6 : width >= 440 ? 3 : 2;
  const kpiBasis = `${Math.floor(88 / kpiColumns)}%` as const;
  const isWide = width >= 760;
  const isNarrow = width < 480;
  const hasTarget = metrics.plannedTotal > 0;
  // YYYY-MM-DD strings compare in date order. No stepping into the future.
  const canStepForward = selectedDate < todayStr();

  // `prefsLoaded` keeps the skeleton up until the saved selection has been
  // restored, so the first paint is already the right date and filters.
  const busy = loading || !prefsLoaded;
  const ready = hasLoaded && !busy && !loadError;
  // Two distinct empties: nothing recorded that day at all, vs. records
  // exist but the Plant/Workshop/Division filters exclude all of them.
  const isEmptyDay = ready && records.length === 0;
  const isEmptyFiltered = ready && records.length > 0 && filteredRecords.length === 0;
  const activeFilterCount = [plant, workshop, division].filter(Boolean).length;
  const clearFilters = () => {
    setPlant(null);
    setWorkshop(null);
    setDivision(null);
  };

  return (
    <View style={styles.root}>
      {/* ── Header ───────────────────────────────────────────────────── */}
      <View style={styles.header}>
        <Pressable
          onPress={() => setDrawerOpen(true)}
          hitSlop={12}
          style={({ pressed }) => [styles.hamburger, pressed && styles.hamburgerPressed]}
          accessibilityRole="button"
          accessibilityLabel="Open menu"
        >
          <Ionicons name="menu" size={22} color="#ECEFF2" />
        </Pressable>
        <View style={{ flex: 1 }}>
          <Text style={styles.brand}>ProdPulse</Text>
          <Text style={styles.brandSub} numberOfLines={1}>Production Overview</Text>
        </View>
        <WebRefreshButton onRefresh={onRefresh} refreshing={refreshing} />
        <LiveDashboardButton iconOnly={isNarrow} />
        <View style={styles.rolePill}>
          <Text style={styles.rolePillText}>ADMIN</Text>
        </View>
      </View>

      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={styles.scroll}
        showsVerticalScrollIndicator={false}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor="#3E7CB1" colors={['#3E7CB1']} />}
      >
        {/* ── Toolbar: day stepper + Plant / Workshop / Division ───────── */}
        {/* Filters are applied client-side over the day's single fetch —
            changing one never triggers another Firestore read. */}
        <View style={styles.toolbar}>
          <View style={[styles.dateRow, !isWide && styles.fullWidth]}>
            <View style={styles.stepper}>
              <Pressable
                onPress={() => setSelectedDate(shiftDateStr(selectedDate, -1))}
                style={({ pressed }) => [styles.stepButton, pressed && styles.pressed]}
                accessibilityRole="button"
                accessibilityLabel="Previous day"
              >
                <Ionicons name="chevron-back" size={18} color="#ECEFF2" />
              </Pressable>
              <Pressable
                onPress={() => setPickerOpen(true)}
                style={({ pressed }) => [styles.dateButton, pressed && styles.pressed]}
                accessibilityRole="button"
                accessibilityLabel={`Change date, currently ${prettyDate(selectedDate)}`}
              >
                <Ionicons name="calendar-outline" size={16} color="#3E7CB1" />
                <Text style={styles.dateButtonText}>{prettyDate(selectedDate)}</Text>
              </Pressable>
              <Pressable
                onPress={() => setSelectedDate(shiftDateStr(selectedDate, 1))}
                disabled={!canStepForward}
                style={({ pressed }) => [styles.stepButton, pressed && styles.pressed, !canStepForward && styles.stepDisabled]}
                accessibilityRole="button"
                accessibilityLabel="Next day"
                accessibilityState={{ disabled: !canStepForward }}
              >
                <Ionicons name="chevron-forward" size={18} color="#ECEFF2" />
              </Pressable>
            </View>
            {/* Same as Quality Overview: "Today" pill on today, otherwise a
                "Jump to today" link (including on Yesterday). */}
            {selectedDate === todayStr() ? (
              <View style={styles.relPill}>
                <Text style={styles.relPillText}>Today</Text>
              </View>
            ) : (
              <Pressable onPress={() => setSelectedDate(todayStr())} style={styles.linkButton} hitSlop={8} accessibilityRole="button">
                <Text style={styles.linkText}>Jump to today</Text>
              </Pressable>
            )}
          </View>

          <View style={[styles.filterRow, !isWide && styles.fullWidth]}>
            <FilterChip label="Plant" value={plant} onPress={() => setOpenFilter('plant')} />
            <FilterChip label="Workshop" value={workshop} onPress={() => setOpenFilter('workshop')} />
            {/* Division only exists under Assembly — same rule as the
                other admin report screens. */}
            {isAssemblyWorkshop(workshop) ? (
              <FilterChip label="Division" value={division} onPress={() => setOpenFilter('division')} />
            ) : null}
            {activeFilterCount > 0 ? (
              <Pressable onPress={clearFilters} style={styles.linkButton} hitSlop={8} accessibilityRole="button">
                <Text style={styles.linkText}>Clear filters</Text>
              </Pressable>
            ) : null}
          </View>
        </View>

        {busy ? (
          /* ── Loading skeleton ─────────────────────────────────────── */
          <View style={styles.stateBlock}>
            <View style={[styles.topRow, !isWide && styles.topRowStacked, styles.fullWidth]}>
              <View style={[styles.card, styles.skeleton, isWide && styles.heroWide]} />
              <View style={[styles.card, styles.skeleton, isWide && styles.qualityWide]} />
            </View>
            <View style={styles.loadingRow}>
              <ActivityIndicator size="small" color="#3E7CB1" />
              <Text style={styles.stateText}>Loading production data…</Text>
            </View>
          </View>
        ) : loadError ? (
          /* ── Error state ──────────────────────────────────────────── */
          <View style={styles.stateCard}>
            <View style={[styles.stateIcon, { borderColor: '#D64545', backgroundColor: '#D6454522' }]}>
              <Ionicons name="cloud-offline-outline" size={30} color="#D64545" />
            </View>
            <Text style={styles.stateTitle}>Unable to load production data.</Text>
            <Text style={styles.stateText}>Check your connection and try again.</Text>
            <Pressable
              onPress={() => fetchDay(selectedDate)}
              style={({ pressed }) => [styles.retryButton, pressed && styles.dateButtonPressed]}
              accessibilityRole="button"
              accessibilityLabel="Retry"
            >
              <Ionicons name="refresh" size={16} color="#ECEFF2" />
              <Text style={styles.retryText}>Retry</Text>
            </Pressable>
          </View>
        ) : isEmptyDay ? (
          /* ── Empty state — nothing recorded that day at all ───────── */
          <View style={styles.stateCard}>
            <View style={[styles.stateIcon, { borderColor: '#5C6670', backgroundColor: '#5C667022' }]}>
              <Ionicons name="document-text-outline" size={30} color="#8A96A3" />
            </View>
            <Text style={styles.stateTitle}>No Production Data</Text>
            <Text style={styles.stateText}>
              No production records were found for {prettyDate(selectedDate)}.
            </Text>
          </View>
        ) : isEmptyFiltered ? (
          /* ── Empty state — the day has records, the filters exclude
                 all of them. Called out separately so the zeros are never
                 mistaken for "nothing was produced". ─────────────────── */
          <View style={styles.stateCard}>
            <View style={[styles.stateIcon, { borderColor: '#F2A93B', backgroundColor: '#F2A93B22' }]}>
              <Ionicons name="funnel-outline" size={28} color="#F2A93B" />
            </View>
            <Text style={styles.stateTitle}>No Records Match These Filters</Text>
            <Text style={styles.stateText}>
              {records.length} production {records.length === 1 ? 'record' : 'records'} exist for{' '}
              {prettyDate(selectedDate)}, but none match{' '}
              {[plant, workshop, division].filter(Boolean).join(' · ')}.
            </Text>
            <Pressable
              onPress={clearFilters}
              style={({ pressed }) => [styles.retryButton, pressed && styles.dateButtonPressed]}
              accessibilityRole="button"
              accessibilityLabel="Clear filters"
            >
              <Ionicons name="close-circle-outline" size={16} color="#ECEFF2" />
              <Text style={styles.retryText}>Clear Filters</Text>
            </Pressable>
          </View>
        ) : (
          <>
            <View style={[styles.topRow, !isWide && styles.topRowStacked]}>
              {/* ── Hero: production against target ─────────────────── */}
              <View style={[styles.card, isWide && styles.heroWide]}>
                <View style={styles.cardHeader}>
                  <Text style={styles.cardTitle}>Total production</Text>
                  <StatusPill
                    color={hasTarget ? efficiencyColor(metrics.efficiency) : '#8A96A3'}
                    text={
                      !hasTarget
                        ? 'No target'
                        : metrics.efficiency >= 85
                        ? 'On target'
                        : metrics.efficiency >= 60
                        ? 'Below target'
                        : 'Critical shortfall'
                    }
                  />
                </View>

                <View style={styles.heroFigure}>
                  <Text style={styles.heroValue}>{formatInt(metrics.totalProduction)}</Text>
                  <Text style={styles.heroTarget}>
                    {hasTarget ? `of ${formatInt(metrics.plannedTotal)} target parts` : 'parts produced'}
                  </Text>
                </View>

                {/* Achievement and Efficiency are one and the same figure in
                    ProdPulse (actual ÷ target), so it is shown once, under
                    both names. */}
                {hasTarget ? (
                  <View style={styles.progressBlock}>
                    <View
                      style={styles.progressTrack}
                      accessibilityRole="progressbar"
                      accessibilityLabel="Production against target"
                      accessibilityValue={{ min: 0, max: 100, now: Math.min(100, Math.round(metrics.efficiency)) }}
                    >
                      <View
                        style={[
                          styles.progressFill,
                          {
                            width: `${Math.min(100, Math.max(0, metrics.efficiency))}%`,
                            backgroundColor: efficiencyColor(metrics.efficiency),
                          },
                        ]}
                      />
                    </View>
                    <View style={styles.progressCaption}>
                      <Text style={styles.captionText}>Achievement / Efficiency</Text>
                      <Text style={styles.captionValue}>{metrics.efficiency}%</Text>
                    </View>
                  </View>
                ) : null}

                {/* The scope makes a filtered total unmistakable — without
                    it the number reads as the whole company's output. */}
                <Text style={[styles.heroScope, activeFilterCount > 0 && styles.heroScopeFiltered]}>
                  {activeFilterCount > 0 ? [plant, workshop, division].filter(Boolean).join(' · ') : 'All plants'}
                  {metrics.shifts.length ? ` · Shift ${metrics.shifts.join(' + ')}` : ''}
                  {` · ${metrics.recordCount} ${metrics.recordCount === 1 ? 'record' : 'records'}`}
                </Text>
              </View>

              {/* ── Quality and rejection ───────────────────────────── */}
              <View style={[styles.card, isWide && styles.qualityWide]}>
                <View style={styles.cardHeader}>
                  <Text style={styles.cardTitle}>First pass quality</Text>
                  <StatusPill
                    color={qualityColor}
                    text={
                      quality.rejectionPct === null
                        ? qcUnavailable
                          ? 'No rejection data'
                          : 'No parts inspected'
                        : quality.rejectionPct <= 2
                        ? 'Quality stable'
                        : quality.rejectionPct <= 5
                        ? 'Quality watch'
                        : 'Quality alert'
                    }
                  />
                </View>
                <Text style={[styles.qualityValue, { color: qualityColor }]}>{pctText(quality.qualityPct)}</Text>
                <View style={styles.breakdown}>
                  <BreakdownLine label="Rejected parts" value={intText(quality.rejectedParts)} />
                  <BreakdownLine label="Rejection rate" value={pctText(quality.rejectionPct)} />
                  <BreakdownLine label="Good parts" value={qcUnavailable ? '—' : formatInt(quality.goodParts)} />
                  <BreakdownLine label="Total inspected" value={intText(quality.inspectedParts)} />
                </View>
                {qcUnavailable || quality.legacyRecords > 0 ? (
                  <Text style={styles.note}>
                    {qcUnavailable
                      ? 'These records have no rejection counter.'
                      : `${quality.legacyRecords} older ${quality.legacyRecords === 1 ? 'slot' : 'slots'} without a rejection counter not included.`}
                  </Text>
                ) : null}
              </View>
            </View>

            {/* ── Losses, lines and manpower ─────────────────────────── */}
            <Text style={styles.sectionTitle}>Operations</Text>
            <View style={styles.kpiGrid}>
              <KpiTile
                icon="pause-circle-outline"
                label="Downtime"
                value={formatMinutes(metrics.downtimeMinutes)}
                color={metrics.downtimeMinutes > 0 ? '#F2A93B' : undefined}
                basis={kpiBasis}
              />
              <KpiTile icon="trending-down-outline" label="Loss parts" value={formatInt(metrics.lossParts)} basis={kpiBasis} />
              <KpiTile icon="git-branch-outline" label="Lines running" value={`${metrics.linesRunning}`} basis={kpiBasis} />
              <KpiTile icon="speedometer-outline" label="PCS / man-hour" value={`${metrics.pcsPerManHour}`} basis={kpiBasis} />
              <KpiTile icon="people-outline" label="Operator hours" value={`${metrics.operatorHours} h`} basis={kpiBasis} />
              <KpiTile
                icon="time-outline"
                label={metrics.ot.lineShifts > 0 ? `OT hours · ${metrics.ot.lineShifts} line${metrics.ot.lineShifts === 1 ? '' : 's'}` : 'OT hours'}
                value={`${metrics.ot.hours} h`}
                color={metrics.ot.hours > 0 ? '#F2A93B' : undefined}
                basis={kpiBasis}
              />
            </View>

            {/* ── Division-wise efficiency, lowest first ─────────────── */}
            <View style={styles.sectionHeader}>
              <Text style={styles.sectionTitle}>Division-wise efficiency</Text>
              <Text style={styles.captionText}>Lowest first</Text>
            </View>
            <View style={styles.divisionGrid}>
              {divisions.map((d) => {
                const color = d.efficiency === null ? '#8A96A3' : efficiencyColor(d.efficiency);
                return (
                  <View key={d.key} style={[styles.divisionCard, { width: isWide ? '49.6%' : '100%' }]}>
                    <View style={styles.divisionTop}>
                      <View style={styles.divisionName}>
                        <Text style={styles.divisionLabel}>{d.label}</Text>
                        <Text style={styles.divisionDetail}>
                          {[d.detail, `${d.lineCount} ${d.lineCount === 1 ? 'line' : 'lines'}`].filter(Boolean).join(' · ')}
                        </Text>
                      </View>
                      <Text style={[styles.divisionPct, { color }]}>{pctText(d.efficiency)}</Text>
                    </View>
                    <View style={styles.divisionTrack}>
                      <View
                        style={[
                          styles.progressFill,
                          { width: `${Math.min(100, Math.max(0, d.efficiency ?? 0))}%`, backgroundColor: color },
                        ]}
                      />
                    </View>
                    <Text style={styles.divisionParts}>
                      {d.target > 0
                        ? `${formatInt(d.produced)} of ${formatInt(d.target)} target parts`
                        : `${formatInt(d.produced)} parts produced · no target`}
                    </Text>
                  </View>
                );
              })}
            </View>
          </>
        )}
      </ScrollView>

      <OptionPickerModal
        visible={openFilter !== null}
        title={
          openFilter === 'plant'
            ? 'Select Plant'
            : openFilter === 'workshop'
            ? 'Select Workshop'
            : 'Select Division'
        }
        options={openFilter === 'plant' ? PLANTS : openFilter === 'workshop' ? WORKSHOPS : divisionsForWorkshop(workshop)}
        value={openFilter === 'plant' ? plant : openFilter === 'workshop' ? workshop : division}
        onClose={() => setOpenFilter(null)}
        onSelect={(next) => {
          if (openFilter === 'plant') setPlant(next);
          else if (openFilter === 'workshop') setWorkshop(next);
          else if (openFilter === 'division') setDivision(next);
          setOpenFilter(null);
        }}
      />

      <DatePickerModal
        visible={pickerOpen}
        value={selectedDate}
        onClose={() => setPickerOpen(false)}
        onApply={(next) => {
          setPickerOpen(false);
          if (next !== selectedDate) setSelectedDate(next);
        }}
      />

      <AppDrawer
        visible={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        items={ADMIN_MENU_ITEMS}
      />
    </View>
  );
}

// ─── Styles — ProdPulse palette, unchanged from the rest of the app ───────────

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
  hamburgerPressed: { backgroundColor: '#242B32', borderColor: '#3A434C' },
  brand: { color: '#ECEFF2', fontSize: 16, fontWeight: '900', letterSpacing: 0.3 },
  brandSub: { color: '#8A96A3', fontSize: 11.5, marginTop: 1 },
  rolePill: {
    borderWidth: 1,
    borderColor: '#3E7CB1',
    backgroundColor: '#3E7CB122',
    borderRadius: 20,
    paddingHorizontal: 8,
    paddingVertical: 3,
  },
  rolePillText: { color: '#3E7CB1', fontSize: 10, fontWeight: '900', letterSpacing: 1 },

  // Bottom padding clears the dashboard pager's floating page tabs and the
  // floating Prod AI button above them. Capped width keeps cards readable on
  // large monitors.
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
  pressed: { backgroundColor: '#2C343C' },

  // Toolbar: day stepper + filters
  toolbar: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  dateRow: { flexDirection: 'row', alignItems: 'center', gap: 10, flexWrap: 'wrap' },
  stepper: {
    flexDirection: 'row',
    backgroundColor: '#1D2329',
    borderWidth: 1,
    borderColor: '#2C343C',
    borderRadius: 10,
    overflow: 'hidden',
  },
  stepButton: { width: 40, height: 40, alignItems: 'center', justifyContent: 'center' },
  stepDisabled: { opacity: 0.3 },
  dateButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    height: 40,
    paddingHorizontal: 12,
    borderLeftWidth: 1,
    borderRightWidth: 1,
    borderColor: '#2C343C',
  },
  dateButtonPressed: { backgroundColor: '#242B32', borderColor: '#3A434C' },
  dateButtonText: { color: '#ECEFF2', fontSize: 14, fontWeight: '700', fontVariant: ['tabular-nums'] },
  relPill: {
    borderWidth: 1,
    borderColor: '#4C9A6A',
    backgroundColor: '#4C9A6A22',
    borderRadius: 16,
    paddingHorizontal: 9,
    paddingVertical: 4,
  },
  relPillText: { color: '#6DBB8B', fontSize: 11.5, fontWeight: '800' },
  linkButton: { height: 40, justifyContent: 'center', paddingHorizontal: 4 },
  linkText: { color: '#6BA6D8', fontSize: 12.5, fontWeight: '700' },

  // Cards
  topRow: { flexDirection: 'row', gap: 12 },
  topRowStacked: { flexDirection: 'column' },
  card: {
    backgroundColor: '#1D2329',
    borderWidth: 1,
    borderColor: '#2C343C',
    borderRadius: 14,
    padding: 16,
  },
  heroWide: { flex: 3, padding: 20 },
  qualityWide: { flex: 2, padding: 20 },
  cardHeader: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  cardTitle: { color: '#ECEFF2', fontSize: 14, fontWeight: '700' },
  statusPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    borderWidth: 1,
    borderRadius: 16,
    paddingHorizontal: 9,
    paddingVertical: 4,
  },
  statusDot: { width: 7, height: 7, borderRadius: 4 },
  statusText: { color: '#ECEFF2', fontSize: 11.5, fontWeight: '700' },

  // Hero
  heroFigure: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', columnGap: 10, marginTop: 10 },
  heroValue: { color: '#ECEFF2', fontSize: 48, fontWeight: '800', letterSpacing: -1.5, fontVariant: ['tabular-nums'] },
  heroTarget: { color: '#A3AEB9', fontSize: 14, fontVariant: ['tabular-nums'] },
  progressBlock: { marginTop: 14, gap: 8 },
  progressTrack: { height: 10, borderRadius: 5, backgroundColor: '#2C343C', overflow: 'hidden' },
  progressFill: { height: '100%', borderRadius: 5 },
  progressCaption: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline', gap: 8 },
  captionText: { color: '#A3AEB9', fontSize: 12.5 },
  captionValue: { color: '#ECEFF2', fontSize: 16, fontWeight: '800', fontVariant: ['tabular-nums'] },
  heroScope: { color: '#A3AEB9', fontSize: 12, marginTop: 14 },
  heroScopeFiltered: { color: '#6BA6D8', fontWeight: '700' },

  // Quality
  qualityValue: { fontSize: 34, fontWeight: '800', letterSpacing: -0.8, marginTop: 8, fontVariant: ['tabular-nums'] },
  breakdown: { marginTop: 10, paddingTop: 10, borderTopWidth: 1, borderTopColor: '#2C343C', gap: 7 },
  breakdownLine: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  breakdownLabel: { color: '#A3AEB9', fontSize: 12.5, flexShrink: 1 },
  breakdownValue: { color: '#ECEFF2', fontSize: 13.5, fontWeight: '700', fontVariant: ['tabular-nums'] },
  note: { color: '#A3AEB9', fontSize: 11.5, marginTop: 10 },

  // Plant / Workshop / Division filter chips
  filterRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 },
  filterChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    height: 40,
    backgroundColor: '#1D2329',
    borderWidth: 1,
    borderColor: '#2C343C',
    borderRadius: 10,
    paddingHorizontal: 11,
    flexGrow: 1,
    flexShrink: 1,
    minWidth: 150,
  },
  filterChipActive: { borderColor: '#3E7CB1', backgroundColor: '#3E7CB11F' },
  filterChipLabel: { color: '#8A96A3', fontSize: 12, fontWeight: '600' },
  filterChipValue: { color: '#ECEFF2', fontSize: 12.5, fontWeight: '700', flex: 1, textAlign: 'right' },

  // Option list inside the filter modal
  optionList: { maxHeight: 300 },
  optionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 7,
    borderRadius: 9,
    paddingHorizontal: 8,
    paddingVertical: 8,
    borderWidth: 1,
    borderColor: 'transparent',
  },
  optionRowActive: { borderColor: '#3E7CB155', backgroundColor: '#3E7CB118' },
  optionText: { color: '#8A96A3', fontSize: 13, fontWeight: '600' },
  optionTextActive: { color: '#ECEFF2', fontWeight: '800' },

  // KPI grid — six tiles at 2 / 3 / 6 per row, so every row is full
  sectionTitle: { color: '#ECEFF2', fontSize: 14, fontWeight: '700', marginTop: 4 },
  kpiGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  kpiTile: {
    flexGrow: 1,
    backgroundColor: '#1D2329',
    borderWidth: 1,
    borderColor: '#2C343C',
    borderRadius: 12,
    padding: 12,
    minHeight: 78,
    justifyContent: 'space-between',
  },
  kpiLabelRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  kpiLabel: { color: '#A3AEB9', fontSize: 12, fontWeight: '600', flexShrink: 1 },
  kpiValue: { color: '#ECEFF2', fontSize: 22, fontWeight: '800', fontVariant: ['tabular-nums'], marginTop: 8 },

  // Division-wise efficiency
  sectionHeader: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', justifyContent: 'space-between', gap: 8 },
  divisionGrid: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', rowGap: 8 },
  divisionCard: {
    backgroundColor: '#1D2329',
    borderWidth: 1,
    borderColor: '#2C343C',
    borderRadius: 12,
    padding: 12,
    gap: 8,
  },
  divisionTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
  divisionName: { flex: 1, gap: 2 },
  divisionLabel: { color: '#ECEFF2', fontSize: 14, fontWeight: '700' },
  divisionDetail: { color: '#A3AEB9', fontSize: 11.5 },
  divisionPct: { fontSize: 20, fontWeight: '800', fontVariant: ['tabular-nums'] },
  divisionTrack: { height: 6, borderRadius: 3, backgroundColor: '#2C343C', overflow: 'hidden' },
  divisionParts: { color: '#A3AEB9', fontSize: 12, fontVariant: ['tabular-nums'] },

  // Loading / empty / error
  stateBlock: { gap: 12, alignItems: 'center' },
  skeleton: { height: 210 },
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

  // Date picker modal
  modalScrim: {
    flex: 1,
    backgroundColor: '#000000AA',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
  },
  modalCard: {
    width: '100%',
    maxWidth: 380,
    backgroundColor: '#1A1F25',
    borderWidth: 1,
    borderColor: '#2C343C',
    borderRadius: 14,
    padding: 18,
    gap: 12,
  },
  modalTitle: { color: '#ECEFF2', fontSize: 16.5, fontWeight: '800' },
  presetRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  presetChip: {
    borderWidth: 1,
    borderColor: '#2C343C',
    backgroundColor: '#1D2329',
    borderRadius: 16,
    paddingHorizontal: 13,
    paddingVertical: 7,
  },
  presetChipActive: { borderColor: '#3E7CB1', backgroundColor: '#3E7CB122' },
  presetChipText: { color: '#8A96A3', fontSize: 12.5, fontWeight: '600' },
  presetChipTextActive: { color: '#3E7CB1' },
  modalInputRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderWidth: 1,
    borderColor: '#2C343C',
    backgroundColor: '#14181C',
    borderRadius: 10,
    paddingHorizontal: 12,
  },
  modalInput: { flex: 1, height: 44, color: '#ECEFF2', fontSize: 15 },
  modalHint: { color: '#5C6670', fontSize: 12 },
  modalActions: { flexDirection: 'row', gap: 10, justifyContent: 'flex-end', marginTop: 2 },
  modalBtn: { borderRadius: 9, paddingHorizontal: 18, paddingVertical: 10 },
  modalBtnGhost: { borderWidth: 1, borderColor: '#2C343C' },
  modalBtnGhostText: { color: '#8A96A3', fontSize: 13.5, fontWeight: '700' },
  modalBtnPrimary: { backgroundColor: '#3E7CB1' },
  modalBtnPrimaryText: { color: '#0E1216', fontSize: 13.5, fontWeight: '800' },
  modalBtnDisabled: { opacity: 0.4 },
});
