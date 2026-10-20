# Architecture

```text
browser
  |
  | HTTPS
  v
web process  ---- send job ----+
  |                             |
  | SQL                         | SQL
  v                             v
PostgreSQL  <---- claim job ---- worker process
  organizations, projects         static HTML crawl
  pages, issues, schedules        robots, rate limit
  pg-boss queue                   issue engine
```

The queue is not a fourth host. pg-boss stores jobs in PostgreSQL. The web process and the worker are still separate OS processes. A platform that only restarts the web process leaves jobs in `created` and crawl runs in `queued`.

## Crawl lifecycle

1. The member confirms authorization. Higher page, depth, or concurrency limits, and every schedule, also require a file at `/.well-known/northline-verify.txt` whose body matches the project token.
2. The web process freezes the settings into `crawl_runs.config`, inserts the seed into `crawl_frontier`, and sends a pg-boss job with `singletonKey` set to the run id. If `send` throws, the run is marked `failed` with `queue_unavailable`. The web process does not crawl as a fallback.
3. The worker claims the run (`queued` or `failed` to `running`), resets any `in_flight` frontier rows, fetches robots.txt, then claims frontier rows with `FOR UPDATE SKIP LOCKED`.
4. Each URL is normalized, checked against exclusions, depth, robots, and the seed origin, then fetched with manual redirects. HTML is parsed only for `text/html` and `application/xhtml+xml` responses that are 2xx and not truncated.
5. Terminal states are `completed`, `completed_limited`, `cancelled`, and `failed`. The last three are incomplete. Pages already written stay. Issues are recomputed when a run reaches a terminal state through the worker, including a cancelled run that persisted pages. A thrown worker error marks the run `failed` and lets pg-boss retry.
6. Retry calls the same run. Page writes upsert on `(crawl_run_id, url_key)` and replace that page's links and images. A second attempt does not insert a second row for a URL already stored.

Query parameters are kept unless the project selects `strip_listed` or `strip_all`. `strip_all` is explicit because it merges URLs that differed only by query. A canonical link never becomes the identity of the requesting page. In-scope canonical targets are enqueued as their own URLs.

## Issue rules

| Rule | What it uses |
|---|---|
| `broken_internal_link` | An extracted same-origin anchor whose fetched target is HTTP 400+ or a non-redirect network error |
| `redirect_chain` | Two or more 3xx hops |
| `redirect_loop` | A normalized URL repeated in one chain |
| `missing_title` / `duplicate_title` | Parsed HTML titles, case-folded |
| `missing_meta_description` | Absence of `meta name=description`. Open Graph is not a substitute |
| `canonical_target_failed` | Declared canonical has no successful fetch in this crawl |
| `canonical_index_conflict` | Canonical plus an observed `noindex` on the same response, or on the fetched target |
| `image_missing_alt` | `img` without an alt attribute. `alt=""` is not an error |
| `orphan_candidate` | Runs only when `url_inventory` has rows |

"No noindex directive observed" is the page-inspector wording. It is not a claim that a search engine will index the URL.

The heuristic score starts at 100 and deducts capped weights: critical 12 up to 40, high 6 up to 30, medium 3 up to 15, low 1 up to 8. The report prints the arithmetic and the disclaimer.

## Comparison

Two runs are like-for-like when their scope fingerprint matches. The fingerprint is a hash of origin, scope mode, query mode, strip list, exclusions, and robots failure policy. Page limit, depth, and timeout are not part of the fingerprint. The compare view warns when those differ, when either run is incomplete, or when robots status differs. URL identity is the normalized URL, not the canonical.

## Repurposing

The same shape, authorized fetch plus evidence-backed rules plus a separate worker, fits a content-inventory or accessibility pass. Swap the issue catalog. Keep the outbound policy, the organization boundary, and the refusal to invent analytics.
