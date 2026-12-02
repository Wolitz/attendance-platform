import { randomUUID } from 'node:crypto';
import { tr } from '../i18n.ts';
import { audit, bad, Fail, type Ctx } from '../ctx.ts';
import type { Row } from '../db.ts';
import { createPerson, fullName, getPerson, rules, scaleAt, waiverOk } from './people.ts';
import { canManage, codeMatches, getWorkshop, windowOf } from './workshops.ts';
import { pointsFor } from '../../shared/scoring.ts';
import { isCode } from '../../shared/code.ts';
import { DAY, departureInstant, formatDuration, HOUR, localDate, localTime, MIN } from '../../shared/time.ts';
import { legal, legalVersion } from './legal.ts';
import type { ClockStamp, LiveRow, SyncEvent, SyncResult, SyncStatus, TodayWork } from '../../shared/types.ts';

// ───────────── trusted time ─────────────
// The phone records its own time. Because every event also carries the phone's
// measured difference from the server clock, a wrong-but-steady clock is
// corrected silently, and a clock that was moved is sent to the organizer.
const CLOCK_TOLERANCE = 2 * MIN;
const LATE_SYNC = 72 * HOUR;

export type Resolved = { at: number; reasons: string[]; offline: boolean };
export function resolveTime(e: ClockStamp, clientNow: number, serverNow: number, last: { seq: number; at: number } | null): Resolved {
  const skew = serverNow - clientNow;
  const reasons: string[] = [];
  if (Math.abs(skew - (e.offset ?? 0)) > CLOCK_TOLERANCE) reasons.push('clock_changed');
  let at = e.deviceTime + (e.offset ?? skew);
  if (at > serverNow + MIN) { reasons.push('future'); at = serverNow; }
  else if (at > serverNow) at = serverNow;
  if (e.back || (last && e.seq > last.seq && at < last.at - CLOCK_TOLERANCE)) reasons.push('clock_back');
  if (last && e.seq <= last.seq) reasons.push('out_of_order');
  if (serverNow - at > LATE_SYNC) reasons.push('late_sync');
  return { at, reasons, offline: serverNow - at > CLOCK_TOLERANCE };
}

export const REASONS: Record<string, string> = {
  clock_changed: 'The phone clock was changed', future: 'Time in the future', clock_back: 'Clock turned back', out_of_order: 'Unusual order of records',
  late_sync: 'Sent more than 3 days later', offline: 'Recorded offline', offline_review: 'Rule: offline records wait for confirmation', late_exit: 'Check-out long after the end', blocked: 'Blocked on the profile', implausible: 'Implausibly long',
};
/** Reasons that only inform; everything else needs the organizer's confirmation before points count. */
const INFO = new Set(['offline']);
const needsReview = (reasons: string[]) => reasons.some((r) => !INFO.has(r));

// ───────────── core state changes ─────────────
type Out = { status: SyncStatus; message: string; attendanceId?: string };
const rejected = (message: string): Out => ({ status: 'rejected', message });

export function attendanceOf(c: Ctx, workshopId: string, personId: string): Row | undefined {
  return c.db.get('SELECT * FROM attendance WHERE workshop_id = ? AND person_id = ?', workshopId, personId);
}
const parseReasons = (a: Row): string[] => JSON.parse(a.reasons);

export function checkIn(c: Ctx, w: Row, personId: string, at: number, method: string, by: string | null, reasons: string[]): Out {
  const win = windowOf(c, w);
  if (w.status !== 'published') return rejected(tr('The session was cancelled.'));
  const old = attendanceOf(c, w.id, personId);
  if (old) return { status: 'duplicate', message: old.check_out === null ? tr('You have been checked in since {0}.', [localTime(old.check_in)]) : tr('You have already checked out of this session.'), attendanceId: old.id };
  if (at < win.from) return rejected(tr('Check-in opens at {0}.', [localTime(win.from)]));
  if (at > win.lastIn) return rejected(tr('The session has ended.'));
  const person = getPerson(c, personId);
  if (!person) return rejected(tr('The participant does not exist.'));
  // A red flag never auto-admits from the phone; the organizer decides at the door.
  const all = [...reasons, ...(person.blocked && method === 'code' ? ['blocked'] : [])];
  const id = randomUUID();
  c.db.insert('attendance', {
    id, workshop_id: w.id, person_id: personId, day: localDate(w.starts_at), check_in: at, in_method: method, in_by: by,
    review: needsReview(all) ? 'pending' : 'ok', reasons: JSON.stringify(all), created_at: c.now(),
  });
  return { status: needsReview(all) ? 'review' : 'accepted', message: tr('Checked in at {0}.', [localTime(at)]), attendanceId: id };
}

export function checkOut(c: Ctx, w: Row, personId: string, at: number, method: string, by: string | null, reasons: string[], opts: { manual?: boolean } = {}): Out {
  const a = attendanceOf(c, w.id, personId);
  if (!a) return rejected(tr('There is no check-in recorded for this session.'));
  if (a.check_out !== null) return { status: 'duplicate', message: tr('You already checked out at {0}.', [localTime(a.check_out)]), attendanceId: a.id };
  if (at < a.check_in) return rejected(tr('Check-out cannot be before check-in.'));
  if (!opts.manual && at - a.check_in < rules(c).dupWindowMin * MIN) return { status: 'duplicate', message: tr('You have been checked in since {0}.', [localTime(a.check_in)]), attendanceId: a.id };
  const extra: string[] = [];
  if (at > windowOf(c, w).lastOut) { if (opts.manual) return rejected(tr('The check-out time is too long after the end of the session.')); extra.push('late_exit'); }
  return finish(c, w, a, at, method, by, [...reasons, ...extra]);
}

function finish(c: Ctx, w: Row, a: Row, at: number, method: string, by: string | null, reasons: string[]): Out {
  const all = [...new Set([...parseReasons(a), ...reasons])];
  const review = a.review === 'rejected' ? 'rejected' : a.review === 'pending' || needsReview(reasons) ? 'pending' : 'ok';
  const raw = pointsFor(at - a.check_in, scaleAt(c, w.starts_at));
  c.db.update('attendance', a.id, { check_out: at, out_method: method, out_by: by, raw_points: raw, reasons: JSON.stringify(all), review, claim: null });
  recapDay(c, a.person_id, a.day);
  const pts = c.db.get('SELECT points FROM attendance WHERE id = ?', a.id)!.points;
  return {
    status: review === 'ok' ? 'accepted' : 'review', attendanceId: a.id,
    message: `${tr('Checked out at {0}. Duration: {1}.', [localTime(at), formatDuration(at - a.check_in)])} ${review === 'ok' ? tr('Earned: {n, plural, one {# point} other {# points}}.', { n: pts }) : tr('The points are waiting for the organizer\'s confirmation.')}`,
  };
}

/** Applies the daily maximum across everything a person attended that day. */
export function recapDay(c: Ctx, personId: string, day: string) {
  const rows = c.db.all(`SELECT id, raw_points, review, check_in FROM attendance WHERE person_id = ? AND day = ? AND import_batch IS NULL ORDER BY check_in, id`, personId, day);
  let left: number | null = null;
  for (const r of rows) {
    left ??= scaleAt(c, r.check_in).dailyCap;
    const pts = r.review === 'rejected' ? 0 : Math.min(r.raw_points, left);
    left -= pts;
    c.db.run('UPDATE attendance SET points = ? WHERE id = ?', pts, r.id);
  }
}

// ───────────── organizer actions on one record ─────────────
export function checkOutAt(c: Ctx, w: Row, personId: string, time: string, by: string): Out {
  const a = attendanceOf(c, w.id, personId);
  if (!a) return rejected(tr('There is no check-in recorded.'));
  const at = departureInstant(a.check_in, time);
  if (at > c.now() + MIN) return rejected(tr('The check-out time is in the future.'));
  return checkOut(c, w, personId, at, 'manual', by, [], { manual: true });
}
export function editTimes(c: Ctx, w: Row, a: Row, inAt: number, outAt: number | null, by: string) {
  const win = windowOf(c, w);
  if (inAt < win.from || inAt > win.lastIn) throw bad('The check-in time is outside the session.');
  if (outAt !== null && (outAt < inAt || outAt > win.lastOut)) throw bad('The check-out time is not valid.');
  if (Math.max(inAt, outAt ?? 0) > c.now() + MIN) throw bad('The time cannot be in the future.');
  c.db.tx(() => {
    const raw = outAt === null ? 0 : pointsFor(outAt - inAt, scaleAt(c, w.starts_at));
    c.db.update('attendance', a.id, { check_in: inAt, check_out: outAt, raw_points: raw, out_method: outAt === null ? null : 'manual', out_by: by, review: 'ok', claim: null });
    recapDay(c, a.person_id, a.day);
    audit(c, by, 'attendance.edit', a.id, { from: [a.check_in, a.check_out], to: [inAt, outAt] });
  });
}
export function setReview(c: Ctx, a: Row, review: 'ok' | 'rejected', by: string) {
  c.db.tx(() => {
    c.db.update('attendance', a.id, { review });
    recapDay(c, a.person_id, a.day);
    audit(c, by, `attendance.${review === 'ok' ? 'confirm' : 'reject'}`, a.id, { reasons: parseReasons(a) });
  });
}

// ───────────── sync of events recorded on a phone ─────────────
const MAX_WRONG = 8;
const wrongKey = (c: Ctx, personId: string, workshopId: string | null) => c.vault.mac('wrongcode', `${personId}|${workshopId ?? '*'}`);
const wrongCount = (c: Ctx, personId: string, id: string | null) =>
  (c.db.get('SELECT count FROM throttle WHERE key = ? AND reset_at > ?', wrongKey(c, personId, id), c.now())?.count as number) ?? 0;
function noteWrong(c: Ctx, personId: string, id: string | null) {
  c.db.run(`INSERT INTO throttle (key, count, reset_at) VALUES (?, 1, ?) ON CONFLICT(key) DO UPDATE SET
    count = CASE WHEN reset_at > ? THEN count + 1 ELSE 1 END, reset_at = CASE WHEN reset_at > ? THEN reset_at ELSE excluded.reset_at END`,
  wrongKey(c, personId, id), c.now() + 12 * HOUR, c.now(), c.now());
}

function findByCode(c: Ctx, personId: string, workshopId: string | null, kind: 'entry' | 'exit', code: string, at: number): Row | Out {
  if (!isCode(code)) return rejected(tr('The code must have 6 digits.'));
  if (Math.max(wrongCount(c, personId, workshopId), wrongCount(c, personId, null)) >= MAX_WRONG) return rejected(tr('Too many wrong codes. Please see the organizer at the door.'));
  const list = workshopId
    ? [getWorkshop(c, workshopId)].filter((w): w is Row => !!w)
    : c.db.all(`SELECT w.*, l.name constellator FROM workshops w JOIN licenses l ON l.id = w.constellator_id WHERE w.status = 'published' AND w.starts_at <= ? AND w.ends_at >= ?`, at + DAY, at - DAY);
  const hit = list.find((w) => codeMatches(c, w.id, kind, code, at));
  if (hit) return hit;
  noteWrong(c, personId, workshopId);
  if (workshopId) noteWrong(c, personId, null);
  if (list.some((w) => w.rotate_enc)) return rejected(tr('The code is wrong or has expired. Scan the QR code again or type the code from the screen.'));
  return rejected(tr('Wrong code. Check it with the organizer.'));
}

export type Actor = { accountId: string; personId: string; licenseId: string | null; elevated: boolean };

export function syncEvents(c: Ctx, actor: Actor, deviceId: string, clientNow: number, events: SyncEvent[]): SyncResult[] {
  const serverNow = c.now();
  const strict = rules(c).offlineReview;
  const recent = c.db.get('SELECT COUNT(*) n FROM events WHERE account_id = ? AND received_at > ?', actor.accountId, serverNow - DAY)!.n as number;
  if (recent + events.length > (actor.licenseId ? 5000 : 400)) throw new Fail(429, 'Too many records for one day. Please see the organizer.', 'throttled');
  const results: SyncResult[] = [];
  for (const e of [...events].sort((a, b) => a.seq - b.seq)) {
    results.push(c.db.tx(() => {
      const seen = c.db.get('SELECT account_id, status, message FROM events WHERE id = ?', e.id);
      if (seen) {
        return seen.account_id === actor.accountId
          ? { id: e.id, status: seen.status as SyncStatus, message: seen.message }
          : { id: e.id, status: 'rejected' as const, message: tr('The record is not valid.') };
      }
      const dev = c.db.get('SELECT last_seq, last_at FROM devices WHERE account_id = ? AND device_id = ?', actor.accountId, deviceId);
      const t = resolveTime(e, clientNow, serverNow, dev ? { seq: dev.last_seq, at: dev.last_at } : null);
      const reasons = [...t.reasons, ...(t.offline ? ['offline'] : []), ...(t.offline && strict ? ['offline_review'] : [])];
      let out: Out;
      try { out = apply(c, actor, e, t.at, reasons); }
      catch (err) {
        if (err instanceof Retry) return { id: e.id, status: 'retry' as const, message: tr('Unlock organizer mode to send this record.') };
        if (!(err instanceof Fail)) throw err;
        out = rejected(err.message);
      }
      c.db.insert('events', {
        id: e.id, account_id: actor.accountId, device_id: deviceId, type: e.type, at: t.at, device_time: e.deviceTime, seq: e.seq,
        status: out.status, message: out.message, reasons: JSON.stringify(reasons), received_at: serverNow,
      });
      c.db.run(`INSERT INTO devices (account_id, device_id, last_seq, last_at) VALUES (?, ?, ?, ?)
        ON CONFLICT(account_id, device_id) DO UPDATE SET last_seq = MAX(last_seq, excluded.last_seq), last_at = MAX(last_at, excluded.last_at)`,
      actor.accountId, deviceId, e.seq, t.at);
      return { id: e.id, status: out.status, message: out.message };
    }));
  }
  return results;
}

function apply(c: Ctx, actor: Actor, e: SyncEvent, at: number, reasons: string[]): Out {
  switch (e.type) {
    case 'checkin': {
      const w = findByCode(c, actor.personId, e.workshopId, 'entry', e.code, at);
      if ('message' in w) return w as Out;
      return checkIn(c, w, actor.personId, at, 'code', null, reasons);
    }
    case 'checkout': {
      const w = findByCode(c, actor.personId, e.workshopId, 'exit', e.code, at);
      if ('message' in w) return w as Out;
      return checkOut(c, w, actor.personId, at, 'code', null, reasons);
    }
    case 'claim': {
      if (!rules(c).selfReportExit) return rejected(tr('This option is switched off. Please see the organizer.'));
      const a = attendanceOf(c, e.workshopId, actor.personId);
      if (!a) return rejected(tr('There is no check-in recorded.'));
      if (a.check_out !== null) return { status: 'duplicate', message: tr('You already checked out at {0}.', [localTime(a.check_out)]) };
      const claim = departureInstant(a.check_in, e.time);
      const w = getWorkshop(c, e.workshopId)!;
      if (claim > c.now() + MIN) return rejected(tr('The check-out time is in the future.'));
      if (claim > windowOf(c, w).lastOut) return rejected(tr('The check-out time is too long after the end of the session.'));
      c.db.update('attendance', a.id, { claim });
      return { status: 'review', message: tr('The time {0} was sent to the organizer for confirmation.', [e.time]) };
    }
    case 'org_in': case 'org_out': case 'org_out_at': case 'walkin': {
      if (!actor.licenseId) return rejected(tr('You have no active staff role.'));
      if (!actor.elevated) throw new Retry();
      const w = getWorkshop(c, e.workshopId);
      if (!w || !canManage(c, w, actor.licenseId)) return rejected(tr('You have no access to this session.'));
      if (e.type === 'walkin') return walkIn(c, w, e, at, actor.licenseId);
      if (!getPerson(c, e.personId)) return rejected(tr('The participant does not exist.'));
      const out = e.type === 'org_out_at' ? checkOutAt(c, w, e.personId, e.time, actor.licenseId)
        : e.type === 'org_in' ? checkIn(c, w, e.personId, at, 'organizer', actor.licenseId, [])
        : checkOut(c, w, e.personId, at, 'organizer', actor.licenseId, [], { manual: true });
      audit(c, actor.licenseId, `attendance.${e.type}`, out.attendanceId ?? e.personId, { status: out.status, workshop: w.id, offline: reasons.length > 0 });
      return out;
    }
  }
}

/** Nothing is written: the phone keeps the event until the organizer unlocks. */
class Retry extends Error {}

function walkIn(c: Ctx, w: Row, e: Extract<SyncEvent, { type: 'walkin' }>, at: number, by: string): Out {
  if (!e.gdprPaper) return rejected(tr('A guest cannot be added without GDPR consent.'));
  if (c.db.get('SELECT 1 FROM persons WHERE id = ?', e.personId)) return rejected(tr('The guest has already been added.'));
  if (e.email && c.db.get('SELECT 1 FROM persons WHERE email = ?', e.email.toLowerCase())) return rejected(tr('Someone with that email already exists. Find them with search.'));
  createPerson(c, {
    id: e.personId, firstName: e.firstName, lastName: e.lastName, phone: e.phone, email: e.email, city: e.city ?? w.city, via: 'walkin',
    gdpr: { at, version: legalVersion(c, 'gdpr'), method: 'paper' },
    waiver: e.waiverPaper ? { at, version: legalVersion(c, 'waiver'), method: 'paper', name: `${e.firstName} ${e.lastName}` } : null,
  });
  audit(c, by, 'person.walkin', e.personId, { workshop: w.id, waiver: e.waiverPaper });
  return checkIn(c, w, e.personId, at, 'organizer', by, []);
}

// ───────────── live view ─────────────
export function liveRows(c: Ctx, workshopId: string): LiveRow[] {
  return c.db.all(`SELECT a.*, p.first_name, p.last_name, p.member_no FROM attendance a JOIN persons p ON p.id = a.person_id WHERE a.workshop_id = ? ORDER BY a.check_in DESC`, workshopId)
    .map((a) => ({
      attendanceId: a.id, personId: a.person_id, name: fullName(a), memberNo: a.member_no, checkIn: a.check_in, checkOut: a.check_out, points: a.points,
      review: a.review, reasons: parseReasons(a).map((r) => (REASONS[r] ? tr(REASONS[r]) : r)), claim: a.claim, inMethod: a.in_method,
    }));
}
export function todayWorks(c: Ctx, workshopId: string): TodayWork[] {
  return c.db.all(`SELECT k.*, p.first_name, p.last_name, p.waiver_at, p.waiver_method, p.waiver_version, a.id AS att
    FROM works k JOIN persons p ON p.id = k.person_id LEFT JOIN attendance a ON a.workshop_id = k.workshop_id AND a.person_id = k.person_id
    WHERE k.workshop_id = ? AND k.status IN ('planned','done') ORDER BY k.created_at`, workshopId)
    .map((k) => ({
      id: k.id, personId: k.person_id, name: fullName(k), ordinal: k.ordinal, topic: c.vault.open('works.topic', k.topic_enc), arrived: !!k.att,
      waiver: waiverOk(k, legalVersion(c, 'waiver'), legal(c).waiver.enabled), status: k.status,
    }));
}
