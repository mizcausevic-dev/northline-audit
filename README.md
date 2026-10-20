# Northline

Northline is an evidence-backed crawl audit desk for consultants who manage more than one website. A person confirms they are authorized to crawl an origin, the web process stores a job, and a separate worker fetches static HTML under explicit limits. Issues cite the response that produced them. The heuristic score is a weighted count of those rule hits. It is not a ranking, visibility, or indexability metric.

Deploying or restarting the web process does not deploy or start the worker. Crawls stay `queued` until the worker is running against the same PostgreSQL database.

## Product

1. **What it is.** A multi-organization audit workspace: projects, authorized crawls, page inventory, evidence-backed issues, remediation status, crawl comparison, CSV export, and a printable report.
2. **Who it is for.** SEO consultants and in-house operators reviewing several client or brand sites, with viewers who can read a report and members who can export.
3. **Why it wins.** Every issue names the rule, the URLs, the evidence, the severity rationale, and the limitation. Partial crawls stay visible and are labeled incomplete. Another organization cannot read the project.
4. **How it is structured.** PostgreSQL holds organizations, runs, pages, and the pg-boss queue. `npm run start:web` serves the app and enqueues jobs. `npm run start:worker` claims jobs, crawls, and applies schedules. Browser rendering is not implemented.
5. **How users discover it.** The app itself sends `noindex`. Public discovery belongs on a separate marketing page. This repository's GitHub Pages branch is a static preview of the fixture workflow, not a running crawl service.
6. **How users engage.** Create a project, confirm authorization, optionally verify the domain, queue a crawl, inspect pages, and open issue evidence.
7. **How users convert.** Members export CSV or open the printable report (`self_serve_cta_click`). A finished issue list records `tool_complete` in the organization activity log. No third-party analytics tag is installed.
8. **How it makes money.** The product is the audit workflow a consultancy runs for clients. This repository does not bill anyone and does not invent traffic or leads. Pricing is a commercial decision outside the crawl engine.
9. **How it should launch.** Provision PostgreSQL, run migrations, start the web process, and start the worker as its own service. Confirm `/health` shows a fresh worker heartbeat before promising crawls. See `docs/DEPLOYMENT-Cursor.md`.
10. **How it should improve.** Add a real Search Console call only behind the existing adapter, with authorization visible in the UI. Do not fill the fixture adapter with invented metrics. The next crawl mode, if built, has to be named separately from static HTML.

Checklist before a build change: the business goal is authorized, repeatable technical audits across client sites. This application's goal is to take a consultant from confirmation to evidence they can hand over. Primary signals are `tool_complete`, `self_serve_cta_click`, and `content_engagement_click`, recorded in the activity log. Baseline: none. Owner: the consultancy operator. Decision: whether the same workflow is fit to run on a second client origin.

## Local development

PostgreSQL is the only dependency worth containerizing. The web app and the worker stay host processes so a database container is not mistaken for a full deploy.

```bash
cp .env.example .env
docker compose up -d
npm install
npm run db:migrate
npm run db:seed
```

`docker compose up` starts PostgreSQL only.

In three terminals:

```bash
npm run dev:fixture
npm run dev:web
npm run dev:worker
```

Seeded local accounts, password `local-dev-only`:

- `ada@harbor.test`, organization Harbor and Co
- `ben@other.test`, organization Other Firm

Open `http://127.0.0.1:3000`. The fixture process prints its origin. Create a project with that origin, store the authorization statement, then queue a crawl. With `ALLOW_LOOPBACK_CRAWLS=1` the worker may fetch `127.0.0.1`. Production boot refuses that flag.

Without Docker, install PostgreSQL 16, create a role and database that match `DATABASE_URL`, then run the same npm commands. Details are in `docs/LOCAL-DEVELOPMENT-Cursor.md`.

## Tests

```bash
npm test
npm run typecheck
```

`npm test` forces `NODE_ENV=test` and a database whose name contains `test`. It refuses to inherit a production-looking setup from the shell because the script sets `DATABASE_URL` itself.

## Repository map

- `src/web` HTTP application. It must not import the crawl executor.
- `src/worker` job consumer and schedule tick.
- `src/crawl` fetch loop, HTML extraction, issue persistence.
- `src/net` outbound request policy.
- `src/queue` pg-boss publisher shared by web and worker. Only the worker calls `work`.
- `fixtures/site` deterministic local site used by the tests.
- `preview/dashboard-Cursor.html` static GitHub Pages preview.

## GitHub

About: Evidence-backed multi-tenant SEO crawl audits with a separate crawler worker, organization isolation, and fixture-labeled integrations.

Topics: `seo`, `crawler`, `typescript`, `postgresql`, `technical-seo`, `audit`, `pg-boss`, `robots-txt`, `multi-tenant`, `accessibility`

Handle: `mizcausevic-dev`.

Source files keep the names the toolchain requires (`package.json`, `README.md`). Reports and the preview dashboard use the `-Cursor` suffix.
