import { useEffect, useState } from 'react';
import { tr } from '../ui/i18n.ts';
import { get, post } from '../ui/api.ts';
import { Field, Form, Icon, Logo, PhoneInput } from '../ui/kit.tsx';
import { applyOrg } from '../ui/org.ts';
import { type Answers, CustomFields } from './fields.tsx';
import type { OrgPublic } from '../../shared/types.ts';
import { refresh, signOut, useStore } from './store.ts';
import { SOURCES } from '../../shared/countries.ts';

/** Rings of seats, the drawing behind the sign-in screen. */
function Sky() {
  const rings = [[52, 8], [104, 14], [158, 22], [214, 30]] as const;
  return (
    <svg className="sky" viewBox="-260 -200 520 400" preserveAspectRatio="xMaxYMid slice" aria-hidden="true">
      <g transform="translate(150 -70)">
        {rings.map(([r, n], k) => Array.from({ length: n }, (_, i) => {
          const a = (i / n) * Math.PI * 2 + k * 0.35, x = Math.cos(a) * r, y = Math.sin(a) * r, s = 13 - k * 1.6, o = 0.75 - k * 0.15;
          if (x + 150 < 40 && y - 70 > -60) return null;
          if (k === 1 && i === 9) return <circle key={`${k}${i}`} cx={x} cy={y} r={s * 0.62} fill="#f0b452" />;
          return (i + k) % 2 ? <rect key={`${k}-${i}`} x={x - s / 2} y={y - s / 2} width={s} height={s} rx={2.5} fill="#e3b8e8" opacity={o} transform={`rotate(${(a * 180) / Math.PI} ${x} ${y})`} /> : <circle key={`${k}-${i}`} cx={x} cy={y} r={s / 2} fill="#fff" opacity={o} />;
        }))}
      </g>
    </svg>
  );
}
const Google = () => <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true"><path fill="#4285F4" d="M23 12.3c0-.8-.1-1.600-.2-2.300H12v4.500h6.200a5.300 5.300 0 0 1-2.300 3.500v2.900h3.700c2.200-2 3.400-5 3.400-8.600" /><path fill="#34A853" d="M12 23.500c3.100 0 5.700-1 7.600-2.800l-3.700-2.900c-1 .7-2.300 1.100-3.900 1.100-3 0-5.500-2-6.400-4.700H1.800v3c1.900 3.700 5.700 6.300 10.200 6.300" /><path fill="#FBBC05" d="M5.600 14.200a7 7 0 0 1 0-4.400v-3H1.800a11.500 11.500 0 0 0 0 10.400z" /><path fill="#EA4335" d="M12 5.100c1.700 0 3.200.6 4.400 1.700l3.300-3.300C17.700 1.600 15.100.5 12 .5 7.500.5 3.700 3.100 1.800 6.800l3.800 3C6.500 7.100 9 5.100 12 5.100" /></svg>;
const Apple = () => <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M17 12.700c0-2.500 2-3.700 2.100-3.800-1.200-1.700-3-1.900-3.600-1.900-1.500-.2-3 .9-3.800.9s-2-.9-3.200-.9c-1.700 0-3.200 1-4.100 2.400-1.700 3-.4 7.500 1.300 9.900.8 1.200 1.800 2.500 3.100 2.500 1.200-.1 1.700-.8 3.200-.8s1.900.8 3.200.8 2.200-1.200 3-2.400c.9-1.400 1.300-2.700 1.300-2.800 0 0-2.500-1-2.500-3.900M14.600 5.300c.7-.8 1.100-2 1-3.100-1 0-2.200.7-2.900 1.500-.6.7-1.200 1.900-1 3 1.100.1 2.200-.6 2.900-1.400" /></svg>;

/** The stored values stay as they are; only the label is translated. */
export const sourceLabel = (s: string) => tr(({ Preporuka: 'Recommendation', Drugo: 'Other', 'Facebook/Web': 'Facebook/Web', Instagram: 'Instagram' } as Record<string, string>)[s] ?? s);
type Mode = 'login' | 'register' | 'verify' | 'forgot' | 'reset';
const ERR: Record<string, string> = { prijava: 'Sign-in failed. Please try again.', email: 'That account has no confirmed email.' };

export function Gate() {
  const { offline } = useStore();
  const [mode, setMode] = useState<Mode>('login');
  const [providers, setProviders] = useState<{ google: boolean; apple: boolean; brand: string; demo: boolean; org?: OrgPublic }>({ google: false, apple: false, brand: '', demo: false });
  const [f, setF] = useState({ email: '', password: '', firstName: '', lastName: '', code: '', pendingId: '' });
  const [oops] = useState(() => { const k = ERR[new URLSearchParams(location.search).get('greska') ?? '']; return k ? tr(k) : ''; });
  const up = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  useEffect(() => { get('/api/auth/providers').then((p) => { applyOrg(p.org); setProviders(p); }).catch(() => {}); if (location.search) history.replaceState(null, '', '/'); }, []);

  const email = <Field label="Email"><input type="email" inputMode="email" autoComplete="username" value={f.email} onChange={up('email')} required /></Field>;
  const code = <Field label={tr('Code from the email')} hint={tr('We sent 6 digits to {0}. Check your spam folder too.', [f.email])}><input className="codebox" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={f.code} onChange={(e) => setF({ ...f, code: e.target.value.replace(/\D/g, '') })} autoFocus /></Field>;
  const back = <button type="button" className="link" onClick={() => setMode('login')}>{tr('Back to sign-in')}</button>;

  return (
    <main className="gate">
      <div className="gate-art"><Sky />{providers.org?.logo && <Logo size={64} />}<h1>{providers.brand}</h1><p>{providers.org?.tagline || tr('Your place in the circle: your hours and your points.')}</p></div>
      <div className="gate-body stack lg">
        {oops && <div className="note bad"><Icon name="warn" size={20} />{oops}</div>}
        {offline && <div className="note gold"><Icon name="offline" size={20} />{tr('The first sign-in needs an internet connection.')}</div>}
        {providers.demo && <div className="note gold"><Icon name="warn" size={20} /><span><b>{tr('Demo version.')}</b> {tr('All data is made up. Sign in with the account you were given.')}</span></div>}
        {mode === 'login' && (
          <>
            {(providers.google || providers.apple) && (
              <div className="stack">
                {providers.google && <a className="btn big ghost" href="/api/auth/google/start"><Google /> {tr('Continue with Google')}</a>}
                {providers.apple && <a className="btn big ghost" href="/api/auth/apple/start"><Apple /> {tr('Continue with Apple')}</a>}
                <div className="or">{tr('or with email')}</div>
              </div>
            )}
            <Form submit={tr('Sign in')} onSubmit={async () => { await post('/api/auth/login', { email: f.email, password: f.password }); await refresh(); }} footer={!providers.demo && <div className="row wrap"><button type="button" className="link" onClick={() => setMode('forgot')}>{tr('Forgot password')}</button></div>}>
              {email}
              <Field label={tr('Password')}><input type="password" autoComplete="current-password" value={f.password} onChange={up('password')} /></Field>
            </Form>
            {!providers.demo && <button className="btn big soft" onClick={() => setMode('register')}>{tr('New here? Create an account')}</button>}
          </>
        )}
        {mode === 'register' && (
          <Form submit={tr('Send a code to my email')} footer={back} onSubmit={async () => { const r = await post('/api/auth/register', { email: f.email, password: f.password, firstName: f.firstName, lastName: f.lastName }); setF({ ...f, ...r, code: '' }); setMode('verify'); }}>
            <div className="two"><Field label={tr('First name')}><input autoComplete="given-name" value={f.firstName} onChange={up('firstName')} /></Field><Field label={tr('Last name')}><input autoComplete="family-name" value={f.lastName} onChange={up('lastName')} /></Field></div>
            {email}
            <Field label={tr('Password')} hint={tr('At least 10 characters.')}><input type="password" autoComplete="new-password" value={f.password} onChange={up('password')} /></Field>
            <p className="small muted">{tr('If you have attended before, enter the email you gave then: your points and history will be on your profile.')}</p>
          </Form>
        )}
        {mode === 'verify' && <Form submit={tr('Confirm')} footer={back} onSubmit={async () => { await post('/api/auth/verify', { pendingId: f.pendingId, code: f.code }); await refresh(); }}>{code}</Form>}
        {mode === 'forgot' && <Form submit={tr('Send code')} footer={back} onSubmit={async () => { const r = await post('/api/auth/forgot', { email: f.email }); setF({ ...f, ...r, code: '', password: '' }); setMode('reset'); }}>{email}</Form>}
        {mode === 'reset' && (
          <Form submit={tr('Save the new password')} footer={back} onSubmit={async () => { await post('/api/auth/reset', { pendingId: f.pendingId, code: f.code, password: f.password }); await refresh(); }}>
            {code}
            <Field label={tr('New password')} hint={tr('At least 10 characters.')}><input type="password" autoComplete="new-password" value={f.password} onChange={up('password')} /></Field>
          </Form>
        )}
      </div>
    </main>
  );
}

export function Onboarding() {
  const me = useStore().snap!.me, gdprText = useStore().snap!.legal?.gdpr.items ?? [];
  const fields = useStore().snap!.fields?.filter((x) => x.ask === 'signup') ?? [];
  const [custom, setCustom] = useState<Answers>(me.custom ?? {});
  const [f, setF] = useState({ firstName: me.firstName === 'Gost' || me.firstName === 'Guest' ? '' : me.firstName, lastName: me.lastName, phone: me.phone ?? '', country: me.country ?? 'Srbija', city: me.city ?? '', source: me.source ?? '', gdpr: false });
  const [read, setRead] = useState(false);
  return (
    <main className="gate" style={{ gridTemplateRows: 'auto' }}>
      <div className="gate-body stack lg">
        <div className="row"><h1 className="grow">{tr('Just this, once')}</h1><button className="link" onClick={() => void signOut()}>{tr('Sign out')}</button></div>
        <Form submit={tr('Finish')} onSubmit={async () => { if (!f.phone) throw new Error(tr('Enter a valid phone number.')); if (!f.source) throw new Error(tr('Choose how you heard about us.')); await post('/api/me/onboarding', { ...f, custom }); await refresh(); }}>
          <div className="two"><Field label={tr('First name')}><input value={f.firstName} autoComplete="given-name" onChange={(e) => setF({ ...f, firstName: e.target.value })} /></Field><Field label={tr('Last name')}><input value={f.lastName} autoComplete="family-name" onChange={(e) => setF({ ...f, lastName: e.target.value })} /></Field></div>
          <div className="field"><span>{tr('Phone')}</span><PhoneInput value={f.phone} onChange={(phone, country) => setF({ ...f, phone, country })} /><small>{tr('Country: {0}', [f.country])}</small></div>
          <Field label={tr('City')}><input autoComplete="address-level2" value={f.city} onChange={(e) => setF({ ...f, city: e.target.value })} /></Field>
          <div className="field"><span>{tr('How did you hear about us?')}</span><div className="choices">{SOURCES.map((s) => <button type="button" key={s} className="choice" aria-pressed={f.source === s} onClick={() => setF({ ...f, source: s })}>{sourceLabel(s)}</button>)}</div></div>
          <CustomFields fields={fields} value={custom} onChange={setCustom} />
          <label className="check"><input type="checkbox" checked={f.gdpr} onChange={(e) => setF({ ...f, gdpr: e.target.checked })} /><span>{tr('I agree to the processing of my data.')}</span></label>
          <button type="button" className="link" onClick={() => setRead(!read)} aria-expanded={read}>{read ? tr('Hide the consent text') : tr('Read the consent text')}</button>
          {read && <ol className="legal">{gdprText.map((x) => <li key={x}>{x}</li>)}</ol>}
        </Form>
      </div>
    </main>
  );
}

/** The privacy notice changed since this person agreed: they accept the new one before going on. */
export function ConsentUpdate() {
  const doc = useStore().snap!.legal.gdpr;
  return (
    <main className="gate" style={{ gridTemplateRows: 'auto' }}>
      <div className="gate-body stack lg">
        <div className="row"><h1 className="grow">{tr('The privacy notice has changed')}</h1><button className="link" onClick={() => void signOut()}>{tr('Sign out')}</button></div>
        <h2>{doc.title}</h2>
        <ol className="legal">{doc.items.map((x) => <li key={x}>{x}</li>)}</ol>
        <Form submit={tr('I agree')} onSubmit={async () => { await post('/api/me/consent', { gdpr: true }); await refresh(); }}><p className="small muted">{tr('Your attendance and points stay as they are.')}</p></Form>
      </div>
    </main>
  );
}
