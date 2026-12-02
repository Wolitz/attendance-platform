import nodemailer from 'nodemailer';
import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT, type Config } from '../config.ts';

/** fromName: shown as the sender (the organization's name); the address stays the server's. */
export type Mail = { to: string; subject: string; text: string; fromName?: string };
export interface Mailer { send(m: Mail): Promise<void>; outbox: Mail[] }

export function createMailer(cfg: Config): Mailer {
  const outbox: Mail[] = [];
  if (cfg.smtp) {
    const t = nodemailer.createTransport(cfg.smtp.url, { from: cfg.smtp.from });
    const address = /<([^>]+)>/.exec(cfg.smtp.from)?.[1] ?? cfg.smtp.from;
    return { outbox, send: async ({ fromName, ...m }) => { await t.sendMail({ ...m, ...(fromName ? { from: { name: fromName.replace(/[\r\n"<>]/g, ''), address } } : {}) }); } };
  }
  // Development only (config refuses to start production without SMTP): keep mail locally.
  return {
    outbox,
    send: async (m) => {
      outbox.push(m);
      if (cfg.dbPath !== ':memory:') {
        mkdirSync(join(ROOT, 'data'), { recursive: true });
        appendFileSync(join(ROOT, 'data', 'dev-outbox.txt'), `--- ${new Date().toISOString()}  ${m.to}\n${m.subject}\n${m.text}\n\n`);
      }
    },
  };
}
