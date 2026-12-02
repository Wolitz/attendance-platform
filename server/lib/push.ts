import * as webpush from 'web-push';
import type { Ctx } from '../ctx.ts';

// The endpoint comes from the browser, and our server will POST to it, so only
// known push services are accepted. Otherwise it would be a way to make the
// server call arbitrary addresses.
const HOSTS = [/^fcm\.googleapis\.com$/, /^android\.googleapis\.com$/, /^updates\.push\.services\.mozilla\.com$/, /^web\.push\.apple\.com$/, /\.push\.apple\.com$/, /\.notify\.windows\.com$/];
export function allowedEndpoint(endpoint: string): boolean {
  try {
    const u = new URL(endpoint);
    return u.protocol === 'https:' && !u.port && !u.username && HOSTS.some((h) => h.test(u.hostname));
  } catch { return false; }
}

export async function notifyFollowers(c: Ctx, licenseId: string, message: { title: string; body: string; url: string }): Promise<number> {
  const v = c.cfg.vapid;
  if (!v) return 0;
  const subs = c.db.all(`SELECT s.* FROM push_subs s JOIN accounts a ON a.id = s.account_id JOIN follows f ON f.person_id = a.person_id WHERE f.license_id = ?`, licenseId);
  let sent = 0;
  for (let i = 0; i < subs.length; i += 20) {
    await Promise.all(subs.slice(i, i + 20).map(async (s) => {
      try {
        await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, JSON.stringify(message), {
          vapidDetails: v, TTL: 86_400, timeout: 10_000,
        });
        sent++;
      } catch (e: any) {
        if (e?.statusCode === 404 || e?.statusCode === 410) c.db.run('DELETE FROM push_subs WHERE endpoint = ?', s.endpoint);
        else c.log.warn({ status: e?.statusCode }, 'push failed');
      }
    }));
  }
  return sent;
}
