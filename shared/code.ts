// Six-digit workshop codes.
//
// Phones must catch typos with no signal, but must never hold anything the real
// code could be recovered from. So a phone gets only one byte of
// HMAC(salt, code): enough to reject 255 of 256 typos, yet some 3,900 codes
// share it, so it does not reveal the code. The server makes the real decision.

export const CODE_LENGTH = 6;
export const isCode = (s: string) => /^\d{6}$/.test(s);

/** Rejects codes people would guess first. */
export function weakCode(code: string): string | null {
  if (!isCode(code)) return 'The code must have exactly 6 digits.';
  if (new Set(code).size < 3) return 'The code is too simple: use at least 3 different digits.';
  const d = [...code].map(Number);
  const up = d.every((v, i) => i === 0 || v === (d[i - 1] + 1) % 10);
  const down = d.every((v, i) => i === 0 || v === (d[i - 1] + 9) % 10);
  if (up || down) return 'The code must not be a run of consecutive digits.';
  if (code.slice(0, 3) === code.slice(3)) return 'The code must not be a repeated block of digits.';
  return null;
}

export type Verifier = { salt: string; check: number };

export async function codeCheckByte(salt: string, code: string): Promise<number> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', enc.encode(salt), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(code)))[0];
}

export async function looksRight(v: Verifier, code: string): Promise<boolean> {
  return (await codeCheckByte(v.salt, code)) === v.check;
}

// ───────────── rotating codes ─────────────
// A workshop can show a code that changes every 30 seconds (TOTP-style, RFC 4226 truncation over HMAC-SHA256).
// A phone without signal keeps the code and the moment of the tap; the server checks the code against that moment
// when it syncs. A photo of the QR code is useful for about a minute instead of all day.
export const ROTATE_STEP = 30_000;
/** Steps accepted before the current one (the code on screen may be up to ~90 s old when it reaches the server) and after it (clock drift). */
export const ROTATE_BACK = 2, ROTATE_AHEAD = 1;
export const stepAt = (t: number) => Math.floor(t / ROTATE_STEP);
export function stepBytes(step: number): Uint8Array<ArrayBuffer> {
  const b = new Uint8Array(8);
  let n = step;
  for (let i = 7; i >= 0; i--) { b[i] = n % 256; n = Math.floor(n / 256); }
  return b;
}
export function truncate(mac: Uint8Array): string {
  const o = mac[mac.length - 1] & 0x0f;
  const v = ((mac[o] & 0x7f) << 24) | (mac[o + 1] << 16) | (mac[o + 2] << 8) | mac[o + 3];
  return String(v % 1_000_000).padStart(6, '0');
}
const fromB64 = (s: string) => Uint8Array.from(atob(s), (ch) => ch.charCodeAt(0));
/** The code for one step, in a browser (the organizer's phone shows it, offline too). */
export async function rotatingCode(keyB64: string, step: number): Promise<string> {
  const key = await crypto.subtle.importKey('raw', fromB64(keyB64), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return truncate(new Uint8Array(await crypto.subtle.sign('HMAC', key, stepBytes(step))));
}

// Member numbers replace personal QR codes: 7 random digits + Luhn check digit.
export function luhnDigit(body: string): number {
  let sum = 0;
  for (let i = 0; i < body.length; i++) {
    let d = Number(body[body.length - 1 - i]);
    if (i % 2 === 0) { d *= 2; if (d > 9) d -= 9; }
    sum += d;
  }
  return (10 - (sum % 10)) % 10;
}
export const isMemberNo = (s: string) => /^\d{8}$/.test(s) && luhnDigit(s.slice(0, 7)) === Number(s[7]);
export const formatMemberNo = (s: string) => `${s.slice(0, 4)} ${s.slice(4)}`;
