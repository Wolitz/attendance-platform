// The interface language on this device: the person's own choice, else the organization's default,
// else the browser's language. Changing it reloads the page, so nothing is left half-translated.
import { isLocale, type Locale, pickLocale, type T, type Terms, translator } from '../../shared/i18n/index.ts';

const CHOSEN = 'lang', ORG = 'org-lang';
// The service worker shares this code but has no localStorage or document.
const ls: Pick<Storage, 'getItem' | 'setItem'> = typeof localStorage === 'undefined' ? { getItem: () => null, setItem: () => {} } : localStorage;
type OrgLang = { locale: Locale; preset: string; terms: Terms };
const read = (): OrgLang | null => { try { const v = JSON.parse(ls.getItem(ORG) ?? 'null'); return v && isLocale(v.locale) ? v : null; } catch { return null; } };
export const chosenLocale = (): Locale | null => { const v = ls.getItem(CHOSEN); return isLocale(v) ? v : null; };

const org = read();
let current: T = translator(chosenLocale() ?? org?.locale ?? pickLocale(typeof navigator === 'undefined' ? [] : navigator.languages, 'en'), org?.preset, org?.terms);
if (typeof document !== 'undefined') document.documentElement.lang = current.locale;

/** Translates English source text into this device's language. */
export const t = ((key: string, params?: Record<string, string | number> | (string | number)[]) => current(key, params as never)) as T;
Object.defineProperty(t, 'locale', { get: () => current.locale });
/** The same function under the name used in screens, where `t` often means the current time. */
export const tr = t;

/** The person picks a language for this device. */
export function chooseLocale(l: Locale) { ls.setItem(CHOSEN, l); location.reload(); }

/** The organization's language and terms arrived from the server. Reloads once if the screen is in the wrong language. */
export function learnOrgLanguage(next: OrgLang) {
  const before = ls.getItem(ORG), now = JSON.stringify(next);
  if (before === now) return;
  ls.setItem(ORG, now);
  // Reload only if what is on screen differs from what should be (compare effective values, defaults included).
  const want = chosenLocale() ?? next.locale;
  const stale = want !== current.locale || JSON.stringify(next.terms ?? {}) !== JSON.stringify(org?.terms ?? {}) || (next.preset ?? 'generic') !== (org?.preset ?? 'generic');
  if (stale && typeof location !== 'undefined') location.reload();
}
