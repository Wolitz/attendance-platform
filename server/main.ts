import { loadConfig } from './config.ts';
import { buildApp } from './app.ts';

const cfg = loadConfig();
if (cfg.dbPath === ':memory:') { console.error('DB_PATH is not set. Run first: npm run setup'); process.exit(1); }
const { app } = await buildApp(cfg);
await app.listen({ host: cfg.host, port: cfg.port });
for (const sig of ['SIGINT', 'SIGTERM'] as const) process.once(sig, () => { void app.close().then(() => process.exit(0)); });
