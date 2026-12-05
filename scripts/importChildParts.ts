// scripts/importChildParts.ts
//
// Imports the child-part master list from "Rejection Sheet.xlsx" into
//   childParts/{partNo}          one doc per unique child part
//   childPartLayouts/default     the sheet's row layout (for the Excel export)
//
// Source sheets (identical part lists): "Plating Rejection",
// "Stamping Rejection (2)", "welding  Rejection (3)". Rows start at row 4:
//   A = S.No / section title, B = Model, C = Category, D = Assy part code,
//   E = Child part no, F = Part name
// Model / Category / Assy code are MERGED cells, so they are blank on
// continuation rows and are filled down. Section title rows ("Hood Hinge
// Plating  Childe Parts Rejection") and repeated "Models" header rows split
// the sheet into sections; fill-down resets at each header.
//
// Known mistakes in the sheet are fixed by CORRECTIONS below, never by editing
// the xlsx, so a fresh copy of the sheet imports the same way.
//
// USAGE
//   npx tsx scripts/importChildParts.ts --plant "Bawal 1"                 dry run (default)
//   npx tsx scripts/importChildParts.ts --plant "Bawal 1" --json out.json dry run + dump docs
//   npx tsx scripts/importChildParts.ts --plant "Bawal 1" --file "<path>" custom xlsx path
//   npx tsx scripts/importChildParts.ts --plant "Bawal 1" --commit        write to Firestore
//
// `plant` is the same string users carry on users/{uid}.plant (see
// src/constants/lineOptions.ts PLANTS) — there is no separate plantId.
//
// The dry run never loads firebase-admin and never touches Firestore.
// Credentials for --commit: GOOGLE_APPLICATION_CREDENTIALS, then
// FIREBASE_SERVICE_ACCOUNT_PATH, then scripts/serviceAccountKey.json, then
// applicationDefault() — same order as seedHHProduction.ts.

import * as fs from 'fs';
import * as path from 'path';
import * as XLSX from 'xlsx';

export type ChildProcess = 'plating' | 'stamping' | 'welding';

export const SHEETS: { name: string; process: ChildProcess }[] = [
  { name: 'Plating Rejection', process: 'plating' },
  { name: 'Stamping Rejection (2)', process: 'stamping' },
  { name: 'welding  Rejection (3)', process: 'welding' },
];

const FIRST_DATA_ROW = 4; // 1-based
const COL = { sNo: 0, model: 1, category: 2, assy: 3, partNo: 4, name: 5 }; // 0-based (A..F)

// ── Corrections to the source sheet ──────────────────────────────────────────
// Row fixes are applied to the same row in all three sheets. Each one states
// what it expects to find, and the import stops if the sheet no longer matches
// (the sheet was edited and the fix may now hit the wrong row).
const ROW_CORRECTIONS: {
  row: number;
  expect: { partNo: string; partName: string };
  set: { partNo?: string; partName?: string };
  why: string;
}[] = [
  {
    row: 193,
    expect: { partNo: 'HHA0372-TW', partName: 'BKT. HOOD HINGE- LH' },
    set: { partNo: 'HHB0372-TW' },
    why: 'bracket was keyed with the arm number (cf. HHA0371-TY / HHB0371-TY on rows 190-191)',
  },
];

// One name per part number wherever it appears in the sheet.
const CANONICAL_NAMES: Record<string, { name: string; why: string }> = {
  'HHB0270-TW': {
    name: 'BRACKET (HOOD) (YHB)',
    why: 'row 89 (under arm HHA0321-TW) calls it "BKT HOOD RH"; same part, one name',
  },
};

export interface ChildPartDoc {
  partNo: string;
  partName: string;
  assyPartCodes: string[];
  models: string[];
  sections: string[]; // product family from the sheet's section title row
  category: string;
  processes: ChildProcess[];
  plant: string;
  active: boolean;
  sortOrder: number; // first-seen row order, so screens match the sheet
}

// One entry per sheet row from row 4 down, so the export can rebuild the sheet.
export type LayoutRow =
  | { kind: 'title'; text: string }
  | { kind: 'header' }
  | { kind: 'blank' }
  | {
      kind: 'part';
      sNo: string;
      section: string;
      model: string;      // filled down
      category: string;   // filled down
      assy: string;       // filled down, as written ("A , B" kept as one cell)
      partNo: string;     // after corrections
      partName: string;   // canonical name
      modelStart: boolean;    // true where the sheet's merged Model cell starts
      categoryStart: boolean;
      assyStart: boolean;
      first: boolean;     // first row for this partNo: the only row that carries qty
    };

export interface ChildPartLayoutDoc {
  plant: string;
  sourceFile: string;
  sourceSheets: string[];
  firstDataRow: number;
  rowCount: number;
  partRowCount: number;
  uniquePartCount: number;
  rows: LayoutRow[];
}

interface PartRow {
  sheet: string;
  process: ChildProcess;
  row: number;
  sNo: string;
  sectionTitle: string;
  model: string;
  category: string;
  assy: string;
  partNo: string;
  partName: string;
  modelStart: boolean;
  categoryStart: boolean;
  assyStart: boolean;
}

type SheetRow = { row: number } & ({ kind: 'title'; text: string } | { kind: 'header' } | { kind: 'blank' } | ({ kind: 'part' } & PartRow));

interface AppliedCorrection {
  sheet: string;
  row: number;
  from: string;
  to: string;
  why: string;
}

const clean = (v: unknown) => String(v ?? '').replace(/\s+/g, ' ').trim();

function parseArgs(argv: string[]) {
  const get = (flag: string) => {
    const i = argv.indexOf(flag);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  return {
    commit: argv.includes('--commit'),
    file: get('--file') ?? path.resolve(__dirname, '..', '..', 'Rejection Sheet.xlsx'),
    plant: get('--plant'),
    json: get('--json'),
  };
}

// "Hood Hinge Plating  Childe Parts Rejection" -> "Hood Hinge"
function sectionName(title: string): string {
  return title
    .replace(/childe? parts rejection/i, '')
    .replace(/\b(plating|stamping|welding)\b/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
}

// "H5D0227-S , H6D0228-S" -> ["H5D0227-S", "H6D0228-S"]
const splitCodes = (v: string) => v.split(',').map((x) => x.trim()).filter(Boolean);

const uniq = (xs: string[]) => Array.from(new Set(xs.filter(Boolean)));

export function readSheet(wb: XLSX.WorkBook, name: string, process: ChildProcess) {
  const ws = wb.Sheets[name];
  if (!ws) throw new Error(`Sheet not found: ${JSON.stringify(name)} (have: ${wb.SheetNames.join(', ')})`);
  const grid = XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, defval: '', raw: false, blankrows: true });
  const out: SheetRow[] = [];
  const applied: AppliedCorrection[] = [];
  let sectionTitle = sectionName(clean(grid[0]?.[0]));
  let model = '';
  let category = '';
  let assy = '';
  for (let i = FIRST_DATA_ROW - 1; i < grid.length; i++) {
    const row = i + 1;
    const r = grid[i] ?? [];
    const [s, m, c, a, p, n] = [r[COL.sNo], r[COL.model], r[COL.category], r[COL.assy], r[COL.partNo], r[COL.name]].map(clean);
    if (/childe? parts rejection/i.test(s)) {
      sectionTitle = sectionName(s);
      out.push({ row, kind: 'title', text: s });
      continue;
    }
    if (/^models?$/i.test(m) || /^parts? no$/i.test(p)) {
      model = category = assy = '';
      out.push({ row, kind: 'header' });
      continue;
    }
    if (m) model = m;
    if (c) category = c;
    if (a) assy = a;
    if (!p) {
      if (!m && !c && !a && !n) out.push({ row, kind: 'blank' });
      else throw new Error(`${name} row ${row}: has data but no part number: ${JSON.stringify([m, c, a, n])}`);
      continue;
    }
    let partNo = p;
    let partName = n;
    for (const fix of ROW_CORRECTIONS.filter((f) => f.row === row)) {
      if (p !== fix.expect.partNo || n !== fix.expect.partName) {
        throw new Error(
          `${name} row ${row}: correction expects ${JSON.stringify(fix.expect)} but found ${JSON.stringify({ partNo: p, partName: n })}. ` +
            'The sheet changed — review ROW_CORRECTIONS.',
        );
      }
      if (fix.set.partNo) {
        applied.push({ sheet: name, row, from: `partNo ${p}`, to: fix.set.partNo, why: fix.why });
        partNo = fix.set.partNo;
      }
      if (fix.set.partName) {
        applied.push({ sheet: name, row, from: `partName ${JSON.stringify(n)}`, to: JSON.stringify(fix.set.partName), why: fix.why });
        partName = fix.set.partName;
      }
    }
    out.push({
      row, kind: 'part', sheet: name, process, sNo: s, sectionTitle, model, category, assy, partNo, partName,
      modelStart: !!m, categoryStart: !!c, assyStart: !!a,
    });
  }
  return { out, applied };
}

export function buildDocs(rows: PartRow[], plant: string) {
  const byPart = new Map<string, PartRow[]>();
  for (const r of rows) {
    const list = byPart.get(r.partNo) ?? [];
    list.push(r);
    byPart.set(r.partNo, list);
  }
  const docs: ChildPartDoc[] = [];
  const conflicts: string[] = [];
  const renamed: string[] = [];
  let order = 0;
  for (const [partNo, list] of byPart) {
    const names = uniq(list.map((r) => r.partName));
    const cats = uniq(list.map((r) => r.category));
    const canon = CANONICAL_NAMES[partNo];
    if (canon) {
      // Sheets are identical, so report rows from the first sheet only.
      const changed = list.filter((r) => r.partName !== canon.name && r.process === SHEETS[0].process);
      if (changed.length) {
        renamed.push(`${partNo}: ${changed.map((r) => `row ${r.row} ${JSON.stringify(r.partName)}`).join(', ')} → ${JSON.stringify(canon.name)} (${canon.why})`);
      }
    } else if (names.length > 1) {
      conflicts.push(`${partNo}: ${names.map((x) => JSON.stringify(x)).join(' | ')} (rows ${list.map((r) => r.row).join(', ')})`);
    }
    if (cats.length > 1) conflicts.push(`${partNo}: ${cats.length} categories → ${cats.join(' | ')}`);
    docs.push({
      partNo,
      partName: canon?.name ?? names[0] ?? '',
      assyPartCodes: uniq(list.flatMap((r) => splitCodes(r.assy))),
      models: uniq(list.map((r) => r.model)),
      sections: uniq(list.map((r) => r.sectionTitle)),
      category: cats[0] ?? '',
      processes: SHEETS.map((s) => s.process).filter((p) => list.some((r) => r.process === p)),
      plant,
      active: true,
      sortOrder: order++,
    });
  }
  const unusedCanon = Object.keys(CANONICAL_NAMES).filter((p) => !byPart.has(p));
  return { docs, conflicts, renamed, unusedCanon };
}

export function buildLayout(sheetRows: SheetRow[], docs: ChildPartDoc[], plant: string, sourceFile: string): ChildPartLayoutDoc {
  const nameOf = new Map(docs.map((d) => [d.partNo, d.partName]));
  const seen = new Set<string>();
  const rows: LayoutRow[] = sheetRows.map((r): LayoutRow => {
    if (r.kind !== 'part') return r.kind === 'title' ? { kind: 'title', text: r.text } : { kind: r.kind };
    const first = !seen.has(r.partNo);
    seen.add(r.partNo);
    return {
      kind: 'part', sNo: r.sNo, section: r.sectionTitle, model: r.model, category: r.category, assy: r.assy,
      partNo: r.partNo, partName: nameOf.get(r.partNo) ?? r.partName,
      modelStart: r.modelStart, categoryStart: r.categoryStart, assyStart: r.assyStart, first,
    };
  });
  return {
    plant,
    sourceFile: path.basename(sourceFile),
    sourceSheets: SHEETS.map((s) => s.name),
    firstDataRow: FIRST_DATA_ROW,
    rowCount: rows.length,
    partRowCount: rows.filter((r) => r.kind === 'part').length,
    uniquePartCount: seen.size,
    rows,
  };
}

// Firestore doc-id + field-path safety (items.<partNo> must be a plain segment).
export function invalidPartNo(p: string): string | null {
  if (p.includes('/')) return 'contains "/"';
  if (p === '.' || p === '..' || /^__.*__$/.test(p)) return 'reserved id';
  if (!/^[A-Za-z0-9_-]+$/.test(p)) return 'not a plain field-path segment';
  return null;
}

async function commit(docs: ChildPartDoc[], layout: ChildPartLayoutDoc) {
  const { initializeApp, applicationDefault, cert, getApps } = await import('firebase-admin/app');
  const { getFirestore, FieldValue } = await import('firebase-admin/firestore');
  const candidates = [
    process.env.GOOGLE_APPLICATION_CREDENTIALS,
    process.env.FIREBASE_SERVICE_ACCOUNT_PATH,
    path.resolve(__dirname, 'serviceAccountKey.json'),
  ].filter((p): p is string => !!p && fs.existsSync(p));
  const credential = candidates[0] ? cert(JSON.parse(fs.readFileSync(candidates[0], 'utf8'))) : applicationDefault();
  if (!getApps().length) initializeApp({ credential });
  const db = getFirestore();
  // merge:true keeps fields edited in the app (e.g. active=false); the sheet's
  // fields, arrays included, overwrite what was there.
  const BATCH = 400;
  for (let i = 0; i < docs.length; i += BATCH) {
    const batch = db.batch();
    for (const d of docs.slice(i, i + BATCH)) {
      batch.set(db.collection('childParts').doc(d.partNo), { ...d, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
    }
    await batch.commit();
    console.log(`  childParts committed ${Math.min(i + BATCH, docs.length)}/${docs.length}`);
  }
  // The layout is replaced whole: it must match the sheet exactly.
  await db.collection('childPartLayouts').doc('default').set({ ...layout, updatedAt: FieldValue.serverTimestamp() });
  console.log(`  childPartLayouts/default written (${layout.rowCount} rows)`);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!fs.existsSync(args.file)) throw new Error(`File not found: ${args.file}`);
  if (!args.plant) throw new Error('--plant "<plant>" is required (e.g. --plant "Bawal 1")');
  const plant = args.plant;

  const wb = XLSX.readFile(args.file);
  const perSheet = SHEETS.map((s) => ({ ...s, ...readSheet(wb, s.name, s.process) }));
  const sig = (rows: SheetRow[]) =>
    rows.map((r) => (r.kind === 'part' ? [r.row, r.sNo, r.model, r.category, r.assy, r.partNo, r.partName].join('|') : `${r.row}|${r.kind}`)).join('\n');
  const identical = perSheet.every((s) => sig(s.out) === sig(perSheet[0].out));
  const partRows = perSheet.flatMap((s) => s.out.filter((r): r is Extract<SheetRow, { kind: 'part' }> => r.kind === 'part'));
  const { docs, conflicts, renamed, unusedCanon } = buildDocs(partRows, plant);
  const layout = buildLayout(perSheet[0].out, docs, plant, args.file);
  const bad = docs.map((d) => [d.partNo, invalidPartNo(d.partNo)] as const).filter(([, why]) => why);
  const missingRowFixes = ROW_CORRECTIONS.filter((f) => perSheet.some((s) => !s.applied.some((a) => a.row === f.row)));

  console.log(`\n${args.commit ? 'COMMIT' : 'DRY RUN'} — ${args.file}  (plant: ${JSON.stringify(plant)})`);
  for (const s of perSheet) {
    const parts = s.out.filter((r) => r.kind === 'part') as PartRow[];
    console.log(`  ${s.process.padEnd(9)} "${s.name}": ${s.out.length} rows (${parts.length} part rows), ${new Set(parts.map((x) => x.partNo)).size} unique`);
  }
  console.log(`  sheets identical after fill-down + corrections: ${identical ? 'yes' : 'NO'}`);
  console.log(`\n  corrections applied:`);
  for (const f of ROW_CORRECTIONS) {
    const hits = perSheet.flatMap((s) => s.applied.filter((a) => a.row === f.row));
    const sheets = hits.map((h) => h.sheet.split(' ')[0]).join(', ');
    hits.slice(0, 1).forEach((h) => console.log(`    row ${h.row}: ${h.from} → ${h.to}  [${sheets}]  — ${h.why}`));
  }
  renamed.forEach((r) => console.log(`    name: ${r}`));
  if (missingRowFixes.length) console.log(`    NOT APPLIED (row fix found nothing): ${missingRowFixes.map((f) => f.row).join(', ')}`);
  if (unusedCanon.length) console.log(`    NOT APPLIED (canonical name, part not in sheet): ${unusedCanon.join(', ')}`);

  console.log(`\n  unique child parts: ${docs.length}`);
  console.log(`  layout: ${layout.rowCount} rows (${layout.partRowCount} part rows, ${layout.partRowCount - layout.uniquePartCount} repeat rows without qty)`);
  console.log(`  parts in >1 model: ${docs.filter((d) => d.models.length > 1).length}   parts with >1 assy code: ${docs.filter((d) => d.assyPartCodes.length > 1).length}`);
  const secs = uniq(partRows.map((r) => r.sectionTitle));
  console.log(`  sections (${secs.length}): ${secs.map((t) => `${t}=${docs.filter((d) => d.sections[0] === t).length}`).join(' · ')}`);
  const blank = docs.filter((d) => !d.models.length).reduce<Record<string, number>>((a, d) => ((a[d.sections[0]] = (a[d.sections[0]] ?? 0) + 1), a), {});
  console.log(`  parts with no model (grouped by section on screen): ${Object.entries(blank).map(([k, v]) => `${k}=${v}`).join(', ') || 'none'}`);
  console.log(`\n  duplicate part numbers with different names, after corrections (${conflicts.length}):`);
  conflicts.forEach((c) => console.log(`    ${c}`));
  if (!conflicts.length) console.log('    none');
  console.log(`  unsafe part numbers (${bad.length}): ${bad.map(([p, why]) => `${JSON.stringify(p)} ${why}`).join('; ') || 'none'}`);
  console.log(`\n  sample docs:`);
  for (const p of ['HHB0372-TW', 'HHB0270-TW', 'HAN0396-TW']) {
    const d = docs.find((x) => x.partNo === p);
    if (d) console.log('    ' + JSON.stringify(d));
  }
  console.log(`  layout doc: ~${Math.round(Buffer.byteLength(JSON.stringify(layout)) / 1024)} KB (limit 1024 KB)`);
  if (args.json) {
    fs.writeFileSync(args.json, JSON.stringify({ childParts: docs, childPartLayouts_default: layout }, null, 2));
    console.log(`  wrote ${docs.length} docs + layout → ${args.json}`);
  }

  const blockers = [
    !identical && 'the three sheets differ',
    conflicts.length && 'unresolved name/category conflicts (add to CANONICAL_NAMES)',
    bad.length && 'unsafe part numbers',
    missingRowFixes.length && 'row corrections that did not apply',
  ].filter(Boolean);
  if (!args.commit) {
    console.log(`\nDry run only — nothing written.${blockers.length ? ` Commit would be refused: ${blockers.join('; ')}.` : ''}\n`);
    return;
  }
  if (blockers.length) throw new Error(`Refusing to commit: ${blockers.join('; ')}.`);
  await commit(docs, layout);
  console.log('Done.');
}

// Run only from the command line, so tests can import the parser.
if (require.main === module) {
  main().catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
}
