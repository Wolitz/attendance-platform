# Contributing

Thank you for helping. Bug reports, translations, documentation and code are all welcome.

## Before you start

- **Small fixes** (typos, clear bugs): open a pull request directly.
- **Larger changes** (a new feature, a new dependency, a change to the database or the sync protocol): open an issue first and describe the problem. It saves you work if the idea does not fit.
- **Security problems**: never in a public issue. See [SECURITY.md](SECURITY.md).

## Contributor licence agreement

Before your first pull request can be merged you agree to the [CLA](CLA.md), once. The project is AGPL-3.0; the CLA lets the maintainer also offer it under a commercial licence, which pays for its development. You keep the copyright to your work.

To agree, add this line to your first pull request's description:

> I have read the CLA in CLA.md and I agree to it for this and all my future contributions to this project.

## Setting up

You need Node.js 24.7 or newer, and Google Chrome for the browser tests.

```sh
npm install
npm run setup
npm run demo -- --en
npm run dev
```

## Rules for code

- `npm run check` must pass: typecheck, API and unit tests, build, browser tests.
- Every bug fix comes with a test that fails without it.
- **Keep it simple.** No new dependency without a good reason; the server has no build step and one database file per organization, and it should stay that way.
- **Offline first.** Check-in must keep working with no network. Do not add a server round trip to the participant's or organizer's critical path.
- **Rules live on the server.** The phone may show a rule, but the server decides (roles, points, codes, time).
- **Text.** Write user-facing text in plain English in the code, wrapped in `tr('…')`, and add the Serbian Latin translation to `shared/i18n/sr.json` (Cyrillic is generated). Use `{0}` placeholders and plural forms instead of building sentences from pieces.
- **Privacy.** No real people's data in code, tests, fixtures or screenshots. Use `example.com` addresses and the reserved `555-01xx` phone numbers. Personal fields are encrypted with `c.vault`.
- **Database changes** are new numbered entries in `MIGRATIONS` in `server/db.ts`; never edit an old one.
- **Never change key-derivation labels** in `server/lib/crypto.ts`, `server/tenancy.ts` or `scripts/backup.ts`: existing data would become unreadable.

## Translations

To add a language, copy `shared/i18n/sr.json` (keys are the English sentences), translate the values, and register the locale in `shared/i18n/index.ts`. Open a pull request even if it is incomplete; untranslated sentences fall back to English.

## Commit messages

One line that says what changed and why, in the imperative ("Keep the door list after a role is removed"), optionally followed by a short explanation.
