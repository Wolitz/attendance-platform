// Phase 2: rotating codes, required admin two-step sign-in, the schema upgrade, the all-day demo.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { at, make, PW } from './helpers.ts';
import { rotatingAt } from '../server/domain/workshops.ts';
import { ROTATE_STEP, rotatingCode, stepAt } from '../shared/code.ts';
import { Db, MIGRATIONS } from '../server/db.ts';
import { hashPassword, fromBase32, totpAt } from '../server/lib/crypto.ts';
import { DEMO_DAYS, seedDemo } from '../server/domain/demo.ts';
import { addDays, HOUR, localDate, MIN, zonedToUtc } from '../shared/time.ts';

async function rotating() {
  const m = await make();
  const a = await m.admin();
  const o = await m.organizer(a, 'milan@example.com');
  const r = await o.post('/api/org/workshops', { title: 'Vikend', city: 'Beograd', venue: 'Sala', date: '2026-11-28', start: '09:00', end: '21:00', constellatorId: o.licenseId, rotate: true });
  assert.equal(r.status, 200);
  const w = r.json.ids[0] as string;
  const key = (await o.get('/api/org/snapshot')).json.workshops.find((x: any) => x.id === w).rotateKey as string;
  const u = await m.user('ana@example.com');
  return { ...m, a, o, w, key, u, codeAt: (t: number) => rotatingAt(key, stepAt(t)) };
}
const status = async (u: any, e: unknown) => (await u.sync([e])).json.results[0];

test('rotating code: phone and server compute the same digits', async () => {
  const key = randomBytes(20).toString('base64');
  for (const step of [0, 1, 59_000_000, 59_123_456]) assert.equal(await rotatingCode(key, step), rotatingAt(key, step));
  assert.notEqual(rotatingAt(key, 100), rotatingAt(key, 101));
});

test('rotating code: the current code works, a code from two minutes ago does not, the fixed code does not', async () => {
  const { clock, u, w, codeAt, c, user } = await rotating();
  clock.now = at('10:00');
  const fixed = c.vault.open('workshop_codes.code', c.db.get(`SELECT code_enc FROM workshop_codes WHERE workshop_id = ? AND kind = 'entry'`, w)!.code_enc)!;
  const x = await user('x@example.com');
  assert.equal((await status(x, x.event({ type: 'checkin', workshopId: w, code: fixed }))).status, 'rejected', 'the fixed code is not accepted while the code rotates');
  const old = codeAt(clock.now - 2 * MIN);
  const r = await status(u, u.event({ type: 'checkin', workshopId: w, code: old }));
  assert.equal(r.status, 'rejected');
  assert.match(r.message, /istekla/);
  assert.equal((await status(u, u.event({ type: 'checkin', workshopId: w, code: codeAt(clock.now - 50_000) }))).status, 'accepted', 'a code seen a little earlier still counts');
});

test('rotating code offline: checked against the moment of the tap when the phone syncs hours later', async () => {
  const { clock, u, w, codeAt } = await rotating();
  const tap = at('09:20');
  clock.now = at('15:00');
  assert.equal((await status(u, u.event({ type: 'checkin', workshopId: w, code: codeAt(tap) }, { when: tap }))).status, 'accepted');
  const out = at('14:10');
  assert.equal((await status(u, u.event({ type: 'checkout', workshopId: w, code: codeAt(out) }, { when: out }))).status, 'accepted', 'one rotating code serves departure too');
});

test('rotating code: a photo taken earlier is useless at the time of a later tap', async () => {
  const { clock, u, w, codeAt } = await rotating();
  const photo = codeAt(at('09:05'));
  clock.now = at('11:00');
  assert.equal((await status(u, u.event({ type: 'checkin', workshopId: w, code: photo }))).status, 'rejected');
});

test('rotating code: switching on and off, renewal kills old screenshots, the key never reaches participants', async () => {
  const { clock, o, u, w, key, user } = await rotating();
  clock.now = at('10:00');
  assert.ok(!(await u.get('/api/me/snapshot')).raw.body.includes(key));
  assert.equal((await u.get('/api/me/snapshot')).json.workshops.find((x: any) => x.id === w).rotating, true);
  await o.post(`/api/org/workshops/${w}/codes`, { renew: true, exit: false });
  const key2 = (await o.get('/api/org/snapshot')).json.workshops.find((x: any) => x.id === w).rotateKey;
  assert.ok(key2 && key2 !== key);
  const x = await user('x@example.com');
  assert.equal((await status(x, x.event({ type: 'checkin', workshopId: w, code: rotatingAt(key, stepAt(clock.now)) }))).status, 'rejected', 'the old key is gone');
  await o.post(`/api/org/workshops/${w}/codes`, { renew: false, exit: false, rotate: false });
  const snap = (await o.get('/api/org/snapshot')).json.workshops.find((x: any) => x.id === w);
  assert.equal(snap.rotateKey, null);
  assert.equal((await status(x, x.event({ type: 'checkin', workshopId: w, code: snap.code }))).status, 'accepted', 'back to the fixed code');
});

test('rotating code with a separate departure code: arrival rotates, departure uses the fixed exit code', async () => {
  const { clock, o, u, w, codeAt } = await rotating();
  const r = (await o.post(`/api/org/workshops/${w}/codes`, { renew: false, exit: true })).json;
  clock.now = at('10:00');
  assert.equal((await status(u, u.event({ type: 'checkin', workshopId: w, code: codeAt(clock.now) }))).status, 'accepted');
  clock.now = at('15:00');
  assert.equal((await status(u, u.event({ type: 'checkout', workshopId: w, code: codeAt(clock.now) }))).status, 'rejected');
  assert.equal((await status(u, u.event({ type: 'checkout', workshopId: w, code: r.exitCode }))).status, 'accepted');
});

test('ADMIN_TOTP=required: without two-step sign-in only the account page works, and it cannot be switched off', async () => {
  const { c, clock, Client } = await make({ cfg: { adminTotp: true } });
  c.db.insert('accounts', { id: randomUUID(), person_id: null, email: 'novi@example.com', password_hash: await hashPassword(PW), role: 'admin', created_at: clock.now });
  const a = new Client();
  assert.equal((await a.post('/api/admin/login', { email: 'novi@example.com', password: PW })).status, 200);
  const me = (await a.get('/api/admin/me')).json;
  assert.deepEqual([me.totp, me.totpRequired], [false, true]);
  const blocked = await a.get('/api/admin/overview');
  assert.deepEqual([blocked.status, blocked.json.code], [403, 'totp_setup']);
  assert.equal((await a.get('/api/admin/persons')).status, 403);
  const { secret } = (await a.post('/api/admin/totp/start')).json;
  assert.equal((await a.post('/api/admin/totp/enable', { totp: totpAt(fromBase32(secret), Math.floor(clock.now / 30_000)) })).status, 200);
  assert.equal((await a.get('/api/admin/overview')).status, 200);
  assert.equal((await a.post('/api/admin/totp/disable', { password: PW })).status, 400);
});

test('schema upgrade: a version 1 database keeps its data and gains rotating codes', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mig-'));
  const path = join(dir, 'old.db');
  try {
    const raw = new DatabaseSync(path);
    raw.exec('PRAGMA foreign_keys = ON;');
    raw.exec(MIGRATIONS[0] as string);
    raw.exec('PRAGMA user_version = 1');
    raw.exec(`INSERT INTO persons (id, member_no, first_name, last_name, search, created_via, created_at) VALUES ('p', '10000009', 'Ana', 'A', 'ana a', 'admin', 1);
      INSERT INTO attendance (id, person_id, day, check_in, in_method, badge, created_at) VALUES ('a', 'p', '2026-01-01', 1, 'code', 1, 1);`);
    raw.close();
    const db = new Db(path);
    assert.equal(db.get('PRAGMA user_version')!.user_version, MIGRATIONS.length);
    assert.equal(db.get('SELECT person_id FROM attendance WHERE id = ?', 'a')!.person_id, 'p');
    const cols = db.all('PRAGMA table_info(attendance)').map((r) => r.name);
    assert.ok(!cols.includes('badge'));
    assert.ok(db.all('PRAGMA table_info(workshops)').some((r) => r.name === 'rotate_enc'));
    db.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('demo: there is a workshop open for check-in at every hour of every test day', async () => {
  const m = await make({ cfg: { demo: true } });
  m.clock.now = zonedToUtc('2026-11-27', '22:15'); // late evening, as when the gap was found
  await seedDemo(m.c);
  const today = localDate(m.clock.now);
  const open = (t: number) => m.c.db.get(`SELECT 1 x FROM workshops WHERE status = 'published' AND starts_at - 120 * 60000 <= ? AND ends_at > ?`, t, t);
  for (let d = 0; d <= DEMO_DAYS; d++) for (let h = 0; h < 24; h++) {
    const t = Math.max(m.clock.now, zonedToUtc(addDays(today, d), `${String(h).padStart(2, '0')}:30`));
    if (d === DEMO_DAYS && h > 22) continue;
    assert.ok(open(t), `nothing open at ${addDays(today, d)} ${h}:30`);
  }
  assert.ok(open(m.clock.now + HOUR - MIN), 'today\'s workshop is still open until midnight');
  assert.ok(ROTATE_STEP > 0);
});

test('demo seeded just after midnight: today\'s workshop belongs to today and nobody arrives in the future', async () => {
  const m = await make({ cfg: { demo: true } });
  m.clock.now = zonedToUtc('2026-11-28', '00:05');
  await seedDemo(m.c);
  const live = m.c.db.get(`SELECT * FROM workshops WHERE starts_at <= ? AND ends_at > ? AND title = 'Vikend radionica'`, m.clock.now, m.clock.now)!;
  assert.equal(localDate(live.starts_at), '2026-11-28');
  const rows = m.c.db.all('SELECT check_in, check_out, day FROM attendance WHERE workshop_id = ?', live.id);
  assert.ok(rows.length >= 20);
  for (const r of rows) { assert.ok(r.check_in <= m.clock.now && (r.check_out ?? 0) <= m.clock.now); assert.equal(r.day, '2026-11-28'); }
});
