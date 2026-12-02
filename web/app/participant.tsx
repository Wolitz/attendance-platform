import { type ReactNode, useEffect, useRef, useState } from 'react';
import { tr } from '../ui/i18n.ts';
import { patch, post } from '../ui/api.ts';
import { Empty, Field, TimeInput, Form, Icon, Logo, PhoneInput, Sheet, toast, toastError, useAction } from '../ui/kit.tsx';
import { enablePush, enterCode, type Entry, forgotten, mine, now, openNow, refresh, sendClaim, signOut, takeLinkCode, useNow, useStore } from './store.ts';
import { formatMemberNo } from '../../shared/code.ts';
import { LanguagePicker } from '../ui/language.tsx';
import { type Answers, CustomFields } from './fields.tsx';
import { pointsFor, tierOf } from '../../shared/scoring.ts';
import { DAY, formatDate, formatDay, formatDuration, displayLocale, formatter, HOUR, localDate, localTime, MIN, zonedToUtc } from '../../shared/time.ts';
import { Qr } from '../ui/qr.tsx';
import { Scanner } from './scan.tsx';
import type { ActiveWorkshop } from '../../shared/types.ts';

const PTS = '{n, plural, one {point} other {points}}';

// ───────────── 1. schedule ─────────────
const part = (o: Intl.DateTimeFormatOptions) => (t: number) => formatter(o).format(t).replace('.', '');
const weekday = part({ weekday: 'short' }), month = part({ month: 'short' }), dayNo = part({ day: 'numeric' });

/** Start of the Monday-based week that contains `t`. */
function weekStart(t: number): number {
  const noon = zonedToUtc(localDate(t), '12:00');
  const dow = (new Date(`${localDate(t)}T00:00:00Z`).getUTCDay() + 6) % 7;
  return zonedToUtc(localDate(noon - dow * DAY), '00:00');
}
export function Schedule() {
  const s = useStore();
  const t = useNow(60_000);
  const [city, setCity] = useState(''), [who, setWho] = useState(''), [prog, setProg] = useState('');
  const [, run] = useAction();
  const all = s.snap!.workshops.filter((w) => w.endsAt > t);
  const cities = [...new Set(all.map((w) => w.city))].sort((a, b) => a.localeCompare(b, displayLocale()));
  const people = [...new Map(all.map((w) => [w.constellatorId, w.constellator])).entries()];
  const programs = [...new Map(all.filter((w) => w.programId).map((w) => [w.programId!, w.program!])).entries()];
  const list = all.filter((w) => (!city || w.city === city) && (!who || w.constellatorId === who) && (!prog || w.programId === prog));
  const w0 = weekStart(t), w1 = weekStart(w0 + 8 * DAY), w2 = weekStart(w1 + 8 * DAY);
  const groups: [string, ActiveWorkshop[]][] = [[tr('This week'), list.filter((w) => w.startsAt < w1)], [tr('Next week'), list.filter((w) => w.startsAt >= w1 && w.startsAt < w2)], [tr('Later'), list.filter((w) => w.startsAt >= w2)]];
  const follow = (id: string, on: boolean) => run(async () => {
    await post('/api/me/follow', { licenseId: id, on });
    if (on && s.snap!.pushKey && typeof Notification !== 'undefined' && Notification.permission !== 'denied') await enablePush().catch(() => false);
    await refresh();
  }, on ? tr('You follow this facilitator.') : tr('You no longer follow this facilitator.'));

  return (
    <div className="stack lg">
      <h1>{tr('Session schedule')}</h1>
      <div className="stack">
        {programs.length > 0 && <div className="chips" role="group" aria-label={tr('Program')}><button className="chip" aria-pressed={!prog} onClick={() => setProg('')}>{tr('All programs')}</button>{programs.map(([id, n]) => <button key={id} className="chip" aria-pressed={prog === id} onClick={() => setProg(prog === id ? '' : id)}>{n}</button>)}</div>}
        {cities.length > 1 && <div className="chips" role="group" aria-label={tr('City')}><button className="chip" aria-pressed={!city} onClick={() => setCity('')}>{tr('All cities')}</button>{cities.map((c) => <button key={c} className="chip" aria-pressed={city === c} onClick={() => setCity(city === c ? '' : c)}>{c}</button>)}</div>}
        {people.length > 1 && <div className="chips" role="group" aria-label={tr('Facilitator')}><button className="chip" aria-pressed={!who} onClick={() => setWho('')}>{tr('All facilitators')}</button>{people.map(([id, n]) => <button key={id} className="chip" aria-pressed={who === id} onClick={() => setWho(who === id ? '' : id)}>{n}</button>)}</div>}
      </div>
      {list.length === 0 && <Empty text={city || who || prog ? tr('No sessions match this filter.') : tr('No sessions are announced right now. Follow a facilitator to hear about new ones first.')} />}
      {groups.filter(([, g]) => g.length).map(([title, g]) => (
        <section key={title} className="stack"><h2>{title}</h2>
          {g.map((w) => {
            const following = s.snap!.following.includes(w.constellatorId), m = mine(w.id, s);
            const work = s.snap!.works.some((k) => k.status === 'planned' && k.workshopId === w.id);
            return (
              <article key={w.id} className={`ws ${w.status}`}>
                <div className="day"><span>{weekday(w.startsAt)}</span><b>{dayNo(w.startsAt)}</b><span>{month(w.startsAt)}</span></div>
                <div>
                  <div className="tags">{w.status === 'cancelled' && <span className="tag bad">{tr('Cancelled')}</span>}{w.status === 'published' && w.startsAt <= t && <span className="tag ok">{tr('In progress')}</span>}{work && <span className="tag">{tr('Your assignment')}</span>}{w.program && <span className="tag" style={{ borderLeft: `4px solid ${w.programColor}` }}>{w.program}</span>}{m && m.checkOut === null && <span className="tag ok">{tr('You are checked in')}</span>}</div>
                  <h3>{w.title}</h3>
                  <div className="meta">
                    <div><Icon name="clock" size={18} /><span className="num">{tr('{0} to {1}', [localTime(w.startsAt), localTime(w.endsAt)])}</span></div>
                    <div><Icon name="pin" size={18} /><span><b>{w.city}</b>, {w.venue}{w.address && `, ${w.address}`}</span></div>
                    <div><Icon name="user" size={18} /><span>{w.constellator}</span></div>
                    {w.note && <p className="muted">{w.note}</p>}
                  </div>
                  {w.status === 'published' && <div className="follow"><button className={`btn sm ${following ? 'soft' : 'ghost'}`} aria-pressed={following} onClick={() => follow(w.constellatorId, !following)}><Icon name={following ? 'check' : 'bell'} size={18} />{following ? tr('Following') : tr('Follow the facilitator')}</button></div>}
                </div>
              </article>
            );
          })}
        </section>
      ))}
    </div>
  );
}

// ───────────── the ring: ten seats, one per full hour ─────────────
export function Ring({ ms, seats, children, idle = false }: { ms: number; seats: number; children: ReactNode; idle?: boolean }) {
  const hours = Math.floor(ms / HOUR), frac = Math.min(1, ms / (seats * HOUR));
  const R = 118, C = 2 * Math.PI * 92;
  return (
    <div className="ring">
      <svg viewBox="-140 -140 280 280" aria-hidden="true">
        <circle className="track" r={92} />
        {!idle && <circle className="arc" r={92} strokeDasharray={`${Math.max(0.001, frac) * C} ${C}`} transform="rotate(-90)" />}
        {Array.from({ length: seats }, (_, i) => {
          const a = ((i + 0.5) / seats) * Math.PI * 2 - Math.PI / 2, x = Math.cos(a) * R, y = Math.sin(a) * R;
          const c = `seat ${!idle && i < hours ? 'on' : !idle && i === hours ? 'now' : ''}`;
          return i % 2 ? <rect key={i} className={c} x={x - 13} y={y - 13} width={26} height={26} rx={6} transform={`rotate(${(a * 180) / Math.PI} ${x} ${y})`} /> : <circle key={i} className={c} cx={x} cy={y} r={14} />;
        })}
      </svg>
      <div className="mid">{children}</div>
    </div>
  );
}

// ───────────── 2. check-in and check-out ─────────────
function Keypad({ onDone, busy, error, onForce }: { onDone: (code: string) => void; busy: boolean; error: string; onForce?: () => void }) {
  const [v, setV] = useState('');
  const ref = useRef(onDone);
  ref.current = onDone;
  const press = (d: string) => { if (busy) return; setV((x) => (d === 'del' ? x.slice(0, -1) : x.length < 6 ? x + d : x)); };
  useEffect(() => { if (v.length === 6) ref.current(v); }, [v]);
  useEffect(() => { if (error) setV(''); }, [error]);
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.ctrlKey || e.metaKey || e.altKey) return; if (/^\d$/.test(e.key)) press(e.key); else if (e.key === 'Backspace') press('del'); };
    addEventListener('keydown', k);
    return () => removeEventListener('keydown', k);
  });
  return (
    <div className="stack">
      <div className={`digits ${error ? 'shake' : ''}`} role="img" aria-label={tr('{0} of 6 digits entered', [v.length])}>{Array.from({ length: 6 }, (_, i) => <span key={i} className={i < v.length ? 'full' : i === v.length ? 'next' : ''}>{v[i] ?? ''}</span>)}</div>
      {busy && <div className="row" style={{ justifyContent: 'center' }}><span className="spin" />{tr('Checking')}</div>}
      {error && <div className="note bad" role="alert"><Icon name="warn" size={20} /><div>{error}{onForce && <><br /><button className="link" onClick={onForce}>{tr('It is right: save it and check when there is internet')}</button></>}</div></div>}
      <div className="pad">
        {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((d) => <button key={d} onClick={() => press(d)} disabled={busy}>{d}</button>)}
        <span /><button onClick={() => press('0')} disabled={busy}>0</button><button className="mute" onClick={() => press('del')} aria-label={tr('Delete a digit')}><Icon name="del" size={28} /></button>
      </div>
    </div>
  );
}

function Pass({ e, name, onClose }: { e: Entry; name: string; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const d = ref.current!;
    if (!d.open) d.showModal();
    navigator.vibrate?.(180);
    const t = setTimeout(() => close.current(), 10_000);
    return () => { clearTimeout(t); d.close(); };
  }, [e]);
  const tone = e.review ? 'wait' : e.kind === 'out' ? 'out' : '';
  return (
    <dialog className={`pass ${tone}`} ref={ref} onCancel={(x) => { x.preventDefault(); onClose(); }} aria-label={e.title}>
      <div className="body">
        <svg className="sky" viewBox="-50 -50 100 100" aria-hidden="true">{Array.from({ length: 8 }, (_, i) => { const a = (i / 8) * Math.PI * 2, x = Math.cos(a) * 36, y = Math.sin(a) * 36; return i % 2 ? <rect key={i} x={x - 7} y={y - 7} width={14} height={14} rx={2} fill="currentColor" /> : <circle key={i} cx={x} cy={y} r={8} fill="currentColor" />; })}</svg>
        {e.review ? <p className="big">{tr('Wait for the organizer\'s confirmation')}</p> : <p className="big">{e.title}</p>}
        <p className="who">{name}</p>
        <p className="time">{localTime(e.at)}</p>
        {e.kind === 'in' ? <p className="big">{tr('Checked in at {0}.', [localTime(e.at)]).replace(/\.$/, '')}</p> : e.mine?.checkOut != null && (
          <div className="stats3"><div><b>{formatDuration(e.mine.checkOut - e.mine.checkIn)}</b>{tr('duration')}</div>{!e.review && <div><b>{e.mine.points}</b>{tr(PTS, { n: e.mine.points })}</div>}</div>
        )}
        {e.offline && <p>{tr('Saved on this phone. It will be sent by itself when the internet is back.')}</p>}
      </div>
      <div><div className="bar"><i /></div><button className="btn big" onClick={onClose}>{tr('Close')}</button></div>
    </dialog>
  );
}

export function Poster({ title, number, qr, children, long, onClose, onPrint }: { title: string; number: string; qr?: string; children?: ReactNode; long?: boolean; onClose: () => void; onPrint?: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current!;
    if (!d.open) d.showModal();
    let lock: { release: () => Promise<void> } | undefined;
    void (navigator as any).wakeLock?.request('screen').then((l: any) => { lock = l; }).catch(() => {});
    return () => { d.close(); void lock?.release().catch(() => {}); };
  }, []);
  return (
    <dialog className="poster" ref={ref} onCancel={(e) => { e.preventDefault(); onClose(); }} aria-label={title}>
      <div className="row"><button className="icon-btn" onClick={onClose} aria-label={tr('Close')}><Icon name="x" size={28} /></button><h2 className="grow center">{title}</h2><span style={{ width: 44 }} /></div>
      <div className="body">{qr && <Qr text={qr} size={260} label={tr('QR code for code {0}', [number])} />}<div className={`number ${long ? 'long' : ''}`}>{number}</div>{children}</div>
      {onPrint ? <button className="btn big ghost" onClick={onPrint}><Icon name="print" />{tr('Print')}</button> : <span />}
    </dialog>
  );
}

export function CheckIn() {
  const s = useStore();
  const t = useNow(15_000);
  const [pick, setPick] = useState<string | null>(null);
  const [typing, setTyping] = useState<'in' | 'out' | null>(null);
  const [loose, setLoose] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [force, setForce] = useState('');
  const [pass, setPass] = useState<Entry | null>(null);
  const [number, setNumber] = useState(false);
  const [claim, setClaim] = useState<ActiveWorkshop | null>(null);
  const [scan, setScan] = useState(false);
  const me = s.snap!.me;
  const open = openNow(s, t);
  const inside = open.find((w) => { const m = mine(w.id, s); return m && m.checkOut === null; });
  const w = loose ? null : open.find((x) => x.id === pick) ?? inside ?? open.find((x) => !mine(x.id, s)) ?? open[0] ?? null;
  const m = w ? mine(w.id, s) : null;
  const lost = forgotten(s, t).filter((x) => x.id !== w?.id);
  const seats = s.snap!.scale.points.length;
  // Arrived at a workshop this phone has not heard about yet: the next code is for leaving.
  const looseIn = s.queue.filter((e) => e.type === 'checkin' && e.workshopId === null).length > s.queue.filter((e) => e.type === 'checkout' && e.workshopId === null).length;

  async function submit(code: string, forced = false, kind = typing!, at = w, tappedAt?: number) {
    setBusy(true); setError('');
    try {
      const e = await enterCode(kind, at, code, forced, tappedAt);
      if (e.ok) { setPass(e); setTyping(null); setForce(''); setLoose(false); }
      else { setTyping(kind); setLoose(!at); setForce(e.canForce ? code : ''); setError(e.text); navigator.vibrate?.([60, 40, 60]); }
    } catch (x) { setTyping(kind); setLoose(!at); setError(x instanceof Error ? x.message : tr('Not saved. Please try again.')); }
    finally { setBusy(false); }
  }
  /** A scanned or linked code: arriving or leaving follows from where you are now. */
  const scanned = (code: string, tappedAt?: number) => {
    setScan(false);
    const here = w ? mine(w.id, s) : null;
    const kind = w ? (here && here.checkOut === null ? 'out' : 'in') : looseIn ? 'out' : 'in';
    void submit(code, false, kind, w, tappedAt);
  };
  const link = useRef(scanned);
  link.current = scanned;
  useEffect(() => { const k = takeLinkCode(); if (k) link.current(k.code, k.at); }, []);
  const stop = () => { setTyping(null); setError(''); setForce(''); setLoose(false); };
  const next = s.snap!.workshops.find((x) => x.status === 'published' && x.startsAt > t);

  return (
    <div className="stack lg">
      {pass && <Pass e={pass} name={`${me.firstName} ${me.lastName}`} onClose={() => setPass(null)} />}
      {number && <Poster title={tr('My number')} number={formatMemberNo(me.memberNo)} long onClose={() => setNumber(false)}><p><b>{me.firstName} {me.lastName}</b></p><p>{tr('Show or tell the number to the organizer.')}</p></Poster>}
      {claim && <ClaimSheet w={claim} onClose={() => setClaim(null)} />}
      {scan && <Scanner onCode={scanned} onClose={() => setScan(false)} />}

      {typing ? (
        <>
          <div className="row"><button className="icon-btn" onClick={stop} aria-label={tr('Back')}><Icon name="back" /></button><div className="grow"><h1>{typing === 'in' ? tr('Check-in code') : tr('Check-out code')}</h1><p className="muted">{w ? `${w.title}, ${w.city}` : tr('Enter the code you see in the room.')}</p></div></div>
          <Keypad onDone={(c) => void submit(c)} busy={busy} error={error} onForce={force ? () => void submit(force, true) : undefined} />
          <button className="btn big ghost" onClick={() => setScan(true)} disabled={busy}><Icon name="qr" />{tr('Scan QR code')}</button>
        </>
      ) : w ? (
        <>
          {open.length > 1 && <div className="chips">{open.map((x) => <button key={x.id} className="chip" aria-pressed={x.id === w.id} onClick={() => setPick(x.id)}>{x.title}, {x.city}</button>)}</div>}
          <div className="center"><h1>{w.title}</h1><p className="muted">{w.city}, {w.venue}</p></div>
          {!m && <Ring ms={0} seats={seats} idle><span>{tr('today')}</span><b>{localTime(w.startsAt)}</b><span>{tr('to {0}', [localTime(w.endsAt)])}</span></Ring>}
          {m && m.checkOut === null && <Ring ms={t - m.checkIn} seats={seats}><span>{tr('you are in')}</span><b>{formatDuration(Math.max(0, t - m.checkIn)).replace(' min', 'm').replace('min', 'm')}</b><span>{tr('since {0}', [localTime(m.checkIn)])}</span></Ring>}
          {m && m.checkOut !== null && <Ring ms={m.checkOut - m.checkIn} seats={seats}><span>{m.review === 'ok' ? tr('earned') : tr('waiting for confirmation')}</span><b>{m.points}</b><span>{tr(PTS, { n: m.points })}</span></Ring>}
          {m && m.checkOut === null && m.review === 'ok' && <p className="center muted">{tr('If you left now:')} <b className="num">{pointsFor(t - m.checkIn, s.snap!.scale)} {tr(PTS, { n: pointsFor(t - m.checkIn, s.snap!.scale) })}</b></p>}
          {m && m.checkOut !== null && <p className="center muted num">{tr('{0} to {1}', [localTime(m.checkIn), localTime(m.checkOut)])}, {formatDuration(m.checkOut - m.checkIn)}</p>}
          {m?.review === 'pending' && <div className="note gold"><Icon name="clock" size={20} /><span>{tr('The organizer needs to confirm this check-in. Please see them.')}</span></div>}
          {m?.review === 'rejected' && <div className="note bad"><Icon name="warn" size={20} /><span>{tr('The organizer did not accept this check-in.')}</span></div>}
          {m?.pending && <div className="note gold"><Icon name="offline" size={20} /><span>{tr('Saved on this phone. It is sent as soon as the internet is back.')}</span></div>}
          {!m && <div className="two-btn wide-first"><button className="btn big" onClick={() => setTyping('in')}>{tr('Check in')}</button><button className="btn big soft" aria-label={tr('Scan QR code')} onClick={() => setScan(true)}><Icon name="qr" />QR</button></div>}
          {m && m.checkOut === null && <div className="two-btn wide-first"><button className="btn big" onClick={() => { const wait = m.checkIn + s.snap!.rules.dupWindowMin * MIN - t; if (wait > 0) toast(tr('You have just checked in. You can check out in {0} min.', [Math.ceil(wait / MIN)]), true); else setTyping('out'); }}>{tr('Check out')}</button><button className="btn big soft" aria-label={tr('Scan QR code')} onClick={() => setScan(true)}><Icon name="qr" />QR</button></div>}
          {m && m.checkOut === null && m.claim !== null && <div className="note"><Icon name="clock" size={20} /><span>{tr('You sent the check-out time {0}. Waiting for confirmation.', [localTime(m.claim)])}</span></div>}
        </>
      ) : (
        <>
          <div className="center"><h1>{tr('Arrival')}</h1><p className="muted">{next ? tr('Next session: {0} at {1}, {2}', [formatDay(next.startsAt), localTime(next.startsAt), next.city]) : tr('No session is in progress right now.')}</p></div>
          <Ring ms={0} seats={seats} idle><Logo size={72} /></Ring>
          <p className="center muted">{next && next.startsAt - t < DAY ? tr('Check-in opens at {0}.', [localTime(next.startsAt - s.snap!.rules.earlyCheckInMin * MIN)]) : tr('When the session starts, enter the code from the room here.')}</p>
          {looseIn && <div className="note gold"><Icon name="offline" size={20} /><span>{tr('Your arrival is saved on this phone. The session will be recognised from the code when the internet is back.')}</span></div>}
          <div className="two-btn wide-first"><button className="btn big soft" onClick={() => { setLoose(true); setTyping(looseIn ? 'out' : 'in'); }}>{looseIn ? tr('Check out') : tr('I am in the room and have a code')}</button><button className="btn big soft" aria-label={tr('Scan QR code')} onClick={() => setScan(true)}><Icon name="qr" />QR</button></div>
        </>
      )}

      {!typing && (
        <div className="stack">
          {lost.map((x) => { const mm = mine(x.id, s)!; return (
            <div key={x.id} className="panel stack"><h3>{tr('Forgot to check out?')}</h3><p className="muted">{tr('{0}, {1}. Checked in at {2}; no check-out recorded.', [x.title, formatDay(x.startsAt), localTime(mm.checkIn)])}</p>
              {mm.claim !== null ? <span className="tag gold">{tr('Sent {0}, waiting for confirmation', [localTime(mm.claim)])}</span> : s.snap!.rules.selfReportExit ? <button className="btn soft" onClick={() => setClaim(x)}>{tr('Send your check-out time')}</button> : <p>{tr('Please see the organizer.')}</p>}
            </div>); })}
          <button className="btn big ghost" onClick={() => setNumber(true)}><Icon name="badge" />{tr('My number')}</button>
        </div>
      )}
    </div>
  );
}

function ClaimSheet({ w, onClose }: { w: ActiveWorkshop; onClose: () => void }) {
  const m = mine(w.id)!;
  const [time, setTime] = useState('');
  return (
    <Sheet title={tr('Send your check-out time')} onClose={onClose}>
      <Form submit={tr('Send to the organizer')} onSubmit={async () => { if (!time) throw new Error(tr('Enter the time.')); await sendClaim(w.id, time); toast(tr('The time is saved and waits for the organizer\'s confirmation.')); onClose(); }}>
        <p>{tr('{0}, {1}. You checked in at {2}.', [w.title, formatDay(w.startsAt), localTime(m.checkIn)])}</p>
        <Field label={tr('What time did you leave?')}><TimeInput value={time} onChange={setTime} required /></Field>
      </Form>
    </Sheet>
  );
}

// ───────────── 3. profile ─────────────
export const ordinal = (n: number) => tr('Assignment {0}', [n]);

export function Profile({ onOrganizer }: { onOrganizer: () => void }) {
  const s = useStore();
  const snap = s.snap!, me = snap.me;
  const [sheet, setSheet] = useState<'waiver' | 'edit' | 'delete' | 'install' | null>(null);
  const [, run] = useAction();
  const t = tierOf(snap.totalPoints, snap.tiers);
  const pct = t.next ? ((snap.totalPoints - t.current.from) / (t.next.from - t.current.from)) * 100 : 100;
  // Personal works are assigned by the administrator, so the section shows only once there is one.
  const works = snap.works.filter((k) => k.status !== 'waiting');
  const needsWaiver = !me.waiver && works.some((k) => k.status === 'planned');

  return (
    <div className="stack lg">
      <h1>{me.firstName} {me.lastName}</h1>
      <section className="hero" aria-label={tr('Points')}>
        <div className="pts"><b>{snap.totalPoints.toLocaleString(displayLocale())}</b><span>{tr(PTS, { n: snap.totalPoints })}</span></div>
        <div className="meter" role="img" aria-label={t.next ? tr('{0} more points to {1}', [t.missing, t.next.name]) : tr('Highest level')}><i style={{ width: `${Math.max(2, pct)}%` }} /></div>
        <div className="foot"><span><b>{t.current.name}</b></span><span>{t.next ? tr('{0} more to “{1}”', [t.missing, t.next.name]) : tr('highest level')}</span></div>
        <div className="foot"><span>{tr('Visits:')} <b>{snap.visits}</b></span><span className="num">{tr('My number:')} <b>{formatMemberNo(me.memberNo)}</b></span></div>
      </section>

      {(snap.engagement?.streak || snap.engagement?.milestones) && <section className="panel stack" aria-label={tr('Achievements')}>
        <h2>{tr('Achievements')}</h2>
        {snap.engagement.streak && <p className="streak"><b className="num">{snap.engagement.streak.current}</b> <span>{tr('{n, plural, one {week in a row} other {weeks in a row}}', { n: snap.engagement.streak.current })}</span>{snap.engagement.streak.best > snap.engagement.streak.current && <span className="small muted"> · {tr('best: {0}', [snap.engagement.streak.best])}</span>}</p>}
        {snap.engagement.milestones && <div className="chips" style={{ flexWrap: 'wrap', overflow: 'visible' }}>{snap.engagement.milestones.all.map((n) => <span key={n} className={`chip mile ${snap.engagement.milestones!.reached.includes(n) ? 'on' : ''}`} aria-label={tr('{n, plural, one {# visit} other {# visits}}', { n })}>{snap.engagement.milestones!.reached.includes(n) && <Icon name="check" size={16} />}{tr('{n, plural, one {# visit} other {# visits}}', { n })}</span>)}</div>}
        {snap.engagement.milestones?.next && <p className="small muted">{tr('{0} more to the next milestone.', [snap.engagement.milestones.next - snap.visits])}</p>}
      </section>}

      {snap.certificates?.length > 0 && <section className="panel stack" aria-label={tr('Certificates')}>
        <h2>{tr('Certificates')}</h2>
        <div className="list">{snap.certificates.map((x) => <div key={x.id} className="item"><span className="grow">{x.title}{x.program && `, ${x.program}`}<br /><span className="small muted num">{formatDuration(x.minutes * MIN)} · {tr('{n, plural, one {# session} other {# sessions}}', { n: x.sessions })}</span></span>{x.revoked ? <span className="tag">{tr('Withdrawn')}</span> : <a className="btn sm soft" href={`/c/${x.code}`} target="_blank" rel="noopener">{tr('Open')}</a>}</div>)}</div>
        <p className="small muted">{tr('Open a certificate to print it, save it as PDF or share its link. Anyone with the link can check it.')}</p>
      </section>}

      {snap.organizer && <button className="btn big soft" onClick={onOrganizer}><Icon name="swap" />{tr('Switch to organizer mode')}</button>}

      {works.length > 0 && <section className="panel stack">
        <h2>{tr('Assignment')}</h2>
        {needsWaiver && <div className="note gold"><Icon name="warn" size={20} /><span>{tr('Sign the statement of responsibility before your assignment.')} <button className="link" disabled={s.offline} onClick={() => setSheet('waiver')}>{tr('Read and sign')}</button></span></div>}
        {(
          <ol className="path" aria-label={tr('My assignments')}>
            {works.map((k) => (
              <li key={k.id} className={k.status}><span className="dot">{k.status === 'done' ? <Icon name="check" size={18} /> : k.ordinal}</span>
                <div><b>{ordinal(k.ordinal)}</b> <span className={`tag ${k.status === 'done' ? 'ok' : k.status === 'planned' ? 'gold' : ''}`}>{k.status === 'done' ? tr('Done') : k.status === 'planned' ? tr('Planned') : tr('Waiting')}</span>
                  <p className="small muted">{k.status === 'done' ? (k.date ? formatDate(k.date) : '') : k.status === 'planned' ? `${k.workshopTitle}, ${k.workshopCity}, ${k.date ? formatDay(k.date) : ''}` : ''}</p></div></li>
            ))}
          </ol>
        )}
      </section>}

      <section className="panel stack">
        <h2>{tr('Attendance history')}</h2>
        {snap.attendance.length === 0 && <p className="muted">{tr('No visits yet. The first is recorded as soon as you enter the code at a session.')}</p>}
        <div className="list">
          {snap.attendance.map((a) => (
            <div key={a.id} className="visit"><b>{a.title}</b><span className="pts num">{a.review === 'ok' && a.checkOut !== null ? `+${a.points}` : ''}</span>
              <span className="small muted num">{formatDate(a.checkIn)} {a.city}</span><span className="small muted num nowrap">{tr('{0} to {1}', [localTime(a.checkIn), a.checkOut === null ? '…' : localTime(a.checkOut)])}</span>
              <span className="small muted">{a.checkOut === null ? tr('No check-out recorded') : tr('Total {0}', [formatDuration(a.checkOut - a.checkIn)])}</span>{a.review !== 'ok' && <span className={`tag ${a.review === 'pending' ? 'gold' : 'bad'}`}>{a.review === 'pending' ? tr('Waiting for confirmation') : tr('Not accepted')}</span>}
            </div>
          ))}
        </div>
      </section>

      <section className="panel">
        <h2>{tr('Settings')}</h2>
        <div className="list" style={{ marginTop: 6 }}>
          {!matchMedia('(display-mode: standalone)').matches && <button className="rowbtn" onClick={() => setSheet('install')}><Icon name="plus" /><span className="grow">{tr('Add to home screen')}<br /><span className="small muted">{tr('Works more reliably offline')}</span></span><Icon name="chev" /></button>}
          <label className="rowbtn"><Icon name="globe" /><span className="grow">{tr('Language')}</span><LanguagePicker /></label>
          <button className="rowbtn" onClick={() => setSheet('edit')}><Icon name="edit" /><span className="grow">{tr('My details')}<br /><span className="small muted">{me.email}</span></span><Icon name="chev" /></button>
          {snap.pushKey && 'Notification' in window && <button className="rowbtn" onClick={() => void run(async () => { if (!(await enablePush())) throw new Error(tr('Notifications are not allowed in the phone settings.')); }, tr('Notifications are on.'))}><Icon name="bell" /><span className="grow">{tr('Notifications about new sessions')}</span><Icon name="chev" /></button>}
          <a className="rowbtn" href="/api/me/export" download style={{ color: 'inherit', textDecoration: 'none' }}><Icon name="download" /><span className="grow">{tr('Download my data')}</span><Icon name="chev" /></a>
          <button className="rowbtn" onClick={() => void run(async () => { await post('/api/auth/logout-all'); await refresh(); })}><Icon name="shield" /><span className="grow">{tr('Sign out on all devices')}</span><Icon name="chev" /></button>
          <button className="rowbtn" onClick={() => { if (!s.queue.length || confirm(tr('There are unsent records on this phone. They will be sent when you sign in again. Sign out?'))) void signOut().catch(toastError); }}><Icon name="out" /><span className="grow">{tr('Sign out')}</span></button>
          <button className="rowbtn" onClick={() => setSheet('delete')} style={{ color: 'var(--bad)' }}><Icon name="x" /><span className="grow">{tr('Delete account')}</span></button>
        </div>
      </section>

      {sheet === 'waiver' && <WaiverSheet onClose={() => setSheet(null)} />}
      {sheet === 'install' && <InstallSheet onClose={() => setSheet(null)} />}
      {sheet === 'edit' && <EditSheet onClose={() => setSheet(null)} />}
      {sheet === 'delete' && <DeleteSheet onClose={() => setSheet(null)} />}
    </div>
  );
}

/** Chrome on Android offers a real install button; Safari on iPhone has to be explained. */
let installPrompt: { prompt: () => Promise<unknown> } | null = null;
addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installPrompt = e as unknown as typeof installPrompt; });
function InstallSheet({ onClose }: { onClose: () => void }) {
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent);
  return (
    <Sheet title={tr('Add to home screen')} onClose={onClose}>
      <div className="stack lg">
        <p>{tr('The app gets its own icon, opens without internet, and saved records stay on the phone.')}</p>
        {installPrompt ? <button className="btn big" onClick={() => { void installPrompt!.prompt(); onClose(); }}>{tr('Install')}</button>
          : <ol className="legal">{(ios ? ['Open this page in Safari.', 'Tap the Share button (a square with an arrow).', 'Choose “Add to Home Screen”.'] : ['Open the browser menu (three dots).', 'Choose “Install app” or “Add to Home screen”.']).map((x) => <li key={x}>{tr(x)}</li>)}</ol>}
      </div>
    </Sheet>
  );
}

function WaiverSheet({ onClose }: { onClose: () => void }) {
  const me = useStore().snap!.me, doc = useStore().snap!.legal.waiver;
  const [ok, setOk] = useState(false), [sig, setSig] = useState('');
  return (
    <Sheet title={doc.title} onClose={onClose}>
      <Form submit={tr('I sign')} onSubmit={async () => { if (!ok) throw new Error(tr('Confirm that you accept the statement.')); await post('/api/me/waiver', { accepted: true, signature: sig }); await refresh(); toast(tr('The statement is signed.')); onClose(); }}>
        <ol className="legal">{doc.items.map((x) => <li key={x}>{x}</li>)}</ol>
        <label className="check"><input type="checkbox" checked={ok} onChange={(e) => setOk(e.target.checked)} /><span>{tr('I have read and accept the statement.')}</span></label>
        <Field label={tr('Signature: first and last name')}><input value={sig} placeholder={`${me.firstName} ${me.lastName}`} onChange={(e) => setSig(e.target.value)} /></Field>
      </Form>
    </Sheet>
  );
}
function EditSheet({ onClose }: { onClose: () => void }) {
  const me = useStore().snap!.me;
  const fields = useStore().snap!.fields ?? [];
  const [custom, setCustom] = useState<Answers>(me.custom ?? {});
  const [f, setF] = useState({ firstName: me.firstName, lastName: me.lastName, phone: me.phone ?? '', city: me.city ?? '' });
  return (
    <Sheet title={tr('My details')} onClose={onClose}>
      <Form submit={tr('Save')} onSubmit={async () => { if (!f.phone) throw new Error(tr('Enter a valid phone number.')); await patch('/api/me/profile', { ...f, ...(fields.length ? { custom } : {}) }); await refresh(); toast(tr('Saved.')); onClose(); }}>
        <div className="two"><Field label={tr('First name')}><input value={f.firstName} onChange={(e) => setF({ ...f, firstName: e.target.value })} /></Field><Field label={tr('Last name')}><input value={f.lastName} onChange={(e) => setF({ ...f, lastName: e.target.value })} /></Field></div>
        <div className="field"><span>{tr('Phone')}</span><PhoneInput value={f.phone} onChange={(phone) => setF({ ...f, phone })} /></div>
        <Field label={tr('City')}><input value={f.city} onChange={(e) => setF({ ...f, city: e.target.value })} /></Field>
        <CustomFields fields={fields} value={custom} onChange={setCustom} />
      </Form>
    </Sheet>
  );
}
function DeleteSheet({ onClose }: { onClose: () => void }) {
  const [confirm, setConfirm] = useState(''), [password, setPassword] = useState('');
  return (
    <Sheet title={tr('Delete account')} onClose={onClose}>
      <Form submit={tr('Delete for good')} tone="bad" onSubmit={async () => { await post('/api/me/delete', { confirm, password }); await refresh(); }}>
        <p>{tr('Your name, contact details, points, topics and consents are deleted. This cannot be undone.')}</p>
        <Field label={tr('Password')} hint={tr('If you sign in with Google or Apple, leave this empty.')}><input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} /></Field>
        <Field label={tr('Type DELETE')}><input value={confirm} onChange={(e) => setConfirm(e.target.value)} /></Field>
      </Form>
    </Sheet>
  );
}
export { now };
