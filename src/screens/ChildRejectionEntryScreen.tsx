// ChildRejectionEntryScreen.tsx
//
// Supervisors record child-part rejections for Plating / Stamping / Welding,
// one document per plant + process + production date + shift. The plant comes
// from the signed-in supervisor's users/{uid}.plant.
//
// Every −/+ tap or typed quantity is an absolute "set items.<partNo> = qty"
// that goes to the offline outbox (services/childRejectionOutbox) first and
// is synced from there, so nothing is lost offline or if the app is closed.
// The list shows the server's quantities with any unsynced ones laid on top.
//
// Admin-only reporting lives in ChildRejectionReportScreen; App.tsx gates this
// route to supervisors.

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  View,
  Text,
  TextInput,
  Pressable,
  StyleSheet,
  SectionList,
  ActivityIndicator,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useNavigation } from '@react-navigation/native';
import { useAuthStore } from '../stores/authStore';
import { loadChildParts, subscribeRejectionItems } from '../services/childRejectionQueries';
import {
  discardDocEntries,
  retryDoc,
  setQty as outboxSetQty,
  subscribeOutbox,
  type OutboxStatus,
} from '../services/childRejectionOutbox';
import {
  CHILD_PROCESSES,
  CHILD_SHIFTS,
  childRejectionDocId,
  clampQty,
  defaultEntryDateShift,
  groupPartsByModel,
  isChildProcess,
  matchesSearch,
  partSupportsProcess,
  outboxCounts,
  overlayItems,
  pendingItemsFor,
  processLabel,
  sumItems,
  type ChildPart,
  type ChildProcess,
  type ChildShift,
  type Items,
} from '../utils/childRejection';
import { addDaysToKey, productionDayKeyFor } from '../utils/productionDay';
import { isValidDateKey } from '../utils/rejectionDate';

const PROCESS_PREF_KEY = 'prodpulse.childRejection.process.v1';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
function prettyDate(key: string) {
  const [y, m, d] = key.split('-');
  const dow = new Date(Number(y), Number(m) - 1, Number(d)).toLocaleDateString('en-GB', { weekday: 'short' });
  return `${dow} ${d} ${MONTHS[Number(m) - 1]} ${y}`;
}

// ─── One part row: part no / name / assy on the left, −/qty/+ on the right ─

const PartRow = React.memo(function PartRow({
  part,
  qty,
  pending,
  disabled,
  onSet,
}: {
  part: ChildPart;
  qty: number;
  pending: boolean;
  disabled: boolean;
  onSet: (partNo: string, qty: number) => void;
}) {
  return (
    <View style={[styles.entryRow, qty > 0 && styles.entryRowActive]}>
      <View style={styles.entryInfo}>
        <View style={styles.partNoRow}>
          <Text style={styles.partNo} selectable>{part.partNo}</Text>
          {pending ? (
            <View style={styles.pendingDot} accessibilityLabel="Not yet synced" />
          ) : null}
        </View>
        <Text style={styles.partName} numberOfLines={2}>{part.partName}</Text>
        {part.assyPartCodes.length ? (
          <Text style={styles.assy} numberOfLines={1}>Assy {part.assyPartCodes.join(', ')}</Text>
        ) : null}
      </View>
      <View style={styles.stepper}>
        <Pressable
          onPress={() => onSet(part.partNo, qty - 1)}
          disabled={disabled || qty <= 0}
          style={[styles.stepperBtn, (disabled || qty <= 0) && styles.stepperBtnDisabled]}
          accessibilityLabel={`Decrease ${part.partNo}`}
          hitSlop={4}
        >
          <Ionicons name="remove" size={24} color="#ECEFF2" />
        </Pressable>
        <TextInput
          style={[styles.stepperValue, qty > 0 && styles.stepperValueActive]}
          value={String(qty)}
          onChangeText={(text) => {
            const digits = text.replace(/[^0-9]/g, '');
            onSet(part.partNo, digits ? parseInt(digits, 10) : 0);
          }}
          editable={!disabled}
          keyboardType="number-pad"
          selectTextOnFocus
          maxLength={5}
          accessibilityLabel={`${part.partNo} quantity`}
        />
        <Pressable
          onPress={() => onSet(part.partNo, qty + 1)}
          disabled={disabled}
          style={[styles.stepperBtn, styles.stepperBtnPlus, disabled && styles.stepperBtnDisabled]}
          accessibilityLabel={`Increase ${part.partNo}`}
          hitSlop={4}
        >
          <Ionicons name="add" size={24} color="#14181C" />
        </Pressable>
      </View>
    </View>
  );
});

function Chip({ label, selected, onPress }: { label: string; selected: boolean; onPress: () => void }) {
  return (
    <Pressable
      onPress={onPress}
      style={[styles.chip, selected && styles.chipSelected]}
      accessibilityRole="button"
      accessibilityState={{ selected }}
    >
      <Text style={[styles.chipText, selected && styles.chipTextSelected]}>{label}</Text>
    </Pressable>
  );
}

// ─── Screen ───────────────────────────────────────────────────────────────

export default function ChildRejectionEntryScreen() {
  const navigation = useNavigation<any>();
  const user = useAuthStore((s) => s.user);
  const uid = user?.uid ?? null;
  const plant = user?.plant ?? null;

  const initial = useMemo(() => defaultEntryDateShift(Date.now()), []);
  const [process, setProcess] = useState<ChildProcess>('plating');
  const [date, setDate] = useState(initial.productionDate);
  const [dateText, setDateText] = useState(initial.productionDate);
  const [shift, setShift] = useState<ChildShift>(initial.shift);
  const [search, setSearch] = useState('');

  const [parts, setParts] = useState<ChildPart[] | null>(null);
  const [partsFromCache, setPartsFromCache] = useState(false);
  const [partsError, setPartsError] = useState<string | null>(null);

  const [serverItems, setServerItems] = useState<Items>({});
  const [serverLoaded, setServerLoaded] = useState(false);
  const [serverFromCache, setServerFromCache] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);

  const [outbox, setOutbox] = useState<OutboxStatus | null>(null);

  // Last process used on this device.
  useEffect(() => {
    AsyncStorage.getItem(PROCESS_PREF_KEY)
      .then((v) => { if (isChildProcess(v)) setProcess(v); })
      .catch(() => {});
  }, []);
  const chooseProcess = useCallback((p: ChildProcess) => {
    setProcess(p);
    AsyncStorage.setItem(PROCESS_PREF_KEY, p).catch(() => {});
  }, []);

  useEffect(() => subscribeOutbox(setOutbox), []);

  const loadParts = useCallback(() => {
    if (!plant) return;
    setPartsError(null);
    loadChildParts(plant)
      .then(({ parts: p, fromCache }) => {
        setParts(p);
        setPartsFromCache(fromCache);
      })
      .catch((e) => {
        console.error('[ChildRejectionEntry] parts', e);
        setPartsError('Could not load the part list. Check your connection and try again.');
      });
  }, [plant]);
  useEffect(loadParts, [loadParts]);

  const docId = plant ? childRejectionDocId(plant, process, date, shift) : null;

  useEffect(() => {
    if (!docId) return;
    setServerItems({});
    setServerLoaded(false);
    setServerError(null);
    return subscribeRejectionItems(
      docId,
      (items, meta) => {
        setServerItems(items);
        setServerLoaded(true);
        setServerFromCache(meta.fromCache);
      },
      (err: any) => {
        console.error('[ChildRejectionEntry] snapshot', err);
        setServerLoaded(true);
        setServerError(
          err?.code === 'permission-denied'
            ? 'You do not have access to read these entries.'
            : 'Could not load saved quantities. Showing what is on this device.',
        );
      },
    );
  }, [docId]);

  const pending = useMemo(
    () => (outbox && uid && docId ? pendingItemsFor(outbox.state, uid, docId) : {}),
    [outbox, uid, docId],
  );
  const items = useMemo(() => overlayItems(serverItems, pending), [serverItems, pending]);
  const total = sumItems(items);

  const todayKey = productionDayKeyFor(Date.now());
  const isFuture = date > todayKey;
  const editDisabled = !uid || !plant || isFuture;

  const onSet = useCallback(
    (partNo: string, qty: number) => {
      if (!uid || !plant || editDisabled) return;
      outboxSetQty({ uid, plant, process, productionDate: date, shift, partNo, qty: clampQty(qty) });
    },
    [uid, plant, process, date, shift, editDisabled],
  );

  const applyDate = (key: string) => {
    setDate(key);
    setDateText(key);
  };
  const onDateText = (t: string) => {
    setDateText(t);
    if (isValidDateKey(t)) setDate(t);
  };

  const sections = useMemo(() => {
    if (!parts) return [];
    const forProcess = parts.filter((p) => partSupportsProcess(p, process) && matchesSearch(p, search));
    return groupPartsByModel(forProcess).map((g) => ({
      key: g.key,
      title: g.title,
      subtotal: g.parts.reduce((s, p) => s + (items[p.partNo] ?? 0), 0),
      data: g.parts,
    }));
  }, [parts, process, search, items]);
  const shownParts = useMemo(() => new Set(sections.flatMap((s) => s.data.map((p) => p.partNo))).size, [sections]);

  const counts = outbox ? outboxCounts(outbox.state, uid) : { mine: 0, others: 0, failedDocs: 0 };
  const failures = outbox && uid ? outbox.state.failures.filter((f) => f.uid === uid) : [];

  // ── Render ──────────────────────────────────────────────────────────────

  if (!plant) {
    return (
      <View style={styles.safeArea}>
        <View style={styles.scroll}>
          <BackButton onPress={() => navigation.goBack()} />
          <Text style={styles.title}>Child Part Rejection</Text>
          <View style={[styles.banner, styles.bannerError]}>
            <Ionicons name="alert-circle" size={18} color="#F0A8A8" />
            <Text style={styles.bannerErrorText}>
              Your profile has no plant, so entries can't be filed. Ask an admin to set your plant in Manage Incharge.
            </Text>
          </View>
        </View>
      </View>
    );
  }

  const header = (
    <View>
      <BackButton onPress={() => navigation.goBack()} />
      <Text style={styles.title}>Child Part Rejection</Text>
      <Text style={styles.subtitle}>{plant} · rejected child parts per shift</Text>

      <SyncBar status={outbox} mine={counts.mine} others={counts.others} />

      {failures.map((f) => {
        const [, fp, fd, fs] = f.docId.split('|');
        return (
          <View key={f.docId} style={[styles.banner, styles.bannerError]}>
            <Ionicons name="close-circle" size={18} color="#F0A8A8" />
            <View style={{ flex: 1 }}>
              <Text style={styles.bannerErrorTitle}>
                Not saved: {isChildProcess(fp) ? processLabel(fp) : fp} · {fd} · Shift {fs}
              </Text>
              <Text style={styles.bannerErrorText}>{f.message}</Text>
              <View style={styles.bannerActions}>
                <Pressable onPress={() => uid && retryDoc(uid, f.docId)} style={styles.smallBtn}>
                  <Text style={styles.smallBtnText}>Retry</Text>
                </Pressable>
                <Pressable onPress={() => uid && discardDocEntries(uid, f.docId)} style={styles.smallBtn}>
                  <Text style={[styles.smallBtnText, { color: '#F0A8A8' }]}>Discard these entries</Text>
                </Pressable>
              </View>
            </View>
          </View>
        );
      })}

      <Text style={styles.sectionLabel}>PROCESS</Text>
      <View style={styles.chipsRow}>
        {CHILD_PROCESSES.map((p) => (
          <Chip key={p.key} label={p.label} selected={process === p.key} onPress={() => chooseProcess(p.key)} />
        ))}
      </View>

      <Text style={styles.sectionLabel}>DATE & SHIFT</Text>
      <View style={styles.dateRow}>
        <Pressable onPress={() => applyDate(addDaysToKey(date, -1))} style={styles.dayBtn} accessibilityLabel="Previous day" hitSlop={4}>
          <Ionicons name="chevron-back" size={20} color="#ECEFF2" />
        </Pressable>
        <TextInput
          style={[styles.input, styles.dateInput, !isValidDateKey(dateText) && styles.inputError]}
          value={dateText}
          onChangeText={onDateText}
          placeholder="YYYY-MM-DD"
          placeholderTextColor="#5C6670"
          maxLength={10}
          accessibilityLabel="Production date"
        />
        <Pressable
          onPress={() => applyDate(addDaysToKey(date, 1))}
          disabled={date >= todayKey}
          style={[styles.dayBtn, date >= todayKey && styles.stepperBtnDisabled]}
          accessibilityLabel="Next day"
          hitSlop={4}
        >
          <Ionicons name="chevron-forward" size={20} color="#ECEFF2" />
        </Pressable>
      </View>
      <Text style={styles.muted}>
        {isValidDateKey(dateText) ? prettyDate(date) : 'Enter a date as YYYY-MM-DD'}
        {date !== initial.productionDate || shift !== initial.shift ? '  ·  ' : ''}
        {date !== initial.productionDate || shift !== initial.shift ? (
          <Text style={styles.link} onPress={() => { applyDate(initial.productionDate); setShift(initial.shift); }}>
            Back to current shift
          </Text>
        ) : null}
      </Text>
      {isFuture ? <Text style={styles.errorText}>That production date hasn't started yet.</Text> : null}
      <View style={[styles.chipsRow, { marginTop: 10 }]}>
        {CHILD_SHIFTS.map((s) => (
          <Chip key={s} label={`Shift ${s}`} selected={shift === s} onPress={() => setShift(s)} />
        ))}
      </View>

      <View style={styles.searchBox}>
        <Ionicons name="search" size={16} color="#8A96A3" />
        <TextInput
          style={styles.searchInput}
          value={search}
          onChangeText={setSearch}
          placeholder="Search part no, name, assy code or model"
          placeholderTextColor="#5C6670"
          autoCapitalize="characters"
          accessibilityLabel="Search parts"
        />
        {search ? (
          <Pressable onPress={() => setSearch('')} hitSlop={8} accessibilityLabel="Clear search">
            <Ionicons name="close-circle" size={18} color="#5C6670" />
          </Pressable>
        ) : null}
      </View>

      {partsFromCache ? <Text style={styles.muted}>Offline: showing the part list saved on this device.</Text> : null}
      {serverError ? <Text style={styles.errorText}>{serverError}</Text> : null}
      {!serverLoaded ? (
        <View style={styles.inlineRow}><ActivityIndicator size="small" color="#8A96A3" /><Text style={styles.muted}>Loading saved quantities…</Text></View>
      ) : serverFromCache && !serverError ? (
        <Text style={styles.muted}>Offline: saved quantities may be out of date.</Text>
      ) : null}
      {parts ? (
        <Text style={[styles.muted, { marginTop: 6 }]}>
          {shownParts} part{shownParts === 1 ? '' : 's'}{search ? ' match' : ` for ${processLabel(process)}`}
        </Text>
      ) : null}
    </View>
  );

  return (
    <View style={styles.safeArea}>
      <SectionList
        sections={sections}
        keyExtractor={(p, i) => `${p.partNo}|${i}`}
        stickySectionHeadersEnabled
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={styles.scroll}
        ListHeaderComponent={header}
        initialNumToRender={20}
        windowSize={11}
        renderSectionHeader={({ section }) => (
          <View style={styles.groupHeader}>
            <Text style={styles.groupTitle} numberOfLines={1}>{section.title}</Text>
            <Text style={[styles.groupSubtotal, section.subtotal > 0 && styles.groupSubtotalActive]}>{section.subtotal}</Text>
          </View>
        )}
        renderItem={({ item }) => (
          <PartRow
            part={item}
            qty={items[item.partNo] ?? 0}
            pending={pending[item.partNo] !== undefined}
            disabled={editDisabled}
            onSet={onSet}
          />
        )}
        ListEmptyComponent={
          partsError ? (
            <View style={[styles.banner, styles.bannerError]}>
              <Ionicons name="alert-circle" size={18} color="#F0A8A8" />
              <View style={{ flex: 1 }}>
                <Text style={styles.bannerErrorText}>{partsError}</Text>
                <Pressable onPress={loadParts} style={[styles.smallBtn, { alignSelf: 'flex-start', marginTop: 8 }]}>
                  <Text style={styles.smallBtnText}>Try again</Text>
                </Pressable>
              </View>
            </View>
          ) : !parts ? (
            <ActivityIndicator style={{ marginTop: 24 }} color="#8A96A3" />
          ) : (
            <Text style={[styles.muted, { marginTop: 16 }]}>
              {search ? 'No parts match your search.' : `No ${processLabel(process)} child parts for ${plant}.`}
            </Text>
          )
        }
      />
      <View style={styles.totalBar}>
        <View>
          <Text style={styles.totalBarLabel}>Total · {processLabel(process)} · Shift {shift}</Text>
          <Text style={styles.totalBarSub}>{prettyDate(date)}</Text>
        </View>
        <Text style={styles.totalBarValue}>{total}</Text>
      </View>
    </View>
  );
}

function BackButton({ onPress }: { onPress: () => void }) {
  return (
    <Pressable onPress={onPress} style={styles.backButton} hitSlop={12}>
      <Ionicons name="arrow-back" size={22} color="#8A96A3" />
      <Text style={styles.backText}>Back</Text>
    </Pressable>
  );
}

function SyncBar({ status, mine, others }: { status: OutboxStatus | null; mine: number; others: number }) {
  if (!status?.loaded) return null;
  const waiting = mine > 0;
  return (
    <View style={[styles.syncBar, waiting && styles.syncBarPending]}>
      {status.flushing ? (
        <ActivityIndicator size="small" color="#F2A93B" />
      ) : (
        <Ionicons name={waiting ? 'cloud-upload-outline' : 'cloud-done-outline'} size={18} color={waiting ? '#F2A93B' : '#4C9A6A'} />
      )}
      <View style={{ flex: 1 }}>
        <Text style={[styles.syncText, waiting && { color: '#F2A93B' }]}>
          {waiting ? `${mine} entr${mine === 1 ? 'y' : 'ies'} not yet synced` : 'All entries synced'}
        </Text>
        {waiting && status.lastRetryError ? (
          <Text style={styles.syncSub}>
            {status.lastRetryError === 'Offline' ? 'Offline — saved on this device, will sync automatically.' : 'Will retry automatically.'}
          </Text>
        ) : null}
        {others > 0 ? (
          <Text style={styles.syncSub}>
            {others} entr{others === 1 ? 'y' : 'ies'} from another account on this device will sync when that account signs in.
          </Text>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: '#14181C' },
  scroll: { paddingHorizontal: 20, paddingTop: 12, paddingBottom: 24 },
  backButton: { flexDirection: 'row', alignItems: 'center', gap: 4, marginBottom: 8, alignSelf: 'flex-start' },
  backText: { color: '#8A96A3', fontSize: 15 },
  title: { color: '#ECEFF2', fontSize: 22, fontWeight: '800' },
  subtitle: { color: '#8A96A3', fontSize: 13, marginTop: 4, marginBottom: 12 },
  sectionLabel: { color: '#F2A93B', fontSize: 12, fontWeight: '800', letterSpacing: 1.4, marginBottom: 8, marginTop: 14 },
  muted: { color: '#8A96A3', fontSize: 12, marginTop: 4 },
  link: { color: '#F2A93B', fontWeight: '700' },
  errorText: { color: '#F0A8A8', fontSize: 12, marginTop: 6 },
  inlineRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 6 },

  chipsRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: { borderWidth: 1, borderColor: '#2C343C', backgroundColor: '#1D2329', borderRadius: 16, paddingHorizontal: 16, paddingVertical: 10, minHeight: 44, justifyContent: 'center' },
  chipSelected: { borderColor: '#F2A93B', backgroundColor: '#F2A93B22' },
  chipText: { color: '#8A96A3', fontSize: 14, fontWeight: '700' },
  chipTextSelected: { color: '#F2A93B' },

  input: {
    backgroundColor: '#1D2329', borderWidth: 1, borderColor: '#2C343C',
    borderRadius: 10, paddingHorizontal: 12, height: 48, color: '#ECEFF2', fontSize: 15,
  },
  inputError: { borderColor: '#F0A8A8' },
  dateRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  dateInput: { flex: 1, textAlign: 'center', fontVariant: ['tabular-nums'] },
  dayBtn: { width: 48, height: 48, borderRadius: 10, borderWidth: 1, borderColor: '#2C343C', backgroundColor: '#1D2329', alignItems: 'center', justifyContent: 'center' },

  searchBox: {
    flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 16,
    backgroundColor: '#1D2329', borderWidth: 1, borderColor: '#2C343C', borderRadius: 10, paddingHorizontal: 12, height: 46,
  },
  searchInput: { flex: 1, color: '#ECEFF2', fontSize: 15, height: '100%' },

  groupHeader: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    backgroundColor: '#14181C', paddingTop: 14, paddingBottom: 6,
  },
  groupTitle: { color: '#ECEFF2', fontSize: 13, fontWeight: '800', letterSpacing: 0.6, textTransform: 'uppercase', flex: 1 },
  groupSubtotal: { color: '#5C6670', fontSize: 14, fontWeight: '800', fontVariant: ['tabular-nums'] },
  groupSubtotalActive: { color: '#F2A93B' },

  entryRow: {
    flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 10,
    backgroundColor: '#1D2329', borderWidth: 1, borderColor: '#2C343C', borderRadius: 10,
    paddingHorizontal: 12, paddingVertical: 10, marginBottom: 8,
  },
  entryRowActive: { borderColor: '#F2A93B88' },
  entryInfo: { flex: 1, minWidth: 160 },
  partNoRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  partNo: { color: '#ECEFF2', fontSize: 15, fontWeight: '800', fontVariant: ['tabular-nums'] },
  pendingDot: { width: 8, height: 8, borderRadius: 4, backgroundColor: '#F2A93B' },
  partName: { color: '#C3CBD3', fontSize: 13, marginTop: 2 },
  assy: { color: '#5C6670', fontSize: 11.5, marginTop: 2 },
  stepper: { flexDirection: 'row', alignItems: 'center', gap: 6, marginLeft: 'auto' },
  stepperBtn: { width: 52, height: 52, borderRadius: 12, borderWidth: 1, borderColor: '#2C343C', backgroundColor: '#14181C', alignItems: 'center', justifyContent: 'center' },
  stepperBtnPlus: { backgroundColor: '#F2A93B', borderColor: '#F2A93B' },
  stepperBtnDisabled: { opacity: 0.35 },
  stepperValue: {
    minWidth: 60, height: 46, paddingVertical: 0, paddingHorizontal: 6, borderWidth: 1, borderColor: '#2C343C',
    borderRadius: 8, backgroundColor: '#14181C', textAlign: 'center', color: '#8A96A3', fontSize: 20, fontWeight: '800',
    fontVariant: ['tabular-nums'],
  },
  stepperValueActive: { color: '#F2A93B' },

  totalBar: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    backgroundColor: '#1D2329', borderTopWidth: 1, borderTopColor: '#2C343C', paddingHorizontal: 20, paddingVertical: 12,
  },
  totalBarLabel: { color: '#ECEFF2', fontSize: 14, fontWeight: '700' },
  totalBarSub: { color: '#8A96A3', fontSize: 12, marginTop: 2 },
  totalBarValue: { color: '#F2A93B', fontSize: 28, fontWeight: '900', fontVariant: ['tabular-nums'] },

  syncBar: {
    flexDirection: 'row', alignItems: 'center', gap: 10, borderWidth: 1, borderColor: '#2C343C', backgroundColor: '#1D2329',
    borderRadius: 10, paddingHorizontal: 12, paddingVertical: 10, marginBottom: 8,
  },
  syncBarPending: { borderColor: '#F2A93B66' },
  syncText: { color: '#8FC5A3', fontSize: 13, fontWeight: '700' },
  syncSub: { color: '#8A96A3', fontSize: 12, marginTop: 2 },

  banner: { flexDirection: 'row', gap: 10, borderWidth: 1, borderRadius: 10, padding: 12, marginBottom: 8 },
  bannerError: { borderColor: '#F0A8A8', backgroundColor: '#F0A8A811' },
  bannerErrorTitle: { color: '#F0A8A8', fontSize: 13, fontWeight: '800', marginBottom: 2 },
  bannerErrorText: { color: '#F0A8A8', fontSize: 13, flexShrink: 1 },
  bannerActions: { flexDirection: 'row', gap: 8, marginTop: 8, flexWrap: 'wrap' },
  smallBtn: { paddingHorizontal: 12, height: 36, borderRadius: 8, borderWidth: 1, borderColor: '#2C343C', backgroundColor: '#1D2329', justifyContent: 'center' },
  smallBtnText: { color: '#ECEFF2', fontSize: 13, fontWeight: '700' },
});
