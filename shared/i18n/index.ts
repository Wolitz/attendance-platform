// Languages. The English text in the code is the key ("gettext style"); other languages map it.
// Serbian Cyrillic is produced from the Serbian Latin catalog, so there is one Serbian text to maintain.
// Placeholders: {name}. Plurals: {count, plural, one {# point} few {# points} other {# points}} (CLDR categories).
import { SR } from './sr.ts';
import { PRESETS } from './presets.ts';

export const LOCALES = ['en', 'sr-Latn', 'sr-Cyrl'] as const;
export type Locale = (typeof LOCALES)[number];
/** The BCP 47 tag used for dates and numbers. */
export const INTL: Record<Locale, string> = { en: 'en-GB', 'sr-Latn': 'sr-Latn-RS', 'sr-Cyrl': 'sr-Cyrl-RS' };
export const LOCALE_NAMES: Record<Locale, string> = { en: 'English', 'sr-Latn': 'Srpski (latinica)', 'sr-Cyrl': 'Српски (ћирилица)' };
export const isLocale = (s: unknown): s is Locale => typeof s === 'string' && (LOCALES as readonly string[]).includes(s);

/** Picks a supported language from an Accept-Language header or a browser's language list. */
export function pickLocale(wanted: readonly string[] | string | undefined, fallback: Locale): Locale {
  const list = typeof wanted === 'string' ? wanted.split(',').map((x) => x.split(';')[0].trim()) : wanted ?? [];
  for (const w of list) {
    const l = w.toLowerCase();
    if (l.startsWith('sr')) return l.includes('cyrl') ? 'sr-Cyrl' : 'sr-Latn';
    if (l === 'hr' || l === 'bs' || l === 'cnr' || l.startsWith('hr-') || l.startsWith('bs-')) return 'sr-Latn';
    if (l.startsWith('en')) return 'en';
  }
  return fallback;
}

// ───────────── Serbian Latin → Cyrillic ─────────────
const PAIRS: Record<string, string> = { lj: 'љ', nj: 'њ', dž: 'џ', Lj: 'Љ', LJ: 'Љ', Nj: 'Њ', NJ: 'Њ', Dž: 'Џ', DŽ: 'Џ' };
const ONE: Record<string, string> = {
  a: 'а', b: 'б', v: 'в', g: 'г', d: 'д', đ: 'ђ', e: 'е', ž: 'ж', z: 'з', i: 'и', j: 'ј', k: 'к', l: 'л', m: 'м', n: 'н', o: 'о', p: 'п', r: 'р', s: 'с', t: 'т',
  ć: 'ћ', u: 'у', f: 'ф', h: 'х', c: 'ц', č: 'ч', š: 'ш',
};
for (const [k, v] of Object.entries({ ...ONE })) ONE[k.toUpperCase()] = v.toUpperCase();
/** Words kept in Latin script in Cyrillic text: brands, abbreviations, technical words. */
const KEEP = /^(QR|GDPR|PIN|PWA|SMS|URL|ID|iPhone|Android|Safari|Chrome|Google|Apple|Excel|Face|WhatsApp|Viber|email|e-mail|CSV|XLSX|TOTP|Wi-Fi|OK)$/i;
/** Inside a word, these pairs are two letters, not one (nadživeti, konjunktura, injekcija…). */
const SPLIT = /^(nad|pod|od|predž|izn)/i;

export function toCyrillic(text: string): string {
  // Outside braces and inside plural forms ({n, plural, few {# boda}}) the text is Serbian; placeholder names and ICU keywords are not.
  let out = '', buf = '', depth = 0;
  const flush = () => { out += depth === 0 || depth === 2 ? translit(buf) : buf; buf = ''; };
  for (const ch of text) {
    if (ch === '{') { flush(); out += ch; depth++; }
    else if (ch === '}') { flush(); out += ch; depth = Math.max(0, depth - 1); }
    else buf += ch;
  }
  flush();
  return out;
}
function translit(text: string): string {
  // Keep URLs, emails, codes with digits and keep-listed words untouched.
  return text.replace(/(https?:\/\/\S+|[\w.+-]+@[\w.-]+|[\p{L}\p{N}][\p{L}\p{N}'-]*)/gu, (tok) => {
    if (tok.includes('://') || tok.includes('@') || /\d/.test(tok) || KEEP.test(tok) || /^[A-Z]{2,}$/.test(tok)) return tok;
    let out = '';
    for (let i = 0; i < tok.length; i++) {
      const two = tok.slice(i, i + 2);
      if (PAIRS[two] && !(two.toLowerCase() === 'dž' && SPLIT.test(tok.slice(0, i + 1)))) { out += PAIRS[two]; i++; continue; }
      out += ONE[tok[i]] ?? tok[i];
    }
    return out;
  });
}

// ───────────── messages ─────────────
export type Params = Record<string, string | number>;
export type Terms = Record<string, string>;
const rules = new Map<string, Intl.PluralRules>();
const plural = (locale: Locale, n: number) => { let r = rules.get(locale); if (!r) { r = new Intl.PluralRules(INTL[locale]); rules.set(locale, r); } return r.select(n); };

/** Fills {name} placeholders and {n, plural, …} blocks. */
export function format(template: string, params: Params | (string | number)[] = {}, locale: Locale = 'en'): string {
  let out = '';
  for (let i = 0; i < template.length; i++) {
    if (template[i] !== '{') { out += template[i]; continue; }
    // Find the matching brace (plural blocks nest one level).
    let depth = 0, j = i;
    for (; j < template.length; j++) { if (template[j] === '{') depth++; else if (template[j] === '}' && --depth === 0) break; }
    const body = template.slice(i + 1, j);
    i = j;
    const m = /^\s*(\w+)\s*,\s*plural\s*,(.*)$/s.exec(body);
    if (!m) { const v = (params as Params)[body.trim()]; out += v === undefined ? `{${body}}` : String(v); continue; }
    const n = Number((params as Params)[m[1]] ?? 0);
    const forms: Record<string, string> = {};
    for (const f of m[2].matchAll(/(=\d+|zero|one|two|few|many|other)\s*\{([^}]*)\}/g)) forms[f[1]] = f[2];
    const pick = forms[`=${n}`] ?? forms[plural(locale, n)] ?? forms.other ?? '';
    out += pick.replace(/#/g, String(n));
  }
  return out;
}

export type T = ((key: string, params?: Params | (string | number)[]) => string) & { locale: Locale };
/**
 * A translator for one language, with the organization's terminology preset and overrides applied.
 * Overrides and presets are written in Latin script; Cyrillic is derived from them as well.
 */
export function translator(locale: Locale, preset = 'generic', overrides: Terms = {}): T {
  const lang = locale === 'en' ? 'en' : 'sr';
  const p = PRESETS[preset] ?? PRESETS.generic, own = overridesFor(overrides, lang);
  const base = (key: string): string => {
    if (own[key] !== undefined) return own[key];
    if (lang === 'en') return p.en?.(key) ?? key;
    const text = SR[key];
    return text === undefined ? key : p.sr ? p.sr(text) : text;
  };
  const cyr = locale === 'sr-Cyrl';
  const cache = new Map<string, string>();
  const t = ((key: string, params?: Params | (string | number)[]) => {
    let s = cache.get(key);
    if (s === undefined) {
      s = base(key);
      if (cyr) s = toCyrillic(s);
      cache.set(key, s);
    }
    return params || s.includes('{') ? format(s, params, locale) : s;
  }) as T;
  t.locale = locale;
  return t;
}
/** Overrides are stored as "en:<key>" or "sr:<key>". */
function overridesFor(o: Terms, lang: 'en' | 'sr'): Terms {
  const out: Terms = {};
  for (const [k, v] of Object.entries(o)) if (k.startsWith(`${lang}:`)) out[k.slice(lang.length + 1)] = v;
  return out;
}
export const PRESET_NAMES = Object.keys(PRESETS);
