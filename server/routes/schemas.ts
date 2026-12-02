import { z } from 'zod';
import { bad } from '../ctx.ts';
import { isDate, isTime } from '../../shared/time.ts';
import { COUNTRIES, SOURCES } from '../../shared/countries.ts';

export function parse<T extends z.ZodType>(schema: T, value: unknown): z.infer<T> {
  const r = schema.safeParse(value);
  if (!r.success) {
    const i = r.error.issues[0];
    throw bad(i.message.startsWith('!') ? i.message.slice(1) : 'Invalid input: {0}.', 'invalid', [i.path.join('.') || 'data']);
  }
  return r.data;
}
// Messages starting with "!" are shown to the person (translated by bad()).
export const id = z.uuid();
export const email = z.string().max(254).transform((s) => s.trim().toLowerCase()).pipe(z.email('!The email address is not valid.'));
export const name = z.string().trim().min(1, '!First and last name are required.').max(60, '!The name is too long.').regex(/^[\p{L}\p{M}' .\-]+$/u, '!The name contains characters that are not allowed.');
export const text = (max: number) => z.string().trim().max(max).transform((s) => s.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, ''));
export const need = (max: number, msg: string) => z.string().trim().min(1, `!${msg}`).max(max);
export const phone = z.string().regex(/^\+\d{8,15}$/, '!The phone number is not valid.');
export const date = z.string().refine(isDate, '!The date is not valid.');
export const time = z.string().refine(isTime, '!The time is not valid.');
export const country = z.enum(COUNTRIES.map((c) => c.name) as [string, ...string[]]);
export const source = z.enum(SOURCES);
const COMMON = new Set(['password123', 'lozinka123', '1234567890', 'qwertyuiop', 'password1234', 'lozinka1234', 'aaaaaaaaaa', '0123456789', 'iloveyou12', 'qwerty1234', '1q2w3e4r5t', 'beograd123', 'zagreb1234']);
export const password = z.string().min(10, '!The password must have at least 10 characters.').max(200, '!The password is too long.')
  .refine((p) => !COMMON.has(p.toLowerCase()) && new Set(p).size >= 4, '!That password is too common. Choose another.');
export const page = z.object({ page: z.coerce.number().int().min(0).max(10_000).default(0), q: z.string().max(80).default('') });

export const workshop = z.object({
  title: need(80, 'Enter the session name.'), city: need(60, 'Enter the city.'), venue: need(100, 'Enter the venue.'),
  address: text(140).default(''), note: text(500).default(''), date, start: time, end: time, constellatorId: id, staff: z.array(id).max(20).default([]),
});
export const code = z.string().regex(/^\d{6}$/, '!The code must have exactly 6 digits.');

const stamp = {
  id, deviceTime: z.number().int().min(1_600_000_000_000).max(4_000_000_000_000),
  offset: z.number().int().min(-4e12).max(4e12).nullable(), seq: z.number().int().min(1).max(1e9), back: z.boolean().optional(),
};
const shortCode = z.string().regex(/^\d{6}$/);
export const syncBody = z.object({
  deviceId: id, clientNow: z.number().int().min(0).max(4_000_000_000_000),
  events: z.array(z.discriminatedUnion('type', [
    z.object({ ...stamp, type: z.literal('checkin'), workshopId: id.nullable(), code: shortCode }),
    z.object({ ...stamp, type: z.literal('checkout'), workshopId: id.nullable(), code: shortCode }),
    z.object({ ...stamp, type: z.literal('claim'), workshopId: id, time }),
    z.object({ ...stamp, type: z.literal('org_in'), workshopId: id, personId: id }),
    z.object({ ...stamp, type: z.literal('org_out'), workshopId: id, personId: id }),
    z.object({ ...stamp, type: z.literal('org_out_at'), workshopId: id, personId: id, time }),
    z.object({ ...stamp, type: z.literal('walkin'), workshopId: id, personId: id, firstName: name, lastName: name, phone: phone.nullable(), email: email.nullable(), city: text(60).nullable(), gdprPaper: z.boolean(), waiverPaper: z.boolean() }),
  ])).max(100),
});
