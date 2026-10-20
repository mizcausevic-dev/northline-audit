# Deployment

Run four concerns as separate deployables. Shipping the web frontend, or a container that only runs the web command, does not deploy the worker and does not run crawls.

## 1. PostgreSQL

- PostgreSQL 13 or newer. This repo is developed and tested on 16.
- One database shared by the web process and the worker. pg-boss tables live in that database.
- The role needs `CREATE` on the database so pg-boss can install its schema, plus ordinary DML on the application tables created by `npm run db:migrate`.
- Take backups of this database. Crawl evidence and remediation status are stored here. This application does not ship a backup job.
- Do not expose PostgreSQL to the public internet. Both processes should use a private connection string.

Apply migrations from a release checkout before starting new code:

```bash
npm ci
npm run db:migrate
```

Run migrations once per release, not once per process. Either process can run them. Running them twice is safe: applied files are skipped.

## 2. Web process

Command:

```bash
NODE_ENV=production NORTHLINE_SERVICE=web npm run build
node dist/src/web/cli.js
```

`npm run start:web` is the tsx equivalent if you prefer not to compile.

Required environment: `DATABASE_URL`, `SESSION_SECRET` of at least 24 characters, and not a value containing `change-me`, `dev-only`, or `local-dev`. `ALLOW_LOOPBACK_CRAWLS` must be unset or not `1`. The process exits on startup if those checks fail.

Bind `HOST` and `PORT` behind your reverse proxy. Set `TRUST_PROXY=1` only then, so the login throttle sees the proxy's client address.

The web process calls pg-boss `start()` and `send()`. It does not call `work()`. Maintenance of the queue may run inside this process. That still does not fetch URLs.

Health: `GET /health`. A 200 with `workerStale: true` means the site is up and crawls will not move. Treat a stale worker as a failed deploy of the worker, not of the website.

Example unit file: `deploy/northline-web.service`.

## 3. Worker process

Command, from the same release directory and the same `DATABASE_URL`:

```bash
NODE_ENV=production NORTHLINE_SERVICE=worker node dist/src/worker/main.js
```

The worker:

- claims `crawl.execute` jobs
- fetches pages with the static HTML crawler
- writes pages, issues, and crawl events
- heartbeats every 10 seconds
- checks due schedules on that same tick

Run at least one worker. `localConcurrency` on the consumer is 2, so one process can run two crawls. Scale by running more worker processes against the same database. Do not scale crawls by adding web replicas alone.

Example unit file: `deploy/northline-worker.service`.

If this process is down, new crawls remain `queued` and existing `running` crawls stop making progress until a worker claims them again. pg-boss will retry a job whose active claim expires (`expireInSeconds` is 4 hours on the queue). Retry continues the same crawl run and upserts page rows on `(crawl_run_id, url_key)`.

## 4. Scheduler

There is no third cron daemon. Schedules are rows in `schedules`. The worker computes the next UTC time from a small expression subset:

- `*/N * * * *`
- `M * * * *`
- `M H * * *`
- `M H * * D` with Sunday as 0

A schedule is stored only after domain verification, a stored authorization confirmation, and a robots failure policy of `abort`. The worker disables a due schedule that no longer meets those conditions and writes an activity row. It does not crawl anyway.

## 5. GitHub Pages

GitHub Pages serves `preview/dashboard-Cursor.html` as a static explanation and fixture walkthrough. The workflow copies that file to `index.html` in the Pages artifact.

Pages does not run PostgreSQL, the web process, or the worker. It cannot queue a crawl. The figures on that page are the fixture outcomes the test suite asserts. They are not a live client audit.

## 6. What not to do

- Do not point a platform "web service" at this repo and assume crawls happen.
- Do not set `ALLOW_LOOPBACK_CRAWLS=1` in production. Startup refuses it, and that refusal is intentional.
- Do not put `SEARCH_CONSOLE_CREDENTIALS` in the repository. If the variable is set, the integrations page says a live call is not enabled. It still returns no metrics.
- Do not serve the app without `PRIVACY_CONTACT` if real accounts are stored. `/privacy` says when the contact is missing.

## 7. Rollback

Redeploy the previous web build and the previous worker build together. Roll back a migration only with a reviewed SQL script. This repo's first migration is additive. pg-boss keeps its own schema; do not drop it to "clear" a stuck crawl. Cancel the run in the product, or leave the job to expire.

## 8. Logs

Both processes log JSON to stdout through pino. Cookie, password, and verification token fields are redacted. Crawl decisions are also rows in `crawl_events`, visible on the run page. Ship stdout to whatever journal or log drain the host already uses. The app does not open a log file.
