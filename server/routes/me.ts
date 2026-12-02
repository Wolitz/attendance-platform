import type { FastifyInstance, FastifyReply } from 'fastify';
import { cleanCustom, customOf, fields, sealCustom } from '../domain/fields.ts';
import { milestones, streaks } from '../../shared/streak.ts';
import { LEAD_KINDS, type StaffKind } from '../../shared/roles.ts';
import { orgPublic } from '../domain/org.ts';
import { z } from 'zod';
import { activeLicense, audit, bad, type Ctx, endSession, Fail, requireUser, type Session, throttle } from '../ctx.ts';
import { verifyPassword } from '../lib/crypto.ts';
import { allowedEndpoint } from '../lib/push.ts';
import { erasePerson, getPerson, phoneOf, rules, scaleAt, tiers, totals, updatePerson, waiverOk, gamification } from '../domain/people.ts';
import { listWorkshops, withVerifiers } from '../domain/workshops.ts';
import { syncEvents } from '../domain/attendance.ts';
import { legal, legalVersion } from '../domain/legal.ts';
import { certificatesOf } from '../domain/certificates.ts';
import { DAY, HOUR, MIN, localDate } from '../../shared/time.ts';
import type { Attendance, Me, Snapshot, SyncReply, Work } from '../../shared/types.ts';
import * as S from './schemas.ts';

function person(c: Ctx, s: Session) {
  const p = getPerson(c, s.personId);
  if (!p) throw new Fail(401, 'The account no longer exists.', 'signed_out');
  return p;
}
export function attendanceList(c: Ctx, personId: string): Attendance[] {
  return c.db.all(`SELECT a.*, w.title, w.city FROM attendance a LEFT JOIN workshops w ON w.id = a.workshop_id WHERE a.person_id = ? ORDER BY a.check_in DESC`, personId)
    .map((a) => ({ id: a.id, workshopId: a.workshop_id, title: a.title ?? a.label ?? 'Radionica', city: a.city ?? a.label_city ?? '', checkIn: a.check_in, checkOut: a.check_out, points: a.points, review: a.review, claim: a.claim, imported: !!a.import_batch }));
}
/** Streaks count weeks with an accepted visit recorded by the app; milestones count every visit, imported ones included. */
export function engagementOf(c: Ctx, personId: string, visits: number, now: number) {
  const g = gamification(c);
  const days = c.db.all<{ day: string }>(`SELECT DISTINCT day FROM attendance WHERE person_id = ? AND review = 'ok' AND workshop_id IS NOT NULL`, personId).map((r) => r.day);
  return { streak: g.streaks ? streaks(days, localDate(now)) : null, milestones: g.milestones.length ? milestones(visits, g.milestones) : null };
}
export function workList(c: Ctx, personId: string): Work[] {
  return c.db.all(`SELECT k.*, w.title, w.city, w.starts_at FROM works k LEFT JOIN workshops w ON w.id = k.workshop_id WHERE k.person_id = ? AND k.status <> 'cancelled' ORDER BY k.ordinal, k.created_at`, personId)
    .map((k) => ({ id: k.id, ordinal: k.ordinal, status: k.status, workshopId: k.workshop_id, workshopTitle: k.title, workshopCity: k.city, date: k.status === 'done' ? k.date ?? k.starts_at : k.starts_at, topic: c.vault.open('works.topic', k.topic_enc) }));
}
function meOf(c: Ctx, p: any): Me {
  return {
    id: p.id, firstName: p.first_name, lastName: p.last_name, email: p.email, phone: phoneOf(c, p), city: p.city, country: p.country, source: p.source, memberNo: p.member_no,
    onboarded: !!(p.phone_enc && p.city && p.source && p.gdpr_at && p.last_name) && fields(c).every((f) => !(f.required && f.ask === 'signup') || ((v) => v !== undefined && v !== '')(customOf(c, p)[f.id])), gdpr: !!p.gdpr_at, waiver: waiverOk(p, legalVersion(c, 'waiver'), legal(c).waiver.enabled),
    // A changed privacy notice is accepted again; consent given on paper counts until then.
    gdprCurrent: !!p.gdpr_at && (p.gdpr_method !== 'digital' || p.gdpr_version === legalVersion(c, 'gdpr')),
    custom: customOf(c, p),
  };
}

export function meRoutes(app: FastifyInstance, c: Ctx) {
  // The phone checks face or fingerprint against these when it unlocks organizer mode without internet.
  const passkeysOf = (accountId: string) => { const ids = c.db.all<{ id: string }>('SELECT id FROM passkeys WHERE account_id = ? ORDER BY created_at', accountId).map((r) => r.id); return { hasPasskey: ids.length > 0, passkeyIds: ids }; };
  app.get('/api/me/snapshot', async (req): Promise<Snapshot> => {
    const s = requireUser(c, req);
    const p = person(c, s);
    const now = c.now();
    const t = totals(c, p.id);
    const license = activeLicense(c, s.email);
    return {
      serverNow: now, org: orgPublic(c), me: meOf(c, p), totalPoints: t.points, visits: t.visits,
      workshops: listWorkshops(c, now - 2 * DAY, now + 180 * DAY).map((w) => withVerifiers(c, w)),
      constellators: c.db.all<{ id: string; name: string }>(`SELECT id, name FROM licenses WHERE kind IN (${LEAD_KINDS.map((k) => `'${k}'`).join(',')}) AND active = 1 ORDER BY name`),
      following: c.db.all('SELECT license_id FROM follows WHERE person_id = ?', p.id).map((r) => r.license_id),
      attendance: attendanceList(c, p.id), works: workList(c, p.id), certificates: certificatesOf(c, p.id), scale: scaleAt(c, now), tiers: tiers(c), rules: rules(c), engagement: engagementOf(c, p.id, t.visits, now),
      organizer: license ? { name: license.name, kind: license.kind as StaffKind, elevatedUntil: s.elevatedUntil, ...passkeysOf(s.accountId), hasPassword: !!s.account.password_hash } : null,
      pushKey: c.cfg.vapid?.publicKey ?? null, demo: c.cfg.demo, legal: legal(c), fields: fields(c),
    };
  });

  app.post('/api/sync', { config: { rateLimit: { max: 120, timeWindow: '1 minute' } }, bodyLimit: 256 * 1024 }, async (req): Promise<SyncReply> => {
    const s = requireUser(c, req);
    const b = S.parse(S.syncBody, req.body);
    const license = activeLicense(c, s.email);
    const results = syncEvents(c, { accountId: s.accountId, personId: s.personId, licenseId: license?.id ?? null, elevated: s.elevatedUntil > c.now() }, b.deviceId, b.clientNow, b.events);
    return { serverNow: c.now(), results };
  });

  app.post('/api/me/onboarding', async (req) => {
    const s = requireUser(c, req);
    const p = person(c, s);
    const b = S.parse(z.object({ firstName: S.name, lastName: S.name, phone: S.phone, city: S.need(60, 'Enter the city.'), country: S.country, source: S.source, gdpr: z.literal(true, '!Consent to data processing is required.'), custom: z.record(z.string(), z.unknown()).default({}) }), req.body);
    const custom = cleanCustom(c, b.custom, customOf(c, p), true, 'signup');
    c.db.tx(() => {
      c.db.update('persons', p.id, { custom_enc: sealCustom(c, custom) });
      updatePerson(c, p.id, { firstName: b.firstName, lastName: b.lastName, phone: b.phone, city: b.city, source: b.source });
      c.db.update('persons', p.id, { country: b.country, gdpr_at: c.now(), gdpr_version: legalVersion(c, 'gdpr'), gdpr_method: 'digital' });
      audit(c, s.accountId, 'consent.gdpr', p.id, { version: legalVersion(c, 'gdpr') });
    });
    return { ok: true };
  });
  app.patch('/api/me/profile', async (req) => {
    const s = requireUser(c, req);
    const { custom, ...b } = S.parse(z.object({ firstName: S.name, lastName: S.name, phone: S.phone, city: S.need(60, 'Enter the city.'), custom: z.record(z.string(), z.unknown()) }).partial(), req.body);
    const p = person(c, s);
    updatePerson(c, p.id, b);
    if (custom) c.db.update('persons', p.id, { custom_enc: sealCustom(c, cleanCustom(c, custom, customOf(c, p), false, 'profile')) });
    return { ok: true };
  });

  // The statement is signed before a first personal work, which the administrator assigns.
  // Accepting a privacy notice that changed since the first consent.
  app.post('/api/me/consent', async (req) => {
    const s = requireUser(c, req);
    S.parse(z.object({ gdpr: z.literal(true, '!Consent to data processing is required.') }), req.body);
    const p = person(c, s);
    c.db.update('persons', p.id, { gdpr_at: c.now(), gdpr_version: legalVersion(c, 'gdpr'), gdpr_method: 'digital' });
    audit(c, s.accountId, 'consent.gdpr', p.id, { version: legalVersion(c, 'gdpr') });
    return { ok: true };
  });
  app.post('/api/me/waiver', async (req) => {
    const s = requireUser(c, req);
    const p = person(c, s);
    const b = S.parse(z.object({ signature: S.name, accepted: z.literal(true, '!Confirm that you accept the statement.') }), req.body);
    if (waiverOk(p, legalVersion(c, 'waiver'), legal(c).waiver.enabled)) return { ok: true };
    c.db.update('persons', p.id, { waiver_at: c.now(), waiver_version: legalVersion(c, 'waiver'), waiver_method: 'digital', waiver_name: b.signature });
    audit(c, s.accountId, 'consent.waiver', p.id, { version: legalVersion(c, 'waiver') });
    return { ok: true };
  });

  app.post('/api/me/follow', async (req) => {
    const s = requireUser(c, req);
    const b = S.parse(z.object({ licenseId: S.id, on: z.boolean() }), req.body);
    if (b.on) {
      if (!c.db.get(`SELECT 1 FROM licenses WHERE id = ? AND kind IN (${LEAD_KINDS.map((k) => `'${k}'`).join(',')}) AND active = 1`, b.licenseId)) throw bad('That facilitator does not exist.');
      c.db.run('INSERT OR IGNORE INTO follows (person_id, license_id) VALUES (?, ?)', s.personId, b.licenseId);
    } else c.db.run('DELETE FROM follows WHERE person_id = ? AND license_id = ?', s.personId, b.licenseId);
    return { ok: true };
  });
  app.post('/api/me/push', async (req) => {
    const s = requireUser(c, req);
    const b = S.parse(z.object({ endpoint: z.string().max(600), keys: z.object({ p256dh: z.string().max(120), auth: z.string().max(60) }) }), req.body);
    if (!allowedEndpoint(b.endpoint)) throw bad('That notification service is not supported.');
    c.db.tx(() => {
      c.db.run('DELETE FROM push_subs WHERE endpoint = ?', b.endpoint);
      c.db.insert('push_subs', { endpoint: b.endpoint, account_id: s.accountId, p256dh: b.keys.p256dh, auth: b.keys.auth, created_at: c.now() });
      c.db.run('DELETE FROM push_subs WHERE account_id = ? AND endpoint NOT IN (SELECT endpoint FROM push_subs WHERE account_id = ? ORDER BY created_at DESC LIMIT 5)', s.accountId, s.accountId);
    });
    return { ok: true };
  });

  // GDPR: access and erasure
  app.get('/api/me/export', async (req, reply: FastifyReply) => {
    const s = requireUser(c, req);
    const p = person(c, s);
    throttle(c, `export|${s.accountId}`, 10, HOUR);
    reply.header('content-disposition', 'attachment; filename="moji-podaci.json"');
    return {
      profil: meOf(c, p), saglasnosti: { gdpr: [p.gdpr_at, p.gdpr_version, p.gdpr_method], izjava: [p.waiver_at, p.waiver_version, p.waiver_method, p.waiver_name] },
      ukupno: totals(c, p.id), prisustvo: attendanceList(c, p.id), radovi: workList(c, p.id),
      korekcije: c.db.all('SELECT amount, visits, reason, created_at FROM adjustments WHERE person_id = ?', p.id),
      pratim: c.db.all('SELECT l.name FROM follows f JOIN licenses l ON l.id = f.license_id WHERE f.person_id = ?', p.id).map((r) => r.name),
      zapisi: c.db.all('SELECT type, at, status, message FROM events WHERE account_id = ? ORDER BY at', s.accountId),
      izvezeno: new Date(c.now()).toISOString(),
    };
  });
  app.post('/api/me/delete', async (req, reply) => {
    const s = requireUser(c, req);
    const b = S.parse(z.object({ confirm: z.union([z.literal('DELETE'), z.literal('OBRIŠI'), z.literal('ОБРИШИ')], '!Type DELETE to confirm.'), password: z.string().max(200).optional() }), req.body);
    throttle(c, `delete|${s.accountId}`, 6, HOUR);
    if (s.account.password_hash) { if (!b.password || !(await verifyPassword(s.account.password_hash, b.password))) throw new Fail(401, 'The password is not correct.', 'bad_login'); }
    else if (c.now() - s.createdAt > 10 * MIN) throw new Fail(403, 'Sign out and in again, then delete the account straight away.', 'fresh_login');
    const l = activeLicense(c, s.email);
    if (l) throw bad('You have a staff role. Ask the administrator to remove it first.');
    c.db.tx(() => { erasePerson(c, s.personId); audit(c, 'self', 'person.erased', s.personId); });
    endSession(c, req, reply, 'app');
    return { ok: true };
  });
}
