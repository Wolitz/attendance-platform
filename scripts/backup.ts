// Consistent copy of a live database into data/backups, encrypted with a key derived from DATA_KEY; keeps the newest 30.
// npm run backup                    make one
// npm run backup -- restore <file>  decrypt to data/restored.db (then stop the server and swap the files)
import { backup, DatabaseSync } from 'node:sqlite';
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadConfig, ROOT } from '../server/config.ts';

const cfg = loadConfig();
const key = Buffer.from(hkdfSync('sha256', cfg.dataKey, '', 'krug/backup/1' /* fixed label: changing it breaks old backups */, 32));
const dir = join(ROOT, 'data', 'backups');
mkdirSync(dir, { recursive: true });
if (process.argv[2] === 'restore') {
  const b = readFileSync(process.argv[3]);
  const d = createDecipheriv('aes-256-gcm', key, b.subarray(0, 12), { authTagLength: 16 });
  d.setAuthTag(b.subarray(12, 28));
  const out = join(ROOT, 'data', 'restored.db');
  writeFileSync(out, Buffer.concat([d.update(b.subarray(28)), d.final()]), { mode: 0o600, flag: 'wx' });
  const db = new DatabaseSync(out, { readOnly: true });
  console.log('Restored to', out, db.prepare('PRAGMA integrity_check').get());
  db.close();
  // Opening it read-only to check it leaves empty journal files next to it; they hold nothing.
  for (const x of ['-wal', '-shm']) rmSync(out + x, { force: true });
} else {
  const tmp = join(dir, `tmp-${randomBytes(4).toString('hex')}.db`);
  const db = new DatabaseSync(cfg.dbPath);
  await backup(db, tmp);
  db.close();
  const iv = randomBytes(12);
  const e = createCipheriv('aes-256-gcm', key, iv);
  const body = Buffer.concat([e.update(readFileSync(tmp)), e.final()]);
  rmSync(tmp);
  const name = `backup-${new Date().toISOString().replace(/[:.]/g, '-')}.enc`;
  writeFileSync(join(dir, name), Buffer.concat([iv, e.getAuthTag(), body]), { mode: 0o600 });
  const all = readdirSync(dir).filter((f) => /^backup-.*\.enc$/.test(f)).sort();
  for (const f of all.slice(0, -30)) rmSync(join(dir, f));
  console.log('Saved:', name);
}
