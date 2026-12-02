import { argon2, createCipheriv, createDecipheriv, createHash, createHmac, hkdfSync, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';

export const token = (bytes = 32) => randomBytes(bytes).toString('base64url');
export const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
export const randomDigits = (n: number) => Array.from({ length: n }, () => randomInt(10)).join('');
export function safeEqual(a: string, b: string): boolean {
  const x = createHash('sha256').update(a).digest();
  const y = createHash('sha256').update(b).digest();
  return timingSafeEqual(x, y);
}

/** AES-256-GCM for fields, with the column as associated data so values cannot be swapped between columns. */
export class Vault {
  #enc: Buffer;
  #mac: Buffer;
  constructor(master: Buffer) {
    // Fixed labels from the first release: changing them makes existing data unreadable.
    this.#enc = Buffer.from(hkdfSync('sha256', master, '', 'krug/field-encryption/1', 32));
    this.#mac = Buffer.from(hkdfSync('sha256', master, '', 'krug/mac/1', 32));
  }
  seal(column: string, plain: string): string;
  seal(column: string, plain: string | null | undefined): string | null;
  seal(column: string, plain: string | null | undefined): string | null {
    if (plain === null || plain === undefined || plain === '') return null;
    const iv = randomBytes(12);
    const c = createCipheriv('aes-256-gcm', this.#enc, iv);
    c.setAAD(Buffer.from(column));
    const body = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
    return `v1.${Buffer.concat([iv, c.getAuthTag(), body]).toString('base64url')}`;
  }
  open(column: string, sealed: string | null | undefined): string | null {
    if (!sealed) return null;
    if (!sealed.startsWith('v1.')) throw new Error('unknown ciphertext version');
    const b = Buffer.from(sealed.slice(3), 'base64url');
    const d = createDecipheriv('aes-256-gcm', this.#enc, b.subarray(0, 12), { authTagLength: 16 });
    d.setAAD(Buffer.from(column));
    d.setAuthTag(b.subarray(12, 28));
    return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8');
  }
  mac(purpose: string, value: string): string {
    return createHmac('sha256', this.#mac).update(`${purpose}\0${value}`).digest('hex');
  }
}

const ARGON = { memory: 19_456, passes: 2, parallelism: 1, tagLength: 32 };
const derive = (password: string, salt: Buffer, p: typeof ARGON) =>
  new Promise<Buffer>((ok, fail) =>
    argon2('argon2id', { message: Buffer.from(password.normalize('NFKC')), nonce: salt, ...p }, (e, out) => (e ? fail(e) : ok(out as Buffer))));

// Argon2 is memory-hard; cap how many run at once so a login flood cannot exhaust RAM.
let running = 0;
const queue: (() => void)[] = [];
async function limited<T>(fn: () => Promise<T>): Promise<T> {
  if (running >= 4) await new Promise<void>((r) => queue.push(r));
  running++;
  try { return await fn(); } finally { running--; queue.shift()?.(); }
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const out = await limited(() => derive(password, salt, ARGON));
  return `argon2id$${ARGON.memory}$${ARGON.passes}$${ARGON.parallelism}$${salt.toString('base64url')}$${out.toString('base64url')}`;
}
export async function verifyPassword(stored: string, password: string): Promise<boolean> {
  const [alg, m, t, p, salt, hash] = stored.split('$');
  if (alg !== 'argon2id') return false;
  const want = Buffer.from(hash, 'base64url');
  const got = await limited(() => derive(password, Buffer.from(salt, 'base64url'), { memory: +m, passes: +t, parallelism: +p, tagLength: want.length }));
  return timingSafeEqual(want, got);
}
let dummy: Promise<string> | null = null;
/** Spends the same time as a real check, so response time does not reveal whether an account exists. */
export async function fakeVerify(password: string): Promise<false> {
  dummy ??= hashPassword(token());
  await verifyPassword(await dummy, password);
  return false;
}

// RFC 6238 TOTP (SHA-1, 30 s, 6 digits), which is what authenticator apps support.
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export function base32(buf: Buffer): string {
  let bits = '';
  for (const b of buf) bits += b.toString(2).padStart(8, '0');
  return (bits.match(/.{1,5}/g) ?? []).map((c) => B32[parseInt(c.padEnd(5, '0'), 2)]).join('');
}
export function fromBase32(s: string): Buffer {
  const bits = [...s.toUpperCase().replace(/[^A-Z2-7]/g, '')].map((c) => B32.indexOf(c).toString(2).padStart(5, '0')).join('');
  return Buffer.from((bits.match(/.{8}/g) ?? []).map((b) => parseInt(b, 2)));
}
export function totpAt(secret: Buffer, step: number): string {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(step));
  const h = createHmac('sha1', secret).update(msg).digest();
  const o = h[19] & 15;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}
/** Returns the matched step, or null. Steps at or before `lastStep` are refused (replay). */
export function verifyTotp(secret: Buffer, code: string, lastStep: number, now = Date.now()): number | null {
  const step = Math.floor(now / 30_000);
  for (const s of [step - 1, step, step + 1]) if (s > lastStep && safeEqual(totpAt(secret, s), code)) return s;
  return null;
}
