// Organizations. In single mode there is one database (DB_PATH) and nothing here is used.
// In multi mode every organization has its own SQLite file and its own encryption key, and the
// organization is picked from the request's Host header before any route runs.
import { AsyncLocalStorage } from 'node:async_hooks';
import { hkdfSync, randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { Config } from './config.ts';
import { Db } from './db.ts';
import { Vault } from './lib/crypto.ts';

export type Org = { id: string; slug: string; name: string; status: 'active' | 'disabled' };
export type Tenant = { org: Org; db: Db; vault: Vault; cfg: Config };

export const SINGLE_ORG: Org = { id: 'default', slug: 'default', name: '', status: 'active' };
export const SLUG = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/;
/** Each organization's data is encrypted with its own key, derived from the server's master key. */
export const orgKey = (master: Buffer, orgId: string) => Buffer.from(hkdfSync('sha256', master, orgId, 'platform/org-key/1', 32));

export class Control {
  readonly raw: DatabaseSync;
  constructor(dir: string) {
    mkdirSync(join(dir, 'orgs'), { recursive: true });
    this.raw = new DatabaseSync(join(dir, 'control.db'));
    this.raw.exec(`PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS organizations (id TEXT PRIMARY KEY, slug TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','disabled')), created_at INTEGER NOT NULL) STRICT;
      CREATE TABLE IF NOT EXISTS domains (host TEXT PRIMARY KEY, org_id TEXT NOT NULL REFERENCES organizations(id)) STRICT;`);
  }
  orgs(): Org[] { return this.raw.prepare('SELECT id, slug, name, status FROM organizations ORDER BY slug').all() as Org[]; }
  byHost(host: string): Org | undefined {
    return this.raw.prepare('SELECT o.id, o.slug, o.name, o.status FROM domains d JOIN organizations o ON o.id = d.org_id WHERE d.host = ?').get(host.toLowerCase()) as Org | undefined;
  }
  bySlug(slug: string): Org | undefined { return this.raw.prepare('SELECT id, slug, name, status FROM organizations WHERE slug = ?').get(slug) as Org | undefined; }
  hosts(orgId: string): string[] { return (this.raw.prepare('SELECT host FROM domains WHERE org_id = ? ORDER BY host').all(orgId) as { host: string }[]).map((r) => r.host); }
  create(slug: string, name: string): Org {
    if (!SLUG.test(slug)) throw new Error('Slug: lowercase letters, digits and dashes, up to 40 characters.');
    const org: Org = { id: randomUUID(), slug, name: name.trim(), status: 'active' };
    this.raw.prepare('INSERT INTO organizations (id, slug, name, created_at) VALUES (?, ?, ?, ?)').run(org.id, org.slug, org.name, Date.now());
    return org;
  }
  addHost(orgId: string, host: string) {
    const h = host.trim().toLowerCase();
    if (!/^[a-z0-9.-]+(:\d+)?$/.test(h)) throw new Error('Not a valid host name.');
    this.raw.prepare('INSERT INTO domains (host, org_id) VALUES (?, ?)').run(h, orgId);
  }
  removeHost(host: string) { this.raw.prepare('DELETE FROM domains WHERE host = ?').run(host.toLowerCase()); }
  setStatus(orgId: string, status: Org['status']) { this.raw.prepare('UPDATE organizations SET status = ? WHERE id = ?').run(status, orgId); }
  close() { this.raw.close(); }
}

/** Opens organization databases on first use and keeps them open. */
export class Tenants {
  readonly control: Control;
  #open = new Map<string, Tenant>();
  readonly base: Config;
  constructor(base: Config) { this.base = base; this.control = new Control(base.dataDir); }
  dbPath(org: Org) { return join(this.base.dataDir, 'orgs', `${org.id}.db`); }
  get(org: Org, host?: string): Tenant {
    let t = this.#open.get(org.id);
    if (!t) {
      const key = orgKey(this.base.dataKey, org.id);
      t = { org, db: new Db(this.dbPath(org)), vault: new Vault(key), cfg: { ...this.base, dataKey: key, dbPath: this.dbPath(org) } };
      this.#open.set(org.id, t);
    }
    // The address people use decides the origin for cookies, passkeys and CSRF checks.
    const origin = host ? `${this.base.origin.startsWith('https:') ? 'https' : 'http'}://${host}` : t.cfg.origin;
    return origin === t.cfg.origin && t.org.name === org.name ? t : { ...t, org, cfg: { ...t.cfg, origin } };
  }
  resolve(host: string | undefined): Tenant | null {
    if (!host) return null;
    const org = this.control.byHost(host);
    return org && org.status === 'active' ? this.get(org, host.toLowerCase()) : null;
  }
  all(): Tenant[] { return this.control.orgs().filter((o) => o.status === 'active').map((o) => this.get(o, this.control.hosts(o.id)[0])); }
  close() { for (const t of this.#open.values()) t.db.close(); this.#open.clear(); this.control.close(); }
}

export const current = new AsyncLocalStorage<Tenant>();
export function tenant(): Tenant {
  const t = current.getStore();
  if (!t) throw new Error('No organization in this context (multi-tenant mode needs a request or an explicit tenant).');
  return t;
}
