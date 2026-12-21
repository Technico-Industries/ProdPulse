// src/utils/pressMachines.ts
//
// Press Shop lines: one line has several machines, each with its own cycle
// time. Every hour the supervisor enters each machine's stroke count, and the
// line's hourly count is the total of those strokes. Kept free of
// React/Firebase (scripts/testPressMachines.ts, npm run test:press-machines).
//
//   productionLines.machines   [{ id, name, cycleTimeSeconds }]
//   activeSessions.pressMachines  the same list, copied when production
//     starts, so editing the line mid-shift never changes running cards.
//     Missing = a line (or an older session) without machines: one count per
//     hour, as before.
//   strokes  in the session's producedSegment map under
//     '<slot>:m:<machineId>', so they sync, merge and draft like every other
//     entry. producedBySlot[slot] is always derived from them (their total).
//   productionRecords  producedThisSlot = total strokes, expectedParts = total
//     target, plus `machines` with every machine's own figures. Reports and
//     dashboards that read the line totals need no change.

import { expectedPartsFor } from './productionSchedule';

export interface PressMachine {
  id: string;
  name: string;
  cycleTimeSeconds: number;
}

export interface MachineRecord extends PressMachine {
  strokes: number | null; // null = not entered (only possible through Finalize)
  expectedStrokes: number;
}

type Quantities = Record<string, number | null>;

// Stored machines → usable ones. Entries without a name or a valid cycle time
// are dropped, and a repeated id is kept once.
export function parseMachines(v: unknown): PressMachine[] {
  if (!Array.isArray(v)) return [];
  const seen = new Set<string>();
  const out: PressMachine[] = [];
  v.forEach((m: any, i) => {
    const name = typeof m?.name === 'string' ? m.name.trim() : '';
    const cycle = Number(m?.cycleTimeSeconds);
    const id = typeof m?.id === 'string' && m.id ? m.id : `m${i + 1}`;
    if (!name || !Number.isFinite(cycle) || cycle <= 0 || seen.has(id)) return;
    seen.add(id);
    out.push({ id, name, cycleTimeSeconds: cycle });
  });
  return out;
}

// Cycle time of the whole line: seconds per stroke with every machine
// running. Stored as the line's own cycle time, for everything that expects
// one (e.g. lost strokes → lost minutes).
export function lineCycleTime(machines: PressMachine[]): number {
  const rate = machines.reduce((s, m) => s + 1 / m.cycleTimeSeconds, 0);
  return rate > 0 ? Math.round((1 / rate) * 1000) / 1000 : 0;
}

// The hour's target: the sum of the machines' own targets, so it always
// equals the figures shown next to each machine.
export function expectedStrokes(machines: PressMachine[], minutes: number): number {
  return machines.reduce((s, m) => s + expectedPartsFor(m.cycleTimeSeconds, minutes), 0);
}

export function machineKey(slotIndex: number, machineId: string): string {
  return `${slotIndex}:m:${machineId}`;
}

// The stroke keys of one slot present in the map.
export function machineKeysOfSlot(map: Record<string, unknown>, slotIndex: number): string[] {
  return Object.keys(map).filter((k) => k.startsWith(`${slotIndex}:m:`));
}

// slot → total strokes, for every slot with machine entries. null when all of
// them are blank.
export function machineTotals(map: Quantities): Quantities {
  const out: Quantities = {};
  for (const [k, v] of Object.entries(map)) {
    const at = k.indexOf(':m:');
    if (at < 0) continue;
    const slot = k.slice(0, at);
    out[slot] = v == null ? out[slot] ?? null : (out[slot] ?? 0) + v;
  }
  return out;
}

// Machines whose count is still blank for a slot (0 is a count).
export function missingMachines(machines: PressMachine[], map: Quantities, slotIndex: number): PressMachine[] {
  return machines.filter((m) => map[machineKey(slotIndex, m.id)] == null);
}

// The `machines` field of a slot's production record.
export function machineRecords(machines: PressMachine[], map: Quantities, slotIndex: number, minutes: number): MachineRecord[] {
  return machines.map((m) => ({
    ...m,
    strokes: map[machineKey(slotIndex, m.id)] ?? null,
    expectedStrokes: expectedPartsFor(m.cycleTimeSeconds, minutes),
  }));
}
