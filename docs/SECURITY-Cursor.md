# Security model

This document describes the controls in this codebase. It is not a certification and it does not claim complete SSRF protection.

## Outbound crawls

`safeFetch` is the only HTTP client the crawler and the domain-verification check use.

Order of checks:

1. Parse with the WHATWG URL parser. `http:` and `https:` only. Userinfo is rejected. That also collapses the decimal, hex, and octal IPv4 forms Node rewrites into dotted addresses.
2. Reject non-80/443 ports unless loopback crawls are enabled and, after resolution, every address is loopback.
3. Reject hostnames `localhost`, `*.localhost`, `*.local`, `metadata.google.internal`, and `metadata.goog`.
4. Resolve the hostname, or use the address when the host is already an IP. If any address is private, loopback, link-local, reserved, documentation, multicast, or the Alibaba metadata address `100.100.100.200`, the request is rejected. IPv4-mapped IPv6 is classified as the inner IPv4 address. A mix of loopback and other addresses is rejected.
5. Connect with an undici agent whose `lookup` returns only those screened addresses. A later DNS change for that request is not consulted.

Redirects are not followed by the HTTP client. Each hop is parsed, screened, and checked against the seed origin before a socket is opened. An off-origin redirect is recorded and not fetched.

String checks are not the control. A hostname that looks public and resolves to `127.0.0.1` is blocked. The test `a public-looking hostname that resolves to loopback is blocked before connect` locks that in.

What this does not do:

- There is no separate egress proxy or transparent firewall in front of the worker.
- A network position that can impersonate the pinned IP can still answer the TCP connection.
- DNS answers are trusted at resolve time. Pinning stops a rebinding that happens after that resolve for the same request. The next request resolves again.
- `ALLOW_LOOPBACK_CRAWLS=1` disables the loopback block for fixture work. Production startup throws if that variable is set.

The default user agent must identify the operator with a contact URL or email and must not impersonate a search engine crawler. Requests do not send cookies or authorization headers.

## Robots.txt

| Result | Behavior |
|---|---|
| 2xx | Parse and enforce the group for product token `NorthlineAudit`, else `*` |
| 404 or 410 | File absent. Crawl URLs that pass the other rules |
| 401 or 403 | Do not crawl |
| Network error, timeout, block, 5xx, other status | Retrieval failure |
| Redirect off the seed host | Retrieval failure. Another host's file is not adopted |

Default policy `abort` stores no fetched pages when retrieval fails. `crawl_with_warning` is allowed only on manual crawls that already pass the limit checks. The run is marked incomplete and the warning is stored. Scheduled crawls cannot select that policy. `Crawl-delay` is honored and capped at 10 seconds.

Public origins also have a floor of 100ms between requests even if the form says 0. Loopback fixtures can use 0.

## Tenancy and sessions

Every project, run, page, issue, and export query includes the organization id from the session membership. A missing row and a row in another organization both return the same 404. The test `fixture crawl finds the known issues` requests the project and the CSV as the other organization's owner and expects 404.

Roles: viewer reads, member crawls and exports, admin changes settings and verification, owner changes memberships. CSV export is member or higher. The printable report is available to viewers. The test `a viewer can read a report and cannot export CSV` covers that split.

Sessions are HMAC-signed cookies, HTTP-only, SameSite=Lax. Passwords are scrypt hashes. Login posts require a matching CSRF cookie. Later posts require the session CSRF. Login failures lock the IP and email for five minutes after eight misses, in memory on that web process only.

## HTML and CSV

Rendered pages escape text. The content security policy allows scripts and styles only from the same origin. CSV cells that start with `=`, `+`, `-`, `@`, or a tab are prefixed so a spreadsheet does not treat them as formulas.

## Data

Crawl rows can contain titles and URLs from customer sites. Treat the database as confidential. Verification tokens are shown to admins and are not written into the activity detail or the CSV. Integrations do not receive crawl HTML. Fixture adapters return an empty property list and a visible disclaimer. They do not synthesize traffic, rankings, backlinks, or search volume.

## Supply chain

Runtime dependencies are `fastify`, its cookie and form plugins, `pg`, `pg-boss`, `cheerio`, `undici`, and `pino`. Cheerio is there to parse the HTML constructs the issue rules need. undici is there for the pinned DNS lookup. CI is in `.github/workflows/ci.yml` with actions pinned to commit SHAs recorded on 2026-10-20.
