// src/utils/weldingMultiPart.ts
//
// Bawal 1 → Welding: one line can run more than one part at the same time
// (several fixtures, possibly the same part on two fixtures). Each running
// part is its own "track": an independent production session with its own
// hourly cards, stops, changeovers and records — exactly what one line runs
// today, just side by side.
//
//   track 1 → activeSessions/{lineId}            (unchanged id, so every
//                                                 existing reader still finds it)
//   track n → activeSessions/{lineId}__t{n}      (n ≥ 2)
//
// productionRecords keep the REAL lineId (reports group by line); a record
// of track n ≥ 2 carries trackIndex: n and its deterministic id ends in
// `t{n}` (utils/productionDraft productionRecordId), so two parts saved for
// the same hour never overwrite or de-duplicate each other. Track 1 records
// are written exactly as before (no trackIndex field, same id).
//
// Every other plant / workshop keeps one part per line — nothing here runs
// for them.

const normalize = (v: unknown) => String(v ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');

// Lines that may run several parts at once: Bawal 1 → Welding only.
export function isMultiPartWeldingLine(src: { plant?: string | null; workshop?: string | null } | null | undefined): boolean {
  return normalize(src?.plant) === 'bawal1' && normalize(src?.workshop).includes('welding');
}

const TRACK_SEP = '__t';

// activeSessions doc id of a line's track (1-based).
export function trackSessionDocId(lineId: string, track: number): string {
  return track > 1 ? `${lineId}${TRACK_SEP}${track}` : lineId;
}

// The track a stored session / record belongs to: its trackIndex field,
// else 1 (every session and record written before multi-part existed).
export function trackOf(data: { trackIndex?: unknown } | null | undefined): number {
  const t = data?.trackIndex;
  return typeof t === 'number' && Number.isInteger(t) && t >= 1 ? t : 1;
}

// Fields stamped on a session / record of `track` — none for track 1, so
// single-part sessions and records stay byte-for-byte what they were.
export function trackFields(track: number): { trackIndex?: number } {
  return track > 1 ? { trackIndex: track } : {};
}
