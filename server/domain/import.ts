import { randomUUID } from 'node:crypto';
import { tr } from '../i18n.ts';
import { z } from 'zod';
import { audit, bad, type Ctx } from '../ctx.ts';
import { readWorkbook, toXlsx, type Cell, type Column, type Sheet } from '../lib/excel.ts';
import { cleanEmail, cleanName, createPerson, searchKey } from './people.ts';
import { COUNTRIES, countryOfPhone, SOURCES } from '../../shared/countries.ts';
import { isMemberNo } from '../../shared/code.ts';
import { departureInstant, HOUR, isDate, isTime, zonedToUtc } from '../../shared/time.ts';

// Agreed workbook format, in Serbian (the original) or English. Sheet names and headers are matched without case or accents.
export const SHEETS: Record<'people' | 'visits' | 'works', { name: string; en: string; columns: (Column & { key: string; required?: boolean; en: string })[] }> = {
  people: { name: 'Ucesnici', en: 'Participants', columns: [
    { key: 'first', title: 'Ime', en: 'First name', required: true }, { key: 'last', title: 'Prezime', en: 'Last name', required: true }, { key: 'email', title: 'Email', en: 'Email', required: true, width: 28 },
    { key: 'phone', title: 'Telefon', en: 'Phone' }, { key: 'city', title: 'Grad', en: 'City' }, { key: 'country', title: 'Država', en: 'Country' }, { key: 'source', title: 'Kako ste čuli za nas', en: 'How did you hear about us' },
    { key: 'points', title: 'Ukupno bodova', en: 'Total points' }, { key: 'visits', title: 'Broj dolazaka', en: 'Number of visits' }, { key: 'gdpr', title: 'GDPR', en: 'GDPR' }, { key: 'waiver', title: 'Izjava', en: 'Statement' }, { key: 'member', title: 'Članski broj', en: 'Member number' },
  ] },
  visits: { name: 'Prisustvo', en: 'Attendance', columns: [
    { key: 'email', title: 'Email', en: 'Email', required: true, width: 28 }, { key: 'date', title: 'Datum', en: 'Date', required: true }, { key: 'label', title: 'Radionica', en: 'Session', width: 28 }, { key: 'city', title: 'Grad', en: 'City' },
    { key: 'in', title: 'Dolazak', en: 'Check-in', required: true }, { key: 'out', title: 'Odlazak', en: 'Check-out', required: true }, { key: 'points', title: 'Bodovi', en: 'Points', required: true },
  ] },
  works: { name: 'Radovi', en: 'Assignments', columns: [
    { key: 'email', title: 'Email', en: 'Email', required: true, width: 28 }, { key: 'ordinal', title: 'Redni broj', en: 'Number', required: true }, { key: 'status', title: 'Status', en: 'Status', required: true }, { key: 'date', title: 'Datum', en: 'Date' },
  ] },
};

type P = { row: number; first: string; last: string; email: string; phone: string | null; city: string | null; country: string | null; source: string | null; points: number; visits: number; gdpr: boolean; waiver: boolean; member: string | null };
type V = { row: number; email: string; date: string; label: string | null; city: string | null; in: number; out: number; points: number };
type K = { row: number; email: string; ordinal: number; status: 'done' | 'waiting'; date: number | null };
export type Problem = { sheet: string; row: number; column: string; message: string };
export type Plan = { fileName: string; people: P[]; visits: V[]; works: K[]; problems: Problem[]; create: number; update: number; points: number };

const str = (v: Cell) => (v === null || v === undefined ? '' : v instanceof Date ? '' : String(v).trim());
const emailOk = (s: string) => z.email().safeParse(s).success && s.length <= 254;
function asDate(v: Cell): string | null {
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v.toISOString().slice(0, 10);
  const s = str(v);
  const m = /^(\d{1,2})\.\s?(\d{1,2})\.\s?(\d{4})\.?$/.exec(s);
  const iso = m ? `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}` : s;
  return isDate(iso) ? iso : null;
}
function asTime(v: Cell): string | null {
  if (v instanceof Date) return v.toISOString().slice(11, 16);
  if (typeof v === 'number' && v >= 0 && v < 1) { const t = Math.round(v * 1440) % 1440; return `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`; }
  const m = /^(\d{1,2})[:.](\d{2})(?::\d{2})?$/.exec(str(v));
  const t = m ? `${m[1].padStart(2, '0')}:${m[2]}` : '';
  return isTime(t) ? t : null;
}
function asInt(v: Cell): number | null {
  if (v === null || str(v) === '') return 0;
  const n = typeof v === 'number' ? v : Number(str(v).replace(/\s/g, ''));
  return Number.isInteger(n) && n >= 0 && n <= 10_000_000 ? n : null;
}
const asYes = (v: Cell) => v === true || ['da', 'yes', 'true', '1', 'x'].includes(str(v).toLowerCase());
function asPhone(v: Cell): string | null | undefined {
  const s = str(v).replace(/[\s()/\-.]/g, '').replace(/^00/, '+');
  if (!s) return null;
  const full = s.startsWith('+') ? s : `+${s}`;
  return /^\+[1-9]\d{7,14}$/.test(full) ? full : undefined;
}

function table(sheets: Sheet[], kind: keyof typeof SHEETS, problems: Problem[]): { row: number; get: (k: string) => Cell }[] {
  const def = SHEETS[kind];
  const s = sheets.find((x) => [def.name, def.en].some((n) => searchKey(x.name) === searchKey(n)));
  if (!s) { if (kind === 'people') problems.push({ sheet: def.name, row: 0, column: '', message: tr('The “Ucesnici” sheet is missing.') }); return []; }
  const head = (s.rows[0] ?? []).map((h) => searchKey(str(h)));
  const at = new Map<string, number>();
  for (const c of def.columns) {
    const i = head.findIndex((h) => h === searchKey(c.title) || h === searchKey(c.en));
    if (i >= 0) at.set(c.key, i);
    else if (c.required) problems.push({ sheet: def.name, row: 1, column: c.title, message: tr('The column is missing.') });
  }
  if (problems.some((p) => p.sheet === def.name)) return [];
  if (s.rows.length > 100_001) throw bad('At most 100,000 rows per sheet.');
  return s.rows.slice(1).map((r, i) => ({ row: i + 2, get: (k: string) => { const j = at.get(k); return j === undefined ? null : r[j] ?? null; } }))
    .filter((r) => def.columns.some((c) => { const v = r.get(c.key); return v !== null && v !== ''; }));
}

export async function planImport(c: Ctx, fileName: string, file: Buffer): Promise<Plan> {
  const sheets = await readWorkbook(file);
  const problems: Problem[] = [];
  const people: P[] = [], visits: V[] = [], works: K[] = [];
  const emails = new Set<string>(), members = new Set<string>();
  for (const r of table(sheets, 'people', problems)) {
    const err = (column: string, message: string) => problems.push({ sheet: 'Ucesnici', row: r.row, column, message: tr(message) });
    const first = cleanName(str(r.get('first'))), last = cleanName(str(r.get('last'))), email = cleanEmail(str(r.get('email')));
    if (!first || first.length > 60) err('Ime', 'The first name is not valid.');
    if (last.length > 60) err('Prezime', 'The last name is too long.');
    if (!emailOk(email)) err('Email', 'The email is not valid.');
    else if (emails.has(email)) err('Email', 'The email appears more than once in the spreadsheet.');
    emails.add(email);
    const phone = asPhone(r.get('phone'));
    if (phone === undefined) err('Telefon', 'Broj mora biti u obliku +381641234567.');
    const points = asInt(r.get('points')), nVisits = asInt(r.get('visits'));
    if (points === null) err('Ukupno bodova', 'Mora biti ceo broj.');
    if (nVisits === null) err('Broj dolazaka', 'Mora biti ceo broj.');
    const member = str(r.get('member')).replace(/\s/g, '') || null;
    if (member && !isMemberNo(member)) err('Članski broj', 'The number is not valid (8 digits with a check digit).');
    if (member && (members.has(member) || c.db.get('SELECT 1 FROM persons WHERE member_no = ? AND (email IS NULL OR email <> ?)', member, email))) err('Članski broj', 'The number already belongs to another participant.');
    if (member) members.add(member);
    const src = str(r.get('source')), country = str(r.get('country'));
    people.push({
      row: r.row, first, last, email, phone: phone ?? null, city: cleanName(str(r.get('city'))).slice(0, 60) || null,
      country: COUNTRIES.find((x) => searchKey(x.name) === searchKey(country))?.name ?? (country.slice(0, 60) || (phone ? countryOfPhone(phone)?.name ?? null : null)),
      source: src ? SOURCES.find((x) => searchKey(x) === searchKey(src)) ?? 'Drugo' : null,
      points: points ?? 0, visits: nVisits ?? 0, gdpr: asYes(r.get('gdpr')), waiver: asYes(r.get('waiver')), member,
    });
  }
  const known = (email: string) => emails.has(email);
  const seenDay = new Set<string>();
  for (const r of table(sheets, 'visits', problems)) {
    const err = (column: string, message: string) => problems.push({ sheet: 'Prisustvo', row: r.row, column, message: tr(message) });
    const email = cleanEmail(str(r.get('email'))), date = asDate(r.get('date')), tin = asTime(r.get('in')), tout = asTime(r.get('out')), points = asInt(r.get('points'));
    if (!known(email)) err('Email', 'The participant is not on the “Ucesnici” sheet.');
    if (!date) err('Datum', 'The date is not valid.');
    if (!tin) err('Dolazak', 'The time is not valid.');
    if (!tout) err('Odlazak', 'The time is not valid.');
    if (points === null) err('Bodovi', 'Mora biti ceo broj.');
    if (!date || !tin || !tout || points === null) continue;
    const label = cleanName(str(r.get('label'))).slice(0, 80) || null;
    const key = `${email}|${date}|${tin}`;
    if (seenDay.has(key)) { err('Datum', 'The same visit appears more than once in the spreadsheet.'); continue; }
    seenDay.add(key);
    const inAt = zonedToUtc(date, tin), outAt = departureInstant(inAt, tout);
    if (outAt - inAt > 20 * HOUR) err('Odlazak', 'The duration is longer than 20 hours.');
    visits.push({ row: r.row, email, date, label, city: cleanName(str(r.get('city'))).slice(0, 60) || null, in: inAt, out: outAt, points });
  }
  const waiting = new Set<string>();
  for (const r of table(sheets, 'works', problems)) {
    const err = (column: string, message: string) => problems.push({ sheet: 'Radovi', row: r.row, column, message: tr(message) });
    const email = cleanEmail(str(r.get('email'))), ordinal = asInt(r.get('ordinal')), s = searchKey(str(r.get('status'))), date = asDate(r.get('date'));
    const status = s === 'zavrseno' || s === 'done' ? 'done' as const : s === 'na cekanju' || s === 'waiting' ? 'waiting' as const : null;
    if (!known(email)) err('Email', 'The participant is not on the “Ucesnici” sheet.');
    if (!ordinal || ordinal > 999) err('Redni broj', 'Must be a number from 1.');
    if (!status) err('Status', 'Allowed: Završeno or Na čekanju (Done or Waiting).');
    if (status === 'done' && !date) err('Datum', 'A completed assignment must have a date.');
    if (status === 'waiting') { if (waiting.has(email)) err('Status', 'A participant can have only one assignment waiting.'); waiting.add(email); }
    if (status && ordinal) works.push({ row: r.row, email, ordinal, status, date: date ? zonedToUtc(date, '12:00') : null });
  }
  const sums = new Map<string, { p: number; v: number }>();
  for (const v of visits) { const s = sums.get(v.email) ?? { p: 0, v: 0 }; s.p += v.points; s.v++; sums.set(v.email, s); }
  for (const p of people) {
    const s = sums.get(p.email);
    if (s && p.points > 0 && s.p > p.points) problems.push({ sheet: 'Ucesnici', row: p.row, column: 'Ukupno bodova', message: tr('The sum of daily points ({0}) is more than the total ({1}).', [s.p, p.points]) });
    if (s && p.points === 0) p.points = s.p;
    if (s && p.visits < s.v) p.visits = s.v;
  }
  let update = 0;
  for (const p of people) if (c.db.get('SELECT 1 FROM persons WHERE email = ?', p.email)) update++;
  return { fileName: fileName.slice(0, 120), people, visits, works, problems, create: people.length - update, update, points: people.reduce((n, p) => n + p.points, 0) };
}

/** All or nothing. Running the same file twice does not double anybody's points. */
export function commitImport(c: Ctx, plan: Plan, by: string): { batch: string; created: number; updated: number; visits: number; works: number; skipped: number } {
  if (plan.problems.length) throw bad('Fix the mistakes in the spreadsheet before importing.');
  const batch = randomUUID();
  return c.db.tx(() => {
    const now = c.now();
    const ids = new Map<string, string>();
    let created = 0, updated = 0, visits = 0, works = 0, skipped = 0;
    const dayBy = new Map<string, V[]>();
    for (const v of plan.visits) dayBy.set(v.email, [...(dayBy.get(v.email) ?? []), v]);
    for (const p of plan.people) {
      const old = c.db.get('SELECT * FROM persons WHERE email = ?', p.email);
      let id: string;
      if (old) {
        id = old.id; updated++;
        // Only fill gaps: what the person already entered in the app wins.
        c.db.update('persons', id, {
          city: old.city ?? p.city, country: old.country ?? p.country, source: old.source ?? p.source, phone_enc: old.phone_enc ?? c.vault.seal('persons.phone', p.phone),
          gdpr_at: old.gdpr_at ?? (p.gdpr ? now : null), gdpr_version: old.gdpr_version ?? (p.gdpr ? 'excel' : null), gdpr_method: old.gdpr_method ?? (p.gdpr ? 'import' : null),
          waiver_at: old.waiver_at ?? (p.waiver ? now : null), waiver_version: old.waiver_version ?? (p.waiver ? 'excel' : null), waiver_method: old.waiver_method ?? (p.waiver ? 'import' : null),
        });
      } else {
        created++;
        id = createPerson(c, {
          firstName: p.first, lastName: p.last, email: p.email, phone: p.phone, city: p.city, country: p.country, source: p.source, memberNo: p.member ?? undefined, via: 'import', batch,
          gdpr: p.gdpr ? { at: now, version: 'excel', method: 'import' } : null, waiver: p.waiver ? { at: now, version: 'excel', method: 'import', name: `${p.first} ${p.last}` } : null,
        });
      }
      ids.set(p.email, id);
      let sum = 0, count = 0;
      for (const v of dayBy.get(p.email) ?? []) {
        sum += v.points; count++;
        if (c.db.get('SELECT 1 FROM attendance WHERE person_id = ? AND check_in = ? AND import_batch IS NOT NULL', id, v.in)) { skipped++; continue; }
        c.db.insert('attendance', {
          id: randomUUID(), person_id: id, day: v.date, label: v.label, label_city: v.city, check_in: v.in, check_out: v.out, in_method: 'import', out_method: 'import',
          raw_points: v.points, points: v.points, import_batch: batch, created_at: now,
        });
        visits++;
      }
      // Opening balance = the total from Excel minus the days listed, minus any balance an earlier import already gave.
      const had = c.db.get('SELECT COALESCE(SUM(amount),0) p, COALESCE(SUM(visits),0) v FROM adjustments WHERE person_id = ? AND import_batch IS NOT NULL', id)!;
      const amount = p.points - sum - had.p, nv = p.visits - count - had.v;
      if (amount > 0 || nv > 0) c.db.insert('adjustments', { id: randomUUID(), person_id: id, amount: Math.max(0, amount), visits: Math.max(0, nv), reason: 'Početno stanje iz Excela', created_by: by, created_at: now, import_batch: batch });
    }
    for (const k of plan.works) {
      const pid = ids.get(k.email)!;
      const clash = k.status === 'waiting' ? c.db.get(`SELECT 1 FROM works WHERE person_id = ? AND status = 'waiting'`, pid)
        : c.db.get(`SELECT 1 FROM works WHERE person_id = ? AND ordinal = ? AND status <> 'cancelled'`, pid, k.ordinal);
      if (clash) { skipped++; continue; }
      c.db.insert('works', { id: randomUUID(), person_id: pid, ordinal: k.ordinal, status: k.status, date: k.date, created_at: now, updated_at: now, import_batch: batch });
      works++;
    }
    const summary = { created, updated, visits, works, skipped };
    c.db.insert('import_batches', { id: batch, file_name: plan.fileName, created_by: by, created_at: now, summary: JSON.stringify(summary) });
    audit(c, by, 'import.commit', batch, summary);
    return { batch, ...summary };
  });
}

export function undoImport(c: Ctx, batch: string, by: string): { removed: number; kept: number } {
  return c.db.tx(() => {
    const b = c.db.get('SELECT * FROM import_batches WHERE id = ? AND undone_at IS NULL', batch);
    if (!b) throw bad('The import does not exist or was already undone.');
    c.db.run('DELETE FROM attendance WHERE import_batch = ?', batch);
    c.db.run('DELETE FROM adjustments WHERE import_batch = ?', batch);
    c.db.run(`DELETE FROM works WHERE import_batch = ? AND workshop_id IS NULL AND status IN ('done','waiting')`, batch);
    // People who already have an account or any activity since the import stay.
    const removed = c.db.run(`DELETE FROM persons WHERE import_batch = ?1 AND id NOT IN (SELECT person_id FROM accounts WHERE person_id IS NOT NULL)
      AND id NOT IN (SELECT person_id FROM attendance) AND id NOT IN (SELECT person_id FROM works) AND id NOT IN (SELECT person_id FROM adjustments)`, batch);
    const kept = c.db.run('UPDATE persons SET import_batch = NULL WHERE import_batch = ?', batch);
    c.db.update('import_batches', batch, { undone_at: c.now() });
    audit(c, by, 'import.undo', batch, { removed, kept });
    return { removed, kept };
  });
}

/** The template in English or in the original Serbian format; both are read back the same way. */
export function templateWorkbook(english = false): Promise<Buffer> {
  const rows: Record<string, Cell[][]> = english ? {
    people: [['Anna', 'Example', 'anna.example@example.com', '+447700900123', 'London', null, 'Instagram', 680, 3, 'YES', 'YES', null]],
    visits: [['anna.example@example.com', '2026-11-14', 'Weekend workshop, day 1', 'London', '08:55', '20:15', 300]],
    works: [['anna.example@example.com', 1, 'Done', '2026-11-14'], ['anna.example@example.com', 2, 'Waiting', null]],
  } : {
    people: [['Ana', 'Primer', 'ana.primer@example.com', '+381641234567', 'Beograd', 'Srbija', 'Instagram', 680, 3, 'DA', 'DA', null]],
    visits: [['ana.primer@example.com', '14.11.2026', 'Vikend radionica, dan 1', 'Beograd', '08:55', '20:15', 300]],
    works: [['ana.primer@example.com', 1, 'Završeno', '14.11.2026'], ['ana.primer@example.com', 2, 'Na čekanju', null]],
  };
  return toXlsx((Object.keys(SHEETS) as (keyof typeof SHEETS)[]).map((k) => ({ name: english ? SHEETS[k].en : SHEETS[k].name, columns: SHEETS[k].columns.map((c) => ({ ...c, title: english ? c.en : c.title })), rows: rows[k] })));
}
