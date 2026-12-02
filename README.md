# Attendance Platform

Attendance, points and engagement for workshops, classes, retreats and courses. Participants check in with a code or QR code on their own phone, even with no signal in the room. Organizers run the door from their phone. Administrators see who keeps coming.

*Working name. Licence: [AGPL-3.0](LICENSE).*

<p>
  <img src="docs/screenshots/1-signin.png" alt="Sign-in screen on a phone" width="200">
  <img src="docs/screenshots/2-profile.png" alt="Participant profile with points, level, streak and milestones" width="200">
  <img src="docs/screenshots/3-schedule.png" alt="Upcoming sessions on a phone" width="200">
</p>
<img src="docs/screenshots/4-dashboard.png" alt="Admin dashboard with visits by week, active participants and recent sessions" width="720">

*Screenshots from the English demo. Every person in it is invented.*

## What it does

- **Check-in that works offline.** Each session gets a six-digit code and QR code. The phone records the time when the code is entered and syncs later; the server checks the clock and the code. Optional codes that change every 30 seconds, still offline-capable.
- **Organizer mode** on the same app: live room view, door list (member number or name, walk-in guests), check out everyone at the end, recurring series, personal assignments.
- **Certificates of attended hours**: an administrator issues one per participant for a period, optionally for one program. The participant opens it from their profile, prints it or saves it as PDF, and anyone can check it through its code or QR code. Certificates can be withdrawn.
- **Points, levels, streaks and milestones**, all configurable, or off.
- **Admin panel**: dashboard, participants, sessions and programs, staff roles, rules, Excel import with preview and undo, CSV and Excel export, audit log.
- **Your organization's look and words**: colour, logo, name, sign-in line, legal texts, custom participant fields, and wording presets (session or workshop, facilitator…).
- **Languages**: English, Serbian (Latin and Cyrillic). Each person picks their own.
- **One or many organizations**: one server can host many organizations, each with its own database file and encryption key, picked by host name.
- **Privacy built in**: encrypted personal fields, GDPR export and deletion from the profile, consent versions, no tracking.

It is an installable web app (PWA) for iPhone and Android, with no app store needed.

## Try it on your computer

You need Node.js 24.7 or newer.

```sh
npm install
npm run setup          # writes .env with fresh secrets
npm run build
npm run demo -- --en   # English demo; without --en: a Serbian one
npm start
```

- App: http://localhost:4100
- Admin panel: http://localhost:4100/admin
- Demo accounts and passwords: `data/demo-nalozi.txt`
- Emails sent during development land in `data/dev-outbox.txt`.

Or with Docker: `docker compose up` (see [docker-compose.yml](docker-compose.yml); it starts the English demo).

## Run it for real

1. A small Linux server (1 GB RAM is enough), Node 24 and a reverse proxy with HTTPS. Examples: [deploy/Caddyfile](deploy/Caddyfile), [deploy/attendance.service](deploy/attendance.service). Docker works too: mount a disk at `/app/data`.
2. `npm ci --ignore-scripts`, `npm run setup`, then set in `.env`: `NODE_ENV=production`, `ORIGIN=https://your-domain`, `TRUST_PROXY=1`, `SMTP_URL`. All settings: [.env.example](.env.example).
3. `npm run build`
4. Recommended: `ADMIN_TOTP=required` in `.env`, so administrators must switch on two-step sign-in before they see any data.
5. `npm run create-admin -- you@example.com` (not the email you use as a participant). The password is shown once.
6. `npm run backup` every night (cron). Backups are encrypted. **Keep `DATA_KEY` from `.env` apart from the backups**: without it nothing can be restored.
7. Optional: Google and Apple sign-in keys in `.env`. Callback URLs: `/api/auth/google/callback` and `/api/auth/apple/callback`.

**Many organizations on one server:** set `TENANCY=multi` and `DATA_DIR`, then `npm run org -- create <slug> "<Name>" --host <host> --admin you@example.com`. See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

Read [docs/SECURITY-MODEL.md](docs/SECURITY-MODEL.md) before going live, especially the checklist at the end.

## How a session runs

1. The administrator gives a person a staff role (**Staff**).
2. That person signs up in the app with that email → Profile → *Switch to organizer mode* → **Sessions** → *Publish*. The code and QR code are made automatically.
3. In the room, the code is shown full screen or printed. Participants enter it or scan the QR code on arrival and when they leave.
4. People without a phone: **Door** → member number or name, or *New guest*.
5. Forgotten check-outs: **Live** → *Check out everyone*, or one by one.

## Excel import

Admin panel → *Excel import* → *Download the template*. Three sheets: participants, attendance, assignments. The template comes in English or in the original Serbian format, and both are read. Before anything is written you see a preview with every problem by sheet, row and column. An import is all or nothing, the same file twice does not double the points, and every import can be undone.

## Development

```sh
npm run dev       # builds the app, runs the server and restarts it when server code changes
npm run check     # typecheck, 109 API and unit tests, build, 12 browser tests
```

The browser tests drive a real Chrome (offline mode, moved clock, passkeys, QR through the camera, rotating codes) and need Chrome installed. `npm run load` measures speed with 5,000 members.

| Folder | What is in it |
|---|---|
| `shared/` | Rules used on both the phone and the server: points, time, codes, roles, translations |
| `server/` | Fastify and SQLite (`node:sqlite`). `domain/` holds the rules, `routes/` the API |
| `web/app/` | The phone app (participants and organizers). `device.ts` is the offline engine |
| `web/admin/` | The admin panel |
| `scripts/` | Setup, demo, backup, organization CLI |

Stack: Node 24 running TypeScript directly, Fastify 5, SQLite, React 19, Vite. No build step on the server, no external database.

## Contributing

Bug reports, translations and pull requests are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) first; contributions need a one-time agreement ([CLA.md](CLA.md)). Please follow the [code of conduct](CODE_OF_CONDUCT.md). Security issues: [SECURITY.md](SECURITY.md), never a public issue.

## Licence

[GNU Affero General Public License v3.0](LICENSE). You can use, change and host it, including commercially. If you let people use a changed version over a network, you must offer them its source code under the same licence. For other terms (for example a closed-source deployment), ask for a commercial licence.
