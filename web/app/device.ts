// Everything the phone keeps: the last snapshot, the outbox of unsent records,
// and the measured difference between its clock and the server's.
// Shared by the page and the service worker.
import { type DBSchema, type IDBPDatabase, openDB } from 'idb';
import { api, ApiError, isOffline } from '../ui/api.ts';
import type { OrgSnapshot, Snapshot, SyncEvent, SyncReply, SyncResult } from '../../shared/types.ts';

export type Queued = { id: string; owner: string; event: SyncEvent; createdAt: number };
export type Outcome = { id: string; owner: string; event: SyncEvent; result: SyncResult; at: number; seen: boolean };
interface Schema extends DBSchema {
  kv: { key: string; value: unknown };
  outbox: { key: string; value: Queued };
  outcomes: { key: string; value: Outcome };
}
let dbp: Promise<IDBPDatabase<Schema>> | null = null;
export const db = () => (dbp ??= openDB<Schema>('attendance', 1, {
  upgrade(d) { d.createObjectStore('kv'); d.createObjectStore('outbox', { keyPath: 'id' }); d.createObjectStore('outcomes', { keyPath: 'id' }); },
  // Another tab upgrading must not deadlock this one.
  blocking(_c, _b, e) { (e.target as IDBDatabase).close(); dbp = null; },
  terminated() { dbp = null; },
}));
export const getKv = async <T>(k: string) => (await (await db()).get('kv', k)) as T | undefined;
export const setKv = async (k: string, v: unknown) => { await (await db()).put('kv', v, k); };
export const delKv = async (k: string) => { await (await db()).delete('kv', k); };

// ───────────── clock ─────────────
export const getOffset = async (): Promise<number | null> => (await getKv<number>('offset')) ?? null;
/** Remembers the latest time this phone has shown, so a clock turned back later is noticed even without internet. */
export async function noteTime() {
  const tx = (await db()).transaction('kv', 'readwrite');
  const t = Date.now();
  if (t > (((await tx.store.get('seen')) as number) ?? 0)) await tx.store.put(t, 'seen');
  await tx.done;
}
async function learnClock(serverNow: number, sentAt: number) {
  const back = Date.now();
  if (back - sentAt > 10_000 || back < sentAt) return; // too slow to be a useful measurement
  await setKv('offset', Math.round(serverNow - (sentAt + back) / 2));
  await setKv('seen', back); // the server just confirmed this clock; a clock once set ahead by mistake is forgiven
}

// ───────────── organizer cache, encrypted with a key that cannot leave this browser ─────────────
async function cacheKey(): Promise<CryptoKey> {
  const have = await getKv<CryptoKey>('cacheKey');
  if (have) return have;
  const k = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  await setKv('cacheKey', k);
  return k;
}
export async function saveOrg(owner: string, o: OrgSnapshot, until: number) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await cacheKey(), new TextEncoder().encode(JSON.stringify(o)));
  await setKv('org', { owner, iv, data, until });
}
export async function loadOrg(owner: string): Promise<OrgSnapshot | null> {
  const r = await getKv<{ owner: string; iv: Uint8Array<ArrayBuffer>; data: ArrayBuffer; until: number }>('org');
  if (!r) return null;
  if (r.owner !== owner || r.until < Date.now()) { await delKv('org'); return null; }
  try { return JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: r.iv }, await cacheKey(), r.data))); } catch { await delKv('org'); return null; }
}

// ───────────── offline unlock without a passkey ─────────────
// At an online password unlock the phone keeps a slow hash of the password (PBKDF2, 310,000 rounds),
// itself encrypted with the browser-only key, so organizer mode can be reopened offline only by someone who knows the password.
async function slowHash(password: string, salt: Uint8Array<ArrayBuffer>): Promise<ArrayBuffer> {
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(password.normalize('NFKC')), 'PBKDF2', false, ['deriveBits']);
  return crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: 310_000 }, base, 256);
}
export async function saveOrgPin(owner: string, password: string) {
  const salt = crypto.getRandomValues(new Uint8Array(16)), iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await cacheKey(), await slowHash(password, salt));
  await setKv('orgPin', { owner, salt, iv, data });
}
export async function checkOrgPin(owner: string, password: string): Promise<boolean | null> {
  const r = await getKv<{ owner: string; salt: Uint8Array<ArrayBuffer>; iv: Uint8Array<ArrayBuffer>; data: ArrayBuffer }>('orgPin');
  if (!r || r.owner !== owner) return null;
  try {
    const want = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: r.iv }, await cacheKey(), r.data));
    const got = new Uint8Array(await slowHash(password, r.salt));
    let diff = want.length ^ got.length;
    for (let i = 0; i < want.length; i++) diff |= want[i] ^ got[i];
    return diff === 0;
  } catch { return null; }
}

// ───────────── outbox ─────────────
type Draft = SyncEvent extends infer E ? (E extends SyncEvent ? Omit<E, 'id' | 'deviceTime' | 'offset' | 'seq'> : never) : never;
/** `tappedAt`: when the action really happened, if a moment earlier than now (a QR link opened just before signing in). */
export async function record(owner: string, draft: Draft, tappedAt?: number): Promise<SyncEvent> {
  const deviceTime = tappedAt !== undefined && tappedAt <= Date.now() && Date.now() - tappedAt < 110_000 ? tappedAt : Date.now(); // the moment of the tap, before anything else
  const d = await db();
  const tx = d.transaction(['kv', 'outbox'], 'readwrite', { durability: 'strict' });
  const kv = tx.objectStore('kv');
  const seq = (((await kv.get('seq')) as number) ?? 0) + 1;
  const offset = ((await kv.get('offset')) as number | undefined) ?? null;
  const seen = ((await kv.get('seen')) as number) ?? 0;
  const event = { ...draft, id: crypto.randomUUID(), deviceTime, offset, seq, ...(deviceTime < seen - 120_000 ? { back: true } : {}) } as SyncEvent;
  await kv.put(Math.max(seen, deviceTime), 'seen');
  await kv.put(seq, 'seq');
  await tx.objectStore('outbox').put({ id: event.id, owner, event, createdAt: deviceTime });
  await tx.done;
  return event;
}
export const queued = async (owner: string): Promise<Queued[]> => (await (await db()).getAll('outbox')).filter((q) => q.owner === owner).sort((a, b) => a.event.seq - b.event.seq);

async function deviceId(): Promise<string> {
  const have = await getKv<string>('deviceId');
  if (have) return have;
  const id = crypto.randomUUID();
  await setKv('deviceId', id);
  return id;
}

/** Sends everything waiting. Safe to call at any time and from several places: one run at a time, and the server ignores repeats. */
export function flush(owner: string, timeout = 15_000): Promise<{ sent: number; results: SyncResult[] }> {
  const run = async () => {
    const results: SyncResult[] = [];
    for (;;) {
      const batch = (await queued(owner)).filter((q) => !results.some((r) => r.id === q.id)).slice(0, 100);
      if (!batch.length) break;
      const sentAt = Date.now();
      const reply = await api<SyncReply>('POST', '/api/sync', { deviceId: await deviceId(), clientNow: sentAt, events: batch.map((q) => q.event) }, { timeout });
      await learnClock(reply.serverNow, sentAt);
      const tx = (await db()).transaction(['outbox', 'outcomes'], 'readwrite');
      for (const r of reply.results) {
        const q = batch.find((x) => x.id === r.id);
        if (!q) continue;
        results.push(r);
        if (r.status === 'retry') continue;
        await tx.objectStore('outbox').delete(r.id);
        await tx.objectStore('outcomes').put({ id: r.id, owner, event: q.event, result: r, at: Date.now(), seen: false });
      }
      await tx.done;
      if (!reply.results.length) break;
    }
    return { sent: results.filter((r) => r.status !== 'retry').length, results };
  };
  return navigator.locks ? navigator.locks.request('attendance-sync', run) : run();
}

export async function fetchSnapshot(): Promise<Snapshot> {
  const sentAt = Date.now();
  const s = await api<Snapshot>('GET', '/api/me/snapshot');
  await learnClock(s.serverNow, sentAt);
  await setKv('snap', s);
  await setKv('snapAt', Date.now());
  return s;
}

/** Runs in the service worker when the phone regains signal while the app is closed (Android). */
export async function backgroundSync() {
  const s = await getKv<Snapshot>('snap');
  if (!s) return;
  try { if ((await flush(s.me.id)).sent) await fetchSnapshot(); }
  catch (e) { if (isOffline(e) || (e instanceof ApiError && e.status >= 500)) throw e; } // throwing asks the browser to try again
}

/** Leaves unsent records in place, tied to their owner, so signing back in still delivers them. */
export async function forgetPerson() {
  for (const k of ['snap', 'snapAt', 'org', 'orgPin', 'cacheKey', 'organizer']) await delKv(k);
  await (await db()).clear('outcomes');
}
