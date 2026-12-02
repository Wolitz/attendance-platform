// Certificates of attended hours: what counts, who can issue them, what anyone with the code sees.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { at, DAY0, make } from './helpers.ts';
import { addDays } from '../shared/time.ts';

async function scene() {
  const m = await make();
  const a = await m.admin();
  const o = await m.organizer(a, 'milan@example.com');
  const prog = (await a.post('/api/admin/programs', { name: 'Teacher training', description: '', color: '#1d4ed8' })).json.id as string;
  const inProgram = await m.workshop(o, { title: 'Module 1', programId: prog });
  const other = await m.workshop(o, { title: 'Open evening', date: addDays(DAY0, 7), code: '739204' });
  const u = await m.user('ana@example.com', 'Ana', 'Example');
  const personId = (await u.get('/api/me/snapshot')).json.me.id as string;
  const visit = (workshopId: string | null, day: string, from: string, to: string | null, review = 'ok', label?: string) => m.c.db.insert('attendance', {
    id: randomUUID(), workshop_id: workshopId, person_id: personId, day, label: label ?? null, label_city: label ? 'Beograd' : null, check_in: at(from, day), check_out: to ? at(to, day) : null,
    in_method: 'code', review, points: 0, raw_points: 0, created_at: at(from, day),
  });
  visit(inProgram, DAY0, '09:00', '15:30');                     // 6 h 30 min, in the program
  visit(other, addDays(DAY0, 7), '18:00', '20:00');             // 2 h, outside it
  visit(null, '2026-10-03', '10:00', '13:15', 'ok', 'Imported workshop'); // 3 h 15 min from Excel
  visit(null, '2026-10-10', '10:00', null, 'ok', 'No check-out');         // never counts
  visit(null, '2026-10-17', '10:00', '18:00', 'rejected', 'Rejected');    // never counts
  return { ...m, a, u, prog, personId, visit };
}
const page = async (app: any, code: string) => { const r = await app.inject({ method: 'GET', url: `/c/${code}`, headers: { 'accept-language': 'en' } }); return { status: r.statusCode, html: r.body as string, headers: r.headers }; };

test('certificates: only confirmed visits with both times count, within the period and the program', async () => {
  const { a, personId, prog } = await scene();
  const hours = async (q: string) => (await a.get(`/api/admin/persons/${personId}/hours?${q}`)).json;
  assert.deepEqual(await hours('from=2026-01-01&to=2026-12-31'), { minutes: 390 + 120 + 195, sessions: 3 });
  assert.deepEqual(await hours(`from=2026-01-01&to=2026-12-31&programId=${prog}`), { minutes: 390, sessions: 1 });
  assert.deepEqual(await hours('from=2026-11-01&to=2026-11-30'), { minutes: 390, sessions: 1 });
  assert.equal((await a.post(`/api/admin/persons/${personId}/certificates`, { from: '2025-01-01', to: '2025-12-31' })).json.code, 'no_visits');
  assert.equal((await a.post(`/api/admin/persons/${personId}/certificates`, { from: '2026-12-31', to: '2026-01-01' })).json.code, 'bad_period');
});

test('certificates: issued by an admin, seen by the participant, opened by anyone with the code', async () => {
  const { a, u, app, personId, prog, Client } = await scene();
  const r = await a.post(`/api/admin/persons/${personId}/certificates`, { from: '2026-01-01', to: '2026-12-31', programId: prog, title: 'Certificate of training hours' });
  assert.equal(r.status, 200);
  assert.match(r.json.code, /^[A-Z2-7]{4}-[A-Z2-7]{4}-[A-Z2-7]{4}$/);
  const mine = (await u.get('/api/me/snapshot')).json.certificates;
  assert.deepEqual(mine.map((x: any) => [x.code, x.minutes, x.sessions, x.program, x.revoked]), [[r.json.code, 390, 1, 'Teacher training', false]]);
  assert.equal((await u.post(`/api/admin/persons/${personId}/certificates`, { from: '2026-01-01', to: '2026-12-31' })).status, 401, 'participants cannot issue');

  const p = await page(app, r.json.code.toLowerCase().replace(/-/g, ''));
  assert.equal(p.status, 200, 'the code works without dashes and in lower case');
  for (const s of ['Ana Example', 'Certificate of training hours', 'Module 1', '6h 30min', r.json.code]) assert.ok(p.html.includes(s), `page shows ${s}`);
  assert.ok(!p.html.includes('Open evening'), 'sessions outside the program are not listed');
  assert.match(String(p.headers['content-security-policy']), /script-src 'self'/);
  assert.equal(p.headers['cache-control'], 'no-store');
  assert.match(String(p.headers['x-robots-tag']), /noindex/);
  assert.equal((await page(app, 'AAAA-BBBB-CCCC')).status, 404);
  assert.equal((await new Client().get('/certificate.css')).status, 200);
});

test('certificates: frozen at issue, escaped, withdrawable, and gone with the person', async () => {
  const { a, c, app, personId, visit } = await scene();
  c.db.run(`UPDATE persons SET first_name = '<script>x</script>' WHERE id = ?`, personId);
  const r = await a.post(`/api/admin/persons/${personId}/certificates`, { from: '2026-01-01', to: '2026-12-31' });
  visit(null, '2026-11-01', '09:00', '19:00', 'ok', 'Added later');
  const p = await page(app, r.json.code);
  assert.ok(p.html.includes('&lt;script&gt;x&lt;/script&gt;') && !p.html.includes('<script>x'), 'names are escaped');
  assert.ok(!p.html.includes('Added later') && p.html.includes('11h 45min'), 'later visits do not change an issued certificate');

  const id = (await a.get(`/api/admin/persons/${personId}`)).json.certificates[0].id;
  assert.equal((await a.post(`/api/admin/certificates/${id}/revoke`)).status, 200);
  const w = await page(app, r.json.code);
  assert.ok(/withdrawn/i.test(w.html) && !w.html.includes('Example'), 'a withdrawn certificate says so and shows no personal data');

  const r2 = await a.post(`/api/admin/persons/${personId}/certificates`, { from: '2026-01-01', to: '2026-12-31' });
  assert.equal((await a.post(`/api/admin/persons/${personId}/erase`, { confirm: 'DELETE' })).status, 200);
  const e = await page(app, r2.json.code);
  assert.ok(/withdrawn/i.test(e.html) && !e.html.includes('Example'), 'erasing a person withdraws their certificates');
  assert.equal(c.db.get(`SELECT COUNT(*) n FROM certificates WHERE person_id = ? AND details LIKE '%Example%'`, personId)!.n, 0);
});
