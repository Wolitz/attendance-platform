import { type ReactNode, StrictMode, useCallback, useEffect, useRef, useState } from 'react';
import { applyOrg } from '../ui/org.ts';
import { tr } from '../ui/i18n.ts';
import { LanguagePicker } from '../ui/language.tsx';
import { type Locale, LOCALE_NAMES, LOCALES } from '../../shared/i18n/index.ts';
import { PRESETS } from '../../shared/i18n/presets.ts';
import { readableWithWhite } from '../../shared/color.ts';
import { createRoot } from 'react-dom/client';
import '@fontsource-variable/figtree';
import '../ui/base.css';
import './admin.css';
import { api, ApiError, get, patch, post, put } from '../ui/api.ts';
import { Empty, Field, Form, Icon, Logo, PhoneInput, Sheet, toast, toastError, Toasts, useAction } from '../ui/kit.tsx';
import { formatMemberNo } from '../../shared/code.ts';
import { Qr } from '../ui/qr.tsx';
import { displayLocale, formatDate, formatDay, formatDayMonth, formatDuration, localDate, localTime, MIN, zonedToUtc } from '../../shared/time.ts';
import type { Attendance, Certificate, LiveRow, Work } from '../../shared/types.ts';

const nf = (n: number) => n.toLocaleString(displayLocale());
let onSignedOut = () => {};

/** Loads data, reloads on demand, and returns to sign-in when the session ends. */
function useData<T>(url: string): [T | null, () => void] {
  const [d, setD] = useState<T | null>(null);
  const [n, setN] = useState(0);
  useEffect(() => {
    let live = true;
    get<T>(url).then((x) => { if (live) setD(x); }).catch((e) => { if (e instanceof ApiError && e.status === 401) onSignedOut(); else toastError(e); });
    return () => { live = false; };
  }, [url, n]);
  return [d, useCallback(() => setN((x) => x + 1), [])];
}
const Wait = () => <div className="empty"><span className="spin" aria-label={tr('Loading')} /></div>;
const Page = ({ title, actions, children }: { title: string; actions?: ReactNode; children: ReactNode }) => <main className="page"><header><h1>{title}</h1>{actions}</header>{children}</main>;
function Pager({ page, total, size, go }: { page: number; total: number; size: number; go: (p: number) => void }) {
  const last = Math.max(0, Math.ceil(total / size) - 1);
  return <div className="pager"><span className="muted num">{total === 0 ? '0' : tr('{0} to {1} of {2}', [page * size + 1, Math.min(total, (page + 1) * size), nf(total)])}</span>{last > 0 && <><button className="btn sm ghost" disabled={page === 0} onClick={() => go(page - 1)}>{tr('Previous')}</button><button className="btn sm ghost" disabled={page >= last} onClick={() => go(page + 1)}>{tr('Next')}</button></>}</div>;
}
const Download = ({ base, query = '' }: { base: string; query?: string }) => <><a className="btn sm" href={`${base}?format=xlsx${query}`} download><Icon name="download" size={18} />{tr('Download Excel')}</a><a className="btn sm ghost" href={`${base}?format=csv${query}`} download>CSV</a></>;

// ───────────── charts ─────────────
export type Bar = { label: string; n: number; parts?: [number, number, number]; note?: string };
function Bars({ rows, unit }: { rows: Bar[]; unit: string }) {
  const max = Math.max(1, ...rows.map((r) => r.n));
  return <div className="bars">{rows.map((r) => (
    <div key={r.label} className="b" title={r.note ?? `${r.label}: ${nf(r.n)} ${unit}`}><span className="lab">{r.label}</span>
      <span className="t" aria-hidden="true">{(r.parts ?? [r.n]).map((p, i) => p > 0 && <i key={i} className={['', 'mid', 'low'][i]} style={{ width: `${(p / max) * 100}%` }} />)}</span><span className="val">{nf(r.n)}</span></div>
  ))}</div>;
}
function Columns({ rows, unit }: { rows: { label: string; n: number; full?: string }[]; unit: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(600);
  const [tip, setTip] = useState<{ x: number; y: number; text: string } | null>(null);
  useEffect(() => { const ro = new ResizeObserver(() => setW(ref.current?.clientWidth ?? 600)); ro.observe(ref.current!); return () => ro.disconnect(); }, []);
  const H = 230, left = 38, bottom = 26, top = 20, raw = Math.max(1, ...rows.map((r) => r.n));
  const mag = 10 ** Math.floor(Math.log10(raw)), step = [1, 2, 2.5, 5, 10].map((k) => k * mag / 2).find((s) => s * 4 >= raw && s >= 1) ?? mag * 5, max = step * Math.max(1, Math.ceil(raw / step));
  const y = (v: number) => top + (H - top - bottom) * (1 - v / max), slot = (w - left) / rows.length, bw = Math.min(24, slot * 0.62), best = rows.findIndex((r) => r.n === raw), every = Math.ceil(64 / Math.max(1, slot));
  const ticks: number[] = []; for (let v = 0; v <= max + 1e-9; v += step) ticks.push(v);
  return (
    <div className="cols" ref={ref}>
      <svg role="img" aria-label={tr('Chart: {0}', [unit])}>
        {ticks.map((v) => <g key={v}><line className="grid" x1={left} x2={w} y1={y(v)} y2={y(v)} /><text x={left - 8} y={y(v) + 4} textAnchor="end">{nf(v)}</text></g>)}
        {rows.map((r, i) => {
          const cx = left + slot * (i + 0.5), x = cx - bw / 2, t = y(r.n), b = y(0), k = Math.min(4, b - t);
          const show = () => setTip({ x: cx, y: t - 8, text: `${r.full ?? r.label}: ${nf(r.n)} ${unit}` });
          return <g key={i}><rect className="hit" x={left + slot * i} y={top} width={slot} height={H - top - bottom} onMouseEnter={show} onMouseLeave={() => setTip(null)} />{r.n > 0 && <path d={`M${x} ${b}V${t + k}q0 ${-k} ${k} ${-k}h${bw - 2 * k}q${k} 0 ${k} ${k}V${b}z`} />}{i === best && r.n > 0 && !tip && <text className="v" x={cx} y={t - 6} textAnchor="middle">{nf(r.n)}</text>}{(i % every === 0) && <text x={cx} y={H - 6} textAnchor="middle">{r.label}</text>}</g>;
        })}
      </svg>
      {tip && <div className="tip" style={{ left: Math.min(Math.max(tip.x, 70), w - 70), top: tip.y }}>{tip.text}</div>}
      <details className="data"><summary>{tr('Show as a table')}</summary><table><tbody>{rows.map((r, i) => <tr key={i}><td>{r.full ?? r.label}</td><td className="n">{nf(r.n)}</td></tr>)}</tbody></table></details>
    </div>
  );
}

// ───────────── overview ─────────────
type Ws = { id: string; title: string; city: string; venue: string; startsAt: number; endsAt: number; constellator: string; status: string; total: number; open: number; pending: number; points: number };
type Recent = { id: string; title: string; city: string; startsAt: number; program: string | null; programColor: string | null; visits: number; avgMinutes: number | null; points: number };
type Over = { active30: number; active90: number; returning90: number; recent: Recent[]; programs: Bar[]; people: number; newPeople: number; prevNewPeople: number; visits: number; prevVisits: number; inside: number; works: number; pending: number; open: number; upcoming: Ws[]; weeks: { from: number; visits: number }[] };
const delta = (a: number, b: number) => (b === 0 ? tr('previous 30 days: 0') : tr('{0}% compared with the previous 30 days', [`${a >= b ? '+' : '−'}${Math.abs(Math.round(((a - b) / b) * 100))}`]));
function Overview() {
  const [d] = useData<Over>('/api/admin/overview');
  if (!d) return <Page title={tr('Overview')}><Wait /></Page>;
  return (
    <Page title={tr('Overview')}>
      {(d.pending > 0 || d.open > 0) && <div className="note gold"><Icon name="warn" size={20} /><span>{d.pending > 0 && <>{tr('Check-ins waiting for the organizer\'s confirmation:')} <b>{d.pending}</b>. </>}{d.open > 0 && <>{tr('No check-out recorded at finished sessions:')} <b>{d.open}</b>.</>}</span></div>}
      <div className="kpis">
        <a href="#ucesnici"><span>{tr('Participants')}</span><b>{nf(d.people)}</b><small>{tr('{0} new in 30 days', [nf(d.newPeople)])}</small></a>
        <a href="#radionice"><span>{tr('Visits in 30 days')}</span><b>{nf(d.visits)}</b><small>{delta(d.visits, d.prevVisits)}</small></a>
        <a href="#radionice"><span>{tr('In the room now')}</span><b>{nf(d.inside)}</b><small>{tr('at sessions in progress')}</small></a>
        <a href="#radovi"><span>{tr('Planned assignments')}</span><b>{nf(d.works)}</b><small>{tr('at upcoming sessions')}</small></a>
      </div>
      <div className="kpis">
        <div><span>{tr('Active in 30 days')}</span><b>{nf(d.active30)}</b><small>{tr('at least one visit')}</small></div>
        <div><span>{tr('Active in 90 days')}</span><b>{nf(d.active90)}</b><small>{d.people > 0 ? tr('{0}% of all participants', [Math.round((d.active90 / d.people) * 100)]) : ''}</small></div>
        <div><span>{tr('Came back')}</span><b>{d.active90 > 0 ? `${Math.round((d.returning90 / d.active90) * 100)}%` : '–'}</b><small>{tr('of those active in 90 days came twice or more')}</small></div>
      </div>
      <div className="split">
        <section className="panel stack"><h2>{tr('Visits by week')}</h2><Columns unit={tr('visits')} rows={d.weeks.map((w) => ({ label: formatDayMonth(w.from), full: tr('Week from {0}', [formatDate(w.from)]), n: w.visits }))} /></section>
        <section className="panel stack"><h2>{tr('Upcoming sessions')}</h2>{d.upcoming.length === 0 && <p className="muted">{tr('None announced.')}</p>}
          <div className="list">{d.upcoming.slice(0, 6).map((w) => <div key={w.id} className="item"><div className="grow"><b>{w.title}</b><p className="small muted">{formatDay(w.startsAt)}, {w.city}, {w.constellator}</p></div>{w.total > 0 && <span className="tag ok">{tr('{0} checked in', [w.total])}</span>}</div>)}</div></section>
      </div>
      <div className="split">
        <section className="panel stack"><h2>{tr('Recent sessions')}</h2>{d.recent.length === 0 ? <p className="muted">{tr('No finished sessions yet.')}</p> : <div className="tbl"><table><thead><tr><th>{tr('Date')}</th><th>{tr('Session')}</th><th className="n">{tr('Visits')}</th><th className="n">{tr('Average stay')}</th><th className="n">{tr('Points')}</th></tr></thead><tbody>{d.recent.map((r) => <tr key={r.id}><td className="num nowrap">{formatDate(r.startsAt)}</td><td>{r.title}{r.program && <> <span className="tag" style={{ borderLeft: `4px solid ${r.programColor}` }}>{r.program}</span></>}<br /><span className="small muted">{r.city}</span></td><td className="n">{r.visits}</td><td className="n nowrap">{r.avgMinutes === null ? '–' : formatDuration(r.avgMinutes * 60_000)}</td><td className="n">{nf(r.points)}</td></tr>)}</tbody></table></div>}</section>
        <section className="panel stack"><h2>{tr('Visits by program (90 days)')}</h2>{d.programs.length === 0 ? <p className="muted">{tr('No programs with visits yet.')}</p> : <Bars unit={tr('visits')} rows={d.programs} />}</section>
      </div>
    </Page>
  );
}

// ───────────── people ─────────────
type Person = { id: string; memberNo: string; firstName: string; lastName: string; city: string | null; country: string | null; phone: string | null; email: string | null; source: string | null; gdpr: boolean; waiver: boolean; blocked: boolean; points: number; visits: number; createdAt: number };
const Yes = ({ v, label }: { v: boolean; label: string }) => <span className={`tag ${v ? 'ok' : 'plain'}`} aria-label={`${label}: ${v ? tr('yes') : tr('no')}`}>{v ? tr('Yes') : tr('No')}</span>;
function People() {
  const [f, setF] = useState({ q: '', city: '', flag: '', sort: 'name', page: 0 });
  const [q, setQ] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  useEffect(() => { const h = setTimeout(() => setF((x) => (x.q === q ? x : { ...x, q, page: 0 })), 250); return () => clearTimeout(h); }, [q]);
  const query = `q=${encodeURIComponent(f.q)}&city=${encodeURIComponent(f.city)}&flag=${f.flag}&sort=${f.sort}`;
  const [d, reload] = useData<{ total: number; pageSize: number; rows: Person[]; cities: string[] }>(`/api/admin/persons?${query}&page=${f.page}`);
  return (
    <Page title={tr('Participants list')} actions={<div className="toolbar"><Download base="/api/admin/export/ucesnici" query={`&${query}`} /></div>}>
      <div className="toolbar">
        <input type="search" aria-label={tr('Search')} placeholder={tr('Name, email or member number')} value={q} onChange={(e) => setQ(e.target.value)} />
        <select aria-label={tr('City')} value={f.city} onChange={(e) => setF({ ...f, city: e.target.value, page: 0 })}><option value="">{tr('All cities')}</option>{d?.cities.map((c) => <option key={c}>{c}</option>)}</select>
        <select aria-label={tr(tr('Filter'))} value={f.flag} onChange={(e) => setF({ ...f, flag: e.target.value, page: 0 })}><option value="">{tr('All participants')}</option><option value="work">{tr('With a planned assignment')}</option><option value="nogdpr">{tr('No GDPR')}</option><option value="nowaiver">{tr('No statement')}</option><option value="blocked">{tr('Blocked')}</option></select>
        <select aria-label={tr('Order')} value={f.sort} onChange={(e) => setF({ ...f, sort: e.target.value, page: 0 })}><option value="name">{tr('By name')}</option><option value="points">{tr('By points')}</option><option value="visits">{tr('By visits')}</option><option value="newest">{tr('Newest')}</option></select>
      </div>
      {!d ? <Wait /> : d.rows.length === 0 ? <Empty text={tr('No participants match this search.')} /> : <>
        <div className="tbl"><table><thead><tr><th>{tr('Name')}</th><th>{tr('City')}</th><th>{tr('Country')}</th><th>{tr('Phone')}</th><th>Email</th><th>GDPR</th><th>{tr('Statement')}</th><th className="n">{tr('Visits')}</th><th className="n">{tr('Points')}</th></tr></thead>
          <tbody>{d.rows.map((p) => <tr key={p.id} className="go" onClick={() => setOpen(p.id)}><td><button className="link" onClick={(e) => { e.stopPropagation(); setOpen(p.id); }}>{p.firstName} {p.lastName}</button>{p.blocked && <> <span className="tag bad">{tr('Blocked')}</span></>}</td><td>{p.city}</td><td>{p.country}</td><td className="num nowrap">{p.phone}</td><td>{p.email}</td><td><Yes v={p.gdpr} label="GDPR" /></td><td><Yes v={p.waiver} label={tr('Statement')} /></td><td className="n">{p.visits}</td><td className="n"><b>{nf(p.points)}</b></td></tr>)}</tbody></table></div>
        <Pager page={f.page} total={d.total} size={d.pageSize} go={(page) => setF({ ...f, page })} />
      </>}
      {open && <PersonSheet id={open} onClose={() => { setOpen(null); reload(); }} />}
    </Page>
  );
}
type Detail = Person & { certificates: Certificate[]; custom: Record<string, string | boolean>; fields: CField[]; blockNote: string | null; hasAccount: boolean; consent: { gdprAt: number | null; gdprMethod: string | null; waiverAt: number | null; waiverMethod: string | null; waiverName: string | null }; attendance: Attendance[]; works: Work[]; adjustments: { id: string; amount: number; visits: number; reason: string; created_at: number }[] };
const METHOD: Record<string, string> = { digital: tr('in the app'), paper: tr('on paper'), import: tr('from Excel') };
const WORK: Record<string, string> = { waiting: tr('Waiting for a date'), planned: tr('Planned'), done: tr('Mark done'), cancelled: tr('Cancelled') };
function PersonSheet({ id, onClose }: { id: string; onClose: () => void }) {
  const [p, reload] = useData<Detail>(`/api/admin/persons/${id}`);
  const [mode, setMode] = useState<'' | 'edit' | 'block' | 'adjust' | 'erase' | 'work' | 'cert'>('');
  const done = (msg: string) => { toast(msg); setMode(''); reload(); };
  if (!p) return <Sheet title={tr('Participant')} onClose={onClose}><Wait /></Sheet>;
  return (
    <Sheet title={`${p.firstName} ${p.lastName}`} onClose={onClose}>
      <div className="stack lg">
        {p.blocked && <div className="note bad"><Icon name="flag" size={20} /><span><b>Zabrana.</b> {p.blockNote}</span></div>}
        <dl className="facts">
          <div><dt>{tr('Points')}</dt><dd>{nf(p.points)}</dd></div><div><dt>{tr('Visits')}</dt><dd>{p.visits}</dd></div><div><dt>{tr('Member number')}</dt><dd className="num">{formatMemberNo(p.memberNo)}</dd></div>
          <div><dt>{tr('Phone')}</dt><dd className="num">{p.phone ?? tr('Not entered')}</dd></div><div><dt>Email</dt><dd>{p.email ?? tr('Not entered')}</dd></div><div><dt>{tr('City')}</dt><dd>{[p.city, p.country].filter(Boolean).join(', ') || tr('Not entered')}</dd></div>
          <div><dt>GDPR</dt><dd>{p.consent.gdprAt ? `${formatDate(p.consent.gdprAt)} ${METHOD[p.consent.gdprMethod ?? ''] ?? ''}` : tr('None')}</dd></div><div><dt>{tr('Statement')}</dt><dd>{p.consent.waiverAt ? `${formatDate(p.consent.waiverAt)} ${METHOD[p.consent.waiverMethod ?? ''] ?? ''}` : tr('None')}</dd></div><div><dt>{tr('Account')}</dt><dd>{p.hasAccount ? tr('Uses the app') : tr('No app')}</dd></div>
        </dl>
        {p.fields?.length > 0 && <dl className="facts">{p.fields.map((x) => <div key={x.id}><dt>{x.label}</dt><dd>{typeof p.custom[x.id] === 'boolean' ? (p.custom[x.id] ? tr('Yes') : tr('No')) : (p.custom[x.id] as string) || '—'}</dd></div>)}</dl>}
        <div className="row wrap"><button className="btn sm soft" onClick={() => setMode('edit')}>{tr('Edit details')}</button><button className="btn sm soft" onClick={() => setMode('adjust')}>{tr('Correct points')}</button><button className="btn sm soft" onClick={() => setMode('work')}><Icon name="heart" size={18} />{tr('Give an assignment')}</button><button className="btn sm soft" onClick={() => setMode('cert')}>{tr('Certificate of hours')}</button><button className="btn sm ghost" onClick={() => setMode('block')}>{p.blocked ? tr('Remove block') : tr('Block')}</button><button className="btn sm ghost" onClick={() => setMode('erase')}>{tr('Erase (GDPR)')}</button></div>
        {mode === 'edit' && <EditPerson p={p} done={done} />}
        {mode === 'adjust' && <Adjust id={p.id} done={done} />}
        {mode === 'work' && <div className="panel"><AssignForm personId={p.id} done={() => done(tr('The assignment is given. The session organizer sees it in the app.'))} /></div>}
        {mode === 'block' && <Block p={p} done={done} />}
        {mode === 'cert' && <CertForm p={p} done={done} />}
        <Certificates list={p.certificates} reload={reload} />
        {mode === 'erase' && <Erase id={p.id} done={() => { toast(tr('The data was erased.')); onClose(); }} />}
        {p.works.length > 0 && <section className="stack"><h3>{tr('Assignments')}</h3><div className="list">{p.works.map((k) => <div key={k.id} className="item"><span className="grow">{tr('Assignment {0}', [k.ordinal])}{k.workshopTitle && `, ${k.workshopTitle}`}{k.topic && <><br /><span className="small muted">{k.topic}</span></>}</span><span className="tag">{WORK[k.status]}</span>{k.date && <span className="num small nowrap">{formatDate(k.date)}</span>}</div>)}</div></section>}
        <section className="stack"><h3>{tr('Attendance')}</h3>{p.attendance.length === 0 && <p className="muted">{tr('No visits.')}</p>}
          {p.attendance.length > 0 && <div className="tbl"><table><thead><tr><th>{tr('Date')}</th><th>{tr('Session')}</th><th>{tr('Arrival time')}</th><th>{tr('Departure time')}</th><th className="n">{tr('Points')}</th></tr></thead><tbody>{p.attendance.map((a) => <tr key={a.id}><td className="num nowrap">{formatDate(a.checkIn)}</td><td>{a.title}</td><td className="num">{localTime(a.checkIn)}</td><td className="num">{a.checkOut === null ? '…' : localTime(a.checkOut)}</td><td className="n">{a.review === 'ok' ? a.points : <span className={`tag ${a.review === 'pending' ? 'gold' : 'bad'}`}>{a.review === 'pending' ? tr('Waiting') : tr('Rejected')}</span>}</td></tr>)}</tbody></table></div>}</section>
        {p.adjustments.length > 0 && <section className="stack"><h3>{tr('Corrections and starting balance')}</h3><div className="list">{p.adjustments.map((a) => <div key={a.id} className="item"><span className="grow">{a.reason}<br /><span className="small muted num">{formatDate(a.created_at)}</span></span><b className="num">{a.amount > 0 ? '+' : ''}{a.amount}</b></div>)}</div></section>}
      </div>
    </Sheet>
  );
}
function CertForm({ p, done }: { p: Detail; done: (m: string) => void }) {
  const [progs] = useData<Prog[]>('/api/admin/programs');
  const first = p.attendance.length ? localDate(Math.min(...p.attendance.map((a) => a.checkIn))) : localDate(Date.now());
  const [f, setF] = useState({ programId: '', from: first, to: localDate(Date.now()), title: '' });
  const [h, setH] = useState<{ minutes: number; sessions: number } | null>(null);
  useEffect(() => {
    if (!f.from || !f.to) return;
    const q = new URLSearchParams({ from: f.from, to: f.to, ...(f.programId ? { programId: f.programId } : {}) });
    get<{ minutes: number; sessions: number }>(`/api/admin/persons/${p.id}/hours?${q}`).then(setH, () => setH(null));
  }, [p.id, f.from, f.to, f.programId]);
  return <div className="panel"><Form submit={tr('Issue the certificate')} onSubmit={async () => { await post(`/api/admin/persons/${p.id}/certificates`, { programId: f.programId || null, from: f.from, to: f.to, ...(f.title.trim() ? { title: f.title } : {}) }); done(tr('The certificate is issued. The participant sees it in the app.')); }}>
    <Field label={tr('Program')}><select value={f.programId} onChange={(e) => setF({ ...f, programId: e.target.value })}><option value="">{tr('All sessions')}</option>{(progs ?? []).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></Field>
    <div className="two"><Field label={tr('From')}><input type="date" value={f.from} max={f.to} onChange={(e) => setF({ ...f, from: e.target.value })} /></Field><Field label={tr('To')}><input type="date" value={f.to} min={f.from} onChange={(e) => setF({ ...f, to: e.target.value })} /></Field></div>
    <Field label={tr('Title (optional)')} hint={tr('Empty: “Certificate of attendance”.')}><input value={f.title} maxLength={120} onChange={(e) => setF({ ...f, title: e.target.value })} /></Field>
    <p className="small" aria-live="polite">{h === null ? '' : h.sessions === 0 ? tr('There are no completed visits in this period.') : tr('{0} in {n, plural, one {# session} other {# sessions}}', { 0: formatDuration(h.minutes * MIN), n: h.sessions })}</p>
  </Form></div>;
}
function Certificates({ list, reload }: { list: Certificate[]; reload: () => void }) {
  const [, run] = useAction();
  if (!list?.length) return null;
  const day = (d: string) => formatDate(zonedToUtc(d, '12:00'));
  const revoke = (x: Certificate) => { if (confirm(tr('Withdraw the certificate {0}? Anyone checking it will see that it is no longer valid.', [x.code]))) void run(async () => { await post(`/api/admin/certificates/${x.id}/revoke`, {}); reload(); }, tr('The certificate is withdrawn.')); };
  return <section className="stack"><h3>{tr('Certificates')}</h3><div className="list">{list.map((x) => <div key={x.id} className="item"><span className="grow">{x.title}{x.program && `, ${x.program}`}<br /><span className="small muted num">{day(x.from)} – {day(x.to)} · {formatDuration(x.minutes * MIN)} · <span className="nowrap">{x.code}</span></span></span>{x.revoked ? <span className="tag">{tr('Withdrawn')}</span> : <><a className="btn sm soft" href={`/c/${x.code}`} target="_blank" rel="noopener">{tr('Open')}</a><button className="btn sm ghost" onClick={() => revoke(x)}>{tr('Withdraw')}</button></>}</div>)}</div></section>;
}
function EditPerson({ p, done }: { p: Detail; done: (m: string) => void }) {
  const [f, setF] = useState({ firstName: p.firstName, lastName: p.lastName, phone: p.phone ?? '', city: p.city ?? '', email: p.email ?? '' });
  return <div className="panel"><Form submit={tr('Save')} onSubmit={async () => { await patch(`/api/admin/persons/${p.id}`, { firstName: f.firstName, lastName: f.lastName, phone: f.phone || null, city: f.city || null, ...(p.hasAccount ? {} : { email: f.email || null }) }); done(tr('Saved.')); }}>
    <div className="two"><Field label={tr('First name')}><input value={f.firstName} onChange={(e) => setF({ ...f, firstName: e.target.value })} /></Field><Field label={tr('Last name')}><input value={f.lastName} onChange={(e) => setF({ ...f, lastName: e.target.value })} /></Field></div>
    <div className="field"><span>{tr('Phone')}</span><PhoneInput value={f.phone} onChange={(phone) => setF({ ...f, phone })} /></div>
    <div className="two"><Field label={tr('City')}><input value={f.city} onChange={(e) => setF({ ...f, city: e.target.value })} /></Field><Field label="Email" hint={p.hasAccount ? tr('Has an account: the email cannot be changed.') : undefined}><input type="email" disabled={p.hasAccount} value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></Field></div>
  </Form></div>;
}
function Adjust({ id, done }: { id: string; done: (m: string) => void }) {
  const [n, setN] = useState(''), [reason, setR] = useState('');
  return <div className="panel"><Form submit={tr('Record the correction')} onSubmit={async () => { await post(`/api/admin/persons/${id}/adjust`, { amount: Number(n) || 0, reason }); done(tr('The correction is recorded.')); }}><div className="two"><Field label={tr('Points (can be negative)')}><input inputMode="numeric" value={n} onChange={(e) => setN(e.target.value.replace(/[^\d-]/g, ''))} /></Field><Field label={tr('Reason')}><input value={reason} onChange={(e) => setR(e.target.value)} /></Field></div></Form></div>;
}
function Block({ p, done }: { p: Detail; done: (m: string) => void }) {
  const [note, setNote] = useState('');
  return <div className="panel"><Form submit={p.blocked ? tr('Remove block') : tr('Block')} tone={p.blocked ? '' : 'bad'} onSubmit={async () => { await post(`/api/admin/persons/${p.id}/block`, { blocked: !p.blocked, note }); done(p.blocked ? tr('The block is removed.') : tr('The block is set.')); }}>{!p.blocked && <Field label={tr('Reason (only administrators see it)')}><textarea maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} /></Field>}</Form></div>;
}
function Erase({ id, done }: { id: string; done: () => void }) {
  const [c, setC] = useState('');
  return <div className="panel"><Form submit={tr('Erase the data for good')} tone="bad" onSubmit={async () => { await post(`/api/admin/persons/${id}/erase`, { confirm: c }); done(); }}><p>{tr('Name, contact details, topics and the account are erased. Visits stay as anonymous statistics. This cannot be undone.')}</p><Field label={tr('Type DELETE')}><input value={c} onChange={(e) => setC(e.target.value)} /></Field></Form></div>;
}

// ───────────── workshops ─────────────
function Workshops() {
  const [page, setPage] = useState(0), [q, setQ] = useState(''), [open, setOpen] = useState<string | null>(null);
  const [d] = useData<{ rows: Ws[]; total: number; pageSize: number }>(`/api/admin/workshops?page=${page}&q=${encodeURIComponent(q)}`);
  const t = Date.now();
  return (
    <Page title={tr('Sessions and attendance')} actions={<div className="toolbar"><Download base="/api/admin/export/prisustvo" /></div>}>
      <div className="toolbar"><input type="search" aria-label={tr('Search')} placeholder={tr('Name, city or facilitator')} value={q} onChange={(e) => { setQ(e.target.value); setPage(0); }} /></div>
      {!d ? <Wait /> : d.rows.length === 0 ? <Empty text={tr('No sessions. Organizers publish them from the app.')} /> : <>
        <div className="tbl"><table><thead><tr><th>{tr('Date')}</th><th>{tr('Session')}</th><th>{tr('City')}</th><th>{tr('Facilitator')}</th><th className="n">{tr('Visits')}</th><th className="n">{tr('Points')}</th><th>{tr('Status')}</th></tr></thead><tbody>{d.rows.map((w) => <tr key={w.id} className="go" onClick={() => setOpen(w.id)}><td className="num nowrap">{formatDate(w.startsAt)}</td><td><button className="link" onClick={(e) => { e.stopPropagation(); setOpen(w.id); }}>{w.title}</button></td><td>{w.city}</td><td>{w.constellator}</td><td className="n">{w.total}</td><td className="n">{nf(w.points)}</td><td className="nowrap">{w.status === 'cancelled' ? <span className="tag bad">{tr('Cancelled')}</span> : w.endsAt < t ? <span className="tag plain">{tr('Done')}</span> : w.startsAt <= t ? <span className="tag ok">{tr('In progress')}</span> : <span className="tag">{tr('Announced')}</span>}{w.pending > 0 && <> <span className="tag gold">{tr('{0} waiting', [w.pending])}</span></>}{w.open > 0 && w.endsAt < t && <> <span className="tag gold">{tr('{0} without check-out', [w.open])}</span></>}</td></tr>)}</tbody></table></div>
        <Pager page={page} total={d.total} size={d.pageSize} go={setPage} />
      </>}
      {open && <WsSheet id={open} onClose={() => setOpen(null)} />}
    </Page>
  );
}
function WsSheet({ id, onClose }: { id: string; onClose: () => void }) {
  const [d] = useData<{ workshop: Ws; rows: LiveRow[] }>(`/api/admin/workshops/${id}`);
  if (!d) return <Sheet title={tr('Session')} onClose={onClose}><Wait /></Sheet>;
  return <Sheet title={d.workshop.title} onClose={onClose}><div className="stack lg"><p>{formatDay(d.workshop.startsAt)}, {tr('{0} to {1}', [localTime(d.workshop.startsAt), localTime(d.workshop.endsAt)])}. {d.workshop.city}, {d.workshop.venue}. {d.workshop.constellator}.</p><div className="toolbar"><Download base="/api/admin/export/prisustvo" query={`&workshopId=${id}`} /></div>
    {d.rows.length === 0 ? <p className="muted">{tr('No visits recorded.')}</p> : <div className="tbl"><table><thead><tr><th>{tr('Participant')}</th><th>{tr('Arrival time')}</th><th>{tr('Departure time')}</th><th>{tr('Duration')}</th><th className="n">{tr('Points')}</th></tr></thead><tbody>{d.rows.map((r) => <tr key={r.attendanceId}><td>{r.name}{r.reasons.length > 0 && <><br /><span className="small muted">{r.reasons.join(', ')}</span></>}</td><td className="num">{localTime(r.checkIn)}</td><td className="num">{r.checkOut === null ? '…' : localTime(r.checkOut)}</td><td className="num nowrap">{r.checkOut === null ? '' : formatDuration(r.checkOut - r.checkIn)}</td><td className="n">{r.review === 'ok' ? r.points : <span className={`tag ${r.review === 'pending' ? 'gold' : 'bad'}`}>{r.review === 'pending' ? tr('Waiting') : tr('Rejected')}</span>}</td></tr>)}</tbody></table></div>}</div></Sheet>;
}

// ───────────── personal works: assigned here, confirmed by the organizer at the workshop ─────────────
type WorkRow = { id: string; personId: string; name: string; city: string | null; ordinal: number; status: string; workshopId: string | null; workshop: string | null; workshopCity: string | null; date: number | null; topic: string | null; waiver: boolean; arrived: boolean };
type WsPick = { id: string; title: string; city: string; startsAt: number; endsAt: number; constellator: string };
type WorksData = { planned: WorkRow[]; unassigned: WorkRow[]; done: WorkRow[]; doneTotal: number; workshops: WsPick[] };
function AssignForm({ personId, done }: { personId?: string; done: () => void }) {
  const [d] = useData<WorksData>('/api/admin/works');
  const [q, setQ] = useState(''), [hits, setHits] = useState<Person[]>([]), [who, setWho] = useState<Person | null>(null);
  const [ws, setWs] = useState(''), [topic, setTopic] = useState('');
  useEffect(() => {
    if (personId || q.trim().length < 2) { setHits([]); return; }
    let live = true;
    const h = setTimeout(() => { get<{ rows: Person[] }>(`/api/admin/persons?q=${encodeURIComponent(q)}`).then((r) => { if (live) setHits(r.rows.slice(0, 8)); }).catch(toastError); }, 200);
    return () => { live = false; clearTimeout(h); };
  }, [q, personId]);
  if (!d) return <Wait />;
  if (d.workshops.length === 0) return <p className="muted">{tr('No upcoming sessions. Organizers publish them from the app.')}</p>;
  return (
    <Form submit={tr('Give an assignment')} onSubmit={async () => {
      const pid = personId ?? who?.id;
      if (!pid) throw new Error(tr('Choose a participant.'));
      if (!ws) throw new Error(tr('Choose a session.'));
      await post('/api/admin/works', { personId: pid, workshopId: ws, topic: topic.trim() || undefined });
      setWho(null); setQ(''); setTopic(''); done();
    }}>
      {!personId && (who
        ? <div className="item"><span className="grow"><b>{who.firstName} {who.lastName}</b><br /><span className="small muted">{who.city ?? ''} · {formatMemberNo(who.memberNo)}{!who.waiver && ` · ${tr('no signed statement')}`}</span></span><button type="button" className="btn sm ghost" onClick={() => setWho(null)}>{tr('Change')}</button></div>
        : <Field label={tr('Participant')}><input type="search" placeholder={tr('Name, email or member number')} value={q} onChange={(e) => setQ(e.target.value)} />{hits.length > 0 && <div className="list picker">{hits.map((p) => <button type="button" key={p.id} className="rowbtn" onClick={() => setWho(p)}><span className="grow"><b>{p.firstName} {p.lastName}</b> <span className="small muted">{p.city ?? ''} · {p.email ?? formatMemberNo(p.memberNo)}</span></span></button>)}</div>}</Field>)}
      <Field label={tr('Session')}><select value={ws} onChange={(e) => setWs(e.target.value)}><option value="">{tr('Choose a session')}</option>{d.workshops.map((w) => <option key={w.id} value={w.id}>{formatDate(w.startsAt)} {localTime(w.startsAt)}, {w.city}: {w.title} ({w.constellator})</option>)}</select></Field>
      <Field label={tr('Topic (optional)')} hint={tr('Stored encrypted. Only the organizer of that session and administrators see it.')}><textarea maxLength={500} value={topic} onChange={(e) => setTopic(e.target.value)} /></Field>
    </Form>
  );
}
function Works() {
  const [d, reload] = useData<WorksData>('/api/admin/works');
  const [add, setAdd] = useState<string | null | undefined>(undefined);
  const [busy, run] = useAction();
  if (!d) return <Page title={tr('Assignments')}><Wait /></Page>;
  const t = Date.now();
  const cancel = (k: WorkRow) => { if (confirm(tr('Cancel the assignment for {0}?', [k.name]))) void run(async () => { await post(`/api/admin/works/${k.id}/cancel`); reload(); }, tr('The assignment is cancelled.')); };
  const row = (k: WorkRow, actions: boolean) => (
    <tr key={k.id}><td><b>{k.name}</b>{k.topic && <><br /><span className="small muted">{k.topic}</span></>}</td><td>{k.city}</td><td className="n">{k.ordinal}.</td>
      <td>{k.workshop ? <>{k.workshop}, {k.workshopCity}<br /><span className="small muted num">{k.date ? `${formatDate(k.date)} ${localTime(k.date)}` : ''}</span></> : <span className="muted">{tr('Not assigned')}</span>}</td>
      <td className="nowrap">{k.status === 'done' ? <span className="tag ok">{tr('Mark done')}</span> : k.status === 'planned' ? (k.arrived ? <span className="tag ok">{tr('In the room')}</span> : k.date && k.date < t ? <span className="tag gold">{tr('Session in progress')}</span> : <span className="tag">{tr('Planned')}</span>) : <span className="tag plain">{tr('Waiting for a date')}</span>}{!k.waiver && k.status !== 'done' && <> <span className="tag bad">{tr('No statement')}</span></>}</td>
      <td className="nowrap">{actions && k.status === 'waiting' && <button className="btn sm" onClick={() => setAdd(k.personId)}>{tr('Give a session')}</button>}{actions && <button className="btn sm ghost" disabled={busy} onClick={() => cancel(k)}>{tr('Cancel')}</button>}</td></tr>
  );
  const table = (rows: WorkRow[], actions: boolean) => <div className="tbl"><table><thead><tr><th>{tr('Participant')}</th><th>{tr('City')}</th><th className="n">{tr('No.')}</th><th>{tr('Session')}</th><th>{tr('Status')}</th><th /></tr></thead><tbody>{rows.map((k) => row(k, actions))}</tbody></table></div>;
  return (
    <Page title={tr('Assignments')} actions={<button className="btn" onClick={() => setAdd(null)}><Icon name="plus" />{tr('Give an assignment')}</button>}>
      <div className="note"><Icon name="heart" size={20} /><span>{tr('You choose who gets an assignment and at which session. That session\'s organizer marks in the app whether it was done.')}</span></div>
      <div className="kpis"><div><span>{tr('Planned')}</span><b>{nf(d.planned.length)}</b></div><div><span>{tr('Waiting for a date')}</span><b>{nf(d.unassigned.length)}</b><small>{tr('from Excel, or not done')}</small></div><div><span>{tr('Done in total')}</span><b>{nf(d.doneTotal)}</b></div></div>
      <section className="stack"><h2>{tr('Planned')}</h2>{d.planned.length === 0 ? <Empty text={tr('No planned assignments.')} /> : table(d.planned, true)}</section>
      {d.unassigned.length > 0 && <section className="stack"><h2>{tr('Waiting for a date')}</h2>{table(d.unassigned, true)}</section>}
      <section className="stack"><h2>{tr('Done')}</h2>{d.done.length === 0 ? <Empty text={tr('None done yet.')} /> : table(d.done, false)}</section>
      {add !== undefined && <Sheet title={tr('Give an assignment')} onClose={() => setAdd(undefined)}><AssignForm personId={add ?? undefined} done={() => { setAdd(undefined); reload(); toast(tr('The assignment is given. The session organizer sees it in the app.')); }} /></Sheet>}
    </Page>
  );
}

// ───────────── marketing ─────────────
function Marketing() {
  const [days, setDays] = useState(365);
  const [d] = useData<{ sources: Bar[]; cities: (Bar & { people: number })[]; growth: { label: string; n: number }[]; returning: { total: number; again: number | null } }>(`/api/admin/marketing?days=${days}`);
  const total = d?.sources.reduce((s, x) => s + x.n, 0) ?? 0;
  const best = d?.sources.filter((x) => x.label !== 'Bez odgovora')[0];
  return (
    <Page title={tr('Marketing and growth')} actions={<select aria-label={tr(tr('Period'))} style={{ width: 'auto' }} value={days} onChange={(e) => setDays(Number(e.target.value))}><option value={30}>{tr('30 days')}</option><option value={90}>{tr('90 days')}</option><option value={365}>{tr('12 months')}</option><option value={3650}>{tr('All')}</option></select>}>
      {!d ? <Wait /> : <>
        <div className="split even">
          <section className="panel stack"><h2>{best ? tr('Most new people: {0}, {1}%', [best.label, Math.round((best.n / total) * 100)]) : tr('Where new participants come from')}</h2><Bars unit={tr('new participants')} rows={d.sources.map((x) => ({ ...x, label: x.label === 'Bez odgovora' ? tr('No answer') : x.label }))} />{total === 0 && <p className="muted">{tr('No new participants in this period.')}</p>}</section>
          <section className="panel stack"><h2>{tr('Visits by city')}</h2><Bars unit={tr('visits')} rows={d.cities.map((c) => ({ ...c, note: tr('{0}: {1} visits, {2} people', [c.label, c.n, c.people]) }))} />{d.cities.length === 0 && <p className="muted">{tr('No visits in this period.')}</p>}</section>
        </div>
        <section className="panel stack"><h2>{tr('New participants by month')}</h2>{d.growth.length > 0 ? <Columns unit={tr('new')} rows={d.growth.map((g) => ({ label: `${g.label.slice(5)}.${g.label.slice(2, 4)}`, full: `${g.label.slice(5)}/${g.label.slice(0, 4)}`, n: g.n }))} /> : <p className="muted">{tr('No data.')}</p>}</section>
        {d.returning.total > 0 && <p className="muted">{tr('Of {0} people who came in this period, {1} ({2}%) came more than once.', [nf(d.returning.total), nf(d.returning.again ?? 0), Math.round(((d.returning.again ?? 0) / d.returning.total) * 100)])}</p>}
      </>}
    </Page>
  );
}

// ───────────── licences ─────────────
type Lic = { id: string; email: string; name: string; kind: string; active: boolean; grantedAt: number; revokedAt: number | null; workshops: number; registered: boolean };
function Licenses() {
  const [d, reload] = useData<Lic[]>('/api/admin/licenses');
  const [add, setAdd] = useState(false);
  const [f, setF] = useState({ email: '', name: '', kind: 'facilitator' });
  const [busy, run] = useAction();
  const flip = (l: Lic) => { if (l.active && !confirm(tr('Remove access for {0} right away?', [l.name]))) return; void run(async () => { await post(`/api/admin/licenses/${l.id}/active`, { active: !l.active }); reload(); }, l.active ? tr('The staff role was removed.') : tr('The staff role was restored.')); };
  return (
    <Page title={tr('Staff')} actions={<button className="btn" onClick={() => setAdd(true)}><Icon name="plus" />{tr('Add staff')}</button>}>
      {!d ? <Wait /> : d.length === 0 ? <Empty text={tr('Add your first staff member so they can publish sessions.')} /> : <div className="tbl"><table><thead><tr><th>{tr('Full name')}</th><th>Email</th><th>{tr('Role')}</th><th className="n">{tr('Sessions')}</th><th>{tr('Account')}</th><th>{tr('Since')}</th><th>{tr('Access')}</th></tr></thead><tbody>{d.map((l) => <tr key={l.id}><td><b>{l.name}</b></td><td>{l.email}</td><td>{ROLE_LABEL[l.kind] ?? l.kind}</td><td className="n">{l.workshops}</td><td>{l.registered ? tr('Yes') : tr('Not yet')}</td><td className="num nowrap">{formatDate(l.grantedAt)}</td><td><div className="row"><span className={`tag ${l.active ? 'ok' : 'bad'}`}>{l.active ? tr('Active') : tr('Removed')}</span><button className={`btn sm ${l.active ? 'bad' : 'ghost'}`} disabled={busy} onClick={() => flip(l)}>{l.active ? tr('Remove') : tr('Restore')}</button></div></td></tr>)}</tbody></table></div>}
      {add && <Sheet title={tr('New staff member')} onClose={() => setAdd(false)}><Form submit={tr('Add')} onSubmit={async () => { await post('/api/admin/licenses', f); setAdd(false); setF({ email: '', name: '', kind: 'facilitator' }); reload(); toast(tr('The staff role is granted.')); }}>
        <Field label={tr('Email of their app account')}><input type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></Field><Field label={tr('Name participants see')}><input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
        <Field label={tr('Role')}><select value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })}><option value="facilitator">{tr('Facilitator: leads their own sessions')}</option><option value="organizer">{tr('Organizer: publishes and runs their own sessions')}</option><option value="manager">{tr('Manager: runs every session')}</option><option value="checkin">{tr('Check-in: only check-ins at assigned sessions')}</option></select></Field>
      </Form></Sheet>}
    </Page>
  );
}

// ───────────── rules ─────────────
type Settings = { gamification: { streaks: boolean; milestones: number[] }; scale: { points: number[]; dailyCap: number }; tiers: { name: string; from: number }[]; rules: { selfReportExit: boolean; offlineReview: boolean; dupWindowMin: number; earlyCheckInMin: number; lateCheckOutMin: number }; history: { from: number; scale: { points: number[]; dailyCap: number } }[] };
function Rules() {
  const [d, reload] = useData<Settings>('/api/admin/settings');
  return <Page title={tr('Rules')}>{!d ? <Wait /> : <RulesForm key={JSON.stringify(d)} d={d} reload={reload} />}</Page>;
}
const num = (s: string) => Number(s.replace(/\D/g, '')) || 0;
function RulesForm({ d, reload }: { d: Settings; reload: () => void }) {
  const [g, setG] = useState({ streaks: d.gamification?.streaks ?? true, milestones: (d.gamification?.milestones ?? []).join(', ') });
  const [pts, setPts] = useState(d.scale.points), [cap, setCap] = useState(d.scale.dailyCap), [r, setR] = useState(d.rules), [t, setT] = useState(d.tiers);
  const N = (k: 'dupWindowMin' | 'earlyCheckInMin' | 'lateCheckOutMin', label: string, hint?: string) => <Field label={label} hint={hint}><input inputMode="numeric" value={r[k]} onChange={(e) => setR({ ...r, [k]: num(e.target.value) })} /></Field>;
  return <>
    <section className="panel"><Form submit={tr('Save the scale')} onSubmit={async () => { await put('/api/admin/settings/scale', { points: pts, dailyCap: cap }); toast(tr('The new scale applies to sessions that start from now on.')); reload(); }}>
      <h2>{tr('Points per day')}</h2><p className="muted">{tr('Only completed hours count: 3h 46min earns the points for 3 hours. Less than 1 hour earns 0. A change does not alter points from sessions that already started.')}</p>
      <div className="scale">{pts.map((p, i) => <Field key={i} label={i === pts.length - 1 ? tr('{0}h or more', [i + 1]) : `${i + 1}h`}><input inputMode="numeric" value={p} onChange={(e) => setPts(pts.map((x, j) => (j === i ? num(e.target.value) : x)))} /></Field>)}<Field label={tr('Daily maximum')}><input inputMode="numeric" value={cap} onChange={(e) => setCap(num(e.target.value))} /></Field></div>
      <div className="row wrap"><button type="button" className="btn sm ghost" onClick={() => setPts([...pts, pts.at(-1) ?? 0])} disabled={pts.length >= 24}>{tr('Add an hour')}</button><button type="button" className="btn sm ghost" onClick={() => setPts(pts.slice(0, -1))} disabled={pts.length <= 1}>{tr('Remove the last')}</button></div>
    </Form></section>
    <section className="panel"><Form submit={tr('Save achievements')} onSubmit={async () => { await put('/api/admin/settings/gamification', { streaks: g.streaks, milestones: g.milestones.split(/[^0-9]+/).filter(Boolean).map(Number) }); toast(tr('Saved.')); reload(); }}>
      <h2>{tr('Achievements')}</h2>
      <label className="check"><input type="checkbox" checked={g.streaks} onChange={(e) => setG({ ...g, streaks: e.target.checked })} /><span>{tr('Show weekly streaks (weeks in a row with at least one visit)')}</span></label>
      <Field label={tr('Visit milestones')} hint={tr('Numbers separated by commas. Leave empty to switch milestones off.')}><input value={g.milestones} onChange={(e) => setG({ ...g, milestones: e.target.value })} /></Field>
    </Form></section>
    <div className="split even">
      <section className="panel"><Form submit={tr('Save the rules')} onSubmit={async () => { await put('/api/admin/settings/rules', { selfReportExit: r.selfReportExit, offlineReview: r.offlineReview, dupWindowMin: r.dupWindowMin, earlyCheckInMin: r.earlyCheckInMin, lateCheckOutMin: r.lateCheckOutMin }); toast(tr('Saved.')); reload(); }}>
        <h2>{tr('Check-in and check-out')}</h2>
        <label className="check"><input type="checkbox" checked={r.selfReportExit} onChange={(e) => setR({ ...r, selfReportExit: e.target.checked })} /><span>{tr('Participants can send the time of a forgotten check-out themselves (the organizer confirms)')}</span></label>
        <label className="check"><input type="checkbox" checked={r.offlineReview} onChange={(e) => setR({ ...r, offlineReview: e.target.checked })} /><span>{tr('Check-ins and check-outs recorded offline wait for the organizer\'s confirmation')}</span></label>
        <div className="two">{N('earlyCheckInMin', tr('Check-in before the start (min)'))}{N('lateCheckOutMin', tr('Check-out after the end (min)'))}</div>
        {N('dupWindowMin', tr('Double-entry protection (min)'), tr('For this many minutes after check-in, check-out is not possible.'))}
      </Form></section>
      <section className="panel"><Form submit={tr('Save the levels')} onSubmit={async () => { await put('/api/admin/settings/tiers', t); toast(tr('Saved.')); reload(); }}>
        <h2>{tr('Loyalty levels')}</h2>
        {t.map((x, i) => <div key={i} className="two"><Field label={tr('Level {0}', [i + 1])}><input value={x.name} onChange={(e) => setT(t.map((y, j) => (j === i ? { ...y, name: e.target.value } : y)))} /></Field><Field label={tr('From points')}><input inputMode="numeric" value={x.from} disabled={i === 0} onChange={(e) => setT(t.map((y, j) => (j === i ? { ...y, from: num(e.target.value) } : y)))} /></Field></div>)}
        <div className="row wrap"><button type="button" className="btn sm ghost" disabled={t.length >= 8} onClick={() => setT([...t, { name: '', from: (t.at(-1)?.from ?? 0) + 1000 }])}>{tr('Add a level')}</button><button type="button" className="btn sm ghost" disabled={t.length <= 1} onClick={() => setT(t.slice(0, -1))}>{tr('Remove the last')}</button></div>
      </Form></section>
    </div>
  </>;
}

// ───────────── Excel import ─────────────
type Preview = { id: string; fileName: string; create: number; update: number; visits: number; works: number; points: number; problemCount: number; problems: { sheet: string; row: number; column: string; message: string }[]; sample: { name: string; email: string; city: string | null; points: number; visits: number }[] };
function Import() {
  const [p, setP] = useState<Preview | null>(null);
  const [over, setOver] = useState(false);
  const [busy, run] = useAction();
  const [list, reload] = useData<{ id: string; fileName: string; createdAt: number; undoneAt: number | null; summary: { created: number; updated: number; visits: number; works: number; skipped: number } }[]>('/api/admin/imports');
  const input = useRef<HTMLInputElement>(null);
  const send = (file?: File) => { if (file) void run(async () => { const fd = new FormData(); fd.append('file', file); setP(await api('POST', '/api/admin/import/preview', fd, { timeout: 120_000 })); }); };
  return (
    <Page title={tr('Excel import')} actions={<a className="btn ghost" href="/api/admin/import/template" download><Icon name="download" />{tr('Download the template')}</a>}>
      {!p && <div className={`drop ${over ? 'over' : ''}`} onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)} onDrop={(e) => { e.preventDefault(); setOver(false); send(e.dataTransfer.files[0]); }}>
        <Icon name="upload" size={40} /><div><b>{tr('Drop an .xlsx spreadsheet here')}</b><p className="muted">{tr('Sheets: Ucesnici, Prisustvo, Radovi. Nothing is written until you confirm.')}</p></div>
        <button className="btn" disabled={busy} onClick={() => input.current?.click()}>{busy ? <span className="spin" /> : tr('Choose a file')}</button><input ref={input} type="file" hidden accept=".xlsx" onChange={(e) => { send(e.target.files?.[0]); e.target.value = ''; }} />
      </div>}
      {p && <section className="panel stack lg">
        <div className="row wrap"><h2 className="grow">{p.fileName}</h2><button className="btn sm ghost" onClick={() => setP(null)}>{tr('Choose another file')}</button></div>
        <div className="kpis"><div><span>{tr('New participants')}</span><b>{nf(p.create)}</b><small>{tr('{0} already exist', [nf(p.update)])}</small></div><div><span>{tr('Visits')}</span><b>{nf(p.visits)}</b></div><div><span>{tr('Assignments')}</span><b>{nf(p.works)}</b></div><div><span>{tr('Points in total')}</span><b>{nf(p.points)}</b></div></div>
        {p.problemCount > 0 ? <><div className="note bad"><Icon name="warn" size={20} /><span>{tr('Mistakes in the spreadsheet: {0}. Fix them and upload the file again. Nothing was written.', [p.problemCount])}</span></div><div className="tbl"><table><thead><tr><th>{tr('Sheet')}</th><th className="n">{tr('Row')}</th><th>{tr('Column')}</th><th>{tr(tr('Problem'))}</th></tr></thead><tbody>{p.problems.map((x, i) => <tr key={i}><td>{x.sheet}</td><td className="n">{x.row || ''}</td><td>{x.column}</td><td>{x.message}</td></tr>)}</tbody></table></div></>
          : <><div className="note ok"><Icon name="check" size={20} /><span>{tr('The spreadsheet is valid. Participants will see their points as soon as they sign in with the same email.')}</span></div><div className="tbl"><table><thead><tr><th>{tr('Example')}</th><th>Email</th><th>{tr('City')}</th><th className="n">{tr('Visits')}</th><th className="n">{tr('Points')}</th></tr></thead><tbody>{p.sample.map((x) => <tr key={x.email}><td>{x.name}</td><td>{x.email}</td><td>{x.city}</td><td className="n">{x.visits}</td><td className="n">{nf(x.points)}</td></tr>)}</tbody></table></div><button className="btn big" disabled={busy} onClick={() => run(async () => { const r = await post(`/api/admin/import/${p.id}/commit`); setP(null); reload(); toast(tr('Imported: {0} new, {1} updated, {2} visits.', [r.created, r.updated, r.visits])); })}>{tr('Import {0} participants', [nf(p.create + p.update)])}</button></>}
      </section>}
      {list && list.length > 0 && <section className="stack"><h2>{tr('Earlier imports')}</h2><div className="tbl"><table><thead><tr><th>{tr('Date')}</th><th>{tr('File')}</th><th className="n">{tr('New')}</th><th className="n">{tr('Updated')}</th><th className="n">{tr('Visits')}</th><th /></tr></thead><tbody>{list.map((b) => <tr key={b.id}><td className="num nowrap">{formatDate(b.createdAt)} {localTime(b.createdAt)}</td><td>{b.fileName}</td><td className="n">{b.summary.created}</td><td className="n">{b.summary.updated}</td><td className="n">{b.summary.visits}</td><td>{b.undoneAt ? <span className="tag plain">{tr('Undone')}</span> : <button className="btn sm ghost" disabled={busy} onClick={() => { if (confirm(tr('Undo this import? The points and visits imported from this file are deleted.'))) void run(async () => { await post(`/api/admin/imports/${b.id}/undo`); reload(); }, tr('The import is undone.')); }}>{tr('Undo')}</button>}</td></tr>)}</tbody></table></div></section>}
    </Page>
  );
}

// ───────────── audit ─────────────
const ACT: Record<string, string> = {'account.created': "Account opened", 'account.password_reset': "New password", 'consent.gdpr': "GDPR consent", 'consent.waiver': "Statement signed", 'consent.waiver_paper': "Statement on paper", 'person.update': "Details changed", 'person.walkin': "Guest added", 'person.block': "Block set", 'person.unblock': "Block removed", 'person.erased': "Data erased", 'person.phone_viewed': "Phone viewed", 'points.adjust': "Points corrected", 'attendance.edit': "Times changed", 'attendance.confirm': "Check-in confirmed", 'attendance.reject': "Check-in rejected", 'attendance.claim_confirmed': "Check-out confirmed", 'attendance.org_in': "Check-in at the door", 'attendance.org_out': "Check-out at the door", 'attendance.org_out_at': "Manual check-out", 'workshop.create': "Session published", 'workshop.update': "Session changed", 'workshop.codes': "Code changed", 'workshop.cancel': "Session cancelled", 'work.plan': "Assignment planned", 'work.done': "Assignment done", 'work.cancelled': "Assignment cancelled", 'work.waiting': "Assignment not done", 'work.undone': "“Done” undone", 'admin.totp_on': "Two-step sign-in on", 'admin.totp_off': "Two-step sign-in off", 'license.grant': "Staff role granted", 'license.revoke': "Staff role removed", 'license.restore': "Staff role restored", 'scale.change': "Scale changed", 'rules.change': "Rules changed", 'tiers.change': "Levels changed", 'import.commit': "Excel import", 'import.undo': "Import undone", 'export.persons': "Participants exported", 'export.attendance': "Attendance exported", 'organizer.unlock': "Organizer mode unlocked", 'organizer.passkey_added': "Fingerprint or Face ID added", 'admin.login': "Admin sign-in", 'admin.login_failed': "Failed sign-in (code)", 'admin.created': "Admin account opened", 'org.settings': "Organization settings changed"};
function Audit() {
  const [page, setPage] = useState(0);
  const [d] = useData<{ total: number; pageSize: number; chain: { ok: boolean; rows: number; brokenAt: number | null }; rows: { id: number; at: number; actor: string; action: string; target: string | null; detail: Record<string, unknown> }[] }>(`/api/admin/audit?page=${page}`);
  return (
    <Page title={tr('Audit log')}>{!d ? <Wait /> : <>
      <div className={`note ${d.chain.ok ? 'ok' : 'bad'}`}><Icon name={d.chain.ok ? 'shield' : 'warn'} size={20} /><span>{d.chain.ok ? tr('The log is intact: all {0} entries checked.', [nf(d.chain.rows)]) : tr('The log was changed outside the app, from entry {0}.', [d.chain.brokenAt ?? ''])}</span></div>
      <div className="tbl"><table><thead><tr><th>{tr('Time')}</th><th>{tr('Who')}</th><th>{tr('What')}</th><th>{tr('Details')}</th></tr></thead><tbody>{d.rows.map((r) => <tr key={r.id}><td className="num nowrap">{formatDate(r.at)} {localTime(r.at)}</td><td>{r.actor}</td><td>{ACT[r.action] ? tr(ACT[r.action]) : r.action}</td><td className="small muted">{Object.entries(r.detail).map(([k, v]) => `${k}: ${JSON.stringify(v)}`).join(', ')}</td></tr>)}</tbody></table></div>
      <Pager page={page} total={d.total} size={d.pageSize} go={setPage} /></>}
    </Page>
  );
}

// ───────────── my account: two-step sign-in, off at the start ─────────────
function Account() {
  const [me, reload] = useData<{ email: string; totp: boolean; totpRequired: boolean }>('/api/admin/me');
  const [setup, setSetup] = useState<{ secret: string; uri: string } | null>(null);
  const [code, setCode] = useState(''), [pw, setPw] = useState('');
  const [busy, run] = useAction();
  if (!me) return <Page title={tr('My account')}><Wait /></Page>;
  return (
    <Page title={tr('My account')}>
      <section className="panel stack lg">
        <div className="row wrap"><h2 className="grow">{tr('Two-step sign-in')}</h2><span className={`tag ${me.totp ? 'ok' : 'plain'}`}>{me.totp ? tr('On') : tr('Off')}</span></div>
        <p className="muted">{me.totp ? tr('Besides the password, a 6-digit code from an app on your phone is required.') : tr('You sign in with a password only. Before real data goes in, also switch on a code from an app on your phone (Google or Microsoft Authenticator).')}</p>
        {!me.totp && !setup && <button className="btn" disabled={busy} onClick={() => run(async () => setSetup(await post('/api/admin/totp/start')))}><Icon name="shield" />{tr('Switch on two-step sign-in')}</button>}
        {!me.totp && setup && <div className="split even">
          <div className="center stack"><Qr text={setup.uri} size={200} label={tr('QR code for the authenticator app')} /><p className="small muted">{tr('Or type the key by hand:')}</p><code className="num" style={{ wordBreak: 'break-all' }}>{setup.secret}</code></div>
          <Form submit={tr('Confirm and switch on')} onSubmit={async () => { await post('/api/admin/totp/enable', { totp: code }); if (me.totpRequired) { location.hash = 'pregled'; location.reload(); return; } setSetup(null); setCode(''); reload(); toast(tr('Two-step sign-in is on.')); }}>
            <ol className="legal"><li>{tr('Open the authenticator app on your phone and scan the QR code.')}</li><li>{tr('Type the 6-digit code the app shows.')}</li></ol>
            <Field label={tr('Code from the app')}><input inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} /></Field>
          </Form>
        </div>}
        {me.totpRequired && !me.totp && <div className="note gold"><Icon name="shield" size={20} /><span>{tr('Two-step sign-in is required on this server. The other pages open once you switch it on.')}</span></div>}
        {me.totp && !me.totpRequired && <Form submit={tr('Switch off two-step sign-in')} tone="ghost" onSubmit={async () => { await post('/api/admin/totp/disable', { password: pw }); setPw(''); reload(); toast(tr('Two-step sign-in is off.')); }}>
          <Field label={tr('Your password (to confirm)')}><input type="password" autoComplete="current-password" value={pw} onChange={(e) => setPw(e.target.value)} /></Field>
        </Form>}
      </section>
    </Page>
  );
}

// ───────────── programs ─────────────
type Prog = { id: string; name: string; description: string; color: string; archived: boolean; sessions: number };
function Programs() {
  const [d, reload] = useData<Prog[]>('/api/admin/programs');
  const [edit, setEdit] = useState<Prog | 'new' | null>(null);
  const [busy, run] = useAction();
  return (
    <Page title={tr('Programs')} actions={<button className="btn" onClick={() => setEdit('new')}><Icon name="plus" />{tr('New program')}</button>}>
      <div className="note"><Icon name="list" size={20} /><span>{tr('A program groups sessions that belong together, such as a weekly class or a training cohort. Organizers choose the program when they publish, and participants can filter by it.')}</span></div>
      {!d ? <Wait /> : d.length === 0 ? <Empty text={tr('No programs yet.')} /> : <div className="tbl"><table><thead><tr><th>{tr('Name')}</th><th>{tr('Description')}</th><th className="n">{tr('Sessions')}</th><th>{tr('Status')}</th><th /></tr></thead><tbody>{d.map((p) => <tr key={p.id}><td><span className="dotc" style={{ background: p.color }} /> <b>{p.name}</b></td><td className="small muted">{p.description}</td><td className="n">{p.sessions}</td><td>{p.archived ? <span className="tag plain">{tr('Archived')}</span> : <span className="tag ok">{tr('Active')}</span>}</td><td className="nowrap"><button className="btn sm ghost" onClick={() => setEdit(p)}>{tr('Edit')}</button><button className="btn sm ghost" disabled={busy} onClick={() => run(async () => { await patch(`/api/admin/programs/${p.id}`, { archived: !p.archived }); reload(); })}>{p.archived ? tr('Restore') : tr('Archive')}</button></td></tr>)}</tbody></table></div>}
      {edit && <ProgramSheet p={edit === 'new' ? null : edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); reload(); toast(tr('Saved.')); }} />}
    </Page>
  );
}
function ProgramSheet({ p, onClose, onSaved }: { p: Prog | null; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({ name: p?.name ?? '', description: p?.description ?? '', color: p?.color ?? '#2a7a5b' });
  return <Sheet title={p ? tr('Edit program') : tr('New program')} onClose={onClose}><Form submit={tr('Save')} onSubmit={async () => { if (p) await patch(`/api/admin/programs/${p.id}`, f); else await post('/api/admin/programs', f); onSaved(); }}>
    <Field label={tr('Name')}><input value={f.name} maxLength={80} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
    <Field label={tr('Description')}><textarea value={f.description} maxLength={500} onChange={(e) => setF({ ...f, description: e.target.value })} /></Field>
    <Field label={tr('Colour')}><input type="color" value={f.color} onChange={(e) => setF({ ...f, color: e.target.value })} style={{ width: 80, height: 44, padding: 4 }} /></Field>
  </Form></Sheet>;
}

// ───────────── organization: name, time zone, language, wording ─────────────
type OrgSettingsRead = OrgForm & { logo?: string | null };
type OrgForm = { name: string; timezone: string; locale: Locale; color: string; preset: string; tagline: string };
function Organization() {
  const [d] = useData<OrgSettingsRead>('/api/admin/settings/org');
  return <Page title={tr('Organization')}>{!d ? <Wait /> : <OrgEditor d={d} />}<FieldsEditor /><LegalEditor /></Page>;
}
type CField = { id: string; label: string; type: 'text' | 'select' | 'checkbox'; options?: string[]; required: boolean; ask: 'signup' | 'profile' };
function FieldsEditor() {
  const [d, reload] = useData<CField[]>('/api/admin/settings/fields');
  const [list, setList] = useState<CField[] | null>(null);
  const rows = list ?? d;
  if (!rows) return <Wait />;
  const set = (i: number, p: Partial<CField>) => setList(rows.map((x, j) => (j === i ? { ...x, ...p } : x)));
  const key = (label: string, i: number) => (label.toLowerCase().normalize('NFD').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').replace(/^(\d)/, 'f_$1').slice(0, 28) || 'field') + (i ? '' : '');
  return <section className="panel"><Form submit={tr('Save the fields')} onSubmit={async () => { await put('/api/admin/settings/fields', rows.map((x, i) => ({ ...x, id: x.id || key(x.label, i) + '_' + i }))); setList(null); toast(tr('Saved.')); reload(); }}>
    <h2>{tr('Participant fields')}</h2>
    <p className="small muted">{tr('Extra questions for participants, such as T-shirt size or dietary needs. Answers are stored encrypted and appear in the participant export.')}</p>
    {rows.map((x, i) => <div key={i} className="fieldrow">
      <Field label={tr('Question')}><input value={x.label} maxLength={80} onChange={(e) => set(i, { label: e.target.value })} /></Field>
      <Field label={tr('Type')}><select value={x.type} onChange={(e) => set(i, { type: e.target.value as CField['type'] })}><option value="text">{tr('Text')}</option><option value="select">{tr('Choice')}</option><option value="checkbox">{tr('Yes/no')}</option></select></Field>
      {x.type === 'select' && <Field label={tr('Options (comma separated)')}><input value={(x.options ?? []).join(', ')} onChange={(e) => set(i, { options: e.target.value.split(',').map((o) => o.trim()).filter(Boolean) })} /></Field>}
      <Field label={tr('When')}><select value={x.ask} onChange={(e) => set(i, { ask: e.target.value as CField['ask'] })}><option value="signup">{tr('At sign-up')}</option><option value="profile">{tr('Only in the profile')}</option></select></Field>
      <label className="check"><input type="checkbox" checked={x.required} onChange={(e) => set(i, { required: e.target.checked })} /><span>{tr('Required')}</span></label>
      <button type="button" className="btn sm ghost" onClick={() => setList(rows.filter((_, j) => j !== i))}>{tr('Remove the field')}</button>
    </div>)}
    {rows.length < 10 && <div className="row"><button type="button" className="btn sm soft" onClick={() => setList([...rows, { id: '', label: '', type: 'text', required: false, ask: 'profile' }])}>{tr('Add a field')}</button></div>}
  </Form></section>;
}
type LegalDoc = { version: string; title: string; items: string[]; enabled: boolean };
function LegalEditor() {
  const [d, reload] = useData<{ gdpr: LegalDoc; waiver: LegalDoc }>('/api/admin/settings/legal');
  if (!d) return <Wait />;
  return <div className="split even">{(['gdpr', 'waiver'] as const).map((k) => <LegalDocForm key={k + d[k].version} kind={k} doc={d[k]} reload={reload} />)}</div>;
}
function LegalDocForm({ kind, doc, reload }: { kind: 'gdpr' | 'waiver'; doc: LegalDoc; reload: () => void }) {
  const [title, setTitle] = useState(doc.title), [text, setText] = useState(doc.items.join('\n\n')), [enabled, setEnabled] = useState(doc.enabled);
  return <section className="panel"><Form submit={tr('Save the text')} onSubmit={async () => { await put(`/api/admin/settings/legal/${kind}`, { title, items: text.split(/\n\s*\n/), enabled }); toast(tr('Saved.')); reload(); }}>
    <h2>{kind === 'gdpr' ? tr('Privacy consent') : tr('Participant statement')}</h2>
    <p className="small muted">{kind === 'gdpr' ? tr('Accepted at sign-up. When you change it, everyone accepts the new text on their next visit.') : tr('Signed before an assignment. When you change it, people sign the new text again.')} {tr('Version: {0}', [doc.version])}</p>
    {kind === 'waiver' && <label className="check"><input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} /><span>{tr('Ask for a signed statement before assignments')}</span></label>}
    <Field label={tr('Title')}><input value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} /></Field>
    <Field label={tr('Text')} hint={tr('An empty line starts a new paragraph. Have a lawyer check it.')}><textarea rows={10} value={text} onChange={(e) => setText(e.target.value)} /></Field>
  </Form></section>;
}
function OrgEditor({ d }: { d: OrgSettingsRead }) {
  const [f, setF] = useState<OrgForm>({ name: d.name, timezone: d.timezone, locale: d.locale, color: d.color, preset: d.preset, tagline: d.tagline ?? '' });
  const [busy, run] = useAction();
  const file = useRef<HTMLInputElement>(null);
  const readable = readableWithWhite(f.color);
  const zones = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.('timeZone') ?? [d.timezone];
  return (
    <section className="panel"><Form submit={tr('Save')} onSubmit={async () => { await put('/api/admin/settings/org', f); toast(tr('Saved.')); setTimeout(() => location.reload(), 600); }}>
      <Field label={tr('Name of the organization')}><input value={f.name} maxLength={80} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
      <Field label={tr('Line on the sign-in screen')} hint={tr('Leave empty for the default text.')}><input value={f.tagline} maxLength={120} onChange={(e) => setF({ ...f, tagline: e.target.value })} /></Field>
      <div className="two">
        <Field label={tr('Time zone')} hint={tr('Dates, the start of each day and the daily points maximum follow this zone.')}><select value={f.timezone} onChange={(e) => setF({ ...f, timezone: e.target.value })}>{zones.map((z) => <option key={z} value={z}>{z.replace(/_/g, ' ')}</option>)}</select></Field>
        <Field label={tr('Default language')} hint={tr('Everyone can still choose their own language.')}><select value={f.locale} onChange={(e) => setF({ ...f, locale: e.target.value as Locale })}>{LOCALES.map((l) => <option key={l} value={l}>{LOCALE_NAMES[l]}</option>)}</select></Field>
      </div>
      <Field label={tr('Wording')} hint={tr('How the app names sessions, the people who lead them, and staff roles.')}><select value={f.preset} onChange={(e) => setF({ ...f, preset: e.target.value })}>{Object.entries(PRESETS).map(([k, p]) => <option key={k} value={k}>{p.label}</option>)}</select></Field>
      <div className="two">
        <Field label={tr('Accent colour')} hint={readable ? tr('White text stays readable on it.') : tr('Too light: white text would be hard to read. Choose a darker colour.')}><div className="row"><input type="color" value={f.color} onChange={(e) => setF({ ...f, color: e.target.value })} style={{ width: 80, height: 44, padding: 4 }} /><span className="swatch" style={{ background: f.color }}>{tr('Sample')}</span></div></Field>
        <div className="field"><span>{tr('Logo')}</span><div className="row wrap">{d.logo ? <img src={`/api/org/logo?v=${d.logo}`} alt="" width={56} height={56} className="logo-img" /> : <span className="muted small">{tr('The built-in mark is used.')}</span>}
          <button type="button" className="btn sm soft" disabled={busy} onClick={() => file.current?.click()}>{tr('Upload')}</button>{d.logo && <button type="button" className="btn sm ghost" disabled={busy} onClick={() => run(async () => { await api('DELETE', '/api/admin/settings/logo'); location.reload(); })}>{tr('Remove logo')}</button>}
          <input ref={file} type="file" hidden accept="image/png,image/jpeg,image/webp" onChange={(e) => { const x = e.target.files?.[0]; e.target.value = ''; if (x) void run(async () => { const fd = new FormData(); fd.append('file', x); await api('PUT', '/api/admin/settings/logo', fd); location.reload(); }); }} /></div>
          <small>{tr('PNG, JPEG or WebP, at most 256 KB. A square image works best.')}</small></div>
      </div>
    </Form></section>
  );
}

// ───────────── shell ─────────────
const ROLE_LABEL: Record<string, string> = { facilitator: tr('Facilitator'), organizer: tr('Organizer'), manager: tr('Manager'), checkin: tr('Check-in operator') };
const NAV: [string, string, string, () => ReactNode][] = [['pregled', 'home', tr('Overview'), Overview], ['ucesnici', 'user', tr('Participants list'), People], ['radionice', 'calendar', tr('Sessions'), Workshops], ['programi', 'list', tr('Programs'), Programs], ['radovi', 'heart', tr('Assignments'), Works], ['marketing', 'chart', tr('Marketing'), Marketing], ['licence', 'key', tr('Staff'), Licenses], ['pravila', 'gear', tr('Rules'), Rules], ['uvoz', 'upload', tr('Excel import'), Import], ['dnevnik', 'shield', tr('Audit log'), Audit], ['organizacija', 'globe', tr('Organization'), Organization], ['nalog', 'lock', tr('My account'), Account]];
function Login({ onDone }: { onDone: () => void }) {
  const [f, setF] = useState({ email: '', password: '', totp: '' });
  const [needCode, setNeedCode] = useState(false);
  return <div className="login"><div className="panel stack lg"><div className="row" style={{ color: 'var(--brand)' }}><Logo size={44} /><h1>{tr('Administration')}</h1><span className="grow" /><LanguagePicker /></div><Form submit={tr('Sign in')} onSubmit={async () => {
    try { await post('/api/admin/login', { email: f.email, password: f.password, ...(needCode ? { totp: f.totp } : {}) }); onDone(); }
    catch (e) { if (e instanceof ApiError && e.code === 'totp_required') { setNeedCode(true); return; } throw e; }
  }}>
    <Field label="Email"><input type="email" autoComplete="username" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></Field><Field label={tr('Password')}><input type="password" autoComplete="current-password" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} /></Field>
    {needCode && <Field label={tr('Code from your authenticator app')}><input inputMode="numeric" autoComplete="one-time-code" autoFocus maxLength={6} value={f.totp} onChange={(e) => setF({ ...f, totp: e.target.value.replace(/\D/g, '') })} /></Field>}
  </Form></div></div>;
}
function App() {
  const [me, setMe] = useState<{ email: string; brand: string; demo: boolean; totp: boolean; totpRequired: boolean } | null | false>(null);
  const [hash, setHash] = useState(location.hash.slice(1) || 'pregled');
  const load = useCallback(() => { get<any>('/api/admin/me').then((m) => { applyOrg(m.org); setMe(m); }).catch(() => setMe(false)); }, []);
  useEffect(() => { onSignedOut = () => setMe(false); load(); const h = () => { setHash(location.hash.slice(1) || 'pregled'); scrollTo(0, 0); }; addEventListener('hashchange', h); return () => removeEventListener('hashchange', h); }, [load]);
  if (me === null) return <Wait />;
  if (me === false) return <Login onDone={load} />;
  // Required two-step sign-in that is not on yet: only the account page.
  const locked = me.totpRequired && !me.totp;
  const nav = locked ? NAV.filter(([k]) => k === 'nalog') : NAV;
  const View = (nav.find(([k]) => k === hash) ?? nav[0])[3];
  return (
    <div className="adm">
      <nav className="side" aria-label={tr('Main menu')}><div className="brand"><Logo size={32} />{me.brand}{me.demo && <span className="tag gold">{tr('Demo')}</span>}</div>{nav.map(([k, icon, label]) => <a key={k} href={`#${k}`} aria-current={hash === k ? 'page' : undefined}><Icon name={icon} size={20} />{label}</a>)}<div className="foot"><LanguagePicker /><span>{me.email}</span><button className="link" onClick={() => { post('/api/admin/logout').finally(() => setMe(false)); }}>{tr('Sign out')}</button></div></nav>
      <View key={hash} />
    </div>
  );
}
createRoot(document.getElementById('root')!).render(<StrictMode><App /><Toasts /></StrictMode>);
