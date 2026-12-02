import Fastify, { type FastifyError } from 'fastify';
import { tr } from './i18n.ts';
import cookie from '@fastify/cookie';
import helmet from '@fastify/helmet';
import multipart from '@fastify/multipart';
import rateLimit from '@fastify/rate-limit';
import fstatic from '@fastify/static';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Config } from './config.ts';
import { Db } from './db.ts';
import { type Ctx, Fail } from './ctx.ts';
import { Vault } from './lib/crypto.ts';
import { createMailer } from './lib/mailer.ts';
import { authRoutes } from './routes/auth.ts';
import { oidcRoutes, type Provider } from './routes/oidc.ts';
import { meRoutes } from './routes/me.ts';
import { orgRoutes } from './routes/org.ts';
import { adminRoutes } from './routes/admin.ts';
import { certificateRoutes } from './routes/certificates.ts';
import { current, SINGLE_ORG, tenant, Tenants } from './tenancy.ts';
import { logoOf, orgPublic, orgSettings } from './domain/org.ts';
import { localeOf, runWithT, setFallbackTranslator, translatorFor } from './i18n.ts';
import { setZoneProvider } from '../shared/time.ts';

export type AppOptions = { now?: () => number; providers?: Provider[]; rateLimits?: boolean };

export async function buildApp(cfg: Config, opts: AppOptions = {}) {
  const https = cfg.origin.startsWith('https:');
  const app = Fastify({
    // Exactly one proxy: the address it saw is used, never one the visitor wrote into a header.
    trustProxy: cfg.trustProxy ? (_address: string, hop: number) => hop === 0 : false, bodyLimit: 64 * 1024, requestTimeout: 30_000,
    routerOptions: { maxParamLength: 80 },
    logger: cfg.logLevel === 'silent' ? false : {
      level: cfg.logLevel,
      // Logs never carry query strings, bodies, cookies or addresses.
      serializers: { req: (r) => ({ method: r.method, path: r.url?.split('?')[0] }) },
      redact: ['req.headers', 'res.headers'],
    },
  });
  const mail = createMailer(cfg), now = opts.now ?? Date.now;
  // Multi-tenant: the same context object, but cfg, db, vault and org follow the organization of the current request.
  const tenants = cfg.tenancy === 'multi' ? new Tenants(cfg) : null;
  const c: Ctx = tenants
    ? { mail, log: app.log, now, get cfg() { return current.getStore()?.cfg ?? cfg; }, get db() { return tenant().db; }, get vault() { return tenant().vault; }, get org() { return tenant().org; } }
    : { cfg, db: new Db(cfg.dbPath), vault: new Vault(cfg.dataKey), mail, log: app.log, now, org: { ...SINGLE_ORG, name: cfg.brand } };
  // Messages are in the language of the request; outside requests, the organization's default.
  setFallbackTranslator(() => { try { const o = orgSettings(c); return translatorFor(o.locale, o); } catch { return translatorFor(cfg.locale, { preset: 'generic', terms: {} }); } });
  // Dates on the server use the time zone of the organization being served.
  setZoneProvider(() => { try { return orgSettings(c).timezone; } catch { return cfg.timezone; } });
  if (tenants) {
    // First of all: which organization is this? Unknown or disabled hosts get nothing, not even static files.
    app.addHook('onRequest', (req, reply, done) => {
      const t = tenants.resolve(req.host);
      if (!t) { reply.code(404).header('cache-control', 'no-store').send({ error: 'Unknown organization.', code: 'no_org' }); return; }
      current.run(t, done);
    });
  }

  await app.register(helmet, {
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        defaultSrc: ["'none'"], scriptSrc: ["'self'"], styleSrc: ["'self'"], imgSrc: ["'self'", 'data:'], fontSrc: ["'self'"], connectSrc: ["'self'"],
        manifestSrc: ["'self'"], workerSrc: ["'self'"], formAction: ["'self'"], baseUri: ["'none'"], frameAncestors: ["'none'"], objectSrc: ["'none'"],
        requireTrustedTypesFor: ["'script'"], trustedTypes: ['app'], ...(https ? { upgradeInsecureRequests: [] } : {}),
      },
    },
    crossOriginEmbedderPolicy: false, crossOriginOpenerPolicy: { policy: 'same-origin' }, crossOriginResourcePolicy: { policy: 'same-origin' },
    referrerPolicy: { policy: 'no-referrer' }, strictTransportSecurity: https ? { maxAge: 63_072_000, includeSubDomains: true } : false,
  });
  await app.register(cookie);
  if (opts.rateLimits !== false) await app.register(rateLimit, { max: 400, timeWindow: '1 minute', allowList: (req) => !req.url.startsWith('/api/') && !req.url.startsWith('/c/') });
  await app.register(multipart, { limits: { fileSize: 8 * 1024 * 1024, files: 1, fields: 2, parts: 3 } });
  app.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string' }, (req, body, done) => {
    // Only Apple's sign-in callback posts forms.
    if (!req.url.startsWith('/api/auth/apple/callback')) return done(new Fail(415, 'Unsupported format.'));
    done(null, Object.fromEntries(new URLSearchParams(body as string)));
  });

  app.addHook('onRequest', (req, _reply, done) => {
    const o = orgSettings(c);
    runWithT(translatorFor(localeOf(req, o.locale), o), done);
  });
  app.addHook('onRequest', async (req, reply) => {
    reply.header('permissions-policy', 'camera=(self), microphone=(), geolocation=(), payment=(), usb=(), publickey-credentials-get=(self), publickey-credentials-create=(self)');
    if (cfg.demo) reply.header('x-robots-tag', 'noindex, nofollow');
    if (!req.url.startsWith('/api/')) return;
    reply.header('cache-control', 'no-store');
    // CSRF: cookies are SameSite=Lax, and every change also needs a custom header
    // (which a foreign page cannot send without a CORS preflight we never answer) and our own Origin.
    if (req.method !== 'GET' && req.method !== 'HEAD' && req.url.split('?')[0] !== '/api/auth/apple/callback') {
      if (req.headers['x-app'] !== '1') throw new Fail(403, 'The request was refused.', 'csrf');
      const origin = req.headers.origin;
      if (origin !== undefined && origin !== c.cfg.origin) throw new Fail(403, 'The request was refused.', 'csrf');
      const site = req.headers['sec-fetch-site'];
      if (site !== undefined && site !== 'same-origin' && site !== 'none') throw new Fail(403, 'The request was refused.', 'csrf');
    }
  });

  app.setErrorHandler((err: FastifyError | Fail, req, reply) => {
    if (err instanceof Fail) return reply.code(err.status).send({ error: err.message, code: err.code });
    const status = err.statusCode ?? 500;
    if (status === 429) return reply.code(429).send({ error: tr('Too many requests. Please wait a moment.'), code: 'throttled' });
    if (status === 413) return reply.code(413).send({ error: tr('The file is too large (8 MB at most).'), code: 'too_large' });
    if (status < 500) return reply.code(status).send({ error: tr('The request is not valid.'), code: 'invalid' });
    req.log.error({ err }, 'request failed');
    return reply.code(500).send({ error: tr('Server error. Please try again.'), code: 'server' });
  });

  app.get('/api/health', async () => ({ ok: true, now: c.now() }));
  // The organization's logo, for everyone (it is shown on the sign-in screen). Raster images only; never run as a page.
  app.get('/api/org/logo', async (_req, reply) => {
    const l = logoOf(c);
    if (!l) return reply.code(404).send({ error: tr('Not found.'), code: 'not_found' });
    return reply.header('content-type', l.mime).header('cache-control', 'public, max-age=86400').header('content-security-policy', "default-src 'none'").header('content-disposition', 'inline; filename="logo"').send(Buffer.from(l.data, 'base64'));
  });
  // The installable app takes the organization's name and colour.
  app.get('/manifest.webmanifest', async (_req, reply) => {
    const o = orgPublic(c);
    return reply.header('content-type', 'application/manifest+json').header('cache-control', 'no-cache').send({
      name: o.name, short_name: o.name.slice(0, 24), lang: o.locale, dir: 'ltr', id: '/', start_url: '/', scope: '/', display: 'standalone', orientation: 'portrait',
      background_color: '#ffffff', theme_color: o.color, description: o.tagline || o.name,
      icons: [{ src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' }, { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png' }, { src: '/icons/icon-maskable.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' }],
    });
  });
  authRoutes(app, c);
  oidcRoutes(app, c, opts.providers);
  meRoutes(app, c);
  orgRoutes(app, c);
  adminRoutes(app, c);
  certificateRoutes(app, c);

  const hasWeb = existsSync(join(cfg.webDir, 'app', 'index.html'));
  if (hasWeb) {
    await app.register(fstatic, {
      root: cfg.webDir, index: false, wildcard: true, cacheControl: false,
      setHeaders: (res, path) => {
        res.header('cache-control', /[\\/]assets[\\/]/.test(path) ? 'public, max-age=31536000, immutable' : 'no-cache');
      },
    });
    app.get('/', (_q, r) => r.sendFile('app/index.html'));
    app.get('/admin', (_q, r) => r.header('x-robots-tag', 'noindex').sendFile('admin/index.html'));
  }
  app.setNotFoundHandler((req, reply) => {
    if (req.url.startsWith('/api/') || !hasWeb || req.method !== 'GET') return reply.code(404).send({ error: tr('Not found.'), code: 'not_found' });
    return reply.redirect('/');
  });
  // Housekeeping: expired rows go away daily.
  const sweep = () => {
    const now = c.now();
    c.db.run('DELETE FROM sessions WHERE expires_at < ?', now);
    c.db.run('DELETE FROM pending WHERE expires_at < ?', now);
    c.db.run('DELETE FROM throttle WHERE reset_at < ?', now);
  };
  const sweepAll = () => { if (tenants) for (const t of tenants.all()) current.run(t, sweep); else sweep(); };
  sweepAll();
  const timer = setInterval(sweepAll, 6 * 3_600_000);
  timer.unref();
  app.addHook('onClose', async () => { clearInterval(timer); if (tenants) tenants.close(); else c.db.close(); });
  return { app, c, tenants };
}
