// Fills an EMPTY local database with invented people. npm run demo -- --iznova throws the demo database away first.
// --en: a generic English-speaking studio instead of the Serbian workshop story.
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadConfig, ROOT } from '../server/config.ts';
import { buildApp } from '../server/app.ts';
import { demoFile, demoWorkbook, isDemo, seedDemo } from '../server/domain/demo.ts';
import { localDate } from '../shared/time.ts';

const cfg = { ...loadConfig(), logLevel: 'silent' };
const today = localDate(Date.now());
let { app, c } = await buildApp(cfg);
if (process.argv.includes('--iznova') && c.db.get('SELECT 1 FROM persons')) {
  // demo-nalozi.txt marks demo databases made before this marker existed.
  const old = isDemo(c) || existsSync(join(ROOT, 'data', 'demo-nalozi.txt'));
  await app.close();
  if (!old) throw new Error('This database was not made by the demo, so it is not deleted.');
  for (const x of ['', '-wal', '-shm']) rmSync(cfg.dbPath + x, { force: true });
  ({ app, c } = await buildApp(cfg));
}
const flavor = process.argv.includes('--en') ? 'en' : 'sr';
await seedDemo(c, '1', flavor);
await app.close();
mkdirSync(join(ROOT, 'docs'), { recursive: true });
if (flavor === 'sr') writeFileSync(join(ROOT, 'docs', 'primer-evidencija.xlsx'), await demoWorkbook(today));
writeFileSync(join(ROOT, 'data', 'demo-nalozi.txt'), demoFile(cfg, today, flavor), { mode: 0o600 });
console.log('Demo data written. Accounts and steps: data/demo-nalozi.txt');
