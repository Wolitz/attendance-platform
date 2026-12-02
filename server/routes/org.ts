import { randomUUID } from 'node:crypto';
import { createSeries, endSeries, firstSession, seriesOf, updateSeries } from '../domain/series.ts';
import { LEAD_KINDS, type StaffKind } from '../../shared/roles.ts';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { audit, bad, type Ctx, notFound, requireOrganizer, throttle } from '../ctx.ts';
import { notifyFollowers } from '../lib/push.ts';
import { fullName, getPerson, phoneOf, scaleAt, searchKey, updatePerson, waiverOk } from '../domain/people.ts';
import { canManage, createWorkshop, listWorkshops, managed, regenerateCodes, revealCodes, updateWorkshop, withVerifiers, rotateKey } from '../domain/workshops.ts';
import { attendanceOf, checkOutAt, editTimes, liveRows, setReview, todayWorks } from '../domain/attendance.ts';
import { legal, legalVersion } from '../domain/legal.ts';
import { isMemberNo } from '../../shared/code.ts';
import { addDays, DAY, departureInstant, formatDay, HOUR, localDate, localTime, zonedToUtc } from '../../shared/time.ts';
import { sha256 } from '../lib/crypto.ts';
import type { OrgReply, OrgSnapshot, OrgWorkshop, RosterPerson } from '../../shared/types.ts';
import type { Row } from '../db.ts';
import * as S from './schemas.ts';

const rosterOf = (c: Ctx) => { const v = legalVersion(c, 'waiver'), on = legal(c).waiver.enabled; return (p: Row): RosterPerson => ({ id: p.id, name: fullName(p), memberNo: p.member_no, blocked: !!p.blocked, waiver: waiverOk(p, v, on), gdpr: p.gdpr_at !== null }); };

export function orgRoutes(app: FastifyInstance, c: Ctx) {
  app.get('/api/org/snapshot', async (req): Promise<OrgReply> => {
    const s = requireOrganizer(c, req);
    const { have } = S.parse(z.object({ have: z.string().max(64).default('') }), req.query);
    const now = c.now();
    const mine = listWorkshops(c, now - 7 * DAY, now + 180 * DAY).filter((w) => canManage(c, w, s.license.id));
    const workshops: OrgWorkshop[] = mine.map((w) => ({
      ...withVerifiers(c, w), ...revealCodes(c, w.id), rotateKey: rotateKey(c, w.id), staff: c.db.all('SELECT license_id FROM workshop_staff WHERE workshop_id = ?', w.id).map((r) => r.license_id),
    }));
    const live: OrgSnapshot['live'] = {};
    for (const w of mine) if (w.starts_at < now + DAY) live[w.id] = { rows: liveRows(c, w.id), works: todayWorks(c, w.id) };
    // The door list works offline, so it carries the minimum: name, number and flags. No phones, no emails.
    // It is only handed out when a workshop of theirs is near.
    const near = mine.some((w) => w.status === 'published' && w.starts_at < now + 36 * HOUR && w.ends_at > now - 12 * HOUR);
    const roster = near ? c.db.all('SELECT * FROM persons WHERE deleted_at IS NULL ORDER BY search').map(rosterOf(c)) : [];
    const rosterVersion = sha256(JSON.stringify(roster)).slice(0, 16);
    return {
      serverNow: now, licenseId: s.license.id, name: s.license.name, workshops, live, rosterVersion, roster: have === rosterVersion ? null : roster, scale: scaleAt(c, now),
      constellators: c.db.all<{ id: string; name: string }>(`SELECT id, name FROM licenses WHERE kind IN (${LEAD_KINDS.map((k) => `'${k}'`).join(',')}) AND active = 1 ORDER BY name`), kind: s.license.kind as StaffKind,
      team: c.db.all<{ id: string; name: string }>(`SELECT id, name FROM licenses WHERE active = 1 ORDER BY name`),
      programs: c.db.all<{ id: string; name: string; color: string }>('SELECT id, name, color FROM programs WHERE archived = 0 ORDER BY name'),
    };
  });

  app.get('/api/org/search', async (req) => {
    const s = requireOrganizer(c, req);
    throttle(c, `search|${s.accountId}`, 300, 10 * 60_000);
    const { q } = S.parse(z.object({ q: z.string().max(60) }), req.query);
    const digits = q.replace(/\s/g, '');
    if (isMemberNo(digits)) return c.db.all('SELECT * FROM persons WHERE member_no = ? AND deleted_at IS NULL', digits).map(rosterOf(c));
    const key = searchKey(q).replace(/[%_\\]/g, '');
    if (key.length < 2) return [];
    return c.db.all(`SELECT * FROM persons WHERE deleted_at IS NULL AND (search LIKE ? OR search LIKE ?) ORDER BY search LIMIT 20`, `${key}%`, `% ${key}%`).map(rosterOf(c));
  });

  // ───────────── workshops ─────────────
  const instants = (b: z.infer<typeof S.workshop>, day = 0) => {
    const d = addDays(b.date, day);
    const startsAt = zonedToUtc(d, b.start);
    let endsAt = zonedToUtc(d, b.end);
    if (endsAt <= startsAt) endsAt = zonedToUtc(addDays(d, 1), b.end);
    return { startsAt, endsAt };
  };
  app.post('/api/org/workshops', async (req) => {
    const s = requireOrganizer(c, req, { action: 'session.create' });
    const b = S.parse(S.workshop.extend({ days: z.number().int().min(1).max(3).default(1), exit: z.boolean().default(false), rotate: z.boolean().default(false), programId: S.id.nullable().default(null) }), req.body);
    throttle(c, `publish|${s.accountId}`, 40, DAY);
    if (instants(b).endsAt < c.now()) throw bad('That time is in the past.');
    const groupId = b.days > 1 ? randomUUID() : null;
    const ids: string[] = [];
    for (let d = 0; d < b.days; d++) {
      // Every day gets its own generated code.
      ids.push(await createWorkshop(c, { ...b, ...instants(b, d), groupId, exit: b.exit, rotate: b.rotate, programId: b.programId, title: b.days > 1 ? `${b.title}, dan ${d + 1}` : b.title }, s.license.id));
      audit(c, s.license.id, 'workshop.create', ids[d]);
    }
    const who = c.db.get('SELECT name FROM licenses WHERE id = ?', b.constellatorId)!.name;
    void notifyFollowers(c, b.constellatorId, { title: `Nova radionica: ${b.city}`, body: `${who}, ${formatDay(instants(b).startsAt)} u ${b.start}`, url: '/' }).catch((e) => c.log.error({ err: e }, 'push'));
    return { ids, codes: ids.map((id) => revealCodes(c, id)) };
  });
  // ───────────── recurring series ─────────────
  const seriesBody = S.workshop.omit({ date: true }).extend({
    from: S.date, until: S.date, weekdays: z.array(z.number().int().min(0).max(6)).min(1).max(7),
    exit: z.boolean().default(false), rotate: z.boolean().default(false), programId: S.id.nullable().default(null),
  });
  const split = (b: z.infer<typeof seriesBody>) => ({
    rule: { weekdays: [...new Set(b.weekdays)].sort(), start: b.start, end: b.end, from: b.from, until: b.until },
    details: { title: b.title, city: b.city, venue: b.venue, address: b.address, note: b.note, constellatorId: b.constellatorId, staff: b.staff, programId: b.programId, rotate: b.rotate, exit: b.exit },
  });
  const mySeries = (id: string, licenseId: string) => {
    const s = seriesOf(c, id);
    const first = firstSession(c, id);
    if (!(s.row.created_by === licenseId || s.details.constellatorId === licenseId || (first && canManage(c, first, licenseId)))) throw notFound();
    return s;
  };
  app.post('/api/org/series', async (req) => {
    const s = requireOrganizer(c, req, { action: 'session.create' });
    throttle(c, `publish|${s.accountId}`, 40, DAY);
    const { rule, details } = split(S.parse(seriesBody, req.body));
    return createSeries(c, rule, details, s.license.id);
  });
  app.get<{ Params: { id: string } }>('/api/org/series/:id', async (req) => {
    const s = requireOrganizer(c, req);
    const { row, rule, details } = mySeries(req.params.id, s.license.id);
    return { id: row.id, rule, details, endedAt: row.ended_at };
  });
  app.patch<{ Params: { id: string } }>('/api/org/series/:id', async (req) => {
    const s = requireOrganizer(c, req, { action: 'session.edit' });
    mySeries(req.params.id, s.license.id);
    const { rule, details } = split(S.parse(seriesBody, req.body));
    return updateSeries(c, req.params.id, rule, details, s.license.id);
  });
  app.post<{ Params: { id: string } }>('/api/org/series/:id/end', async (req) => {
    const s = requireOrganizer(c, req, { action: 'session.edit' });
    mySeries(req.params.id, s.license.id);
    return endSeries(c, req.params.id, s.license.id);
  });

  app.patch<{ Params: { id: string } }>('/api/org/workshops/:id', async (req) => {
    const s = requireOrganizer(c, req, { action: 'session.edit' });
    const w = managed(c, req.params.id, s.license.id);
    const b = S.parse(S.workshop, req.body);
    updateWorkshop(c, w.id, { ...b, ...instants(b) });
    audit(c, s.license.id, 'workshop.update', w.id);
    return { ok: true };
  });
  app.post<{ Params: { id: string } }>('/api/org/workshops/:id/codes', async (req) => {
    const s = requireOrganizer(c, req, { action: 'session.edit' });
    const w = managed(c, req.params.id, s.license.id);
    const b = S.parse(z.object({ renew: z.boolean(), exit: z.boolean(), rotate: z.boolean().optional() }), req.body);
    const out = await regenerateCodes(c, w.id, b.renew, b.exit, b.rotate);
    audit(c, s.license.id, 'workshop.codes', w.id, { renew: b.renew, exit: b.exit, rotate: b.rotate });
    return out;
  });
  app.post<{ Params: { id: string } }>('/api/org/workshops/:id/cancel', async (req) => {
    const s = requireOrganizer(c, req, { action: 'session.edit' });
    const w = managed(c, req.params.id, s.license.id);
    if (c.db.get('SELECT 1 FROM attendance WHERE workshop_id = ?', w.id)) throw bad('A session with checked-in participants cannot be cancelled.');
    c.db.tx(() => {
      c.db.run(`UPDATE workshops SET status = 'cancelled' WHERE id = ?`, w.id);
      // Planned personal works go back to the waiting list instead of disappearing.
      for (const k of c.db.all(`SELECT * FROM works WHERE workshop_id = ? AND status = 'planned'`, w.id)) {
        const hasWaiting = c.db.get(`SELECT 1 FROM works WHERE person_id = ? AND status = 'waiting'`, k.person_id);
        c.db.update('works', k.id, { status: hasWaiting ? 'cancelled' : 'waiting', workshop_id: null, updated_at: c.now() });
      }
      audit(c, s.license.id, 'workshop.cancel', w.id);
    });
    return { ok: true };
  });

  // ───────────── attendance ─────────────
  const record = (aid: string, licenseId: string) => {
    const a = c.db.get('SELECT * FROM attendance WHERE id = ?', aid);
    if (!a || !a.workshop_id) throw notFound();
    return { a, w: managed(c, a.workshop_id, licenseId) };
  };
  app.post<{ Params: { id: string } }>('/api/org/attendance/:id/confirm', async (req) => {
    const s = requireOrganizer(c, req);
    const { a, w } = record(req.params.id, s.license.id);
    if (a.claim !== null && a.check_out === null) {
      c.db.tx(() => {
        const r = checkOutAt(c, w, a.person_id, localTime(a.claim), s.license.id);
        if (r.status === 'rejected') throw bad(r.message);
        audit(c, s.license.id, 'attendance.claim_confirmed', a.id);
      });
    } else setReview(c, a, 'ok', s.license.id);
    return { ok: true };
  });
  app.post<{ Params: { id: string } }>('/api/org/attendance/:id/reject', async (req) => {
    const s = requireOrganizer(c, req);
    setReview(c, record(req.params.id, s.license.id).a, 'rejected', s.license.id);
    return { ok: true };
  });
  app.patch<{ Params: { id: string } }>('/api/org/attendance/:id', async (req) => {
    const s = requireOrganizer(c, req);
    const { a, w } = record(req.params.id, s.license.id);
    const b = S.parse(z.object({ in: S.time, out: S.time.nullable() }), req.body);
    const day = localDate(w.starts_at);
    // Keep the recorded seconds when the typed minute did not change.
    let inAt = localTime(a.check_in) === b.in ? (a.check_in as number) : zonedToUtc(day, b.in);
    // An arrival typed after midnight belongs to the next day only when the workshop itself runs past midnight.
    if (inAt < w.starts_at - 12 * HOUR && localDate(w.ends_at) !== day) inAt = zonedToUtc(addDays(day, 1), b.in);
    const outAt = b.out === null ? null : a.check_out !== null && localTime(a.check_out) === b.out ? (a.check_out as number) : departureInstant(inAt, b.out);
    editTimes(c, w, a, inAt, outAt, s.license.id);
    return { ok: true };
  });
  // ───────────── people ─────────────
  // Organizers may correct only people connected to their workshops.
  const connected = (pid: string, licenseId: string) => {
    const p = getPerson(c, pid);
    if (!p) throw notFound();
    const ok = c.db.get(`SELECT 1 FROM workshops w WHERE (w.constellator_id = ?1 OR w.created_by = ?1 OR EXISTS (SELECT 1 FROM workshop_staff t WHERE t.workshop_id = w.id AND t.license_id = ?1))
      AND (EXISTS (SELECT 1 FROM attendance a WHERE a.workshop_id = w.id AND a.person_id = ?2) OR EXISTS (SELECT 1 FROM works k WHERE k.workshop_id = w.id AND k.person_id = ?2))`, licenseId, pid);
    if (!ok) throw bad('This participant has not been to your session yet.', 'not_connected');
    return p;
  };
  app.patch<{ Params: { id: string } }>('/api/org/persons/:id', async (req) => {
    const s = requireOrganizer(c, req);
    const p = connected(req.params.id, s.license.id);
    const b = S.parse(z.object({ firstName: S.name, lastName: S.name, phone: S.phone }).partial(), req.body);
    updatePerson(c, p.id, b);
    audit(c, s.license.id, 'person.update', p.id, { fields: Object.keys(b) });
    return { ok: true };
  });
  app.post<{ Params: { id: string } }>('/api/org/persons/:id/waiver-paper', async (req) => {
    const s = requireOrganizer(c, req);
    const p = connected(req.params.id, s.license.id);
    c.db.update('persons', p.id, { waiver_at: c.now(), waiver_version: legalVersion(c, 'waiver'), waiver_method: 'paper', waiver_name: fullName(p) });
    audit(c, s.license.id, 'consent.waiver_paper', p.id);
    return { ok: true };
  });
  app.post<{ Params: { id: string } }>('/api/org/persons/:id/phone', async (req) => {
    const s = requireOrganizer(c, req);
    const p = getPerson(c, req.params.id);
    if (!p) throw notFound();
    // Numbers are shown one at a time, only for the waiting list or own participants, and every look is logged.
    if (!c.db.get(`SELECT 1 FROM works WHERE person_id = ? AND status IN ('waiting','planned')`, p.id)) connected(p.id, s.license.id);
    throttle(c, `phone|${s.accountId}`, 60, HOUR);
    audit(c, s.license.id, 'person.phone_viewed', p.id);
    return { phone: phoneOf(c, p) };
  });

  // ───────────── personal works ─────────────
  app.post<{ Params: { id: string } }>('/api/org/works/:id/status', async (req) => {
    const s = requireOrganizer(c, req);
    const b = S.parse(z.object({ status: z.enum(['done', 'planned', 'waiting']) }), req.body);
    c.db.tx(() => {
      const k = c.db.get('SELECT * FROM works WHERE id = ?', req.params.id);
      if (!k?.workshop_id) throw notFound();
      const w = managed(c, k.workshop_id, s.license.id);
      if (b.status === 'planned' ? k.status !== 'done' : k.status !== 'planned') throw bad(b.status === 'planned' ? 'The assignment is not marked as done.' : 'Only a planned assignment can be changed.');
      if (b.status === 'done' && !attendanceOf(c, w.id, k.person_id)) throw bad('The participant is not checked in at this session.');
      if (b.status === 'waiting' && c.db.get(`SELECT 1 FROM works WHERE person_id = ? AND status = 'waiting'`, k.person_id)) throw bad('The participant is already waiting for a next assignment.');
      c.db.update('works', k.id, { status: b.status, date: b.status === 'done' ? w.starts_at : null, updated_at: c.now(), ...(b.status === 'waiting' ? { workshop_id: null } : {}) });
      audit(c, s.license.id, b.status === 'planned' ? 'work.undone' : `work.${b.status}`, k.id);
    });
    return { ok: true };
  });
}
