# Local development

The web process, the worker process, and PostgreSQL are three separate things. Starting the website does not start the crawler.

## Environment

Copy `.env.example` to `.env`. The app reads `.env` only for keys that are not already set in the process environment. Values:

| Variable | Role |
|---|---|
| `DATABASE_URL` | PostgreSQL connection string for both processes |
| `SESSION_SECRET` | HMAC key for session cookies. Replace the sample before any shared use |
| `PORT` / `HOST` | Web bind address. Default `127.0.0.1:3000` |
| `ALLOW_LOOPBACK_CRAWLS` | `1` allows fetches to loopback addresses. Required for the fixture. Refused when `NODE_ENV=production` |
| `SEARCH_CONSOLE_CREDENTIALS` / `ANALYTICS_CREDENTIALS` | Optional. Presence does not enable a live API call |
| `PRIVACY_CONTACT` | Optional contact shown on `/privacy` |
| `LOG_LEVEL` | pino level. Default `info` |
| `NORTHLINE_SERVICE` | Set to `worker` on the worker process so log lines are labeled |
| `TRUST_PROXY` | Set to `1` only behind a proxy you control |

## Database, Docker

```bash
docker compose up -d
```

That command starts PostgreSQL 16 and nothing else. Create the test database once if you want `npm test` against a compose instance:

```bash
docker compose exec postgres psql -U northline -d northline -c "CREATE DATABASE northline_test OWNER northline;"
```

The image creates the `northline` database from `POSTGRES_DB`. It does not create `northline_test`.

## Database, host PostgreSQL

Verified on this environment with PostgreSQL 16 from Ubuntu packages:

```bash
sudo pg_ctlcluster 16 main start
sudo -u postgres psql -c "CREATE ROLE northline LOGIN PASSWORD 'northline';"
sudo -u postgres psql -c "CREATE DATABASE northline OWNER northline;"
sudo -u postgres psql -c "CREATE DATABASE northline_test OWNER northline;"
```

Password authentication for `127.0.0.1` uses `scram-sha-256` in the default Ubuntu `pg_hba.conf`.

## App processes

```bash
npm install
npm run db:migrate
npm run db:seed
npm run dev:web
npm run dev:worker
npm run dev:fixture
```

Migrations are plain SQL files in `src/db/migrations`, applied in order and recorded in `schema_migrations`. pg-boss creates its own schema when the first process calls `start()`.

Seed is refused when `NODE_ENV=production`. The password `local-dev-only` is for the two local accounts only.

## What a healthy local stack looks like

- `GET /health` returns `database: "up"`.
- `workerStale` is false within about 20 seconds of the worker starting. The worker writes `service_heartbeats` every 10 seconds.
- A queued crawl stays `queued` if you stop the worker. The page says so.
- Fixture requests show the configured user agent and do not send cookies.

## Tests

```bash
npm test
npm run typecheck
npm run build
```

`npm run build` compiles TypeScript to `dist/` and copies `src/web/public` next to the compiled web files. `npm run dev:web` uses `tsx` and does not need that copy.
