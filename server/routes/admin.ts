import { randomBytes, randomUUID } from 'node:crypto';
import { currentT } from '../i18n.ts';
import { customOf, fields, saveFields } from '../domain/fields.ts';
import { validGamification } from '../../shared/streak.ts';
import { tr } from '../i18n.ts';
import { legal, legalVersion, saveLegal } from '../domain/legal.ts';
import { toStaffKind } from '../../shared/roles.ts';
import { orgPublic, orgSettings, saveLogo, saveOrgSettings } from '../domain/org.ts';
import { LOCALES } from '../../shared/i18n/index.ts';
import type { FastifyInstance, FastifyReply } from 'fastify';
import type { SQLInputValue } from 'node:sqlite';
import { z } from 'zod';
import { audit, bad, type Ctx, endSession, Fail, notFound, requireAdmin, startSession, throttle, unthrottle, verifyAudit } from '../ctx.ts';
import { base32, fakeVerify, fromBase32, verifyPassword, verifyTotp } from '../lib/crypto.ts';
import { toCsv, toXlsx, type Cell, type Column } from '../lib/excel.ts';
import { commitImport, planImport, templateWorkbook, undoImport, type Plan } from '../domain/import.ts';
import { erasePerson, fullName, getPerson, phoneOf, rules, saveSetting, scaleAt, searchKey, tiers, totals, updatePerson, waiverOk, gamification } from '../domain/people.ts';
import { getWorkshop } from '../domain/workshops.ts';
import { liveRows } from '../domain/attendance.ts';
import { attendanceList, workList } from './me.ts';
import { certificatesOf } from '../domain/certificates.ts';
import { validScale } from '../../shared/scoring.ts';
import { DAY, formatDate, formatDuration, HOUR, localTime, MIN } from '../../shared/time.ts';
import type { Row } from '../db.ts';
import * as S from './schemas.ts';

const TOTALS = `(SELECT COALESCE(SUM(points),0) FROM attendance a WHERE a.person_id = p.id AND a.review = 'ok') + (SELECT COALESCE(SUM(amount),0) FROM adjustments j WHERE j.person_id = p.id) AS points,
  (SELECT COUNT(*) FROM attendance a WHERE a.person_id = p.id AND a.review = 'ok') + (SELECT COALESCE(SUM(visits),0) FROM adjustments j WHERE j.person_id = p.id) AS visits`;
const PAGE = 50;

export function adminRoutes(app: FastifyInstance, c: Ctx) {
  const tight = { config: { rateLimit: { max: 15, timeWindow: '10 minutes' } } };
  const plans = new Map<string, { plan: Plan; by: string; exp: number }>();

  // ───────────── sign-in: password, plus the authenticator code once it is turned on ─────────────
  app.post('/api/admin/login', tight, async (req, reply) => {
    const b = S.parse(z.object({ email: S.email, password: z.string().max(200), totp: z.string().regex(/^\d{6}$/, '!Kod iz aplikacije ima 6 cifara.').optional() }), req.body);
    throttle(c, `admin|${b.email}|${req.ip}`, 6, 15 * MIN);
    throttle(c, `admin|${b.email}`, 20, HOUR);
    const a = c.db.get(`SELECT * FROM accounts WHERE email = ? AND role = 'admin'`, b.email);
    const okPw = a?.password_hash ? await verifyPassword(a.password_hash, b.password) : await fakeVerify(b.password);
    const no = new Fail(401, 'The sign-in details are not correct.', 'bad_login');
    if (!a || !okPw) throw no;
    if (a.totp_enc) {
      // Only someone who already knows the password learns that a code is needed.
      if (!b.totp) throw new Fail(401, 'Enter the code from your authenticator app.', 'totp_required');
      const step = verifyTotp(fromBase32(c.vault.open('accounts.totp', a.totp_enc)!), b.totp, a.totp_last_step, c.now());
      if (step === null) { audit(c, a.id, 'admin.login_failed', null, { stage: 'totp' }); throw no; }
      c.db.run('UPDATE accounts SET totp_last_step = ? WHERE id = ?', step, a.id);
    }
    unthrottle(c, `admin|${b.email}|${req.ip}`);
    endSession(c, req, reply, 'admin');
    startSession(c, reply, a.id, 'admin', req.headers['user-agent']);
    audit(c, a.id, 'admin.login', null, { totp: !!a.totp_enc });
    return { ok: true };
  });
  app.post('/api/admin/logout', async (req, reply) => { endSession(c, req, reply, 'admin'); return { ok: true }; });
  app.get('/api/admin/me', async (req) => {
    const s = requireAdmin(c, req, true);
    return { email: s.email, brand: orgPublic(c).name, org: orgPublic(c), demo: c.cfg.demo, serverNow: c.now(), totp: !!s.account.totp_enc, totpRequired: c.cfg.adminTotp };
  });

  // Two-step sign-in is switched on by the administrator: a new key is shown once, and only a correct code from it turns it on.
  app.post('/api/admin/totp/start', tight, async (req) => {
    const s = requireAdmin(c, req, true);
    if (s.account.totp_enc) throw bad('Two-step sign-in is already on.');
    const secret = base32(randomBytes(20));
    c.db.run(`DELETE FROM pending WHERE purpose = 'totp' AND email = ?`, s.email);
    c.db.insert('pending', { id: randomUUID(), purpose: 'totp', email: s.email, code_hash: '', payload_enc: c.vault.seal('pending.totp', secret), expires_at: c.now() + 15 * MIN });
    return { secret, uri: `otpauth://totp/${encodeURIComponent(orgPublic(c).name)}:${encodeURIComponent(s.email)}?secret=${secret}&issuer=${encodeURIComponent(orgPublic(c).name)}` };
  });
  app.post('/api/admin/totp/enable', tight, async (req) => {
    const s = requireAdmin(c, req, true);
    const b = S.parse(z.object({ totp: z.string().regex(/^\d{6}$/, '!Kod iz aplikacije ima 6 cifara.') }), req.body);
    const p = c.db.get(`SELECT * FROM pending WHERE purpose = 'totp' AND email = ? AND expires_at > ?`, s.email, c.now());
    if (!p) throw bad('The key has expired. Start again.');
    const secret = c.vault.open('pending.totp', p.payload_enc)!;
    const step = verifyTotp(fromBase32(secret), b.totp, 0, c.now());
    if (step === null) throw bad('The code is not correct. Check that the clock on your phone is right.');
    c.db.tx(() => {
      c.db.run('UPDATE accounts SET totp_enc = ?, totp_last_step = ? WHERE id = ?', c.vault.seal('accounts.totp', secret), step, s.accountId);
      c.db.run('DELETE FROM pending WHERE id = ?', p.id);
      audit(c, s.accountId, 'admin.totp_on');
    });
    return { ok: true };
  });
  app.post('/api/admin/totp/disable', tight, async (req) => {
    const s = requireAdmin(c, req);
    const b = S.parse(z.object({ password: z.string().max(200) }), req.body);
    if (c.cfg.adminTotp) throw bad('Two-step sign-in is required on this server.', 'totp_required_here');
    if (!s.account.password_hash || !(await verifyPassword(s.account.password_hash, b.password))) throw new Fail(401, 'The password is not correct.', 'bad_login');
    c.db.run('UPDATE accounts SET totp_enc = NULL, totp_last_step = 0 WHERE id = ?', s.accountId);
    audit(c, s.accountId, 'admin.totp_off');
    return { ok: true };
  });

  // ───────────── overview ─────────────
  app.get('/api/admin/overview', async (req) => {
    requireAdmin(c, req);
    const now = c.now(), n = (sql: string, ...a: SQLInputValue[]) => c.db.get(sql, ...a)!.n as number;
    return {
      people: n('SELECT COUNT(*) n FROM persons WHERE deleted_at IS NULL'), newPeople: n('SELECT COUNT(*) n FROM persons WHERE deleted_at IS NULL AND created_at > ?', now - 30 * DAY),
      prevNewPeople: n('SELECT COUNT(*) n FROM persons WHERE deleted_at IS NULL AND created_at > ? AND created_at <= ?', now - 60 * DAY, now - 30 * DAY),
      visits: n(`SELECT COUNT(*) n FROM attendance WHERE review = 'ok' AND check_in > ?`, now - 30 * DAY), prevVisits: n(`SELECT COUNT(*) n FROM attendance WHERE review = 'ok' AND check_in > ? AND check_in <= ?`, now - 60 * DAY, now - 30 * DAY),
      inside: n(`SELECT COUNT(*) n FROM attendance a JOIN workshops w ON w.id = a.workshop_id WHERE a.check_out IS NULL AND a.review = 'ok' AND w.ends_at > ?`, now), works: n(`SELECT COUNT(*) n FROM works k JOIN workshops w ON w.id = k.workshop_id WHERE k.status = 'planned' AND w.ends_at > ?`, now),
      pending: n(`SELECT COUNT(*) n FROM attendance WHERE review = 'pending' OR (claim IS NOT NULL AND check_out IS NULL)`),
      open: n(`SELECT COUNT(*) n FROM attendance a JOIN workshops w ON w.id = a.workshop_id WHERE a.check_out IS NULL AND a.review <> 'rejected' AND w.ends_at < ?`, now),
      upcoming: workshopRows('w.ends_at >= ? AND w.status = \'published\' ORDER BY w.starts_at LIMIT 6', now),
      weeks: weekly(now),
      // Engagement: who keeps coming.
      active30: n(`SELECT COUNT(DISTINCT person_id) n FROM attendance WHERE review = 'ok' AND check_in > ?`, now - 30 * DAY),
      active90: n(`SELECT COUNT(DISTINCT person_id) n FROM attendance WHERE review = 'ok' AND check_in > ?`, now - 90 * DAY),
      returning90: n(`SELECT COUNT(*) n FROM (SELECT person_id FROM attendance WHERE review = 'ok' AND check_in > ? GROUP BY person_id HAVING COUNT(*) >= 2)`, now - 90 * DAY),
      // The last finished sessions: how many came and how long they stayed.
      recent: c.db.all(`SELECT w.id, w.title, w.city, w.starts_at, p.name program, p.color program_color, COUNT(a.id) visits,
          AVG(CASE WHEN a.check_out IS NOT NULL THEN (a.check_out - a.check_in) / 60000.0 END) avg_min, COALESCE(SUM(a.points), 0) points
        FROM workshops w LEFT JOIN programs p ON p.id = w.program_id LEFT JOIN attendance a ON a.workshop_id = w.id AND a.review = 'ok'
        WHERE w.ends_at < ? AND w.status = 'published' GROUP BY w.id ORDER BY w.starts_at DESC LIMIT 8`, now)
        .map((r) => ({ id: r.id, title: r.title, city: r.city, startsAt: r.starts_at, program: r.program, programColor: r.program_color, visits: r.visits, avgMinutes: r.avg_min === null ? null : Math.round(r.avg_min), points: r.points })),
      programs: c.db.all(`SELECT p.name label, p.color, COUNT(a.id) n FROM programs p JOIN workshops w ON w.program_id = p.id JOIN attendance a ON a.workshop_id = w.id AND a.review = 'ok'
        WHERE a.check_in > ? GROUP BY p.id ORDER BY n DESC LIMIT 8`, now - 90 * DAY).map((r) => ({ label: r.label, n: r.n })),
    };
  });
  const workshopRows = (where: string, ...args: SQLInputValue[]) => c.db.all(`SELECT w.*, l.name AS constellator, (SELECT COUNT(*) FROM attendance a WHERE a.workshop_id = w.id AND a.review <> 'rejected') AS total,
      (SELECT COUNT(*) FROM attendance a WHERE a.workshop_id = w.id AND a.check_out IS NULL AND a.review <> 'rejected') AS open, (SELECT COUNT(*) FROM attendance a WHERE a.workshop_id = w.id AND a.review = 'pending') AS pending,
      (SELECT COALESCE(SUM(points),0) FROM attendance a WHERE a.workshop_id = w.id AND a.review = 'ok') AS points
      FROM workshops w JOIN licenses l ON l.id = w.constellator_id WHERE ${where}`, ...args)
    .map((w) => ({ id: w.id, title: w.title, city: w.city, venue: w.venue, startsAt: w.starts_at, endsAt: w.ends_at, constellator: w.constellator, status: w.status, total: w.total, open: w.open, pending: w.pending, points: w.points }));
  const weekly = (now: number) => {
    const weeks = Array.from({ length: 12 }, (_, i) => ({ from: now - (12 - i) * 7 * DAY, visits: 0 }));
    for (const a of c.db.all(`SELECT check_in FROM attendance WHERE review = 'ok' AND check_in > ?`, weeks[0].from)) { const i = Math.floor((a.check_in - weeks[0].from) / (7 * DAY)); if (weeks[i]) weeks[i].visits++; }
    return weeks;
  };

  // ───────────── people ─────────────
  const SORT: Record<string, string> = { name: 'p.search', points: 'points DESC, p.search', visits: 'visits DESC, p.search', newest: 'p.created_at DESC' };
  const filter = z.object({ page: z.coerce.number().int().min(0).max(10_000).default(0), q: z.string().max(80).default(''), city: z.string().max(60).default(''), flag: z.enum(['', 'blocked', 'nogdpr', 'nowaiver', 'work']).default(''), sort: z.enum(['name', 'points', 'visits', 'newest']).default('name') });
  function where(f: z.infer<typeof filter>): [string, SQLInputValue[]] {
    const w = ['p.deleted_at IS NULL'], a: SQLInputValue[] = [];
    const key = searchKey(f.q).replace(/[%_\\]/g, ''), digits = f.q.replace(/\s/g, '');
    if (key) {
      if (/^\d{4,8}$/.test(digits)) { w.push('p.member_no LIKE ?'); a.push(`${digits}%`); }
      else { w.push('(p.search LIKE ? OR p.email LIKE ?)'); a.push(`%${key}%`, `%${f.q.trim().toLowerCase().replace(/[%_\\]/g, '')}%`); }
    }
    if (f.city) { w.push('p.city = ?'); a.push(f.city); }
    if (f.flag === 'blocked') w.push('p.blocked = 1');
    if (f.flag === 'nogdpr') w.push('p.gdpr_at IS NULL');
    if (f.flag === 'nowaiver') w.push('p.waiver_at IS NULL');
    if (f.flag === 'work') w.push(`EXISTS (SELECT 1 FROM works k WHERE k.person_id = p.id AND k.status = 'planned')`);
    return [w.join(' AND '), a];
  }
  const rowOf = (p: Row) => ({
    id: p.id, memberNo: p.member_no, firstName: p.first_name, lastName: p.last_name, city: p.city, country: p.country, phone: phoneOf(c, p), email: p.email, source: p.source,
    gdpr: p.gdpr_at !== null, waiver: waiverOk(p, legalVersion(c, 'waiver'), legal(c).waiver.enabled), blocked: !!p.blocked, points: p.points, visits: p.visits, createdAt: p.created_at,
  });
  app.get('/api/admin/persons', async (req) => {
    requireAdmin(c, req);
    const f = S.parse(filter, req.query);
    const [w, a] = where(f);
    return {
      total: c.db.get(`SELECT COUNT(*) n FROM persons p WHERE ${w}`, ...a)!.n, pageSize: PAGE,
      rows: c.db.all(`SELECT p.*, ${TOTALS} FROM persons p WHERE ${w} ORDER BY ${SORT[f.sort]} LIMIT ${PAGE} OFFSET ?`, ...a, f.page * PAGE).map(rowOf),
      cities: c.db.all('SELECT DISTINCT city FROM persons WHERE city IS NOT NULL AND deleted_at IS NULL ORDER BY city').map((r) => r.city),
    };
  });
  const person = (id: string) => { const p = getPerson(c, id); if (!p) throw notFound(); return p; };
  app.get<{ Params: { id: string } }>('/api/admin/persons/:id', async (req) => {
    requireAdmin(c, req);
    const p = person(req.params.id);
    return {
      ...rowOf({ ...p, ...totals(c, p.id) }), blockNote: c.vault.open('persons.block_note', p.block_note_enc), hasAccount: !!c.db.get('SELECT 1 FROM accounts WHERE person_id = ?', p.id),
      custom: customOf(c, p), fields: fields(c), certificates: certificatesOf(c, p.id), consent: { gdprAt: p.gdpr_at, gdprMethod: p.gdpr_method, waiverAt: p.waiver_at, waiverMethod: p.waiver_method, waiverName: p.waiver_name }, attendance: attendanceList(c, p.id), works: workList(c, p.id),
      adjustments: c.db.all('SELECT id, amount, visits, reason, created_at FROM adjustments WHERE person_id = ? ORDER BY created_at DESC', p.id),
    };
  });
  app.patch<{ Params: { id: string } }>('/api/admin/persons/:id', async (req) => {
    const s = requireAdmin(c, req);
    const p = person(req.params.id);
    const b = S.parse(z.object({ firstName: S.name, lastName: S.name, phone: S.phone.nullable(), city: S.text(60).nullable(), email: S.email.nullable() }).partial(), req.body);
    updatePerson(c, p.id, b);
    audit(c, s.accountId, 'person.update', p.id, { fields: Object.keys(b) });
    return { ok: true };
  });
  app.post<{ Params: { id: string } }>('/api/admin/persons/:id/block', async (req) => {
    const s = requireAdmin(c, req);
    const p = person(req.params.id);
    const b = S.parse(z.object({ blocked: z.boolean(), note: S.text(500).default('') }), req.body);
    c.db.update('persons', p.id, { blocked: b.blocked ? 1 : 0, block_note_enc: b.blocked ? c.vault.seal('persons.block_note', b.note) : null });
    audit(c, s.accountId, b.blocked ? 'person.block' : 'person.unblock', p.id);
    return { ok: true };
  });
  app.post<{ Params: { id: string } }>('/api/admin/persons/:id/adjust', async (req) => {
    const s = requireAdmin(c, req);
    const p = person(req.params.id);
    const b = S.parse(z.object({ amount: z.number().int().min(-10_000).max(10_000).refine((n) => n !== 0, '!Enter the number of points.'), reason: S.need(140, 'Enter the reason for the correction.') }), req.body);
    c.db.insert('adjustments', { id: randomUUID(), person_id: p.id, amount: b.amount, reason: b.reason, created_by: s.accountId, created_at: c.now() });
    audit(c, s.accountId, 'points.adjust', p.id, { amount: b.amount });
    return { ok: true };
  });
  app.post<{ Params: { id: string } }>('/api/admin/persons/:id/erase', async (req) => {
    const s = requireAdmin(c, req);
    const p = person(req.params.id);
    S.parse(z.object({ confirm: z.union([z.literal('DELETE'), z.literal('OBRIŠI'), z.literal('ОБРИШИ')], '!Type DELETE to confirm.') }), req.body);
    c.db.tx(() => { erasePerson(c, p.id); audit(c, s.accountId, 'person.erased', p.id); });
    return { ok: true };
  });

  // ───────────── exports ─────────────
  const send = async (reply: FastifyReply, format: string, name: string, columns: Column[], rows: Cell[][]) => {
    if (format === 'csv') return reply.header('content-type', 'text/csv; charset=utf-8').header('content-disposition', `attachment; filename="${name}.csv"`).send(toCsv(columns, rows));
    const buf = await toXlsx([{ name: name.slice(0, 30), columns, rows }]);
    return reply.header('content-type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').header('content-disposition', `attachment; filename="${name}.xlsx"`).send(buf);
  };
  const yes = (b: boolean) => (b ? 'DA' : 'NE');
  const format = z.object({ format: z.enum(['xlsx', 'csv']).default('xlsx') });
  app.get('/api/admin/export/ucesnici', async (req, reply) => {
    const s = requireAdmin(c, req);
    const f = S.parse(format, req.query);
    const [w, a] = where(S.parse(filter, { ...(req.query as object), page: 0 }));
    const raw = c.db.all(`SELECT p.*, ${TOTALS} FROM persons p WHERE ${w} ORDER BY p.search`, ...a), rows = raw.map(rowOf);
    audit(c, s.accountId, 'export.persons', null, { rows: rows.length, format: f.format });
    // The organization's own fields follow as extra columns.
    const extra = fields(c);
    return send(reply, f.format, 'ucesnici', [...['Ime', 'Prezime', 'Grad', 'Država', 'Telefon', 'Email', 'GDPR', 'Izjava', 'Ukupno bodova', 'Broj dolazaka', 'Kako ste čuli za nas', 'Članski broj'], ...extra.map((x) => x.label)].map((title) => ({ title })),
      rows.map((r, i) => { const v = customOf(c, raw[i]); return [r.firstName, r.lastName, r.city, r.country, r.phone, r.email, yes(r.gdpr), yes(r.waiver), r.points, r.visits, r.source, r.memberNo, ...extra.map((x) => (typeof v[x.id] === 'boolean' ? yes(v[x.id] as boolean) : ((v[x.id] as string) ?? '')))]; }));
  });
  app.get('/api/admin/export/prisustvo', async (req, reply) => {
    const s = requireAdmin(c, req);
    const f = S.parse(format.extend({ workshopId: S.id.optional() }), req.query);
    const rows = c.db.all(`SELECT a.*, p.first_name, p.last_name, p.email, p.city AS pcity, w.title, w.city, l.name AS constellator FROM attendance a JOIN persons p ON p.id = a.person_id LEFT JOIN workshops w ON w.id = a.workshop_id LEFT JOIN licenses l ON l.id = w.constellator_id
      WHERE ?1 IS NULL OR a.workshop_id = ?1 ORDER BY a.check_in`, f.workshopId ?? null);
    audit(c, s.accountId, 'export.attendance', f.workshopId ?? null, { rows: rows.length, format: f.format });
    const label: Record<string, string> = { ok: tr('Confirmed'), pending: tr('Waiting for confirmation'), rejected: tr('Rejected') };
    return send(reply, f.format, 'prisustvo', ['Datum', 'Radionica', 'Grad', 'Konstelator', 'Ime', 'Prezime', 'Email', 'Dolazak', 'Odlazak', 'Trajanje', 'Bodovi', 'Status'].map((title) => ({ title })),
      rows.map((a) => [formatDate(a.check_in), a.title ?? a.label ?? '', a.city ?? a.label_city ?? '', a.constellator ?? '', a.first_name, a.last_name, a.email, localTime(a.check_in), a.check_out === null ? '' : localTime(a.check_out), a.check_out === null ? '' : formatDuration(a.check_out - a.check_in), a.points, label[a.review]]));
  });

  // ───────────── workshops ─────────────
  app.get('/api/admin/workshops', async (req) => {
    requireAdmin(c, req);
    const { page, q } = S.parse(S.page, req.query);
    const like = `%${q.replace(/[%_\\]/g, '')}%`;
    return { rows: workshopRows('(w.title LIKE ? OR w.city LIKE ? OR l.name LIKE ?) ORDER BY w.starts_at DESC LIMIT 50 OFFSET ?', like, like, like, page * PAGE), total: c.db.get('SELECT COUNT(*) n FROM workshops w JOIN licenses l ON l.id = w.constellator_id WHERE (w.title LIKE ? OR w.city LIKE ? OR l.name LIKE ?)', like, like, like)!.n, pageSize: PAGE };
  });
  app.get<{ Params: { id: string } }>('/api/admin/workshops/:id', async (req) => {
    requireAdmin(c, req);
    if (!getWorkshop(c, req.params.id)) throw notFound();
    return { workshop: workshopRows('w.id = ?', req.params.id)[0], rows: liveRows(c, req.params.id) };
  });

  // ───────────── analytics ─────────────
  // ───────────── personal works: the administrator assigns them to a workshop, its organizer marks them done ─────────────
  const workRow = (k: Row) => ({
    id: k.id, personId: k.pid, name: fullName(k), city: k.city, ordinal: k.ordinal, status: k.status, workshopId: k.workshop_id, workshop: k.title, workshopCity: k.wcity,
    date: k.status === 'done' ? k.date ?? k.starts_at : k.starts_at, topic: c.vault.open('works.topic', k.topic_enc), waiver: waiverOk(k, legalVersion(c, 'waiver'), legal(c).waiver.enabled), arrived: !!k.att,
  });
  const WORKS = `SELECT k.*, p.id AS pid, p.first_name, p.last_name, p.city, p.waiver_at, p.waiver_method, p.waiver_version, w.title, w.city AS wcity, w.starts_at,
    (SELECT 1 FROM attendance a WHERE a.workshop_id = k.workshop_id AND a.person_id = k.person_id) AS att
    FROM works k JOIN persons p ON p.id = k.person_id LEFT JOIN workshops w ON w.id = k.workshop_id WHERE p.deleted_at IS NULL`;
  app.get('/api/admin/works', async (req) => {
    requireAdmin(c, req);
    const now = c.now();
    return {
      planned: c.db.all(`${WORKS} AND k.status = 'planned' ORDER BY w.starts_at, p.search`).map(workRow),
      unassigned: c.db.all(`${WORKS} AND k.status = 'waiting' ORDER BY k.created_at`).map(workRow),
      done: c.db.all(`${WORKS} AND k.status = 'done' ORDER BY COALESCE(k.date, w.starts_at) DESC LIMIT 60`).map(workRow),
      doneTotal: c.db.get(`SELECT COUNT(*) n FROM works WHERE status = 'done'`)!.n,
      workshops: c.db.all(`SELECT w.id, w.title, w.city, w.starts_at, w.ends_at, l.name constellator FROM workshops w JOIN licenses l ON l.id = w.constellator_id
        WHERE w.status = 'published' AND w.ends_at > ? ORDER BY w.starts_at LIMIT 200`, now)
        .map((w) => ({ id: w.id, title: w.title, city: w.city, startsAt: w.starts_at, endsAt: w.ends_at, constellator: w.constellator })),
    };
  });
  app.post('/api/admin/works', async (req) => {
    const s = requireAdmin(c, req);
    const b = S.parse(z.object({ personId: S.id, workshopId: S.id, topic: S.text(500).optional() }), req.body);
    const p = person(b.personId);
    const w = getWorkshop(c, b.workshopId);
    if (!w || w.status !== 'published' || w.ends_at < c.now()) throw bad('Choose a session that has not ended yet.');
    const id = c.db.tx(() => {
      if (c.db.get(`SELECT 1 FROM works WHERE person_id = ? AND workshop_id = ? AND status IN ('planned','done')`, p.id, w.id)) throw bad('The participant already has an assignment at that session.');
      const topic: Record<string, string> = b.topic ? { topic_enc: c.vault.seal('works.topic', b.topic) } : {};
      // A work that waits (from Excel, or not done last time) is the one that gets the date.
      const waiting = c.db.get(`SELECT id FROM works WHERE person_id = ? AND status = 'waiting'`, p.id);
      if (waiting) { c.db.update('works', waiting.id, { status: 'planned', workshop_id: w.id, updated_at: c.now(), ...topic }); return waiting.id as string; }
      const n = (c.db.get(`SELECT COALESCE(MAX(ordinal), 0) n FROM works WHERE person_id = ? AND status IN ('planned','done')`, p.id)!.n as number) + 1;
      const nid = randomUUID();
      c.db.insert('works', { id: nid, person_id: p.id, ordinal: n, status: 'planned', workshop_id: w.id, created_at: c.now(), updated_at: c.now(), ...topic });
      return nid;
    });
    audit(c, s.accountId, 'work.plan', id, { workshop: w.id });
    return { id };
  });
  app.post<{ Params: { id: string } }>('/api/admin/works/:id/cancel', async (req) => {
    const s = requireAdmin(c, req);
    const k = c.db.get('SELECT * FROM works WHERE id = ?', req.params.id);
    if (!k) throw notFound();
    if (k.status === 'done') throw bad('A completed assignment cannot be cancelled.');
    c.db.update('works', k.id, { status: 'cancelled', updated_at: c.now() });
    audit(c, s.accountId, 'work.cancelled', k.id);
    return { ok: true };
  });
  app.get('/api/admin/marketing', async (req) => {
    requireAdmin(c, req);
    const now = c.now();
    const { days } = S.parse(z.object({ days: z.coerce.number().int().min(7).max(3650).default(365) }), req.query);
    const from = now - days * DAY;
    return {
      sources: c.db.all(`SELECT COALESCE(source, 'Bez odgovora') label, COUNT(*) n FROM persons WHERE deleted_at IS NULL AND created_at > ? GROUP BY 1 ORDER BY n DESC`, from),
      cities: c.db.all(`SELECT COALESCE(w.city, a.label_city, 'Nepoznato') label, COUNT(*) n, COUNT(DISTINCT a.person_id) people FROM attendance a LEFT JOIN workshops w ON w.id = a.workshop_id WHERE a.review = 'ok' AND a.check_in > ? GROUP BY 1 ORDER BY n DESC LIMIT 20`, from),
      growth: c.db.all(`SELECT strftime('%Y-%m', created_at / 1000, 'unixepoch') label, COUNT(*) n FROM persons WHERE deleted_at IS NULL AND created_at > ? GROUP BY 1 ORDER BY 1`, from),
      returning: c.db.get(`SELECT COUNT(*) total, SUM(v > 1) again FROM (SELECT COUNT(*) v FROM attendance WHERE review = 'ok' AND check_in > ? GROUP BY person_id)`, from),
    };
  });

  // ───────────── licences (kill switch) ─────────────
  app.get('/api/admin/licenses', async (req) => {
    requireAdmin(c, req);
    return c.db.all(`SELECT l.*, (SELECT COUNT(*) FROM workshops w WHERE w.constellator_id = l.id) AS workshops, EXISTS (SELECT 1 FROM accounts a WHERE a.email = l.email) AS registered FROM licenses l ORDER BY l.active DESC, l.name`)
      .map((l) => ({ id: l.id, email: l.email, name: l.name, kind: l.kind, active: !!l.active, grantedAt: l.granted_at, revokedAt: l.revoked_at, workshops: l.workshops, registered: !!l.registered }));
  });
  app.post('/api/admin/licenses', async (req) => {
    const s = requireAdmin(c, req);
    const b = S.parse(z.object({ email: S.email, name: S.name, kind: z.string().max(20).transform((k, x) => toStaffKind(k) ?? (x.addIssue({ code: 'custom', message: '!Unknown role.' }), z.NEVER)) }), req.body);
    if (c.db.get('SELECT 1 FROM licenses WHERE email = ?', b.email)) throw bad('That email already has a staff role.');
    const id = randomUUID();
    c.db.insert('licenses', { id, email: b.email, name: b.name, kind: b.kind, granted_at: c.now(), granted_by: s.accountId });
    audit(c, s.accountId, 'license.grant', id, { kind: b.kind });
    return { id };
  });
  app.post<{ Params: { id: string } }>('/api/admin/licenses/:id/active', async (req) => {
    const s = requireAdmin(c, req);
    const { active } = S.parse(z.object({ active: z.boolean() }), req.body);
    c.db.tx(() => {
      const l = c.db.get('SELECT * FROM licenses WHERE id = ?', req.params.id);
      if (!l) throw notFound();
      c.db.update('licenses', l.id, { active: active ? 1 : 0, revoked_at: active ? null : c.now() });
      if (!active) c.db.run('UPDATE sessions SET elevated_until = 0 WHERE account_id IN (SELECT id FROM accounts WHERE email = ?)', l.email);
      audit(c, s.accountId, active ? 'license.restore' : 'license.revoke', l.id);
    });
    return { ok: true };
  });

  // ───────────── programs ─────────────
  const programRow = (p: Row) => ({ id: p.id, name: p.name, description: p.description, color: p.color, archived: !!p.archived, sessions: p.sessions ?? 0 });
  const programBody = z.object({ name: S.need(80, 'Enter a name.'), description: S.text(500).default(''), color: z.string().regex(/^#[0-9a-f]{6}$/i).default('#5b1f63') });
  app.get('/api/admin/programs', async (req) => {
    requireAdmin(c, req);
    return c.db.all('SELECT p.*, (SELECT COUNT(*) FROM workshops w WHERE w.program_id = p.id AND w.status = \'published\') sessions FROM programs p ORDER BY p.archived, p.name').map(programRow);
  });
  app.post('/api/admin/programs', async (req) => {
    const s = requireAdmin(c, req);
    const b = S.parse(programBody, req.body);
    const id = randomUUID();
    c.db.insert('programs', { id, name: b.name, description: b.description, color: b.color, created_at: c.now() });
    audit(c, s.accountId, 'program.create', id);
    return { id };
  });
  app.patch<{ Params: { id: string } }>('/api/admin/programs/:id', async (req) => {
    const s = requireAdmin(c, req);
    const b = S.parse(programBody.partial().extend({ archived: z.boolean().optional() }), req.body);
    const p = c.db.get('SELECT * FROM programs WHERE id = ?', req.params.id);
    if (!p) throw notFound();
    c.db.update('programs', p.id, { ...(b.name !== undefined ? { name: b.name } : {}), ...(b.description !== undefined ? { description: b.description } : {}), ...(b.color !== undefined ? { color: b.color } : {}), ...(b.archived !== undefined ? { archived: b.archived ? 1 : 0 } : {}) });
    audit(c, s.accountId, 'program.update', p.id, { fields: Object.keys(b) });
    return { ok: true };
  });

  // ───────────── organization ─────────────
  app.get('/api/admin/settings/org', async (req) => { requireAdmin(c, req); return { ...orgSettings(c), logo: orgPublic(c).logo }; });
  app.put('/api/admin/settings/org', async (req) => {
    const s = requireAdmin(c, req);
    const b = S.parse(z.object({
      name: z.string().min(1).max(80).optional(), timezone: z.string().max(64).optional(), locale: z.enum(LOCALES).optional(),
      color: z.string().max(7).optional(), preset: z.string().max(32).optional(), terms: z.record(z.string().max(80), z.string().max(400)).optional(), tagline: z.string().max(120).optional(),
    }), req.body);
    return saveOrgSettings(c, b, s.accountId);
  });

  app.put('/api/admin/settings/logo', async (req) => {
    const s = requireAdmin(c, req);
    const f = await req.file();
    if (!f) throw bad('Choose a file.');
    return { logo: saveLogo(c, await f.toBuffer(), s.accountId) };
  });
  app.delete('/api/admin/settings/logo', async (req) => { const s = requireAdmin(c, req); saveLogo(c, null, s.accountId); return { ok: true }; });

  app.get('/api/admin/settings/legal', async (req) => { requireAdmin(c, req); return legal(c); });
  app.put<{ Params: { kind: string } }>('/api/admin/settings/legal/:kind', async (req) => {
    const s = requireAdmin(c, req);
    const kind = S.parse(z.enum(['gdpr', 'waiver']), req.params.kind);
    const b = S.parse(z.object({ title: z.string().max(200), items: z.array(z.string().max(1000)).max(30), enabled: z.boolean().optional() }), req.body);
    return saveLegal(c, kind, b, s.accountId);
  });

  app.get('/api/admin/settings/fields', async (req) => { requireAdmin(c, req); return fields(c); });
  app.put('/api/admin/settings/fields', async (req) => {
    const s = requireAdmin(c, req);
    const b = S.parse(z.array(z.object({ id: z.string().max(31), label: z.string().max(80), type: z.enum(['text', 'select', 'checkbox']), options: z.array(z.string().trim().min(1).max(60)).max(20).optional(), required: z.boolean().default(false), ask: z.enum(['signup', 'profile']).default('profile') })).max(12), req.body);
    saveFields(c, b, s.accountId);
    return fields(c);
  });

  // ───────────── rules ─────────────
  app.get('/api/admin/settings', async (req) => {
    requireAdmin(c, req);
    return { scale: scaleAt(c, c.now()), tiers: tiers(c), rules: rules(c), gamification: gamification(c), history: c.db.all('SELECT effective_from, scale FROM scoring ORDER BY id DESC LIMIT 20').map((r) => ({ from: r.effective_from, scale: JSON.parse(r.scale) })) };
  });
  app.put('/api/admin/settings/scale', async (req) => {
    const s = requireAdmin(c, req);
    const b = S.parse(z.object({ points: z.array(z.number().int()).max(24), dailyCap: z.number().int() }), req.body);
    const e = validScale(b);
    if (e) throw bad(e);
    c.db.insert('scoring', { effective_from: c.now(), scale: JSON.stringify(b), created_by: s.accountId, created_at: c.now() });
    audit(c, s.accountId, 'scale.change', null, b);
    return { ok: true };
  });
  app.put('/api/admin/settings/rules', async (req) => {
    const s = requireAdmin(c, req);
    const b = S.parse(z.object({
      selfReportExit: z.boolean(), offlineReview: z.boolean(), dupWindowMin: z.number().int().min(1).max(60),
      earlyCheckInMin: z.number().int().min(0).max(360), lateCheckOutMin: z.number().int().min(0).max(720),
    }), req.body);
    saveSetting(c, 'rules', b);
    audit(c, s.accountId, 'rules.change', null, b);
    return { ok: true };
  });
  app.put('/api/admin/settings/gamification', async (req) => {
    const s = requireAdmin(c, req);
    const b = S.parse(z.object({ streaks: z.boolean(), milestones: z.array(z.number().int()).max(12) }), req.body);
    const e = validGamification(b);
    if (e) throw bad(e);
    saveSetting(c, 'gamification', { streaks: b.streaks, milestones: [...new Set(b.milestones)].sort((x, y) => x - y) });
    audit(c, s.accountId, 'gamification.change', null, b);
    return { ok: true };
  });
  app.put('/api/admin/settings/tiers', async (req) => {
    const s = requireAdmin(c, req);
    const b = S.parse(z.array(z.object({ name: S.need(40, 'Enter a name.'), from: z.number().int().min(0).max(1e7) })).min(1).max(8), req.body).sort((x, y) => x.from - y.from);
    if (b[0].from !== 0) throw bad('The first level must start at 0 points.');
    saveSetting(c, 'tiers', b);
    audit(c, s.accountId, 'tiers.change', null, {});
    return { ok: true };
  });

  // ───────────── Excel import: upload → preview → confirm → undo ─────────────
  app.get('/api/admin/import/template', async (req, reply) => {
    requireAdmin(c, req);
    return reply.header('content-type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').header('content-disposition', 'attachment; filename="sablon-za-uvoz.xlsx"').send(await templateWorkbook(currentT().locale === 'en'));
  });
  app.post('/api/admin/import/preview', async (req) => {
    const s = requireAdmin(c, req);
    const f = await req.file();
    if (!f) throw bad('Choose a file.');
    const plan = await planImport(c, f.filename, await f.toBuffer());
    const id = randomUUID();
    for (const [k, v] of plans) if (v.exp < c.now() || v.by === s.accountId) plans.delete(k);
    plans.set(id, { plan, by: s.accountId, exp: c.now() + 30 * MIN });
    return { id, fileName: plan.fileName, create: plan.create, update: plan.update, visits: plan.visits.length, works: plan.works.length, points: plan.points, problems: plan.problems.slice(0, 200), problemCount: plan.problems.length,
      sample: plan.people.slice(0, 8).map((p) => ({ name: `${p.first} ${p.last}`, email: p.email, city: p.city, points: p.points, visits: p.visits })) };
  });
  app.post<{ Params: { id: string } }>('/api/admin/import/:id/commit', async (req) => {
    const s = requireAdmin(c, req);
    const p = plans.get(req.params.id);
    if (!p || p.by !== s.accountId || p.exp < c.now()) throw bad('The preview has expired. Upload the file again.');
    const out = commitImport(c, p.plan, s.accountId);
    plans.delete(req.params.id);
    return out;
  });
  app.get('/api/admin/imports', async (req) => {
    requireAdmin(c, req);
    return c.db.all('SELECT * FROM import_batches ORDER BY created_at DESC LIMIT 50').map((b) => ({ id: b.id, fileName: b.file_name, createdAt: b.created_at, undoneAt: b.undone_at, summary: JSON.parse(b.summary) }));
  });
  app.post<{ Params: { id: string } }>('/api/admin/imports/:id/undo', async (req) => undoImport(c, req.params.id, requireAdmin(c, req).accountId));

  // ───────────── audit log ─────────────
  app.get('/api/admin/audit', async (req) => {
    requireAdmin(c, req);
    const { page } = S.parse(S.page, req.query);
    const who = (a: string) => c.db.get('SELECT name n FROM licenses WHERE id = ?', a)?.n ?? c.db.get('SELECT email n FROM accounts WHERE id = ?', a)?.n ?? (a === 'self' ? tr('Participant') : a === 'system' ? tr('System') : tr('Deleted account'));
    return { total: c.db.get('SELECT COUNT(*) n FROM audit')!.n, pageSize: PAGE, chain: verifyAudit(c), rows: c.db.all(`SELECT * FROM audit ORDER BY id DESC LIMIT ${PAGE} OFFSET ?`, page * PAGE).map((r) => ({ id: r.id, at: r.at, actor: who(r.actor), action: r.action, target: r.target, detail: JSON.parse(r.detail) })) };
  });
}
