// The organization's own participant fields, at sign-up and in the profile.
import { Field } from '../ui/kit.tsx';
import { tr } from '../ui/i18n.ts';
import type { CustomField } from '../../shared/types.ts';

export type Answers = Record<string, string | boolean>;
export function CustomFields({ fields, value, onChange }: { fields: CustomField[]; value: Answers; onChange: (v: Answers) => void }) {
  return <>{fields.map((f) => {
    const label = f.required ? f.label : tr('{0} (optional)', [f.label]);
    if (f.type === 'checkbox') return <label key={f.id} className="check"><input type="checkbox" checked={value[f.id] === true} onChange={(e) => onChange({ ...value, [f.id]: e.target.checked })} /><span>{f.label}</span></label>;
    if (f.type === 'select') return <Field key={f.id} label={label}><select value={(value[f.id] as string) ?? ''} onChange={(e) => onChange({ ...value, [f.id]: e.target.value })}><option value="">{tr('Choose…')}</option>{f.options!.map((o) => <option key={o} value={o}>{o}</option>)}</select></Field>;
    return <Field key={f.id} label={label}><input value={(value[f.id] as string) ?? ''} maxLength={200} onChange={(e) => onChange({ ...value, [f.id]: e.target.value })} /></Field>;
  })}</>;
}
