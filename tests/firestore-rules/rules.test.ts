// tests/firestore-rules/rules.test.ts
//
// Checks firestore.rules against the local Firestore emulator. Never touches
// the real project: the `demo-` project id makes the emulator refuse any
// connection to production.
//
//   npm run test:rules
//
// Needs the Firebase CLI on PATH and Java 21+ (the emulator refuses older JDKs).
// The npm script starts the emulator, runs this file, and shuts it down.

import { initializeApp, deleteApp } from 'firebase/app';
import {
  getFirestore, connectFirestoreEmulator, doc, setDoc, getDoc, updateDoc, deleteDoc,
  serverTimestamp, terminate, Firestore,
} from 'firebase/firestore';

const PROJECT = process.env.GCLOUD_PROJECT ?? 'demo-technico-rules';
const [HOST, PORT] = (process.env.FIRESTORE_EMULATOR_HOST ?? '127.0.0.1:8080').split(':');
const REST = `http://${HOST}:${PORT}/v1/projects/${PROJECT}/databases/(default)/documents`;

if (!PROJECT.startsWith('demo-')) {
  console.error(`Refusing to run against non-demo project ${PROJECT}`);
  process.exit(1);
}

// Seed with rules bypassed ("Bearer owner" is the emulator's admin token).
async function seed(path: string, fields: Record<string, string | boolean>) {
  const body = {
    fields: Object.fromEntries(
      Object.entries(fields).map(([k, v]) => [k, typeof v === 'boolean' ? { booleanValue: v } : { stringValue: v }]),
    ),
  };
  const r = await fetch(`${REST}/${path}`, {
    method: 'PATCH',
    headers: { Authorization: 'Bearer owner', 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!r.ok) throw new Error(`seed ${path}: ${r.status} ${await r.text()}`);
}

async function wipe() {
  const r = await fetch(`http://${HOST}:${PORT}/emulator/v1/projects/${PROJECT}/databases/(default)/documents`, { method: 'DELETE' });
  if (!r.ok) throw new Error(`wipe: ${r.status}`);
}

interface Client { db: Firestore; close: () => Promise<void> }
let appSeq = 0;
function client(uid: string | null): Client {
  const app = initializeApp({ projectId: PROJECT, apiKey: 'fake' }, `rules-${appSeq++}`);
  const db = getFirestore(app);
  connectFirestoreEmulator(db, HOST, Number(PORT), uid ? { mockUserToken: { user_id: uid, sub: uid } as any } : undefined);
  return { db, close: async () => { await terminate(db); await deleteApp(app); } };
}

let pass = 0;
let fail = 0;
async function expect(label: string, shouldAllow: boolean, fn: () => Promise<unknown>) {
  let allowed = true;
  try {
    await fn();
  } catch (e: any) {
    allowed = false;
    if (e?.code !== 'permission-denied') console.log(`      unexpected error: ${e?.code ?? e}`);
  }
  const ok = allowed === shouldAllow;
  if (ok) pass++; else fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${shouldAllow ? 'allow' : 'deny '}  ${label}${ok ? '' : `  (was ${allowed ? 'allowed' : 'denied'})`}`);
}

const PLANT = 'Bawal 1';
const ID = `${PLANT}|plating|2026-12-05|A`;
const rec = (uid: string, extra: Record<string, unknown> = {}) => ({
  plant: PLANT, process: 'plating', productionDate: '2026-12-05', shift: 'A',
  items: { 'HDF0096-TW': 3 }, total: 3, updatedBy: uid, updatedAt: serverTimestamp(), ...extra,
});
const patch = (uid: string, extra: Record<string, unknown> = {}) => ({ updatedBy: uid, updatedAt: serverTimestamp(), ...extra });

async function main() {
  await wipe();
  await seed('users/admin1', { role: 'admin', name: 'Admin' });
  await seed('users/sup1', { role: 'supervisor', plant: PLANT, name: 'Sup' });
  await seed('users/sup2', { role: 'supervisor', plant: PLANT, name: 'Sup 2' });
  await seed('users/gone1', { role: 'supervisor', active: false });
  await seed('users/goneAdmin', { role: 'admin', active: false });
  await seed('childParts/HDF0096-TW', { partNo: 'HDF0096-TW' });

  const anon = client(null);
  const admin = client('admin1');
  const sup = client('sup1');
  const noProfile = client('newbie'); // no users doc: the app treats this as a supervisor
  const gone = client('gone1');
  const goneAdmin = client('goneAdmin');
  const all = [anon, admin, sup, noProfile, gone, goneAdmin];

  const rej = (c: Client, id = ID) => doc(c.db, 'childRejections', id);
  console.log('— childRejections');
  await expect('supervisor creates', true, () => setDoc(rej(sup), rec('sup1'), { merge: true }));
  await expect('supervisor sets one item (merge)', true, () => setDoc(rej(sup), patch('sup1', { items: { 'HDM0096-TW': 2 }, total: 5 }), { merge: true }));
  await expect('user with no profile doc (= supervisor) updates', true, () => setDoc(rej(noProfile), patch('newbie', { items: { 'HDM0096-TW': 1 }, total: 4 }), { merge: true }));
  await expect('supervisor reads', true, () => getDoc(rej(sup)));
  await expect('admin reads', true, () => getDoc(rej(admin)));
  await expect('admin creates', false, () => setDoc(rej(admin, `${PLANT}|plating|2026-12-06|A`), rec('admin1', { productionDate: '2026-12-06' })));
  await expect('admin updates', false, () => setDoc(rej(admin), patch('admin1', { items: { 'HDF0096-TW': 9 }, total: 9 }), { merge: true }));
  await expect('supervisor deletes', false, () => deleteDoc(rej(sup)));
  await expect('admin deletes', false, () => deleteDoc(rej(admin)));
  await expect('deactivated supervisor reads', false, () => getDoc(rej(gone)));
  await expect('deactivated supervisor writes', false, () => setDoc(rej(gone), patch('gone1', { items: { X: 1 }, total: 1 }), { merge: true }));
  await expect('signed-out reads', false, () => getDoc(rej(anon)));
  await expect('supervisor spoofs updatedBy', false, () => setDoc(rej(sup), patch('someoneElse'), { merge: true }));
  await expect('doc id does not match fields', false, () => setDoc(rej(sup, `${PLANT}|welding|2026-12-05|A`), rec('sup1')));
  await expect('unknown process', false, () => setDoc(rej(sup, `${PLANT}|painting|2026-12-05|A`), rec('sup1', { process: 'painting' })));
  await expect('unknown field', false, () => setDoc(rej(sup), patch('sup1', { note: 'x' }), { merge: true }));
  await expect('negative total', false, () => setDoc(rej(sup), patch('sup1', { total: -1 }), { merge: true }));
  await expect('client-chosen updatedAt', false, () => setDoc(rej(sup), { updatedBy: 'sup1', updatedAt: new Date(0) }, { merge: true }));

  const part = (c: Client) => doc(c.db, 'childParts', 'HDF0096-TW');
  console.log('— childParts');
  await expect('supervisor reads', true, () => getDoc(part(sup)));
  await expect('admin reads', true, () => getDoc(part(admin)));
  await expect('signed-out reads', false, () => getDoc(part(anon)));
  await expect('supervisor writes', false, () => setDoc(part(sup), { active: false }, { merge: true }));
  await expect('admin writes', true, () => setDoc(part(admin), { active: true }, { merge: true }));
  await expect('deactivated admin writes', false, () => setDoc(part(goneAdmin), { active: false }, { merge: true }));

  const user = (c: Client, uid: string) => doc(c.db, 'users', uid);
  console.log('— users');
  await expect('supervisor reads own profile', true, () => getDoc(user(sup, 'sup1')));
  await expect('supervisor reads a teammate (My Team)', true, () => getDoc(user(sup, 'sup2')));
  await expect('signed-out reads a profile', false, () => getDoc(user(anon, 'sup1')));
  await expect('supervisor changes own role to admin', false, () => updateDoc(user(sup, 'sup1'), { role: 'admin' }));
  await expect('supervisor edits own name', false, () => updateDoc(user(sup, 'sup1'), { name: 'Me' }));
  await expect('supervisor edits a teammate', false, () => updateDoc(user(sup, 'sup2'), { active: false }));
  await expect('user with no profile creates one as admin', false, () => setDoc(user(noProfile, 'newbie'), { role: 'admin' }));
  await expect('admin edits a user (Edit Incharge)', true, () => updateDoc(user(admin, 'sup2'), { name: 'Renamed', plant: 'Bawal 2', active: true }));
  await expect('admin creates a user (Register Incharge)', true, () => setDoc(user(admin, 'sup3'), { role: 'supervisor', active: true, plant: PLANT }));
  await expect('deactivated admin edits a user', false, () => updateDoc(user(goneAdmin, 'sup2'), { name: 'x' }));
  await expect('supervisor deletes a user', false, () => deleteDoc(user(sup, 'sup2')));

  console.log('— other collections (unchanged: any signed-in user)');
  await expect('supervisor writes productionRecords', true, () => setDoc(doc(sup.db, 'productionRecords', 'x'), { a: 1 }));
  await expect('admin reads rejectionRecords', true, () => getDoc(doc(admin.db, 'rejectionRecords', 'x')));
  await expect('deactivated user writes productionRecords (as today)', true, () => setDoc(doc(gone.db, 'productionRecords', 'y'), { a: 1 }));
  await expect('supervisor writes a nested subcollection', true, () => setDoc(doc(sup.db, 'activeSessions', 'L1', 'events', 'e1'), { a: 1 }));
  await expect('signed-out reads productionRecords', false, () => getDoc(doc(anon.db, 'productionRecords', 'x')));

  console.log(`\n${pass} passed, ${fail} failed`);
  for (const c of all) await c.close();
  process.exit(fail ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
