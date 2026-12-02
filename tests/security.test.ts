import { fromBase32, hashPassword, totpAt } from '../server/lib/crypto.ts';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { zipSync, strToU8 } from 'fflate';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { at, make, PW } from './helpers.ts';
import { HOUR, MIN } from '../shared/time.ts';
import { toXlsx } from '../server/lib/excel.ts';
import { planImport, commitImport, SHEETS, undoImport, templateWorkbook } from '../server/domain/import.ts';
import { verifyAudit } from '../server/ctx.ts';
import { loadConfig } from '../server/config.ts';

test('every private route refuses visitors; every admin route refuses participants and organizers', async () => {
  const { app, Client, admin, organizer } = await make();
  const a = await admin();
  const o = await organizer(a, 'o@example.com');
  const routes: [string, string][] = [];
  for (const line of app.printRoutes({ commonPrefix: false, includeHooks: false }).split('\n')) {
    const m = /(\/\S*) \(([A-Z, ]+)\)/.exec(line);
    if (m) for (const method of m[2].split(', ')) routes.push([method, m[1]]);
  }
  // printRoutes nests paths, so list them from the source of truth instead.
  const fs = await import('node:fs');
  const defs: [string, string][] = [];
  for (const f of ['me', 'org', 'admin', 'auth']) for (const m of fs.readFileSync(new URL(`../server/routes/${f}.ts`, import.meta.url), 'utf8').matchAll(/app\.(get|post|put|patch|delete)(?:<[^']*>)?\('(\/api[^']+)'/g)) defs.push([m[1].toUpperCase(), m[2].replace(':id', '00000000-0000-4000-8000-000000000000')]);
  assert.ok(defs.length > 60, `found ${defs.length} routes`);
  const open = /^\/api\/(auth\/(providers|register|verify|login|logout|forgot|reset)$|admin\/(login|logout)$)/;
  for (const [method, url] of defs) {
    if (open.test(url)) continue;
    const r = await new Client().req(method, url, method === 'GET' ? undefined : {});
    assert.equal(r.status, 401, `visitor ${method} ${url} → ${r.status}`);
    if (url.startsWith('/api/admin/')) assert.equal((await o.req(method, url, method === 'GET' ? undefined : {})).status, 401, `organizer ${method} ${url}`);
    if (!url.startsWith('/api/admin/')) assert.equal((await a.req(method, url, method === 'GET' ? undefined : {})).status, 401, `admin cookie on ${method} ${url}`);
  }
});

test('participants cannot use organizer routes', async () => {
  const { user } = await make();
  const u = await user('u@example.com');
  for (const p of ['/api/org/snapshot', '/api/org/search?q=ana']) assert.equal((await u.get(p)).json.code, 'license_revoked');
});

test('organizer mode needs an extra unlock, which expires', async () => {
  const { clock, admin, user } = await make();
  const a = await admin();
  await a.post('/api/admin/licenses', { email: 'o@example.com', name: 'Org', kind: 'organizator' });
  const o = await user('o@example.com');
  assert.equal((await o.get('/api/org/snapshot')).json.code, 'elevate');
  assert.equal((await o.post('/api/auth/elevate/password', { password: 'pogresna' })).status, 401);
  assert.equal((await o.post('/api/auth/elevate/password', { password: PW })).status, 200);
  assert.equal((await o.get('/api/org/snapshot')).status, 200);
  clock.now += 17 * HOUR;
  assert.equal((await o.get('/api/org/snapshot')).json.code, 'elevate');
});

test('kill switch works at once, and queued organizer events are refused', async () => {
  const { clock, admin, organizer, workshop, user } = await make();
  const a = await admin();
  const o = await organizer(a, 'o@example.com');
  const w = await workshop(o);
  const u = await user('u@example.com');
  const pid = (await u.get('/api/me/snapshot')).json.me.id;
  clock.now = at('09:00');
  await a.again();
  assert.equal((await a.post(`/api/admin/licenses/${o.licenseId}/active`, { active: false })).status, 200);
  assert.equal((await o.get('/api/org/snapshot')).json.code, 'license_revoked');
  assert.equal((await o.sync([o.event({ type: 'org_in', workshopId: w, personId: pid })])).json.results[0].status, 'rejected');
  await a.post(`/api/admin/licenses/${o.licenseId}/active`, { active: true });
  assert.equal((await o.get('/api/org/snapshot')).json.code, 'elevate', 'restoring a licence does not restore the unlock');
});

test('locked organizer: events wait instead of being lost', async () => {
  const { clock, admin, organizer, workshop, user } = await make();
  const a = await admin();
  const o = await organizer(a, 'o@example.com');
  const w = await workshop(o);
  const u = await user('u@example.com');
  const pid = (await u.get('/api/me/snapshot')).json.me.id;
  const e = o.event({ type: 'org_in', workshopId: w, personId: pid }, { when: at('09:00') });
  clock.now = at('23:30');
  assert.equal((await o.sync([e])).json.results[0].status, 'retry');
  await o.post('/api/auth/elevate/password', { password: PW });
  assert.equal((await o.sync([e])).json.results[0].status, 'accepted');
});

test('an organizer cannot touch another organizer\'s workshop or strangers\' data', async () => {
  const { clock, admin, organizer, workshop, user } = await make();
  const a = await admin();
  const o1 = await organizer(a, 'o1@example.com', 'Prvi Kons');
  const o2 = await organizer(a, 'o2@example.com', 'Drugi Kons');
  const w = await workshop(o1);
  const u = await user('u@example.com');
  const pid = (await u.get('/api/me/snapshot')).json.me.id;
  clock.now = at('09:00');
  await u.sync([u.event({ type: 'checkin', workshopId: w, code: '482915' })]);
  const att = (await o1.get('/api/org/snapshot')).json.live[w].rows[0].attendanceId;
  const s2 = (await o2.get('/api/org/snapshot')).json;
  assert.equal(s2.workshops.length, 0);
  assert.equal(s2.roster.length, 0, 'no people list without a workshop');
  assert.ok(!JSON.stringify(s2).includes('482915'));
  for (const [m, url, b] of [
    ['POST', `/api/org/workshops/${w}/codes`, { renew: true, exit: false }], ['POST', `/api/org/workshops/${w}/cancel`, {}],
    ['POST', `/api/org/attendance/${att}/reject`, {}], ['PATCH', `/api/org/attendance/${att}`, { in: '09:00', out: null }], ['POST', `/api/org/attendance/${att}/confirm`, {}],
  ] as const) assert.equal((await o2.req(m, url, b)).status, 404, url);
  assert.equal((await o2.patch(`/api/org/persons/${pid}`, { firstName: 'Hak' })).json.code, 'not_connected');
  assert.equal((await o2.post(`/api/org/persons/${pid}/phone`)).json.code, 'not_connected');
  assert.equal((await o2.sync([o2.event({ type: 'org_out', workshopId: w, personId: pid })])).json.results[0].status, 'rejected');
});

test('what reaches phones never contains the code, and the door list has no contact data', async () => {
  const { admin, organizer, workshop, user } = await make();
  const a = await admin();
  const o = await organizer(a, 'o@example.com');
  await workshop(o);
  const u = await user('u@example.com');
  assert.ok(!(await u.get('/api/me/snapshot')).raw.body.includes('482915'));
  const roster = JSON.stringify((await o.get('/api/org/snapshot')).json.roster);
  assert.ok(roster.includes('Ana'));
  const first = (await o.get('/api/org/snapshot')).json;
  assert.equal((await o.get(`/api/org/snapshot?have=${first.rosterVersion}`)).json.roster, null, 'unchanged list is not sent again');
  await user('nova@example.com', 'Nova');
  assert.ok((await o.get(`/api/org/snapshot?have=${first.rosterVersion}`)).json.roster.length > first.roster.length);
  assert.ok(!roster.includes('@') && !roster.includes('+381'));
});

test('CSRF: no header, wrong origin and cross-site are refused', async () => {
  const { app, user } = await make();
  const u = await user('u@example.com');
  const cookie = [...u.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
  const go = (headers: Record<string, string>) => app.inject({ method: 'POST', url: '/api/me/waiver', payload: { accepted: true, signature: 'Ana Anić' }, headers: { cookie, ...headers } });
  assert.equal((await go({})).statusCode, 403);
  assert.equal((await go({ 'x-app': '1', origin: 'https://evil.test' })).statusCode, 403);
  assert.equal((await go({ 'x-app': '1', 'sec-fetch-site': 'cross-site' })).statusCode, 403);
  assert.equal((await go({ 'x-app': '1', origin: 'http://localhost:4100' })).statusCode, 200);
  const form = await app.inject({ method: 'POST', url: '/api/auth/login', payload: 'email=a', headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-app': '1' } });
  assert.equal(form.statusCode, 415);
});

test('security headers and cookies', async () => {
  const { app, Client, user } = await make({ cfg: { origin: 'https://app.example' } });
  const r = await app.inject({ url: '/api/health' });
  const csp = r.headers['content-security-policy'] as string;
  assert.match(csp, /script-src 'self'/);
  assert.ok(!csp.includes('unsafe'));
  assert.match(csp, /frame-ancestors 'none'/);
  assert.match(r.headers['strict-transport-security'] as string, /max-age=63072000/);
  const u = await user('u@example.com', 'Ana', 'Anić', false);
  assert.deepEqual([...u.cookies.keys()], ['__Host-ap_app']);
  const l = await new Client().post('/api/auth/login', { email: 'u@example.com', password: PW });
  const ck = (l.raw.cookies as any[]).find((x) => x.value);
  assert.ok(ck.httpOnly && ck.secure && ck.sameSite === 'Lax' && ck.path === '/');
});

test('tokens, codes, phones and topics are not readable in the database', async () => {
  const { c, admin, organizer, workshop, user } = await make();
  const a = await admin();
  const o = await organizer(a, 'o@example.com');
  await workshop(o);
  const u = await user('u@example.com');
  await u.post('/api/me/work-wish', { on: true, accepted: true, signature: 'Ana', topic: 'Tajna tema' });
  let dump = '';
  for (const t of c.db.all(`SELECT name FROM sqlite_master WHERE type = 'table'`)) dump += JSON.stringify(c.db.all(`SELECT * FROM ${t.name}`));
  for (const secret of ['482915', 'Tajna tema', '+381641234567', PW, [...u.cookies.values()][0]]) assert.ok(!dump.includes(secret), secret);
});

test('registration: same answer for new and existing emails; code guessing stops at 5', async () => {
  const { c, Client, user, lastCode } = await make();
  await user('ima@example.com');
  const r1 = await new Client().post('/api/auth/register', { email: 'ima@example.com', password: PW, firstName: 'X', lastName: 'Y' });
  const r2 = await new Client().post('/api/auth/register', { email: 'nema@example.com', password: PW, firstName: 'X', lastName: 'Y' });
  assert.deepEqual([r1.status, Object.keys(r1.json)], [r2.status, Object.keys(r2.json)]);
  assert.match(c.mail.outbox.find((m) => m.to === 'ima@example.com' && m.subject.startsWith('Već'))!.text, /već postoji/);
  const good = lastCode();
  const x = new Client();
  for (let i = 0; i < 5; i++) assert.equal((await x.post('/api/auth/verify', { pendingId: r2.json.pendingId, code: good === '000000' ? '111111' : '000000' })).status, 400);
  assert.equal((await x.post('/api/auth/verify', { pendingId: r2.json.pendingId, code: good })).status, 400);
});

test('a stranger who starts registration for my email cannot get in with my code', async () => {
  const { Client, lastCode } = await make();
  const evil = await new Client().post('/api/auth/register', { email: 'meta@example.com', password: 'napadac-lozinka', firstName: 'E', lastName: 'E' });
  const me = new Client();
  const mine = await me.post('/api/auth/register', { email: 'meta@example.com', password: PW, firstName: 'Ja', lastName: 'Ja' });
  const code = lastCode();
  assert.equal((await new Client().post('/api/auth/verify', { pendingId: evil.json.pendingId, code })).status, 400);
  assert.equal((await me.post('/api/auth/verify', { pendingId: mine.json.pendingId, code })).status, 200);
  assert.equal((await new Client().post('/api/auth/login', { email: 'meta@example.com', password: 'napadac-lozinka' })).status, 401);
});

test('login throttling, password reset and sign-out everywhere', async () => {
  const { clock, Client, user, lastCode } = await make();
  const u = await user('u@example.com');
  for (let i = 0; i < 8; i++) assert.equal((await new Client().post('/api/auth/login', { email: 'u@example.com', password: 'pogresna-lozinka' })).status, 401);
  assert.equal((await new Client().post('/api/auth/login', { email: 'u@example.com', password: PW })).status, 429);
  clock.now += 16 * MIN;
  assert.equal((await new Client().post('/api/auth/login', { email: 'u@example.com', password: PW })).status, 200);
  const x = new Client();
  const f = await x.post('/api/auth/forgot', { email: 'u@example.com' });
  assert.equal((await x.post('/api/auth/reset', { pendingId: f.json.pendingId, code: lastCode(), password: 'nova-lozinka-77' })).status, 200);
  assert.equal((await u.get('/api/me/snapshot')).status, 401, 'old sessions die with the old password');
  assert.equal((await x.get('/api/me/snapshot')).status, 200);
});

test('admin sign-in without the authenticator at the start, and turning it on later', async () => {
  const { c, clock, Client } = await make();
  const email = 'novi@example.com';
  c.db.insert('accounts', { id: randomUUID(), person_id: null, email, password_hash: await hashPassword(PW), role: 'admin', created_at: clock.now });
  assert.equal((await new Client().post('/api/admin/login', { email, password: 'pogresna-lozinka' })).status, 401);
  const a = new Client();
  assert.equal((await a.post('/api/admin/login', { email, password: PW })).status, 200, 'password alone while two-step is off');
  assert.equal((await a.get('/api/admin/me')).json.totp, false);
  const { secret } = (await a.post('/api/admin/totp/start')).json;
  const step = () => Math.floor(clock.now / 30_000);
  assert.equal((await a.post('/api/admin/totp/enable', { totp: totpAt(fromBase32(secret), step()) === '000000' ? '111111' : '000000' })).status, 400, 'a wrong code does not switch it on');
  assert.equal((await a.post('/api/admin/totp/enable', { totp: totpAt(fromBase32(secret), step()) })).status, 200);
  assert.equal((await a.get('/api/admin/me')).json.totp, true);
  clock.now += 60_000;
  const no = await new Client().post('/api/admin/login', { email, password: PW });
  assert.equal(no.json.code, 'totp_required');
  assert.equal((await new Client().post('/api/admin/login', { email, password: 'pogresna-lozinka' })).json.code, 'bad_login', 'a wrong password never reveals that a code is needed');
  assert.equal((await new Client().post('/api/admin/login', { email, password: PW, totp: totpAt(fromBase32(secret), step()) })).status, 200);
  assert.equal((await a.post('/api/admin/totp/disable', { password: 'pogresna-lozinka' })).status, 401);
  assert.equal((await a.post('/api/admin/totp/disable', { password: PW })).status, 200);
});

test('admin sign-in: both factors once on, no replay, short session', async () => {
  const { clock, Client, admin, user } = await make();
  const a = await admin();
  clock.now += 60_000;
  const code = a.code();
  assert.equal((await new Client().post('/api/admin/login', { email: a.email, password: PW, totp: code === '000000' ? '111111' : '000000' })).status, 401);
  assert.equal((await new Client().post('/api/admin/login', { email: a.email, password: PW, totp: code })).status, 200);
  assert.equal((await new Client().post('/api/admin/login', { email: a.email, password: PW, totp: code })).status, 401, 'a used code is dead');
  assert.equal((await new Client().post('/api/auth/login', { email: a.email, password: PW })).status, 401, 'admin account does not open the app');
  clock.now += 46 * MIN;
  assert.equal((await a.get('/api/admin/me')).status, 401, 'idle admin is signed out');
  await user('u@example.com');
  assert.equal((await new Client().post('/api/admin/login', { email: 'u@example.com', password: PW, totp: '123456' })).status, 401);
});

test('GDPR: export, and erasure that really erases', async () => {
  const { c, clock, admin, organizer, workshop, user, Client } = await make();
  const a = await admin();
  const o = await organizer(a, 'o@example.com');
  const w = await workshop(o);
  const u = await user('brisanje@example.com', 'Zlatija', 'Neponovljiva');
  clock.now = at('09:00');
  await u.sync([u.event({ type: 'checkin', workshopId: w, code: '482915' })]);
  const ex = (await u.get('/api/me/export')).json;
  assert.equal(ex.profil.email, 'brisanje@example.com');
  assert.equal(ex.prisustvo.length, 1);
  assert.equal((await u.post('/api/me/delete', { confirm: 'OBRIŠI', password: 'pogresna' })).status, 401);
  assert.equal((await u.post('/api/me/delete', { confirm: 'OBRIŠI', password: PW })).status, 200);
  assert.equal((await u.get('/api/me/snapshot')).status, 401);
  assert.equal((await new Client().post('/api/auth/login', { email: 'brisanje@example.com', password: PW })).status, 401);
  let dump = '';
  for (const t of c.db.all(`SELECT name FROM sqlite_master WHERE type = 'table'`)) dump += JSON.stringify(c.db.all(`SELECT * FROM ${t.name}`)).toLowerCase();
  for (const s of ['zlatija', 'neponovljiva', 'brisanje@']) assert.ok(!dump.includes(s), s);
  assert.equal(c.db.get('SELECT COUNT(*) n FROM attendance')!.n, 1, 'anonymous statistics remain');
});

test('audit log is append-only and detects tampering', async () => {
  const { c, admin } = await make();
  const a = await admin();
  await a.post('/api/admin/licenses', { email: 'l@example.com', name: 'Lice', kind: 'organizator' });
  assert.ok(verifyAudit(c).ok);
  assert.throws(() => c.db.run('UPDATE audit SET action = ?', 'x'), /append-only/);
  assert.throws(() => c.db.run('DELETE FROM audit'), /append-only/);
  c.db.raw.exec('DROP TRIGGER audit_no_update');
  c.db.run(`UPDATE audit SET detail = '{}' WHERE action = 'license.grant'`);
  assert.equal(verifyAudit(c).ok, false);
});

// ───────────── Excel ─────────────
const book = (people: any[], visits: any[] = [], works: any[] = []) => toXlsx([
  { name: SHEETS.people.name, columns: SHEETS.people.columns, rows: people }, { name: SHEETS.visits.name, columns: SHEETS.visits.columns, rows: visits }, { name: SHEETS.works.name, columns: SHEETS.works.columns, rows: works }]);
const person = (email: string, pts: number, n = 0) => ['Jovana', 'Đorđević', email, '+385911234567', 'Zagreb', 'Hrvatska', 'Preporuka', pts, n, 'DA', 'NE', null];

test('import: history is waiting when the participant signs up with the same email', async () => {
  const { c, user } = await make();
  const plan = await planImport(c, 'evidencija.xlsx', await book([person('jovana@example.com', 680, 3)],
    [['jovana@example.com', '14.11.2026', 'Vikend, dan 1', 'Zagreb', '08:55', '20:15', 300], ['jovana@example.com', new Date(Date.UTC(2026, 10, 15)), 'Vikend, dan 2', 'Zagreb', '09:00', '12:47', 80]],
    [['jovana@example.com', 1, 'Završeno', '14.11.2026'], ['jovana@example.com', 2, 'Na čekanju', null]]));
  assert.deepEqual(plan.problems, []);
  const r = commitImport(c, plan, 'system');
  assert.deepEqual([r.created, r.visits, r.works], [1, 2, 2]);
  const u = await user('jovana@example.com', 'Jovana', 'D', false);
  const s = (await u.get('/api/me/snapshot')).json;
  assert.equal(s.totalPoints, 680);
  assert.equal(s.visits, 3);
  assert.equal(s.attendance.length, 2);
  assert.equal(s.attendance[1].checkIn, at('08:55', '2026-11-14'));
  assert.deepEqual(s.works.map((k: any) => k.status), ['done', 'waiting']);
  assert.equal(s.me.lastName, 'Đorđević');
});

test('import: same file twice does not double points; undo restores the start', async () => {
  const { c } = await make();
  const file = await book([person('a@example.com', 500, 4)], [['a@example.com', '14.11.2026', 'X', 'Zagreb', '09:00', '19:00', 300]]);
  const total = () => c.db.get('SELECT (SELECT COALESCE(SUM(points),0) FROM attendance) + (SELECT COALESCE(SUM(amount),0) FROM adjustments) n')!.n;
  const one = commitImport(c, await planImport(c, 'a.xlsx', file), 'system');
  assert.equal(total(), 500);
  const two = commitImport(c, await planImport(c, 'a.xlsx', file), 'system');
  assert.equal(total(), 500);
  undoImport(c, two.batch, 'system');
  assert.equal(total(), 500);
  undoImport(c, one.batch, 'system');
  assert.equal(total(), 0);
  assert.equal(c.db.get('SELECT COUNT(*) n FROM persons')!.n, 0);
});

test('import: mistakes are reported with sheet, row and column, and nothing is written', async () => {
  const { c } = await make();
  const plan = await planImport(c, 'a.xlsx', await book([person('a@example.com', 100), person('a@example.com', 1), person('nije-email', 1)], [['tudji@example.com', '31.02.2026', '', '', '25:00', '10:00', 'x'], ['a@example.com', '14.11.2026', 'X', 'Z', '09:00', '19:00', 300]]));
  assert.ok(plan.problems.some((p) => p.sheet === 'Ucesnici' && p.row === 3 && p.message.includes('ponavlja')));
  assert.ok(plan.problems.some((p) => p.row === 4 && p.column === 'Email'));
  assert.ok(plan.problems.some((p) => p.sheet === 'Prisustvo' && p.row === 2 && p.column === 'Datum'));
  assert.ok(plan.problems.some((p) => p.column === 'Ukupno bodova'));
  assert.throws(() => commitImport(c, plan, 'system'));
  assert.equal(c.db.get('SELECT COUNT(*) n FROM persons')!.n, 0);
});

test('import: zip bombs, entity bombs and junk are refused', async () => {
  const { c } = await make();
  const bomb = Buffer.from(zipSync({ 'xl/workbook.xml': new Uint8Array(90 * 1024 * 1024) }, { level: 9 }));
  assert.ok(bomb.length < 1024 * 1024);
  await assert.rejects(planImport(c, 'b.xlsx', bomb), /prevelika/);
  await assert.rejects(planImport(c, 'b.xlsx', Buffer.from(zipSync({ 'xl/workbook.xml': strToU8('<?xml version="1.0"?><!DOCTYPE x [<!ENTITY a "a">]><x/>') }))), /nedozvoljen/);
  await assert.rejects(planImport(c, 'b.xlsx', Buffer.from('zdravo')), /xlsx/);
  await assert.rejects(planImport(c, 'b.xlsx', Buffer.from(zipSync({ 'a.txt': strToU8('x') }))), /pročita/);
});

test('import over HTTP, template and Excel export', async () => {
  const { admin } = await make();
  const a = await admin();
  const tpl = (await a.get('/api/admin/import/template')).raw.rawPayload;
  const b = '----boundary';
  const payload = Buffer.concat([Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="file"; filename="x.xlsx"\r\nContent-Type: application/octet-stream\r\n\r\n`), tpl, Buffer.alloc(0), Buffer.from(`\r\n--${b}--\r\n`)]);
  const p = await a.req('POST', '/api/admin/import/preview', payload, { 'content-type': `multipart/form-data; boundary=${b}` });
  assert.equal(p.status, 200, JSON.stringify(p.json));
  assert.deepEqual(p.json.problems, []);
  assert.equal((await a.post(`/api/admin/import/${p.json.id}/commit`)).json.created, 1);
  assert.equal((await a.post(`/api/admin/import/${p.json.id}/commit`)).status, 400, 'a preview commits once');
  const csv = (await a.get('/api/admin/export/ucesnici?format=csv')).raw.body;
  assert.match(csv, /ana\.primer@example\.com/);
  const x = await a.get('/api/admin/export/prisustvo?format=xlsx');
  assert.equal(x.raw.rawPayload.readUInt32LE(0), 0x04034b50);
  const big = Buffer.concat([Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="file"; filename="x.xlsx"\r\n\r\n`), Buffer.alloc(9 * 1024 * 1024), Buffer.from(`\r\n--${b}--\r\n`)]);
  assert.equal((await a.req('POST', '/api/admin/import/preview', big, { 'content-type': `multipart/form-data; boundary=${b}` })).status, 413);
  assert.ok((await templateWorkbook()).length > 1000);
});

// ───────────── Google sign-in against a stand-in provider ─────────────
test('OIDC: full flow, claims imported history, refuses forged state, nonce, audience and unverified email', async () => {
  const { publicKey, privateKey } = await generateKeyPair('RS256', { extractable: true });
  const jwk = { ...(await exportJWK(publicKey)), kid: 'k', alg: 'RS256' };
  let claims: Record<string, unknown> = {};
  let sent: URLSearchParams | null = null;
  const srv = createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    if (req.url === '/jwks') return res.end(JSON.stringify({ keys: [jwk] }));
    let body = ''; req.on('data', (d) => { body += d; });
    req.on('end', async () => {
      sent = new URLSearchParams(body);
      const { aud = 'cid', ...rest } = claims as any;
      const t = await new SignJWT(rest).setProtectedHeader({ alg: 'RS256', kid: 'k' }).setIssuer('https://accounts.google.com').setAudience(aud).setIssuedAt().setExpirationTime('5m').sign(privateKey);
      res.end(JSON.stringify({ id_token: t }));
    });
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(srv.address() as any).port}`;
  const m = await make({ providers: [{ id: 'google', issuer: 'https://accounts.google.com', clientId: 'cid', authorize: 'https://accounts.google.com/o', tokenUrl: `${base}/token`, jwks: `${base}/jwks`, scope: 'openid', formPost: false, secret: async () => 's' }] });
  m.clock.now = Date.now();
  commitImport(m.c, await planImport(m.c, 'a.xlsx', await book([person('gost@example.com', 500, 2)])), 'system');
  const flow = async (over: Record<string, unknown> = {}, state?: string) => {
    const u = new m.Client();
    const s = new URL((await u.get('/api/auth/google/start')).raw.headers.location as string);
    claims = { sub: 'g1', email: 'gost@example.com', email_verified: true, given_name: 'Gost', family_name: 'G', nonce: s.searchParams.get('nonce'), ...over };
    const cb = await u.get(`/api/auth/google/callback?code=c&state=${encodeURIComponent(state ?? s.searchParams.get('state')!)}`);
    return { u, to: cb.raw.headers.location, s };
  };
  const bad = [await flow({}, 'forged'), await flow({ nonce: 'x' }), await flow({ aud: 'other' }), await flow({ email_verified: false })];
  for (const b of bad) { assert.match(b.to as string, /greska/); assert.equal((await b.u.get('/api/me/snapshot')).status, 401); }
  const ok = await flow();
  assert.equal(ok.to, '/');
  assert.ok(sent!.get('code_verifier')!.length >= 43);
  assert.equal(ok.s.searchParams.get('code_challenge_method'), 'S256');
  assert.equal((await ok.u.get('/api/me/snapshot')).json.totalPoints, 500);
  srv.close();
});

test('a visitor behind the proxy cannot invent an address to dodge limits', async () => {
  const { app } = await make({ cfg: { trustProxy: true } });
  let seen = '';
  const go = (xff: string) => app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'nema@example.com', password: 'x' }, headers: { 'x-app': '1', 'x-forwarded-for': xff } });
  for (let i = 0; i < 8; i++) seen = String((await go(`1.2.3.${i}, 203.0.113.9`)).statusCode);
  assert.equal(seen, '401');
  assert.equal((await go('9.9.9.9, 203.0.113.9')).statusCode, 429);
});

test('production refuses to start without its secrets', () => {
  assert.throws(() => loadConfig({ NODE_ENV: 'production', ORIGIN: 'http://app.example' } as any), /https/);
  assert.throws(() => loadConfig({ NODE_ENV: 'production', ORIGIN: 'https://app.example' } as any), /DATA_KEY/);
  const k = Buffer.alloc(32, 1).toString('base64');
  assert.throws(() => loadConfig({ NODE_ENV: 'production', ORIGIN: 'https://app.example', DATA_KEY: k } as any), /SMTP/);
  assert.throws(() => loadConfig({ DATA_KEY: 'short' } as any), /32/);
});
