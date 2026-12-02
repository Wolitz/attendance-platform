import { test } from 'node:test';
import assert from 'node:assert/strict';
import { make } from './helpers.ts';
import { loadConfig } from '../server/config.ts';
import { DEMO_ADMIN, DEMO_DAYS, DEMO_USERS, demoFile, demoSecrets, isDemo, seedDemo } from '../server/domain/demo.ts';
import { addDays, localDate, zonedToUtc } from '../shared/time.ts';

async function scene() {
  const m = await make({ cfg: { demo: true } });
  await seedDemo(m.c);
  const s = demoSecrets(m.c.cfg.dataKey);
  const login = async (email: string) => { const u = new m.Client(); assert.equal((await u.post('/api/auth/login', { email, password: s.password(email) })).status, 200); return u; };
  return { ...m, s, login, today: localDate(m.clock.now) };
}

test('demo: every login and every daily code in the client file really works', async () => {
  const { c, clock, s, login, today, Client } = await scene();
  const file = demoFile(c.cfg, today);
  for (const u of DEMO_USERS) { assert.match(s.password(u.email), /^\d{6}$/); assert.ok(file.includes(s.password(u.email))); await login(u.email); }
  for (let d = 0; d <= DEMO_DAYS; d++) {
    const day = addDays(today, d), code = s.code(d === 0 ? 'danas' : day);
    assert.ok(file.includes(`${code.slice(0, 3)} ${code.slice(3)}`));
    if (d > 0) clock.now = zonedToUtc(day, '10:00');
    const iva = await login('iva@example.com');
    const r = await iva.sync([iva.event({ type: 'checkin', workshopId: null, code })]);
    assert.equal(r.json.results[0].status, 'accepted', `${day}: ${r.json.results[0].message}`);
  }
  const a = new Client();
  assert.match(s.password(DEMO_ADMIN), /^\d{6}$/);
  assert.equal((await a.post('/api/admin/login', { email: DEMO_ADMIN, password: s.password(DEMO_ADMIN) })).status, 200, 'admin needs only email and password in the demo');
  assert.ok(!/Ključ za aplikaciju/.test(file));
});

test('demo: the Lični rad steps in the instructions work, and the data looks lived in', async () => {
  const { login, s, clock, c, Client } = await scene();
  const o = await login('milan@example.com');
  assert.equal((await o.post('/api/auth/elevate/password', { password: s.password('milan@example.com') })).status, 200);
  const snap = (await o.get('/api/org/snapshot')).json;
  const live = snap.workshops.find((x: any) => x.startsAt <= clock.now && x.endsAt > clock.now);
  assert.equal(live.code, s.code('danas'));
  const works = snap.live[live.id].works;
  assert.ok(works.length >= 3 && works.some((k: any) => k.status === 'done'));
  const anaWork = works.find((k: any) => k.name === 'Ana Učesnik');
  assert.equal(anaWork.status, 'planned');
  const ana = await login('ana@example.com');
  assert.equal((await ana.sync([ana.event({ type: 'checkin', workshopId: live.id, code: live.code })])).json.results[0].status, 'accepted');
  assert.equal((await o.post(`/api/org/works/${anaWork.id}/status`, { status: 'done' })).status, 200);
  const iva = (await (await login('iva@example.com')).get('/api/me/snapshot')).json;
  assert.ok(iva.works.some((k: any) => k.status === 'planned'), 'Iva has one tomorrow');
  // Past weekends recorded by the app itself, with points and done works.
  const past = c.db.get(`SELECT COUNT(DISTINCT w.id) n, COUNT(a.id) visits FROM workshops w JOIN attendance a ON a.workshop_id = w.id WHERE w.ends_at < ?`, clock.now)!;
  assert.equal(past.n, 6);
  assert.ok(past.visits > 80);
  assert.ok(c.db.get(`SELECT COUNT(*) n FROM works WHERE status = 'done' AND workshop_id IS NOT NULL`)!.n >= 12);
  const a = new Client();
  await a.post('/api/admin/login', { email: DEMO_ADMIN, password: s.password(DEMO_ADMIN) });
  const aw = (await a.get('/api/admin/works')).json;
  assert.ok(aw.planned.length >= 5 && aw.unassigned.length > 0 && aw.workshops.length > DEMO_DAYS);
});

test('demo: no phone number belongs to a real person', async () => {
  const { c } = await scene();
  for (const p of c.db.all('SELECT phone_enc FROM persons WHERE phone_enc IS NOT NULL')) assert.match(c.vault.open('persons.phone', p.phone_enc)!, /^\+120255501\d\d$/);
});

test('demo: strangers cannot leave an email or be indexed, and demo never mixes with production or real data', async () => {
  const { app, c, Client } = await scene();
  const x = new Client();
  assert.equal((await x.post('/api/auth/register', { email: 'a@b.co', password: 'duga-lozinka-1', firstName: 'A', lastName: 'B' })).json.code, 'demo');
  assert.equal((await x.post('/api/auth/forgot', { email: 'a@b.co' })).json.code, 'demo');
  assert.match((await app.inject({ url: '/' })).headers['x-robots-tag'] as string, /noindex/);
  assert.ok(isDemo(c));
  await assert.rejects(seedDemo(c), /not empty/);
  const real = await make();
  assert.ok(!isDemo(real.c));
  assert.throws(() => loadConfig({ DEMO: '1', NODE_ENV: 'production', ORIGIN: 'https://x.example', DATA_KEY: Buffer.alloc(32, 1).toString('base64'), SMTP_URL: 'smtp://x' } as any), /together/);
});
