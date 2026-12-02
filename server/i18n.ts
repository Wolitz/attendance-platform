// Server-side translation. Every request gets a translator for its language (the app's choice in
// the X-Locale header, then Accept-Language, then the organization's default) and its terminology.
// Code writes English; tr() returns the request's language.
import { AsyncLocalStorage } from 'node:async_hooks';
import type { FastifyRequest } from 'fastify';
import { isLocale, type Locale, type Params, pickLocale, type T, translator } from '../shared/i18n/index.ts';
import type { OrgSettings } from '../shared/types.ts';

const store = new AsyncLocalStorage<T>();
const cache = new Map<string, T>();
export function translatorFor(locale: Locale, org: Pick<OrgSettings, 'preset' | 'terms'>): T {
  const key = `${locale}|${org.preset}|${JSON.stringify(org.terms)}`;
  let t = cache.get(key);
  if (!t) { if (cache.size > 200) cache.clear(); t = translator(locale, org.preset, org.terms); cache.set(key, t); }
  return t;
}
export function localeOf(req: FastifyRequest, fallback: Locale): Locale {
  const h = req.headers['x-locale'];
  if (isLocale(h)) return h;
  const al = req.headers['accept-language'];
  return al ? pickLocale(al, fallback) : fallback;
}

let fallback: () => T = () => translator('en');
/** Used outside requests (scripts, background work): the organization's default language. */
export const setFallbackTranslator = (f: () => T) => { fallback = f; };
export const currentT = (): T => store.getStore() ?? fallback();
/** Translates English source text into the language of the current request. */
export const tr = (key: string, params?: Params | (string | number)[]) => currentT()(key, params as Params);
export const runWithT = <R>(t: T, fn: () => R) => store.run(t, fn);
