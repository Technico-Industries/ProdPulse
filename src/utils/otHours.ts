// OT (overtime) hours per line, shift and production day.
//
// A session's OT is the otHours the supervisor set on Record Production.
// Production records carry it from now on (field `otHours`); older records
// don't, so for them it is worked out from the saved slots themselves: a slot
// ending after the shift's normal end (schedule without OT) is an OT slot,
// and the line ran OT up to the latest such slot (whole hours).
// Running sessions (activeSessions) add their current otHours.
//
// Counted once per line + shift + day: the parts of a Bawal 1 Welding line
// running side by side (utils/weldingMultiPart) share the line's OT.

import { ShiftCode, scheduleProfileFor, shiftWindow } from './productionSchedule';

export interface OtSource {
  lineId?: string | null;
  lineName?: string | null;
  shift?: string | null;
  productionDate?: string | null;
  plant?: string | null;
  workshop?: string | null;
  scheduleProfile?: unknown;
  otHours?: number | null;
  slotEndMinutesAbs?: number | null;
  hourStartMinutesAbs?: number | null;
}

export interface LineShiftOt {
  lineId: string;
  lineName: string | null;
  shift: ShiftCode;
  productionDate: string | null;
  otHours: number;
}

function finite(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

const shiftOf = (v: unknown): ShiftCode => (v === 'B' ? 'B' : 'A');

// OT hours a saved slot shows the line ran (0 for a normal-shift slot).
export function workedOtHours(r: OtSource): number {
  const end = finite(r.slotEndMinutesAbs) ?? (finite(r.hourStartMinutesAbs) != null ? (r.hourStartMinutesAbs as number) + 60 : null);
  if (end == null) return 0;
  const baseEnd = shiftWindow(shiftOf(r.shift), 0, scheduleProfileFor(r)).end;
  return end > baseEnd ? Math.ceil((end - baseEnd) / 60) : 0;
}

export function otHoursByLineShift(records: OtSource[], sessions: OtSource[] = []): LineShiftOt[] {
  const out = new Map<string, LineShiftOt>();
  const add = (r: OtSource, hours: number) => {
    if (!r.lineId) return;
    const shift = shiftOf(r.shift);
    const key = `${r.productionDate ?? ''}|${r.lineId}|${shift}`;
    const cur = out.get(key);
    if (cur) {
      cur.otHours = Math.max(cur.otHours, hours);
      if (!cur.lineName && r.lineName) cur.lineName = r.lineName;
    } else {
      out.set(key, { lineId: r.lineId, lineName: r.lineName ?? null, shift, productionDate: r.productionDate ?? null, otHours: hours });
    }
  };
  records.forEach((r) => add(r, Math.max(0, finite(r.otHours) ?? 0, workedOtHours(r))));
  sessions.forEach((s) => add(s, Math.max(0, finite(s.otHours) ?? 0)));
  return [...out.values()];
}

// Total OT hours (line-hours) and how many line-shifts ran OT.
export function otHoursTotal(records: OtSource[], sessions: OtSource[] = []): { hours: number; lineShifts: number } {
  const list = otHoursByLineShift(records, sessions).filter((l) => l.otHours > 0);
  return { hours: list.reduce((s, l) => s + l.otHours, 0), lineShifts: list.length };
}
