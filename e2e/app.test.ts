// Drives the built app in a real browser. Needs `npm run build` first, and Chrome or Edge installed.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type Browser, type BrowserContext, chromium, type Locator, type Page } from 'playwright-core';
import { buildApp } from '../server/app.ts';
import { loadConfig } from '../server/config.ts';
import { fromBase32, hashPassword, totpAt } from '../server/lib/crypto.ts';
import qrcode from 'qrcode-generator';
import { createWorkshop, rotatingAt } from '../server/domain/workshops.ts';
import { stepAt } from '../shared/code.ts';
import { SHEETS } from '../server/domain/import.ts';
import { toXlsx } from '../server/lib/excel.ts';
import { HOUR, MIN, zonedToUtc } from '../shared/time.ts';

const PORT = 4173, ORIGIN = `http://localhost:${PORT}`, PW = 'tajna-lozinka-9', CODE = '482915';
const SHOTS = process.env.SHOTS;
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const DAY = '2026-12-05'; // Saturday, so the whole suite runs on a known day
// Half past the minute, so a second of drift between the two clocks never changes the minute shown.
const at = (t: string) => zonedToUtc(DAY, t) + 30_000;

let browser: Browser, srv: Awaited<ReturnType<typeof buildApp>>, clock = at('08:55'), wid = '', lic = '';
const problems: string[] = [];
const openCtx: BrowserContext[] = [];

before(async () => {
  srv = await buildApp({ ...loadConfig({ LOG_LEVEL: 'silent' } as any), origin: ORIGIN, port: PORT }, { now: () => clock, rateLimits: false });
  await srv.app.listen({ port: PORT, host: 'localhost' });
  const { c } = srv;
  lic = randomUUID();
  c.db.insert('licenses', { id: lic, email: 'org@example.com', name: 'Milan Test', kind: 'facilitator', granted_at: clock });
  wid = await createWorkshop(c, { title: 'Vikend radionica', city: 'Beograd', venue: 'Studio Primer', address: '', note: '', startsAt: at('09:00'), endsAt: at('21:00'), constellatorId: lic, staff: [], code: CODE }, lic);
  await createWorkshop(c, { title: 'Večernji krug', city: 'Zagreb', venue: 'Sala', address: '', note: '', startsAt: at('18:00') + 8 * 24 * HOUR, endsAt: at('22:00') + 8 * 24 * HOUR, constellatorId: lic, staff: [], code: '205817' }, lic);
  // A fake camera that films the workshop QR, so the in-app scanner is tested for real.
  browser = await chromium.launch({ channel: process.env.BROWSER ?? 'chrome', args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-video-capture=${qrVideo(`${ORIGIN}/?sifra=${CODE}`)}`] });
});
/** A short y4m video of a QR code: white page, black modules. */
function qrVideo(text: string): string {
  const q = qrcode(0, 'M'); q.addData(text); q.make();
  const n = q.getModuleCount(), cell = 8, W = 480, H = 480, off = Math.floor((W - n * cell) / 2);
  const y = Buffer.alloc(W * H, 235);
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (q.isDark(r, c)) for (let dy = 0; dy < cell; dy++) y.fill(16, (off + r * cell + dy) * W + off + c * cell, (off + r * cell + dy) * W + off + (c + 1) * cell);
  const uv = Buffer.alloc((W / 2) * (H / 2) * 2, 128);
  const frames = Array.from({ length: 10 }, () => Buffer.concat([Buffer.from('FRAME\n'), y, uv]));
  const path = join(tmpdir(), `qr-${process.pid}.y4m`);
  writeFileSync(path, Buffer.concat([Buffer.from(`YUV4MPEG2 W${W} H${H} F10:1 Ip A1:1 C420jpeg\n`), ...frames]));
  return path;
}
after(async () => { await Promise.all(openCtx.map((x) => x.close())); await browser?.close(); await srv?.app.close(); });

async function phone(opts: { dark?: boolean } = {}) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true, locale: 'sr-Latn-RS', timezoneId: 'Europe/Belgrade', colorScheme: opts.dark ? 'dark' : 'light' });
  openCtx.push(ctx);
  const page = await ctx.newPage();
  watch(page);
  // Playwright fakes the page's clock but not the service worker's, so background sync would use a different time than the page.
  await page.addInitScript(() => Object.defineProperty(ServiceWorkerRegistration.prototype, 'sync', { get: () => undefined }));
  await page.clock.setSystemTime(clock);
  return { ctx, page };
}
function watch(page: Page) {
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource|ERR_INTERNET_DISCONNECTED/.test(m.text())) problems.push(m.text()); });
  page.on('pageerror', (e) => problems.push(String(e)));
}
/**
 * Clicks once the screen has settled. After the phone's clock jumps, the screen may redraw for a moment, which
 * replaces the button; on slow machines Playwright's own retries kept catching it mid-redraw. Wait until the same
 * element has stayed in the page for a short while, and try again if it is replaced.
 */
const clickSettled = async (page: Page, l: Locator) => {
  for (let i = 0; i < 20; i++) {
    const el = await l.elementHandle({ timeout: 5000 });
    await page.waitForTimeout(250);
    if (await el.evaluate((x) => x.isConnected).catch(() => false)) {
      try { await el.click({ timeout: 2000 }); return; } catch { /* replaced during the click: try again */ }
    }
  }
  throw new Error('The button never stayed on screen long enough to click.');
};
const shot = async (page: Page, name: string) => { if (SHOTS) { await page.waitForTimeout(350); await page.screenshot({ path: join(SHOTS, `${name}.png`) }); } };
const setTime = async (page: Page, t: number, server = true) => { if (server) clock = t; await page.clock.setSystemTime(t); };
const lastCode = () => /(\d{6})/.exec(srv.c.mail.outbox.at(-1)!.text)![1];
const codeFor = async (page: Page, code: string) => { for (const d of code) await page.locator('.pad button', { hasText: new RegExp(`^${d}$`) }).click(); };
async function register(page: Page, email: string, first: string, last: string) {
  await page.goto(ORIGIN);
  await page.getByRole('button', { name: 'Prvi put ovde?' }).click();
  await page.getByLabel('Ime', { exact: true }).fill(first);
  await page.getByLabel('Prezime').fill(last);
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Lozinka').fill(PW);
  await page.getByRole('button', { name: 'Pošalji kod' }).click();
  await page.getByLabel('Kod iz emaila').waitFor();
  await page.getByLabel('Kod iz emaila').fill(lastCode());
  await page.getByRole('button', { name: 'Potvrdi' }).click();
  await page.getByRole('heading', { name: 'Još samo ovo' }).waitFor();
}
async function onboard(page: Page) {
  await page.getByLabel('Pozivni broj').selectOption('+385');
  await page.getByLabel('Broj telefona').fill('091 234 5678');
  await page.getByLabel('Grad').fill('Zagreb');
  await page.getByRole('button', { name: 'Preporuka' }).click();
  await page.getByRole('checkbox').check();
  await page.getByRole('button', { name: 'Završi' }).click();
  await page.getByRole('button', { name: 'Raspored' }).waitFor();
}
const swReady = (page: Page) => page.evaluate(async () => { await navigator.serviceWorker.ready; for (let i = 0; i < 50 && !navigator.serviceWorker.controller; i++) await new Promise((r) => setTimeout(r, 100)); return !!navigator.serviceWorker.controller; });
const near = (got: number, want: number) => assert.ok(Math.abs(got - want) < MIN, `${new Date(got).toISOString()} is not ${new Date(want).toISOString()}`);
const row = (email: string) => srv.c.db.get(`SELECT a.* FROM attendance a JOIN persons p ON p.id = a.person_id WHERE p.email = ? AND a.workshop_id = ?`, email, wid);

test('sign up, onboard, check in with the code, leave, earn points', async () => {
  const { page } = await phone();
  await page.goto(ORIGIN);
  await page.getByRole('button', { name: 'Prijavi se' }).waitFor();
  await shot(page, '01-prijava');
  await register(page, 'ana@example.com', 'Ana', 'Šarić');
  await shot(page, '02-onboarding');
  await onboard(page);
  assert.equal(srv.c.db.get(`SELECT country FROM persons WHERE email = 'ana@example.com'`)!.country, 'Hrvatska');
  await page.getByRole('button', { name: 'Raspored' }).click();
  await page.getByRole('heading', { name: 'Večernji krug' }).waitFor();
  await shot(page, '03-raspored');
  await page.getByRole('button', { name: 'Prijava', exact: true }).click();
  await shot(page, '04-prijava-pre');
  await page.getByRole('button', { name: 'Prijavi dolazak' }).click();
  await shot(page, '05-tastatura');
  await codeFor(page, '482916');
  await page.getByText('Pogrešna šifra').waitFor();
  await codeFor(page, CODE);
  await page.getByText('Dobrodošli!').waitFor();
  await page.getByText('Prijava u 08:55').waitFor();
  await shot(page, '06-zeleni-ekran');
  await page.getByRole('button', { name: 'Zatvori' }).click();
  await page.getByRole('button', { name: 'Prijavi odlazak' }).waitFor();
  await setTime(page, at('13:20'));
  await page.reload();
  await page.getByText('100 bodova').waitFor();
  await shot(page, '07-u-krugu');
  await setTime(page, at('20:15'));
  await shot(page, '07b-pre-odlaska');
  await clickSettled(page, page.getByRole('button', { name: 'Prijavi odlazak' }));
  await codeFor(page, CODE);
  await page.locator('.pass').getByText(/11h (19|20)min/).waitFor();
  await page.locator('.pass').getByText('300').waitFor();
  await shot(page, '08-odjava');
  await page.getByRole('button', { name: 'Zatvori' }).click();
  await page.getByRole('button', { name: 'Profil' }).click();
  await page.getByText('+300').waitFor();
  await shot(page, '09-profil');
  assert.equal(row('ana@example.com')!.points, 300);
});

test('a full day with no internet at all: reload, typo, arrival, departure, then sync', async () => {
  clock = at('08:00');
  const { ctx, page } = await phone();
  await register(page, 'iva@example.com', 'Iva', 'Offline');
  await onboard(page);
  assert.ok(await swReady(page));
  await ctx.setOffline(true);
  await setTime(page, at('08:50'), false);
  await page.reload();
  await page.getByText('Bez interneta').waitFor();
  await page.getByRole('button', { name: 'Prijavi dolazak' }).click();
  await codeFor(page, '482913');
  await page.getByText('Šifra ne odgovara').waitFor();
  await shot(page, '10-offline-greska');
  await codeFor(page, CODE);
  await page.getByText('Sačuvano na telefonu').first().waitFor();
  await page.getByText('Prijava u 08:50').waitFor();
  await shot(page, '11-offline-prijava');
  await page.getByRole('button', { name: 'Zatvori' }).click();
  await setTime(page, at('16:55'), false);
  await page.reload(); // phone restarted in the middle of the day
  await page.getByText('Čeka slanje: 1').waitFor();
  await page.getByRole('button', { name: 'Prijavi odlazak' }).click();
  await codeFor(page, CODE);
  await page.locator('.pass').getByText('210').waitFor();
  await page.locator('.pass').getByText(/8h 0[45]min/).waitFor();
  await page.getByRole('button', { name: 'Zatvori' }).click();
  assert.equal(row('iva@example.com'), undefined, 'nothing reached the server yet');
  await setTime(page, at('22:30'));
  await ctx.setOffline(false);
  await page.getByText(/Čeka slanje/).waitFor({ state: 'detached' });
  const a = row('iva@example.com')!;
  near(a.check_in, at('08:50'));
  near(a.check_out, at('16:55'));
  assert.deepEqual([a.points, a.review], [210, 'ok'], a.reasons);
  await page.getByRole('button', { name: 'Profil' }).click();
  await page.getByText('+210').waitFor();
});

test('phone clock turned back while offline: no points until the organizer agrees', async () => {
  clock = at('08:00');
  const { ctx, page } = await phone();
  await register(page, 'varalica@example.com', 'Vera', 'Sat');
  await onboard(page);
  await swReady(page);
  await ctx.setOffline(true);
  await setTime(page, at('09:00'), false); // really 15:00
  await page.reload();
  await page.getByRole('button', { name: 'Prijavi dolazak' }).click();
  await codeFor(page, CODE);
  await page.getByRole('button', { name: 'Zatvori' }).click();
  clock = at('15:00');
  await ctx.setOffline(false);
  await page.getByText('Organizator treba da potvrdi').waitFor();
  assert.equal(row('varalica@example.com')!.review, 'pending');
});

test('organizer: unlock, fingerprint, door work offline, sync, kill switch', async () => {
  clock = at('09:30');
  const { ctx, page } = await phone();
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });
  await register(page, 'org@example.com', 'Milan', 'Test');
  await onboard(page);
  const { c } = srv;
  // One participant has personal work planned today.
  const ivaId = c.db.get(`SELECT id FROM persons WHERE email = 'ana@example.com'`)!.id;
  const gold = randomUUID();
  c.db.insert('persons', { id: gold, member_no: '48291307', first_name: 'Đurđa', last_name: 'Zlatić', search: 'djurdja zlatic', created_via: 'admin', created_at: clock, gdpr_at: clock });
  c.db.insert('works', { id: randomUUID(), person_id: gold, ordinal: 1, status: 'planned', workshop_id: wid, topic_enc: c.vault.seal('works.topic', 'Tema rada'), created_at: clock, updated_at: clock });
  await page.getByRole('button', { name: 'Profil' }).click();
  await page.getByRole('button', { name: 'Prebaci u Organizatorski Mod' }).click();
  await page.getByLabel('Vaša lozinka').fill('pogresno-ime');
  await page.getByRole('button', { name: 'Otključaj lozinkom' }).click();
  await page.getByText('Lozinka nije ispravna').waitFor();
  await page.getByLabel('Vaša lozinka').fill(PW);
  await page.getByRole('button', { name: 'Otključaj lozinkom' }).click();
  await page.getByText('Lični radovi na ovoj radionici').waitFor();
  await page.getByText('Đurđa Zlatić').waitFor();
  assert.equal(await page.getByText(/bedž/i).count(), 0, 'no badge anywhere');
  await page.getByText('Potrebna je vaša potvrda').waitFor();
  await shot(page, '12-uzivo');
  await page.getByRole('button', { name: 'Prikaži' }).click();
  await page.locator('.poster').getByText('482 915').waitFor();
  await page.locator('.poster svg.qr').waitFor();
  await shot(page, '13-sifra');
  await page.locator('.poster').getByRole('button', { name: 'Zatvori' }).click();

  await page.getByRole('button', { name: 'Radionice' }).click();
  await page.getByRole('button', { name: 'Podesi Face ID ili otisak' }).click();
  await page.getByText('Face ID ili otisak je podešen').waitFor();
  await page.getByRole('button', { name: 'Zaključaj' }).click();
  await page.getByRole('button', { name: 'Prebaci u Organizatorski Mod' }).click();
  await page.getByRole('button', { name: 'Otključaj licem ili otiskom' }).click();
  await page.getByText('Lični radovi na ovoj radionici').waitFor();
  await swReady(page);

  await ctx.setOffline(true);
  await setTime(page, at('09:40'), false);
  await page.reload();
  await page.getByRole('button', { name: 'Profil' }).click();
  await page.getByRole('button', { name: 'Prebaci u Organizatorski Mod' }).click();
  await page.getByRole('button', { name: 'Otključaj licem ili otiskom' }).click();
  await page.getByRole('button', { name: 'Vrata' }).click();
  await page.getByLabel('Broj člana ili ime').fill('djur');
  await page.getByRole('button', { name: /Đurđa Zlatić/ }).click();
  await page.getByText('Ima Lični rad na ovoj radionici').waitFor();
  await page.getByText('Nije potpisana Izjava').waitFor();
  await shot(page, '14-vrata');
  await page.getByRole('button', { name: 'Prijavi dolazak' }).click();
  await page.getByText('U sali od').waitFor();
  await page.getByRole('button', { name: 'Novi gost bez aplikacije' }).click();
  await page.getByLabel('Ime', { exact: true }).fill('Petar');
  await page.getByLabel('Prezime').fill('Gost');
  await page.getByLabel(/GDPR/).check();
  await shot(page, '15-novi-gost');
  await page.getByRole('button', { name: 'Upiši i prijavi dolazak' }).click();
  await page.getByText('Čeka slanje: 2').waitFor();
  await page.getByRole('button', { name: 'Uživo' }).click();
  await page.getByText('Petar Gost').waitFor();
  clock = at('12:00');
  await page.clock.setSystemTime(clock);
  await ctx.setOffline(false);
  await page.getByText(/Čeka slanje: /).waitFor({ state: 'detached' });
  const g = c.db.get('SELECT check_in FROM attendance WHERE person_id = ?', gold)!;
  near(g.check_in, at('09:40'));
  assert.ok(c.db.get(`SELECT 1 FROM attendance a JOIN persons p ON p.id = a.person_id WHERE p.last_name = 'Gost'`));
  assert.ok(ivaId);

  // New workshop from the phone.
  await page.getByRole('button', { name: 'Radionice' }).click();
  await page.getByRole('button', { name: 'Objavi radionicu' }).click();
  await page.getByLabel('Grad').fill('Novi Sad');
  await page.getByLabel('Lokacija').fill('Dvorana');
  await page.getByText('Šifra i QR kod se prave sami').waitFor();
  assert.equal(await page.locator('dialog input.codebox').count(), 0, 'no code to type');
  await shot(page, '16-nova-radionica');
  await page.getByRole('button', { name: 'Objavi', exact: true }).click();
  await page.getByText(/Radionica je objavljena\. Šifra: \d{3} \d{3}/).waitFor();
  // Personal work: the organizer marks it done once the person is in.
  await page.getByRole('button', { name: 'Uživo' }).click();
  await page.getByRole('button', { name: 'Urađen' }).first().click();
  await page.getByText('Rad je označen kao urađen').waitFor();
  assert.equal(c.db.get('SELECT status FROM works WHERE person_id = ?', gold)!.status, 'done');

  // End of the day: everyone still in the room is checked out at once.
  const inRoom = c.db.get(`SELECT COUNT(*) n FROM attendance WHERE workshop_id = ? AND check_out IS NULL`, wid)!.n as number;
  assert.ok(inRoom >= 2, 'people in the room for the bulk check-out');
  page.once('dialog', (d) => void d.accept());
  await page.getByRole('button', { name: 'Odjavi sve' }).click();
  await page.getByText(/^Odjavljeno: \d+\.$/).waitFor();
  assert.equal(c.db.get(`SELECT COUNT(*) n FROM attendance WHERE workshop_id = ? AND check_out IS NULL`, wid)!.n, 0);

  // Kill switch while organizer mode is open.
  c.db.run('UPDATE licenses SET active = 0 WHERE id = ?', lic);
  await page.getByRole('button', { name: 'Uživo' }).click();
  await page.evaluate(() => dispatchEvent(new Event('online')));
  await page.getByRole('button', { name: 'Prijava', exact: true }).waitFor();
  await page.getByRole('button', { name: 'Profil' }).click();
  assert.equal(await page.getByRole('button', { name: 'Prebaci u Organizatorski Mod' }).count(), 0);
  const cached = await page.evaluate(() => new Promise((ok) => { const r = indexedDB.open('attendance'); r.onsuccess = () => { const q = r.result.transaction('kv').objectStore('kv').get('org'); q.onsuccess = () => ok(q.result ?? null); }; }));
  assert.equal(cached, null, 'the saved people list is gone from the phone');
  c.db.run('UPDATE licenses SET active = 1 WHERE id = ?', lic);
});

test('personal work assigned by the admin, the statement, and check-in from the QR link', async () => {
  clock = at('09:10');
  const { page } = await phone();
  await register(page, 'zlata@example.com', 'Zlata', 'Rad');
  await onboard(page);
  await page.getByRole('button', { name: 'Profil' }).click();
  assert.equal(await page.getByText('Lični rad', { exact: true }).count(), 0, 'nothing about personal work until one is assigned');
  assert.equal(await page.getByRole('switch').count(), 0, 'participants cannot ask for one');
  const { c } = srv;
  c.db.insert('works', { id: randomUUID(), person_id: c.db.get(`SELECT id FROM persons WHERE email = 'zlata@example.com'`)!.id, ordinal: 1, status: 'planned', workshop_id: wid, created_at: clock, updated_at: clock });
  await page.reload();
  await page.getByText('Zakazano').waitFor();
  await page.getByRole('button', { name: 'Pročitaj i potpiši' }).click();
  await page.getByRole('heading', { name: 'Izjava o sudjelovanju' }).waitFor();
  await shot(page, '17-izjava');
  await page.getByRole('button', { name: 'Potpisujem' }).click();
  await page.getByText('Potvrdite da prihvatate').waitFor();
  await page.getByRole('checkbox').check();
  await page.getByLabel('Potpis').fill('Zlata Rad');
  await page.getByRole('button', { name: 'Potpisujem' }).click();
  await page.getByText('Izjava je potpisana').waitFor();
  // The QR in the room is a link: a phone camera opens the app and the arrival is recorded.
  await page.goto(`${ORIGIN}/?sifra=${CODE}`);
  await page.getByText('Dobrodošli!').waitFor();
  assert.equal(new URL(page.url()).search, '', 'the code does not stay in the address bar');
  assert.equal(await page.getByText(/LIČNI RAD DANAS|bedž/i).count(), 0);
  await shot(page, '18-qr-prijava');
  await page.getByRole('button', { name: 'Zatvori' }).click();
  await page.getByRole('button', { name: 'Moj broj' }).click();
  await shot(page, '19-moj-broj');
  // forgotten check-out
  await page.locator('.poster').getByRole('button', { name: 'Zatvori' }).click();
  await setTime(page, at('21:40'));
  await page.reload();
  await setTime(page, at('21:40') + 6 * HOUR);
  await page.reload();
  await page.getByRole('button', { name: 'Pošaljite vreme odlaska' }).click();
  await page.getByLabel('U koliko sati').fill('18:30');
  await page.getByRole('button', { name: 'Pošalji organizatoru' }).click();
  await page.getByText('Poslato 18:30').waitFor();
});

test('QR scanner in the app reads the code from the camera', async () => {
  clock = at('10:05');
  const { ctx, page } = await phone();
  await ctx.grantPermissions(['camera'], { origin: ORIGIN });
  await register(page, 'kamera@example.com', 'Kaja', 'Kamera');
  await onboard(page);
  await page.getByRole('button', { name: 'Prijava', exact: true }).click();
  await page.getByRole('button', { name: 'Skeniraj QR kod' }).first().click();
  await page.getByText('Dobrodošli!').waitFor({ timeout: 15_000 });
  const a = srv.c.db.get(`SELECT a.in_method FROM attendance a JOIN persons p ON p.id = a.person_id WHERE p.email = 'kamera@example.com'`)!;
  assert.equal(a.in_method, 'code');
});

test('rotating code: organizer shows it, a participant types it, offline unlock needs the password', async () => {
  const day2 = at('11:00') + 24 * HOUR;
  clock = day2;
  const { c } = srv;
  // Organizer with her own licence and a workshop whose code changes every 30 seconds.
  const lic2 = randomUUID();
  c.db.insert('licenses', { id: lic2, email: 'rot@example.com', name: 'Rada Rotacija', kind: 'facilitator', granted_at: clock });
  const rw = await createWorkshop(c, { title: 'Krug sa QR kodom', city: 'Niš', venue: 'Sala', address: '', note: '', startsAt: day2 - HOUR, endsAt: day2 + 8 * HOUR, constellatorId: lic2, staff: [], rotate: true }, lic2);
  const key = c.vault.open('workshops.rotate', c.db.get('SELECT rotate_enc FROM workshops WHERE id = ?', rw)!.rotate_enc)!;
  const org = await phone();
  await register(org.page, 'rot@example.com', 'Rada', 'Rotacija');
  await onboard(org.page);
  await org.page.getByRole('button', { name: 'Profil' }).click();
  await org.page.getByRole('button', { name: 'Prebaci u Organizatorski Mod' }).click();
  await org.page.getByLabel('Vaša lozinka').fill(PW);
  await org.page.getByRole('button', { name: 'Otključaj lozinkom' }).click();
  const bar = org.page.locator('.codebar').first();
  await bar.locator('.countdown').waitFor();
  const shown = (await bar.locator('.n').textContent())!.replace(/\s/g, '');
  const now = await org.page.evaluate(() => Date.now());
  assert.ok([stepAt(now), stepAt(now) - 1].map((k) => rotatingAt(key, k)).includes(shown), 'the phone shows the server\'s current code');
  // The digits are never under the button on a 390 px phone.
  const n = (await bar.locator('.n').boundingBox())!, b = (await bar.getByRole('button', { name: 'Prikaži' }).boundingBox())!;
  assert.ok(n.x + n.width <= b.x || b.y >= n.y + n.height, 'code and button overlap');
  await shot(org.page, '24-rotirajuca-sifra');
  await bar.getByRole('button', { name: 'Prikaži' }).click();
  await org.page.locator('.poster .countdown').waitFor();
  assert.equal(await org.page.locator('.poster').getByRole('button', { name: 'Odštampaj' }).count(), 0, 'a rotating code cannot be printed');
  await org.page.locator('.poster').getByRole('button', { name: 'Zatvori' }).click();

  // A participant types the code from the screen.
  const p = await phone();
  await register(p.page, 'gledalac@example.com', 'Gala', 'Gledalac');
  await onboard(p.page);
  await p.page.getByRole('button', { name: 'Prijava', exact: true }).click();
  await p.page.getByRole('button', { name: /Krug sa QR kodom/ }).click();
  await p.page.getByRole('button', { name: 'Prijavi dolazak' }).click();
  await codeFor(p.page, rotatingAt(key, stepAt(clock)));
  await p.page.getByText('Dobrodošli!').waitFor();
  await p.page.getByRole('button', { name: 'Zatvori' }).click();
  // Leaving a minute later is caught before the keypad opens.
  await p.page.getByRole('button', { name: 'Prijavi odlazak' }).click();
  await p.page.getByText(/Upravo ste se prijavili\. Odlazak možete da prijavite za \d+ min/).waitFor();
  assert.equal(await p.page.locator('.pad').count(), 0, 'no keypad yet');

  // Offline, organizer mode without a passkey opens only with the password, checked on the phone.
  await swReady(org.page);
  await org.page.getByRole('button', { name: 'Radionice' }).click();
  await org.page.getByRole('button', { name: 'Zaključaj' }).click();
  await org.ctx.setOffline(true);
  await org.page.reload();
  await org.page.getByRole('button', { name: 'Profil' }).click();
  await org.page.getByRole('button', { name: 'Prebaci u Organizatorski Mod' }).click();
  await org.page.getByLabel('Vaša lozinka').fill('pogresna-lozinka');
  await org.page.getByRole('button', { name: 'Otvori sačuvane podatke' }).click();
  await org.page.getByText('Lozinka nije ispravna').waitFor();
  await org.page.getByLabel('Vaša lozinka').fill(PW);
  await org.page.getByRole('button', { name: 'Otvori sačuvane podatke' }).click();
  await org.page.locator('.codebar .countdown').waitFor();
  assert.equal((await org.page.locator('.codebar .n').textContent())!.replace(/\s/g, '').length, 6, 'the rotating code keeps working offline');
  await org.ctx.setOffline(false);
});

test('admin panel on a computer: sign in, every page, Excel import, kill switch', async () => {
  clock = at('12:00');
  srv.c.db.insert('accounts', { id: randomUUID(), person_id: null, email: 'admin@example.com', password_hash: await hashPassword(PW), role: 'admin', created_at: clock });
  const ctx = await browser.newContext({ viewport: { width: 1360, height: 860 }, locale: 'sr-Latn-RS', timezoneId: 'Europe/Belgrade' });
  openCtx.push(ctx);
  const page = await ctx.newPage();
  watch(page);
  await page.clock.setSystemTime(clock);
  await page.goto(`${ORIGIN}/admin`);
  await page.getByLabel('Email').fill('admin@example.com');
  await page.getByLabel('Lozinka').fill(PW);
  assert.equal(await page.getByLabel('Kod iz aplikacije').count(), 0, 'no authenticator at the start');
  await page.getByRole('button', { name: 'Prijavi se' }).click();
  await page.getByRole('heading', { name: 'Pregled', exact: true }).waitFor();

  // Personal work is assigned here.
  await page.getByRole('link', { name: 'Lični radovi' }).click();
  await page.getByRole('button', { name: 'Dodeli Lični rad' }).click();
  await page.locator('dialog').getByPlaceholder('Ime, email ili broj člana').fill('Kaja');
  await page.locator('dialog').getByRole('button', { name: /Kaja Kamera/ }).click();
  await page.locator('dialog').getByLabel('Radionica').selectOption({ index: 1 });
  await page.locator('dialog').getByLabel(/Tema/).fill('Odnos sa sestrom');
  await shot(page, '22-dodela-rada');
  await page.locator('dialog').getByRole('button', { name: 'Dodeli Lični rad' }).click();
  await page.getByText('Lični rad je dodeljen').waitFor();
  await page.getByRole('cell', { name: /Kaja Kamera/ }).waitFor();
  assert.equal(srv.c.db.get(`SELECT k.status FROM works k JOIN persons p ON p.id = k.person_id WHERE p.email = 'kamera@example.com'`)!.status, 'planned');

  // Two-step sign-in is switched on later, from the account page.
  await page.getByRole('link', { name: 'Moj nalog' }).click();
  await page.getByRole('button', { name: 'Uključi dvostepenu prijavu' }).click();
  const secret = (await page.locator('code').textContent())!.trim();
  await page.locator('svg.qr').waitFor();
  await page.getByLabel('Kod iz aplikacije').fill(totpAt(fromBase32(secret), Math.floor(clock / 30_000)));
  await page.getByRole('button', { name: 'Potvrdi i uključi' }).click();
  await page.getByText('Dvostepena prijava je uključena').waitFor();
  const again = await browser.newContext({ locale: 'sr-Latn-RS' });
  openCtx.push(again);
  const p2 = await again.newPage();
  watch(p2);
  await p2.goto(`${ORIGIN}/admin`);
  await p2.getByLabel('Email').fill('admin@example.com');
  await p2.getByLabel('Lozinka').fill(PW);
  await p2.getByRole('button', { name: 'Prijavi se' }).click();
  await p2.getByLabel('Kod iz aplikacije za potvrdu').waitFor();

  await page.getByRole('link', { name: 'Uvoz iz Excela' }).click();
  const rows = Array.from({ length: 60 }, (_, i) => ['Uvezena', `Osoba ${String.fromCharCode(65 + (i % 26))}`, `uvoz${i}@example.com`, '+381641234567', 'Niš', 'Srbija', 'Instagram', 300, 1, 'DA', 'NE', null]);
  const file = await toXlsx([{ name: 'Ucesnici', columns: SHEETS.people.columns, rows }]);
  await page.locator('input[type=file]').setInputFiles({ name: 'evidencija.xlsx', mimeType: 'application/octet-stream', buffer: file });
  await page.getByText('Tabela je ispravna').waitFor();
  await page.getByRole('button', { name: /Uvezi 60 učesnika/ }).click();
  await page.getByText('Uvezeno: 60 novih').waitFor();
  const broken = await toXlsx([{ name: 'Ucesnici', columns: SHEETS.people.columns, rows: [['A', 'B', 'nije email', null, null, null, null, 1, 1, null, null, null]] }]);
  await page.locator('input[type=file]').setInputFiles({ name: 'losa.xlsx', mimeType: 'application/octet-stream', buffer: broken });
  await page.getByText('Email nije ispravan').waitFor();

  for (const [link, head] of [['Učesnici', 'Učesnici'], ['Radionice', 'Radionice i prisustvo'], ['Lični radovi', 'Lični radovi'], ['Marketing', 'Marketing i rast'], ['Uloge', 'Uloge'], ['Pravila', 'Pravila'], ['Dnevnik', 'Dnevnik'], ['Organizacija', 'Organizacija'], ['Moj nalog', 'Moj nalog'], ['Pregled', 'Pregled']] as const) {
    await page.getByRole('link', { name: link, exact: true }).click();
    await page.getByRole('heading', { name: head, exact: true, level: 1 }).waitFor();
    await page.locator('.spin').waitFor({ state: 'detached' });
    const wide = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    assert.ok(wide <= 0, `${link} scrolls sideways by ${wide}px`);
  }
  await page.getByRole('link', { name: 'Učesnici', exact: true }).click();
  await page.getByPlaceholder('Ime, email').fill('saric');
  await page.getByRole('button', { name: 'Ana Šarić' }).click();
  await page.getByRole('button', { name: 'Korekcija bodova' }).click();
  await page.getByLabel('Bodovi').fill('-50');
  await page.getByLabel('Razlog').fill('Ispravka');
  await page.getByRole('button', { name: 'Upiši korekciju' }).click();
  await page.locator('dialog').getByText('250', { exact: true }).waitFor();
  const [dl] = await Promise.all([page.waitForEvent('download'), page.evaluate(() => (document.querySelector('a[href^="/api/admin/export/ucesnici?format=xlsx"]') as HTMLAnchorElement).click())]);
  assert.equal(dl.suggestedFilename(), 'ucesnici.xlsx');
  await page.keyboard.press('Escape');
  await page.getByRole('link', { name: 'Uloge' }).click();
  page.on('dialog', (d) => void d.accept());
  await page.locator('tr', { hasText: 'org@example.com' }).getByRole('button', { name: 'Ukini' }).click();
  await page.getByText('Ukinuta', { exact: true }).waitFor();
});

test('recurring series: an organizer publishes a weekly class in a program, then ends it', async () => {
  clock = at('12:00');
  const { c } = srv;
  const lic3 = randomUUID();
  c.db.insert('licenses', { id: lic3, email: 'serija@example.com', name: 'Sara Serija', kind: 'facilitator', granted_at: clock });
  c.db.insert('programs', { id: randomUUID(), name: 'Joga utorkom', color: '#2a7a5b', created_at: clock });
  const { page } = await phone();
  await register(page, 'serija@example.com', 'Sara', 'Serija');
  await onboard(page);
  await page.getByRole('button', { name: 'Profil' }).click();
  await page.getByRole('button', { name: 'Prebaci u Organizatorski Mod' }).click();
  await page.getByLabel('Vaša lozinka').fill(PW);
  await page.getByRole('button', { name: 'Otključaj lozinkom' }).click();
  await page.getByRole('button', { name: 'Radionice' }).click();
  await page.getByRole('button', { name: 'Objavi radionicu' }).click();
  await page.getByLabel('Grad').fill('Beograd');
  await page.getByLabel('Lokacija').fill('Studio');
  await page.getByText('Ponavlja se svake nedelje').click();
  await page.getByRole('button', { name: 'Uto', exact: true }).click();
  await page.getByRole('button', { name: 'Čet', exact: true }).click();
  await page.getByLabel('Program').selectOption({ label: 'Joga utorkom' });
  await shot(page, '28-serija');
  await page.getByRole('button', { name: 'Objavi', exact: true }).click();
  await page.getByText(/Objavljen[oe]? (je|su) \d+ radionic/).waitFor();
  const n = c.db.get(`SELECT COUNT(*) n FROM workshops w JOIN programs p ON p.id = w.program_id WHERE p.name = 'Joga utorkom' AND w.series_id IS NOT NULL`)!.n as number;
  assert.ok(n >= 7 && n <= 10, `about four weeks of Tuesdays and Thursdays, got ${n}`);
  await page.getByRole('button', { name: 'Izmeni seriju' }).first().click();
  await page.getByRole('heading', { name: 'Izmeni seriju' }).waitFor();
  await page.getByRole('button', { name: 'Uto', exact: true }).click();
  await page.getByRole('button', { name: 'Čet', exact: true }).click();
  await page.getByRole('button', { name: 'Sre', exact: true }).click();
  await page.getByRole('button', { name: 'Sačuvaj', exact: true }).click();
  await page.getByText(/Serija je sačuvana/).waitFor();
  const days = c.db.all(`SELECT DISTINCT strftime('%w', starts_at / 1000, 'unixepoch', '+1 hour') d FROM workshops w JOIN programs p ON p.id = w.program_id WHERE p.name = 'Joga utorkom' AND w.status = 'published'`).map((r) => r.d);
  assert.deepEqual(days, ['3'], 'only Wednesdays are left');
  page.on('dialog', (d) => void d.accept());
  await page.getByRole('button', { name: 'Završi seriju' }).first().click();
  await page.getByText(/Serija je završena/).waitFor();
  assert.equal(c.db.get(`SELECT COUNT(*) n FROM workshops w JOIN programs p ON p.id = w.program_id WHERE p.name = 'Joga utorkom' AND w.status = 'published'`)!.n, 0);
});

test('languages: a participant switches to English and to Cyrillic; the admin panel too', async () => {
  clock = at('12:30');
  const { page } = await phone();
  await register(page, 'jezik@example.com', 'Jelena', 'Jezik');
  await onboard(page);
  await page.getByRole('button', { name: 'Profil' }).click();
  await page.getByRole('combobox', { name: 'Jezik' }).selectOption('en');
  await page.getByRole('heading', { name: 'Attendance history' }).waitFor();
  await page.getByRole('button', { name: 'Check-in', exact: true }).click();
  await page.getByText('Next session:').or(page.getByRole('button', { name: 'Check in' })).first().waitFor();
  await shot(page, '25-english');
  // The server answers in English too.
  const err = await page.evaluate(async () => (await fetch('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', 'x-app': '1', 'x-locale': 'en' }, body: JSON.stringify({ email: 'x@example.com', password: 'wrong-password' }) })).json());
  assert.equal(err.error, 'The email or password is not correct.');
  await page.getByRole('button', { name: 'Profile' }).click();
  await page.getByRole('combobox', { name: 'Language' }).selectOption('sr-Cyrl');
  await page.getByRole('heading', { name: 'Историјат присуства' }).waitFor();
  await shot(page, '26-cirilica');
  assert.equal(await page.evaluate(() => document.documentElement.lang), 'sr-Cyrl');

  srv.c.db.insert('accounts', { id: randomUUID(), person_id: null, email: 'admin2@example.com', password_hash: await hashPassword(PW), role: 'admin', created_at: clock });
  const ctx = await browser.newContext({ viewport: { width: 1360, height: 860 }, locale: 'en-GB', timezoneId: 'Europe/Belgrade' });
  openCtx.push(ctx);
  const admin = await ctx.newPage();
  watch(admin);
  await admin.goto(`${ORIGIN}/admin`);
  // Before sign-in the organization's language is not known yet: the browser's language is used.
  await admin.getByRole('heading', { name: 'Administration' }).waitFor();
  await admin.getByRole('combobox', { name: 'Language' }).waitFor();
  await admin.getByLabel('Email').fill('admin2@example.com');
  await admin.getByLabel('Password').fill(PW);
  await admin.getByRole('button', { name: 'Sign in' }).click();
  // Signed in, the organization's default (Serbian) takes over until the person picks a language.
  await admin.getByRole('heading', { name: 'Pregled', exact: true }).waitFor();
  await admin.getByRole('combobox', { name: 'Jezik' }).selectOption('en');
  await admin.getByRole('heading', { name: 'Overview', exact: true }).waitFor();
  await admin.getByRole('link', { name: 'Staff' }).click();
  await admin.getByRole('heading', { name: 'Staff', exact: true }).waitFor();
  await shot(admin, '27-admin-english');
});

test('dark theme, small phone, no sideways scroll', async () => {
  clock = at('09:20');
  const { page } = await phone({ dark: true });
  await page.setViewportSize({ width: 340, height: 640 });
  await register(page, 'mala@example.com', 'Aleksandra-Anastasija', 'Stojanović-Živković');
  await onboard(page);
  for (const t of ['Raspored', 'Prijava', 'Profil']) {
    await page.getByRole('button', { name: t, exact: true }).click();
    const over = await page.evaluate(() => [...document.querySelectorAll('.view')].map((v) => v.scrollWidth - v.clientWidth)[0] + document.documentElement.scrollWidth - document.documentElement.clientWidth);
    assert.ok(over <= 0, `${t}: ${over}px`);
    await shot(page, `20-tamna-${t}`);
  }
});

test('no console errors or policy violations anywhere', () => {
  assert.deepEqual(problems, []);
});
