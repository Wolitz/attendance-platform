// Invented people for trying the app out: locally (`npm run demo`) or on a public test server (DEMO=1).
// Logins and codes are derived from DATA_KEY, so `npm run demo-file` can print them without reaching the server.
import { randomUUID } from 'node:crypto';
import { saveOrgSettings } from './org.ts';
import type { Config } from '../config.ts';
import type { Ctx } from '../ctx.ts';
import { hashPassword, Vault } from '../lib/crypto.ts';
import { toXlsx, type Cell } from '../lib/excel.ts';
import { commitImport, planImport, SHEETS } from './import.ts';
import { createPerson, saveSetting, setting } from './people.ts';
import { createWorkshop, getWorkshop } from './workshops.ts';
import { createSeries } from './series.ts';
import { checkIn, checkOut } from './attendance.ts';
import { issueCertificate } from './certificates.ts';
import { weakCode } from '../../shared/code.ts';
import { GDPR_VERSION, WAIVER_VERSION } from '../../shared/legal.ts';
import { addDays, DAY, HOUR, localDate, MIN, zonedToUtc } from '../../shared/time.ts';
import { DEFAULT_SCALE, pointsFor } from '../../shared/scoring.ts';

export const DEMO_DAYS = 14;
export const DEMO_USERS = [
  { email: 'ana@example.com', first: 'Ana', last: 'Učesnik', role: 'Učesnik sa Ličnim radom na današnjoj radionici' },
  { email: 'iva@example.com', first: 'Iva', last: 'Učesnik', role: 'Učesnik sa Ličnim radom sutra' },
  { email: 'milan@example.com', first: 'Milan', last: 'Demo', role: 'Konstelator i organizator' },
] as const;
export const DEMO_ADMIN = 'admin@example.com';

export function demoSecrets(dataKey: Buffer) {
  const v = new Vault(dataKey);
  const six = (purpose: string, name: string) => {
    for (let i = 0; ; i++) {
      const c = String(parseInt(v.mac(purpose, `${name}|${i}`).slice(0, 12), 16) % 1_000_000).padStart(6, '0');
      if (!weakCode(c)) return c;
    }
  };
  // Six digits are easy to type during a demo. Real accounts keep long passwords.
  const password = (email: string) => six('demo-password6', email);
  const code = (name: string) => six('demo-code', name);
  return { password, code };
}

/** True when the database was filled by this file, so it may be thrown away. */
export const isDemo = (c: Ctx) => setting<string | null>(c, 'demo', null) !== null;

// 555-01xx is reserved for fiction: no real phone can ring.
const fakePhone = (n: number) => `+1202555${String(100 + (n % 100)).padStart(4, '0')}`;
/** The words of a demo: "sr" is a Serbian workshop story, "en" a generic English-speaking studio. */
export type Flavor = 'sr' | 'en';
type Words = {
  first: string[]; last: string[]; city: [string, string][]; topics: string[]; past: [string, string, 'milan' | 'lea', string][]; excelTitle: string; excelCities: string[];
  people: Record<string, [string, string]>; staff: [string, string, string]; userCity: [string, string]; opening: string;
  live: { title: string; city: string; venue: string; address: string; note: string }; daily: { title: string; note: string };
  later: [string, string, number, string, string][]; laterVenue: string;
  org: { preset: string; timezone: string; locale: 'en' | 'sr-Latn'; name?: string; color?: string; tagline?: string };
};
const SR: Words = {
  first: [], last: [], city: [], topics: [], past: [], excelTitle: 'Vikend radionica', excelCities: ['Beograd', 'Beograd', 'Zagreb', 'Ljubljana', 'Novi Sad'],
  people: { 'ana@example.com': ['Ana', 'Učesnik'], 'iva@example.com': ['Iva', 'Učesnik'], 'milan@example.com': ['Milan', 'Demo'] }, staff: ['Milan Demo', 'Lea Demo', 'Sonja Demo'],
  userCity: ['Beograd', 'Srbija'], opening: 'Početno stanje iz Excela',
  live: { title: 'Vikend radionica', city: 'Beograd', venue: 'Studio Primer', address: 'Ulica Primer 12', note: 'Ponesite udobnu odeću. Pauza za ručak je u 14:00.' },
  daily: { title: 'Probna radionica', note: 'Za probu aplikacije: traje ceo dan.' },
  later: [['Večernji krug', 'Zagreb', 6, '18:00', '22:00'], ['Vikend radionica', 'Ljubljana', 10, '09:00', '20:00'], ['Vikend radionica', 'Novi Sad', 24, '09:00', '20:00']], laterVenue: 'Sala Primer',
  org: { preset: 'constellation', timezone: 'Europe/Belgrade', locale: 'sr-Latn' },
};
const EN: Words = {
  first: ['Anna', 'Emma', 'Olivia', 'Sophie', 'Grace', 'Chloe', 'Lucy', 'Mia', 'Ella', 'Isla', 'Ruby', 'Amelia', 'Jack', 'Oliver', 'Harry', 'Leo', 'Noah', 'Oscar', 'George', 'Liam', 'Sam', 'Aisha'],
  last: ['Example', 'Smith', 'Jones', 'Taylor', 'Brown', 'Wilson', 'Evans', 'Walker', 'Wright', 'Hughes', 'Patel', 'Murphy', 'Kelly', 'Green', 'Hall', 'Wood'],
  city: [['London', 'United Kingdom'], ['London', 'United Kingdom'], ['Bristol', 'United Kingdom'], ['Manchester', 'United Kingdom'], ['Brighton', 'United Kingdom'], ['Dublin', 'Ireland'], ['Leeds', 'United Kingdom'], ['Oxford', 'United Kingdom']],
  topics: ['Leading a team', 'Public speaking', 'Back pain', 'Breathing practice', 'Career change', 'Confidence', 'Time management', 'Mobility'],
  past: [['Weekend retreat', 'London', 'milan', 'Riverside Studio'], ['Evening circle', 'Bristol', 'lea', 'Harbour Hall'], ['Weekend retreat', 'Manchester', 'milan', 'Mill Street Rooms'],
    ['Weekend retreat', 'Brighton', 'lea', 'Seafront Loft'], ['Weekend retreat', 'London', 'milan', 'Riverside Studio'], ['Weekend retreat', 'Bristol', 'lea', 'Harbour Hall']],
  excelTitle: 'Weekend retreat', excelCities: ['London', 'London', 'Bristol', 'Manchester', 'Brighton'],
  people: { 'ana@example.com': ['Anna', 'Example'], 'iva@example.com': ['Ivy', 'Example'], 'milan@example.com': ['Mark', 'Lead'] }, staff: ['Mark Lead', 'Leah Coach', 'Sonia Desk'],
  userCity: ['London', 'United Kingdom'], opening: 'Opening balance from Excel',
  live: { title: 'Saturday training day', city: 'London', venue: 'Riverside Studio', address: '12 Example Street', note: 'Bring comfortable clothes. Lunch break at 13:00.' },
  daily: { title: 'Open practice', note: 'For trying the app: open all day.' },
  later: [['Evening circle', 'Bristol', 6, '18:00', '22:00'], ['Weekend retreat', 'Brighton', 10, '09:00', '20:00'], ['Weekend retreat', 'Manchester', 24, '09:00', '20:00']], laterVenue: 'Community Hall',
  org: { preset: 'generic', timezone: 'Europe/London', locale: 'en', name: 'Riverside Studio', color: '#1d4ed8', tagline: 'Your classes, your hours, your points.' },
};

const FIRST = ['Ana', 'Jelena', 'Marija', 'Ivana', 'Milica', 'Petra', 'Maja', 'Sanja', 'Tea', 'Nina', 'Vesna', 'Dragana', 'Luka', 'Marko', 'Ivan', 'Stefan', 'Nikola', 'Goran', 'Dušan', 'Filip', 'Žana', 'Đurđa'];
const LAST = ['Primer', 'Kovač', 'Horvat', 'Novak', 'Jović', 'Petrović', 'Babić', 'Šarić', 'Đukić', 'Ćosić', 'Zupan', 'Krajnc', 'Ilić', 'Vuković', 'Živković', 'Marić'];
const CITY: [string, string][] = [['Beograd', 'Srbija'], ['Beograd', 'Srbija'], ['Novi Sad', 'Srbija'], ['Zagreb', 'Hrvatska'], ['Zagreb', 'Hrvatska'], ['Split', 'Hrvatska'], ['Ljubljana', 'Slovenija'], ['Maribor', 'Slovenija']];
const TOPICS = ['Odnos sa majkom', 'Posao i novac', 'Partnerski odnos', 'Strah od promene', 'Odnos sa ocem', 'Porodična tajna', 'Zdravlje i snaga', 'Mesto u porodici'];
/** Past workshops the app itself recorded; older history comes from the Excel file. */
const PAST: Words['past'] = [
  ['Vikend radionica', 'Beograd', 'milan', 'Studio Primer'], ['Večernji krug', 'Zagreb', 'lea', 'Sala Primer'], ['Vikend radionica', 'Novi Sad', 'milan', 'Kulturni centar Primer'],
  ['Vikend radionica', 'Ljubljana', 'lea', 'Dvorana Primer'], ['Vikend radionica', 'Beograd', 'milan', 'Studio Primer'], ['Vikend radionica', 'Zagreb', 'lea', 'Sala Primer'],
];

Object.assign(SR, { first: FIRST, last: LAST, city: CITY, topics: TOPICS, past: PAST });
export const FLAVORS: Record<Flavor, Words> = { sr: SR, en: EN };

const sinceSaturday = (today: string) => (new Date(`${today}T00:00:00Z`).getUTCDay() + 1) % 7;

export function demoWorkbook(today: string, flavor: Flavor = 'sr'): Promise<Buffer> {
  const W = FLAVORS[flavor];
  let seed = 7;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const pick = <T>(a: readonly T[]): T => a[Math.floor(rnd() * a.length)];
  const people: Cell[][] = [], visits: Cell[][] = [], works: Cell[][] = [];
  const ddmm = (d: string) => `${d.slice(8)}.${d.slice(5, 7)}.${d.slice(0, 4)}`;
  const hhmm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
  const toSaturday = sinceSaturday(today);
  for (let i = 0; i < 140; i++) {
    const f = pick(W.first), l = pick(W.last), [city, country] = pick(W.city), email = `demo${i + 1}@example.com`;
    let total = 0, n = 0;
    // The Excel history ends where the app's own records begin, six weeks ago.
    for (let w = 7; w <= 20; w++) if (rnd() < 0.2 + (i % 5) * 0.07) {
      const a = 8 * 60 + 30 + Math.floor(rnd() * 60), b = a + 90 + Math.floor(rnd() * 600), pts = pointsFor((b - a) * MIN, DEFAULT_SCALE);
      visits.push([email, ddmm(addDays(today, -7 * w - toSaturday)), W.excelTitle, pick(W.excelCities), hhmm(a), hhmm(b), pts]);
      total += pts; n++;
    }
    const older = rnd() < 0.4 ? Math.floor(rnd() * 12) * 100 : 0;
    people.push([f, l, email, fakePhone(i), city, country, pick(['Instagram', 'Instagram', 'Preporuka', 'Preporuka', 'Preporuka', 'Facebook/Web', 'Drugo']), total + older, n + Math.floor(older / 300), 'DA', rnd() < 0.5 ? 'DA' : 'NE', null]);
    if (rnd() < 0.3) works.push([email, 1, 'Završeno', ddmm(addDays(today, -60 - Math.floor(rnd() * 200)))]);
    if (rnd() < 0.15) works.push([email, works.some((k) => k[0] === email) ? 2 : 1, 'Na čekanju', null]);
  }
  return toXlsx([{ name: SHEETS.people.name, columns: SHEETS.people.columns, rows: people }, { name: SHEETS.visits.name, columns: SHEETS.visits.columns, rows: visits }, { name: SHEETS.works.name, columns: SHEETS.works.columns, rows: works }]);
}

export async function seedDemo(c: Ctx & { cfg: Config }, round = '1', flavor: Flavor = 'sr') {
  const W = FLAVORS[flavor];
  if (c.cfg.production) throw new Error('Demo data is never written to a production server.');
  if (c.db.get('SELECT 1 FROM persons') || c.db.get('SELECT 1 FROM accounts')) throw new Error('The database is not empty. The demo only runs on an empty database.');
  saveSetting(c, 'demo', round);
  // Wording, time zone and language of the story (Serbian workshops, or a generic English studio).
  saveOrgSettings(c, W.org);
  const NOW = c.now(), today = localDate(NOW), s = demoSecrets(c.cfg.dataKey);
  let at = NOW, seed = 11;
  const clock: Ctx = { ...c, now: () => at };
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const shuffle = <T>(a: T[]) => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
  const topic = () => c.vault.seal('works.topic', W.topics[Math.floor(rnd() * W.topics.length)]);
  const nextOrdinal = (pid: string) => (c.db.get(`SELECT COALESCE(MAX(ordinal), 0) n FROM works WHERE person_id = ? AND status IN ('planned','done')`, pid)!.n as number) + 1;
  const work = (pid: string, workshopId: string, status: 'planned' | 'done', date: number | null) => {
    const waiting = c.db.get(`SELECT id FROM works WHERE person_id = ? AND status = 'waiting'`, pid);
    if (waiting) c.db.update('works', waiting.id, { status, workshop_id: workshopId, date, topic_enc: topic(), updated_at: NOW });
    else c.db.insert('works', { id: randomUUID(), person_id: pid, ordinal: nextOrdinal(pid), status, workshop_id: workshopId, date, topic_enc: topic(), created_at: NOW, updated_at: NOW });
  };

  const plan = await planImport(c, 'primer-evidencija.xlsx', await demoWorkbook(today, flavor));
  if (plan.problems.length) throw new Error(JSON.stringify(plan.problems.slice(0, 3)));
  commitImport(c, plan, 'system');
  for (const p of c.db.all('SELECT id FROM persons')) c.db.run('UPDATE persons SET created_at = ? WHERE id = ?', NOW - Math.floor(rnd() ** 1.6 * 330) * DAY, p.id);
  const imported = c.db.all<{ id: string }>(`SELECT id FROM persons WHERE created_via = 'import' ORDER BY member_no`).map((p) => p.id);

  const lic = (name: string, email: string, kind: string) => { const id = randomUUID(); c.db.insert('licenses', { id, email, name, kind, granted_at: NOW - 200 * DAY }); return id; };
  const milan = lic(W.staff[0], 'milan@example.com', 'facilitator'), lea = lic(W.staff[1], 'lea@example.com', 'facilitator');
  lic(W.staff[2], 'sonja@example.com', 'organizer');

  const ids: Record<string, string> = {};
  for (const [i, u] of DEMO_USERS.entries()) {
    ids[u.email] = createPerson(c, {
      firstName: W.people[u.email][0], lastName: W.people[u.email][1], email: u.email, phone: fakePhone(90 + i), city: W.userCity[0], country: W.userCity[1], source: 'Preporuka', via: 'register',
      gdpr: { at: NOW - 120 * DAY, version: GDPR_VERSION, method: 'digital' }, waiver: { at: NOW - 120 * DAY, version: WAIVER_VERSION, method: 'digital', name: W.people[u.email].join(' ') },
    });
    c.db.run('UPDATE persons SET created_at = ? WHERE id = ?', NOW - 120 * DAY, ids[u.email]);
    c.db.insert('accounts', { id: randomUUID(), person_id: ids[u.email], email: u.email, password_hash: await hashPassword(s.password(u.email)), created_at: NOW - 120 * DAY });
  }
  // The administrator signs in with a password only; two-step sign-in can be switched on in "Moj nalog".
  c.db.insert('accounts', { id: randomUUID(), person_id: null, email: DEMO_ADMIN, password_hash: await hashPassword(s.password(DEMO_ADMIN)), role: 'admin', created_at: NOW });
  const ana = ids['ana@example.com'], iva = ids['iva@example.com'];
  c.db.insert('adjustments', { id: randomUUID(), person_id: ana, amount: 940, visits: 4, reason: W.opening, created_at: NOW - 120 * DAY });
  c.db.insert('adjustments', { id: randomUUID(), person_id: iva, amount: 360, visits: 2, reason: W.opening, created_at: NOW - 120 * DAY });

  // Six past weekends recorded by the app: real arrivals and departures, points, and personal works done.
  const sat = sinceSaturday(today);
  for (const [i, [title, city, who, venue]] of W.past.entries()) {
    const day = addDays(today, -sat - 7 * (i + 1)), lead = who === 'milan' ? milan : lea;
    const startsAt = zonedToUtc(day, '10:00');
    const wid = await createWorkshop(c, { title, city, venue, address: '', note: '', startsAt, endsAt: zonedToUtc(day, '20:00'), constellatorId: lead, staff: [], code: s.code(`past|${day}`) }, lead);
    const w = getWorkshop(c, wid)!;
    const crowd = shuffle([...imported]).slice(0, 14 + Math.floor(rnd() * 18));
    if (i === 0 || i === 1 || i === 3) crowd.push(ana);
    if (i === 2) crowd.push(iva);
    for (const pid of crowd) {
      at = startsAt - 25 * MIN + Math.floor(rnd() * 50) * MIN;
      checkIn(clock, w, pid, at, rnd() < 0.8 ? 'code' : 'organizer', null, []);
      at = startsAt + (2 + Math.floor(rnd() * 8)) * HOUR + Math.floor(rnd() * 59) * MIN;
      checkOut(clock, w, pid, at, 'code', null, []);
    }
    for (const pid of crowd.filter((p) => p !== ana && p !== iva).slice(0, 2 + (i % 2))) work(pid, wid, 'done', startsAt);
    if (i === 3) work(ana, wid, 'done', startsAt);
  }

  // Demo workshops stay open all day, so the client can test at any hour. Real workshops are limited to 20 hours.
  const stretch = (id: string, from: number, to: number) => c.db.run('UPDATE workshops SET starts_at = ?, ends_at = ? WHERE id = ?', from, to, id);
  const endOf = (day: string) => zonedToUtc(day, '23:59');

  // Today: a workshop in progress, people in the room, two arrivals waiting for the organizer.
  // Started three hours ago, but never before today's midnight, so its visits count for today.
  const start = Math.max(NOW - 3 * HOUR, zonedToUtc(today, '00:00'));
  const live = await createWorkshop(c, { ...W.live, startsAt: start, endsAt: start + 12 * HOUR, constellatorId: milan, staff: [], code: s.code('danas') }, milan);
  // Open until midnight, and at least 12 hours, so a late-evening deploy still leaves a whole session to try.
  stretch(live, start, Math.max(endOf(today), NOW + 12 * HOUR));
  const w = getWorkshop(c, live)!;
  const room = imported.slice(0, 23);
  for (const [i, pid] of room.entries()) {
    // Arrivals spread from 20 minutes before the start until a few minutes ago: never in the future.
    const first = start - 20 * MIN, last = Math.max(first, NOW - 5 * MIN);
    at = Math.round(first + ((last - first) * i) / (room.length - 1));
    const arrived = at;
    checkIn(clock, w, pid, at, i % 4 ? 'code' : 'organizer', null, i === 5 ? ['offline'] : i === 9 ? ['clock_changed'] : []);
    if (i < 4) { at = Math.max(NOW - (30 - i * 7) * MIN, arrived + 10 * MIN); if (at <= NOW) checkOut(clock, w, pid, at, 'code', null, []); }
  }
  work(ana, live, 'planned', null);
  work(room[6], live, 'planned', null);
  work(room[11], live, 'done', start);
  work(imported[40], live, 'planned', null);

  // A workshop on every day of the test, so there is always one to check in to.
  for (let d = 1; d <= DEMO_DAYS; d++) {
    const day = addDays(today, d);
    const wid = await createWorkshop(c, { title: W.daily.title, city: W.live.city, venue: W.live.venue, address: W.live.address, note: W.daily.note, startsAt: zonedToUtc(day, '07:00'), endsAt: zonedToUtc(day, '23:00'), constellatorId: milan, staff: [], code: s.code(day) }, milan);
    stretch(wid, zonedToUtc(day, '00:00'), endOf(day));
    if (d === 1) work(iva, wid, 'planned', null);
  }
  for (const [title, city, plus, from, to] of W.later) {
    const day = addDays(today, plus);
    const wid = await createWorkshop(c, { title, city, venue: W.laterVenue, address: '', note: '', startsAt: zonedToUtc(day, from), endsAt: zonedToUtc(day, to), constellatorId: lea, staff: [], code: s.code(`${city}|${day}`) }, lea);
    for (const pid of imported.slice(60 + plus, 62 + plus)) work(pid, wid, 'planned', null);
  }
  if (flavor === 'en') {
    const program = (name: string, color: string, description: string) => { const id = randomUUID(); c.db.insert('programs', { id, name, color, description, created_at: NOW - 60 * DAY }); return id; };
    const yoga = program('Morning yoga', '#15803d', 'Tuesday and Thursday mornings, before work.');
    const leaders = program('Leadership course', '#b45309', 'A six-week course for team leads.');
    await createSeries(c, { weekdays: [1, 3], start: '07:00', end: '08:00', from: addDays(today, 1), until: addDays(today, 28) },
      { title: 'Morning yoga', city: 'London', venue: 'Riverside Studio', address: '12 Example Street', note: 'Mats provided.', constellatorId: lea, staff: [], programId: yoga, rotate: false, exit: false }, lea);
    c.db.run('UPDATE workshops SET program_id = ? WHERE id = ?', leaders, live);
  }
  at = NOW;
  // A certificate of hours to open from Ana's profile.
  const first = c.db.get<{ d: string | null }>(`SELECT MIN(day) d FROM attendance WHERE person_id = ? AND review = 'ok' AND check_out IS NOT NULL`, ana)?.d;
  if (first) issueCertificate(c, 'demo', { personId: ana, programId: null, from: first, to: today });
}

/** What the client gets: addresses, logins, codes and steps. Contains passwords, so it is sent privately. */
export function demoFile(cfg: Config, today: string, flavor: Flavor = 'sr'): string {
  if (flavor === 'en') return demoFileEn(cfg, today);
  const s = demoSecrets(cfg.dataKey);
  const [ana, iva, milan] = DEMO_USERS;
  const login = (u: { email: string }) => `Email: ${u.email}\n   Lozinka: ${s.password(u.email)}`;
  const days = Array.from({ length: DEMO_DAYS }, (_, i) => addDays(today, i + 1));
  const dm = (d: string) => `${d.slice(8)}.${d.slice(5, 7)}.${d.slice(0, 4)}.`;
  const sp = (k: string) => `${k.slice(0, 3)} ${k.slice(3)}`;
  return `${cfg.brand.toUpperCase()}: PROBNA VERZIJA
Svi ljudi, brojevi telefona i dolasci su izmišljeni. Ne unosite podatke pravih ljudi i ne uvozite prave tabele.

ADRESE
   Aplikacija (telefon): ${cfg.origin}
   Administracija (računar): ${cfg.origin}/admin

NALOZI (lozinke su od 6 cifara samo u probi)
1. ${ana.first} ${ana.last}: ${ana.role.toLowerCase()}
   ${login(ana)}
2. ${iva.first} ${iva.last}: ${iva.role.toLowerCase()}
   ${login(iva)}
3. ${milan.first} ${milan.last}: ${milan.role.toLowerCase()}
   ${login(milan)}
4. Administrator
   Email: ${DEMO_ADMIN}
   Lozinka: ${s.password(DEMO_ADMIN)}

ŠIFRE RADIONICA (aplikacija ih sama pravi; svaki dan ima svoju)
   Najlakše: prijavite se kao Milan na drugom telefonu ili računaru, Organizatorski Mod, Uživo, „Prikaži“. Tu su šifra i QR kod.
   ${dm(today)}  ${sp(s.code('danas'))}   (radionica u toku, otvorena najmanje 12 sati od postavljanja probe)
${days.map((d) => `   ${dm(d)}  ${sp(s.code(d))}`).join('\n')}
   Probne radionice traju ceo dan, od 00:00 do 23:59, pa možete da probate u bilo koje doba.

INSTALACIJA NA TELEFON
   iPhone: otvorite adresu u Safariju, dugme Podeli, pa „Dodaj na početni ekran“.
   Android: otvorite adresu u Chrome pregledaču, meni sa tri tačke, pa „Instaliraj aplikaciju“.

A. UČESNIK (Ana ili Iva)
   1. Prijavite se. Otvorite Prijava.
   2. Šifrom: „Prijavi dolazak“, pa unesite šifru za današnji dan. Pogrešnu šifru aplikacija odbija.
   3. QR kodom: dugme „QR“, dozvolite kameru i usmerite je na QR kod koji pokazuje Milan.
      Može i kamerom telefona, bez aplikacije: otvara se aplikacija i dolazak se upisuje sam (uz internet).
   4. Posle 5 minuta možete da prijavite odlazak istom šifrom ili QR kodom. Bodovi idu tek posle navršenog sata.
   5. Profil: bodovi, nivo, istorijat dolazaka i Lični rad koji je dodelio administrator.
   Jedan nalog se na istu radionicu prijavljuje jednom. Sutra važi nova šifra.

B. ORGANIZATOR (Milan)
   1. Profil, pa „Prebaci u Organizatorski Mod“, pa Milanova lozinka.
   2. Uživo: šifra i QR kod, „Prikaži“ preko celog ekrana (ili odštampaj), ko je u sali, potvrde, ručna odjava.
   3. Uživo, Lični radovi: kad je Ana prijavljena, dodirnite „Urađen“. „Nije urađen“ vraća rad administratoru.
   4. Vrata: potražite „Iva“ ili unesite broj člana; probajte „Novi gost bez aplikacije“.
   5. Radionice, pa „Objavi radionicu“: šifra i QR kod se prave sami i radionica se odmah vidi učesnicima.
   6. Radionice, „Šifra i QR“: napravite novu šifru ili uključite posebnu šifru za odlazak.
   7. Novo: „Šifra koja se menja svakih 30 sekundi“. Šifra i QR kod se menjaju na ekranu, a fotografija QR koda važi samo oko minut.
      Radi i bez interneta: telefon zapamti šifru i vreme, a server ih proveri kad se zapis pošalje.

C. BEZ INTERNETA
   1. Otvorite aplikaciju uz internet i prijavite se. Zatim uključite režim rada u avionu.
   2. Prijavite dolazak šifrom ili QR kodom iz aplikacije. Vidi se „Čeka slanje“.
   3. Isključite režim rada u avionu i otvorite aplikaciju: zapis se šalje sam.

D. ADMINISTRACIJA (na računaru, samo email i lozinka)
   1. Pregled: brojke, dolasci po nedeljama, predstojeće radionice.
   2. Lični radovi: „Dodeli Lični rad“, izaberite učesnika i radionicu. Organizator ga odmah vidi.
   3. Učesnici: pretraga, profil, korekcija bodova, dodela Ličnog rada, izvoz u Excel.
   4. Radionice: prošle radionice sa svim dolascima i bodovima.
   5. Pravila: skala bodova i nivoi. Licence: ukinite pa vratite licencu Milanu.
   6. Uvoz iz Excela: preuzmite šablon i učitajte ga (izmišljeni podaci).
   7. Moj nalog: ovde se kasnije uključuje kod iz aplikacije na telefonu (dvostepena prijava).

U PROBI NIJE UKLJUČENO
   Otvaranje novih naloga i zaboravljena lozinka (email nije podešen), Google i Apple prijava, push obaveštenja.

PRIMEDBE
   Napišite: koji nalog, koji ekran, šta ste očekivali i šta se desilo, i model telefona.
`;
}

/** The English demo's accounts, codes and a short tour. */
function demoFileEn(cfg: Config, today: string): string {
  const s = demoSecrets(cfg.dataKey), P = FLAVORS.en.people;
  const who = (email: string, what: string) => `${P[email][0]} ${P[email][1]}: ${what}\n   Email: ${email}\n   Password: ${s.password(email)}`;
  const days = Array.from({ length: DEMO_DAYS }, (_, i) => addDays(today, i + 1));
  const sp = (k: string) => `${k.slice(0, 3)} ${k.slice(3)}`;
  return `${cfg.brand.toUpperCase()}: DEMO
Every person, phone number and visit here is invented. Do not enter real people's data.

ADDRESSES
   App (phone): ${cfg.origin}
   Admin panel (computer): ${cfg.origin}/admin

ACCOUNTS (six-digit passwords exist only in the demo)
1. ${who('ana@example.com', "participant with an assignment at today's session")}
2. ${who('iva@example.com', 'participant with an assignment tomorrow')}
3. ${who('milan@example.com', 'facilitator and organizer')}
4. Administrator
   Email: ${DEMO_ADMIN}
   Password: ${s.password(DEMO_ADMIN)}

SESSION CODES (made by the app; one per day)
   Easiest: sign in as ${P['milan@example.com'][0]} on a second device, switch to organizer mode, Live, Show.
   ${today}  ${sp(s.code('danas'))}   (the session in progress)
${days.map((d) => `   ${d}  ${sp(s.code(d))}`).join('\n')}

A SHORT TOUR
   Participant: sign in, Check in, type today's code (or scan the QR code). After 5 minutes you can check out. Points count from the first full hour.
   Organizer: Profile, Switch to organizer mode. Live shows the code, who is in the room, and Check out everyone. Door finds people by name or member number.
   Offline: open the app online, switch on flight mode, check in (it says it is waiting to send), switch flight mode off.
   Admin: Overview, Participants, Sessions, Programs, Rules, Excel import, Organization (colour, logo, legal texts, fields).
`;
}
