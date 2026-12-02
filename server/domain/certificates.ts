// Certificates of attended hours. What a certificate says is frozen when it is issued, so later changes to
// attendance, names or programs never alter a certificate someone has already shown. Anyone with the code can open it.
import { randomBytes, randomUUID } from 'node:crypto';
import { audit, bad, type Ctx, notFound } from '../ctx.ts';
import { base32 } from '../lib/crypto.ts';
import { fullName, getPerson } from './people.ts';
import { logoOf, orgSettings } from './org.ts';
import { currentT, tr } from '../i18n.ts';
import { qrPath } from '../../shared/qr.ts';
import { formatDuration, formatter, isDate, MIN, zonedToUtc } from '../../shared/time.ts';
import { INTL } from '../../shared/i18n/index.ts';

export type CertSession = { day: string; title: string; city: string; minutes: number };
type Details = { name: string; org: string; program: string | null; sessions: CertSession[] };
export type { Certificate as CertificateInfo } from '../../shared/types.ts';
import type { Certificate as CertificateInfo } from '../../shared/types.ts';

/** Twelve base32 characters (60 random bits), shown in three groups: ABCD-EFGH-JKLM. */
const newCode = () => base32(randomBytes(8)).slice(0, 12);
export const normalizeCode = (s: string) => s.toUpperCase().replace(/[^A-Z2-7]/g, '');
export const formatCode = (code: string) => code.match(/.{1,4}/g)!.join('-');
const hashOf = (c: Ctx, code: string) => c.vault.mac('certificate.code', code);

/** Accepted visits with both times, between two local days (inclusive), optionally in one program. */
export function hoursOf(c: Ctx, personId: string, o: { programId: string | null; from: string; to: string }): { sessions: CertSession[]; minutes: number } {
  const rows = o.programId
    ? c.db.all(`SELECT a.day, a.check_in, a.check_out, w.title, w.city FROM attendance a JOIN workshops w ON w.id = a.workshop_id
        WHERE a.person_id = ? AND a.review = 'ok' AND a.check_out IS NOT NULL AND a.day BETWEEN ? AND ? AND w.program_id = ? ORDER BY a.check_in`, personId, o.from, o.to, o.programId)
    : c.db.all(`SELECT a.day, a.check_in, a.check_out, COALESCE(w.title, a.label, '') title, COALESCE(w.city, a.label_city, '') city FROM attendance a LEFT JOIN workshops w ON w.id = a.workshop_id
        WHERE a.person_id = ? AND a.review = 'ok' AND a.check_out IS NOT NULL AND a.day BETWEEN ? AND ? ORDER BY a.check_in`, personId, o.from, o.to);
  const sessions = rows.map((r) => ({ day: r.day, title: r.title, city: r.city, minutes: Math.floor((r.check_out - r.check_in) / MIN) }));
  return { sessions, minutes: sessions.reduce((s, x) => s + x.minutes, 0) };
}

export function issueCertificate(c: Ctx, by: string, o: { personId: string; programId: string | null; from: string; to: string; title?: string }): { id: string; code: string } {
  const p = getPerson(c, o.personId);
  if (!p || p.deleted_at) throw notFound();
  if (!isDate(o.from) || !isDate(o.to) || o.from > o.to) throw bad('Choose a valid period.', 'bad_period');
  const program = o.programId ? c.db.get('SELECT id, name FROM programs WHERE id = ?', o.programId) : null;
  if (o.programId && !program) throw bad('The program does not exist.', 'bad_program');
  const h = hoursOf(c, p.id, o);
  if (h.sessions.length === 0) throw bad('There are no completed visits in this period.', 'no_visits');
  const id = randomUUID(), code = newCode();
  const details: Details = { name: fullName(p), org: orgSettings(c).name, program: program?.name ?? null, sessions: h.sessions };
  c.db.insert('certificates', {
    id, code_hash: hashOf(c, code), code_enc: c.vault.seal('certificates.code', code), person_id: p.id, program_id: program?.id ?? null,
    title: (o.title?.trim() || tr('Certificate of attendance')).slice(0, 120), from_day: o.from, to_day: o.to,
    minutes: h.minutes, sessions: h.sessions.length, details: JSON.stringify(details), issued_by: by, issued_at: c.now(), revoked_at: null,
  });
  audit(c, by, 'certificate.issue', p.id, { certificate: id, minutes: h.minutes, sessions: h.sessions.length });
  return { id, code };
}

export function certificatesOf(c: Ctx, personId: string): CertificateInfo[] {
  return c.db.all('SELECT * FROM certificates WHERE person_id = ? ORDER BY issued_at DESC', personId).map((r) => ({
    id: r.id, code: formatCode(c.vault.open('certificates.code', r.code_enc)!), title: r.title, program: (JSON.parse(r.details) as Details).program,
    from: r.from_day, to: r.to_day, minutes: r.minutes, sessions: r.sessions, issuedAt: r.issued_at, revoked: r.revoked_at !== null,
  }));
}

export function revokeCertificate(c: Ctx, by: string, id: string) {
  const r = c.db.get('SELECT id, person_id, revoked_at FROM certificates WHERE id = ?', id);
  if (!r) throw notFound();
  if (r.revoked_at === null) { c.db.update('certificates', id, { revoked_at: c.now() }); audit(c, by, 'certificate.revoke', r.person_id, { certificate: id }); }
}

export const certificateByCode = (c: Ctx, raw: string) => {
  const code = normalizeCode(raw);
  return code.length === 12 ? c.db.get('SELECT * FROM certificates WHERE code_hash = ?', hashOf(c, code)) ?? null : null;
};

// ───────────── the page: printable, no scripts needed, everything escaped ─────────────
const esc = (s: string) => s.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!);
// Dates in the page's language, written out ("2 December 2026"); no punctuation follows them, since Serbian dates end with a dot.
const longDate = (ms: number) => formatter({ day: 'numeric', month: 'long', year: 'numeric' }, INTL[currentT().locale]).format(ms);
const shortDate = (ms: number) => formatter({ day: '2-digit', month: '2-digit', year: 'numeric' }, INTL[currentT().locale]).format(ms);
const day = (d: string) => shortDate(zonedToUtc(d, '12:00'));
const dayLong = (d: string) => longDate(zonedToUtc(d, '12:00'));
const hours = (min: number) => formatDuration(min * MIN);

export function certificatePage(c: Ctx, row: Record<string, any> | null, url: string): string {
  const lang = currentT().locale;
  const shell = (title: string, body: string) => `<!doctype html><html lang="${esc(lang)}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>${esc(title)}</title><link rel="stylesheet" href="/certificate.css"></head><body>${body}</body></html>`;
  if (!row) return shell(tr('Certificate not found'), `<main class="sheet"><h1>${esc(tr('Certificate not found'))}</h1><p>${esc(tr('Check the code. It has twelve letters and digits, for example ABCD-EFGH-JKLM.'))}</p></main>`);
  const d = JSON.parse(row.details) as Details, code = formatCode(c.vault.open('certificates.code', row.code_enc)!);
  const revoked = row.revoked_at !== null;
  const status = revoked
    ? `<p class="status bad">${esc(tr('Withdrawn on {0}: this certificate is no longer valid', [longDate(row.revoked_at)]))}</p>`
    : `<p class="status ok">${esc(tr('Valid: issued by {0} on {1}', [d.org, longDate(row.issued_at)]))}</p>`;
  if (revoked) return shell(row.title, `<main class="sheet">${status}<p class="small">${esc(tr('Code'))}: <b class="code">${esc(code)}</b></p></main>`);
  const qr = qrPath(url);
  const scope = d.program ? tr('in the program “{0}”', [d.program]) : tr('at {0}', [d.org]);
  const rows = d.sessions.map((s) => `<tr><td class="num">${esc(day(s.day))}</td><td>${esc(s.title)}${s.city ? `<span class="muted">, ${esc(s.city)}</span>` : ''}</td><td class="num n">${esc(hours(s.minutes))}</td></tr>`).join('');
  return shell(`${row.title}: ${d.name}`, `<main class="sheet">
${status}
<header>${logoOf(c) ? '<img class="logo" src="/api/org/logo" alt="">' : ''}<p class="org">${esc(d.org)}</p></header>
<h1>${esc(row.title)}</h1>
<p class="lead">${esc(tr('This certifies that'))}</p>
<p class="name">${esc(d.name)}</p>
<p class="lead">${esc(tr('attended {n, plural, one {# session} other {# sessions}}', { n: row.sessions }))} ${esc(scope)}, ${esc(tr('from {0} to {1}', [dayLong(row.from_day), dayLong(row.to_day)]))}</p>
<p class="total">${esc(tr('{0} in total', [hours(row.minutes)]))}</p>
<table><thead><tr><th>${esc(tr('Date'))}</th><th>${esc(tr('Session'))}</th><th class="n">${esc(tr('Time'))}</th></tr></thead><tbody>${rows}</tbody>
<tfoot><tr><td></td><td>${esc(tr('Total'))}</td><td class="num n">${esc(hours(row.minutes))}</td></tr></tfoot></table>
<p class="small muted">${esc(tr('Time is counted from check-in to check-out, as recorded by the attendance system. Only confirmed visits count.'))}</p>
<footer><svg class="qr" viewBox="0 0 ${qr.size} ${qr.size}" role="img" aria-label="${esc(tr('QR code for checking this certificate'))}" shape-rendering="crispEdges"><rect width="100%" height="100%" fill="#fff"/><path d="${qr.d}" fill="#000"/></svg>
<div><p>${esc(tr('Check this certificate'))}:<br><span class="url">${esc(url)}</span></p><p>${esc(tr('Code'))}: <b class="code">${esc(code)}</b></p><p class="muted">${esc(tr('Issued on {0}', [longDate(row.issued_at)]))}</p></div></footer>
<p class="actions"><button type="button" id="print">${esc(tr('Print or save as PDF'))}</button></p>
</main><script src="/certificate.js"></script>`);
}

export const CERTIFICATE_JS = `document.getElementById('print')?.addEventListener('click', () => print());`;
export const CERTIFICATE_CSS = `
*{box-sizing:border-box}html{background:#eceaf0}body{margin:0;font:15px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;color:#1d1a22}
.sheet{max-width:800px;margin:24px auto;background:#fff;padding:48px 56px;border-radius:12px;box-shadow:0 2px 16px rgb(0 0 0/.08)}
header{display:flex;align-items:center;gap:12px;margin-bottom:28px}.logo{max-height:56px;max-width:180px}.org{font-weight:650;font-size:18px;margin:0}
h1{font-size:30px;line-height:1.2;margin:0 0 20px}.lead{margin:6px 0}.name{font-size:26px;font-weight:700;margin:4px 0 8px}
.total{font-size:20px;font-weight:700;margin:12px 0 24px}table{width:100%;border-collapse:collapse;margin:8px 0 12px;font-size:14px}
th,td{text-align:left;padding:6px 8px;border-bottom:1px solid #e3e0e8;vertical-align:top}th{font-weight:600;color:#5a5563}tfoot td{font-weight:700;border-bottom:0}
.n{text-align:right;white-space:nowrap}.num{font-variant-numeric:tabular-nums;white-space:nowrap}.muted{color:#6b6574}.small{font-size:13px}
footer{display:flex;gap:20px;align-items:center;margin-top:28px;padding-top:20px;border-top:1px solid #e3e0e8;font-size:13px}footer p{margin:2px 0}
.qr{width:112px;height:112px;flex:none}.url{word-break:break-all}.code{font-family:ui-monospace,Consolas,monospace;letter-spacing:.05em}
.status{margin:0 0 24px;padding:10px 14px;border-radius:8px;font-weight:600}.status.ok{background:#e7f6ec;color:#14532d}.status.bad{background:#fdecec;color:#7f1d1d}
.actions{margin:28px 0 0;text-align:center}button{font:inherit;font-weight:600;padding:10px 20px;border-radius:10px;border:0;background:#1d1a22;color:#fff;cursor:pointer}
@media (max-width:640px){.sheet{margin:0;border-radius:0;padding:24px 16px}h1{font-size:24px}.name{font-size:22px}footer{flex-direction:column;align-items:flex-start}}
@media print{html{background:#fff}.sheet{margin:0;max-width:none;box-shadow:none;padding:0}.actions,.status.ok{display:none}@page{size:A4;margin:18mm}}
`;
