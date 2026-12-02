import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { DEFAULT_SCALE, pointsFor, tierOf, DEFAULT_TIERS, validScale } from '../shared/scoring.ts';
import { departureInstant, formatDuration, HOUR, localDate, localTime, MIN, zonedToUtc } from '../shared/time.ts';
import { codeCheckByte, isMemberNo, looksRight, luhnDigit, weakCode } from '../shared/code.ts';
import { countryOfPhone, normalizePhone } from '../shared/countries.ts';
import { fromBase32, base32, hashPassword, totpAt, Vault, verifyPassword, verifyTotp } from '../server/lib/crypto.ts';
import { resolveTime } from '../server/domain/attendance.ts';
import { searchKey } from '../server/domain/people.ts';
import { allowedEndpoint } from '../server/lib/push.ts';
import { toCsv } from '../server/lib/excel.ts';

test('scoring matches the default table', () => {
  const expect = [0, 50, 60, 80, 100, 120, 150, 180, 210, 250, 300, 300, 300];
  expect.forEach((p, h) => assert.equal(pointsFor(h * HOUR, DEFAULT_SCALE), p, `${h}h`));
  assert.equal(pointsFor(45 * MIN, DEFAULT_SCALE), 0);
  assert.equal(pointsFor(3 * HOUR + 46 * MIN + 58_000, DEFAULT_SCALE), 80);
  assert.equal(pointsFor(4 * HOUR - 1, DEFAULT_SCALE), 80);
  assert.equal(pointsFor(11 * HOUR + 20 * MIN, DEFAULT_SCALE), 300);
  assert.equal(pointsFor(-5, DEFAULT_SCALE), 0);
  assert.equal(pointsFor(NaN, DEFAULT_SCALE), 0);
  assert.equal(validScale(DEFAULT_SCALE), null);
  assert.ok(validScale({ points: [50, 40], dailyCap: 300 }));
  assert.equal(tierOf(700, DEFAULT_TIERS).current.name, 'Silver');
});

test('time zone maths, including DST and midnight', () => {
  assert.equal(new Date(zonedToUtc('2026-11-28', '08:55')).toISOString(), '2026-11-28T07:55:00.000Z');
  assert.equal(new Date(zonedToUtc('2026-07-01', '08:55')).toISOString(), '2026-07-01T06:55:00.000Z');
  // Clocks go forward on 29 March 2026 and back on 25 October 2026.
  assert.equal(zonedToUtc('2026-03-29', '12:00') - zonedToUtc('2026-03-28', '12:00'), 23 * HOUR);
  assert.equal(zonedToUtc('2026-10-25', '12:00') - zonedToUtc('2026-10-24', '12:00'), 25 * HOUR);
  const inAt = zonedToUtc('2026-11-28', '18:00') + 12_000;
  assert.equal(localTime(departureInstant(inAt, '23:30')), '23:30');
  assert.equal(localDate(departureInstant(inAt, '00:30')), '2026-11-29');
  assert.equal(departureInstant(inAt, '18:00'), inAt);
  assert.equal(formatDuration(11 * HOUR + 20 * MIN), '11h 20min');
  assert.equal(formatDuration(45 * MIN), '45 min');
});

test('codes: weak ones refused, one check byte catches typos but hides the code', async () => {
  for (const w of ['111111', '123456', '654321', '987654', '121212', '345345', '12345', 'abcdef', '890123']) assert.ok(weakCode(w), w);
  assert.equal(weakCode('482915'), null);
  const v = { salt: 'salt', check: await codeCheckByte('salt', '482915') };
  assert.ok(await looksRight(v, '482915'));
  let pass = 0;
  for (let i = 0; i < 4000; i++) if (await looksRight(v, String(i * 250).padStart(6, '0'))) pass++;
  assert.ok(pass > 3 && pass < 40, `${pass} of 4000 random codes share the byte`);
});

test('member numbers', () => {
  const body = '4829130';
  const no = body + luhnDigit(body);
  assert.ok(isMemberNo(no));
  for (let i = 0; i < 8; i++) { const d = (Number(no[i]) + 1) % 10; assert.ok(!isMemberNo(no.slice(0, i) + d + no.slice(i + 1))); }
});

test('phones and countries', () => {
  assert.equal(normalizePhone('+381', '064 123-45-67'), '+381641234567');
  assert.equal(normalizePhone('+381', '12'), null);
  assert.equal(countryOfPhone('+385911234567')?.name, 'Hrvatska');
  assert.equal(countryOfPhone('+38641234567')?.name, 'Slovenija');
});

test('search ignores case and accents', () => {
  assert.equal(searchKey('Đorđe', 'Šćepanović'), 'djordje scepanovic');
});

test('vault: round trip, wrong column and tampering fail', () => {
  const v = new Vault(randomBytes(32));
  const s = v.seal('a', 'tema rada');
  assert.equal(v.open('a', s), 'tema rada');
  assert.throws(() => v.open('b', s));
  assert.throws(() => v.open('a', s.slice(0, -2) + (s.endsWith('AA') ? 'BB' : 'AA')));
  assert.throws(() => new Vault(randomBytes(32)).open('a', s));
  assert.notEqual(v.seal('a', 'x'), v.seal('a', 'x'));
  assert.equal(v.seal('a', ''), null);
});

test('argon2id password hashing', async () => {
  const h = await hashPassword('Šifra čuvana');
  assert.ok(h.startsWith('argon2id$'));
  assert.ok(await verifyPassword(h, 'Šifra čuvana'));
  assert.ok(!(await verifyPassword(h, 'Šifra cuvana')));
});

test('TOTP: RFC 6238 vectors and replay protection', () => {
  const k = Buffer.from('12345678901234567890');
  assert.equal(totpAt(k, Math.floor(59 / 30)), '287082');
  assert.equal(totpAt(k, Math.floor(1111111109 / 30)), '081804');
  assert.equal(totpAt(k, Math.floor(20000000000 / 30)), '353130');
  assert.deepEqual(fromBase32(base32(k)), k);
  const now = 1_700_000_000_000, step = Math.floor(now / 30_000);
  assert.equal(verifyTotp(k, totpAt(k, step), 0, now), step);
  assert.equal(verifyTotp(k, totpAt(k, step), step, now), null);
  assert.equal(verifyTotp(k, totpAt(k, step - 3), 0, now), null);
});

test('trusted time', () => {
  const now = 1_800_000_000_000;
  const e = (o: object) => ({ deviceTime: now - HOUR, offset: 0, seq: 5, ...o });
  assert.deepEqual(resolveTime(e({}), now, now, null), { at: now - HOUR, reasons: [], offline: true });
  // Phone clock 40 minutes slow the whole time: corrected, not flagged.
  const slow = 40 * MIN;
  assert.deepEqual(resolveTime(e({ deviceTime: now - HOUR - slow, offset: slow }), now - slow, now, null), { at: now - HOUR, reasons: [], offline: true });
  // Clock moved after the last contact with the server.
  assert.deepEqual(resolveTime(e({ deviceTime: now - 4 * HOUR, offset: 0 }), now - 3 * HOUR, now, null).reasons, ['clock_changed']);
  assert.deepEqual(resolveTime(e({ deviceTime: now + 2 * HOUR }), now, now, null).reasons, ['future']);
  assert.ok(resolveTime(e({ deviceTime: now + 2 * HOUR }), now, now, null).at <= now);
  assert.deepEqual(resolveTime(e({}), now, now, { seq: 4, at: now - 10 * MIN }).reasons, ['clock_back']);
  assert.deepEqual(resolveTime(e({ seq: 3 }), now, now, { seq: 4, at: now - 2 * HOUR }).reasons, ['out_of_order']);
  assert.deepEqual(resolveTime(e({ deviceTime: now - 80 * HOUR }), now, now, null).reasons, ['late_sync']);
});

test('push endpoints are limited to known services', () => {
  assert.ok(allowedEndpoint('https://fcm.googleapis.com/fcm/send/abc'));
  assert.ok(allowedEndpoint('https://web.push.apple.com/x'));
  for (const bad of ['http://fcm.googleapis.com/x', 'https://169.254.169.254/', 'https://fcm.googleapis.com.evil.test/', 'https://evil.test/?fcm.googleapis.com', 'https://fcm.googleapis.com:8443/', 'https://u@fcm.googleapis.com/', 'file:///etc/passwd', 'x'])
    assert.ok(!allowedEndpoint(bad), bad);
});

test('CSV stops formula injection and quotes properly', () => {
  const out = toCsv([{ title: 'A' }, { title: 'B' }], [['=1+1', -5], ['@x', 'a;"b"\nc']]);
  assert.equal(out, '﻿A;B\r\n\'=1+1;-5\r\n\'@x;"a;""b""\nc"\r\n');
});
