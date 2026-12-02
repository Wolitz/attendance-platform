// Custom participant fields: an organization asks for what it needs (T-shirt size, dietary needs, membership type…).
// Definitions live in settings; answers are stored encrypted per person.
import { audit, bad, type Ctx } from '../ctx.ts';
import type { Row } from '../db.ts';
import { setting } from './people.ts';
import type { CustomField } from '../../shared/types.ts';

export const MAX_FIELDS = 10;
export const fields = (c: Ctx): CustomField[] => setting<CustomField[]>(c, 'fields', []);

export function saveFields(c: Ctx, list: CustomField[], by: string) {
  if (list.length > MAX_FIELDS) throw bad('At most {0} fields.', 'too_many', [MAX_FIELDS]);
  const ids = new Set<string>();
  for (const f of list) {
    if (!/^[a-z][a-z0-9_]{0,30}$/.test(f.id) || ids.has(f.id)) throw bad('Each field needs its own short key (letters, digits, underscore).', 'bad_field');
    ids.add(f.id);
    if (!f.label.trim()) throw bad('Each field needs a label.', 'bad_field');
    if (f.type === 'select' && (!f.options?.length || f.options.length > 20)) throw bad('A choice needs 1 to 20 options.', 'bad_field');
  }
  c.db.run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', 'fields', JSON.stringify(list));
  audit(c, by, 'fields.change', null, { count: list.length });
}

export const customOf = (c: Ctx, p: Row): Record<string, string | boolean> => {
  const raw = c.vault.open('persons.custom', p.custom_enc);
  return raw ? JSON.parse(raw) : {};
};

/** Checks answers against the definitions; `complete` also requires the required ones (sign-up). Unknown keys are dropped. */
export function cleanCustom(c: Ctx, input: Record<string, unknown>, before: Record<string, string | boolean>, complete: boolean, stage: 'signup' | 'profile') {
  const out: Record<string, string | boolean> = { ...before };
  for (const f of fields(c)) {
    const v = input[f.id];
    if (v === undefined) { if (complete && f.required && f.ask === 'signup' && stage === 'signup' && (out[f.id] === undefined || out[f.id] === '')) throw bad('Please fill in: {0}.', 'field_required', [f.label]); continue; }
    if (f.type === 'checkbox') { if (typeof v !== 'boolean') throw bad('Please fill in: {0}.', 'field_invalid', [f.label]); out[f.id] = v; continue; }
    if (typeof v !== 'string' || v.length > 200) throw bad('Please fill in: {0}.', 'field_invalid', [f.label]);
    const text = v.replace(/[\u0000-\u001f\u007f]/g, '').trim();
    if (f.type === 'select' && text && !f.options!.includes(text)) throw bad('Please fill in: {0}.', 'field_invalid', [f.label]);
    if (complete && f.required && f.ask === 'signup' && stage === 'signup' && !text) throw bad('Please fill in: {0}.', 'field_required', [f.label]);
    out[f.id] = text;
  }
  return out;
}
export const sealCustom = (c: Ctx, v: Record<string, string | boolean>) => c.vault.seal('persons.custom', JSON.stringify(v));
