import { DatabaseSync, type SQLInputValue, type StatementSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export type Row = Record<string, any>;

/** A migration that rebuilds a table runs with foreign keys off, then every reference is checked. */
export type Migration = string | { sql: string; rebuild: true };
export const MIGRATIONS: Migration[] = [
  `
  CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
  CREATE TABLE scoring (id INTEGER PRIMARY KEY, effective_from INTEGER NOT NULL, scale TEXT NOT NULL, created_by TEXT, created_at INTEGER NOT NULL) STRICT;

  CREATE TABLE persons (
    id TEXT PRIMARY KEY, member_no TEXT NOT NULL UNIQUE,
    first_name TEXT NOT NULL, last_name TEXT NOT NULL,
    search TEXT NOT NULL,
    email TEXT UNIQUE, phone_enc TEXT, city TEXT, country TEXT, source TEXT,
    gdpr_at INTEGER, gdpr_version TEXT, gdpr_method TEXT,
    waiver_at INTEGER, waiver_version TEXT, waiver_method TEXT, waiver_name TEXT,
    blocked INTEGER NOT NULL DEFAULT 0, block_note_enc TEXT,
    created_via TEXT NOT NULL, created_at INTEGER NOT NULL, import_batch TEXT, deleted_at INTEGER
  ) STRICT;
  CREATE INDEX persons_search ON persons(search);
  CREATE INDEX persons_city ON persons(city);

  CREATE TABLE accounts (
    id TEXT PRIMARY KEY, person_id TEXT UNIQUE REFERENCES persons(id), email TEXT NOT NULL UNIQUE,
    password_hash TEXT, role TEXT NOT NULL DEFAULT 'participant' CHECK (role IN ('participant','admin')),
    totp_enc TEXT, totp_last_step INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL
  ) STRICT;
  CREATE TABLE identities (provider TEXT NOT NULL, subject TEXT NOT NULL, account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, PRIMARY KEY (provider, subject)) STRICT;
  CREATE TABLE pending (
    id TEXT PRIMARY KEY, purpose TEXT NOT NULL, email TEXT NOT NULL, code_hash TEXT NOT NULL, payload_enc TEXT,
    attempts INTEGER NOT NULL DEFAULT 0, expires_at INTEGER NOT NULL
  ) STRICT;
  CREATE TABLE sessions (
    token_hash TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('app','admin')), created_at INTEGER NOT NULL, last_seen INTEGER NOT NULL,
    expires_at INTEGER NOT NULL, elevated_until INTEGER NOT NULL DEFAULT 0, challenge TEXT, agent TEXT
  ) STRICT;
  CREATE INDEX sessions_account ON sessions(account_id);
  CREATE TABLE passkeys (
    id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    public_key TEXT NOT NULL, counter INTEGER NOT NULL, transports TEXT, created_at INTEGER NOT NULL
  ) STRICT;
  CREATE TABLE throttle (key TEXT PRIMARY KEY, count INTEGER NOT NULL, reset_at INTEGER NOT NULL) STRICT;

  CREATE TABLE licenses (
    id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('konstelator','organizator')), active INTEGER NOT NULL DEFAULT 1,
    granted_at INTEGER NOT NULL, granted_by TEXT, revoked_at INTEGER
  ) STRICT;

  CREATE TABLE workshops (
    id TEXT PRIMARY KEY, group_id TEXT, title TEXT NOT NULL, city TEXT NOT NULL, venue TEXT NOT NULL, address TEXT NOT NULL DEFAULT '',
    note TEXT NOT NULL DEFAULT '', starts_at INTEGER NOT NULL, ends_at INTEGER NOT NULL CHECK (ends_at > starts_at),
    constellator_id TEXT NOT NULL REFERENCES licenses(id), created_by TEXT,
    status TEXT NOT NULL DEFAULT 'published' CHECK (status IN ('published','cancelled')), created_at INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX workshops_start ON workshops(starts_at);
  CREATE TABLE workshop_staff (workshop_id TEXT NOT NULL REFERENCES workshops(id), license_id TEXT NOT NULL REFERENCES licenses(id), PRIMARY KEY (workshop_id, license_id)) STRICT;
  CREATE TABLE workshop_codes (
    id INTEGER PRIMARY KEY, workshop_id TEXT NOT NULL REFERENCES workshops(id), kind TEXT NOT NULL CHECK (kind IN ('entry','exit')),
    code_enc TEXT NOT NULL, salt TEXT NOT NULL, check_byte INTEGER NOT NULL, valid_from INTEGER NOT NULL, valid_to INTEGER
  ) STRICT;
  CREATE INDEX codes_workshop ON workshop_codes(workshop_id, kind);

  CREATE TABLE attendance (
    id TEXT PRIMARY KEY, workshop_id TEXT REFERENCES workshops(id), person_id TEXT NOT NULL REFERENCES persons(id),
    day TEXT NOT NULL, label TEXT, label_city TEXT,
    check_in INTEGER NOT NULL, check_out INTEGER, in_method TEXT NOT NULL, out_method TEXT, in_by TEXT, out_by TEXT,
    raw_points INTEGER NOT NULL DEFAULT 0, points INTEGER NOT NULL DEFAULT 0,
    review TEXT NOT NULL DEFAULT 'ok' CHECK (review IN ('ok','pending','rejected')), reasons TEXT NOT NULL DEFAULT '[]',
    claim INTEGER, badge INTEGER NOT NULL DEFAULT 0, import_batch TEXT, created_at INTEGER NOT NULL,
    CHECK (check_out IS NULL OR check_out >= check_in)
  ) STRICT;
  CREATE UNIQUE INDEX attendance_once ON attendance(workshop_id, person_id) WHERE workshop_id IS NOT NULL;
  CREATE INDEX attendance_person ON attendance(person_id, day);

  CREATE TABLE events (
    id TEXT PRIMARY KEY, account_id TEXT NOT NULL, device_id TEXT NOT NULL, type TEXT NOT NULL, at INTEGER NOT NULL,
    device_time INTEGER NOT NULL, seq INTEGER NOT NULL, status TEXT NOT NULL, message TEXT NOT NULL, reasons TEXT NOT NULL, received_at INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX events_account ON events(account_id, received_at);
  CREATE TABLE devices (account_id TEXT NOT NULL, device_id TEXT NOT NULL, last_seq INTEGER NOT NULL, last_at INTEGER NOT NULL, PRIMARY KEY (account_id, device_id)) STRICT;

  CREATE TABLE works (
    id TEXT PRIMARY KEY, person_id TEXT NOT NULL REFERENCES persons(id), ordinal INTEGER NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('waiting','planned','done','cancelled')),
    workshop_id TEXT REFERENCES workshops(id), date INTEGER, topic_enc TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, import_batch TEXT
  ) STRICT;
  CREATE INDEX works_person ON works(person_id);
  CREATE INDEX works_workshop ON works(workshop_id);
  CREATE UNIQUE INDEX works_one_waiting ON works(person_id) WHERE status = 'waiting';

  CREATE TABLE adjustments (
    id TEXT PRIMARY KEY, person_id TEXT NOT NULL REFERENCES persons(id), amount INTEGER NOT NULL, visits INTEGER NOT NULL DEFAULT 0,
    reason TEXT NOT NULL, created_by TEXT, created_at INTEGER NOT NULL, import_batch TEXT
  ) STRICT;
  CREATE INDEX adjustments_person ON adjustments(person_id);

  CREATE TABLE follows (person_id TEXT NOT NULL, license_id TEXT NOT NULL REFERENCES licenses(id), PRIMARY KEY (person_id, license_id)) STRICT;
  CREATE TABLE push_subs (endpoint TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, p256dh TEXT NOT NULL, auth TEXT NOT NULL, created_at INTEGER NOT NULL) STRICT;
  CREATE TABLE import_batches (id TEXT PRIMARY KEY, file_name TEXT NOT NULL, created_by TEXT NOT NULL, created_at INTEGER NOT NULL, summary TEXT NOT NULL, undone_at INTEGER) STRICT;

  CREATE TABLE audit (id INTEGER PRIMARY KEY, at INTEGER NOT NULL, actor TEXT NOT NULL, action TEXT NOT NULL, target TEXT, detail TEXT NOT NULL, prev TEXT NOT NULL, hash TEXT NOT NULL) STRICT;
  CREATE TRIGGER audit_no_update BEFORE UPDATE ON audit BEGIN SELECT RAISE(ABORT, 'audit log is append-only'); END;
  CREATE TRIGGER audit_no_delete BEFORE DELETE ON audit BEGIN SELECT RAISE(ABORT, 'audit log is append-only'); END;
  `,
  // 2: rotating codes; the badge column left from the removed badge feature goes away.
  `
  ALTER TABLE workshops ADD COLUMN rotate_enc TEXT;
  ALTER TABLE attendance DROP COLUMN badge;
  `,
  // 3: staff roles replace the two licence kinds of the first version.
  { rebuild: true, sql: `
  CREATE TABLE licenses_new (
    id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('manager','facilitator','organizer','checkin')), active INTEGER NOT NULL DEFAULT 1,
    granted_at INTEGER NOT NULL, granted_by TEXT, revoked_at INTEGER
  ) STRICT;
  INSERT INTO licenses_new SELECT id, email, name, CASE kind WHEN 'konstelator' THEN 'facilitator' ELSE 'organizer' END, active, granted_at, granted_by, revoked_at FROM licenses;
  DROP TABLE licenses;
  ALTER TABLE licenses_new RENAME TO licenses;
  ` },
  // 4: programs and recurring series.
  `
  CREATE TABLE programs (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', color TEXT NOT NULL DEFAULT '#5b1f63',
    archived INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL
  ) STRICT;
  CREATE TABLE series (
    id TEXT PRIMARY KEY, program_id TEXT REFERENCES programs(id), rule TEXT NOT NULL, details TEXT NOT NULL,
    created_by TEXT, created_at INTEGER NOT NULL, ended_at INTEGER
  ) STRICT;
  ALTER TABLE workshops ADD COLUMN program_id TEXT REFERENCES programs(id);
  ALTER TABLE workshops ADD COLUMN series_id TEXT REFERENCES series(id);
  CREATE INDEX workshops_series ON workshops(series_id);
  CREATE INDEX workshops_program ON workshops(program_id);
  `,
  // 5: answers to the organization's own participant fields, encrypted.
  `ALTER TABLE persons ADD COLUMN custom_enc TEXT;`,
  // 6: certificates of attended hours. The contents are frozen at issue; the code is looked up by its keyed hash.
  `CREATE TABLE certificates (
    id TEXT PRIMARY KEY, code_hash TEXT NOT NULL UNIQUE, code_enc TEXT NOT NULL, person_id TEXT NOT NULL REFERENCES persons(id),
    program_id TEXT REFERENCES programs(id), title TEXT NOT NULL, from_day TEXT NOT NULL, to_day TEXT NOT NULL,
    minutes INTEGER NOT NULL, sessions INTEGER NOT NULL, details TEXT NOT NULL,
    issued_by TEXT NOT NULL, issued_at INTEGER NOT NULL, revoked_at INTEGER
  ) STRICT;
  CREATE INDEX certificates_person ON certificates(person_id);`,
];

export class Db {
  readonly raw: DatabaseSync;
  #cache = new Map<string, StatementSync>();
  #depth = 0;

  constructor(path: string) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    this.raw = new DatabaseSync(path);
    this.raw.exec(`PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA foreign_keys = ON;
      PRAGMA busy_timeout = 5000; PRAGMA trusted_schema = OFF; PRAGMA secure_delete = ON;`);
    const version = (this.raw.prepare('PRAGMA user_version').get() as Row).user_version as number;
    for (let v = version; v < MIGRATIONS.length; v++) {
      const m = MIGRATIONS[v];
      if (typeof m === 'string') { this.tx(() => { this.raw.exec(m); this.raw.exec(`PRAGMA user_version = ${v + 1}`); }); continue; }
      this.raw.exec('PRAGMA foreign_keys = OFF');
      try {
        this.tx(() => {
          this.raw.exec(m.sql);
          const broken = this.raw.prepare('PRAGMA foreign_key_check').all();
          if (broken.length) throw new Error(`Migration ${v + 1} broke ${broken.length} references.`);
          this.raw.exec(`PRAGMA user_version = ${v + 1}`);
        });
      } finally { this.raw.exec('PRAGMA foreign_keys = ON'); }
    }
  }

  #stmt(sql: string): StatementSync {
    let s = this.#cache.get(sql);
    if (!s) { s = this.raw.prepare(sql); this.#cache.set(sql, s); }
    return s;
  }
  get<T = Row>(sql: string, ...args: SQLInputValue[]): T | undefined { return this.#stmt(sql).get(...args) as T | undefined; }
  all<T = Row>(sql: string, ...args: SQLInputValue[]): T[] { return this.#stmt(sql).all(...args) as T[]; }
  run(sql: string, ...args: SQLInputValue[]): number { return Number(this.#stmt(sql).run(...args).changes); }

  /** Inserts from an object. Column names come from code only, never from user input. */
  insert(table: string, values: Record<string, SQLInputValue>): void {
    const cols = Object.keys(values);
    this.run(`INSERT INTO ${table} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`, ...Object.values(values));
  }
  update(table: string, id: string, values: Record<string, SQLInputValue>): number {
    const cols = Object.keys(values);
    return cols.length ? this.run(`UPDATE ${table} SET ${cols.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`, ...Object.values(values), id) : 0;
  }

  /** Synchronous transaction; nested calls become savepoints. */
  tx<T>(fn: () => T): T {
    const depth = this.#depth++;
    const sp = `sp${depth}`;
    this.raw.exec(depth === 0 ? 'BEGIN IMMEDIATE' : `SAVEPOINT ${sp}`);
    try {
      const out = fn();
      if (out instanceof Promise) throw new Error('tx callback must be synchronous');
      this.raw.exec(depth === 0 ? 'COMMIT' : `RELEASE ${sp}`);
      return out;
    } catch (e) {
      this.raw.exec(depth === 0 ? 'ROLLBACK' : `ROLLBACK TO ${sp}; RELEASE ${sp}`);
      throw e;
    } finally { this.#depth--; }
  }
  close() { this.raw.close(); }
}
