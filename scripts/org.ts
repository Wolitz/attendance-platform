// Platform owner tool for multi-tenant mode (TENANCY=multi, DATA_DIR, DATA_KEY in .env).
//   npm run org -- list
//   npm run org -- create <slug> "<Name>" --host <host> [--timezone Europe/Berlin] [--locale en] [--admin you@example.com]
//   npm run org -- host add <slug> <host>       |  npm run org -- host remove <host>
//   npm run org -- disable <slug>               |  npm run org -- enable <slug>
import { randomUUID } from 'node:crypto';
import { loadConfig } from '../server/config.ts';
import { current, Tenants } from '../server/tenancy.ts';
import { audit } from '../server/ctx.ts';
import { hashPassword, token } from '../server/lib/crypto.ts';
import { saveOrgSettings } from '../server/domain/org.ts';

const cfg = loadConfig();
if (cfg.tenancy !== 'multi') { console.error('This server runs one organization (TENANCY is not "multi"). Nothing to manage here.'); process.exit(1); }
const t = new Tenants(cfg);
const [cmd, ...rest] = process.argv.slice(2);
const flag = (name: string) => { const i = rest.indexOf(`--${name}`); return i >= 0 ? rest[i + 1] : undefined; };
const need = (slug: string | undefined) => { const o = slug && t.control.bySlug(slug); if (!o) { console.error(`No organization "${slug}".`); process.exit(1); } return o; };

try {
  if (cmd === 'list') {
    for (const o of t.control.orgs()) console.log(`${o.slug.padEnd(24)} ${o.status.padEnd(9)} ${o.name}   ${t.control.hosts(o.id).join(', ')}`);
  } else if (cmd === 'create') {
    const [slug, name] = rest;
    if (!slug || !name) throw new Error('Usage: create <slug> "<Name>" --host <host>');
    const org = t.control.create(slug, name);
    const host = flag('host');
    if (host) t.control.addHost(org.id, host);
    const tenant = t.get(org, host);
    await current.run(tenant, async () => {
      const c = { ...tenant, mail: null as never, log: console as never, now: Date.now };
      saveOrgSettings(c, { name, timezone: flag('timezone') ?? 'UTC', locale: (flag('locale') as never) ?? 'en' });
      const email = flag('admin')?.trim().toLowerCase();
      if (email) {
        const password = token(15);
        const id = randomUUID();
        c.db.insert('accounts', { id, person_id: null, email, password_hash: await hashPassword(password), role: 'admin', created_at: Date.now() });
        audit(c, 'system', 'admin.created', id, { reset: false });
        console.log(`Administrator ${email}, password (shown once): ${password}`);
      }
    });
    console.log(`Created ${org.slug} (${org.id})${host ? ` at ${host}` : ''}.`);
  } else if (cmd === 'host' && rest[0] === 'add') {
    t.control.addHost(need(rest[1]).id, rest[2]);
    console.log('Host added.');
  } else if (cmd === 'host' && rest[0] === 'remove') {
    t.control.removeHost(rest[1]);
    console.log('Host removed.');
  } else if (cmd === 'disable' || cmd === 'enable') {
    t.control.setStatus(need(rest[0]).id, cmd === 'disable' ? 'disabled' : 'active');
    console.log(`Organization ${cmd}d.`);
  } else {
    console.log('Commands: list | create <slug> "<Name>" --host <host> [--timezone Z] [--locale en|sr-Latn|sr-Cyrl] [--admin email] | host add <slug> <host> | host remove <host> | disable <slug> | enable <slug>');
  }
} catch (e) {
  console.error(e instanceof Error ? e.message : e);
  process.exitCode = 1;
} finally { t.close(); }
