import { tr } from '../i18n.ts';
import { randomUUID } from 'node:crypto';
import type { SQLInputValue } from 'node:sqlite';
import { randomDigits } from '../lib/crypto.ts';
import { bad, type Ctx } from '../ctx.ts';
import type { Row } from '../db.ts';
import { luhnDigit } from '../../shared/code.ts';
import { countryOfPhone } from '../../shared/countries.ts';
import { DEFAULT_SCALE, DEFAULT_TIERS, type Scale, type Tier } from '../../shared/scoring.ts';
import { DEFAULT_RULES, type Rules } from '../../shared/types.ts';
import { WAIVER_VERSION } from '../../shared/legal.ts';
import { DEFAULT_GAMIFICATION, type Gamification } from '../../shared/streak.ts';

/** Case- and accent-insensitive search key: "Đorđe Šćepanović" → "djordje scepanovic". */
export function searchKey(...parts: (string | null | undefined)[]): string {
  return parts.filter(Boolean).join(' ').toLowerCase().replace(/đ/g, 'dj').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim();
}
export const cleanName = (s: string) => s.normalize('NFC').replace(/[\u0000-\u001f\u007f<>]/g, '').replace(/\s+/g, ' ').trim();
export const cleanEmail = (s: string) => s.trim().toLowerCase();

export function newMemberNo(c: Ctx): string {
  for (let i = 0; i < 50; i++) {
    const body = randomDigits(7);
    const no = body + luhnDigit(body);
    if (body[0] !== '0' && !c.db.get('SELECT 1 FROM persons WHERE member_no = ?', no)) return no;
  }
  throw new Error('member number space exhausted');
}

export type NewPerson = {
  id?: string; memberNo?: string; firstName: string; lastName: string; email?: string | null; phone?: string | null; city?: string | null; country?: string | null;
  source?: string | null; gdpr?: { at: number; version: string; method: string } | null; waiver?: { at: number; version: string; method: string; name: string } | null;
  via: 'register' | 'import' | 'walkin' | 'admin'; batch?: string | null;
};
export function createPerson(c: Ctx, p: NewPerson): string {
  const id = p.id ?? randomUUID();
  const first = cleanName(p.firstName), last = cleanName(p.lastName);
  if (!first) throw bad('The first name is required.');
  c.db.insert('persons', {
    id, member_no: p.memberNo ?? newMemberNo(c), first_name: first, last_name: last, search: searchKey(first, last),
    email: p.email ? cleanEmail(p.email) : null, phone_enc: c.vault.seal('persons.phone', p.phone), city: p.city ? cleanName(p.city) : null,
    country: p.country ?? (p.phone ? countryOfPhone(p.phone)?.name ?? null : null), source: p.source ?? null,
    gdpr_at: p.gdpr?.at ?? null, gdpr_version: p.gdpr?.version ?? null, gdpr_method: p.gdpr?.method ?? null,
    waiver_at: p.waiver?.at ?? null, waiver_version: p.waiver?.version ?? null, waiver_method: p.waiver?.method ?? null, waiver_name: p.waiver?.name ?? null,
    created_via: p.via, created_at: c.now(), import_batch: p.batch ?? null,
  });
  return id;
}
export function getPerson(c: Ctx, id: string): Row | undefined {
  return c.db.get('SELECT * FROM persons WHERE id = ? AND deleted_at IS NULL', id);
}
export function updatePerson(c: Ctx, id: string, patch: { firstName?: string; lastName?: string; phone?: string | null; city?: string | null; email?: string | null; source?: string | null; country?: string | null }) {
  const p = getPerson(c, id);
  if (!p) throw bad('The participant does not exist.');
  const v: Record<string, SQLInputValue> = {};
  if (patch.firstName !== undefined || patch.lastName !== undefined) {
    const first = patch.firstName !== undefined ? cleanName(patch.firstName) : p.first_name;
    const last = patch.lastName !== undefined ? cleanName(patch.lastName) : p.last_name;
    if (!first) throw bad('The first name is required.');
    Object.assign(v, { first_name: first, last_name: last, search: searchKey(first, last) });
  }
  if (patch.phone !== undefined) {
    v.phone_enc = c.vault.seal('persons.phone', patch.phone);
    if (patch.phone) v.country = countryOfPhone(patch.phone)?.name ?? p.country;
  }
  if (patch.country !== undefined) v.country = patch.country;
  if (patch.city !== undefined) v.city = patch.city ? cleanName(patch.city) : null;
  if (patch.source !== undefined) v.source = patch.source;
  if (patch.email !== undefined) {
    const e = patch.email ? cleanEmail(patch.email) : null;
    if (e && c.db.get('SELECT 1 FROM persons WHERE email = ? AND id <> ?', e, id)) throw bad('That email already belongs to another participant.');
    if (c.db.get('SELECT 1 FROM accounts WHERE person_id = ?', id) && e !== p.email) throw bad('The participant has an account, so only they can change the email.');
    v.email = e;
  }
  c.db.update('persons', id, v);
}

/** A statement counts if it was signed for the current version (or on paper), or if the organization uses no statement. */
export const waiverOk = (p: Row, version = WAIVER_VERSION, enabled = true) => !enabled || (p.waiver_at !== null && (p.waiver_method !== 'digital' || p.waiver_version === version));
export const fullName = (p: Row) => `${p.first_name} ${p.last_name}`.trim();
export const phoneOf = (c: Ctx, p: Row) => c.vault.open('persons.phone', p.phone_enc);

/** Points that count: confirmed attendance plus adjustments (imported balances, manual corrections). */
export function totals(c: Ctx, personId: string): { points: number; visits: number } {
  const a = c.db.get(`SELECT COALESCE(SUM(points), 0) p, COUNT(*) v FROM attendance WHERE person_id = ? AND review = 'ok'`, personId)!;
  const b = c.db.get('SELECT COALESCE(SUM(amount), 0) p, COALESCE(SUM(visits), 0) v FROM adjustments WHERE person_id = ?', personId)!;
  return { points: a.p + b.p, visits: a.v + b.v };
}

// ───────────── settings ─────────────
export function setting<T>(c: Ctx, key: string, fallback: T): T {
  const r = c.db.get('SELECT value FROM settings WHERE key = ?', key);
  return r ? (JSON.parse(r.value) as T) : fallback;
}
export const saveSetting = (c: Ctx, key: string, value: unknown) =>
  c.db.run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, JSON.stringify(value));
export const rules = (c: Ctx): Rules => ({ ...DEFAULT_RULES, ...setting<Partial<Rules>>(c, 'rules', {}) });
export const gamification = (c: Ctx): Gamification => ({ ...DEFAULT_GAMIFICATION, ...setting<Partial<Gamification>>(c, 'gamification', {}) });
// Default level names are translated; names an administrator saved are shown as written.
export const tiers = (c: Ctx): Tier[] => setting<Tier[] | null>(c, 'tiers', null) ?? DEFAULT_TIERS.map((t) => ({ ...t, name: tr(t.name) }));
/** The scale in force when the workshop was held, so later changes never rewrite history. */
export function scaleAt(c: Ctx, at: number): Scale {
  const r = c.db.get('SELECT scale FROM scoring WHERE effective_from <= ? ORDER BY effective_from DESC, id DESC LIMIT 1', at);
  return r ? JSON.parse(r.scale) : DEFAULT_SCALE;
}

/** Erases a person. Attendance stays as anonymous statistics. */
export function erasePerson(c: Ctx, id: string) {
  c.db.tx(() => {
    const p = getPerson(c, id);
    if (!p) throw bad('The participant does not exist.');
    const acc = c.db.get('SELECT id, email FROM accounts WHERE person_id = ?', id);
    if (acc) {
      c.db.run('DELETE FROM pending WHERE email = ?', acc.email);
      c.db.run('DELETE FROM events WHERE account_id = ?', acc.id);
      c.db.run('DELETE FROM devices WHERE account_id = ?', acc.id);
      c.db.run('DELETE FROM accounts WHERE id = ?', acc.id);
    }
    c.db.run('DELETE FROM follows WHERE person_id = ?', id);
    c.db.run(`UPDATE works SET topic_enc = NULL, status = CASE WHEN status IN ('waiting','planned') THEN 'cancelled' ELSE status END WHERE person_id = ?`, id);
    c.db.run(`UPDATE adjustments SET reason = 'obrisan korisnik' WHERE person_id = ?`, id);
    // Certificates stop working and lose the name and the sessions.
    c.db.run(`UPDATE certificates SET revoked_at = COALESCE(revoked_at, ?), details = ? WHERE person_id = ?`, c.now(), JSON.stringify({ name: '', org: '', program: null, sessions: [] }), id);
    c.db.update('persons', id, {
      first_name: 'Obrisan', last_name: 'korisnik', search: '', email: null, phone_enc: null, city: null, source: null, waiver_name: null,
      block_note_enc: null, deleted_at: c.now(),
    });
  });
}
