import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { type Ctx, requireAdmin } from '../ctx.ts';
import { CERTIFICATE_CSS, CERTIFICATE_JS, certificateByCode, certificatePage, formatCode, hoursOf, issueCertificate, normalizeCode, revokeCertificate } from '../domain/certificates.ts';
import * as S from './schemas.ts';

const period = z.object({ programId: z.string().max(64).nullable().default(null), from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) });

export function certificateRoutes(app: FastifyInstance, c: Ctx) {
  // The certificate itself, for anyone holding its code (the participant shares it; the QR on a printout leads here).
  app.get<{ Params: { code: string } }>('/c/:code', { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req, reply) => {
    const row = certificateByCode(c, req.params.code);
    const code = normalizeCode(req.params.code);
    const url = `${c.cfg.origin}/c/${code.length === 12 ? formatCode(code) : ''}`;
    return reply.code(row ? 200 : 404).header('content-type', 'text/html; charset=utf-8').header('cache-control', 'no-store').header('x-robots-tag', 'noindex, nofollow')
      .send(certificatePage(c, row, url));
  });
  app.get('/certificate.css', async (_req, reply) => reply.header('content-type', 'text/css; charset=utf-8').header('cache-control', 'public, max-age=3600').send(CERTIFICATE_CSS));
  app.get('/certificate.js', async (_req, reply) => reply.header('content-type', 'text/javascript; charset=utf-8').header('cache-control', 'public, max-age=3600').send(CERTIFICATE_JS));

  // ───────────── administrators: preview, issue, withdraw ─────────────
  app.get<{ Params: { id: string } }>('/api/admin/persons/:id/hours', async (req) => {
    requireAdmin(c, req);
    const q = S.parse(period, req.query);
    const h = hoursOf(c, req.params.id, q);
    return { minutes: h.minutes, sessions: h.sessions.length };
  });
  app.post<{ Params: { id: string } }>('/api/admin/persons/:id/certificates', async (req) => {
    const s = requireAdmin(c, req);
    const b = S.parse(period.extend({ title: S.text(120).optional() }), req.body);
    const r = issueCertificate(c, s.accountId, { personId: req.params.id, ...b });
    return { id: r.id, code: formatCode(r.code) };
  });
  app.post<{ Params: { id: string } }>('/api/admin/certificates/:id/revoke', async (req) => {
    const s = requireAdmin(c, req);
    revokeCertificate(c, s.accountId, req.params.id);
    return { ok: true };
  });
}
