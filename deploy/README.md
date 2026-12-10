# Deployment

Everything runs on one server (EC2, Ubuntu 24.04) in Docker: the API, the worker, MySQL 8, Redis, and Caddy for HTTPS. A push to `main` releases it through GitHub Actions.

```
internet ──443──► Caddy ──► api ─────────► MySQL
                             │               ▲
                             ▼               │
                           Redis ◄──────── worker ──► SES, AiSensy
```

The worker sends for real: email through SES and WhatsApp through AiSensy, as soon as a lead is due. Test with the test sequence and your own address before you import real leads.

## What a push to `main` does

1. **CI** (`.github/workflows/ci.yml`, also on pull requests): lint, type check, unit and API tests, every migration applied to an empty MySQL, a check that the migrations match the schema, the tests that need a real MySQL (`npm run test:db`), the seed, the build, and a check that the built API and worker start.
2. **Build**: two images go to GitHub Container Registry, `ghcr.io/<owner>/<repo>` (API and worker) and `ghcr.io/<owner>/<repo>-tools` (migrations and seed), tagged `sha-<first 7 characters of the commit>`.
3. **Release** (`deploy.sh` on the server): pull, start MySQL and Redis, apply migrations, replace the API and worker, and wait until the API answers and the new worker has checked in. A failed migration leaves the running API and worker untouched. An unhealthy release is replaced by the previous one.

## One-time setup

### 1. The server

- Ubuntu 24.04 with a 30 GB disk. The images are built for ARM (a t4g.medium, 4 GB, is enough to start). For an x86 server, set the `SERVER_ARCH` variable below to `amd64`.
- An Elastic IP, and a DNS A record that points the API's domain at it.
- Security group: 80 and 443 (TCP, and UDP for HTTP/3) open to everyone, 22 for key login (GitHub's runners have no fixed addresses). Never open 3306, 6379 or 4000.
- Email: give the instance an IAM role that allows `ses:SendEmail` and `ses:SendRawEmail`. Containers can only use the role if the metadata hop limit is 2:

  ```sh
  aws ec2 modify-instance-metadata-options --instance-id <id> --http-put-response-hop-limit 2 --http-tokens required
  ```

  Without a role, put `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY` in the server's `.env`.

### 2. Prepare it

From the repo root on your machine (add `-i your-key.pem` to both commands if needed):

```sh
scp -r deploy ubuntu@<server>:/tmp/deploy
ssh ubuntu@<server> 'sudo bash /tmp/deploy/bootstrap-server.sh'
```

This installs Docker, adds swap, creates `/opt/lead-nurturing` with a `.env` holding new database and Redis passwords and the unsubscribe and AiSensy webhook secrets, and schedules the nightly backup. Log in again and fill in `/opt/lead-nurturing/.env`:

| Key | Value |
| --- | --- |
| `API_DOMAIN` | The API's domain, e.g. `nurture-api.example.com` |
| `ALLOWED_ORIGINS` | The dashboard's address. Until there is one, `https://` followed by the API domain |
| `AISENSY_API_KEY` | Required: the worker will not start in production without it |
| `PUBLIC_API_URL` | Required: `https://` followed by `API_DOMAIN`. It is the address in every unsubscribe link |
| `COOKIE_DOMAIN` | The parent domain that the dashboard and the API share, with no leading dot, e.g. `interviewcall.club` for `nurture.interviewcall.club` and `nurture-api.interviewcall.club`. The sign-in cookie is `SameSite=Lax`, so without a shared parent domain the dashboard cannot sign anyone in |
| `MAIL_EVENTS_TOPIC_ARN` | The SNS topic SES reports to. Without it emails never show as delivered. Setup is in the main README, under "Delivery tracking" |
| `DASHBOARD_URL` | Optional but worth setting: where team members sign in, which the welcome email links to. Left out, the first address in `ALLOWED_ORIGINS` is used. `SYSTEM_MAIL_FROM_EMAIL` and `SYSTEM_MAIL_FROM_NAME` change who that email is from (default `admin@notification.workr.club`, which must be on a verified SES identity) |
| `ALERT_WEBHOOK_URL` | Optional: a Slack incoming webhook that receives warnings |
| `SEED_*` | The first admin, and a sender address on a verified SES identity |

Give `AISENSY_WEBHOOK_SECRET` (filled in for you) to AiSensy as the secret of its message-status webhook, which points at `https://<API_DOMAIN>/api/v1/webhooks/aisensy`. The API accepts the secret in an `X-Webhook-Secret` header, as a bearer token, or as `?secret=<value>` on the address, whichever AiSensy's form allows.

### 3. GitHub

Make a key pair used only for deploying, and allow it on the server:

```sh
ssh-keygen -t ed25519 -N '' -C github-deploy -f lns_deploy
cat lns_deploy.pub | ssh ubuntu@<server> 'cat >> ~/.ssh/authorized_keys'
```

Then in the repository: Settings, Secrets and variables, Actions.

| Kind | Name | Value |
| --- | --- | --- |
| Secret | `EC2_HOST` | The Elastic IP or the domain |
| Secret | `EC2_SSH_KEY` | The whole of the `lns_deploy` file (the private key). Then delete your copy |
| Secret | `EC2_USER` | Optional, defaults to `ubuntu` |
| Secret | `EC2_KNOWN_HOSTS` | Recommended: the output of `ssh-keyscan <EC2_HOST>`. Without it the server's key is trusted on first sight |
| Variable | `SERVER_ARCH` | Optional: `amd64` for an x86 server. ARM otherwise |
| Variable | `API_HEALTH_URL` | Optional: `https://<domain>/api/v1/health`, checked after each release |

Until `EC2_HOST` and `EC2_SSH_KEY` exist, a push still builds the images, and the run ends with a "Not released" warning.

### 4. First release

1. Push to `main`, or run the Deploy workflow by hand from the Actions tab.
2. On the server, create the first admin and load the WorkR sequence:

   ```sh
   cd /opt/lead-nurturing
   ./deploy.sh seed
   ```

3. Remove `SEED_ADMIN_PASSWORD` from `.env`, then run `docker compose up -d api worker`.
4. Open `https://<domain>/api/v1/health`. It should show the worker as `up`.

## Day to day

From `/opt/lead-nurturing` on the server:

```sh
./deploy.sh status
./deploy.sh logs                       # API and worker; or name services: ./deploy.sh logs mysql redis caddy
docker compose up -d                   # apply an edited .env
./backup.sh                            # back up now
```

**Roll back.** Actions, Deploy, Run workflow, with `rollback_tag` set to an earlier `sha-…` (listed on the repository's Packages page, and in `.deploy/history` on the server). Or on the server, `./deploy.sh rollback` goes back one release. Rolling back does not undo database migrations, so keep each one compatible with the release before it.

**A migration that failed** blocks later ones until you tell Prisma what happened to it. Repair the database, then run `docker compose run --rm migrate npx prisma migrate resolve --rolled-back <migration name>` and release again.

**Backups** are taken nightly at 02:00 IST into `backups/`, and the newest 14 are kept. They share the server's disk, so copy them off it: set `BACKUP_S3_URI` in `.env`, install the AWS CLI, and allow `s3:PutObject` on that bucket.

**Restore** (this replaces the data):

```sh
docker compose stop api worker
gunzip -c backups/db-YYYYMMDD-HHMMSS.sql.gz | docker compose exec -T mysql sh -c 'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" mysql -uroot'
docker compose up -d api worker
```

**Look inside the database** from your machine: `ssh -L 3307:127.0.0.1:3306 ubuntu@<server>`, then connect to `127.0.0.1:3307`.

## Health

`GET /api/v1/health` answers `503` when MySQL or Redis can't be reached. When both are fine it answers `200` with `worker.status` set to `up` or `down`. Monitor both: a `200` with the worker `down` means nothing is being sent.

## Limits of this setup

- One server and one copy of each service: a release or a reboot means a few seconds without the API.
- Redis saves its queues to disk, so queued jobs survive a restart.
- MySQL is a container on the same server. The nightly dump is the safety net; take a disk snapshot before risky changes.
