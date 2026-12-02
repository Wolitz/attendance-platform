// Programs and recurring sessions.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { make, at, PW } from './helpers.ts';
import { occurrences } from '../server/domain/series.ts';
import { localDate } from '../shared/time.ts';

async function scene() {
  const m = await make();
  const a = await m.admin();
  const o = await m.organizer(a, 'lead@example.com', 'Lea Lead', 'facilitator');
  const p = (await a.post('/api/admin/programs', { name: 'Weekly yoga', color: '#2a7a5b' })).json.id as string;
  const body = (extra: Record<string, unknown> = {}) => ({ title: 'Yoga', city: 'Beograd', venue: 'Sala', from: '2026-11-30', until: '2026-12-27', weekdays: [0, 3], start: '18:00', end: '19:30', constellatorId: o.licenseId, programId: p, ...extra });
  return { ...m, a, o, p, body };
}
const sessions = (c: any, id: string) => c.db.all(`SELECT * FROM workshops WHERE series_id = ? ORDER BY starts_at`, id);

test('series: weekdays between two dates, with a hard limit', () => {
  assert.deepEqual(occurrences({ weekdays: [0, 3], from: '2026-11-30', until: '2026-12-13' }), ['2026-11-30', '2026-12-03', '2026-12-07', '2026-12-10']);
  assert.throws(() => occurrences({ weekdays: [], from: '2026-11-30', until: '2026-12-13' }), /day of the week|dan u nedelji/i);
  assert.throws(() => occurrences({ weekdays: [0, 1, 2, 3, 4, 5, 6], from: '2026-01-01', until: '2027-12-31' }));
});

test('series: creates real sessions, each with its own code, in the program', async () => {
  const { o, body, c, p } = await scene();
  const r = await o.post('/api/org/series', body());
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const list = sessions(c, r.json.id);
  assert.equal(list.length, 8, 'Mondays and Thursdays for four weeks');
  assert.deepEqual(list.map((w: any) => localDate(w.starts_at)).slice(0, 3), ['2026-11-30', '2026-12-03', '2026-12-07']);
  assert.ok(list.every((w: any) => w.program_id === p));
  const codes = c.db.all(`SELECT code_enc FROM workshop_codes WHERE workshop_id IN (${list.map(() => '?').join(',')}) AND kind = 'entry'`, ...list.map((w: any) => w.id)).map((x: any) => c.vault.open('workshop_codes.code', x.code_enc));
  assert.equal(new Set(codes).size, 8, 'every session has its own code');
  const snap = (await o.get('/api/org/snapshot')).json;
  assert.equal(snap.programs[0].name, 'Weekly yoga');
  assert.equal(snap.workshops.find((w: any) => w.seriesId === r.json.id).program, 'Weekly yoga');
});

test('series: a change touches only future sessions nobody checked in to', async () => {
  const { o, body, c, clock, user } = await scene();
  const id = (await o.post('/api/org/series', body())).json.id;
  const first = sessions(c, id)[0];
  // Someone checks in to the first session.
  clock.now = at('18:10', '2026-11-30');
  const u = await user('ana@example.com');
  const code = c.vault.open('workshop_codes.code', c.db.get(`SELECT code_enc FROM workshop_codes WHERE workshop_id = ? AND kind = 'entry'`, first.id)!.code_enc);
  assert.equal((await u.sync([u.event({ type: 'checkin', workshopId: first.id, code })])).json.results[0].status, 'accepted');
  await o.post('/api/auth/elevate/password', { password: PW }); // two days later: organizer mode needs unlocking again
  // Move to Tuesdays only, an hour later.
  const r = await o.patch(`/api/org/series/${id}`, body({ weekdays: [1], start: '19:00', end: '20:30' }));
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const all = c.db.all(`SELECT * FROM workshops WHERE series_id = ? ORDER BY starts_at`, id);
  const live = all.filter((w: any) => w.status === 'published');
  assert.ok(live.some((w: any) => w.id === first.id), 'the session with attendance is kept as it was');
  assert.equal(c.db.get('SELECT starts_at FROM workshops WHERE id = ?', first.id)!.starts_at, first.starts_at, 'the past is not rewritten');
  const future = live.filter((w: any) => w.id !== first.id);
  assert.ok(future.length >= 3 && future.every((w: any) => new Date(w.starts_at).getUTCDay() === 2), 'the rest are on Tuesdays');
  assert.ok(all.some((w: any) => w.status === 'cancelled'), 'Mondays and Thursdays that are gone are cancelled, not deleted');
});

test('series: ending cancels what is left; others cannot touch it; check-in operators cannot create one', async () => {
  const { o, a, body, c, organizer } = await scene();
  const id = (await o.post('/api/org/series', body())).json.id;
  const other = await organizer(a, 'other@example.com', 'Ola Other', 'facilitator');
  assert.equal((await other.post(`/api/org/series/${id}/end`)).status, 404);
  const door = await organizer(a, 'door@example.com', 'Dora Door', 'checkin');
  assert.equal((await door.post('/api/org/series', body())).json.code, 'forbidden_role');
  const r = await o.post(`/api/org/series/${id}/end`);
  assert.equal(r.json.cancelled, 8);
  assert.equal(c.db.get(`SELECT COUNT(*) n FROM workshops WHERE series_id = ? AND status = 'published'`, id)!.n, 0);
  assert.equal((await o.patch(`/api/org/series/${id}`, body())).json.code, 'series_ended');
});

test('programs: admin creates and archives; archived programs cannot take new sessions', async () => {
  const { a, o, p, body } = await scene();
  assert.equal((await a.get('/api/admin/programs')).json[0].name, 'Weekly yoga');
  await a.patch(`/api/admin/programs/${p}`, { archived: true });
  assert.equal((await o.post('/api/org/series', body())).json.code, 'bad_program');
  assert.equal((await o.get('/api/org/snapshot')).json.programs.length, 0);
});
