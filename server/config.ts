import { randomBytes } from 'node:crypto';
import { isAbsolute, join } from 'node:path';
import { DEFAULT_ZONE, isZone } from '../shared/time.ts';
import { isLocale, type Locale } from '../shared/i18n/index.ts';

export type Oidc = { clientId: string; clientSecret?: string; issuer: string };
export type Config = {
  production: boolean; demo: boolean; origin: string; host: string; port: number; trustProxy: boolean; dbPath: string;
  dataKey: Buffer; brand: string;
  /** ADMIN_TOTP=required: an administrator without two-step sign-in can only open "Moj nalog" until it is on. */
  adminTotp: boolean;
  smtp: { url: string; from: string } | null;
  google: Oidc | null;
  apple: (Oidc & { teamId: string; keyId: string; privateKey: string }) | null;
  vapid: { publicKey: string; privateKey: string; subject: string } | null;
  webDir: string; logLevel: string;
  /** single: one database at dbPath. multi: one database per organization under dataDir, picked by host name. */
  tenancy: 'single' | 'multi'; dataDir: string;
  /** Defaults for an organization that has not chosen yet. */
  timezone: string; locale: Locale;
};

export const ROOT = join(import.meta.dirname, '..');

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const production = env.NODE_ENV === 'production';
  const origin = (env.ORIGIN ?? 'http://localhost:4100').replace(/\/$/, '');
  const url = new URL(origin);
  const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
  if (production && url.protocol !== 'https:' && !local) throw new Error('ORIGIN must start with https:// in production.');

  let dataKey: Buffer;
  if (env.DATA_KEY) {
    dataKey = Buffer.from(env.DATA_KEY, 'base64');
    if (dataKey.length !== 32) throw new Error('DATA_KEY must be 32 bytes in base64 (run: npm run setup).');
  } else {
    if (production || env.DB_PATH) throw new Error('DATA_KEY is not set. Run: npm run setup');
    dataKey = randomBytes(32);
  }
  if (production && !env.SMTP_URL) throw new Error('SMTP_URL is not set; email confirmation cannot work without it.');

  if (env.TENANCY === 'multi' && !env.DATA_KEY) throw new Error('DATA_KEY is required with TENANCY=multi.');
  const db = env.DB_PATH ?? ':memory:';
  const demo = env.DEMO === '1';
  if (demo && production) throw new Error('DEMO=1 and NODE_ENV=production cannot be used together.');
  return {
    production, demo, origin, host: env.HOST ?? '127.0.0.1', port: Number(env.PORT ?? 4100),
    trustProxy: env.TRUST_PROXY === '1',
    dbPath: db === ':memory:' || isAbsolute(db) ? db : join(ROOT, db),
    dataKey, brand: env.BRAND ?? 'Attendance', adminTotp: env.ADMIN_TOTP === 'required',
    smtp: env.SMTP_URL ? { url: env.SMTP_URL, from: env.SMTP_FROM ?? `Attendance <noreply@${url.hostname}>` } : null,
    google: env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET
      ? { clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET, issuer: 'https://accounts.google.com' } : null,
    apple: env.APPLE_CLIENT_ID && env.APPLE_TEAM_ID && env.APPLE_KEY_ID && env.APPLE_PRIVATE_KEY
      ? { clientId: env.APPLE_CLIENT_ID, teamId: env.APPLE_TEAM_ID, keyId: env.APPLE_KEY_ID,
          privateKey: env.APPLE_PRIVATE_KEY.replace(/\\n/g, '\n'), issuer: 'https://appleid.apple.com' } : null,
    vapid: env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY
      ? { publicKey: env.VAPID_PUBLIC_KEY, privateKey: env.VAPID_PRIVATE_KEY, subject: env.VAPID_SUBJECT ?? origin } : null,
    webDir: join(ROOT, 'dist'), logLevel: env.LOG_LEVEL ?? 'info',
    tenancy: env.TENANCY === 'multi' ? 'multi' : 'single',
    timezone: env.TIMEZONE && isZone(env.TIMEZONE) ? env.TIMEZONE : DEFAULT_ZONE,
    locale: isLocale(env.LOCALE) ? env.LOCALE : 'sr-Latn',
    dataDir: env.DATA_DIR ? (isAbsolute(env.DATA_DIR) ? env.DATA_DIR : join(ROOT, env.DATA_DIR)) : join(ROOT, 'data'),
  };
}
