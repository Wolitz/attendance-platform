import { useEffect, useState, useSyncExternalStore } from 'react';
import { tr } from '../ui/i18n.ts';
import { startAuthentication, startRegistration } from '@simplewebauthn/browser';
import { api, ApiError, get, isOffline, post } from '../ui/api.ts';
import { toast } from '../ui/kit.tsx';
import * as D from './device.ts';
import { applyOrg } from '../ui/org.ts';
import { pointsFor } from '../../shared/scoring.ts';
import { departureInstant, HOUR, MIN } from '../../shared/time.ts';
import { looksRight } from '../../shared/code.ts';
import type { ActiveWorkshop, Attendance, LiveRow, OrgReply, OrgSnapshot, OrgWorkshop, RosterPerson, Snapshot, SyncEvent, SyncResult } from '../../shared/types.ts';

export type State = {
  phase: 'boot' | 'out' | 'in'; snap: Snapshot | null; offline: boolean; queue: SyncEvent[]; offset: number;
  org: OrgSnapshot | null; orgOpen: boolean; syncing: boolean;
};
let state: State = { phase: 'boot', snap: null, offline: !navigator.onLine, queue: [], offset: 0, org: null, orgOpen: false, syncing: false };
const subs = new Set<() => void>();
const set = (p: Partial<State>) => { if (p.snap) applyOrg(p.snap.org); state = { ...state, ...p }; subs.forEach((f) => f()); };
export const useStore = () => useSyncExternalStore((f) => { subs.add(f); return () => subs.delete(f); }, () => state);
export const current = () => state;
export const now = () => Date.now() + state.offset;

/** Re-renders on a timer, for elapsed time. */
export function useNow(every = 30_000) {
  const [, tick] = useState(0);
  useEffect(() => { const t = setInterval(() => tick((n) => n + 1), every); return () => clearInterval(t); }, [every]);
  return now();
}

const owner = () => state.snap!.me.id;
async function reloadLocal() {
  set({ offset: (await D.getOffset()) ?? 0, queue: state.snap ? (await D.queued(owner())).map((q) => q.event) : [] });
}

// ───────────── start, refresh, sign out ─────────────
export async function boot() {
  await D.noteTime();
  setInterval(() => void D.noteTime().catch(() => {}), 30_000);
  const snap = (await D.getKv<Snapshot>('snap')) ?? null;
  set({ snap, phase: snap ? 'in' : 'boot' });
  if (snap) await reloadLocal();
  await refresh();
  if (state.phase === 'boot') set({ phase: 'out' });
  addEventListener('online', () => { retryIn = 1000; void refresh(); });
  addEventListener('offline', () => set({ offline: true }));
  let hiddenAt = 0;
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { hiddenAt = Date.now(); return; }
    if (state.orgOpen && Date.now() - hiddenAt > 10 * MIN) lockOrganizer();
    void refresh();
  });
  setInterval(() => { if (!document.hidden && (state.queue.length || state.orgOpen)) void refresh(); }, 20_000);
  setInterval(() => { if (!document.hidden) void refresh(); }, 5 * MIN);
  if (navigator.storage?.persist) void navigator.storage.persist();
}

// "Online" often arrives before the network really works, so a failed try repeats soon: 1, 2, 4, 8, then every 15 seconds.
let retryIn = 1000;
let retryTimer: ReturnType<typeof setTimeout> | undefined;
function retrySoon() {
  clearTimeout(retryTimer);
  retryTimer = setTimeout(() => { if (!document.hidden && navigator.onLine) void refresh(); }, retryIn);
  retryIn = Math.min(retryIn * 2, 15_000);
}
let refreshing: Promise<void> | null = null;
export const refresh = () => (refreshing ??= doRefresh().finally(() => { refreshing = null; }));
async function doRefresh() {
  set({ syncing: true });
  try {
    if (state.snap && state.queue.length) announce((await D.flush(owner())).results);
    const snap = await D.fetchSnapshot();
    // A different account: never mix its cached organizer data.
    if (state.snap && state.snap.me.id !== snap.me.id) set({ org: null, orgOpen: false });
    clearTimeout(retryTimer);
    retryIn = 1000;
    set({ snap, phase: 'in', offline: false });
    if (!snap.organizer && state.orgOpen) { await D.delKv('org'); set({ orgOpen: false, org: null }); toast(tr('Your staff role was removed.'), true); }
    if (!snap.organizer) await D.delKv('org');
    await reloadLocal();
    // Records left from an earlier sign-in go out now.
    if (state.queue.some((e) => !e.type.startsWith('org') && e.type !== 'walkin')) { const r = await D.flush(owner()); announce(r.results); if (r.sent) { set({ snap: await D.fetchSnapshot() }); await reloadLocal(); } }
    if (state.orgOpen) await refreshOrg();
  } catch (e) {
    if (isOffline(e)) { set({ offline: true }); retrySoon(); }
    else if (e instanceof ApiError && e.status === 401) await signedOut();
    else if (!(e instanceof ApiError)) console.error(e);
    if (state.snap) await reloadLocal();
  } finally { set({ syncing: false }); }
}
async function signedOut() {
  await D.forgetPerson();
  set({ phase: 'out', snap: null, org: null, orgOpen: false, queue: [] });
}
export async function signOut() {
  const reg = await navigator.serviceWorker?.getRegistration();
  const sub = await reg?.pushManager?.getSubscription().catch(() => null);
  await post('/api/auth/logout', sub ? { endpoint: sub.endpoint } : {});
  await sub?.unsubscribe().catch(() => {});
  await signedOut();
}
function announce(results: SyncResult[]) {
  for (const r of results) if (r.status === 'rejected') toast(r.message, true);
}

// ───────────── participant: what the phone believes right now ─────────────
export type Mine = { workshopId: string; checkIn: number; checkOut: number | null; points: number; pending: boolean; review: Attendance['review']; claim: number | null };
const at = (e: SyncEvent) => e.deviceTime + (e.offset ?? state.offset);

/** The server's record plus anything still waiting to be sent. */
export function mine(workshopId: string, s = state): Mine | null {
  const a = s.snap?.attendance.find((x) => x.workshopId === workshopId);
  let m: Mine | null = a ? { workshopId, checkIn: a.checkIn, checkOut: a.checkOut, points: a.points, pending: false, review: a.review, claim: a.claim } : null;
  for (const e of s.queue) {
    if (e.type === 'checkin' && e.workshopId === workshopId && !m) m = { workshopId, checkIn: at(e), checkOut: null, points: 0, pending: true, review: 'ok', claim: null };
    if (e.type === 'checkout' && e.workshopId === workshopId && m && m.checkOut === null) { const out = at(e); m = { ...m, checkOut: out, points: pointsFor(out - m.checkIn, s.snap!.scale), pending: true }; }
    if (e.type === 'claim' && e.workshopId === workshopId && m && m.checkOut === null) m = { ...m, claim: departureInstant(m.checkIn, e.time), pending: true };
  }
  return m;
}
/** Workshops a person could check in to or out of right now. */
export function openNow(s: State, t: number): ActiveWorkshop[] {
  const r = s.snap?.rules;
  if (!r) return [];
  return s.snap!.workshops.filter((w) => {
    if (w.status !== 'published') return false;
    const m = mine(w.id, s);
    const inside = m && m.checkOut === null;
    return t >= w.startsAt - r.earlyCheckInMin * MIN && (t <= w.endsAt || (inside && t <= w.endsAt + r.lateCheckOutMin * MIN));
  });
}
/** Arrivals with no departure whose workshop is over. */
export const forgotten = (s: State, t: number) => (s.snap?.workshops ?? []).filter((w) => { const m = mine(w.id, s); return m && m.checkOut === null && m.review !== 'rejected' && t > w.endsAt; });

export type Entry = { ok: boolean; kind: 'in' | 'out'; title: string; text: string; offline: boolean; review: boolean; at: number; mine: Mine | null; canForce?: boolean };
export async function enterCode(kind: 'in' | 'out', w: ActiveWorkshop | null, code: string, force = false, tappedAt?: number): Promise<Entry> {
  const s = state;
  const fail = (text: string, canForce = false): Entry => ({ ok: false, kind, title: tr('Did not go through'), text, offline: false, review: false, at: now(), mine: null, canForce });
  const before = w ? mine(w.id) : null;
  if (w && kind === 'in' && before) return fail(before.checkOut === null ? tr('You are already checked in.') : tr('You have already checked out of this session.'));
  if (w && kind === 'out' && before && now() - before.checkIn < s.snap!.rules.dupWindowMin * MIN) return fail(tr('You have just checked in. You can check out in a few minutes.'));
  // Typo check on the phone. With signal the server decides anyway.
  // A rotating code cannot be checked on the phone; the server checks it against the moment of the tap.
  if (w && s.offline && !force && !w.rotating && !(await looksRight((kind === 'out' ? w.exit : null) ?? w.entry, code))) return fail(tr('The code does not match this session. Check the digits.'), true);

  const e = await D.record(owner(), { type: kind === 'in' ? 'checkin' : 'checkout', workshopId: w?.id ?? null, code }, tappedAt);
  await reloadLocal();
  let result: SyncResult | undefined, offline = true;
  try {
    const r = await D.flush(owner(), 4000);
    result = r.results.find((x) => x.id === e.id);
    offline = false;
    set({ offline: false, snap: await D.fetchSnapshot() });
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) await signedOut();
    else if (isOffline(err)) { set({ offline: true }); retrySoon(); void askBackgroundSync(); }
  }
  await reloadLocal();
  if (result && (result.status === 'rejected' || result.status === 'duplicate')) return fail(result.message);
  const m = w ? mine(w.id) : null;
  return { ok: true, kind, title: kind === 'in' ? tr('Welcome!') : tr('Goodbye!'), text: result?.message ?? '', offline: offline && !result, review: result?.status === 'review', at: at(e), mine: m };
}
/** A code that came in the QR link the phone camera opened. It waits here until the person is signed in. */
const LINK = 'attendance-code';
export function keepLinkCode() {
  const k = new URLSearchParams(location.search).get('sifra');
  if (!k) return;
  if (/^\d{6}$/.test(k)) sessionStorage.setItem(LINK, JSON.stringify({ k, at: Date.now() }));
  history.replaceState(null, '', '/#prijava');
}
export function takeLinkCode(): { code: string; at: number } | null {
  const raw = sessionStorage.getItem(LINK);
  sessionStorage.removeItem(LINK);
  try { const v = JSON.parse(raw ?? 'null'); return v && Date.now() - v.at < 30 * MIN ? { code: v.k, at: v.at } : null; } catch { return null; }
}
export async function sendClaim(workshopId: string, time: string) {
  await D.record(owner(), { type: 'claim', workshopId, time });
  await reloadLocal();
  await refresh();
  if (state.queue.length) void askBackgroundSync();
}
async function askBackgroundSync() {
  try { const reg: any = await navigator.serviceWorker?.ready; await reg?.sync?.register('attendance-sync'); } catch { /* not supported: sends on next open or when back online */ }
}

// ───────────── organizer mode ─────────────
export async function refreshOrg() {
  try {
    const had = state.org;
    const r = await get<OrgReply>(`/api/org/snapshot?have=${had?.rosterVersion ?? ''}`);
    const org: OrgSnapshot = { ...r, roster: r.roster ?? had?.roster ?? [] };
    set({ org });
    await D.saveOrg(owner(), org, Math.min(state.snap!.organizer?.elevatedUntil ?? 0, Date.now() + 16 * HOUR));
  } catch (e) {
    if (e instanceof ApiError && (e.code === 'elevate' || e.code === 'license_revoked')) { await D.delKv('org'); set({ org: null, orgOpen: false }); toast(e.message, true); }
    else if (!isOffline(e)) throw e;
  }
}
export function lockOrganizer() { set({ orgOpen: false, org: null }); }
async function openOrganizer() {
  if (state.offline || !navigator.onLine) {
    const org = await D.loadOrg(owner());
    if (!org) throw new Error(tr('Offline, organizer mode opens only if it was already open on this phone today.'));
    set({ org, orgOpen: true });
    return;
  }
  await D.fetchSnapshot().then((snap) => set({ snap }));
  set({ orgOpen: true });
  await refreshOrg();
  if (state.orgOpen) { const r = await D.flush(owner()).catch(() => null); if (r?.sent) { await reloadLocal(); await refreshOrg(); } }
}
export async function unlockWithPassword(password: string) {
  await post('/api/auth/elevate/password', { password });
  await D.saveOrgPin(owner(), password);
  await openOrganizer();
}
export async function unlockWithPasskey() {
  if (state.offline) {
    // No server to ask: the phone itself confirms face or fingerprint before the saved data is opened.
    // Only this account's own passkeys are offered and accepted.
    const ids = state.snap?.organizer?.passkeyIds ?? [];
    const raw = (id: string) => Uint8Array.from(atob(id.replace(/-/g, '+').replace(/_/g, '/')), (ch) => ch.charCodeAt(0));
    const cred = (await navigator.credentials.get({ publicKey: { challenge: crypto.getRandomValues(new Uint8Array(32)), userVerification: 'required', timeout: 60_000, allowCredentials: ids.map((id) => ({ type: 'public-key' as const, id: raw(id) })) } })) as PublicKeyCredential | null;
    const flags = new Uint8Array((cred?.response as AuthenticatorAssertionResponse | undefined)?.authenticatorData ?? new ArrayBuffer(0))[32] ?? 0;
    if (!cred || !ids.includes(cred.id) || !(flags & 4)) throw new Error(tr('Identity not confirmed.'));
  } else await post('/api/auth/passkey/verify', await startAuthentication({ optionsJSON: await post('/api/auth/passkey/options') }));
  await openOrganizer();
}
export async function unlockSavedOffline(password: string) {
  const o = state.snap?.organizer;
  if (!state.offline || !o || o.hasPasskey || o.elevatedUntil < Date.now()) throw new Error(tr('Connect to the internet to unlock.'));
  const ok = await D.checkOrgPin(owner(), password);
  if (ok === null) throw new Error(tr('Offline, only a password already entered on this phone today can unlock. Connect to the internet.'));
  if (!ok) throw new Error(tr('The password is not correct.'));
  await openOrganizer();
}
export async function addPasskey() {
  await post('/api/auth/passkey/register/verify', await startRegistration({ optionsJSON: await post('/api/auth/passkey/register/options') }));
  set({ snap: await D.fetchSnapshot() });
}

type OrgDraft = Parameters<typeof D.record>[1];
/** Records an organizer action on the phone first, then sends it. Returns the server's answer, or null when offline. */
export async function orgAct(draft: OrgDraft): Promise<SyncResult | null> {
  const e = await D.record(owner(), draft);
  await reloadLocal();
  try {
    const r = (await D.flush(owner(), 5000)).results.find((x) => x.id === e.id) ?? null;
    set({ offline: false });
    await reloadLocal();
    await refreshOrg();
    return r;
  } catch (err) {
    if (isOffline(err)) { set({ offline: true }); retrySoon(); void askBackgroundSync(); return null; }
    throw err;
  }
}
/** Several organizer actions at once (for example everyone's check-out at the end): recorded first, then sent together. */
export async function orgActMany(drafts: OrgDraft[]): Promise<{ sent: boolean; results: SyncResult[] }> {
  const ids: string[] = [];
  for (const d of drafts) ids.push((await D.record(owner(), d)).id);
  await reloadLocal();
  try {
    const r = await D.flush(owner(), 15_000);
    set({ offline: false });
    await reloadLocal();
    await refreshOrg();
    return { sent: true, results: r.results.filter((x) => ids.includes(x.id)) };
  } catch (err) {
    if (isOffline(err)) { set({ offline: true }); retrySoon(); void askBackgroundSync(); return { sent: false, results: [] }; }
    throw err;
  }
}
/** Live list for a workshop, including actions still waiting on this phone. */
export function liveFor(s: State, w: OrgWorkshop): LiveRow[] {
  const rows = [...(s.org?.live[w.id]?.rows ?? [])];
  const put = (p: { id: string; name: string; memberNo: string }, t: number) => rows.unshift({ attendanceId: '', personId: p.id, name: p.name, memberNo: p.memberNo, checkIn: t, checkOut: null, points: 0, review: 'ok', reasons: [tr('Waiting to send')], claim: null, inMethod: 'organizer' });
  for (const e of s.queue) {
    if (!('workshopId' in e) || e.workshopId !== w.id) continue;
    if (e.type === 'org_in' && !rows.some((r) => r.personId === e.personId)) { const p = s.org!.roster.find((x) => x.id === e.personId); if (p) put(p, at(e)); }
    if (e.type === 'walkin' && !rows.some((r) => r.personId === e.personId)) put({ id: e.personId, name: `${e.firstName} ${e.lastName}`, memberNo: '' }, at(e));
    if (e.type === 'org_out' || e.type === 'org_out_at') {
      const i = rows.findIndex((r) => r.personId === e.personId && r.checkOut === null);
      if (i >= 0) { const out = e.type === 'org_out_at' ? departureInstant(rows[i].checkIn, e.time) : at(e); rows[i] = { ...rows[i], checkOut: out, points: pointsFor(out - rows[i].checkIn, s.org!.scale), reasons: [tr('Waiting to send')] }; }
    }
  }
  return rows;
}
export async function searchPeople(q: string): Promise<RosterPerson[]> {
  const key = fold(q), digits = q.replace(/\s/g, '');
  const local = (state.org?.roster ?? []).filter((p) => (/^\d{4,}$/.test(digits) ? p.memberNo.startsWith(digits) : key.length >= 2 && fold(p.name).split(' ').some((_, i, a) => a.slice(i).join(' ').startsWith(key)))).slice(0, 20);
  if (local.length || state.offline) return local;
  return api<RosterPerson[]>('GET', `/api/org/search?q=${encodeURIComponent(q)}`).catch(() => local);
}
const fold = (s: string) => s.toLowerCase().replace(/đ/g, 'dj').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim();

// ───────────── push ─────────────
export async function enablePush(): Promise<boolean> {
  const key = state.snap?.pushKey;
  if (!key || !('PushManager' in window)) return false;
  if ((await Notification.requestPermission()) !== 'granted') return false;
  const reg = await navigator.serviceWorker.ready;
  const raw = Uint8Array.from(atob(key.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
  const sub = (await reg.pushManager.getSubscription()) ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: raw }));
  const j = sub.toJSON();
  await post('/api/me/push', { endpoint: j.endpoint, keys: j.keys });
  return true;
}
