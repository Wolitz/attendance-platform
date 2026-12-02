// npm run create-admin -- email@domen.com     Creates an administrator, or resets one (new password; two-step sign-in off).
// Two-step sign-in (a code from an authenticator app) is switched on afterwards in Administracija → Moj nalog.
import { randomUUID } from 'node:crypto';
import { loadConfig } from '../server/config.ts';
import { buildApp } from '../server/app.ts';
import { audit } from '../server/ctx.ts';
import { hashPassword, token } from '../server/lib/crypto.ts';

const email = (process.argv[2] ?? '').trim().toLowerCase();
if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { console.error('Usage: npm run create-admin -- you@example.com'); process.exit(1); }
const cfg = loadConfig();
const { app, c } = await buildApp({ ...cfg, logLevel: 'silent' });
const password = token(15);
const old = c.db.get('SELECT id, role FROM accounts WHERE email = ?', email);
if (old && old.role !== 'admin') { console.error('A participant already uses this email. Use a different email for administration.'); process.exit(1); }
const id = old?.id ?? randomUUID();
const hash = await hashPassword(password);
c.db.tx(() => {
  if (old) {
    c.db.run('UPDATE accounts SET password_hash = ?, totp_enc = NULL, totp_last_step = 0 WHERE id = ?', hash, id);
    c.db.run('DELETE FROM sessions WHERE account_id = ?', id);
  } else c.db.insert('accounts', { id, person_id: null, email, password_hash: hash, role: 'admin', created_at: Date.now() });
  audit(c, 'system', 'admin.created', id, { reset: !!old });
});
console.log(`
Administrator: ${email}
Password:      ${password}

This is shown only once. Save the password in a password manager, then clear the terminal.
Admin panel:   ${cfg.origin}/admin
Before entering real data, switch on two-step sign-in: Admin panel → My account.
`);
await app.close();
