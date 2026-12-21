// src/utils/divisionEfficiency.ts
//
// Division-wise efficiency for the admin Production Overview. Pure — no
// React/Firebase — so scripts/testDivisionEfficiency.ts can check it
// (npm run test:division-efficiency).
//
// Same formula as the overview's own total: Σ producedThisSlot ÷
// Σ expectedParts × 100, one decimal. Every record lands in exactly one
// (plant, workshop, division) group — the grouping utils/divisionQuality
// uses — so the groups always add up to the overview's totals. Workshops
// without divisions (Press, Plating) form one group under the workshop name.

export interface DivisionEfficiencyRecord {
  plant: string | null;
  workshop: string | null;
  division: string | null;
  lineId: string | null;
  producedThisSlot: number | null;
  expectedParts: number | null;
}

export interface DivisionEfficiency {
  key: string;
  label: string; // division, else the workshop name
  detail: string; // where it is: "Assembly Shop · Bawal 1"
  produced: number;
  target: number;
  efficiency: number | null; // null when no target was recorded
  lineCount: number;
}

const clean = (v: string | null) => (v ?? '').trim();

// Lowest efficiency first, so the divisions needing attention lead; groups
// without a target go last.
export function buildDivisionEfficiency(records: DivisionEfficiencyRecord[]): DivisionEfficiency[] {
  const groups = new Map<string, { label: string; detail: string; produced: number; target: number; lines: Set<string> }>();
  records.forEach((r) => {
    const plant = clean(r.plant);
    const workshop = clean(r.workshop);
    const division = clean(r.division);
    const key = [plant, workshop, division].join('|').toLowerCase();
    let g = groups.get(key);
    if (!g) {
      g = {
        label: division || workshop || 'No division',
        detail: [division ? workshop : '', plant].filter(Boolean).join(' · '),
        produced: 0,
        target: 0,
        lines: new Set(),
      };
      groups.set(key, g);
    }
    g.produced += r.producedThisSlot ?? 0;
    g.target += r.expectedParts ?? 0;
    if (r.lineId) g.lines.add(r.lineId);
  });

  return Array.from(groups, ([key, g]) => ({
    key,
    label: g.label,
    detail: g.detail,
    produced: g.produced,
    target: g.target,
    efficiency: g.target > 0 ? Math.round((g.produced / g.target) * 1000) / 10 : null,
    lineCount: g.lines.size,
  })).sort(
    (a, b) =>
      (a.efficiency ?? Infinity) === (b.efficiency ?? Infinity)
        ? a.label.localeCompare(b.label, undefined, { numeric: true }) || a.detail.localeCompare(b.detail)
        : (a.efficiency ?? Infinity) - (b.efficiency ?? Infinity),
  );
}
