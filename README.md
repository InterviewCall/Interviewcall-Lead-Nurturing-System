# Lead Nurturing System: backend

Staff upload leads (by CSV or one at a time), start a run, and every lead gets the 15-day WorkR email and WhatsApp sequence, with delivery tracked for each message.

High-level design: https://claude.ai/artifact/U5bfywdUqQysghuHKPSxY3

## Where the code stands

Leads can be added one at a time or by CSV, and a run puts them through the D0 to D15 sequence: the dispatcher hands due messages to the send jobs, which send through SES and AiSensy (or print them, with the console drivers). SES and AiSensy report back what happened to each message, people can unsubscribe, and there are failure, report, export, activity and alert endpoints for the dashboard.

| Area | State |
| --- | --- |
| Staff sign-in, sessions, users with `ADMIN` / `OPERATOR` roles | Working |
| Health check, including whether the worker is alive | Working |
| Database schema, first migration, seed for the WorkR sequence | Working |
| IST send-window and D0 to D15 date rules (`libs/scheduling`) | Working |
| Template rendering, SES and AiSensy senders | Working |
| SES and AiSensy delivery reports (webhooks), message status, opens and clicks | Working. The AiSensy report format is a best reading of its docs: check it with a real message (see below) |
| Single-lead form (`POST /leads`), lead sources, editing and removing leads, filtering by run status | Working |
| CSV import: upload, column mapping, check by the worker, counts, error file, confirm | Working |
| Runs, dispatcher, send jobs, pause / resume / cancel, stop a lead, test send, dry run, test clock | Working |
| Unsubscribe page (`/u/:token`), do-not-contact list, automatic stops for bounces and spam complaints | Working |
| Failures list and sending a failed message again | Working |
| Audit log, reports, CSV exports, alerts | Working |
| Stopping a lead when they buy (VSL) | Not built, on purpose: a lead who buys keeps getting the sequence until you stop them |

## Layout

```
apps/
  api/           HTTP API: auth, users, leads, imports, runs, delivery reports, reports, exports, alerts, health. Never sends a message.
  worker/        Background jobs: checking and saving imports, scheduling and sending, applying delivery reports. No HTTP server.
libs/
  common/        Redis and queue wiring, environment helpers, email and phone cleaning, the lead and CSV column rules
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
| `npm run test:db` | Import, run, sending, delivery, failures, reports, exports and alert tests against a real MySQL: `DATABASE_URL` must point to a database with every migration applied. Skipped without it |
| `npm run typecheck` | Type check |
| `npm run lint` | Lint |
| `npm run format` | Format with Prettier |
| `npm run build` | Build both services into `dist/` |
| `npm run prisma:migrate -- --name <change>` | Create a migration after editing a `.prisma` file |
| `npm run prisma:deploy` | Apply migrations without creating any (CI and releases do this for you) |
| `npm run seed` | Add whatever the seed is missing; never overwrites |

## Adding leads

One lead: `POST /api/v1/leads` with `fullName`, `email`, `phone` and a `sourceId` (from `GET /lead-sources`); company, CTC, graduation year and domain are optional. An email that is already a lead has its details updated (200) instead of added (201), and a lead that is in a run is left alone.

A CSV, in three steps. Nothing is saved as a lead until step 3, and nothing is sent by any of them.

1. `POST /imports` (multipart: `file` and `sourceId`). The API reads the file and keeps its rows. The reply lists the columns with a suggested mapping; the headers of the WorkR admin export are recognised automatically.
2. `POST /imports/:id/validate`, optionally with a `mapping` of every column to a field, `extra` or `ignore`. The worker checks every row, and the import ends up `READY` with counts: new, updated, merged (same email twice), already in a run, rejected. `GET /imports/:id/rows` shows what became of each row and `GET /imports/:id/errors.csv` downloads the rejected ones with the reason. Step 2 can be repeated with another mapping until the counts look right.
3. `POST /imports/:id/confirm`. The worker saves the leads. A lead that exists keeps its source and anything the file leaves blank.

Rules: a name, an email and a usable mobile number are required, because the sequence needs both channels. A lead without a phone, or with one that is not a mobile number, is refused (a CSV row goes to the error file with the reason), and one column has to be mapped to the phone. An optional value that is wrong is left out with a note and does not reject the lead. A file is limited to 5 MB and 10,000 rows, in UTF-8 (Excel: Save As, CSV UTF-8). Row numbers match the line in the file, so the header is row 1. The uploaded rows are kept with the import, for the error file and as a record.

## Finding, editing and removing leads

- **Find.** `GET /leads` takes `q` (name, email, phone or company), `sourceId` and `runStatus`: `none` (never in a run), `active` (in a run that is still going), `completed` or `stopped`. A lead in a run that is going counts as `active` whatever happened in older runs. `GET /exports/leads` takes the same three, so a download gives the people the list shows.
- **Edit.** `PATCH /leads/:id` changes only the fields sent; `null` (or an empty string) clears an optional field. Name, email and phone can never be emptied. A value that cannot be used (a phone number that is not a mobile number, text that is too long, an unknown or switched-off source) is refused with the field named, instead of being dropped as it is on import. An email that another lead has is refused (409). A lead in a run can be edited: emails not yet sent go to the new address; the reply says so in `warnings`. A lead saved before the phone became required, and so has none, can still be edited, but a number cannot be removed once it has one. The activity log records `lead.edit` with the field names, not their values.
- **Remove.** `DELETE /leads/:id` is for admins. It deletes the lead with their runs, messages and delivery reports, and is refused (409) while they are in a run that is still going: stop them first. Upload rows keep their place but no longer point at anyone. The do-not-contact list is by address, so an unsubscribed person stays blocked if they are added again. The log records `lead.delete` with no personal details.
- **Lead sources.** `PATCH /lead-sources/:id` (admin) renames a source, changes its footer or switches it on or off. A footer change applies to every email sent from then on, including the ones already scheduled, because the footer is read when each email is sent. A switched-off source cannot be picked for new leads or uploads; its leads stay as they are.

## Runs and sending

A run puts leads into the sequence. `POST /runs/preview` says what starting one would do (who goes in, who is left out and why, what is sent when) without saving anything; `POST /runs` starts it from a confirmed import (`importBatchId`) or from picked leads (`leadIds`). Day 0 goes out at the next opening of the send window, 09:00 to 19:00 India time, and later days follow on their dates.

- **Dispatcher.** The worker looks for due messages every minute and hands them to the `send-email` and `send-whatsapp` queues, which have their own speed limits (`EMAIL_RATE_PER_SECOND`, `WHATSAPP_RATE_PER_SECOND`). Just before each send the message is checked again: a cancelled run, a stopped lead or a do-not-contact entry cancels it, and a paused run puts it back.
- **Pause, resume, cancel.** Pausing holds everything. Resuming moves every remaining message later by the time the run was paused. Cancelling closes everything that was not sent. `POST /leads/:id/stop` takes one lead out of every run they are in.
- **Never sent twice.** A message the provider may or may not have received is marked `UNKNOWN` and is never retried. A repair job every five minutes puts back messages that were handed over but never picked up.
- **Dry run.** `dryRun: true` goes through everything except the provider: each message is recorded as an event and marked sent.
- **Test clock.** `dayMinutes: 1` shortens a sequence day to one minute, and the send window is ignored, so D0 to D15 plays out in about 16 minutes. Switched off when `NODE_ENV=production`.
- **Test send.** `POST /templates/:id/test-send` (admin only) sends one template to one address through the real provider, outside any run.

Every email carries an unsubscribe link and the `List-Unsubscribe` headers, built from `PUBLIC_API_URL` and `UNSUBSCRIBE_SECRET`.

## Delivery tracking

Sending a message only hands it to the provider. What happens next comes back as reports, and each message moves forward only: `SENT`, then `DELIVERED`, with `BOUNCED`, `COMPLAINED` or `FAILED` as the bad endings. A late report never undoes a later one. Opens and clicks are kept as times on the message, and every report is kept in `message_events`.

**Email (Amazon SES, once).**

1. In SNS, create a Standard topic in the SES region, for example `ses-events`.
2. In SES, make a configuration set and add an event destination of type *Amazon SNS* for that topic with these events: Send, Delivery, Bounce, Complaint, Reject, Rendering failure, Delivery delay, Open and Click. Put the set's name in the sender profile (`SEED_SENDER_CONFIGURATION_SET` for the first one).
3. Subscribe the API to the topic: protocol *HTTPS*, endpoint `<PUBLIC_API_URL>/api/v1/webhooks/ses`. The API confirms the subscription by itself.
4. Set `MAIL_EVENTS_TOPIC_ARN` on the API. The API checks AWS's signature and refuses any other topic.
5. The role that sends needs permission to use the configuration set as well as the identity.

**WhatsApp (AiSensy).** Point AiSensy's message-status webhook at `<PUBLIC_API_URL>/api/v1/webhooks/aisensy` and give it the secret from `AISENSY_WEBHOOK_SECRET` (as the `X-Webhook-Secret` header, a bearer token or `?secret=`, whichever AiSensy can send). The reader accepts the common shapes of a status report, but check it with one real message: send yourself one, then look at the message's timeline on the lead page. If the status stays at `SENT`, open `message_events` or the worker log to see what arrived, and adjust the reader in `apps/api/src/webhooks/aisensy/aisensy-event.ts` to match.

Without these settings messages simply stay at `SENT`, and the dashboard says that tracking is off.

## Do not contact and stopping

- **The list.** An address or phone number on the do-not-contact list is never sent anything, on the channel the entry covers. Staff add and remove entries by hand (`GET/POST/DELETE /suppressions`); removing one is recorded in the activity log. The list is checked again just before every send.
- **Unsubscribe.** `GET /u/:token` shows a confirmation page and `POST /u/:token` does it, so a mail scanner that opens the link cannot unsubscribe anyone. It adds the address to the list and stops the lead's sequences.
- **Automatic.** A permanent bounce puts the address on the list for email. A spam complaint puts the lead on the list for both channels and stops their sequences. Both happen the moment the report arrives.
- **Not automatic.** A lead is not stopped when they buy: stop them with `POST /leads/:id/stop`.

## Failures and sending again

`GET /messages` lists messages by status (`FAILED`, `UNKNOWN`, `BOUNCED`, `COMPLAINED`), channel, run, reason and a search; `GET /messages/reasons` counts failures by reason. `POST /messages/retry` (admin and operator) sends again, up to 5,000 at a time, by `ids` or by the same filter.

- Only `FAILED` and `UNKNOWN` can be sent again. An `UNKNOWN` message may already have reached the person, so it needs `confirmUnknown: true`.
- Each message that cannot be sent again comes back with a reason: not failed, a dry run, run cancelled, lead stopped, on the do-not-contact list, or already in another run of the sequence.
- A message that is sent again goes back to `SCHEDULED` for now and keeps its history. A finished run or sequence that has a message sent again becomes active again until it is sent.

## Reports and exports

`GET /reports/summary?days=7` (1 to 90, any signed-in user) has the totals per channel, a count for each day in India time, the 25 latest runs, why leads stopped and what was added to the do-not-contact list. Dry runs and test messages are left out.

CSV exports are admin only, under `/api/v1/exports/`: `runs/:id`, `messages` (the same filters as the failures list), `leads`, `do-not-contact`, `audit` and `delivery?days=30`. A file has at most 200,000 rows (narrow the filter if it says so), opens correctly in Excel, shows times in India time and cannot run a formula from a cell. Each download is written to the activity log before it starts, with the filter and the number of rows.

## Activity log

`GET /audit-logs` (admin; filters for action, record type, person, text and an India-date range) shows who imported, started, stopped, sent again, exported or changed what. Entries are only ever added.

## Alerts

`GET /alerts` shows what needs attention right now: the worker is silent, messages are late or stuck, an outcome is unclear, failures are spiking, bounces or complaints are too high for SES (5% and 0.1% warn, 10% and 0.5% are critical), SES stopped reporting, or tracking is not set up. The dashboard shows them. With `ALERT_WEBHOOK_URL` set (a Slack incoming webhook), the API also posts each new warning or critical alert once, repeats it after 6 hours while it lasts, and posts again if it comes back.

## Staff accounts

- `ADMIN` can manage users. `OPERATOR` is for day-to-day lead work.
- Creating a user returns a temporary password once, and also emails it to them. The API hands the email to the worker (the API never sends mail itself), which sends it through SES from `SYSTEM_MAIL_FROM_EMAIL` (default `admin@notification.workr.club`, shown as `SYSTEM_MAIL_FROM_NAME`, default "Nurture"; the address must be on a verified SES identity). The sign-in link in it is `DASHBOARD_URL`, or the first address in `ALLOWED_ORIGINS` when that is not set. The reply says whether the email was `sent`, is still `queued` (the worker had not picked it up within 8 seconds) or `failed` (with the reason), and the admin always gets the password too, so nobody is locked out when mail is down. The email is a template of its own, `libs/templates/src/system/email/{html,text}/TeamWelcome.hbs`, built into the app; it is not a nurture template, has no unsubscribe link and is never sent to a lead. The password is in the queue job only until it is sent (a failed job is kept for 10 minutes), and the worker will not send one that is more than a day old or for an account that has already signed in.
- Resetting a password, or reactivating an account, also returns a temporary password once, but does not email it: pass it on yourself.
- A new user has to change that password before doing anything else.
- Sign-in is a session in an `httpOnly` cookie. The dashboard calls the API directly, so its origin must be in `ALLOWED_ORIGINS`: that switches on CORS (with cookies) for it and lets it send `POST`, `PATCH` and `DELETE`. In production the dashboard and the API must share a registrable domain (for example `app.example.com` and `api.example.com`, with `COOKIE_DOMAIN=example.com`), or the browser will not send the cookie.

## Templates and sequences

The WorkR emails live in `libs/templates/src/workr/`. The seed copies them into the database, and sending reads the database. The seed never changes a template or sequence that already exists, so that a running nurture can't change under your feet. To change wording, add a new version rather than editing the old one: raise the version in `load.ts` (and the sequence's version in `definition.ts`), deploy, then run `./deploy.sh seed` on the server. Version 3 of the emails is the plain layout with a line inviting a reply; the sequence built on it is `workr-15-day` v3, which new runs use by default. Runs already going stay on the version they started with.

## Dependencies

- `overrides` in `package.json` lifts `effect` (pinned by Prisma's CLI) and `minimatch` (pinned by the Nest CLI) to releases without known vulnerabilities. Drop each override once its parent ships a fixed version.
- `allowScripts` records which packages may run install scripts. Approvals are tied to a version, so after an upgrade npm asks again. Review the script, then run `npm approve-scripts <name>`.
- Install analytics from `@scarf/scarf` (brought in by Swagger UI) are switched off.
- `webpack-node-externals` isn't imported anywhere in the code, but the build needs it.
- After `npm audit fix` or any upgrade, run `npm run build` and both test commands before committing.

## Deploying

A push to `main` is tested, built into Docker images and released to the server by GitHub Actions. Server setup, secrets, rollback and backups are in [deploy/README.md](deploy/README.md).
