// npm run load: how the server behaves with 5,000 members and 300 people checking in at the same moment. Uses a throwaway in-memory database.
import { randomUUID } from 'node:crypto';
import { buildApp } from '../server/app.ts';
import { loadConfig } from '../server/config.ts';
import { sha256, token } from '../server/lib/crypto.ts';
import { createPerson } from '../server/domain/people.ts';
import { createWorkshop } from '../server/domain/workshops.ts';
import { HOUR } from '../shared/time.ts';

const { app, c } = await buildApp(loadConfig({ LOG_LEVEL: 'silent' } as any), { rateLimits: false });
const NOW = Date.now(), lic = randomUUID();
c.db.insert('licenses', { id: lic, email: 'org@example.com', name: 'Org', kind: 'facilitator', granted_at: NOW });
const wid = await createWorkshop(c, { title: 'W', city: 'B', venue: 'V', address: '', note: '', startsAt: NOW - HOUR, endsAt: NOW + 8 * HOUR, constellatorId: lic, staff: [], code: '482915' }, lic);
const cookies: string[] = [];
c.db.tx(() => {
  for (let i = 0; i < 5000; i++) {
    const p = createPerson(c, { firstName: `Ime${i}`, lastName: `Prezime${i % 97}`, email: `p${i}@example.com`, phone: '+381641234567', city: `Grad${i % 12}`, via: 'import' });
    for (let k = 0; k < 8; k++) c.db.insert('attendance', { id: randomUUID(), person_id: p, day: '2026-01-01', check_in: NOW - (k + 2) * 7 * 86_400_000, check_out: NOW - (k + 2) * 7 * 86_400_000 + 5 * HOUR, in_method: 'import', raw_points: 120, points: 120, import_batch: 'x', created_at: NOW });
    if (i < 300 || i === 4999) {
      const a = randomUUID(), t = token();
      c.db.insert('accounts', { id: a, person_id: p, email: i === 4999 ? 'org@example.com' : `p${i}@example.com`, created_at: NOW });
      c.db.insert('sessions', { token_hash: sha256(t), account_id: a, kind: 'app', created_at: NOW, last_seen: NOW, expires_at: NOW + HOUR, elevated_until: NOW + HOUR });
      cookies.push(`ap_app=${t}`);
    }
  }
  const a = randomUUID(), t = token();
  c.db.insert('accounts', { id: a, person_id: null, email: 'adm@example.com', role: 'admin', created_at: NOW });
  c.db.insert('sessions', { token_hash: sha256(t), account_id: a, kind: 'admin', created_at: NOW, last_seen: NOW, expires_at: NOW + HOUR });
  cookies.push(`ap_admin=${t}`);
});
const time = async (name: string, fn: () => Promise<any>) => { const s = performance.now(); const r = await fn(); console.log(`${name.padEnd(46)} ${(performance.now() - s).toFixed(0).padStart(6)} ms${r?.rawPayload ? `  ${(r.rawPayload.length / 1024).toFixed(0)} KB` : ''}`); return r; };
const get = (url: string, cookie: string) => app.inject({ url, headers: { cookie } });
const org = cookies.at(-2)!, adm = cookies.at(-1)!;
await time('300 simultaneous check-ins (total)', () => Promise.all(cookies.slice(0, 300).map((cookie) => app.inject({ method: 'POST', url: '/api/sync', headers: { cookie, 'x-app': '1' }, payload: { deviceId: randomUUID(), clientNow: Date.now(), events: [{ id: randomUUID(), type: 'checkin', workshopId: wid, code: '482915', deviceTime: Date.now(), offset: 0, seq: 1 }] } }))));
console.log('  recorded:', c.db.get('SELECT COUNT(*) n FROM attendance WHERE workshop_id = ?', wid)!.n);
await time('participant snapshot', () => get('/api/me/snapshot', cookies[0]));
await time('organizer snapshot (5,000 on the door list)', () => get('/api/org/snapshot', org));
await time('admin: people sorted by points', () => get('/api/admin/persons?sort=points', adm));
await time('admin: search', () => get('/api/admin/persons?q=prezime9', adm));
await time('admin: overview', () => get('/api/admin/overview', adm));
await time('admin: marketing', () => get('/api/admin/marketing', adm));
await time('admin: export 5,000 people to Excel', () => get('/api/admin/export/ucesnici', adm));
await app.close();
