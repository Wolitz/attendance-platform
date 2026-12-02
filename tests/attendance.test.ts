import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { at, make } from './helpers.ts';
import { HOUR, MIN } from '../shared/time.ts';
import { weakCode } from '../shared/code.ts';
import { createWorkshop } from '../server/domain/workshops.ts';

async function scene() {
  const m = await make();
  const a = await m.admin();
  const o = await m.organizer(a, 'milan@example.com');
  const w = await m.workshop(o);
  const u = await m.user('ana@example.com');
  return { ...m, a, o, w, u };
}
const snap = async (u: any) => (await u.get('/api/me/snapshot')).json;

test('the example from the proposal: 08:55 → 20:15 = 11h 20min, 300 points', async () => {
  const { clock, u, w } = await scene();
  clock.now = at('08:55');
  let r = await u.sync([u.event({ type: 'checkin', workshopId: w, code: '482915' })]);
  assert.equal(r.json.results[0].status, 'accepted');
  assert.equal(r.json.results[0].message, 'Prijava u 08:55.');
  clock.now = at('20:15');
  r = await u.sync([u.event({ type: 'checkout', workshopId: w, code: '482915' })]);
  assert.equal(r.json.results[0].message, 'Odjavljeni ste u 20:15. Trajanje: 11h 20min. Osvojeno: 300 bodova.');
  const s = await snap(u);
  assert.equal(s.totalPoints, 300);
  assert.equal(s.visits, 1);
});

test('double entry within minutes is not a departure', async () => {
  const { clock, u, w } = await scene();
  clock.now = at('08:55');
  await u.sync([u.event({ type: 'checkin', workshopId: w, code: '482915' })]);
  clock.now += 2 * MIN;
  let r = await u.sync([u.event({ type: 'checkin', workshopId: w, code: '482915' })]);
  assert.equal(r.json.results[0].status, 'duplicate');
  r = await u.sync([u.event({ type: 'checkout', workshopId: w, code: '482915' })]);
  assert.equal(r.json.results[0].status, 'duplicate');
  assert.equal((await snap(u)).attendance[0].checkOut, null);
});

test('a whole day offline, sent in the evening, keeps the phone\'s times', async () => {
  const { clock, u, w } = await scene();
  const inE = u.event({ type: 'checkin', workshopId: w, code: '482915' }, { when: at('08:50') });
  const outE = u.event({ type: 'checkout', workshopId: w, code: '482915' }, { when: at('16:50') });
  clock.now = at('22:00');
  const r = await u.sync([outE, inE]); // order in the batch does not matter
  assert.deepEqual(r.json.results.map((x: any) => x.status), ['accepted', 'accepted']);
  const s = await snap(u);
  assert.equal(s.attendance[0].checkIn, at('08:50'));
  assert.equal(s.totalPoints, 210);
});

test('sending the same events again changes nothing', async () => {
  const { clock, u, w, c } = await scene();
  const evs = [u.event({ type: 'checkin', workshopId: w, code: '482915' }, { when: at('09:00') }), u.event({ type: 'checkout', workshopId: w, code: '482915' }, { when: at('12:30') })];
  clock.now = at('13:00');
  const a = await u.sync(evs), b = await u.sync(evs);
  assert.deepEqual(a.json.results, b.json.results);
  assert.equal(c.db.get('SELECT COUNT(*) n FROM attendance')!.n, 1);
  assert.equal((await snap(u)).totalPoints, 80);
});

test('somebody else\'s event id cannot be reused to read their result', async () => {
  const { clock, u, w, user } = await scene();
  clock.now = at('09:00');
  const e = u.event({ type: 'checkin', workshopId: w, code: '482915' });
  await u.sync([e]);
  const x = await user('x@example.com');
  assert.equal((await x.sync([e])).json.results[0].status, 'rejected');
});

test('a phone clock that is simply wrong is corrected silently', async () => {
  const { clock, u, w } = await scene();
  const off = -90 * MIN; // phone runs 90 min ahead; offset = server − phone
  clock.now = at('09:05');
  const r = await u.sync([u.event({ type: 'checkin', workshopId: w, code: '482915' }, { when: at('09:00') - off, offset: off })], clock.now - off);
  assert.equal(r.json.results[0].status, 'accepted');
  assert.equal((await snap(u)).attendance[0].checkIn, at('09:00'));
});

test('turning the clock back earns nothing until the organizer confirms', async () => {
  const { clock, u, w, o } = await scene();
  // Arrives at 15:00, sets the phone to 09:00, checks in offline, syncs with the clock still wrong.
  clock.now = at('15:00');
  let r = await u.sync([u.event({ type: 'checkin', workshopId: w, code: '482915' }, { when: at('09:00'), offset: 0 })], at('09:00'));
  assert.equal(r.json.results[0].status, 'review');
  clock.now = at('20:00');
  await u.sync([u.event({ type: 'checkout', workshopId: w, code: '482915' }, { when: at('14:00'), offset: 6 * HOUR })], at('14:00'));
  assert.equal((await snap(u)).totalPoints, 0);
  const live = (await o.get('/api/org/snapshot')).json.live[w].rows;
  assert.equal(live[0].review, 'pending');
  assert.ok(live[0].reasons.includes('Sat na telefonu je menjan'));
  await o.patch(`/api/org/attendance/${live[0].attendanceId}`, { in: '15:00', out: '20:00' });
  assert.equal((await snap(u)).totalPoints, 120);
});

test('an event before the previous one on the same phone is flagged', async () => {
  const { clock, u, w, o, workshop } = await scene();
  const w2 = await workshop(o, { title: 'Druga', code: '739205' });
  clock.now = at('15:00');
  await u.sync([u.event({ type: 'checkin', workshopId: w, code: '482915' })]);
  const r = await u.sync([u.event({ type: 'checkin', workshopId: w2, code: '739205' }, { when: at('09:00') })]);
  assert.equal(r.json.results[0].status, 'review');
});

test('the phone itself noticed a clock turned back: organizer decides', async () => {
  const { clock, u, w } = await scene();
  clock.now = at('15:30');
  const r = await u.sync([{ ...u.event({ type: 'checkin', workshopId: w, code: '482915' }, { when: at('09:00') }), back: true }]);
  assert.equal(r.json.results[0].status, 'review');
});

test('optional rule: everything recorded offline waits for the organizer', async () => {
  const { clock, u, w, a } = await scene();
  const r = (await a.get('/api/admin/settings')).json.rules;
  assert.equal((await a.put('/api/admin/settings/rules', { ...r, offlineReview: true })).status, 200);
  clock.now = at('15:30');
  assert.equal((await u.sync([u.event({ type: 'checkin', workshopId: w, code: '482915' }, { when: at('09:00') })])).json.results[0].status, 'review');
});

test('a latecomer who learns the new code cannot claim to have come before it existed', async () => {
  const { clock, u, w, o } = await scene();
  clock.now = at('10:00');
  const fresh = (await o.post(`/api/org/workshops/${w}/codes`, { renew: true, exit: false })).json.code;
  assert.match(fresh, /^\d{6}$/);
  assert.notEqual(fresh, '482915');
  clock.now = at('15:30');
  assert.equal((await u.sync([u.event({ type: 'checkin', workshopId: w, code: fresh }, { when: at('09:00') })])).json.results[0].status, 'rejected');
  assert.equal((await u.sync([u.event({ type: 'checkin', workshopId: w, code: fresh })])).json.results[0].status, 'accepted');
});

test('one account cannot flood the server with records', async () => {
  const { clock, u, w } = await scene();
  clock.now = at('09:00');
  let last = 0;
  for (let i = 0; i < 6; i++) last = (await u.sync(Array.from({ length: 100 }, () => u.event({ type: 'checkin', workshopId: w, code: '482915' })))).status;
  assert.equal(last, 429);
});

test('wrong codes are refused and guessing is cut off', async () => {
  const { clock, u, w } = await scene();
  clock.now = at('09:00');
  for (let i = 0; i < 8; i++) {
    const r = await u.sync([u.event({ type: 'checkin', workshopId: i % 2 ? w : null, code: String(100_301 + i * 7) })]);
    assert.equal(r.json.results[0].status, 'rejected');
  }
  const r = await u.sync([u.event({ type: 'checkin', workshopId: w, code: '482915' })]);
  assert.match(r.json.results[0].message, /Previše pogrešnih/);
});

test('one batch of guesses cannot get around the limit', async () => {
  const { clock, u, w, c } = await scene();
  clock.now = at('09:00');
  const evs = Array.from({ length: 100 }, (_, i) => u.event({ type: 'checkin', workshopId: w, code: i === 99 ? '482915' : String(200_000 + i) }));
  await u.sync(evs);
  assert.equal(c.db.get('SELECT COUNT(*) n FROM attendance')!.n, 0);
});

test('code without a chosen workshop finds the right one', async () => {
  const { clock, u } = await scene();
  clock.now = at('09:10');
  assert.equal((await u.sync([u.event({ type: 'checkin', workshopId: null, code: '482915' })])).json.results[0].status, 'accepted');
});

test('arrival outside the workshop window is refused', async () => {
  const { clock, u, w } = await scene();
  clock.now = at('06:30');
  assert.equal((await u.sync([u.event({ type: 'checkin', workshopId: w, code: '482915' })])).json.results[0].status, 'rejected');
  clock.now = at('21:30');
  assert.match((await u.sync([u.event({ type: 'checkin', workshopId: w, code: '482915' })])).json.results[0].message, /završena/);
});

test('exit code: entry code no longer checks people out', async () => {
  const { clock, u, w, o } = await scene();
  const r = (await o.post(`/api/org/workshops/${w}/codes`, { renew: false, exit: true })).json;
  assert.equal(r.code, '482915', 'adding an exit code keeps the arrival code');
  assert.match(r.exitCode, /^\d{6}$/);
  clock.now = at('09:00');
  await u.sync([u.event({ type: 'checkin', workshopId: w, code: '482915' })]);
  clock.now = at('18:00');
  assert.equal((await u.sync([u.event({ type: 'checkout', workshopId: w, code: '482915' })])).json.results[0].status, 'rejected');
  assert.equal((await u.sync([u.event({ type: 'checkout', workshopId: w, code: r.exitCode })])).json.results[0].status, 'accepted');
});

test('changing a leaked code: offline check-ins made before the change stay valid, later ones do not', async () => {
  const { clock, u, w, o, user } = await scene();
  clock.now = at('10:00');
  await o.post(`/api/org/workshops/${w}/codes`, { renew: true, exit: false });
  clock.now = at('14:00');
  assert.equal((await u.sync([u.event({ type: 'checkin', workshopId: w, code: '482915' }, { when: at('09:30') })])).json.results[0].status, 'accepted');
  const x = await user('x@example.com');
  assert.equal((await x.sync([x.event({ type: 'checkin', workshopId: w, code: '482915' }, { when: at('13:00') })])).json.results[0].status, 'rejected');
});

test('codes are generated on publishing: never typed, never weak, never shared by overlapping workshops', async () => {
  const { o, c } = await scene();
  const r = await o.post('/api/org/workshops', { title: 'Druga', city: 'Novi Sad', venue: 'Sala', date: '2026-11-28', start: '10:00', end: '18:00', constellatorId: o.licenseId, days: 2, exit: true, code: '123456' });
  assert.equal(r.status, 200);
  assert.equal(r.json.codes.length, 2);
  const all = r.json.codes.flatMap((k: any) => [k.code, k.exitCode]);
  for (const k of all) { assert.match(k, /^\d{6}$/); assert.equal(weakCode(k), null); }
  assert.ok(!all.includes('123456'), 'a code sent by the phone is ignored');
  assert.ok(!all.includes('482915'), 'the overlapping workshop keeps its own code');
  assert.equal(new Set(all).size, 4);
  const day = c.db.get('SELECT starts_at, ends_at, constellator_id FROM workshops WHERE id = ?', r.json.ids[0])!;
  await assert.rejects(createWorkshop(c, { title: 'X', city: 'X', venue: 'X', address: '', note: '', startsAt: day.starts_at, endsAt: day.ends_at, constellatorId: day.constellator_id, staff: [], code: '482915' }, null), /već koristi/);
});

test('daily maximum holds across two workshops on one day', async () => {
  const { clock, u, w, o, workshop } = await scene();
  const w2 = await workshop(o, { title: 'Veče', start: '14:00', end: '23:00', code: '739205' });
  for (const [t, type, id, code] of [['09:00', 'checkin', w, '482915'], ['17:05', 'checkout', w, '482915'], ['17:10', 'checkin', w2, '739205'], ['22:20', 'checkout', w2, '739205']] as const) {
    clock.now = at(t);
    assert.equal((await u.sync([u.event({ type, workshopId: id, code })])).json.results[0].status, 'accepted');
  }
  assert.equal((await snap(u)).totalPoints, 300); // 210 + 120, capped
});

test('forgotten check-out: participant proposes a time, organizer confirms', async () => {
  const { clock, u, w, o } = await scene();
  clock.now = at('09:00');
  await u.sync([u.event({ type: 'checkin', workshopId: w, code: '482915' })]);
  clock.now = at('23:00');
  const r = await u.sync([u.event({ type: 'claim', workshopId: w, time: '18:30' })]);
  assert.equal(r.json.results[0].status, 'review');
  assert.equal((await snap(u)).totalPoints, 0);
  const row = (await o.get('/api/org/snapshot')).json.live[w].rows[0];
  assert.equal(row.claim, at('18:30'));
  await o.post(`/api/org/attendance/${row.attendanceId}/confirm`);
  const s = await snap(u);
  assert.equal(s.totalPoints, 250);
  assert.equal(s.attendance[0].checkOut, at('18:30'));
});

test('forgotten check-out: organizer types the time', async () => {
  const { clock, u, w, o } = await scene();
  clock.now = at('09:00');
  await u.sync([u.event({ type: 'checkin', workshopId: w, code: '482915' })]);
  const pid = (await snap(u)).me.id;
  clock.now = at('22:00');
  assert.equal((await o.sync([o.event({ type: 'org_out_at', workshopId: w, personId: pid, time: '23:45' })])).json.results[0].status, 'rejected');
  const r = await o.sync([o.event({ type: 'org_out_at', workshopId: w, personId: pid, time: '16:30' })]);
  assert.equal(r.json.results[0].status, 'accepted');
  assert.equal((await snap(u)).totalPoints, 180);
});

test('organizer door control, walk-in and card, all from an offline queue', async () => {
  const { clock, u, w, o, c } = await scene();
  const pid = (await snap(u)).me.id;
  const guest = randomUUID();
  clock.now = at('19:30');
  const r = await o.sync([
    o.event({ type: 'org_in', workshopId: w, personId: pid }, { when: at('08:58') }),
    o.event({ type: 'walkin', workshopId: w, personId: guest, firstName: 'Petar', lastName: 'Bez telefona', phone: null, email: null, city: 'Beograd', gdprPaper: true, waiverPaper: true }, { when: at('09:05') }),
    o.event({ type: 'org_out', workshopId: w, personId: guest }, { when: at('13:06') }),
    o.event({ type: 'org_out', workshopId: w, personId: pid }, { when: at('19:00') }),
  ]);
  assert.deepEqual(r.json.results.map((x: any) => x.status), ['accepted', 'accepted', 'accepted', 'accepted']);
  assert.equal((await snap(u)).totalPoints, 300);
  assert.equal(c.db.get('SELECT points FROM attendance WHERE person_id = ?', guest)!.points, 100);
  const no = await o.sync([o.event({ type: 'walkin', workshopId: w, personId: randomUUID(), firstName: 'Bez', lastName: 'Saglasnosti', phone: null, email: null, city: null, gdprPaper: false, waiverPaper: false })]);
  assert.equal(no.json.results[0].status, 'rejected');
});

test('blocked participant is never let in silently by code', async () => {
  const { clock, u, w, a } = await scene();
  const pid = (await snap(u)).me.id;
  assert.equal((await a.post(`/api/admin/persons/${pid}/block`, { blocked: true, note: 'razlog' })).status, 200);
  clock.now = at('09:00');
  assert.equal((await u.sync([u.event({ type: 'checkin', workshopId: w, code: '482915' })])).json.results[0].status, 'review');
});

test('changing the scale does not rewrite past workshops', async () => {
  const { clock, u, w, a } = await scene();
  clock.now = at('09:00');
  await u.sync([u.event({ type: 'checkin', workshopId: w, code: '482915' })]);
  clock.now = at('12:10');
  await a.again();
  assert.equal((await a.put('/api/admin/settings/scale', { points: [500], dailyCap: 500 })).status, 200);
  await u.sync([u.event({ type: 'checkout', workshopId: w, code: '482915' })]);
  assert.equal((await snap(u)).totalPoints, 80);
});

test('personal work: the administrator assigns it, the organizer of that workshop marks it done', async () => {
  const { clock, u, w, o, a: adm, user, organizer, workshop } = await scene();
  const me = (await snap(u)).me;
  // Participants cannot ask for one themselves any more.
  assert.equal((await u.post('/api/me/work-wish', { on: true })).status, 404);
  assert.equal((await adm.post('/api/admin/works', { personId: me.id, workshopId: w, topic: 'Odnos sa ocem' })).status, 200);
  assert.equal((await adm.post('/api/admin/works', { personId: me.id, workshopId: w })).status, 400, 'one per workshop');
  let s = await snap(u);
  assert.equal(s.works[0].status, 'planned');
  assert.equal(s.works[0].workshopId, w);
  assert.equal(s.works[0].ordinal, 1);
  const list = (await adm.get('/api/admin/works')).json;
  assert.equal(list.planned.length, 1);
  assert.equal(list.planned[0].topic, 'Odnos sa ocem');
  // The statement is signed before the work.
  assert.equal(s.me.waiver, false);
  assert.equal((await u.post('/api/me/waiver', { accepted: true, signature: 'Ana Anić' })).status, 200);
  assert.equal((await snap(u)).me.waiver, true);
  // Only after arriving can it be marked done, and only by an organizer of that workshop.
  const k = (await o.get('/api/org/snapshot')).json.live[w].works[0];
  assert.equal(k.topic, 'Odnos sa ocem');
  assert.equal(k.badge, undefined, 'no badge any more');
  assert.equal((await o.post(`/api/org/works/${k.id}/status`, { status: 'done' })).status, 400);
  clock.now = at('09:00');
  await u.sync([u.event({ type: 'checkin', workshopId: w, code: '482915' })]);
  await adm.again();
  const other = await organizer(adm, 'lea@example.com', 'Lea Druga');
  assert.equal((await other.post(`/api/org/works/${k.id}/status`, { status: 'done' })).status, 404, 'another organizer cannot mark it');
  assert.equal((await o.post(`/api/org/works/${k.id}/status`, { status: 'done' })).status, 200);
  assert.equal((await snap(u)).works[0].status, 'done');
  // A mistake can be undone; "not done" sends it back to the administrator.
  assert.equal((await o.post(`/api/org/works/${k.id}/status`, { status: 'planned' })).status, 200);
  assert.equal((await o.post(`/api/org/works/${k.id}/status`, { status: 'waiting' })).status, 200);
  assert.equal((await adm.get('/api/admin/works')).json.unassigned.length, 1);
  // Assigning again reuses the waiting work instead of making a second one.
  const w2 = await workshop(o, { title: 'Sledeća', date: '2026-11-29', code: '739205' });
  await adm.post('/api/admin/works', { personId: me.id, workshopId: w2 });
  s = await snap(u);
  assert.deepEqual(s.works.map((x: any) => [x.ordinal, x.status, x.workshopId]), [[1, 'planned', w2]]);
  assert.equal((await adm.post(`/api/admin/works/${s.works[0].id}/cancel`)).status, 200);
  assert.equal((await snap(u)).works.length, 0);
  assert.equal((await user('x@example.com').then((x) => x.post('/api/admin/works', { personId: me.id, workshopId: w }))).status, 401, 'participants cannot assign');
});
