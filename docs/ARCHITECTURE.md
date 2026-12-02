# Architecture

The platform grew out of an attendance app built for one workshop organizer. The first customer's wording, levels and points table live on as one **preset**, not as a fork: every customer runs the same code with different settings.

Guiding rule: keep the stack (Node 24, Fastify, SQLite, React/Vite, PWA), and do not overengineer the first release.

## 1. Organizations (multi-tenancy)

**One SQLite database per organization**, plus one small control database.

```
data/
  control.db            organizations, domains (host → org)
  orgs/<org-id>.db      everything else, same schema as before
```

- **Two modes.**
  - *Single* (the default for self-hosting): `DB_PATH` points to one database. Behaviour is identical to before; there is no control database.
  - *Multi* (`TENANCY=multi`, `DATA_DIR=...`): the organization is resolved from the request's `Host` header through `control.db`.
- **Isolation.**
  - Data: physical. A query can only ever see its own organization's file.
  - Keys: each organization gets its own encryption key, derived with `HKDF(DATA_KEY, org id)`.
  - Sessions: separate. Session tokens live in the organization's own database, and cookies are `__Host-` cookies bound to that host.
  - A request whose host matches no organization gets a 404 before any route runs.
- **How it is wired.** Route and domain code already takes a context `c` (`c.db`, `c.vault`, …). In multi mode, `c` reads the current organization from an `AsyncLocalStorage` store, which is set once per request in an `onRequest` hook. The domain code does not change; only the plumbing does.
- **Platform owner.** A CLI for now: `npm run org -- create <slug> "<name>" --host <host>`, and the same command for `list`, `domain` and `disable`. A web interface for the platform owner is planned together with managed hosting.
- **Background work** (expired-session sweep) loops over all organizations.
- **Backups:** one encrypted file per organization; restore and deletion are per customer (GDPR erasure of a whole customer means deleting one file and its backups).

## 2. Organization settings

Stored in the organization's own `settings` table and served to the apps in their snapshots:

| Setting | Default | Used for |
|---|---|---|
| `org.name` | "My organization" | Header, emails, sign-in screen |
| `org.timezone` | `Europe/Belgrade` (single mode, for compatibility); otherwise chosen at creation | Local dates, windows, daily points cap |
| `org.locale` | `en` | Default interface language (each user can switch) |
| `org.color` | brand purple | Accent colour; the whole palette is derived from it |
| `org.preset` | `generic` | Terminology preset (section 4) |
| `org.terms` | `{}` | Per-key overrides of the preset |

**Time zone.** `shared/time.ts` used a constant zone. It now asks a *zone provider*:
- In the browser, the provider returns the zone from the snapshot.
- On the server, it returns the zone of the organization in the current request (from the same `AsyncLocalStorage` store).

Times stay UTC milliseconds everywhere; only display, "which day is it", and the daily window use the zone.

## 3. Roles and permissions

| Role | Where it lives | Can |
|---|---|---|
| Platform owner | CLI with server access | Create, disable and route organizations |
| Organization admin | `accounts.role = 'admin'` (admin panel, own login) | Everything in its organization |
| Event manager (`manager`) | Staff entry | Create, edit and cancel **any** session; run any session (live, door, codes, works) |
| Facilitator (`facilitator`) | Staff entry | Lead sessions; create sessions; run the sessions they lead, created, or are assigned to |
| Session organizer (`organizer`) | Staff entry | Create sessions; run the sessions they created or are assigned to |
| Check-in operator (`checkin`) | Staff entry | Live view and door on sessions they are assigned to. No session editing and no code changes |
| Participant | Account | Their own data |

- Staff rights stay **email-bound entries** (the old "licences"): revoking one takes effect on the next request, and a revoked phone loses its cached data at the next contact. Existing rows migrate: `konstelator → facilitator`, `organizator → organizer`.
- One permission table (`shared/roles.ts`, e.g. `can(kind, 'session.create')`) is used by the **server** for every check. The apps use the same table only to hide buttons; hiding is never the protection.

## 4. Languages and terminology

- **Catalogs:** `shared/i18n/en.ts` and `shared/i18n/sr.ts` (Serbian Latin). Keys are dotted (`checkin.welcome`); `{name}` placeholders are filled at render time; plural forms use `Intl.PluralRules`.
- **Serbian Cyrillic is generated** from the Latin catalog by a deterministic transliteration (handling `lj`, `nj`, `dž`, and leaving codes, emails and URLs alone), so there is one Serbian text to maintain. Locales: `en`, `sr-Latn`, `sr-Cyrl`.
- **Server messages:**
  - Errors carry a stable `code` plus parameters, and the message is rendered in the request's language: the user's choice, then the organization default, then `Accept-Language`.
  - Emails use the account's language.
- **Dates and numbers** use `Intl` with the chosen locale; time zone as in section 2.
- **Terminology presets** are catalog overlays per locale. Swapping single words does not work in Serbian, because the cases change the word ("radionica", "radionice", "radionici"), so a preset overrides whole sentences:
  - `generic`: session, facilitator, assignment, levels "Bronze/Silver/Gold/Platinum".
  - `workshop`: workshop, facilitator, personal work.
  - `constellation`: the wording of constellation workshops ("radionica", "konstelator", "Lični rad"…). The old name `krug` is still read.

  Organizations can override any key in the admin panel.
- Database values, ids and technical keys are never translated.

## 5. Programs, events, sessions

```
Organization → Program → (Event) → Session → Attendance
```

- **Program** (new): a named series such as "Weekly yoga" or "2027 training cohort", with a colour, a description, and an archived flag. Sessions without a program stay valid.
- **Event**: a multi-day group of sessions (the existing `group_id`, now with a name), such as a weekend retreat. Each day is one session with its own code.
- **Session**: the existing `workshops` table. The name stays in the database and the UI says "session" or the preset's word.
- **Recurrence** (new): a `series` row holds a rule: weekly on chosen weekdays, a time window, a start date, and an end date or count. Concrete sessions are generated ahead of time, so each one has its own code, roster and attendance, and offline phones can work with them. Editing a series regenerates only future sessions with no attendance; past ones are never rewritten.

## 6. What does not change
The attendance engine (events, idempotent sync, trusted time, codes and rotating codes), the security model, points and levels, Excel import and export, and the offline PWA. They are now scoped to an organization.

