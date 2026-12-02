import { randomBytes, randomUUID } from 'node:crypto';
import { buildApp, type AppOptions } from '../server/app.ts';
import { loadConfig, type Config } from '../server/config.ts';
import { base32, hashPassword, fromBase32, totpAt } from '../server/lib/crypto.ts';
import { zonedToUtc } from '../shared/time.ts';
import { codeCheckByte } from '../shared/code.ts';
import { token } from '../server/lib/crypto.ts';

export const DAY0 = '2026-11-28'; // a Saturday
export const at = (time: string, date = DAY0) => zonedToUtc(date, time);
export const PW = 'tajna-lozinka-9';

export async function make(opts: AppOptions & { cfg?: Partial<Config> } = {}) {
  const clock = { now: at('07:00') };
  const cfg = { ...loadConfig({ LOG_LEVEL: 'silent' } as any), ...opts.cfg };
  const { app, c } = await buildApp(cfg, { now: () => clock.now, rateLimits: false, ...opts });
  await app.ready();

  class Client {
    cookies = new Map<string, string>();
    seq = 0;
    deviceId = randomUUID();
    async req(method: string, url: string, body?: unknown, headers: Record<string, string> = {}) {
      const r = await app.inject({
        method: method as any, url, payload: body as any,
        headers: { 'x-app': '1', cookie: [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; '), ...(body ? { 'content-type': 'application/json' } : {}), ...headers },
      });
      for (const ck of r.cookies as any[]) ck.value === '' ? this.cookies.delete(ck.name) : this.cookies.set(ck.name, ck.value);
      let json: any = null;
      try { json = r.json(); } catch { /* binary */ }
      return { status: r.statusCode, json, raw: r };
    }
    get(u: string) { return this.req('GET', u); }
    post(u: string, b: unknown = {}) { return this.req('POST', u, b); }
    patch(u: string, b: unknown) { return this.req('PATCH', u, b); }
    put(u: string, b: unknown) { return this.req('PUT', u, b); }
    /** Builds an event as a phone would; `clock` is the phone's clock error in ms. */
    event(e: Record<string, unknown>, o: { when?: number; offset?: number | null } = {}) {
      return { id: randomUUID(), deviceTime: o.when ?? clock.now, offset: o.offset === undefined ? 0 : o.offset, seq: ++this.seq, ...e };
    }
    async sync(events: unknown[], clientNow = clock.now) {
      return this.post('/api/sync', { deviceId: this.deviceId, clientNow, events });
    }
  }
  const lastCode = () => /(\d{6})/.exec(c.mail.outbox.at(-1)!.text)![1];
  async function user(email: string, first = 'Ana', last = 'Anić', onboard = true) {
    const u = new Client();
    const r = await u.post('/api/auth/register', { email, password: PW, firstName: first, lastName: last });
    const v = await u.post('/api/auth/verify', { pendingId: r.json.pendingId, code: lastCode() });
    if (v.status !== 200) throw new Error(JSON.stringify(v.json));
    if (onboard) await u.post('/api/me/onboarding', { firstName: first, lastName: last, phone: '+381641234567', city: 'Beograd', country: 'Srbija', source: 'Instagram', gdpr: true });
    return u;
  }
  async function admin(email = 'admin@example.com') {
    const secret = base32(randomBytes(20));
    c.db.insert('accounts', { id: randomUUID(), person_id: null, email, password_hash: await hashPassword(PW), role: 'admin', totp_enc: c.vault.seal('accounts.totp', secret), created_at: clock.now });
    const a = new Client();
    const code = () => totpAt(fromBase32(secret), Math.floor(clock.now / 30_000));
    const r = await a.post('/api/admin/login', { email, password: PW, totp: code() });
    if (r.status !== 200) throw new Error('admin login');
    const again = async () => { clock.now += 60_000; const x = await a.post('/api/admin/login', { email, password: PW, totp: code() }); if (x.status !== 200) throw new Error('admin relogin'); };
    return Object.assign(a, { code, email, again });
  }
  async function organizer(a: Client, email: string, name = 'Milan Konstelator', kind = 'facilitator') {
    const l = await a.post('/api/admin/licenses', { email, name, kind });
    const o = await user(email, name.split(' ')[0], name.split(' ')[1] ?? 'O');
    await o.post('/api/auth/elevate/password', { password: PW });
    return Object.assign(o, { licenseId: l.json.id as string });
  }
  async function workshop(o: Client & { licenseId: string }, extra: Record<string, unknown> = {}) {
    const { code = '482915', ...rest } = extra as { code?: string };
    const r = await o.post('/api/org/workshops', { title: 'Vikend radionica', city: 'Beograd', venue: 'Studio Primer', date: DAY0, start: '09:00', end: '21:00', constellatorId: o.licenseId, ...rest });
    if (r.status !== 200) throw new Error(JSON.stringify(r.json));
    const id = r.json.ids[0] as string;
    await pinCode(id, code);
    return id;
  }
  /** The app makes codes itself; tests swap in a known one so the timing rules stay readable. */
  async function pinCode(id: string, code: string) {
    const salt = token(12);
    c.db.run(`DELETE FROM workshop_codes WHERE workshop_id = ? AND kind = 'entry'`, id);
    c.db.insert('workshop_codes', { workshop_id: id, kind: 'entry', code_enc: c.vault.seal('workshop_codes.code', code), salt, check_byte: await codeCheckByte(salt, code), valid_from: 0 });
  }
  return { app, c, clock, Client, user, admin, organizer, workshop, pinCode, lastCode };
}
