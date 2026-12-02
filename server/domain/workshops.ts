import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { randomDigits, safeEqual, token } from '../lib/crypto.ts';
import { bad, Fail, type Ctx } from '../ctx.ts';
import type { Row } from '../db.ts';
import { rules } from './people.ts';
import { can } from '../../shared/roles.ts';
import { codeCheckByte, isCode, ROTATE_AHEAD, ROTATE_BACK, stepAt, stepBytes, truncate, weakCode } from '../../shared/code.ts';
import { HOUR, MIN } from '../../shared/time.ts';
import type { ActiveWorkshop, Workshop } from '../../shared/types.ts';

const GRACE = 5 * MIN;
const SELECT = `SELECT w.*, l.name AS constellator, p.name AS program, p.color AS program_color FROM workshops w JOIN licenses l ON l.id = w.constellator_id LEFT JOIN programs p ON p.id = w.program_id`;

export const toWorkshop = (r: Row): Workshop => ({
  id: r.id, groupId: r.group_id, title: r.title, city: r.city, venue: r.venue, address: r.address, note: r.note,
  startsAt: r.starts_at, endsAt: r.ends_at, constellatorId: r.constellator_id, constellator: r.constellator, status: r.status, rotating: !!r.rotate_enc,
  programId: r.program_id ?? null, program: r.program ?? null, programColor: r.program_color ?? null, seriesId: r.series_id ?? null,
});
export const getWorkshop = (c: Ctx, id: string): Row | undefined => c.db.get(`${SELECT} WHERE w.id = ?`, id);
export const listWorkshops = (c: Ctx, from: number, to: number): Row[] =>
  c.db.all(`${SELECT} WHERE w.ends_at >= ? AND w.starts_at <= ? ORDER BY w.starts_at`, from, to);

const currentCode = (c: Ctx, id: string, kind: 'entry' | 'exit') =>
  c.db.get('SELECT * FROM workshop_codes WHERE workshop_id = ? AND kind = ? AND valid_to IS NULL', id, kind);

export function withVerifiers(c: Ctx, r: Row): ActiveWorkshop {
  const e = currentCode(c, r.id, 'entry')!, x = currentCode(c, r.id, 'exit');
  return { ...toWorkshop(r), entry: { salt: e.salt, check: e.check_byte }, exit: x ? { salt: x.salt, check: x.check_byte } : null };
}
export function revealCodes(c: Ctx, id: string): { code: string; exitCode: string | null } {
  return {
    code: c.vault.open('workshop_codes.code', currentCode(c, id, 'entry')!.code_enc)!,
    exitCode: c.vault.open('workshop_codes.code', currentCode(c, id, 'exit')?.code_enc),
  };
}
// ───────────── rotating codes ─────────────
export const rotateKey = (c: Ctx, workshopId: string): string | null =>
  c.vault.open('workshops.rotate', c.db.get('SELECT rotate_enc FROM workshops WHERE id = ?', workshopId)?.rotate_enc) ?? null;
export const newRotateKey = (c: Ctx) => c.vault.seal('workshops.rotate', randomBytes(20).toString('base64'));
export const rotatingAt = (keyB64: string, step: number) => truncate(createHmac('sha256', Buffer.from(keyB64, 'base64')).update(stepBytes(step)).digest());
function rotatingMatches(keyB64: string, code: string, at: number): boolean {
  const s = stepAt(at);
  let ok = false;
  for (let k = s - ROTATE_BACK; k <= s + ROTATE_AHEAD; k++) if (safeEqual(rotatingAt(keyB64, k), code)) ok = true;
  return ok;
}

/** True when `code` was valid at instant `at`. Old codes stay valid for the time they were in force, so offline check-ins survive a change. */
export function codeMatches(c: Ctx, workshopId: string, kind: 'entry' | 'exit', code: string, at: number): boolean {
  const key = rotateKey(c, workshopId);
  // A rotating code serves arrival, and departure too unless a separate (fixed) departure code is shown at the end.
  if (key && (kind === 'entry' || !currentCode(c, workshopId, 'exit'))) return rotatingMatches(key, code, at);
  const pick = (k: string) => c.db.all(
    'SELECT code_enc FROM workshop_codes WHERE workshop_id = ? AND kind = ? AND valid_from <= ? AND (valid_to IS NULL OR valid_to >= ?)', workshopId, k, at + GRACE, at - GRACE);
  let list = pick(kind);
  if (kind === 'exit' && list.length === 0) list = pick('entry');
  let ok = false;
  for (const r of list) if (safeEqual(c.vault.open('workshop_codes.code', r.code_enc)!, code)) ok = true;
  return ok;
}

/** Every code in use by workshops that overlap the given window, so one code never means two workshops. */
function codesInUse(c: Ctx, from: number, to: number, exceptId: string | null): Set<string> {
  const rows = c.db.all(`SELECT k.code_enc FROM workshop_codes k JOIN workshops w ON w.id = k.workshop_id
    WHERE w.status = 'published' AND w.ends_at >= ? AND w.starts_at <= ? AND w.id <> ?`, from - 12 * HOUR, to + 12 * HOUR, exceptId ?? '');
  return new Set(rows.map((r) => c.vault.open('workshop_codes.code', r.code_enc)!));
}
export function suggestCode(taken: Set<string> = new Set()): string {
  for (;;) { const k = randomDigits(6); if (!weakCode(k) && !taken.has(k)) return k; }
}
function checkCode(code: string, taken: Set<string>) {
  const weak = weakCode(code);
  if (weak) throw bad(weak, 'weak_code');
  if (taken.has(code)) throw bad('That code is already used by another session at the same time.', 'code_taken');
}
async function codeRow(workshopId: string, kind: 'entry' | 'exit', code: string, c: Ctx, from: number) {
  const salt = token(12);
  return { workshop_id: workshopId, kind, code_enc: c.vault.seal('workshop_codes.code', code), salt, check_byte: await codeCheckByte(salt, code), valid_from: from };
}

export type WorkshopInput = {
  title: string; city: string; venue: string; address: string; note: string; startsAt: number; endsAt: number; constellatorId: string; staff: string[];
  /** Fixed codes are for the demo only; everyone else gets generated ones. `exit` asks for a separate departure code. */
  code?: string; exitCode?: string | null; exit?: boolean; groupId?: string | null;
  /** A code that changes every 30 seconds instead of one for the whole day. */
  rotate?: boolean;
  programId?: string | null;
};
function validate(c: Ctx, w: Pick<WorkshopInput, 'startsAt' | 'endsAt' | 'constellatorId' | 'staff'>) {
  if (w.endsAt <= w.startsAt) throw bad('The session must end after it starts.');
  if (w.endsAt - w.startsAt > 20 * HOUR) throw bad('One day of a session can last 20 hours at most.');
  const l = c.db.get(`SELECT kind FROM licenses WHERE id = ? AND active = 1`, w.constellatorId);
  if (!l || !can(l.kind, 'session.lead')) throw bad('Choose a facilitator with an active role.', 'bad_lead');
  for (const s of w.staff) if (!c.db.get('SELECT 1 FROM licenses WHERE id = ? AND active = 1', s)) throw bad('A team member has no active role.');
}
export async function createWorkshop(c: Ctx, w: WorkshopInput, createdBy: string | null): Promise<string> {
  const id = randomUUID();
  // Codes are made here, never typed: nobody can pick an easy or a reused one.
  const used = codesInUse(c, w.startsAt, w.endsAt, null);
  const entry = w.code ?? suggestCode(used);
  if (w.exit && !w.exitCode) w = { ...w, exitCode: suggestCode(new Set([...used, entry])) };
  const rows = [await codeRow(id, 'entry', entry, c, 0)];
  if (w.exitCode) rows.push(await codeRow(id, 'exit', w.exitCode, c, 0));
  c.db.tx(() => {
    validate(c, w);
    const taken = codesInUse(c, w.startsAt, w.endsAt, null);
    checkCode(entry, taken);
    if (w.exitCode) { if (w.exitCode === entry) throw bad('The check-out code must differ from the check-in code.'); checkCode(w.exitCode, taken); }
    c.db.insert('workshops', {
      id, group_id: w.groupId ?? null, title: w.title, city: w.city, venue: w.venue, address: w.address, note: w.note, starts_at: w.startsAt, ends_at: w.endsAt,
      constellator_id: w.constellatorId, created_by: createdBy, created_at: c.now(), rotate_enc: w.rotate ? newRotateKey(c) : null, program_id: w.programId ?? null,
    });
    for (const s of new Set(w.staff)) c.db.insert('workshop_staff', { workshop_id: id, license_id: s });
    for (const r of rows) c.db.insert('workshop_codes', r);
  });
  return id;
}
export function updateWorkshop(c: Ctx, id: string, w: Omit<WorkshopInput, 'code' | 'exitCode' | 'groupId'>) {
  c.db.tx(() => {
    validate(c, w);
    const own = revealCodes(c, id);
    const taken = codesInUse(c, w.startsAt, w.endsAt, id);
    if (taken.has(own.code) || (own.exitCode && taken.has(own.exitCode))) throw bad('At the new time the same code is already in use. Change the code first.', 'code_taken');
    const started = c.db.get('SELECT starts_at FROM workshops WHERE id = ?', id)!.starts_at;
    if (started !== w.startsAt && c.db.get('SELECT 1 FROM attendance WHERE workshop_id = ?', id)) throw bad('The start cannot change once people have checked in.');
    c.db.update('workshops', id, {
      title: w.title, city: w.city, venue: w.venue, address: w.address, note: w.note, starts_at: w.startsAt, ends_at: w.endsAt, constellator_id: w.constellatorId,
    });
    c.db.run('DELETE FROM workshop_staff WHERE workshop_id = ?', id);
    for (const s of new Set(w.staff)) c.db.insert('workshop_staff', { workshop_id: id, license_id: s });
  });
}
export async function setCodes(c: Ctx, id: string, code: string, exitCode: string | null) {
  if (!isCode(code)) throw bad('The code must have exactly 6 digits.');
  const now = c.now();
  const entry = await codeRow(id, 'entry', code, c, now);
  const exit = exitCode ? await codeRow(id, 'exit', exitCode, c, now) : null;
  c.db.tx(() => {
    const w = c.db.get('SELECT * FROM workshops WHERE id = ?', id)!;
    const own = revealCodes(c, id);
    const taken = codesInUse(c, w.starts_at, w.ends_at, id);
    if (exitCode === code) throw bad('The check-out code must differ from the check-in code.');
    for (const [kind, next, row, old] of [['entry', code, entry, own.code], ['exit', exitCode, exit, own.exitCode]] as const) {
      if (next === old) continue;
      if (next) checkCode(next, taken);
      c.db.run('UPDATE workshop_codes SET valid_to = ? WHERE workshop_id = ? AND kind = ? AND valid_to IS NULL', now, id, kind);
      if (row) c.db.insert('workshop_codes', row);
    }
  });
}

/** New generated codes: `renew` replaces the arrival code, `exit` keeps, adds or (false) removes the departure code. */
export async function regenerateCodes(c: Ctx, id: string, renew: boolean, exit: boolean, rotate?: boolean) {
  // Rotation: switched on or off here; a renewal of a rotating code also gets a new secret, so old screenshots die at once.
  const had = !!rotateKey(c, id);
  const want = rotate ?? had;
  if (want !== had || (want && renew)) c.db.run('UPDATE workshops SET rotate_enc = ? WHERE id = ?', want ? newRotateKey(c) : null, id);
  const w = c.db.get('SELECT * FROM workshops WHERE id = ?', id)!;
  const own = revealCodes(c, id);
  const used = codesInUse(c, w.starts_at, w.ends_at, id);
  used.add(own.code); if (own.exitCode) used.add(own.exitCode);
  const code = renew ? suggestCode(used) : own.code;
  used.add(code);
  const exitCode = !exit ? null : renew || !own.exitCode ? suggestCode(used) : own.exitCode;
  await setCodes(c, id, code, exitCode);
  return { code, exitCode };
}

/** Staff run the sessions they lead, created, or are on the team of; managers run all of them. */
export function canManage(c: Ctx, w: Row, licenseId: string): boolean {
  if (can(c.db.get('SELECT kind FROM licenses WHERE id = ? AND active = 1', licenseId)?.kind, 'session.all')) return true;
  return w.constellator_id === licenseId || w.created_by === licenseId ||
    !!c.db.get('SELECT 1 FROM workshop_staff WHERE workshop_id = ? AND license_id = ?', w.id, licenseId);
}
export function managed(c: Ctx, id: string, licenseId: string): Row {
  const w = getWorkshop(c, id);
  if (!w || !canManage(c, w, licenseId)) throw new Fail(404, 'Session not found.', 'not_found');
  return w;
}
export function windowOf(c: Ctx, w: Row) {
  const r = rules(c);
  return { from: w.starts_at - r.earlyCheckInMin * MIN, lastIn: w.ends_at as number, lastOut: w.ends_at + r.lateCheckOutMin * MIN };
}
