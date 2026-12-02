import { useEffect, useState } from 'react';
import { tr } from '../ui/i18n.ts';
import { can } from '../../shared/roles.ts';
import { get, patch, post } from '../ui/api.ts';
import { codeLink, Qr } from '../ui/qr.tsx';
import { Empty, Field, TimeInput, Form, Icon, PhoneInput, Sheet, toast, toastError, useAction } from '../ui/kit.tsx';
import { addPasskey, liveFor, now, orgAct, orgActMany, refreshOrg, searchPeople, unlockSavedOffline, unlockWithPasskey, unlockWithPassword, useNow, useStore } from './store.ts';
import { ordinal, Poster } from './participant.tsx';
import { formatMemberNo, ROTATE_STEP, rotatingCode, stepAt } from '../../shared/code.ts';
import { DAY, formatDate, formatDay, formatDuration, HOUR, localDate, localTime } from '../../shared/time.ts';

const PTS = '{n, plural, one {point} other {points}}';
const spaced = (k: string) => `${k.slice(0, 3)} ${k.slice(3)}`;
import type { LiveRow, OrgWorkshop, RosterPerson } from '../../shared/types.ts';

export function Unlock({ onClose }: { onClose: () => void }) {
  const s = useStore();
  const o = s.snap!.organizer!;
  const [pw, setPw] = useState('');
  const [busy, run] = useAction();
  const simple = s.offline && !o.hasPasskey;
  return (
    <Sheet title={tr('Organizer mode')} onClose={onClose}>
      <div className="stack lg">
        {o.hasPasskey && <button className="btn big" disabled={busy} onClick={() => run(async () => { await unlockWithPasskey(); onClose(); })}><Icon name="face" />{tr('Unlock with face or fingerprint')}</button>}
        {simple && (
          <Form submit={tr('Open saved data')} onSubmit={async () => { await unlockSavedOffline(pw); onClose(); }}>
            <Field label={tr('Your password')} hint={tr('Offline: checked on this phone.')}><input type="password" autoComplete="current-password" value={pw} onChange={(e) => setPw(e.target.value)} /></Field>
          </Form>
        )}
        {!s.offline && o.hasPassword && (
          <Form submit={tr('Unlock with password')} tone={o.hasPasskey ? 'ghost' : ''} onSubmit={async () => { await unlockWithPassword(pw); onClose(); }}>
            <Field label={tr('Your password')}><input type="password" autoComplete="current-password" value={pw} onChange={(e) => setPw(e.target.value)} /></Field>
          </Form>
        )}
        {!s.offline && !o.hasPasskey && !o.hasPassword && <button className="btn big" disabled={busy} onClick={() => run(async () => { await addPasskey(); await unlockWithPasskey(); onClose(); })}><Icon name="face" />{tr('Set up Face ID or fingerprint')}</button>}
        <p className="small muted">{tr('Unlocked for 16 hours, or until the app has been in the background for 10 minutes.')}</p>
      </div>
    </Sheet>
  );
}

/** The workshop being worked on: today's, or the nearest one. */
function usePicked() {
  const s = useStore();
  const t = useNow(60_000);
  const [pick, setPick] = useState<string | null>(null);
  const list = (s.org?.workshops ?? []).filter((w) => w.status === 'published' && w.startsAt < t + DAY && w.endsAt > t - 3 * DAY).sort((a, b) => a.startsAt - b.startsAt);
  const w = list.find((x) => x.id === pick) ?? list.find((x) => x.startsAt - 3 * HOUR <= t && x.endsAt + 8 * HOUR >= t) ?? list.find((x) => x.startsAt > t) ?? list.at(-1) ?? null;
  return { list, w, setPick, t };
}
function Picker({ list, w, setPick }: ReturnType<typeof usePicked>) {
  return list.length > 1 ? <div className="chips">{list.map((x) => <button key={x.id} className="chip" aria-pressed={x.id === w?.id} onClick={() => setPick(x.id)}>{x.city}, {formatDate(x.startsAt)}</button>)}</div> : null;
}
/**
 * The code to show now: the fixed one, or the rotating one. The rotating code is worked out on this phone
 * with the server-corrected clock, so it keeps changing offline too.
 */
function useShownCode(w: OrgWorkshop): { code: string; left: number | null } {
  const [shown, setShown] = useState<{ code: string; left: number | null }>({ code: w.rotateKey ? '' : w.code, left: null });
  useEffect(() => {
    if (!w.rotateKey) { setShown({ code: w.code, left: null }); return; }
    let alive = true, last = -1, code = '';
    const tick = async () => {
      const t = now(), st = stepAt(t);
      if (st !== last) { last = st; code = await rotatingCode(w.rotateKey!, st); }
      if (alive) setShown({ code, left: Math.ceil((ROTATE_STEP - (t % ROTATE_STEP)) / 1000) });
    };
    void tick();
    const id = setInterval(() => void tick(), 1000);
    return () => { alive = false; clearInterval(id); };
  }, [w.rotateKey, w.code]);
  return shown;
}
function Countdown({ left }: { left: number | null }) {
  if (left === null) return null;
  return <span className="countdown" role="timer" aria-label={tr('New code in {0} s', [left])}><span style={{ width: `${(left / (ROTATE_STEP / 1000)) * 100}%` }} /></span>;
}
function CodePoster({ w, kind, onClose }: { w: OrgWorkshop; kind: 'in' | 'out'; onClose: () => void }) {
  const live = useShownCode(w);
  const fixedExit = kind === 'out' && !!w.exitCode;
  const code = fixedExit ? w.exitCode! : live.code;
  const left = fixedExit ? null : live.left;
  if (!code) return null;
  return <Poster title={kind === 'out' ? tr('Check-out code') : w.exitCode ? tr('Check-in code') : tr('Session code')} number={spaced(code)} qr={codeLink(code)} onClose={onClose} onPrint={left === null ? () => print() : undefined}>{left !== null && <><Countdown left={left} /><p className="small">{tr('The code changes every 30 seconds. A photo of the QR code soon stops working.')}</p></>}<p><b>{w.title}</b>, {w.city}</p><p>{kind === 'out' ? tr('Scan the QR code, or choose “Check out” in the app and enter the code.') : tr('Scan the QR code, or choose “Check in” in the app and enter the code.')}</p></Poster>;
}

// ───────────── tab 1: live ─────────────
export function Live() {
  const s = useStore();
  const p = usePicked();
  const { w, t } = p;
  const [poster, setPoster] = useState<'in' | 'out' | null>(null);
  const [codes, setCodes] = useState(false);
  const [row, setRow] = useState<LiveRow | null>(null);
  const [busy, run] = useAction();
  if (!w) return <Empty text={tr('No session today or tomorrow. Publish one in the Sessions tab.')} />;
  const rows = liveFor(s, w), works = s.org!.live[w.id]?.works ?? [];
  const open = rows.filter((r) => r.checkOut === null && r.review !== 'rejected');
  const attention = rows.filter((r) => r.review === 'pending' || (r.claim !== null && r.checkOut === null));
  const act = (fn: () => Promise<unknown>, msg: string) => run(async () => { await fn(); await refreshOrg(); }, msg);

  return (
    <div className="stack lg">
      <Picker {...p} />
      <div><h1>{w.title}</h1><p className="muted">{w.city}, {w.venue}, {formatDay(w.startsAt)}, {tr('{0} to {1}', [localTime(w.startsAt), localTime(w.endsAt)])}</p></div>
      <div className="stack">
        <EntryBar w={w} onShow={() => setPoster('in')} />
        {w.exitCode && <div className="codebar"><Qr text={codeLink(w.exitCode)} size={64} label={tr('QR code for check-out')} /><div className="grow"><span className="small">{tr('Check-out code')}</span><div className="n">{spaced(w.exitCode)}</div></div><button className="btn" onClick={() => setPoster('out')}><Icon name="expand" size={20} />{tr('Show')}</button></div>}
        {!w.rotateKey && can(s.org!.kind, 'session.edit') && <button className="btn sm ghost" disabled={s.offline} onClick={() => setCodes(true)}><Icon name="key" size={18} />{tr('New code once everyone has arrived')}</button>}
      </div>
      <div className="counts"><div><b>{open.length}</b><span>{tr('in the room')}</span></div><div><b>{rows.filter((r) => r.review !== 'rejected').length}</b><span>{tr('total')}</span></div><div><b>{works.length}</b><span>{tr('{n, plural, one {assignment} other {assignments}}', { n: works.length })}</span></div></div>

      {attention.length > 0 && (
        <section className="panel stack"><h2>{tr('Your confirmation is needed')}</h2>
          <div className="list">{attention.map((r) => (
            <div key={r.personId} className="stack" style={{ padding: '12px 0' }}>
              <div><b>{r.name}</b><p className="small muted num">{r.claim !== null && r.checkOut === null ? tr('In at {0}. Says they left at {1}.', [localTime(r.checkIn), localTime(r.claim)]) : `${r.checkOut !== null ? tr('In at {0}, out at {1}.', [localTime(r.checkIn), localTime(r.checkOut)]) : tr('In at {0}.', [localTime(r.checkIn)])} ${r.reasons.join(', ')}.`}</p></div>
              <div className="two-btn"><button className="btn sm ok" disabled={busy || s.offline || !r.attendanceId} onClick={() => act(() => post(`/api/org/attendance/${r.attendanceId}/confirm`), tr('Confirmed.'))}>{tr('Confirm')}</button><button className="btn sm ghost" onClick={() => setRow(r)}>{tr('Change time')}</button></div>
            </div>
          ))}</div>
        </section>
      )}

      <section className="panel stack"><h2>{tr('Assignments at this session')}</h2>
        {works.length === 0 && <p className="muted">{tr('The administrator has not given anyone an assignment at this session.')}</p>}
        <div className="list">{works.map((k) => (
          <div key={k.id} className="stack" style={{ padding: '12px 0' }}>
            <div className="row wrap"><b>{k.name}</b><span className="muted small">{ordinal(k.ordinal)}</span><span className={`tag ${k.arrived ? 'ok' : 'plain'}`}>{k.arrived ? tr('In the room') : tr('Not here yet')}</span>{!k.waiver && <span className="tag bad">{tr('No statement')}</span>}{k.status === 'done' && <span className="tag ok">{tr('Done')}</span>}</div>
            {k.topic && <p className="small">{k.topic}</p>}
            {k.status === 'planned' && <div className="two-btn"><button className="btn sm ok" disabled={busy || s.offline || !k.arrived} onClick={() => act(() => post(`/api/org/works/${k.id}/status`, { status: 'done' }), tr('The assignment is marked as done.'))}><Icon name="check" size={18} />{tr('Mark done')}</button><button className="btn sm ghost" disabled={busy || s.offline} onClick={() => { if (confirm(tr('{0}: assignment not done? It goes back to the administrator to plan again.', [k.name]))) void act(() => post(`/api/org/works/${k.id}/status`, { status: 'waiting' }), tr('Sent back to the administrator.')); }}>{tr('Not done')}</button></div>}
            {k.status === 'planned' && !k.arrived && <p className="small muted">{tr('“Done” is possible once the participant has checked in.')}</p>}
            {k.status === 'done' && <button className="btn sm ghost" disabled={busy || s.offline} onClick={() => act(() => post(`/api/org/works/${k.id}/status`, { status: 'planned' }), tr('Undone.'))}>{tr('Undo “done”')}</button>}
          </div>
        ))}</div>
      </section>

      <section className="panel stack"><h2>{tr('Not checked out yet')}</h2>
        {open.length === 0 && <p className="muted">{tr('Everyone has checked out.')}</p>}
        {open.length > 1 && <BulkOut w={w} rows={open} />}
        <div className="list">{open.map((r) => <button key={r.personId} className="rowbtn" onClick={() => setRow(r)}><span className="grow"><b>{r.name}</b><br /><span className="small muted num">{tr('since {0}', [localTime(r.checkIn)])}, {formatDuration(t - r.checkIn)}{r.reasons.length ? `, ${r.reasons.join(', ').toLowerCase()}` : ''}</span></span><span className="tag">{tr('Check out ›')}</span></button>)}</div>
      </section>
      <section className="panel stack"><h2>{tr('Checked out')}</h2>
        <div className="list">{rows.filter((r) => r.checkOut !== null || r.review === 'rejected').map((r) => <button key={r.personId} className="rowbtn" onClick={() => setRow(r)}><span className="grow"><b>{r.name}</b><br /><span className="small muted num">{localTime(r.checkIn)}{r.checkOut !== null && ` ${tr('to {0}', [localTime(r.checkOut)])}, ${formatDuration(r.checkOut - r.checkIn)}`}</span></span>{r.review === 'rejected' ? <span className="tag bad">{tr('Not accepted')}</span> : <b className="num nowrap">{r.points}</b>}</button>)}</div>
      </section>
      {codes && <CodesSheet w={w} onClose={() => setCodes(false)} />}
      {poster && <CodePoster w={w} kind={poster} onClose={() => setPoster(null)} />}
      {row && <RowSheet w={w} row={row} onClose={() => setRow(null)} />}
    </div>
  );
}

function EntryBar({ w, onShow }: { w: OrgWorkshop; onShow: () => void }) {
  const { code, left } = useShownCode(w);
  return (
    <div className="codebar">{code && <Qr text={codeLink(code)} size={64} label={tr('Session QR code')} />}<div className="grow"><span className="small">{w.exitCode ? tr('Check-in code') : tr('Code for check-in and check-out')}{left !== null && tr(', changing')}</span><div className="n">{code ? spaced(code) : '…'}</div><Countdown left={left} /></div><button className="btn" onClick={onShow}><Icon name="expand" size={20} />{tr('Show')}</button></div>
  );
}

/** The end of the day: everyone still in the room is checked out at one time. */
function BulkOut({ w, rows }: { w: OrgWorkshop; rows: LiveRow[] }) {
  const [time, setTime] = useState(localTime(Math.min(Date.now(), w.endsAt)));
  const [busy, run] = useAction();
  return (
    <div className="bulk row wrap">
      <span className="grow small">{tr('Check out all {0} at', [rows.length])}</span>
      <TimeInput value={time} onChange={setTime} />
      <button className="btn sm" disabled={busy || !/^\d{2}:\d{2}$/.test(time)} onClick={() => { if (confirm(tr('Check out {0} people at {1}?', [rows.length, time]))) void run(async () => {
        const r = await orgActMany(rows.map((x) => ({ type: 'org_out_at' as const, workshopId: w.id, personId: x.personId, time })));
        const bad = r.results.filter((x) => x.status === 'rejected');
        toast(!r.sent ? tr('Saved on this phone.') : bad.length ? tr('Checked out: {0}. Not possible: {1} ({2}).', [r.results.length - bad.length, bad.length, bad[0].message]) : tr('Checked out: {0}.', [r.results.length]), bad.length > 0);
      }); }}>{tr('Check out everyone')}</button>
    </div>
  );
}

function RowSheet({ w, row, onClose }: { w: OrgWorkshop; row: LiveRow; onClose: () => void }) {
  const s = useStore();
  const [tin, setIn] = useState(localTime(row.checkIn)), [out, setOut] = useState(row.checkOut !== null ? localTime(row.checkOut) : row.claim !== null ? localTime(row.claim) : '');
  const [busy, run] = useAction();
  const fresh = row.checkOut === null && row.review === 'ok' && tin === localTime(row.checkIn);
  return (
    <Sheet title={row.name} onClose={onClose}>
      <div className="stack lg">
        {row.reasons.length > 0 && <div className="note gold"><Icon name="warn" size={20} /><span>{row.reasons.join(', ')}</span></div>}
        <Form submit={row.checkOut === null ? tr('Check out and count the points') : tr('Save the change')} onSubmit={async () => {
          if (!out) throw new Error(tr('Enter the check-out time.'));
          if (fresh) { const r = await orgAct({ type: 'org_out_at', workshopId: w.id, personId: row.personId, time: out }); if (r && r.status !== 'accepted') throw new Error(r.message); toast(r ? r.message : tr('Saved on this phone.')); }
          else { if (!row.attendanceId) throw new Error(tr('This record has not been sent yet. Wait for the internet.')); await patch(`/api/org/attendance/${row.attendanceId}`, { in: tin, out }); await refreshOrg(); toast(tr('Saved.')); }
          onClose();
        }}>
          <div className="two"><Field label={tr('Arrival time')}><TimeInput value={tin} onChange={setIn} disabled={s.offline} /></Field><Field label={tr('Departure time')}><TimeInput value={out} onChange={setOut} /></Field></div>
        </Form>
        {row.attendanceId && row.review !== 'rejected' && <button className="btn wide ghost" disabled={busy || s.offline} onClick={() => run(async () => { await post(`/api/org/attendance/${row.attendanceId}/reject`); await refreshOrg(); onClose(); }, tr('Check-in not accepted.'))}>{tr('Do not accept this check-in')}</button>}
        {row.attendanceId && row.review !== 'ok' && <button className="btn wide ok" disabled={busy || s.offline} onClick={() => run(async () => { await post(`/api/org/attendance/${row.attendanceId}/confirm`); await refreshOrg(); onClose(); }, tr('Confirmed.'))}>{tr('Accept as it is')}</button>}
      </div>
    </Sheet>
  );
}

// ───────────── tab 2: the door ─────────────
export function Door() {
  const s = useStore();
  const p = usePicked();
  const { w, t } = p;
  const [q, setQ] = useState('');
  const [found, setFound] = useState<RosterPerson[]>([]);
  const [who, setWho] = useState<RosterPerson | null>(null);
  const [walk, setWalk] = useState(false);
  const [edit, setEdit] = useState(false);
  const [busy, run] = useAction();
  useEffect(() => {
    const text = q.trim();
    if (text.length < 2) { setFound([]); return; }
    let live = true;
    const h = setTimeout(() => { searchPeople(text).then((r) => { if (live) { setFound(r); if (r.length === 1 && /^\d{8}$/.test(text.replace(/\s/g, ''))) setWho(r[0]); } }).catch(toastError); }, 180);
    return () => { live = false; clearTimeout(h); };
  }, [q]);
  if (!w) return <Empty text={tr('No session today or tomorrow.')} />;
  const rows = liveFor(s, w);
  const r = who ? rows.find((x) => x.personId === who.id) : undefined;
  const work = who ? s.org!.live[w.id]?.works.find((k) => k.personId === who.id && k.status === 'planned') : undefined;
  const act = (type: 'org_in' | 'org_out') => run(async () => {
    const res = await orgAct({ type, workshopId: w.id, personId: who!.id });
    navigator.vibrate?.(120);
    if (res && (res.status === 'rejected' || res.status === 'retry')) throw new Error(res.message);
    toast(res ? (type === 'org_in' ? tr('{0}: check-in recorded.', [who!.name]) : tr('{0}: check-out recorded.', [who!.name])) : tr('Saved on this phone.'));
    if (!(type === 'org_in' && work)) { setWho(null); setQ(''); }
  });
  return (
    <div className="stack lg">
      <Picker {...p} />
      <h1>{tr('Door')}</h1>
      <div className="stack">
        <Field label={tr('Member number or name')}><input type="search" inputMode="search" autoComplete="off" value={q} placeholder={tr('e.g. 4829 1307 or Ana')} onChange={(e) => { setQ(e.target.value); setWho(null); }} /></Field>
        {!who && found.length > 0 && <div className="panel list">{found.map((x) => { const st = rows.find((y) => y.personId === x.id); return <button key={x.id} className="rowbtn" onClick={() => setWho(x)}><span className="grow"><b>{x.name}</b><br /><span className="small muted num">{formatMemberNo(x.memberNo)}</span></span>{x.blocked && <span className="tag bad">{tr('Blocked')}</span>}<span className={`tag ${st ? (st.checkOut === null ? 'ok' : 'plain') : ''}`}>{st ? (st.checkOut === null ? tr('In the room') : tr('Left')) : tr('Check in')}</span></button>; })}</div>}
        {!who && q.trim().length >= 2 && found.length === 0 && <p className="muted">{tr('No results. Add a new guest.')}</p>}
        {who && (
          <div className={`person ${who.blocked ? 'bad' : r && r.checkOut === null ? 'in' : ''}`}>
            <div><h2>{who.name}</h2><p className="num muted">{formatMemberNo(who.memberNo)}</p></div>
            {who.blocked && <div className="alert bad">{tr('BLOCKED: do not admit without agreement')}</div>}
            {work && <div className="note"><Icon name="heart" size={20} /><span>{work.topic ? tr('Has an assignment at this session: {0}.', [work.topic]) : tr('Has an assignment at this session.')}</span></div>}
            {!who.waiver && <div className={`note ${work ? 'bad' : 'gold'}`}><Icon name="warn" size={20} /><span>{tr('The statement of responsibility is not signed.')}{r && r.attendanceId && !s.offline && <> <button className="link" onClick={() => run(async () => { await post(`/api/org/persons/${who.id}/waiver-paper`); setWho({ ...who, waiver: true }); await refreshOrg(); }, tr('Recorded.'))}>{tr('Signed on paper')}</button></>}</span></div>}
            {!who.gdpr && <div className="note gold"><Icon name="warn" size={20} /><span>{tr('No GDPR consent.')}</span></div>}
            {!r && <button className={`btn big ${who.blocked ? 'bad' : 'ok'}`} disabled={busy} onClick={() => act('org_in')}>{tr('Check in')}</button>}
            {r && r.checkOut === null && <><p>{tr('In the room since {0}, {1}.', [localTime(r.checkIn), formatDuration(t - r.checkIn)])}</p><button className="btn big" disabled={busy} onClick={() => act('org_out')}>{tr('Check out')}</button></>}
            {r && r.checkOut !== null && <p>{tr('Checked out at {0}, {1}.', [localTime(r.checkOut), `${r.points} ${tr(PTS, { n: r.points })}`])}</p>}
            {r?.attendanceId && <button className="btn sm ghost" onClick={() => setEdit(true)} disabled={s.offline}><Icon name="edit" size={18} />{tr('Edit details')}</button>}
          </div>
        )}
      </div>
      <button className="btn big soft" onClick={() => setWalk(true)}><Icon name="plus" />{tr('New guest without the app')}</button>
      {s.offline && <p className="small muted">{tr('Offline: search uses the list of {0} participants saved on this phone.', [s.org!.roster.length])}</p>}
      {walk && <WalkIn w={w} onClose={() => setWalk(false)} />}
      {edit && who && <EditPerson who={who} onClose={() => setEdit(false)} onSaved={(name) => setWho({ ...who, name })} />}
    </div>
  );
}
function EditPerson({ who, onClose, onSaved }: { who: RosterPerson; onClose: () => void; onSaved: (name: string) => void }) {
  const cut = who.name.indexOf(' ');
  const [f, setF] = useState({ firstName: cut > 0 ? who.name.slice(0, cut) : who.name, lastName: cut > 0 ? who.name.slice(cut + 1) : '', phone: '' });
  return (
    <Sheet title={tr('Edit participant')} onClose={onClose}>
      <Form submit={tr('Save')} onSubmit={async () => { await patch(`/api/org/persons/${who.id}`, { firstName: f.firstName, lastName: f.lastName, ...(f.phone ? { phone: f.phone } : {}) }); onSaved(`${f.firstName} ${f.lastName}`); await refreshOrg(); toast(tr('Saved.')); onClose(); }}>
        <div className="two"><Field label={tr('First name')}><input value={f.firstName} onChange={(e) => setF({ ...f, firstName: e.target.value })} /></Field><Field label={tr('Last name')}><input value={f.lastName} onChange={(e) => setF({ ...f, lastName: e.target.value })} /></Field></div>
        <div className="field"><span>{tr('New phone (if it changes)')}</span><PhoneInput value={f.phone} onChange={(phone) => setF({ ...f, phone })} /></div>
      </Form>
    </Sheet>
  );
}
function WalkIn({ w, onClose }: { w: OrgWorkshop; onClose: () => void }) {
  const [f, setF] = useState({ firstName: '', lastName: '', phone: '', email: '', city: w.city, gdprPaper: false, waiverPaper: false });
  return (
    <Sheet title={tr('New guest')} onClose={onClose}>
      <Form submit={tr('Add and check in')} tone="ok" onSubmit={async () => {
        if (!f.firstName.trim() || !f.lastName.trim()) throw new Error(tr('Enter the first and last name.'));
        if (!f.gdprPaper) throw new Error(tr('The guest must sign the GDPR consent on paper.'));
        const r = await orgAct({ type: 'walkin', workshopId: w.id, personId: crypto.randomUUID(), firstName: f.firstName.trim(), lastName: f.lastName.trim(), phone: f.phone || null, email: f.email.trim() || null, city: f.city.trim() || null, gdprPaper: f.gdprPaper, waiverPaper: f.waiverPaper });
        if (r && r.status === 'rejected') throw new Error(r.message);
        toast(r ? tr('{0} is in the room. The member number for the card is in the list.', [f.firstName]) : tr('Saved on this phone.'));
        onClose();
      }}>
        <div className="two"><Field label={tr('First name')}><input value={f.firstName} onChange={(e) => setF({ ...f, firstName: e.target.value })} /></Field><Field label={tr('Last name')}><input value={f.lastName} onChange={(e) => setF({ ...f, lastName: e.target.value })} /></Field></div>
        <div className="field"><span>{tr('Phone (optional)')}</span><PhoneInput value={f.phone} onChange={(phone) => setF({ ...f, phone })} /></div>
        <Field label={tr('Email (optional)')} hint={tr('If they later open an account with that email, the points are waiting.')}><input type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></Field>
        <Field label={tr('City')}><input value={f.city} onChange={(e) => setF({ ...f, city: e.target.value })} /></Field>
        <label className="check"><input type="checkbox" checked={f.gdprPaper} onChange={(e) => setF({ ...f, gdprPaper: e.target.checked })} /><span>{tr('Signed the GDPR consent on paper')}</span></label>
        <label className="check"><input type="checkbox" checked={f.waiverPaper} onChange={(e) => setF({ ...f, waiverPaper: e.target.checked })} /><span>{tr('Signed the statement of responsibility on paper')}</span></label>
      </Form>
    </Sheet>
  );
}

// ───────────── tab 3: workshops and waiting list ─────────────
export function Manage() {
  const s = useStore();
  const t = useNow(60_000);
  const [form, setForm] = useState<OrgWorkshop | 'new' | null>(null);
  const [series, setSeries] = useState<SeriesData | null>(null);
  const [codes, setCodes] = useState<OrgWorkshop | null>(null);
  const [busy, run] = useAction();
  const list = s.org!.workshops.filter((w) => w.endsAt > t).sort((a, b) => a.startsAt - b.startsAt);
  return (
    <div className="stack lg">
      {!s.snap!.organizer?.hasPasskey && <div className="chips"><button className="chip" onClick={() => run(addPasskey, tr('Face ID or fingerprint is set up.'))} disabled={busy || s.offline}>{tr('Set up Face ID or fingerprint')}</button></div>}
      <>
        {can(s.org!.kind, 'session.create') && <button className="btn big" disabled={s.offline} onClick={() => setForm('new')}><Icon name="plus" />{tr('Publish a session')}</button>}
        {list.length === 0 && <Empty text={tr('You have no upcoming sessions.')} />}
        {list.map((w) => (
          <article key={w.id} className="panel stack">
            <div><div className="row wrap">{w.status === 'cancelled' && <span className="tag bad">{tr('Cancelled')}</span>}{w.program && <span className="tag" style={{ borderLeft: `4px solid ${w.programColor}` }}>{w.program}</span>}{w.seriesId && <span className="tag plain">{tr('Repeats weekly')}</span>}</div><h2>{w.title}</h2><p className="muted">{formatDay(w.startsAt)}, {tr('{0} to {1}', [localTime(w.startsAt), localTime(w.endsAt)])}</p><p>{w.city}, {w.venue}</p><p className="small muted">{w.constellator}</p></div>
            {w.status === 'published' && <>
              <p className="num">{tr('Code')} <b>{w.rotateKey ? tr('changing') : spaced(w.code)}</b>{w.exitCode && <>, {tr('check-out')} <b>{spaced(w.exitCode)}</b></>}</p>
              {can(s.org!.kind, 'session.edit') && <div className="row wrap"><button className="btn sm soft" disabled={s.offline} onClick={() => setCodes(w)}><Icon name="qr" size={18} />{tr('Code and QR')}</button><button className="btn sm ghost" disabled={s.offline} onClick={() => setForm(w)}><Icon name="edit" size={18} />{tr('Edit')}</button><button className="btn sm ghost" disabled={busy || s.offline} onClick={() => { if (confirm(tr('Cancel the session “{0}”?', [w.title]))) void run(async () => { await post(`/api/org/workshops/${w.id}/cancel`); await refreshOrg(); }, tr('The session was cancelled.')); }}>{tr('Cancel')}</button>{w.seriesId && <button className="btn sm ghost" disabled={busy || s.offline} onClick={() => { if (confirm(tr('End this series? Future sessions nobody has checked in to are cancelled.'))) void run(async () => { const r = await post<{ cancelled: number }>(`/api/org/series/${w.seriesId}/end`); await refreshOrg(); toast(tr('The series has ended. Sessions cancelled: {0}', [r.cancelled])); }); }}>{tr('End series')}</button>}{w.seriesId && <button className="btn sm ghost" disabled={busy || s.offline} onClick={() => void run(async () => setSeries(await get<SeriesData>(`/api/org/series/${w.seriesId}`)))}>{tr('Edit series')}</button>}</div>}
            </>}
          </article>
        ))}
      </>
      {form && <WorkshopForm w={form === 'new' ? null : form} onClose={() => setForm(null)} />}
      {series && <WorkshopForm w={null} series={series} onClose={() => setSeries(null)} />}
      {codes && <CodesSheet w={codes} onClose={() => setCodes(null)} />}
    </div>
  );
}
function CodesSheet({ w, onClose }: { w: OrgWorkshop; onClose: () => void }) {
  const [two, setTwo] = useState(w.exitCode !== null);
  const [busy, run] = useAction();
  const cur = useStore().org!.workshops.find((x) => x.id === w.id) ?? w;
  const shown = useShownCode(cur);
  const save = (renew: boolean, exit: boolean, rotate?: boolean) => run(async () => {
    const r = await post<{ code: string; exitCode: string | null }>(`/api/org/workshops/${w.id}/codes`, { renew, exit, ...(rotate !== undefined ? { rotate } : {}) });
    await refreshOrg();
    setTwo(r.exitCode !== null);
    toast(rotate !== undefined ? (rotate ? tr('The code now changes every 30 seconds.') : tr('The code is fixed for the whole day again.'))
      : renew ? (cur.rotateKey ? tr('New key: old photos of the QR code no longer work.') : tr('New code: {0}', [spaced(r.code)]))
      : exit ? tr('Check-out code: {0}', [spaced(r.exitCode!)]) : tr('One code works for check-in and check-out.'));
  });
  return (
    <Sheet title={tr('Code and QR code')} onClose={onClose}>
      <div className="stack lg">
        <div className="codes2">
          <div className="center stack">{shown.code && <Qr text={codeLink(shown.code)} size={180} label={tr('QR code for check-in')} />}<span className="small muted">{cur.exitCode ? tr('For check-in') : tr('Check-in and check-out')}</span><b className="num big">{shown.code ? spaced(shown.code) : '…'}</b><Countdown left={shown.left} /></div>
          {cur.exitCode && <div className="center stack"><Qr text={codeLink(cur.exitCode)} size={180} label={tr('QR code for check-out')} /><span className="small muted">{tr('For check-out')}</span><b className="num big">{spaced(cur.exitCode)}</b></div>}
        </div>
        <p className="small muted">{tr('The app makes the code when the session is published. The QR code works with the phone camera when online; inside the app it scans offline too.')}</p>
        <label className="check"><input type="checkbox" checked={!!cur.rotateKey} disabled={busy} onChange={(e) => void save(false, two, e.target.checked)} /><span><b>{tr('A code that changes every 30 seconds')}</b><br /><span className="small muted">{tr('Show it on a screen in the room. A photo of the QR code works for about a minute, not all day. It works offline too: it is checked when the record is sent. It cannot be printed.')}</span></span></label>
        <label className="check"><input type="checkbox" checked={two} disabled={busy} onChange={(e) => { setTwo(e.target.checked); void save(false, e.target.checked); }} /><span><b>{tr('A separate check-out code')}</b><br /><span className="small muted">{tr('You show it only at the end, so nobody can check out from home.')}</span></span></label>
        <button className="btn big soft" disabled={busy} onClick={() => { if (confirm(tr('Make a new code? The old one stops working from now on.'))) void save(true, two); }}><Icon name="key" />{tr('Make a new code')}</button>
        <p className="small muted">{tr('The new code works from now on: whoever learns it later cannot claim to have arrived earlier. People already checked in stay checked in.')}</p>
      </div>
    </Sheet>
  );
}
const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
type SeriesData = { id: string; rule: { weekdays: number[]; start: string; end: string; from: string; until: string }; details: { title: string; city: string; venue: string; address: string; note: string; constellatorId: string; staff: string[]; programId: string | null; rotate: boolean; exit: boolean } };
function WorkshopForm({ w, series, onClose }: { w: OrgWorkshop | null; series?: SeriesData; onClose: () => void }) {
  const org = useStore().org!;
  const tomorrow = localDate(Date.now() + DAY);
  const [f, setF] = useState({
    title: w?.title ?? tr('Session'), city: w?.city ?? '', venue: w?.venue ?? '', address: w?.address ?? '', note: w?.note ?? '', date: w ? localDate(w.startsAt) : tomorrow, start: w ? localTime(w.startsAt) : '09:00', end: w ? localTime(w.endsAt) : '21:00',
    constellatorId: w?.constellatorId ?? (org.constellators.find((c) => c.id === org.licenseId)?.id ?? org.constellators[0]?.id ?? ''), staff: w?.staff ?? [], days: 1, two: false, rotate: false,
    repeat: false, weekdays: [] as number[], until: localDate(Date.now() + 29 * DAY), programId: w?.programId ?? '',
    ...(series ? { title: series.details.title, city: series.details.city, venue: series.details.venue, address: series.details.address, note: series.details.note, date: series.rule.from, start: series.rule.start, end: series.rule.end,
      constellatorId: series.details.constellatorId, staff: series.details.staff, two: series.details.exit, rotate: series.details.rotate, repeat: true, weekdays: series.rule.weekdays, until: series.rule.until, programId: series.details.programId ?? '' } : {}),
  });
  const up = (k: 'title' | 'city' | 'venue' | 'address' | 'note' | 'date' | 'start' | 'end' | 'constellatorId') => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  return (
    <Sheet title={series ? tr('Edit series') : w ? tr('Edit session') : tr('New session')} onClose={onClose}>
      <Form submit={w || series ? tr('Save') : tr('Publish')} onSubmit={async () => {
        const { days, two, rotate, repeat, weekdays, until, programId, ...base } = f;
        if (w) { await patch(`/api/org/workshops/${w.id}`, base); await refreshOrg(); toast(tr('Saved.')); onClose(); return; }
        if (repeat) {
          if (!weekdays.length) throw new Error(tr('Choose at least one day of the week.'));
          const { date, ...rest } = base;
          if (series) {
            const r = await patch<{ created: number; changed: number; cancelled: number }>(`/api/org/series/${series.id}`, { ...rest, from: date, until, weekdays, exit: two, rotate, programId: programId || null });
            await refreshOrg(); toast(tr('Series saved: {0} changed, {1} added, {2} cancelled.', [r.changed, r.created, r.cancelled])); onClose(); return;
          }
          const r = await post<{ sessions: string[] }>('/api/org/series', { ...rest, from: date, until, weekdays, exit: two, rotate, programId: programId || null });
          await refreshOrg(); toast(tr('{n, plural, one {# session is published.} other {# sessions are published.}}', { n: r.sessions.length })); onClose(); return;
        }
        const r = await post<{ codes: { code: string }[] }>('/api/org/workshops', { ...base, days, exit: two, rotate, programId: programId || null });
        await refreshOrg(); toast(rotate ? tr('The session is published. The code changes every 30 seconds: show it in Live.') : tr('The session is published. Code: {0}', [r.codes.map((x) => spaced(x.code)).join(', ')])); onClose();
      }}>
        <Field label={tr('Name')}><input value={f.title} onChange={up('title')} /></Field>
        <div className="two"><Field label={tr('City')}><input value={f.city} onChange={up('city')} /></Field><Field label={tr('Venue')}><input value={f.venue} placeholder={tr('Main hall')} onChange={up('venue')} /></Field></div>
        <Field label={tr('Address (optional)')}><input value={f.address} onChange={up('address')} /></Field>
        <Field label={tr('Date')}><input type="date" value={f.date} onChange={up('date')} /></Field>
        <div className="two"><Field label={tr('Start')}><TimeInput value={f.start} onChange={(v) => up('start')({ target: { value: v } })} required /></Field><Field label={tr('End')}><TimeInput value={f.end} onChange={(v) => up('end')({ target: { value: v } })} required /></Field></div>
        {!w && !series && <label className="check"><input type="checkbox" checked={f.repeat} onChange={(e) => setF({ ...f, repeat: e.target.checked })} /><span><b>{tr('Repeat every week')}</b><br /><span className="small muted">{tr('Each session gets its own code. Later changes affect only future sessions nobody has checked in to.')}</span></span></label>}
        {!w && f.repeat && <>
          <div className="field"><span>{tr('Days')}</span><div className="chips" style={{ flexWrap: 'wrap', overflow: 'visible' }}>{WEEKDAYS.map((d, i) => <button type="button" key={d} className="chip" aria-pressed={f.weekdays.includes(i)} onClick={() => setF({ ...f, weekdays: f.weekdays.includes(i) ? f.weekdays.filter((x) => x !== i) : [...f.weekdays, i] })}>{tr(d)}</button>)}</div></div>
          <Field label={tr('Until')}><input type="date" value={f.until} min={f.date} onChange={(e) => setF({ ...f, until: e.target.value })} /></Field>
        </>}
        {(org.programs?.length ?? 0) > 0 && <Field label={tr('Program')}><select value={f.programId} onChange={(e) => setF({ ...f, programId: e.target.value })}><option value="">{tr('No program')}</option>{org.programs!.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Field>}
        {!w && !f.repeat && <div className="field"><span>{tr('Length')}</span><div className="chips">{[[1, tr('One day')], [2, tr('Weekend (2 days)')], [3, tr('3 days')]].map(([n, l]) => <button type="button" key={n} className="chip" aria-pressed={f.days === n} onClick={() => setF({ ...f, days: n as number })}>{l}</button>)}</div></div>}
        <Field label={tr('Facilitator')}><select value={f.constellatorId} onChange={up('constellatorId')}>{org.constellators.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
        {org.team.length > 1 && <div className="field"><span>{tr('Who else works the door?')}</span><div className="chips">{org.team.filter((p) => p.id !== org.licenseId && p.id !== f.constellatorId).map((p) => <button type="button" key={p.id} className="chip" aria-pressed={f.staff.includes(p.id)} onClick={() => setF({ ...f, staff: f.staff.includes(p.id) ? f.staff.filter((x) => x !== p.id) : [...f.staff, p.id] })}>{p.name}</button>)}</div></div>}
        {!w && <>
          <div className="note"><Icon name="key" size={20} /><span>{f.days > 1 ? tr('The code and QR code are made for you when you publish, one for each day.') : tr('The code and QR code are made for you when you publish.')}</span></div>
          <label className="check"><input type="checkbox" checked={f.rotate} onChange={(e) => setF({ ...f, rotate: e.target.checked })} /><span><b>{tr('A code that changes every 30 seconds')}</b><br /><span className="small muted">{tr('Safer: a photo of the QR code works for about a minute. You show the code on a phone or a screen in the room.')}</span></span></label>
          <label className="check"><input type="checkbox" checked={f.two} onChange={(e) => setF({ ...f, two: e.target.checked })} /><span><b>{tr('A separate check-out code')}</b><br /><span className="small muted">{tr('You show it only at the end, so nobody can check out from home.')}</span></span></label>
        </>}
        <Field label={tr('Note (optional)')}><textarea maxLength={500} value={f.note} onChange={up('note')} /></Field>
      </Form>
    </Sheet>
  );
}

