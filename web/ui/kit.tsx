import { type FormEvent, type ReactNode, useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import { orgLogo } from './org.ts';
import { tr } from './i18n.ts';
import { COUNTRIES, countryByDial, countryOfPhone, normalizePhone } from '../../shared/countries.ts';
import { ApiError } from './api.ts';

// ───────────── icons (24px line set, drawn for this app) ─────────────
const PATHS: Record<string, string> = {
  calendar: 'M4 6.5h16v13H4zM4 10.5h16M8 4v4M16 4v4', globe: 'M12 3.5a8.5 8.5 0 1 1 0 17 8.5 8.5 0 0 1 0-17M3.5 12h17M12 3.5c2.3 2.4 3.5 5.2 3.5 8.5s-1.2 6.1-3.5 8.5c-2.3-2.4-3.5-5.2-3.5-8.5s1.2-6.1 3.5-8.5', ring: 'M12 3.5a8.5 8.5 0 1 1 0 17 8.5 8.5 0 0 1 0-17M12 9v3.2l2.2 1.6', user: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8M4.5 20.5c1-4 4-5.5 7.5-5.5s6.5 1.5 7.5 5.5',
  pin: 'M12 21s-6.5-5.6-6.5-11a6.5 6.5 0 0 1 13 0c0 5.4-6.5 11-6.5 11M12 12.2a2.3 2.3 0 1 0 0-4.6 2.3 2.3 0 0 0 0 4.6', clock: 'M12 3.5a8.5 8.5 0 1 1 0 17 8.5 8.5 0 0 1 0-17M12 7.5V12l3 2', check: 'M5 12.5l4.5 4.5L19 7.5', x: 'M6 6l12 12M18 6L6 18',
  bell: 'M6 16.5V11a6 6 0 0 1 12 0v5.5l1.5 2h-15zM10 21h4', phone: 'M6 3.5h3l1.5 4.5-2 1.5a11 11 0 0 0 6 6l1.5-2 4.5 1.5v3a2 2 0 0 1-2 2A16.5 16.5 0 0 1 4 5.5a2 2 0 0 1 2-2', warn: 'M12 4l9 16H3zM12 10v4.5M12 17.2v.3', offline: 'M4 4l16 16M8.5 8.8A8 8 0 0 0 4 12M12 8c3 0 5.8 1.4 8 4M9.5 15.2a4 4 0 0 1 5 0M12 19v.2',
  search: 'M10.5 17a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13M15.5 15.5L20.5 20.5', plus: 'M12 5v14M5 12h14', edit: 'M4 20l1-4.5L16 4.5l3.5 3.5L8.5 19zM14 6.5l3.5 3.5', back: 'M10 5l-7 7 7 7M3 12h18', del: 'M8.5 6h12v12h-12L3 12zM12 9.5l5 5M17 9.5l-5 5', out: 'M14 4.5h5.5v15H14M4 12h11M11 8l4 4-4 4',
  door: 'M6 3.5h12v17H6zM14.5 12v.4M3 20.5h18', live: 'M12 13.5a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3M8 16a5.5 5.5 0 0 1 0-8M16 8a5.5 5.5 0 0 1 0 8M5 19a10 10 0 0 1 0-14M19 5a10 10 0 0 1 0 14', list: 'M9 6.5h11M9 12h11M9 17.5h11M4.5 6.5h.5M4.5 12h.5M4.5 17.5h.5', lock: 'M6 11h12v9.5H6zM8.5 11V8a3.5 3.5 0 0 1 7 0v3', badge: 'M12 14a4.5 4.5 0 1 0 0-9 4.5 4.5 0 0 0 0 9M9 13.5L7.5 21l4.5-2.5 4.5 2.5-1.5-7.5',
  flag: 'M6 21V4h11l-2 4 2 4H6', qr: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h2v2h-2zM18 14h2M14 18v2M17 17h3v3h-3z', download: 'M12 4v11M7.5 10.5L12 15l4.5-4.5M4.5 20h15', upload: 'M12 15V4M7.5 8.5L12 4l4.5 4.5M4.5 20h15', chart: 'M5 20V11M12 20V4M19 20v-6', gear: 'M12 15.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7M12 3v2.5M12 18.5V21M4.2 7.5l2.2 1.3M17.6 15.2l2.2 1.3M4.2 16.5l2.2-1.3M17.6 8.8l2.2-1.3', key: 'M8 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8M12 12h9v3M17.5 12v2.5', face: 'M4 8V5.5A1.5 1.5 0 0 1 5.500 4H8M16 4h2.500A1.500 1.500 0 0 1 20 5.500V8M20 16v2.500a1.500 1.500 0 0 1-1.500 1.500H16M8 20H5.500A1.500 1.500 0 0 1 4 18.500V16M9 9.500v1M15 9.500v1M9 14.500c1.800 1.400 4.200 1.400 6 0',
  expand: 'M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5', print: 'M7 8V4h10v4M5 8h14v8h-3v4H8v-4H5zM8 14h8', home: 'M4 11l8-7 8 7v9h-5v-5H9v5H4z', shield: 'M12 3.500l7.500 3v5c0 5-3.500 8-7.500 9.500-4-1.500-7.500-4.500-7.500-9.500v-5zM8.500 12l2.500 2.500 4.500-5', chev: 'M9 5l7 7-7 7', heart: 'M12 20S4 15 4 9.500A4.200 4.200 0 0 1 12 7.500 4.200 4.200 0 0 1 20 9.500C20 15 12 20 12 20', swap: 'M7 4L3.500 7.500 7 11M3.500 7.500H17M17 13l3.500 3.500L17 20M20.500 16.500H7',
};
export function Icon({ name, size = 22 }: { name: string; size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={PATHS[name]} /></svg>;
}

/** The mark: people in a circle, drawn as constellation diagrams draw them (round and square figures), with one seat waiting for you. */
export function Logo({ size = 40 }: { size?: number }) {
  const own = orgLogo();
  if (own) return <img src={own} width={size} height={size} alt="" className="logo-img" />;
  return (
    <svg width={size} height={size} viewBox="-50 -50 100 100" aria-hidden="true">
      {Array.from({ length: 8 }, (_, i) => {
        const a = (i / 8) * Math.PI * 2 - Math.PI / 2, x = Math.cos(a) * 35, y = Math.sin(a) * 35;
        if (i === 0) return <circle key={i} cx={x} cy={y} r={10} fill="var(--seat)" />;
        return i % 2 ? <rect key={i} x={x - 7.5} y={y - 7.5} width={15} height={15} rx={2.5} fill="currentColor" transform={`rotate(${(a * 180) / Math.PI} ${x} ${y})`} /> : <circle key={i} cx={x} cy={y} r={8} fill="currentColor" />;
      })}
    </svg>
  );
}

// ───────────── toasts ─────────────
type Toast = { id: number; text: string; bad: boolean };
let toasts: Toast[] = [];
let nextId = 1;
const subs = new Set<() => void>();
const emit = () => subs.forEach((f) => f());
export function toast(text: string, bad = false) {
  const t = { id: nextId++, text, bad };
  toasts = [...toasts.slice(-2), t];
  emit();
  setTimeout(() => { toasts = toasts.filter((x) => x !== t); emit(); }, bad ? 6000 : 3800);
}
export const toastError = (e: unknown) => toast(e instanceof Error ? e.message : tr('Something went wrong.'), true);
export function Toasts() {
  const list = useSyncExternalStore((f) => { subs.add(f); return () => subs.delete(f); }, () => toasts);
  const ref = useRef<HTMLDivElement>(null);
  // In the top layer, so messages are visible above open dialogs.
  useEffect(() => { const el = ref.current; if (!el) return; if (list.length) { try { el.hidePopover(); } catch { /* closed */ } try { el.showPopover(); } catch { /* unsupported */ } } else try { el.hidePopover(); } catch { /* closed */ } }, [list]);
  return <div className="toasts" popover="manual" ref={ref} role="status" aria-live="polite">{list.map((t) => <div key={t.id} className={`toast ${t.bad ? 'bad' : ''}`}>{t.text}</div>)}</div>;
}

// ───────────── dialog ─────────────
export function Sheet({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => { const d = ref.current!; if (!d.open) d.showModal(); return () => d.close(); }, []);
  return (
    <dialog className="sheet" ref={ref} aria-labelledby={id} onCancel={(e) => { e.preventDefault(); onClose(); }} onClick={(e) => { if (e.target === ref.current) onClose(); }}>
      <div className="sheet-head"><h2 id={id}>{title}</h2><button className="icon-btn" onClick={onClose} aria-label={tr('Close')}><Icon name="x" /></button></div>
      {children}
    </dialog>
  );
}

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return <label className="field"><span>{label}</span>{children}{hint && <small>{hint}</small>}</label>;
}

/** Form that runs an async action once, shows what went wrong, and disables itself while busy. */
export function Form({ onSubmit, submit, children, tone = '', footer }: { onSubmit: () => Promise<unknown>; submit: string; children?: ReactNode; tone?: string; footer?: ReactNode }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  async function go(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true); setErr('');
    try { await onSubmit(); } catch (x) { setErr(x instanceof ApiError || x instanceof Error ? x.message : tr('Something went wrong.')); } finally { setBusy(false); }
  }
  return (
    <form className="stack" onSubmit={go} noValidate>
      {children}
      {err && <div className="note bad" role="alert"><Icon name="warn" size={20} /><span>{err}</span></div>}
      <button className={`btn big ${tone}`} disabled={busy}>{busy ? <span className="spin" aria-label={tr('Please wait')} /> : submit}</button>
      {footer}
    </form>
  );
}

export function useAction() {
  const [busy, setBusy] = useState(false);
  const run = async (fn: () => Promise<unknown>, done?: string) => {
    if (busy) return;
    setBusy(true);
    try { await fn(); if (done) toast(done); } catch (e) { toastError(e); } finally { setBusy(false); }
  };
  return [busy, run] as const;
}

/** 24-hour time as HH:MM. The browser's own time field follows the browser's language and can show AM/PM. */
export function TimeInput({ value, onChange, disabled, required }: { value: string; onChange: (v: string) => void; disabled?: boolean; required?: boolean }) {
  const fix = (raw: string) => {
    const d = raw.replace(/\D/g, '').slice(0, 4);
    return d.length > 2 || (d.length === 2 && raw.length > value.length && !raw.includes(':')) ? `${d.slice(0, 2)}:${d.slice(2)}` : d;
  };
  return <input className="num" type="text" inputMode="numeric" autoComplete="off" placeholder={tr('HH:MM')} maxLength={5} pattern="([01][0-9]|2[0-3]):[0-5][0-9]"
    title={tr('Time like 14:30')} value={value} disabled={disabled} required={required} onChange={(e) => onChange(fix(e.target.value))} />;
}

export function PhoneInput({ value, onChange }: { value: string; onChange: (full: string, country: string) => void }) {
  const found = countryOfPhone(value);
  const [dial, setDial] = useState(found?.dial ?? '+381');
  const [local, setLocal] = useState(found ? value.slice(found.dial.length) : '');
  const push = (d: string, l: string) => onChange(normalizePhone(d, l) ?? '', countryByDial(d)!.name);
  return (
    <div className="phone">
      <select aria-label="Pozivni broj" value={dial} onChange={(e) => { setDial(e.target.value); push(e.target.value, local); }}>
        {COUNTRIES.map((c) => <option key={c.code} value={c.dial}>{c.code} {c.dial}</option>)}
      </select>
      <input type="tel" inputMode="tel" autoComplete="tel-national" aria-label="Broj telefona" value={local} placeholder="64 123 4567" onChange={(e) => { setLocal(e.target.value); push(dial, e.target.value); }} />
    </div>
  );
}

export function Empty({ text, children }: { text: string; children?: ReactNode }) {
  return <div className="empty"><Logo size={56} /><p>{text}</p>{children}</div>;
}
