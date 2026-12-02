// All instants are UTC milliseconds. Wall-clock times typed by people are
// always interpreted in the organisation's time zone, whatever the phone says.
/** The zone of the organization in use. The server answers per request; the phone answers from its snapshot. */
export const DEFAULT_ZONE = 'Europe/Belgrade';
let zoneOf: () => string = () => DEFAULT_ZONE;
let localeOf: () => string = () => 'sr-Latn-RS';
export const setZoneProvider = (f: () => string) => { zoneOf = f; };
export const setLocaleProvider = (f: () => string) => { localeOf = f; };
export const zone = () => zoneOf();
export const displayLocale = () => localeOf();
export const isZone = (z: string) => { try { new Intl.DateTimeFormat('en', { timeZone: z }); return true; } catch { return false; } };
const cache = new Map<string, Intl.DateTimeFormat>();
/** A cached formatter in the current zone (and the display locale unless one is given). */
export function formatter(o: Intl.DateTimeFormatOptions, locale = localeOf()): Intl.DateTimeFormat {
  const z = zoneOf(), k = z + '|' + locale + '|' + JSON.stringify(o);
  let f = cache.get(k);
  if (!f) { f = new Intl.DateTimeFormat(locale, { timeZone: z, ...o }); cache.set(k, f); }
  return f;
}
export const MIN = 60_000;
export const HOUR = 60 * MIN;
export const DAY = 24 * HOUR;

const PARTS: Intl.DateTimeFormatOptions = { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' };

function wall(ms: number) {
  const p: Record<string, number> = {};
  for (const { type, value } of formatter(PARTS, 'en-CA').formatToParts(ms)) if (type !== 'literal') p[type] = Number(value);
  return p as { year: number; month: number; day: number; hour: number; minute: number; second: number };
}

/** Offset of TZ from UTC at an instant, in ms. */
function tzOffset(ms: number): number {
  const w = wall(ms);
  return Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute, w.second) - Math.floor(ms / 1000) * 1000;
}

const p2 = (n: number) => String(n).padStart(2, '0');

/** "YYYY-MM-DD" in the organisation's time zone. */
export function localDate(ms: number): string {
  const w = wall(ms);
  return `${w.year}-${p2(w.month)}-${p2(w.day)}`;
}

/** "HH:mm" in the organisation's time zone. */
export function localTime(ms: number): string {
  const w = wall(ms);
  return `${p2(w.hour)}:${p2(w.minute)}`;
}

/** Wall-clock date + time in TZ to UTC ms. Handles DST by iterating once. */
export function zonedToUtc(date: string, time: string): number {
  const [y, m, d] = date.split('-').map(Number);
  const [hh, mm] = time.split(':').map(Number);
  const guess = Date.UTC(y, m - 1, d, hh, mm);
  const first = guess - tzOffset(guess);
  return guess - tzOffset(first);
}

export const isDate = (s: string) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return false;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3];
};
export const isTime = (s: string) => /^([01]\d|2[0-3]):[0-5]\d$/.test(s);

export function addDays(date: string, n: number): string {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

/**
 * Turns a typed departure time into an instant on the same day as check-in,
 * or the next day when the typed time is earlier than check-in (past midnight).
 */
export function departureInstant(checkInMs: number, time: string): number {
  const date = localDate(checkInMs);
  // Arrivals carry seconds; a departure typed as the same minute is not "tomorrow".
  if (time === localTime(checkInMs)) return checkInMs;
  const same = zonedToUtc(date, time);
  return same > checkInMs ? same : zonedToUtc(addDays(date, 1), time);
}

export function formatDuration(ms: number): string {
  const total = Math.max(0, Math.floor(ms / MIN));
  const h = Math.floor(total / 60);
  const m = total % 60;
  if (h === 0) return `${m} min`;
  return m === 0 ? `${h}h` : `${h}h ${p2(m)}min`;
}

export const formatDay = (ms: number) => formatter({ weekday: 'long', day: 'numeric', month: 'long' }).format(ms);
export const formatDate = (ms: number) => formatter({ day: '2-digit', month: '2-digit', year: 'numeric' }).format(ms).replace(/\s/g, '');
/** Day and month only, as short as the language writes it (14.11. or 14/11). */
export const formatDayMonth = (ms: number) => formatter({ day: '2-digit', month: '2-digit' }).format(ms).replace(/\s/g, '');
