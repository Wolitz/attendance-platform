// Organization settings: name, time zone, language, accent colour, terminology.
// Kept in the organization's own database; cached per organization because every date calculation needs the zone.
import type { Ctx } from '../ctx.ts';
import { audit, bad } from '../ctx.ts';
import { DEFAULT_ZONE, isZone } from '../../shared/time.ts';
import { LOCALES, type Locale } from '../../shared/i18n/index.ts';
import type { OrgPublic, OrgSettings } from '../../shared/types.ts';
import { DEFAULT_ACCENT, isHex, readableWithWhite } from '../../shared/color.ts';
import { createHash } from 'node:crypto';

// Keyed by the database, so tests that build many apps never share a cached value.
const cache = new WeakMap<object, OrgSettings>();

export function orgSettings(c: Ctx): OrgSettings {
  const hit = cache.get(c.db);
  if (hit) return hit;
  const r = c.db.get('SELECT value FROM settings WHERE key = ?', 'org');
  const saved = r ? (JSON.parse(r.value) as Partial<OrgSettings>) : {};
  const s: OrgSettings = {
    name: saved.name || c.org.name || c.cfg.brand,
    timezone: saved.timezone && isZone(saved.timezone) ? saved.timezone : c.cfg.timezone ?? DEFAULT_ZONE,
    locale: saved.locale && (LOCALES as readonly string[]).includes(saved.locale) ? saved.locale : c.cfg.locale,
    color: saved.color && isHex(saved.color) ? saved.color : DEFAULT_ACCENT,
    tagline: saved.tagline ?? '',
    // "krug" is the old name of the constellation preset.
    preset: saved.preset === 'krug' ? 'constellation' : (saved.preset ?? 'generic'),
    terms: saved.terms ?? {},
  };
  cache.set(c.db, s);
  return s;
}

export function saveOrgSettings(c: Ctx, patch: Partial<OrgSettings>, by = 'system') {
  if (patch.timezone !== undefined && !isZone(patch.timezone)) throw bad('Unknown time zone.', 'bad_zone');
  if (patch.locale !== undefined && !(LOCALES as readonly string[]).includes(patch.locale)) throw bad('Unknown language.', 'bad_locale');
  if (patch.color !== undefined && !isHex(patch.color)) throw bad('Colour must look like #5a2160.', 'bad_color');
  if (patch.color !== undefined && !readableWithWhite(patch.color)) throw bad('Choose a darker colour: white text must stay readable on it.', 'low_contrast');
  if (patch.tagline !== undefined && patch.tagline.length > 120) throw bad('The line under the name can have at most 120 characters.', 'bad_tagline');
  if (patch.name !== undefined && !patch.name.trim()) throw bad('The name cannot be empty.', 'bad_name');
  const before = orgSettings(c);
  const next: OrgSettings = { ...before, ...patch, name: (patch.name ?? before.name).trim().slice(0, 80) };
  c.db.run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', 'org', JSON.stringify(next));
  cache.set(c.db, next);
  audit(c, by, 'org.settings', null, { keys: Object.keys(patch) });
  return next;
}
export type { Locale };
export const orgPublic = (c: Ctx): OrgPublic => {
  const s = orgSettings(c);
  return { name: s.name, timezone: s.timezone, locale: s.locale, color: s.color, preset: s.preset, terms: s.terms, tagline: s.tagline, logo: logoOf(c)?.hash ?? null };
};

// ───────────── logo: a small raster image kept in the organization's database ─────────────
export type Logo = { mime: string; data: string; hash: string };
const logos = new WeakMap<object, Logo | null>();
export function logoOf(c: Ctx): Logo | null {
  if (logos.has(c.db)) return logos.get(c.db)!;
  const r = c.db.get('SELECT value FROM settings WHERE key = ?', 'logo');
  const l = r ? (JSON.parse(r.value) as Logo) : null;
  logos.set(c.db, l);
  return l;
}
/** PNG, JPEG or WebP by their first bytes (never by file name), at most 256 KB. SVG is refused: it can carry scripts. */
export function sniffImage(b: Buffer): string | null {
  if (b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length >= 12 && b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  return null;
}
export function saveLogo(c: Ctx, b: Buffer | null, by: string) {
  if (b === null) { c.db.run('DELETE FROM settings WHERE key = ?', 'logo'); logos.set(c.db, null); audit(c, by, 'org.logo', null, { removed: true }); return null; }
  if (b.length > 256 * 1024) throw bad('The logo can be at most 256 KB.', 'too_large');
  const mime = sniffImage(b);
  if (!mime) throw bad('The logo must be a PNG, JPEG or WebP image.', 'bad_image');
  const l: Logo = { mime, data: b.toString('base64'), hash: createHash('sha256').update(b).digest('hex').slice(0, 12) };
  c.db.run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', 'logo', JSON.stringify(l));
  logos.set(c.db, l);
  audit(c, by, 'org.logo', null, { bytes: b.length, mime });
  return l.hash;
}
