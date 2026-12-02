// Creates .env.proba: settings for the public test server. npm run setup-proba -- https://demo.example.com
import { randomBytes } from 'node:crypto';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from '../server/config.ts';

const file = join(ROOT, '.env.proba');
const origin = (process.argv[2] ?? '').replace(/\/$/, '');
if (!/^https:\/\/[a-z0-9.-]+$/.test(origin)) { console.error('Usage: npm run setup-proba -- https://demo.example.com'); process.exit(1); }
if (existsSync(file)) { console.log('.env.proba already exists. Nothing changed.'); process.exit(0); }
writeFileSync(file, `DATA_KEY=${randomBytes(32).toString('base64')}\nDEMO=1\nDEMO_ROUND=1\nORIGIN=${origin}\nTRUST_PROXY=1\nHOST=0.0.0.0\nPORT=4100\nDB_PATH=data/app.db\nBRAND=Attendance\n`, { mode: 0o600 });
console.log('Written: .env.proba');
