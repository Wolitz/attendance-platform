// Programs and recurring sessions.
// A series is a weekly rule. Its sessions are created ahead of time as ordinary sessions, each with its own code,
// so phones work with them offline exactly as with any other session. Changing a series only touches future
// sessions that nobody has checked in to; the past is never rewritten.
import { randomUUID } from 'node:crypto';
import { audit, bad, type Ctx } from '../ctx.ts';
import type { Row } from '../db.ts';
import { createWorkshop, getWorkshop, updateWorkshop } from './workshops.ts';
import { addDays, isDate, isTime, zonedToUtc } from '../../shared/time.ts';

export const MAX_OCCURRENCES = 104;
export type Rule = { weekdays: number[]; start: string; end: string; from: string; until: string };
export type Details = { title: string; city: string; venue: string; address: string; note: string; constellatorId: string; staff: string[]; programId: string | null; rotate: boolean; exit: boolean };

/** Dates (YYYY-MM-DD) from `from` to `until` that fall on the given weekdays (0 = Monday … 6 = Sunday). */
export function occurrences(rule: Pick<Rule, 'weekdays' | 'from' | 'until'>): string[] {
  if (!isDate(rule.from) || !isDate(rule.until) || rule.until < rule.from) throw bad('The end date must be on or after the start date.', 'bad_range');
  const days = new Set(rule.weekdays);
  if (!days.size || [...days].some((d) => !Number.isInteger(d) || d < 0 || d > 6)) throw bad('Choose at least one day of the week.', 'bad_weekdays');
  const out: string[] = [];
  for (let d = rule.from; d <= rule.until; d = addDays(d, 1)) {
    if (days.has((new Date(`${d}T00:00:00Z`).getUTCDay() + 6) % 7)) out.push(d);
    if (out.length > MAX_OCCURRENCES) throw bad('A series can have at most {0} sessions. Choose an earlier end date.', 'too_many', [MAX_OCCURRENCES]);
  }
  if (!out.length) throw bad('No session falls in that period.', 'empty_series');
  return out;
}
const instants = (date: string, r: Pick<Rule, 'start' | 'end'>) => {
  if (!isTime(r.start) || !isTime(r.end)) throw bad('The time is not valid.');
  const startsAt = zonedToUtc(date, r.start);
  let endsAt = zonedToUtc(date, r.end);
  if (endsAt <= startsAt) endsAt = zonedToUtc(addDays(date, 1), r.end);
  return { startsAt, endsAt };
};
function checkProgram(c: Ctx, programId: string | null) {
  if (programId && !c.db.get('SELECT 1 FROM programs WHERE id = ? AND archived = 0', programId)) throw bad('Choose an active program.', 'bad_program');
}
const sessionOf = (d: Details, date: string, r: Rule) => ({
  title: d.title, city: d.city, venue: d.venue, address: d.address, note: d.note, constellatorId: d.constellatorId, staff: d.staff, ...instants(date, r),
});

export async function createSeries(c: Ctx, rule: Rule, details: Details, by: string): Promise<{ id: string; sessions: string[] }> {
  const dates = occurrences(rule);
  checkProgram(c, details.programId);
  const id = randomUUID();
  c.db.insert('series', { id, program_id: details.programId, rule: JSON.stringify(rule), details: JSON.stringify(details), created_by: by, created_at: c.now() });
  const sessions: string[] = [];
  try {
    for (const date of dates) {
      if (instants(date, rule).endsAt < c.now()) continue;
      const wid = await createWorkshop(c, { ...sessionOf(details, date, rule), rotate: details.rotate, exit: details.exit }, by);
      c.db.run('UPDATE workshops SET series_id = ?, program_id = ? WHERE id = ?', id, details.programId, wid);
      sessions.push(wid);
    }
  } catch (e) {
    // All or nothing: a series that could not be made completely leaves nothing behind.
    c.db.tx(() => {
      for (const wid of sessions) { c.db.run('DELETE FROM workshop_codes WHERE workshop_id = ?', wid); c.db.run('DELETE FROM workshop_staff WHERE workshop_id = ?', wid); c.db.run('DELETE FROM workshops WHERE id = ?', wid); }
      c.db.run('DELETE FROM series WHERE id = ?', id);
    });
    throw e;
  }
  audit(c, by, 'series.create', id, { sessions: sessions.length });
  return { id, sessions };
}

/** Future sessions of a series that nobody has checked in to: the only ones a change may touch. */
const changeable = (c: Ctx, id: string): Row[] =>
  c.db.all(`SELECT * FROM workshops w WHERE series_id = ? AND status = 'published' AND starts_at > ? AND NOT EXISTS (SELECT 1 FROM attendance a WHERE a.workshop_id = w.id)`, id, c.now());

function cancelSession(c: Ctx, wid: string) {
  c.db.run(`UPDATE workshops SET status = 'cancelled' WHERE id = ?`, wid);
  for (const k of c.db.all(`SELECT * FROM works WHERE workshop_id = ? AND status = 'planned'`, wid)) {
    const waiting = c.db.get(`SELECT 1 FROM works WHERE person_id = ? AND status = 'waiting'`, k.person_id);
    c.db.update('works', k.id, { status: waiting ? 'cancelled' : 'waiting', workshop_id: null, updated_at: c.now() });
  }
}

export async function updateSeries(c: Ctx, id: string, rule: Rule, details: Details, by: string) {
  const s = c.db.get('SELECT * FROM series WHERE id = ?', id);
  if (!s || s.ended_at) throw bad('This series has ended.', 'series_ended');
  checkProgram(c, details.programId);
  const wanted = new Set(occurrences(rule));
  const existing = new Map(changeable(c, id).map((w) => [w.id, w]));
  const kept = new Set<string>();
  let created = 0, changed = 0, cancelled = 0;
  for (const w of existing.values()) {
    const local = [...wanted].find((d) => Math.abs(zonedToUtc(d, '12:00') - w.starts_at) < 18 * 3_600_000);
    if (local && !kept.has(local)) { kept.add(local); updateWorkshop(c, w.id, sessionOf(details, local, rule)); c.db.run('UPDATE workshops SET program_id = ? WHERE id = ?', details.programId, w.id); changed++; }
    else { c.db.tx(() => cancelSession(c, w.id)); cancelled++; }
  }
  // Dates already held by a session with attendance (or in the past) are not created again.
  const taken = new Set(c.db.all(`SELECT starts_at FROM workshops WHERE series_id = ? AND status = 'published'`, id).map((r) => r.starts_at as number));
  for (const d of wanted) {
    if (kept.has(d)) continue;
    const { startsAt, endsAt } = instants(d, rule);
    if (endsAt < c.now() || [...taken].some((t) => Math.abs(t - startsAt) < 18 * 3_600_000)) continue;
    const wid = await createWorkshop(c, { ...sessionOf(details, d, rule), rotate: details.rotate, exit: details.exit }, by);
    c.db.run('UPDATE workshops SET series_id = ?, program_id = ? WHERE id = ?', id, details.programId, wid);
    created++;
  }
  c.db.update('series', id, { rule: JSON.stringify(rule), details: JSON.stringify(details), program_id: details.programId });
  audit(c, by, 'series.update', id, { created, changed, cancelled });
  return { created, changed, cancelled };
}

export function endSeries(c: Ctx, id: string, by: string) {
  const list = changeable(c, id);
  c.db.tx(() => {
    for (const w of list) cancelSession(c, w.id);
    c.db.run('UPDATE series SET ended_at = ? WHERE id = ?', c.now(), id);
    audit(c, by, 'series.end', id, { cancelled: list.length });
  });
  return { cancelled: list.length };
}

/** Who may change a series: whoever may change its sessions (its creator, its lead, or a manager). */
export function seriesOf(c: Ctx, id: string): { row: Row; rule: Rule; details: Details } {
  const row = c.db.get('SELECT * FROM series WHERE id = ?', id);
  if (!row) throw bad('Series not found.', 'not_found');
  return { row, rule: JSON.parse(row.rule), details: JSON.parse(row.details) };
}
export const firstSession = (c: Ctx, id: string) => { const r = c.db.get('SELECT id FROM workshops WHERE series_id = ? ORDER BY starts_at LIMIT 1', id); return r ? getWorkshop(c, r.id) : undefined; };
