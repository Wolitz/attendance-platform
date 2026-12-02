/// <reference lib="webworker" />
import { backgroundSync } from './device.ts';

declare const self: ServiceWorkerGlobalScope;
declare const __PRECACHE__: string[];
declare const __VERSION__: string;
const CACHE = `attendance-${__VERSION__}`;

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(__PRECACHE__.map((u) => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k.startsWith('attendance-') && k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

// The app itself comes from the phone, always. Personal data (/api), the admin panel and certificates (/c/) are never cached here.
self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin || /^\/(api\/|admin|c\/|certificate\.)/.test(u.pathname)) return;
  const key = e.request.mode === 'navigate' ? '/' : u.pathname;
  e.respondWith(caches.open(CACHE).then((c) => c.match(key)).then((hit) => hit ?? fetch(e.request)));
});

self.addEventListener('sync', ((e: ExtendableEvent & { tag: string }) => { if (e.tag === 'attendance-sync') e.waitUntil(backgroundSync()); }) as EventListener);

self.addEventListener('push', (e) => {
  let m = { title: 'Attendance', body: 'Nova radionica', url: '/' };
  try { m = { ...m, ...e.data?.json() }; } catch { /* keep defaults */ }
  e.waitUntil(self.registration.showNotification(m.title, { body: m.body, icon: '/icons/icon-192.png', badge: '/icons/icon-192.png', data: { url: m.url }, lang: 'sr-Latn' }));
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: 'window' }).then((l) => (l[0] ? l[0].focus() : self.clients.openWindow('/#raspored'))));
});
