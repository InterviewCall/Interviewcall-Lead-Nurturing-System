# Lead Nurturing System: backend

Staff upload leads (by CSV or one at a time), start a run, and every lead gets the 15-day WorkR email and WhatsApp sequence, with delivery tracked for each message.

High-level design: https://claude.ai/artifact/U5bfywdUqQysghuHKPSxY3

## Where the code stands

This is the starting codebase. The foundations are in place; leads can't be uploaded or nurtured yet.

| Area | State |
| --- | --- |
| Staff sign-in, sessions, users with `ADMIN` / `OPERATOR` roles | Working |
| Health check, including whether the worker is alive | Working |
| Database schema, first migration, seed for the WorkR sequence | Working |
| IST send-window and D0 to D15 date rules (`libs/scheduling`) | Written and tested, nothing calls them yet |
| Template rendering, SES and AiSensy senders | Written and tested, nothing calls them yet |
| SES event parsing and SNS signature check | Written and tested, no route yet |
| Single-lead form, CSV import with preview | Not built |
| Runs, dispatcher, send jobs, pause / stop, test send, dry run, test clock | Not built |
| SES and AiSensy webhooks, unsubscribe, do-not-contact, VSL stop, failures, audit log | Not built |
| Dashboard screens, export, alerts | Not built |

## Layout

```
apps/
  api/           HTTP API: auth, users, health. Never sends a message.
  worker/        Background jobs: scheduling and sending. No HTTP server.
libs/
  common/        Redis and queue wiring, environment helpers, email and phone cleaning
  contracts/     Queue names and the shapes both services agree on
  database/      Prisma schema, migrations, seed, database client
  scheduling/    When each day of a sequence is due (IST)
  templates/     Rendering, and the WorkR emails and WhatsApp campaigns
deploy/          Production Compose stack and server scripts
.github/         CI and deploy workflows
Dockerfile       Production images
```

## Run it on your machine

You need Node 22.12 or newer and Docker.

```sh
cp .env.example .env        # then fill in SEED_ADMIN_PASSWORD (10 characters or more)
docker compose up -d        # MySQL 8 and Redis, reachable from your machine only
npm ci
npm run prisma:migrate      # creates the tables
npm run seed                # first admin and the WorkR sequence
npm run start:dev           # API on http://localhost:4000
npm run start:worker        # in a second terminal
```

- Health: http://localhost:4000/api/v1/health. It should show the worker as `up`.
- API docs: http://localhost:4000/api/docs
- Sign in with `POST /api/v1/auth/login` using `SEED_ADMIN_EMAIL` and your password.

With `MAIL_DRIVER=console` and `WHATSAPP_DRIVER=console` nothing leaves your machine.

## Commands

| Command | Does |
| --- | --- |
| `npm test` | Unit tests |
| `npm run test:e2e` | API tests (no database or Redis needed) |
| `npm run typecheck` | Type check |
| `npm run lint` | Lint |
| `npm run format` | Format with Prettier |
| `npm run build` | Build both services into `dist/` |
| `npm run prisma:migrate -- --name <change>` | Create a migration after editing a `.prisma` file |
| `npm run prisma:deploy` | Apply migrations without creating any (CI and releases do this for you) |
| `npm run seed` | Add whatever the seed is missing; never overwrites |

## Staff accounts

- `ADMIN` can manage users. `OPERATOR` is for day-to-day lead work.
- Creating a user, or resetting a password, returns a temporary password once. Pass it on yourself; the system does not email it.
- A new user has to change that password before doing anything else.
- Sign-in is a session in an `httpOnly` cookie. Browsers calling `POST`, `PATCH` or `DELETE` must come from an origin in `ALLOWED_ORIGINS`.

## Templates and sequences

The WorkR emails live in `libs/templates/src/workr/`. The seed copies them into the database, and sending reads the database. The seed never changes a template or sequence that already exists, so that a running nurture can't change under your feet. To change wording, add a new version rather than editing version 1.

## Dependencies

- `overrides` in `package.json` lifts `effect` (pinned by Prisma's CLI) and `minimatch` (pinned by the Nest CLI) to releases without known vulnerabilities. Drop each override once its parent ships a fixed version.
- `allowScripts` records which packages may run install scripts. Approvals are tied to a version, so after an upgrade npm asks again. Review the script, then run `npm approve-scripts <name>`.
- Install analytics from `@scarf/scarf` (brought in by Swagger UI) are switched off.
- `webpack-node-externals` isn't imported anywhere in the code, but the build needs it.
- After `npm audit fix` or any upgrade, run `npm run build` and both test commands before committing.

## Deploying

A push to `main` is tested, built into Docker images and released to the server by GitHub Actions. Server setup, secrets, rollback and backups are in [deploy/README.md](deploy/README.md).
