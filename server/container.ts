// Entry point on a hosting service. Gives up root, fills the demo database on first start, then runs the server.
import { chownSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { loadConfig } from './config.ts';

const cfg = loadConfig();
const dir = dirname(cfg.dbPath);
mkdirSync(dir, { recursive: true });
if (process.getuid?.() === 0) {
  // The mounted disk belongs to root; hand it to the unprivileged "node" user and become that user.
  chownSync(dir, 1000, 1000);
  for (const f of readdirSync(dir).filter((x) => x.startsWith(basename(cfg.dbPath)))) chownSync(join(dir, f), 1000, 1000);
  process.setgroups!([1000]); process.setgid!(1000); process.setuid!(1000);
}
if (cfg.demo) {
  const { buildApp } = await import('./app.ts');
  const { isDemo, seedDemo } = await import('./domain/demo.ts');
  const { setting } = await import('./domain/people.ts');
  const quiet = { ...cfg, logLevel: 'silent' }, round = process.env.DEMO_ROUND ?? '1';
  let { app, c } = await buildApp(quiet);
  // Changing DEMO_ROUND starts the test over. Only a database this demo made is ever removed.
  if (isDemo(c) && setting(c, 'demo', '') !== round) {
    await app.close();
    for (const x of ['', '-wal', '-shm']) rmSync(cfg.dbPath + x, { force: true });
    ({ app, c } = await buildApp(quiet));
  }
  const flavor = process.env.DEMO_FLAVOR === 'en' ? 'en' : 'sr';
  if (!c.db.get('SELECT 1 FROM persons')) {
    await seedDemo(c, round, flavor);
    console.log('Demo data written.');
    // On a local machine (docker compose up) show the demo logins; never in the logs of a public server.
    if (/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(cfg.origin)) {
      const { demoFile } = await import('./domain/demo.ts');
      const { localDate } = await import('../shared/time.ts');
      console.log(demoFile(cfg, localDate(Date.now()), flavor));
    }
  }
  await app.close();
}
await import('./main.ts');
