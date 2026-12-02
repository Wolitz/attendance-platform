// Creates .env with fresh secrets. Never overwrites an existing one.
import { generateVAPIDKeys } from 'web-push';
import { randomBytes } from 'node:crypto';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from '../server/config.ts';

const file = join(ROOT, '.env');
if (existsSync(file)) { console.log('.env already exists. Nothing changed.'); process.exit(0); }
const v = generateVAPIDKeys();
writeFileSync(file, `# Secrets of this server. Never share them or put them in git. Without DATA_KEY encrypted data cannot be read: keep a copy apart from the database and backups.
DATA_KEY=${randomBytes(32).toString('base64')}
DB_PATH=data/app.db
ORIGIN=http://localhost:4100
HOST=127.0.0.1
PORT=4100
BRAND=Attendance
# Default language (en, sr-Latn, sr-Cyrl) and time zone of the organization; both can be changed in the admin panel.
LOCALE=en
TIMEZONE=UTC

# Production: NODE_ENV=production, ORIGIN=https://your-domain, TRUST_PROXY=1 (behind Caddy/nginx), SMTP_URL
# NODE_ENV=production
# TRUST_PROXY=1
# SMTP_URL=smtps://user:password@smtp.example.com:465
# SMTP_FROM=Attendance <noreply@your-domain>

# Sign in with Google and Apple (the buttons appear once these are set)
# GOOGLE_CLIENT_ID=
# GOOGLE_CLIENT_SECRET=
# APPLE_CLIENT_ID=
# APPLE_TEAM_ID=
# APPLE_KEY_ID=
# APPLE_PRIVATE_KEY=

VAPID_PUBLIC_KEY=${v.publicKey}
VAPID_PRIVATE_KEY=${v.privateKey}
VAPID_SUBJECT=mailto:admin@example.com
`, { mode: 0o600 });
console.log('Written: .env with new secrets.');
