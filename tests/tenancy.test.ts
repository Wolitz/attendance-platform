// Organizations: one database and one key per organization, picked by host name. Nothing crosses over.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildApp } from '../server/app.ts';
import { loadConfig } from '../server/config.ts';
import { current } from '../server/tenancy.ts';
import { hashPassword } from '../server/lib/crypto.ts';
import { saveOrgSettings } from '../server/domain/org.ts';
import { zonedToUtc } from '../shared/time.ts';

const PW = 'tajna-lozinka-9';

async function platform() {
  const dir = mkdtempSync(join(tmpdir(), 'tenancy-'));
  const clock = { now: zonedToUtc('2026-11-28', '07:00') };
  const cfg = { ...loadConfig({ LOG_LEVEL: 'silent', TENANCY: 'multi', DATA_DIR: dir, DATA_KEY: randomBytes(32).toString('base64') } as any) };
  const { app, c, tenants } = await buildApp(cfg, { now: () => clock.now, rateLimits: false });
  await app.ready();
  const make = async (slug: string, host: string, zone = 'Europe/Belgrade') => {
    const org = tenants!.control.create(slug, slug.toUpperCase());
    tenants!.control.addHost(org.id, host);
    const t = tenants!.get(org, host);
    await current.run(t, async () => {
      saveOrgSettings(c, { timezone: zone });
      c.db.insert('accounts', { id: randomUUID(), person_id: null, email: 'admin@example.com', password_hash: await hashPassword(PW), role: 'admin', created_at: clock.now });
    });
    return { org, t, host };
  };
  class Client {
    cookies = new Map<string, string>();
    host: string;
    constructor(host: string) { this.host = host; }
    async req(method: string, url: string, body?: unknown) {
      const r = await app.inject({ method: method as any, url, payload: body as any, headers: { host: this.host, 'x-app': '1', cookie: [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; '), ...(body ? { 'content-type': 'application/json' } : {}) } });
      for (const ck of r.cookies as any[]) ck.value === '' ? this.cookies.delete(ck.name) : this.cookies.set(ck.name, ck.value);
      let json: any = null; try { json = r.json(); } catch { /* */ }
      return { status: r.statusCode, json };
    }
    get(u: string) { return this.req('GET', u); }
    post(u: string, b: unknown = {}) { return this.req('POST', u, b); }
    put(u: string, b: unknown) { return this.req('PUT', u, b); }
  }
  const cleanup = async () => { await app.close(); rmSync(dir, { recursive: true, force: true }); };
  return { app, c, tenants: tenants!, make, Client, clock, cleanup };
}

test('tenancy: unknown or disabled hosts get nothing', async () => {
  const p = await platform();
  try {
    const a = await p.make('alpha', 'alpha.test');
    assert.equal((await new p.Client('nobody.test').get('/api/health')).status, 404);
    assert.equal((await new p.Client('nobody.test').get('/api/health')).json.code, 'no_org');
    assert.equal((await new p.Client('alpha.test').get('/api/health')).status, 200);
    p.tenants.control.setStatus(a.org.id, 'disabled');
    assert.equal((await new p.Client('alpha.test').get('/api/health')).status, 404);
  } finally { await p.cleanup(); }
});

test('tenancy: same email, two organizations, two separate worlds', async () => {
  const p = await platform();
  try {
    await p.make('alpha', 'alpha.test');
    await p.make('beta', 'beta.test');
    const A = new p.Client('alpha.test'), B = new p.Client('beta.test');
    assert.equal((await A.post('/api/admin/login', { email: 'admin@example.com', password: PW })).status, 200);
    // A person and a licence exist only in alpha.
    await A.post('/api/admin/licenses', { email: 'lead@example.com', name: 'Lea Alpha', kind: 'konstelator' });
    assert.equal((await A.get('/api/admin/licenses')).json.length, 1);
    assert.equal((await B.post('/api/admin/login', { email: 'admin@example.com', password: PW })).status, 200);
    assert.equal((await B.get('/api/admin/licenses')).json.length, 0, 'beta sees none of alpha\'s data');
    // Alpha's session cookie means nothing on beta.
    const stolen = new p.Client('beta.test');
    stolen.cookies = new Map(A.cookies);
    assert.equal((await stolen.get('/api/admin/overview')).status, 401);
    // Renaming alpha does not rename beta.
    await A.put('/api/admin/settings/org', { name: 'Alpha Yoga', timezone: 'America/New_York' });
    assert.equal((await A.get('/api/admin/me')).json.org.name, 'Alpha Yoga');
    assert.equal((await B.get('/api/admin/me')).json.org.name, 'BETA');
    assert.equal((await B.get('/api/admin/me')).json.org.timezone, 'Europe/Belgrade');
  } finally { await p.cleanup(); }
});

test('tenancy: each organization has its own file and its own encryption key', async () => {
  const p = await platform();
  try {
    const a = await p.make('alpha', 'alpha.test');
    const b = await p.make('beta', 'beta.test');
    assert.notEqual(p.tenants.dbPath(a.org), p.tenants.dbPath(b.org));
    const sealed = a.t.vault.seal('persons.phone', '+381641234567')!;
    assert.equal(a.t.vault.open('persons.phone', sealed), '+381641234567');
    assert.throws(() => b.t.vault.open('persons.phone', sealed), 'beta\'s key cannot read alpha\'s data');
  } finally { await p.cleanup(); }
});

test('tenancy: local dates follow each organization\'s time zone', async () => {
  const p = await platform();
  try {
    await p.make('alpha', 'alpha.test', 'Europe/Belgrade');
    await p.make('tokyo', 'tokyo.test', 'Asia/Tokyo');
    // 23:30 UTC on 27 November is already 28 November in Tokyo, still the 28th 00:30 in Belgrade.
    p.clock.now = Date.UTC(2026, 10, 27, 23, 30);
    const { localDate } = await import('../shared/time.ts');
    const dayIn = (host: string) => current.run(p.tenants.resolve(host)!, () => localDate(p.clock.now));
    assert.equal(dayIn('tokyo.test'), '2026-11-28');
    p.clock.now = Date.UTC(2026, 10, 27, 22, 30);
    assert.equal(dayIn('alpha.test'), '2026-11-27');
    assert.equal(dayIn('tokyo.test'), '2026-11-28');
  } finally { await p.cleanup(); }
});
