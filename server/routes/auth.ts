import { randomUUID } from 'node:crypto';
import { tr } from '../i18n.ts';
import { orgPublic } from '../domain/org.ts';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { generateAuthenticationOptions, generateRegistrationOptions, verifyAuthenticationResponse, verifyRegistrationResponse } from '@simplewebauthn/server';
import { audit, bad, type Ctx, ELEVATION, endSession, Fail, requireOrganizer, requireUser, startSession, throttle, unthrottle } from '../ctx.ts';
import { fakeVerify, hashPassword, randomDigits, safeEqual, token, verifyPassword } from '../lib/crypto.ts';
import { createPerson } from '../domain/people.ts';
import { HOUR, MIN } from '../../shared/time.ts';
import * as S from './schemas.ts';

const CODE_LIFE = 15 * MIN;

/** Finds or creates the account behind an email whose ownership has just been proven. */
export function accountForVerifiedEmail(c: Ctx, email: string, names: { first: string; last: string }, passwordHash: string | null): string {
  return c.db.tx(() => {
    const acc = c.db.get('SELECT * FROM accounts WHERE email = ?', email);
    if (acc) {
      if (acc.role !== 'participant') throw new Fail(403, 'This account is for the admin panel only.');
      return acc.id as string;
    }
    // A profile imported from Excel (or entered at the door) is claimed here, and only here.
    const existing = c.db.get('SELECT id FROM persons WHERE email = ? AND deleted_at IS NULL', email);
    const personId = existing?.id ?? createPerson(c, { firstName: names.first, lastName: names.last, email, via: 'register' });
    const id = randomUUID();
    c.db.insert('accounts', { id, person_id: personId, email, password_hash: passwordHash, created_at: c.now() });
    audit(c, id, 'account.created', personId, { claimed: !!existing });
    return id;
  });
}

async function sendCode(c: Ctx, purpose: 'register' | 'reset', email: string, payload: unknown, deliver: boolean): Promise<string> {
  const id = token(24);
  const code = randomDigits(6);
  c.db.run('DELETE FROM pending WHERE expires_at < ?', c.now());
  c.db.insert('pending', {
    id, purpose, email, code_hash: deliver ? c.vault.mac('email-code', `${id}|${code}`) : 'none',
    payload_enc: c.vault.seal('pending.payload', JSON.stringify(payload)), expires_at: c.now() + CODE_LIFE,
  });
  if (deliver) {
    const subject = purpose === 'register' ? tr('{0} is your code for {1}', [code, orgPublic(c).name]) : tr('{0} is your code for a new password', [code]);
    void c.mail.send({ to: email, fromName: orgPublic(c).name, subject, text: tr('Your code is {0}. It is valid for 15 minutes.\n\nIf you did not ask for a code, ignore this message and do not pass it on to anyone.', [code]) })
      .catch((e) => c.log.error({ err: e }, 'mail failed'));
  }
  return id;
}
function redeem(c: Ctx, purpose: 'register' | 'reset', id: string, code: string) {
  const p = c.db.get('SELECT * FROM pending WHERE id = ? AND purpose = ?', id, purpose);
  const no = () => new Fail(400, 'The code is not correct or has expired.', 'bad_code');
  if (!p || p.expires_at < c.now() || p.attempts >= 5) throw no();
  c.db.run('UPDATE pending SET attempts = attempts + 1 WHERE id = ?', id);
  if (!safeEqual(p.code_hash, c.vault.mac('email-code', `${id}|${code}`))) throw no();
  c.db.run('DELETE FROM pending WHERE id = ?', id);
  return { email: p.email as string, payload: JSON.parse(c.vault.open('pending.payload', p.payload_enc) ?? 'null') };
}

const challengeSet = (c: Ctx, hash: string, ch: string) => c.db.run('UPDATE sessions SET challenge = ? WHERE token_hash = ?', ch, hash);
function challengeTake(c: Ctx, hash: string): string {
  const ch = c.db.get('SELECT challenge FROM sessions WHERE token_hash = ?', hash)?.challenge;
  c.db.run('UPDATE sessions SET challenge = NULL WHERE token_hash = ?', hash);
  if (!ch) throw bad('The request has expired. Please try again.');
  return ch;
}

export function signIn(c: Ctx, req: FastifyRequest, reply: FastifyReply, accountId: string) {
  endSession(c, req, reply, 'app');
  startSession(c, reply, accountId, 'app', req.headers['user-agent']);
}

export function authRoutes(app: FastifyInstance, c: Ctx) {
  // The passkey "relying party" is the address in use, which differs per organization in multi-tenant mode.
  const rpOf = () => new URL(c.cfg.origin).hostname;
  const tight = { config: { rateLimit: { max: 30, timeWindow: '10 minutes' } } };

  app.get('/api/auth/providers', async () => ({ google: !!c.cfg.google, apple: !!c.cfg.apple, brand: orgPublic(c).name, org: orgPublic(c), demo: c.cfg.demo }));
  // On the public test server nobody leaves an email address: there is nowhere to send codes.
  const notInDemo = () => { if (c.cfg.demo && !c.cfg.smtp) throw bad('The demo uses prepared accounts only.', 'demo'); };

  app.post('/api/auth/register', tight, async (req) => {
    notInDemo();
    const b = S.parse(z.object({ email: S.email, password: S.password, firstName: S.name, lastName: S.name }), req.body);
    throttle(c, `mail|${b.email}`, 5, HOUR);
    const hash = await hashPassword(b.password);
    const taken = !!c.db.get('SELECT 1 FROM accounts WHERE email = ?', b.email);
    // Same reply either way: nobody can probe who is a member.
    const pendingId = await sendCode(c, 'register', b.email, { hash, first: b.firstName, last: b.lastName }, !taken);
    if (taken) void c.mail.send({ to: b.email, fromName: orgPublic(c).name, subject: tr('You already have an account at {0}', [orgPublic(c).name]), text: tr('Someone tried to open an account with your email. The account already exists: sign in, or choose "Forgot password". If it was not you, you do not need to do anything.') }).catch((e) => c.log.error({ err: e }, 'mail failed'));
    return { pendingId };
  });
  app.post('/api/auth/verify', tight, async (req, reply) => {
    const b = S.parse(z.object({ pendingId: z.string().max(64), code: z.string().regex(/^\d{6}$/, '!Kod ima 6 cifara.') }), req.body);
    const { email, payload } = redeem(c, 'register', b.pendingId, b.code);
    if (c.db.get('SELECT 1 FROM accounts WHERE email = ?', email)) throw bad('The account already exists. Please sign in.');
    signIn(c, req, reply, accountForVerifiedEmail(c, email, { first: payload.first, last: payload.last }, payload.hash));
    return { ok: true };
  });

  app.post('/api/auth/login', tight, async (req, reply) => {
    const b = S.parse(z.object({ email: S.email, password: z.string().max(200) }), req.body);
    const key = `login|${b.email}|${req.ip}`;
    throttle(c, key, 8, 15 * MIN);
    throttle(c, `login|${b.email}`, 40, HOUR);
    const a = c.db.get(`SELECT id, password_hash FROM accounts WHERE email = ? AND role = 'participant'`, b.email);
    const ok = a?.password_hash ? await verifyPassword(a.password_hash, b.password) : await fakeVerify(b.password);
    if (!ok || !a) throw new Fail(401, 'The email or password is not correct.', 'bad_login');
    unthrottle(c, key);
    signIn(c, req, reply, a.id);
    return { ok: true };
  });
  app.post('/api/auth/logout', async (req, reply) => {
    const ep = z.object({ endpoint: z.string().max(600).optional() }).safeParse(req.body ?? {});
    try { const s = requireUser(c, req); if (ep.success && ep.data.endpoint) c.db.run('DELETE FROM push_subs WHERE endpoint = ? AND account_id = ?', ep.data.endpoint, s.accountId); } catch { /* already signed out */ }
    endSession(c, req, reply, 'app');
    return { ok: true };
  });
  app.post('/api/auth/logout-all', async (req, reply) => {
    const s = requireUser(c, req);
    c.db.run('DELETE FROM sessions WHERE account_id = ?', s.accountId);
    endSession(c, req, reply, 'app');
    return { ok: true };
  });

  app.post('/api/auth/forgot', tight, async (req) => {
    notInDemo();
    const b = S.parse(z.object({ email: S.email }), req.body);
    throttle(c, `mail|${b.email}`, 5, HOUR);
    const a = c.db.get(`SELECT id FROM accounts WHERE email = ? AND role = 'participant'`, b.email);
    return { pendingId: await sendCode(c, 'reset', b.email, {}, !!a) };
  });
  app.post('/api/auth/reset', tight, async (req, reply) => {
    const b = S.parse(z.object({ pendingId: z.string().max(64), code: z.string().regex(/^\d{6}$/, '!Kod ima 6 cifara.'), password: S.password }), req.body);
    const hash = await hashPassword(b.password);
    const { email } = redeem(c, 'reset', b.pendingId, b.code);
    const a = c.db.get(`SELECT id FROM accounts WHERE email = ? AND role = 'participant'`, email);
    if (!a) throw bad('The code is not correct or has expired.');
    c.db.tx(() => {
      c.db.run('UPDATE accounts SET password_hash = ? WHERE id = ?', hash, a.id);
      c.db.run('DELETE FROM sessions WHERE account_id = ?', a.id);
      audit(c, a.id, 'account.password_reset', a.id);
    });
    signIn(c, req, reply, a.id);
    return { ok: true };
  });

  // ───────────── Organizer Mode: extra proof of identity (Face ID / fingerprint or password) ─────────────
  const elevate = (hash: string) => {
    const until = c.now() + ELEVATION;
    c.db.run('UPDATE sessions SET elevated_until = ? WHERE token_hash = ?', until, hash);
    return { elevatedUntil: until };
  };
  app.post('/api/auth/elevate/password', tight, async (req) => {
    const s = requireOrganizer(c, req, { elevated: false });
    const b = S.parse(z.object({ password: z.string().max(200) }), req.body);
    throttle(c, `elevate|${s.accountId}`, 8, 15 * MIN);
    if (!s.account.password_hash || !(await verifyPassword(s.account.password_hash, b.password))) throw new Fail(401, 'The password is not correct.', 'bad_login');
    unthrottle(c, `elevate|${s.accountId}`);
    audit(c, s.license.id, 'organizer.unlock', null, { method: 'password' });
    return elevate(s.hash);
  });
  app.post('/api/auth/passkey/register/options', async (req) => {
    const s = requireOrganizer(c, req, { elevated: false });
    // Adding a passkey needs a recent unlock, or a fresh sign-in for accounts without a password.
    if (s.elevatedUntil < c.now() && !(s.account.password_hash === null && c.now() - s.createdAt < 10 * MIN && !c.db.get('SELECT 1 FROM passkeys WHERE account_id = ?', s.accountId)))
      throw new Fail(403, s.account.password_hash ? 'Prvo potvrdite lozinku.' : 'Sign out and in again, then add your fingerprint or Face ID straight away.', 'elevate');
    const o = await generateRegistrationOptions({
      rpName: orgPublic(c).name, rpID: rpOf(), userName: s.email, userID: new TextEncoder().encode(s.accountId), attestationType: 'none',
      authenticatorSelection: { residentKey: 'preferred', userVerification: 'required', authenticatorAttachment: 'platform' },
      excludeCredentials: c.db.all('SELECT id FROM passkeys WHERE account_id = ?', s.accountId).map((p) => ({ id: p.id })),
    });
    challengeSet(c, s.hash, o.challenge);
    return o;
  });
  app.post('/api/auth/passkey/register/verify', async (req) => {
    const s = requireOrganizer(c, req, { elevated: false });
    const expectedChallenge = challengeTake(c, s.hash);
    const v = await verifyRegistrationResponse({ response: req.body as any, expectedChallenge, expectedOrigin: c.cfg.origin, expectedRPID: rpOf(), requireUserVerification: true }).catch(() => null);
    if (!v?.verified || !v.registrationInfo) throw bad('The device was not confirmed.');
    const k = v.registrationInfo.credential;
    c.db.insert('passkeys', { id: k.id, account_id: s.accountId, public_key: Buffer.from(k.publicKey).toString('base64url'), counter: k.counter, transports: JSON.stringify(k.transports ?? []), created_at: c.now() });
    audit(c, s.license.id, 'organizer.passkey_added');
    return elevate(s.hash);
  });
  app.post('/api/auth/passkey/options', async (req) => {
    const s = requireOrganizer(c, req, { elevated: false });
    const o = await generateAuthenticationOptions({
      rpID: rpOf(), userVerification: 'required',
      allowCredentials: c.db.all('SELECT id, transports FROM passkeys WHERE account_id = ?', s.accountId).map((p) => ({ id: p.id, transports: JSON.parse(p.transports ?? '[]') })),
    });
    challengeSet(c, s.hash, o.challenge);
    return o;
  });
  app.post('/api/auth/passkey/verify', tight, async (req) => {
    const s = requireOrganizer(c, req, { elevated: false });
    const expectedChallenge = challengeTake(c, s.hash);
    const body = req.body as any;
    const k = c.db.get('SELECT * FROM passkeys WHERE id = ? AND account_id = ?', String(body?.id ?? ''), s.accountId);
    if (!k) throw bad('Unknown device.');
    const v = await verifyAuthenticationResponse({
      response: body, expectedChallenge, expectedOrigin: c.cfg.origin, expectedRPID: rpOf(), requireUserVerification: true,
      credential: { id: k.id, publicKey: new Uint8Array(Buffer.from(k.public_key, 'base64url')), counter: k.counter },
    }).catch(() => null);
    if (!v?.verified) throw new Fail(401, 'Confirmation failed.', 'bad_login');
    c.db.run('UPDATE passkeys SET counter = ? WHERE id = ?', v.authenticationInfo.newCounter, k.id);
    audit(c, s.license.id, 'organizer.unlock', null, { method: 'passkey' });
    return elevate(s.hash);
  });
}
