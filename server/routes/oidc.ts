import { createHash } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { createRemoteJWKSet, importPKCS8, jwtVerify, SignJWT } from 'jose';
import type { Ctx } from '../ctx.ts';
import { safeEqual, token } from '../lib/crypto.ts';
import { accountForVerifiedEmail, signIn } from './auth.ts';

// Google and Apple sign-in: authorization code + PKCE + state + nonce, ID token verified against the provider's keys.
export type Provider = {
  id: 'google' | 'apple'; issuer: string; clientId: string; authorize: string; tokenUrl: string; jwks: string; scope: string; formPost: boolean; secret: () => Promise<string>;
};
export function providersOf(c: Ctx): Provider[] {
  const list: Provider[] = [];
  const g = c.cfg.google, a = c.cfg.apple;
  if (g) list.push({ id: 'google', issuer: g.issuer, clientId: g.clientId, authorize: 'https://accounts.google.com/o/oauth2/v2/auth', tokenUrl: 'https://oauth2.googleapis.com/token', jwks: 'https://www.googleapis.com/oauth2/v3/certs', scope: 'openid email profile', formPost: false, secret: async () => g.clientSecret! });
  if (a) list.push({
    id: 'apple', issuer: a.issuer, clientId: a.clientId, authorize: 'https://appleid.apple.com/auth/authorize', tokenUrl: 'https://appleid.apple.com/auth/token', jwks: 'https://appleid.apple.com/auth/keys', scope: 'name email', formPost: true,
    secret: async () => new SignJWT({}).setProtectedHeader({ alg: 'ES256', kid: a.keyId }).setIssuer(a.teamId).setSubject(a.clientId).setAudience('https://appleid.apple.com').setIssuedAt().setExpirationTime('5m').sign(await importPKCS8(a.privateKey, 'ES256')),
  });
  return list;
}

export function oidcRoutes(app: FastifyInstance, c: Ctx, providers: Provider[] = providersOf(c)) {
  const https = c.cfg.origin.startsWith('https:');
  for (const p of providers) {
    const cookie = `${https ? '__Secure-' : ''}ap_oidc_${p.id}`;
    const path = `/api/auth/${p.id}`;
    const redirectUriOf = () => `${c.cfg.origin}${path}/callback`;
    const keys = createRemoteJWKSet(new URL(p.jwks));
    const limit = { config: { rateLimit: { max: 30, timeWindow: '10 minutes' } } };

    app.get(`${path}/start`, limit, async (_req, reply) => {
      const state = token(), nonce = token(), verifier = token(48);
      // Apple answers with a cross-site POST, which needs SameSite=None; Google's redirect works with Lax.
      reply.setCookie(cookie, c.vault.seal('oidc.state', JSON.stringify({ state, nonce, verifier, exp: c.now() + 600_000 })), {
        path, httpOnly: true, secure: https, sameSite: p.formPost ? 'none' : 'lax', maxAge: 600,
      });
      const u = new URL(p.authorize);
      const q: Record<string, string> = {
        client_id: p.clientId, redirect_uri: redirectUriOf(), response_type: 'code', scope: p.scope, state, nonce,
        code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256',
        ...(p.formPost ? { response_mode: 'form_post' } : { prompt: 'select_account' }),
      };
      for (const [k, v] of Object.entries(q)) u.searchParams.set(k, v);
      return reply.redirect(u.toString());
    });

    const callback = async (req: FastifyRequest, reply: FastifyReply) => {
      const q = ((req.method === 'POST' ? req.body : req.query) ?? {}) as Record<string, string>;
      const sealed = req.cookies[cookie];
      reply.clearCookie(cookie, { path, httpOnly: true, secure: https, sameSite: p.formPost ? 'none' : 'lax' });
      const home = (e?: string) => reply.redirect(e ? `/?greska=${e}` : '/', 303);
      try {
        if (!sealed || typeof q.code !== 'string' || typeof q.state !== 'string') return home('prijava');
        const st = JSON.parse(c.vault.open('oidc.state', sealed)!);
        if (st.exp < c.now() || !safeEqual(st.state, q.state)) return home('prijava');
        const res = await fetch(p.tokenUrl, {
          method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10_000), headers: { accept: 'application/json' },
          body: new URLSearchParams({ grant_type: 'authorization_code', code: q.code, redirect_uri: redirectUriOf(), client_id: p.clientId, client_secret: await p.secret(), code_verifier: st.verifier }),
        });
        if (!res.ok) return home('prijava');
        const { id_token } = (await res.json()) as { id_token: string };
        const { payload } = await jwtVerify(id_token, keys, { issuer: p.id === 'google' ? [p.issuer, 'accounts.google.com'] : p.issuer, audience: p.clientId, algorithms: ['RS256', 'ES256'], maxTokenAge: '10m' });
        if (typeof payload.nonce !== 'string' || !safeEqual(payload.nonce, st.nonce)) return home('prijava');
        const verified = payload.email_verified === true || payload.email_verified === 'true';
        const known = c.db.get('SELECT account_id FROM identities WHERE provider = ? AND subject = ?', p.id, payload.sub!);
        let accountId = known?.account_id as string | undefined;
        if (!accountId) {
          if (!verified || typeof payload.email !== 'string') return home('email');
          let first = String(payload.given_name ?? ''), last = String(payload.family_name ?? '');
          // Apple sends the name once, unsigned, in the form. It is only a display name the person can edit.
          if (p.id === 'apple' && q.user) try { const n = JSON.parse(q.user).name; first = String(n?.firstName ?? ''); last = String(n?.lastName ?? ''); } catch { /* keep blank */ }
          accountId = accountForVerifiedEmail(c, payload.email.toLowerCase(), { first: first.slice(0, 60) || 'Gost', last: last.slice(0, 60) }, null);
          c.db.run('INSERT OR IGNORE INTO identities (provider, subject, account_id) VALUES (?, ?, ?)', p.id, payload.sub!, accountId);
        }
        signIn(c, req, reply, accountId);
        return home();
      } catch (e) {
        c.log.warn({ err: e }, 'oidc callback failed');
        return home('prijava');
      }
    };
    app.route({ method: p.formPost ? 'POST' : 'GET', url: `${path}/callback`, handler: callback, ...limit });
  }
}
