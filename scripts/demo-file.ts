// Writes the file for the client of a public test server. npm run demo-file -- [YYYY-MM-DD the server was first started]
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadConfig, ROOT } from '../server/config.ts';
import { demoFile } from '../server/domain/demo.ts';
import { isDate, localDate } from '../shared/time.ts';

const day = process.argv[2] ?? localDate(Date.now());
if (!isDate(day)) throw new Error('The date must look like 2026-11-25.');
const cfg = loadConfig();
if (!cfg.demo) throw new Error('DEMO=1 is not set.');
mkdirSync(join(ROOT, 'data'), { recursive: true });
writeFileSync(join(ROOT, 'data', 'za-klijenta.txt'), demoFile(cfg, day), { mode: 0o600 });
console.log('Written: data/za-klijenta.txt');
