// Languages: English source, Serbian Latin catalog, Cyrillic derived, per-request language on the server.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { make } from './helpers.ts';
import { format, pickLocale, toCyrillic, translator } from '../shared/i18n/index.ts';
import catalog from '../shared/i18n/sr.json' with { type: 'json' };

test('i18n: Cyrillic transliteration keeps placeholders, codes, emails and brands', () => {
  assert.equal(toCyrillic('Ljubljana, Njegoš, džep'), 'Љубљана, Његош, џеп');
  assert.equal(toCyrillic('Šifra {0} važi do {time}.'), 'Шифра {0} важи до {time}.');
  assert.equal(toCyrillic('Pišite na ana@example.com ili skenirajte QR kod'), 'Пишите на ana@example.com или скенирајте QR код');
  assert.equal(toCyrillic('nadživeti'), 'надживети', '"dž" across a prefix is two letters');
  assert.equal(toCyrillic('Face ID u iPhone telefonu'), 'Face ID у iPhone телефону');
});

test('i18n: placeholders and plural forms per language', () => {
  const en = translator('en'), sr = translator('sr-Latn'), cy = translator('sr-Cyrl');
  const key = 'Earned: {n, plural, one {# point} other {# points}}.';
  assert.equal(en(key, { n: 1 }), 'Earned: 1 point.');
  assert.equal(en(key, { n: 300 }), 'Earned: 300 points.');
  assert.equal(sr(key, { n: 1 }), 'Osvojeno: 1 bod.');
  assert.equal(sr(key, { n: 3 }), 'Osvojeno: 3 boda.');
  assert.equal(sr(key, { n: 25 }), 'Osvojeno: 25 bodova.');
  assert.equal(cy(key, { n: 22 }), 'Освојено: 22 бода.');
  assert.equal(format('{0} of {1}', ['a', 'b'] as any), 'a of b');
  assert.equal(en('Text that nobody translated'), 'Text that nobody translated', 'missing keys fall back to English');
});

test('i18n: overrides and presets replace whole sentences', () => {
  const t = translator('sr-Latn', 'generic', { 'sr:Session not found.': 'Termin nije pronađen.' });
  assert.equal(t('Session not found.'), 'Termin nije pronađen.');
  assert.equal(translator('sr-Cyrl', 'generic', { 'sr:Session not found.': 'Termin nije pronađen.' })('Session not found.'), 'Термин није пронађен.');
});

test('i18n: terminology presets', () => {
  assert.equal(translator('en', 'generic')('Session not found.'), 'Session not found.');
  assert.equal(translator('en', 'workshop')('Session not found.'), 'Workshop not found.');
  assert.equal(translator('sr-Latn', 'generic')('Choose a facilitator with an active role.'), 'Izaberite voditelja sa aktivnom ulogom.');
  assert.equal(translator('sr-Latn', 'constellation')('Choose a facilitator with an active role.'), 'Izaberite konstelatora sa aktivnom licencom.');
  assert.equal(translator('sr-Cyrl', 'constellation')('All facilitators'), 'Сви констелатори');
  assert.equal(translator('sr-Latn', 'generic')('Staff role granted'), 'Dodeljena uloga', 'adjective agreement holds');
});

test('i18n: language choice from the browser', () => {
  assert.equal(pickLocale('de-DE,en;q=0.8', 'sr-Latn'), 'en');
  assert.equal(pickLocale('sr-Cyrl-RS,sr;q=0.9', 'en'), 'sr-Cyrl');
  assert.equal(pickLocale('hr-HR', 'en'), 'sr-Latn');
  assert.equal(pickLocale('fr-FR', 'sr-Latn'), 'sr-Latn');
});

test('i18n: the server answers in the language of the request', async () => {
  const { Client } = await make();
  const u = new Client();
  const bad = { email: 'nobody@example.com', password: 'pogresna-lozinka' };
  assert.equal((await u.post('/api/auth/login', bad)).json.error, 'Email ili lozinka nisu ispravni.', 'organization default: Serbian Latin');
  assert.equal((await u.req('POST', '/api/auth/login', bad, { 'x-locale': 'en' })).json.error, 'The email or password is not correct.');
  assert.equal((await u.req('POST', '/api/auth/login', bad, { 'x-locale': 'sr-Cyrl' })).json.error, 'Email или лозинка нису исправни.');
  assert.equal((await u.req('POST', '/api/auth/login', bad, { 'accept-language': 'en-US,en;q=0.9' })).json.error, 'The email or password is not correct.');
});

test('i18n: every Serbian entry keeps the placeholders of its English key', () => {
  // Placeholder names only, not the word forms inside plural blocks ({n, plural, one {point} …}).
  const holes = (s: string) => [...s.matchAll(/(?<!(?:zero|one|two|few|many|other|=\d+)\s*)\{(\w+)\s*[,}]/g)].map((m) => m[1]).sort().join(',');
  for (const [en, sr] of Object.entries(catalog as Record<string, string>)) assert.equal(holes(sr), holes(en), en);
});
