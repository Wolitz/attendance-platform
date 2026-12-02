// Phase 4: white-label, legal texts, bulk check-out, streaks and milestones, custom fields, dashboard.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { make } from './helpers.ts';
import { contrastWithWhite, readableWithWhite } from '../shared/color.ts';

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082', 'hex');
const upload = async (a: any, app: any, body: Buffer, name = 'logo.png') => {
  const boundary = 'xx' + Math.random().toString(16).slice(2);
  const payload = Buffer.concat([Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\nContent-Type: application/octet-stream\r\n\r\n`), body, Buffer.from(`\r\n--${boundary}--\r\n`)]);
  const r = await app.inject({ method: 'PUT', url: '/api/admin/settings/logo', payload, headers: { 'content-type': `multipart/form-data; boundary=${boundary}`, 'x-app': '1', cookie: [...a.cookies].map(([k, v]: [string, string]) => `${k}=${v}`).join('; ') } });
  return { status: r.statusCode, json: r.json() };
};

test('white-label: colours must keep white text readable', async () => {
  assert.ok(readableWithWhite('#5a2160') && readableWithWhite('#1d4ed8'));
  assert.ok(!readableWithWhite('#ffd400') && !readableWithWhite('#aaaaaa'));
  assert.ok(contrastWithWhite('#000000') > 20);
  const { admin } = await make();
  const a = await admin();
  assert.equal((await a.put('/api/admin/settings/org', { color: '#ffd400' })).json.code, 'low_contrast');
  assert.equal((await a.put('/api/admin/settings/org', { color: '#1d4ed8', tagline: 'Yoga for everyone' })).status, 200);
  const p = (await a.get('/api/auth/providers')).json.org;
  assert.deepEqual([p.color, p.tagline, p.logo], ['#1d4ed8', 'Yoga for everyone', null]);
});

test('white-label: logo upload accepts real raster images only and serves them safely', async () => {
  const { admin, app, Client } = await make();
  const a = await admin();
  assert.equal((await upload(a, app, Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'), 'logo.png')).json.code, 'bad_image', 'SVG renamed to .png is refused');
  assert.equal((await upload(a, app, Buffer.alloc(300 * 1024, 1))).json.code, 'too_large');
  const ok = await upload(a, app, PNG);
  assert.equal(ok.status, 200);
  const hash = ok.json.logo;
  assert.equal((await new Client().get('/api/auth/providers')).json.org.logo, hash, 'visitors see which logo to load');
  const img = await app.inject({ method: 'GET', url: `/api/org/logo?v=${hash}` });
  assert.equal(img.headers['content-type'], 'image/png');
  assert.equal(img.headers['content-security-policy'], "default-src 'none'");
  assert.equal(img.headers['x-content-type-options'], 'nosniff');
  assert.ok(img.rawPayload.equals(PNG));
  assert.equal((await a.req('DELETE', '/api/admin/settings/logo')).status, 200);
  assert.equal((await app.inject({ method: 'GET', url: '/api/org/logo' })).statusCode, 404);
  // Participants and organizers cannot change it.
  assert.equal((await new Client().req('DELETE', '/api/admin/settings/logo')).status, 401);
});

test('white-label: the installable app takes the organization name and colour', async () => {
  const { admin, app } = await make();
  const a = await admin();
  await a.put('/api/admin/settings/org', { name: 'Yoga Studio Sunce', color: '#1d4ed8' });
  const m = await app.inject({ method: 'GET', url: '/manifest.webmanifest' });
  assert.ok(String(m.headers['content-type']).startsWith('application/manifest+json'));
  const j = m.json();
  assert.deepEqual([j.name, j.theme_color, j.start_url], ['Yoga Studio Sunce', '#1d4ed8', '/']);
});

test('legal texts: defaults follow the language; a changed statement is signed again; a changed notice accepted again', async () => {
  const { admin, user } = await make();
  const a = await admin();
  const u = await user('ana@example.com');
  const en = await u.req('GET', '/api/me/snapshot', undefined, { 'x-locale': 'en' });
  assert.equal(en.json.legal.gdpr.title, 'Consent to data processing');
  assert.equal((await u.get('/api/me/snapshot')).json.legal.waiver.title, 'Izjava o sudjelovanju na vlastitu odgovornost', 'Serbian default for the constellation wording stays word for word');
  assert.equal((await u.post('/api/me/waiver', { accepted: true, signature: 'Ana Anić' })).status, 200);
  assert.equal((await u.get('/api/me/snapshot')).json.me.waiver, true);
  // The organization writes its own statement: the old signature no longer counts.
  const w = (await a.put('/api/admin/settings/legal/waiver', { title: 'Participation statement', items: ['I take part at my own risk.', 'I follow the instructor.'] })).json;
  assert.notEqual(w.version, '2026-11-1');
  assert.equal((await u.get('/api/me/snapshot')).json.me.waiver, false);
  // Saving the same text again keeps the version.
  assert.equal((await a.put('/api/admin/settings/legal/waiver', { title: 'Participation statement', items: ['I take part at my own risk.', 'I follow the instructor.'] })).json.version, w.version);
  // An organization without a statement never asks for one.
  await a.put('/api/admin/settings/legal/waiver', { title: 'Participation statement', items: ['I take part at my own risk.', 'I follow the instructor.'], enabled: false });
  assert.equal((await u.get('/api/me/snapshot')).json.me.waiver, true);
  // A new privacy notice: accepted again before going on.
  assert.equal((await u.get('/api/me/snapshot')).json.me.gdprCurrent, true);
  await a.put('/api/admin/settings/legal/gdpr', { title: 'Privacy', items: ['We keep attendance for the club.'] });
  const s = (await u.get('/api/me/snapshot')).json;
  assert.deepEqual([s.me.gdprCurrent, s.legal.gdpr.items], [false, ['We keep attendance for the club.']]);
  assert.equal((await u.post('/api/me/consent', { gdpr: true })).status, 200);
  assert.equal((await u.get('/api/me/snapshot')).json.me.gdprCurrent, true);
  assert.equal((await a.put('/api/admin/settings/legal/gdpr', { title: '', items: [] })).json.code, 'bad_legal');
});

test('engagement: weekly streaks and visit milestones', async () => {
  const { streaks, milestones, weekOf } = await import('../shared/streak.ts');
  assert.equal(weekOf('2026-11-29'), '2026-11-23', 'Sunday belongs to the week that started on Monday');
  // Three weeks in a row up to last week; this week not attended yet: the streak still stands.
  assert.deepEqual(streaks(['2026-11-03', '2026-11-10', '2026-11-17'], '2026-11-25'), { current: 3, best: 3 });
  // A whole week without a visit breaks it, the best stays.
  assert.deepEqual(streaks(['2026-11-03', '2026-11-10', '2026-11-17'], '2026-12-02'), { current: 0, best: 3 });
  assert.deepEqual(streaks([], '2026-12-02'), { current: 0, best: 0 });
  assert.deepEqual(milestones(7, [10, 1, 5, 5]), { reached: [1, 5], next: 10, all: [1, 5, 10] });
  const { admin, user } = await make();
  const a = await admin();
  const u = await user('ana@example.com');
  const e = (await u.get('/api/me/snapshot')).json.engagement;
  assert.deepEqual([e.streak, e.milestones.reached, e.milestones.next], [{ current: 0, best: 0 }, [], 1]);
  assert.equal((await a.put('/api/admin/settings/gamification', { streaks: false, milestones: [] })).status, 200);
  assert.deepEqual((await u.get('/api/me/snapshot')).json.engagement, { streak: null, milestones: null });
  assert.equal((await a.put('/api/admin/settings/gamification', { streaks: true, milestones: [0] })).status, 400);
});

test('custom fields: asked at sign-up, checked, encrypted, exported', async () => {
  const { admin, user, c } = await make();
  const a = await admin();
  const defs = [
    { id: 'shirt', label: 'T-shirt size', type: 'select', options: ['S', 'M', 'L'], required: true, ask: 'signup' },
    { id: 'diet', label: 'Dietary needs', type: 'text', required: false, ask: 'profile' },
    { id: 'photos', label: 'Photos are fine', type: 'checkbox', required: false, ask: 'signup' },
  ];
  assert.equal((await a.put('/api/admin/settings/fields', defs)).status, 200);
  assert.equal((await a.put('/api/admin/settings/fields', [{ ...defs[0], options: [] }])).json.code, 'bad_field');
  const u = await user('ana@example.com', 'Ana', 'Anić', false);
  const base = { firstName: 'Ana', lastName: 'Anić', phone: '+381641234567', city: 'Beograd', country: 'Srbija', source: 'Instagram', gdpr: true };
  assert.equal((await u.post('/api/me/onboarding', base)).json.code, 'field_required');
  assert.equal((await u.post('/api/me/onboarding', { ...base, custom: { shirt: 'XXL' } })).json.code, 'field_invalid');
  assert.equal((await u.post('/api/me/onboarding', { ...base, custom: { shirt: 'M', photos: true, unknown: 'dropped' } })).status, 200);
  const me = (await u.get('/api/me/snapshot')).json.me;
  assert.deepEqual([me.onboarded, me.custom], [true, { shirt: 'M', photos: true }]);
  assert.equal((await u.patch('/api/me/profile', { custom: { diet: 'Vegetarian' } })).status, 200);
  const raw = c.db.get(`SELECT custom_enc FROM persons WHERE email = 'ana@example.com'`)!.custom_enc as string;
  assert.ok(!raw.includes('Vegetarian'), 'answers are encrypted at rest');
  const csv = (await a.get('/api/admin/export/ucesnici?format=csv')).raw.body;
  assert.ok(csv.includes('T-shirt size') && csv.includes('Vegetarian'));
});

test('Excel: the English template imports the same way as the Serbian one', async () => {
  const { planImport } = await import('../server/domain/import.ts');
  const { templateWorkbook } = await import('../server/domain/import.ts');
  const { c, admin } = await make();
  for (const english of [true, false]) {
    const plan = await planImport(c, 'template.xlsx', await templateWorkbook(english));
    assert.deepEqual(plan.problems, [], `template ${english ? 'en' : 'sr'}`);
    assert.deepEqual([plan.people.length, plan.visits.length, plan.works.length], [1, 1, 2]);
  }
  const a = await admin();
  const tpl = await a.req('GET', '/api/admin/import/template', undefined, { 'x-locale': 'en' });
  assert.equal(tpl.status, 200);
});

test('English demo: a generic studio with programs, a weekly series and a lived-in dashboard', async () => {
  const { seedDemo, demoSecrets, DEMO_ADMIN } = await import('../server/domain/demo.ts');
  const m = await make({ cfg: { demo: true } });
  await seedDemo(m.c, '1', 'en');
  const s = demoSecrets(m.c.cfg.dataKey);
  const u = new m.Client();
  assert.equal((await u.post('/api/auth/login', { email: 'ana@example.com', password: s.password('ana@example.com') })).status, 200);
  const snap = (await u.req('GET', '/api/me/snapshot', undefined, { 'x-locale': 'en' })).json;
  assert.deepEqual([snap.me.firstName, snap.org.name, snap.org.timezone, snap.org.locale], ['Anna', 'Riverside Studio', 'Europe/London', 'en']);
  assert.ok(snap.workshops.some((w: any) => w.program === 'Morning yoga' && w.seriesId), 'the weekly yoga series is on the schedule');
  const a = new m.Client();
  await a.post('/api/admin/login', { email: DEMO_ADMIN, password: s.password(DEMO_ADMIN) });
  const o = (await a.get('/api/admin/overview')).json;
  assert.ok(o.active30 > 10 && o.recent.length > 3 && o.programs.length >= 1);
  assert.equal(m.c.db.get(`SELECT COUNT(*) n FROM persons WHERE first_name IN ('Ana', 'Jelena', 'Đurđa')`)!.n, 0, 'no Serbian names in the English demo');
});
