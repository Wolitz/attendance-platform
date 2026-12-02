import type { FastifyBaseLogger, FastifyReply, FastifyRequest } from 'fastify';
import type { Config } from './config.ts';
import type { Org } from './tenancy.ts';
import { tr } from './i18n.ts';
import type { Params } from '../shared/i18n/index.ts';
import { type Action, can } from '../shared/roles.ts';
import type { Db, Row } from './db.ts';
import type { Mailer } from './lib/mailer.ts';
import { sha256, token, type Vault } from './lib/crypto.ts';
import { DAY, HOUR, MIN } from '../shared/time.ts';

/** Everything a request needs. In multi-tenant mode cfg, db, vault and org belong to the organization of the current request. */
export type Ctx = { cfg: Config; db: Db; vault: Vault; mail: Mailer; log: FastifyBaseLogger; now: () => number; org: Org };

/** An error whose message is safe to show to the person. The English message is translated for the request. */
export class Fail extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, message: string, code = 'error', params?: Params | (string | number)[]) { super(tr(message, params)); this.status = status; this.code = code; }
}
export const bad = (m: string, code = 'invalid', params?: Params | (string | number)[]) => new Fail(400, m, code, params);
export const notFound = () => new Fail(404, 'Not found.', 'not_found');

// ───────────── audit: append-only and hash-chained; detail must not hold personal data ─────────────
export function audit(c: Ctx, actor: string, action: string, target: string | null = null, detail: Record<string, unknown> = {}) {
  c.db.tx(() => {
    const prev = (c.db.get('SELECT hash FROM audit ORDER BY id DESC LIMIT 1')?.hash as string) ?? '0';
    const at = c.now();
    const body = JSON.stringify(detail);
    c.db.insert('audit', { at, actor, action, target, detail: body, prev, hash: auditHash(c, prev, at, actor, action, target, body) });
  });
}
const auditHash = (c: Ctx, prev: string, at: number, actor: string, action: string, target: string | null, detail: string) =>
  c.vault.mac('audit', JSON.stringify([prev, at, actor, action, target, detail]));
export function verifyAudit(c: Ctx): { ok: boolean; rows: number; brokenAt: number | null } {
  let prev = '0', rows = 0;
  for (const r of c.db.all('SELECT * FROM audit ORDER BY id')) {
    rows++;
    if (r.prev !== prev || r.hash !== auditHash(c, r.prev, r.at, r.actor, r.action, r.target, r.detail)) return { ok: false, rows, brokenAt: r.id };
    prev = r.hash;
  }
  return { ok: true, rows, brokenAt: null };
}

// ───────────── throttling that survives restarts ─────────────
export function throttle(c: Ctx, key: string, max: number, windowMs: number) {
  const now = c.now();
  const k = c.vault.mac('throttle', key);
  const r = c.db.get('SELECT count, reset_at FROM throttle WHERE key = ?', k);
  if (r && r.reset_at > now) {
    if (r.count >= max) throw new Fail(429, 'Too many attempts. Please try again a little later.', 'throttled');
    c.db.run('UPDATE throttle SET count = count + 1 WHERE key = ?', k);
  } else c.db.run('INSERT INTO throttle (key, count, reset_at) VALUES (?, 1, ?) ON CONFLICT(key) DO UPDATE SET count = 1, reset_at = excluded.reset_at', k, now + windowMs);
}
export const unthrottle = (c: Ctx, key: string) => c.db.run('DELETE FROM throttle WHERE key = ?', c.vault.mac('throttle', key));

// ───────────── sessions ─────────────
export type Kind = 'app' | 'admin';
const LIFE = { app: { max: 90 * DAY, idle: 45 * DAY }, admin: { max: 10 * HOUR, idle: 45 * MIN } };
/** Long enough for a full workshop day, from setting up to the last departure. */
export const ELEVATION = 16 * HOUR;

const cookieName = (c: Ctx, kind: Kind) => `${c.cfg.origin.startsWith('https:') ? '__Host-' : ''}ap_${kind}`;
const cookieOpts = (c: Ctx) => ({ path: '/', httpOnly: true, sameSite: 'lax' as const, secure: c.cfg.origin.startsWith('https:') });

export function startSession(c: Ctx, reply: FastifyReply, accountId: string, kind: Kind, agent: string | undefined) {
  const t = token();
  const now = c.now();
  c.db.insert('sessions', {
    token_hash: sha256(t), account_id: accountId, kind, created_at: now, last_seen: now, expires_at: now + LIFE[kind].max, agent: (agent ?? '').slice(0, 160),
  });
  // Keep at most 10 sessions per account.
  c.db.run(`DELETE FROM sessions WHERE account_id = ? AND token_hash NOT IN (SELECT token_hash FROM sessions WHERE account_id = ? ORDER BY last_seen DESC LIMIT 10)`, accountId, accountId);
  reply.setCookie(cookieName(c, kind), t, { ...cookieOpts(c), maxAge: Math.floor(LIFE[kind].max / 1000) });
}
export function endSession(c: Ctx, req: FastifyRequest, reply: FastifyReply, kind: Kind) {
  const t = req.cookies[cookieName(c, kind)];
  if (t) c.db.run('DELETE FROM sessions WHERE token_hash = ?', sha256(t));
  reply.clearCookie(cookieName(c, kind), cookieOpts(c));
}

export type Session = { hash: string; accountId: string; personId: string; email: string; createdAt: number; elevatedUntil: number; account: Row };
function loadSession(c: Ctx, req: FastifyRequest, kind: Kind): Session | null {
  const t = req.cookies[cookieName(c, kind)];
  if (!t || t.length > 100) return null;
  const now = c.now();
  const r = c.db.get(`SELECT s.token_hash, s.created_at AS s_created, s.last_seen, s.expires_at, s.elevated_until, s.challenge, a.* FROM sessions s JOIN accounts a ON a.id = s.account_id WHERE s.token_hash = ? AND s.kind = ?`, sha256(t), kind);
  if (!r) return null;
  if (r.expires_at < now || r.last_seen + LIFE[kind].idle < now) { c.db.run('DELETE FROM sessions WHERE token_hash = ?', r.token_hash); return null; }
  if ((r.role === 'admin') !== (kind === 'admin')) return null;
  if (now - r.last_seen > MIN) c.db.run('UPDATE sessions SET last_seen = ? WHERE token_hash = ?', now, r.token_hash);
  return { hash: r.token_hash, accountId: r.id, personId: r.person_id, email: r.email, createdAt: r.s_created, elevatedUntil: r.elevated_until, account: r };
}
export function requireUser(c: Ctx, req: FastifyRequest): Session {
  const s = loadSession(c, req, 'app');
  if (!s || !s.personId) throw new Fail(401, 'Please sign in again.', 'signed_out');
  return s;
}
/** `setup`: the routes an administrator may use before required two-step sign-in is switched on. */
export function requireAdmin(c: Ctx, req: FastifyRequest, setup = false): Session {
  const s = loadSession(c, req, 'admin');
  if (!s) throw new Fail(401, 'Please sign in again.', 'signed_out');
  if (c.cfg.adminTotp && !s.account.totp_enc && !setup) throw new Fail(403, 'First switch on two-step sign-in in My account.', 'totp_setup');
  return s;
}
export type License = { id: string; name: string; email: string; kind: string };
export const activeLicense = (c: Ctx, email: string) =>
  c.db.get<License>('SELECT id, name, email, kind FROM licenses WHERE email = ? AND active = 1', email);
/** Checked on every organizer request, so revoking a licence takes effect at once. `action` is checked against the role table. */
export function requireOrganizer(c: Ctx, req: FastifyRequest, opts: { elevated?: boolean; action?: Action } = {}): Session & { license: License } {
  const s = requireUser(c, req);
  const license = activeLicense(c, s.email);
  if (!license) throw new Fail(403, 'You have no active staff role.', 'license_revoked');
  if (opts.action && !can(license.kind, opts.action)) throw new Fail(403, 'Your role does not allow this.', 'forbidden_role');
  if (opts.elevated !== false && s.elevatedUntil < c.now()) throw new Fail(403, 'Confirm your identity for organizer mode.', 'elevate');
  return { ...s, license };
}
