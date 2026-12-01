// src/liveDashboard/useLiveWeekData.ts
//
// Live Firestore data for the web Live Dashboard: the last 7 production days.
// Same collections and query shapes the app already uses
// (services/productionRecordQueries + services/downtimeSources), but as
// onSnapshot listeners, so every chart updates as soon as a slot is saved,
// a stop starts/ends or a shift is finalized:
//
//   productionRecords  productionDate in [from, to]          (current records)
//   productionRecords  createdAt in the legacy window        (records without productionDate)
//   activeSessions     all (running stops count up to now)
//   endedSessions      productionDate in [from, to]
//   shiftSummaries     productionDate in [from, to]
//   rejectionRecords   date in [from, to] (calendar dates — Record Rejection's own field);
//                      Types of rejection + Rejections per day
//   productionLines    read once — part names for each line's current model
//
// The two record queries are merged by utils/productionDay
// selectRecordsInProductionRange, exactly like fetchProductionRecordsForDateRange.
// The 7-day window follows the 06:30 production-day cutover.

import { useEffect, useMemo, useRef, useState } from 'react';
import { collection, getDocs, onSnapshot, query, where, Timestamp, QuerySnapshot, QueryDocumentSnapshot, DocumentData } from 'firebase/firestore';
import { db } from '../services/firebase';
import { ENDED_SESSIONS_COLLECTION } from '../utils/endProduction';
import {
  DowntimeSessionSource,
  DowntimeSummarySource,
  sessionSourceFromDoc,
  summarySourceFromDoc,
} from '../utils/downtime';
import {
  addDaysToKey,
  legacyCreatedAtWindow,
  productionDayKeyFor,
  selectRecordsInProductionRange,
  StoredRecordRow,
  timestampToMillis,
} from '../utils/productionDay';
import { localDateKey } from '../utils/rejectionDate';
import {
  DASHBOARD_DAYS, DashboardRecord, LiveLine, RejectionDay, RejectionEntry, RejectionTypes, StoppedLine, WeekSummary,
  buildWeekSummary, dashboardDays, liveLines, rejectionTypes, rejectionsPerDay, stoppedLines, toRejectionEntry, toDashboardRecord, toRunningRecord,
} from '../utils/liveDashboard';
import type { LinePartsLookup } from '../utils/supervisorHandover';

type SourceName = 'records' | 'legacyRecords' | 'activeSessions' | 'endedSessions' | 'shiftSummaries' | 'rejectionRecords';

interface SourceState {
  snap: QuerySnapshot<DocumentData> | null;
  error: string | null;
}

export type LiveStatus = 'loading' | 'ready' | 'error';

export interface LiveWeekData {
  status: LiveStatus;
  errorCode: string | null;           // set when status === 'error'
  week: WeekSummary | null;
  todayKey: string;
  fromKey: string;
  nowMs: number;
  lastUpdateMs: number | null;        // last snapshot received from the server
  reconnecting: boolean;              // listeners serving cached data (connection lost)
  failedSources: SourceName[];        // downtime / rejection sources that could not be read
  stopped: StoppedLine[] | null;      // lines stopped right now (null until activeSessions loads)
  activeLineCount: number;            // lines with a live session
  rejectionTypes: RejectionTypes | null; // null until rejectionRecords loads
  rejectionDays: RejectionDay[] | null;  // Record Rejection qty per dashboard day, null until loaded
  rejectionEntries: RejectionEntry[] | null; // every Record Rejection entry in the window (drill-downs)
  rejTodayKey: string;                // calendar today — rejectionRecords.date of today's entries
  rejFromKey: string;                 // first calendar date of "Types of rejection · 7 days"
  lineNames: Record<string, string>;  // lineId → display name
  lines: LiveLine[] | null;           // every live session with its production details
}

const RETRY_MS = 15_000;

// Plant / workshop the TV shows. null = all.
export interface LiveFilter {
  plant: string | null;
  workshop: string | null;
}

const norm = (v: unknown) => String(v ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');

type Doc = QueryDocumentSnapshot<DocumentData>;

const EMPTY: Record<SourceName, SourceState> = {
  records: { snap: null, error: null },
  legacyRecords: { snap: null, error: null },
  activeSessions: { snap: null, error: null },
  endedSessions: { snap: null, error: null },
  shiftSummaries: { snap: null, error: null },
  rejectionRecords: { snap: null, error: null },
};

function useClock(intervalMs: number) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(id);
  }, [intervalMs]);
  return now;
}

export function useLiveWeekData(filter: LiveFilter = { plant: null, workshop: null }): LiveWeekData {
  // 30 s tick: running stops count up, and the window moves at 06:30.
  const nowMs = useClock(30_000);
  const todayKey = productionDayKeyFor(nowMs);
  const fromKey = addDaysToKey(todayKey, -(DASHBOARD_DAYS - 1));
  const rejTo = localDateKey(nowMs);
  const rejFrom = addDaysToKey(rejTo, -(DASHBOARD_DAYS - 1));
  // Rejections per day also needs the oldest production day, which before
  // 06:30 is one calendar day earlier than rejFrom.
  const rejQueryFrom = fromKey < rejFrom ? fromKey : rejFrom;

  const [sources, setSources] = useState<Record<SourceName, SourceState>>(EMPTY);
  const [lastUpdateMs, setLastUpdateMs] = useState<number | null>(null);
  const [partsByLine, setPartsByLine] = useState<LinePartsLookup>({});
  const [storedLineNames, setStoredLineNames] = useState<Record<string, string>>({});
  const [lineLocation, setLineLocation] = useState<Record<string, { plant: unknown; workshop: unknown }> | null>(null);

  // Part names per line (the same aliases RunningLinesScreen reads), once.
  useEffect(() => {
    let cancelled = false;
    getDocs(collection(db, 'productionLines'))
      .then((snap) => {
        if (cancelled) return;
        const map: LinePartsLookup = {};
        const names: Record<string, string> = {};
        const loc: Record<string, { plant: unknown; workshop: unknown }> = {};
        snap.docs.forEach((d) => {
          const data: any = d.data();
          const name = data.lineName ?? data.name;
          if (typeof name === 'string' && name.trim()) names[d.id] = name.trim();
          const parts =
            Array.isArray(data.parts) && data.parts.length ? data.parts :
            Array.isArray(data.models) && data.models.length ? data.models :
            Array.isArray(data.partsList) ? data.partsList : [];
          map[d.id] = parts.map((p: any) => ({ name: p?.name ?? p?.partName ?? '' }));
          loc[d.id] = { plant: data.plant ?? data.location ?? null, workshop: data.workshop ?? data.shop ?? null };
        });
        setPartsByLine(map);
        setStoredLineNames(names);
        setLineLocation(loc);
      })
      .catch((e) => {
        console.warn('[LiveDashboard] productionLines read failed', e);
        // Filter on each document's own plant / workshop instead.
        if (!cancelled) setLineLocation({});
      });
    return () => {
      cancelled = true;
    };
  }, []);
  // Firestore ends a listener that errors; bumping this re-subscribes.
  const [attempt, setAttempt] = useState(0);
  const windowRef = useRef('');

  useEffect(() => {
    // A new window (06:30 rollover) starts empty; a retry keeps what is on screen.
    if (windowRef.current !== `${fromKey}|${todayKey}`) {
      windowRef.current = `${fromKey}|${todayKey}`;
      setSources(EMPTY);
    }
    let retry: ReturnType<typeof setTimeout> | null = null;
    const { startMs, endMs } = legacyCreatedAtWindow(fromKey, todayKey);
    const records = collection(db, 'productionRecords');
    const byDate = (name: string) =>
      query(collection(db, name), where('productionDate', '>=', fromKey), where('productionDate', '<=', todayKey));

    const listen = (name: SourceName, q: Parameters<typeof onSnapshot>[0]) =>
      onSnapshot(
        q as any,
        { includeMetadataChanges: true },
        (snap: QuerySnapshot<DocumentData>) => {
          setSources((s) => ({ ...s, [name]: { snap, error: null } }));
          if (!snap.metadata.fromCache) setLastUpdateMs(Date.now());
        },
        (err: { code?: string }) => {
          console.warn(`[LiveDashboard] ${name} listener failed`, err);
          setSources((s) => ({ ...s, [name]: { snap: s[name].snap, error: err?.code ?? 'unknown' } }));
          if (err?.code !== 'permission-denied' && !retry) retry = setTimeout(() => setAttempt((n) => n + 1), RETRY_MS);
        }
      );

    const stops = [
      listen('records', byDate('productionRecords')),
      listen('legacyRecords', query(records, where('createdAt', '>=', Timestamp.fromMillis(startMs)), where('createdAt', '<', Timestamp.fromMillis(endMs)))),
      listen('activeSessions', collection(db, 'activeSessions')),
      listen('endedSessions', byDate(ENDED_SESSIONS_COLLECTION)),
      listen('shiftSummaries', byDate('shiftSummaries')),
      // rejectionRecords.date is a local calendar date (utils/rejectionDate),
      // not a production date: same 7 calendar days, ending today.
      listen('rejectionRecords', query(collection(db, 'rejectionRecords'), where('date', '>=', rejQueryFrom), where('date', '<=', rejTo))),
    ];
    return () => {
      if (retry) clearTimeout(retry);
      stops.forEach((stop) => stop());
    };
  }, [fromKey, todayKey, rejQueryFrom, rejTo, attempt]);

  // Each document's line → that line's plant / workshop (productionLines),
  // falling back to the plant / workshop the document itself carries (a
  // deleted line). Workshop matches the way Record Production filters lines.
  const { plant: fPlant, workshop: fWorkshop } = filter;
  const filtering = !!(fPlant || fWorkshop);
  const docs = useMemo(() => {
    const keep = (d: Doc) => {
      const data = d.data();
      const line = lineLocation?.[data.lineId ?? d.id];
      const plant = line?.plant ?? data.plant ?? data.location;
      const workshop = line?.workshop ?? data.workshop ?? data.shop;
      if (fPlant && norm(plant) !== norm(fPlant)) return false;
      if (fWorkshop && !norm(workshop).includes(norm(fWorkshop))) return false;
      return true;
    };
    const pick = (name: SourceName): Doc[] | null => {
      const snap = sources[name].snap;
      // A filter waits for the line list, so it never shows unfiltered figures.
      if (!snap || (filtering && !lineLocation)) return null;
      return filtering ? snap.docs.filter(keep) : snap.docs;
    };
    return {
      records: pick('records'),
      legacyRecords: pick('legacyRecords'),
      activeSessions: pick('activeSessions'),
      endedSessions: pick('endedSessions'),
      shiftSummaries: pick('shiftSummaries'),
      rejectionRecords: pick('rejectionRecords'),
    };
  }, [sources, lineLocation, fPlant, fWorkshop, filtering]);

  const records = useMemo<DashboardRecord[] | null>(() => {
    const a = docs.records;
    const b = docs.legacyRecords;
    if (!a || !b) return null;
    const rows = (list: Doc[]): StoredRecordRow<DashboardRecord>[] =>
      list.map((d) => {
        const data = d.data();
        const createdAtMs = timestampToMillis(data.createdAt);
        return { id: d.id, shift: data.shift ?? 'A', productionDate: data.productionDate, createdAtMs, doc: toDashboardRecord(d.id, data, createdAtMs) };
      });
    return selectRecordsInProductionRange([rows(a), rows(b)], fromKey, todayKey);
  }, [docs.records, docs.legacyRecords, fromKey, todayKey]);

  const week = useMemo<WeekSummary | null>(() => {
    if (!records) return null;
    const sessions = (list: Doc[] | null) =>
      (list ?? []).map((d) => sessionSourceFromDoc(d.id, d.data())).filter((s): s is DowntimeSessionSource => !!s);
    const summaries = (docs.shiftSummaries ?? [])
      .map((d) => summarySourceFromDoc(d.data()))
      .filter((s): s is DowntimeSummarySource => !!s);
    return buildWeekSummary({
      todayKey,
      records,
      activeSessions: sessions(docs.activeSessions),
      endedSessions: sessions(docs.endedSessions),
      shiftSummaries: summaries,
      nowMs,
    });
  }, [records, docs.activeSessions, docs.endedSessions, docs.shiftSummaries, todayKey, nowMs]);

  const recordError = sources.records.error ?? sources.legacyRecords.error;
  const status: LiveStatus = recordError && !records ? 'error' : week ? 'ready' : 'loading';
  const failedSources = (['activeSessions', 'endedSessions', 'shiftSummaries', 'rejectionRecords'] as SourceName[]).filter((n) => sources[n].error);

  const live = useMemo(
    () => (docs.activeSessions ? stoppedLines(docs.activeSessions.map((d) => ({ id: d.id, data: d.data() }))) : null),
    [docs.activeSessions]
  );
  const rejections = useMemo(
    () => (docs.rejectionRecords
      ? rejectionTypes(docs.rejectionRecords.map((d) => ({ data: d.data() })).filter(({ data }) => !(typeof data.date === 'string' && data.date < rejFrom)))
      : null),
    [docs.rejectionRecords, rejFrom]
  );
  const rejectionDays = useMemo(
    () => (docs.rejectionRecords ? rejectionsPerDay(docs.rejectionRecords.map((d) => ({ data: d.data() })), dashboardDays(todayKey)) : null),
    [docs.rejectionRecords, todayKey]
  );
  const rejectionEntries = useMemo(
    () => (docs.rejectionRecords ? docs.rejectionRecords.map((d) => toRejectionEntry(d.data())) : null),
    [docs.rejectionRecords]
  );
  // productionLines names, then any name a live session or rejection entry carries.
  const lineNames = useMemo(() => {
    const out: Record<string, string> = {};
    rejectionEntries?.forEach((e) => { if (e.lineId && e.lineName) out[e.lineId] = e.lineName; });
    sources.activeSessions.snap?.docs.forEach((d) => {
      const data = d.data();
      if (typeof data.lineName === 'string' && data.lineName) out[data.lineId ?? d.id] = data.lineName;
    });
    return { ...out, ...storedLineNames };
  }, [rejectionEntries, sources.activeSessions.snap, storedLineNames]);
  const reconnecting = Object.values(sources).some((s) => s.snap?.metadata.fromCache) || !!recordError;

  const lines = useMemo<LiveLine[] | null>(() => {
    if (!docs.activeSessions || !docs.records || !week) return null;
    return liveLines({
      sessions: docs.activeSessions.map((d) => ({ id: d.id, data: d.data() })),
      records: docs.records.map((d) => toRunningRecord(d.id, d.data())),
      partsByLine,
      downtimeBySession: week.downtimeBySession,
      nowMs,
    });
  }, [docs.activeSessions, docs.records, partsByLine, week, nowMs]);

  return {
    lines,
    status, errorCode: recordError, week, todayKey, fromKey, nowMs, lastUpdateMs, reconnecting, failedSources,
    stopped: live?.stopped ?? null,
    activeLineCount: live?.activeCount ?? 0,
    rejectionTypes: rejections,
    rejectionDays,
    rejectionEntries,
    rejTodayKey: rejTo,
    rejFromKey: rejFrom,
    lineNames,
  };
}
