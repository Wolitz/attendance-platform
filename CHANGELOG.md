# Changelog

All notable changes are listed here. The project follows [semantic versioning](https://semver.org/) from version 1.0; until then a minor version may change behaviour.

## 0.4.0 (unreleased): first public release candidate

The first version prepared for publication. It grew out of an attendance app used by one workshop organizer; this release makes it general.

### Attendance
- Six-digit session codes and QR codes, entered or scanned on the participant's own phone, recorded offline and synced later, with server-side checks of the phone's clock.
- Optional codes that change every 30 seconds, still working offline; optional separate check-out code; "New code" after the start.
- Organizer mode on the phone: live room view, door list by member number or name, walk-in guests, check out everyone at once (offline too), confirmations.
- Programs and weekly recurring series; each generated session has its own code.

### Certificates
- Certificates of attended hours: issued by an administrator for a period and, optionally, one program; only confirmed visits with both check-in and check-out count. The contents are frozen at issue. Each has a 12-character code and a QR code leading to a public page (`/c/<code>`) that shows whether it is valid; it prints to A4 or saves as PDF from the browser. Certificates can be withdrawn, and erasing a participant withdraws theirs. Migration 6.

### Engagement
- Points by completed hours with a daily cap, levels, weekly streaks and visit milestones, all configurable or off.
- Dashboard: participants, visits, people in the room, active in 30 and 90 days, share who came back, recent sessions with average stay, visits by program.

### Organizations
- One organization per server, or many (`TENANCY=multi`), each with its own SQLite file and encryption key, picked by host name; `npm run org` to manage them.
- Staff roles: manager, facilitator, organizer, check-in, checked on the server.
- White-label: colour (with a readability check), logo, name, sign-in line, installable app name, email sender.
- Legal texts per organization, with versions and re-consent.
- Custom participant fields (text, choice, yes/no), stored encrypted and exported.
- Wording presets (sessions, workshops, constellation workshops) and per-sentence overrides.

### Languages
- English, Serbian Latin and Serbian Cyrillic; each person picks their own, with the organization's default as fallback.

### Data and security
- Argon2id passwords, passkeys for organizer mode, optional or mandatory two-step sign-in for administrators.
- AES-256-GCM encryption of personal fields, append-only audit log, GDPR export and deletion.
- Excel import with preview, all-or-nothing writes and undo; CSV and Excel export with formula-injection protection; encrypted backups.
- Strict content security policy with Trusted Types, CSRF protection, rate limits.

### Project
- Licence AGPL-3.0-or-later; contributor licence agreement; security policy; code of conduct.
- Docker image and `docker-compose.yml` with an English demo; GitHub Actions CI running typecheck, 109 API and unit tests, build and 12 browser tests.
