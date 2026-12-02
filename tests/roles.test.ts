// Staff roles, enforced on the server whatever the app shows.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { make, PW, DAY0 } from './helpers.ts';
import { Db, MIGRATIONS } from '../server/db.ts';
import { can, LEAD_KINDS } from '../shared/roles.ts';

async function team() {
  const m = await make();
  const a = await m.admin();
  const lead = await m.organizer(a, 'lead@example.com', 'Lea Lead', 'facilitator');
  const other = await m.organizer(a, 'other@example.com', 'Ola Other', 'facilitator');
  const mgr = await m.organizer(a, 'mgr@example.com', 'Mara Manager', 'manager');
  const door = await m.organizer(a, 'door@example.com', 'Dora Door', 'checkin');
  const w = await m.workshop(lead);
  const u = await m.user('ana@example.com');
  const anaId = (await u.get('/api/me/snapshot')).json.me.id;
  return { ...m, a, lead, other, mgr, door, w, u, anaId };
}
const body = (constellatorId: string) => ({ title: 'X', city: 'Beograd', venue: 'Sala', date: DAY0, start: '10:00', end: '18:00', constellatorId });

test('roles: the permission table', () => {
  assert.ok(can('manager', 'session.all') && !can('facilitator', 'session.all'));
  assert.ok(can('organizer', 'session.create') && !can('organizer', 'session.lead'));
  assert.ok(can('checkin', 'door') && !can('checkin', 'session.create') && !can('checkin', 'session.edit'));
  assert.ok(!can('participant', 'door') && !can(null, 'door'));
  assert.deepEqual(LEAD_KINDS, ['manager', 'facilitator']);
});

test('roles: a check-in operator works the door of assigned sessions but cannot publish, edit, cancel or change codes', async () => {
  const { door, lead, w, clock, anaId } = await team();
  assert.equal((await door.post('/api/org/workshops', body(lead.licenseId))).json.code, 'forbidden_role');
  assert.equal((await door.post(`/api/org/workshops/${w}/codes`, { renew: true, exit: false })).json.code, 'forbidden_role');
  assert.equal((await door.post(`/api/org/workshops/${w}/cancel`)).json.code, 'forbidden_role');
  // Not assigned yet: the session is not theirs.
  clock.now += 3 * 3600_000;
  const before = await door.sync([door.event({ type: 'org_in', workshopId: w, personId: anaId })]);
  assert.equal(before.json.results[0].status, 'rejected');
  assert.ok(!(await door.get('/api/org/snapshot')).json.workshops.some((x: any) => x.id === w));
  // The lead puts them on the team: now the door works.
  const ws = (await lead.get('/api/org/snapshot')).json.workshops.find((x: any) => x.id === w);
  assert.equal((await lead.patch(`/api/org/workshops/${w}`, { title: ws.title, city: ws.city, venue: ws.venue, address: '', note: '', date: DAY0, start: '09:00', end: '21:00', constellatorId: lead.licenseId, staff: [door.licenseId] })).status, 200);
  const after = await door.sync([door.event({ type: 'org_in', workshopId: w, personId: anaId })]);
  assert.equal(after.json.results[0].status, 'accepted');
  assert.equal((await door.get('/api/org/snapshot')).json.kind, 'checkin');
});

test('roles: a manager runs every session; a facilitator only their own', async () => {
  const { mgr, other, w } = await team();
  assert.ok((await mgr.get('/api/org/snapshot')).json.workshops.some((x: any) => x.id === w));
  assert.equal((await mgr.post(`/api/org/workshops/${w}/codes`, { renew: true, exit: false })).status, 200);
  assert.ok(!(await other.get('/api/org/snapshot')).json.workshops.some((x: any) => x.id === w));
  assert.equal((await other.post(`/api/org/workshops/${w}/codes`, { renew: true, exit: false })).status, 404);
});

test('roles: only people who may lead can be named as the lead', async () => {
  const { lead, door, mgr } = await team();
  assert.equal((await lead.post('/api/org/workshops', body(door.licenseId))).json.code, 'bad_lead');
  assert.equal((await lead.post('/api/org/workshops', body(mgr.licenseId))).status, 200);
  const leads = (await lead.get('/api/org/snapshot')).json.constellators.map((x: any) => x.name);
  assert.ok(leads.includes('Mara Manager') && leads.includes('Lea Lead') && !leads.includes('Dora Door'));
});

test('roles: old role names still work in the API and old databases are converted', async () => {
  const { a } = await team();
  const r = await a.post('/api/admin/licenses', { email: 'old@example.com', name: 'Stari Naziv', kind: 'konstelator' });
  assert.equal(r.status, 200);
  assert.equal((await a.get('/api/admin/licenses')).json.find((l: any) => l.email === 'old@example.com').kind, 'facilitator');
  assert.equal((await a.post('/api/admin/licenses', { email: 'x@example.com', name: 'X', kind: 'boss' })).status, 400);
  const dir = mkdtempSync(join(tmpdir(), 'roles-mig-'));
  try {
    const raw = new DatabaseSync(join(dir, 'v2.db'));
    raw.exec(MIGRATIONS[0] as string); raw.exec(MIGRATIONS[1] as string); raw.exec('PRAGMA user_version = 2');
    raw.exec(`INSERT INTO licenses (id, email, name, kind, granted_at) VALUES ('k', 'k@example.com', 'K', 'konstelator', 1), ('o', 'o@example.com', 'O', 'organizator', 1);
      INSERT INTO workshops (id, title, city, venue, starts_at, ends_at, constellator_id, created_at) VALUES ('w', 'T', 'C', 'V', 1, 2, 'k', 1);
      INSERT INTO workshop_staff VALUES ('w', 'o');`);
    raw.close();
    const db = new Db(join(dir, 'v2.db'));
    assert.deepEqual(db.all('SELECT id, kind FROM licenses ORDER BY id').map((x) => `${x.id}:${x.kind}`), ['k:facilitator', 'o:organizer']);
    assert.equal(db.get('SELECT constellator_id FROM workshops')!.constellator_id, 'k', 'references survive the rebuild');
    assert.equal(db.all('PRAGMA foreign_key_check').length, 0);
    assert.equal(db.get('PRAGMA foreign_keys')!.foreign_keys, 1, 'foreign keys are back on');
    db.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
  assert.ok(PW);
});
