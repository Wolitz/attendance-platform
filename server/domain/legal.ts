// The organization's own legal texts: privacy consent and the participant statement.
// Until an administrator writes their own, translated defaults are shown (drafts: have a lawyer approve them).
// Every saved change gets a new version; consents store the version they were given for, so a changed
// statement is signed again, and a changed privacy notice is accepted again on the next visit.
import { createHash } from 'node:crypto';
import { audit, bad, type Ctx } from '../ctx.ts';
import { tr } from '../i18n.ts';
import { localDate } from '../../shared/time.ts';
import { DEFAULT_LEGAL, type LegalDoc, type LegalKind, type LegalTexts } from '../../shared/legal.ts';

type Saved = Partial<Record<LegalKind, LegalDoc>>;
const saved = (c: Ctx): Saved => { const r = c.db.get('SELECT value FROM settings WHERE key = ?', 'legal'); return r ? JSON.parse(r.value) : {}; };

/** The texts in force, in the request's language when they are the defaults. */
export function legal(c: Ctx): LegalTexts {
  const s = saved(c);
  const pick = (k: LegalKind): LegalDoc => s[k] ?? { version: DEFAULT_LEGAL[k].version, title: tr(DEFAULT_LEGAL[k].title), items: DEFAULT_LEGAL[k].items.map((x) => tr(x)), enabled: DEFAULT_LEGAL[k].enabled };
  return { gdpr: pick('gdpr'), waiver: pick('waiver') };
}
export const legalVersion = (c: Ctx, k: LegalKind) => saved(c)[k]?.version ?? DEFAULT_LEGAL[k].version;

export function saveLegal(c: Ctx, k: LegalKind, doc: { title: string; items: string[]; enabled?: boolean }, by: string) {
  const items = doc.items.map((x) => x.trim()).filter(Boolean);
  if (!doc.title.trim() || items.length === 0) throw bad('Write a title and at least one paragraph.', 'bad_legal');
  if (items.length > 30 || items.some((x) => x.length > 1000)) throw bad('The text is too long.', 'bad_legal');
  const before = legal(c)[k];
  const same = before.title === doc.title.trim() && JSON.stringify(before.items) === JSON.stringify(items);
  const version = same ? before.version : `${localDate(c.now())}-${createHash('sha256').update(JSON.stringify([doc.title, items])).digest('hex').slice(0, 6)}`;
  const next: LegalDoc = { version, title: doc.title.trim(), items, enabled: k === 'gdpr' ? true : doc.enabled ?? true };
  const all = { ...saved(c), [k]: next };
  c.db.run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', 'legal', JSON.stringify(all));
  audit(c, by, 'legal.update', null, { kind: k, version, changed: !same });
  return next;
}
