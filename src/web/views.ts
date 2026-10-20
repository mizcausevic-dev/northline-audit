import { esc, hidden, labelStatus, observedDirectives, projectNav, statusPill } from "./html.js";
import { AUTHORIZATION_STATEMENT, LOW_CONCURRENCY_LIMIT, LOW_DEPTH_LIMIT, LOW_PAGE_LIMIT } from "../settings.js";
import { SCORE_DISCLAIMER, heuristicScore } from "../issues/score.js";
import type { CompareResult } from "../issues/compare.js";
import type { ProviderSnapshot } from "../integrations/providers.js";

export function loginView(csrf: string, error: string | null): string {
  return `<form class="stack" method="post" action="/login">
    ${hidden(csrf)}
    <h1>Sign in</h1>
    <p>Northline keeps each consultancy's projects inside its own organization. A crawl starts only after someone confirms they are allowed to request the origin.</p>
    ${error ? `<p class="banner">${esc(error)}</p>` : ""}
    <label>Email <input name="email" type="email" autocomplete="username" required></label>
    <label>Password <input name="password" type="password" autocomplete="current-password" required></label>
    <button type="submit">Sign in</button>
  </form>`;
}

export function projectsView(projects: { id: string; name: string; origin: string; verified: boolean; authorized: boolean }[]): string {
  const rows = projects.length
    ? projects.map((project) => `<tr>
        <td><a href="/projects/${esc(project.id)}">${esc(project.name)}</a></td>
        <td><code>${esc(project.origin)}</code></td>
        <td>${project.authorized ? "Confirmed" : "Not confirmed"}</td>
        <td>${project.verified ? "Verified" : "Unverified"}</td>
      </tr>`).join("")
    : `<tr><td colspan="4">No projects yet. Create one when you have an origin you are authorized to crawl.</td></tr>`;
  return `<div class="row"><h1>Projects</h1><a class="btn" href="/projects/new">New project</a></div>
    <div class="table-wrap"><table><thead><tr><th>Name</th><th>Origin</th><th>Authorization</th><th>Domain</th></tr></thead><tbody>${rows}</tbody></table></div>`;
}

export function newProjectView(csrf: string, error: string | null): string {
  return `<h1>New project</h1>
    <form class="stack" method="post" action="/projects">${hidden(csrf)}
      ${error ? `<p class="banner">${esc(error)}</p>` : ""}
      <label>Project name <input name="name" required maxlength="120"></label>
      <label>Seed URL <input name="seedUrl" type="url" required placeholder="https://client.example/"></label>
      <p class="muted">The seed is checked before it is stored. Loopback, private, link-local, and metadata addresses are rejected unless this environment explicitly allows loopback fixtures.</p>
      <button type="submit">Create project</button>
    </form>`;
}

export function projectView(input: {
  project: { id: string; name: string; origin: string; seed_url: string; authorization_confirmed_at: Date | null; domain_verified_at: Date | null };
  runs: { id: string; status: string; created_at: Date; incomplete: boolean; pages_fetched: number }[];
  trends: { runId: string; createdAt: string; status: string; incomplete: boolean; counts: Record<string, number> }[];
  csrf: string;
  canCrawl: boolean;
}): string {
  const runRows = input.runs.length
    ? input.runs.map((run) => `<tr>
        <td><a href="/projects/${esc(input.project.id)}/crawls/${esc(run.id)}">${esc(run.created_at.toISOString())}</a></td>
        <td>${statusPill(run.status)}</td>
        <td>${run.pages_fetched}</td>
        <td>${run.incomplete ? "Labeled incomplete" : "Frontier finished"}</td>
      </tr>`).join("")
    : `<tr><td colspan="4">No crawls yet.</td></tr>`;
  const trendRows = input.trends.slice(0, 8).map((trend) => `<tr>
      <td>${esc(trend.createdAt)}</td><td>${esc(labelStatus(trend.status))}</td>
      <td>${trend.incomplete ? "Weakened by an incomplete run" : "Completed frontier"}</td>
      <td>${esc(Object.entries(trend.counts).map(([key, count]) => `${key} ${count}`).join(", ") || "0")}</td>
    </tr>`).join("");
  return `${projectNav(input.project.id, "overview")}
    <h1>${esc(input.project.name)}</h1>
    <div class="grid">
      <article class="card"><p class="muted">Origin</p><p><code>${esc(input.project.origin)}</code></p></article>
      <article class="card"><p class="muted">Seed</p><p><code>${esc(input.project.seed_url)}</code></p></article>
      <article class="card"><p class="muted">Authorization</p><p>${input.project.authorization_confirmed_at ? esc(input.project.authorization_confirmed_at.toISOString()) : "Required before a crawl"}</p></article>
      <article class="card"><p class="muted">Domain verification</p><p>${input.project.domain_verified_at ? "Verified" : `Required above ${LOW_PAGE_LIMIT} pages`}</p></article>
    </div>
    ${input.canCrawl ? `<form method="post" action="/projects/${esc(input.project.id)}/crawls" class="notice">${hidden(input.csrf)}
      <p>Queue a crawl with the saved settings. This button only writes a job. The worker process performs the requests.</p>
      <button type="submit">Queue crawl</button></form>` : `<p class="notice">Your role can review this project. Starting a crawl requires a member, admin, or owner.</p>`}
    <h2>Runs</h2>
    <div class="table-wrap"><table><thead><tr><th>Started</th><th>State</th><th>Fetched</th><th>Completeness</th></tr></thead><tbody>${runRows}</tbody></table></div>
    <h2>Issue counts by run</h2>
    <p class="muted">These are rule hits, not a search-engine trend. Incomplete runs are marked because their counts are not comparable to a finished frontier.</p>
    <div class="table-wrap"><table><thead><tr><th>Run</th><th>State</th><th>Comparison note</th><th>Counts</th></tr></thead><tbody>${trendRows || `<tr><td colspan="4">No issues stored yet.</td></tr>`}</tbody></table></div>`;
}

export function settingsView(input: {
  projectId: string;
  settings: import("../settings.js").CrawlSettings;
  authorized: boolean;
  verified: boolean;
  csrf: string;
  error: string | null;
  canEdit: boolean;
}): string {
  const s = input.settings;
  const disabled = input.canEdit ? "" : "disabled";
  return `${projectNav(input.projectId, "/settings")}
    <h1>Crawl settings</h1>
    ${input.error ? `<p class="banner">${esc(input.error)}</p>` : ""}
    <p>Static HTML is the only implemented mode. Browser rendering is not available, and the control below cannot turn it on.</p>
    <form class="stack" method="post" action="/projects/${esc(input.projectId)}/settings">
      ${hidden(input.csrf)}
      <div class="grid">
        <label>Max pages <input ${disabled} name="maxPages" type="number" min="1" max="2000" value="${s.maxPages}"></label>
        <label>Max depth <input ${disabled} name="maxDepth" type="number" min="0" max="8" value="${s.maxDepth}"></label>
        <label>Concurrency <input ${disabled} name="concurrency" type="number" min="1" max="4" value="${s.concurrency}"></label>
        <label>Per-origin delay (ms) <input ${disabled} name="perOriginDelayMs" type="number" min="0" max="10000" value="${s.perOriginDelayMs}"></label>
        <label>Timeout (ms) <input ${disabled} name="timeoutMs" type="number" min="1000" max="30000" value="${s.timeoutMs}"></label>
        <label>Max response bytes <input ${disabled} name="maxResponseBytes" type="number" min="10000" max="2000000" value="${s.maxResponseBytes}"></label>
        <label>Max redirects <input ${disabled} name="maxRedirects" type="number" min="0" max="10" value="${s.maxRedirects}"></label>
      </div>
      <label>User agent <input ${disabled} name="userAgent" value="${esc(s.userAgent)}"></label>
      <label>Query handling
        <select ${disabled} name="queryMode">
          ${["preserve", "strip_listed", "strip_all"].map((mode) => `<option value="${mode}"${mode === s.queryMode ? " selected" : ""}>${mode}</option>`).join("")}
        </select>
      </label>
      <p class="disclaimer">preserve keeps every query parameter. strip_listed removes only the names below. strip_all drops the entire query string and will merge URLs that differed only by their parameters. Canonical declarations never merge two records.</p>
      <label>Parameters to strip when mode is strip_listed <input ${disabled} name="stripParams" value="${esc(s.stripParams.join(", "))}"></label>
      <label>Exclusions, one pathname pattern per line <textarea ${disabled} name="exclusions">${esc(s.exclusions.join("\n"))}</textarea></label>
      <label>When robots.txt cannot be retrieved
        <select ${disabled} name="robotsFailurePolicy">
          <option value="abort"${s.robotsFailurePolicy === "abort" ? " selected" : ""}>Abort the crawl</option>
          <option value="crawl_with_warning"${s.robotsFailurePolicy === "crawl_with_warning" ? " selected" : ""}>Crawl and label the run unverified</option>
        </select>
      </label>
      <p>Scheduled crawls always abort if robots.txt cannot be retrieved. A 404 robots.txt means the file is absent and crawling is allowed. 401 and 403 stop the crawl. See the deployment notes for the full policy.</p>
      <p>Unverified domains stay at or below ${LOW_PAGE_LIMIT} pages, depth ${LOW_DEPTH_LIMIT}, and concurrency ${LOW_CONCURRENCY_LIMIT}. This project is ${input.verified ? "verified" : "not verified"} and authorization is ${input.authorized ? "confirmed" : "missing"}.</p>
      ${input.canEdit ? `<button type="submit">Save settings</button>` : `<p>Viewers and members cannot change settings.</p>`}
    </form>
    <h2>Authorization</h2>
    ${input.authorized ? `<p>Authorization is stored for this project.</p>` : ""}
    ${input.canEdit ? `<form class="stack" method="post" action="/projects/${esc(input.projectId)}/authorize">${hidden(input.csrf)}
      <label><span><input type="checkbox" name="confirm" value="yes"> ${esc(AUTHORIZATION_STATEMENT)}</span></label>
      <button type="submit">Store authorization</button>
    </form>` : ""}
    <h2>Domain verification</h2>
    <p>Publish the token at <code>/.well-known/northline-verify.txt</code> on the project origin, then run the check. The fetch uses the same outbound controls as a crawl.</p>
    ${input.canEdit ? `<form method="post" action="/projects/${esc(input.projectId)}/verification-token">${hidden(input.csrf)}<button type="submit">Generate token</button></form>
      <form method="post" action="/projects/${esc(input.projectId)}/verify">${hidden(input.csrf)}<button type="submit">Check verification file</button></form>` : ""}`;
}

export function tokenView(projectId: string, token: string): string {
  return `${projectNav(projectId, "/settings")}<h1>Verification token</h1>
    <p>Place this exact value in <code>/.well-known/northline-verify.txt</code> at the project origin. Serve it as text/plain. Generating a new token clears a previous verification.</p>
    <pre>${esc(token)}</pre>`;
}

export function inventoryView(projectId: string, urls: string[], csrf: string, canEdit: boolean, message: string | null): string {
  return `${projectNav(projectId, "/inventory")}
    <h1>URL inventory</h1>
    <p>Orphan candidates are calculated only from this list. Without it, the orphan rule does not run. The list is not a crawl and it does not prove that a URL exists.</p>
    ${message ? `<p class="notice">${esc(message)}</p>` : ""}
    <p>${urls.length} URLs stored.</p>
    <form class="stack" method="post" action="/projects/${esc(projectId)}/inventory">${hidden(csrf)}
      <label>One absolute URL per line <textarea name="urls" ${canEdit ? "" : "disabled"}>${esc(urls.join("\n"))}</textarea></label>
      ${canEdit ? `<button type="submit">Replace inventory</button>` : `<p>Only an admin or owner can replace the inventory.</p>`}
    </form>`;
}

export function schedulesView(input: {
  projectId: string;
  schedules: { id: string; cron_expression: string; enabled: boolean; next_run_at: Date | null; last_skip_reason: string | null }[];
  csrf: string;
  canEdit: boolean;
  error: string | null;
}): string {
  const rows = input.schedules.map((schedule) => `<tr>
    <td><code>${esc(schedule.cron_expression)}</code></td>
    <td>${schedule.enabled ? "Enabled" : "Disabled"}</td>
    <td>${schedule.next_run_at ? esc(schedule.next_run_at.toISOString()) : ""}</td>
    <td>${esc(schedule.last_skip_reason ?? "")}</td>
    <td>${schedule.enabled && input.canEdit ? `<form method="post" action="/projects/${esc(input.projectId)}/schedules/${esc(schedule.id)}/disable">${hidden(input.csrf)}<button type="submit">Disable</button></form>` : ""}</td>
  </tr>`).join("");
  return `${projectNav(input.projectId, "/schedules")}
    <h1>Schedules</h1>
    <p>The worker process checks due schedules. The website does not fire them. A schedule stays off until the domain is verified, authorization is stored, and robots failures are set to abort.</p>
    <p>Supported expressions, evaluated in UTC: <code>*/N * * * *</code>, <code>M * * * *</code>, <code>M H * * *</code>, <code>M H * * D</code>.</p>
    ${input.error ? `<p class="banner">${esc(input.error)}</p>` : ""}
    <div class="table-wrap"><table><thead><tr><th>Expression</th><th>State</th><th>Next</th><th>Last skip</th><th></th></tr></thead><tbody>${rows || `<tr><td colspan="5">No schedules.</td></tr>`}</tbody></table></div>
    ${input.canEdit ? `<form class="stack" method="post" action="/projects/${esc(input.projectId)}/schedules">${hidden(input.csrf)}
      <label>Cron expression <input name="cron" placeholder="15 6 * * *" required></label>
      <button type="submit">Add schedule</button>
    </form>` : ""}`;
}

export function runView(input: {
  projectId: string;
  run: { id: string; status: string; incomplete: boolean; incomplete_reason: string | null; pages_fetched: number; pages_skipped: number; pages_failed: number; queue_depth: number; robots_status: string | null; robots_warning: string | null; error: string | null; config: { settings: { mode: string; maxPages: number; maxDepth: number } } };
  events: { level: string; message: string; created_at: Date }[];
  csrf: string;
  canControl: boolean;
}): string {
  const terminal = ["cancelled", "completed", "completed_limited", "failed"].includes(input.run.status);
  return `<p class="muted"><a href="/projects/${esc(input.projectId)}">Project</a></p>
    <h1>Crawl ${esc(input.run.id.slice(0, 8))}</h1>
    <p data-run-status>${statusPill(input.run.status)}</p>
    ${input.run.incomplete ? `<p class="banner">Incomplete crawl${input.run.incomplete_reason ? `: ${esc(input.run.incomplete_reason)}` : ""}. Partial pages are kept. Do not treat this URL set as a full inventory of the origin.</p>` : ""}
    ${input.run.status === "queued" ? `<p class="banner">Queued in PostgreSQL. This page is served by the web process, which does not fetch the site.</p>` : ""}
    <p data-run-counts ${terminal ? "" : `data-poll-url="/projects/${esc(input.projectId)}/crawls/${esc(input.run.id)}.json"`}>${input.run.pages_fetched} fetched, ${input.run.pages_skipped} skipped, ${input.run.pages_failed} with errors, ${input.run.queue_depth} queued</p>
    <div class="grid">
      <article class="card"><p class="muted">Mode</p><p>${esc(input.run.config.settings.mode)}. Browser rendering is not part of this run.</p></article>
      <article class="card"><p class="muted">Limits</p><p>${input.run.config.settings.maxPages} pages, depth ${input.run.config.settings.maxDepth}</p></article>
      <article class="card"><p class="muted">Robots</p><p>${esc(input.run.robots_status ?? "not recorded")}</p>${input.run.robots_warning ? `<p>${esc(input.run.robots_warning)}</p>` : ""}</article>
    </div>
    ${input.run.error ? `<p class="banner">${esc(input.run.error)}</p>` : ""}
    <p class="row">
      <a class="btn" href="/projects/${esc(input.projectId)}/crawls/${esc(input.run.id)}/pages">Pages</a>
      <a class="btn" href="/projects/${esc(input.projectId)}/crawls/${esc(input.run.id)}/issues">Issues</a>
      <a class="btn secondary" href="/projects/${esc(input.projectId)}/crawls/${esc(input.run.id)}/report">Printable report</a>
    </p>
    ${input.canControl && (input.run.status === "queued" || input.run.status === "running") ? `<form method="post" action="/projects/${esc(input.projectId)}/crawls/${esc(input.run.id)}/cancel">${hidden(input.csrf)}<button type="submit">Cancel crawl</button></form>` : ""}
    ${input.canControl && input.run.status === "failed" ? `<form method="post" action="/projects/${esc(input.projectId)}/crawls/${esc(input.run.id)}/retry">${hidden(input.csrf)}<button type="submit">Retry failed job</button></form>` : ""}
    <h2>Log</h2>
    <div class="table-wrap"><table><thead><tr><th>When</th><th>Level</th><th>Message</th></tr></thead><tbody>
      ${input.events.map((event) => `<tr><td>${esc(event.created_at.toISOString())}</td><td>${esc(event.level)}</td><td>${esc(event.message)}</td></tr>`).join("") || `<tr><td colspan="3">No events yet.</td></tr>`}
    </tbody></table></div>`;
}

export function pagesView(input: {
  projectId: string;
  runId: string;
  rows: { id: string; requested_url: string; final_url: string | null; status_code: number | null; title: string | null; fetch_ms: number | null; meta_robots: string | null; x_robots_tag: string | null; fetch_error: string | null; skip_reason: string | null }[];
  total: number;
  page: number;
  pageSize: number;
  query: Record<string, string>;
}): string {
  const pages = Math.max(1, Math.ceil(input.total / input.pageSize));
  const qs = (page: number) => {
    const params = new URLSearchParams({ ...input.query, page: String(page) });
    return `?${params.toString()}`;
  };
  const rows = input.rows.map((row) => `<tr>
    <td><a href="/projects/${esc(input.projectId)}/crawls/${esc(input.runId)}/pages/${esc(row.id)}">${esc(row.requested_url)}</a></td>
    <td>${row.status_code ?? ""}</td>
    <td>${esc(row.title ?? "")}</td>
    <td>${row.fetch_ms ?? ""}</td>
    <td>${esc(observedDirectives(row.meta_robots, row.x_robots_tag))}</td>
    <td>${esc(row.fetch_error ?? row.skip_reason ?? "")}</td>
  </tr>`).join("");
  return `<p class="muted"><a href="/projects/${esc(input.projectId)}/crawls/${esc(input.runId)}">Crawl</a></p>
    <h1>Pages</h1>
    <p class="disclaimer">"No noindex directive observed" describes the fetched HTML and X-Robots-Tag header only. It is not a statement that a search engine will index the URL.</p>
    <form class="filters" method="get">
      <label>Search <input name="q" value="${esc(input.query.q ?? "")}"></label>
      <label>Status <select name="status">
        ${["", "ok", "redirect", "client_error", "server_error", "error", "skipped"].map((value) => `<option value="${value}"${input.query.status === value ? " selected" : ""}>${value || "any"}</option>`).join("")}
      </select></label>
      <label>Sort <select name="sort">
        ${["url_asc", "url_desc", "status_asc", "status_desc", "title_asc", "title_desc", "fetch_asc", "fetch_desc", "depth_asc", "depth_desc"].map((value) => `<option value="${value}"${(input.query.sort ?? "url_asc") === value ? " selected" : ""}>${value}</option>`).join("")}
      </select></label>
      <button type="submit">Apply</button>
    </form>
    <p>${input.total} matching pages. Page ${input.page} of ${pages}.</p>
    <div class="table-wrap"><table><thead><tr><th>Requested URL</th><th>Status</th><th>Title</th><th>Fetch ms</th><th>Observed directives</th><th>Error or skip</th></tr></thead><tbody>${rows || `<tr><td colspan="6">No pages match.</td></tr>`}</tbody></table></div>
    <p class="row">${input.page > 1 ? `<a href="${esc(qs(input.page - 1))}">Previous</a>` : ""} ${input.page < pages ? `<a href="${esc(qs(input.page + 1))}">Next</a>` : ""}</p>`;
}

export function pageDetailView(input: {
  projectId: string;
  runId: string;
  page: Record<string, unknown>;
  links: Record<string, unknown>[];
  images: Record<string, unknown>[];
  issues: { id: string; rule_id: string; summary: string }[];
}): string {
  const page = input.page;
  const show = (key: string) => esc(JSON.stringify(page[key] ?? null, null, 2));
  return `<p class="muted"><a href="/projects/${esc(input.projectId)}/crawls/${esc(input.runId)}/pages">Pages</a></p>
    <h1>Page inspector</h1>
    <div class="grid">
      <article class="card"><p class="muted">Requested</p><p><code>${esc(page.requested_url)}</code></p></article>
      <article class="card"><p class="muted">Final</p><p><code>${esc(page.final_url)}</code></p></article>
      <article class="card"><p class="muted">Status</p><p>${esc(page.status_code)}</p></article>
      <article class="card"><p class="muted">Fetch ms</p><p>${esc(page.fetch_ms)}</p></article>
    </div>
    <h2>Response headers</h2><pre>${show("response_headers")}</pre>
    <h2>Title and meta description</h2>
    <p>${esc(page.title) || "<em>No title stored</em>"}</p>
    <p>${esc(page.meta_description) || "No meta description stored."}</p>
    <h2>Headings</h2><pre>${show("headings")}</pre>
    <h2>Canonical</h2><p><code>${esc(page.canonical_url)}</code></p>
    <h2>Observed directives</h2>
    <p>${esc(observedDirectives(page.meta_robots as string | null, page.x_robots_tag as string | null))}</p>
    <p>meta robots: ${esc(page.meta_robots) || "none recorded"}</p>
    <p>X-Robots-Tag: ${esc(page.x_robots_tag) || "none recorded"}</p>
    <h2>Redirect path</h2><pre>${show("redirect_chain")}</pre>
    <h2>Extraction limitations</h2><pre>${show("extraction_limitations")}</pre>
    <p>Fetch error: ${esc(page.fetch_error) || "none"}. Skip reason: ${esc(page.skip_reason) || "none"}.</p>
    <h2>Links</h2>
    <div class="table-wrap"><table><thead><tr><th>Raw href</th><th>Normalized</th><th>Kind</th><th>Anchor</th><th>rel</th></tr></thead><tbody>
      ${input.links.map((link) => `<tr><td>${esc(link.raw_href)}</td><td>${esc(link.to_url)}</td><td>${esc(link.kind)}</td><td>${esc(link.anchor_text)}</td><td>${esc(link.rel)}</td></tr>`).join("") || `<tr><td colspan="5">No links extracted.</td></tr>`}
    </tbody></table></div>
    <h2>Images</h2>
    <div class="table-wrap"><table><thead><tr><th>Source</th><th>Resolved</th><th>Alt attribute</th><th>Alt text</th><th>Empty alt</th></tr></thead><tbody>
      ${input.images.map((image) => `<tr><td>${esc(image.src)}</td><td>${esc(image.resolved_url)}</td><td>${image.alt_attribute_present ? "present" : "missing"}</td><td>${esc(image.alt_text)}</td><td>${image.empty_alt ? "yes, not an error" : "no"}</td></tr>`).join("") || `<tr><td colspan="5">No images extracted.</td></tr>`}
    </tbody></table></div>
    <h2>Issues that name this URL</h2>
    <ul>${input.issues.map((issue) => `<li><a href="/projects/${esc(input.projectId)}/crawls/${esc(input.runId)}/issues/${esc(issue.id)}">${esc(issue.rule_id)}</a> ${esc(issue.summary)}</li>`).join("") || "<li>None.</li>"}</ul>`;
}

export function issuesView(input: {
  projectId: string;
  runId: string;
  issues: { id: string; rule_id: string; severity: string; summary: string; remediation_status: string; affected_urls: string[] }[];
  canExport: boolean;
}): string {
  const rows = input.issues.map((issue) => `<tr>
    <td><a href="/projects/${esc(input.projectId)}/crawls/${esc(input.runId)}/issues/${esc(issue.id)}">${esc(issue.rule_id)}</a></td>
    <td>${esc(issue.severity)}</td>
    <td>${esc(issue.remediation_status)}</td>
    <td>${issue.affected_urls.length}</td>
    <td>${esc(issue.summary)}</td>
  </tr>`).join("");
  return `<p class="muted"><a href="/projects/${esc(input.projectId)}/crawls/${esc(input.runId)}">Crawl</a></p>
    <h1>Issues</h1>
    <p class="disclaimer">Rules cite evidence from this crawl. They do not measure rankings, traffic, or guaranteed indexability.</p>
    ${input.canExport ? `<p><a class="btn" href="/projects/${esc(input.projectId)}/crawls/${esc(input.runId)}/issues.csv">Export issues CSV</a> <a class="btn secondary" href="/projects/${esc(input.projectId)}/crawls/${esc(input.runId)}/pages.csv">Export pages CSV</a></p>` : `<p>CSV export requires a member, admin, or owner.</p>`}
    <div class="table-wrap"><table><thead><tr><th>Rule</th><th>Severity</th><th>Remediation</th><th>URLs</th><th>Summary</th></tr></thead><tbody>${rows || `<tr><td colspan="5">No issues for this run.</td></tr>`}</tbody></table></div>`;
}

export function issueView(input: {
  projectId: string;
  issue: { id: string; crawl_run_id: string; rule_id: string; severity: string; severity_rationale: string; summary: string; detection_rule: string; limitations: string; affected_urls: string[]; evidence: unknown; remediation_status: string; remediation_note: string | null; fingerprint: string };
  csrf: string;
  canEdit: boolean;
}): string {
  const issue = input.issue;
  return `<p class="muted"><a href="/projects/${esc(input.projectId)}/crawls/${esc(issue.crawl_run_id)}/issues">Issues</a></p>
    <h1>${esc(issue.rule_id)}</h1>
    <p>${esc(issue.summary)}</p>
    <div class="grid">
      <article class="card"><h2>Detection rule</h2><p>${esc(issue.detection_rule)}</p></article>
      <article class="card"><h2>Severity</h2><p>${esc(issue.severity)}</p><p>${esc(issue.severity_rationale)}</p></article>
    </div>
    <h2>Affected URLs</h2><ul>${issue.affected_urls.map((url) => `<li><code>${esc(url)}</code></li>`).join("")}</ul>
    <h2>Evidence</h2><pre>${esc(JSON.stringify(issue.evidence, null, 2))}</pre>
    <h2>Known limitations</h2><p>${esc(issue.limitations)}</p>
    <h2>Remediation, scoped to this project</h2>
    <p>Current status: ${esc(issue.remediation_status)}. ${esc(issue.remediation_note ?? "")}</p>
    ${input.canEdit ? `<form class="stack" method="post" action="/projects/${esc(input.projectId)}/remediations">${hidden(input.csrf)}
      <input type="hidden" name="fingerprint" value="${esc(issue.fingerprint)}">
      <input type="hidden" name="ruleId" value="${esc(issue.rule_id)}">
      <input type="hidden" name="returnTo" value="/projects/${esc(input.projectId)}/crawls/${esc(issue.crawl_run_id)}/issues/${esc(issue.id)}">
      <label>Status <select name="status">
        ${["open", "in_progress", "fixed", "accepted"].map((status) => `<option ${status === issue.remediation_status ? "selected" : ""}>${status}</option>`).join("")}
      </select></label>
      <label>Note <textarea name="note">${esc(issue.remediation_note ?? "")}</textarea></label>
      <button type="submit">Update remediation</button>
    </form>` : ""}`;
}

export function remediationView(projectId: string, issues: { id: string; crawl_run_id: string; rule_id: string; severity: string; remediation_status: string; summary: string }[]): string {
  const open = issues.filter((issue) => issue.remediation_status === "open" || issue.remediation_status === "in_progress");
  return `${projectNav(projectId, "/remediation")}
    <h1>Remediation queue</h1>
    <p>Statuses are stored on the project, keyed by issue fingerprint, so a later crawl can show the same decision. This queue lists issues from the latest run.</p>
    <div class="table-wrap"><table><thead><tr><th>Rule</th><th>Severity</th><th>Status</th><th>Summary</th></tr></thead><tbody>
      ${open.map((issue) => `<tr><td><a href="/projects/${esc(projectId)}/crawls/${esc(issue.crawl_run_id)}/issues/${esc(issue.id)}">${esc(issue.rule_id)}</a></td><td>${esc(issue.severity)}</td><td>${esc(issue.remediation_status)}</td><td>${esc(issue.summary)}</td></tr>`).join("") || `<tr><td colspan="4">Nothing open on the latest run.</td></tr>`}
    </tbody></table></div>`;
}

export function compareView(input: {
  projectId: string;
  runs: { id: string; status: string; created_at: Date }[];
  result: CompareResult | null;
  selectedA: string;
  selectedB: string;
}): string {
  const options = input.runs.map((run) => `<option value="${esc(run.id)}">${esc(run.created_at.toISOString())} ${esc(labelStatus(run.status))}</option>`).join("");
  const result = input.result;
  return `${projectNav(input.projectId, "/compare")}
    <h1>Compare crawls</h1>
    <form class="filters" method="get">
      <label>Earlier or left run <select name="a"><option value="">Select</option>${options.replace(`value="${esc(input.selectedA)}"`, `value="${esc(input.selectedA)}" selected`)}</select></label>
      <label>Later or right run <select name="b"><option value="">Select</option>${options.replace(`value="${esc(input.selectedB)}"`, `value="${esc(input.selectedB)}" selected`)}</select></label>
      <button type="submit">Compare</button>
    </form>
    ${result ? renderCompare(result) : `<p>Choose two runs from this project.</p>`}`;
}

function renderCompare(result: CompareResult): string {
  const list = (items: { url: string }[]) => items.map((item) => `<li><code>${esc(item.url)}</code></li>`).join("") || "<li>None.</li>";
  return `${result.compatible ? `<p class="notice">Scope fingerprint matches.</p>` : `<p class="banner">These crawls are not a like-for-like comparison.</p>`}
    ${result.warnings.map((warning) => `<p class="banner">${esc(warning)}</p>`).join("")}
    <div class="grid">
      <article class="card"><p class="kpi">${result.added.length}</p><p>Added URLs</p><ul>${list(result.added)}</ul></article>
      <article class="card"><p class="kpi">${result.removed.length}</p><p>Removed URLs</p><ul>${list(result.removed)}</ul></article>
      <article class="card"><p class="kpi">${result.unchangedCount}</p><p>Unchanged URL keys</p></article>
    </div>
    <h2>Changed URLs</h2>
    ${result.changed.map((item) => `<article class="card"><code>${esc(item.url)}</code><ul>${item.changes.map((change) => `<li>${esc(change.field)}: ${esc(change.before)} → ${esc(change.after)}</li>`).join("")}</ul></article>`).join("") || "<p>No field changes.</p>"}`;
}

export function reportView(input: {
  projectName: string;
  origin: string;
  run: { id: string; status: string; incomplete: boolean; incomplete_reason: string | null; created_at: Date };
  issues: { rule_id: string; severity: string; summary: string; limitations: string; affected_urls: string[] }[];
  pageCount: number;
}): string {
  const counts = { critical: 0, high: 0, medium: 0, low: 0 };
  for (const issue of input.issues) {
    if (issue.severity in counts) counts[issue.severity as keyof typeof counts] += 1;
  }
  const score = heuristicScore(counts);
  return `<article class="report">
    <h1>${esc(input.projectName)} crawl report</h1>
    <p>Origin ${esc(input.origin)}. Run ${esc(input.run.id)}. State ${esc(labelStatus(input.run.status))}. ${input.run.incomplete ? `Incomplete: ${esc(input.run.incomplete_reason ?? "yes")}.` : "The frontier finished inside the configured limits."}</p>
    <p>${input.pageCount} page records. Mode: static HTML. Browser rendering was not used.</p>
    <h2>${esc(score.label)}: ${score.score}</h2>
    <p class="disclaimer">${esc(SCORE_DISCLAIMER)}</p>
    <ul>${score.deductions.map((item) => `<li>${esc(item.severity)}: ${item.count} hits, ${item.points} points deducted, cap ${item.cap}</li>`).join("")}</ul>
    <h2>Issues</h2>
    ${input.issues.map((issue) => `<section class="card"><h3>${esc(issue.severity)} · ${esc(issue.rule_id)}</h3><p>${esc(issue.summary)}</p><p>${esc(issue.affected_urls.join(", "))}</p><p>${esc(issue.limitations)}</p></section>`).join("") || "<p>No rule hits.</p>"}
    <p class="no-print"><button type="button" data-print>Print</button></p>
  </article>`;
}

export function activityView(rows: { created_at: Date; action: string; actor_email: string | null; detail: unknown }[], projectId?: string): string {
  const nav = projectId ? projectNav(projectId, "/activity") : "";
  return `${nav}<h1>Activity</h1>
    <div class="table-wrap"><table><thead><tr><th>When</th><th>Action</th><th>Actor</th><th>Detail</th></tr></thead><tbody>
      ${rows.map((row) => `<tr><td>${esc(row.created_at.toISOString())}</td><td>${esc(row.action)}</td><td>${esc(row.actor_email ?? "")}</td><td><code>${esc(JSON.stringify(row.detail))}</code></td></tr>`).join("") || `<tr><td colspan="4">No activity.</td></tr>`}
    </tbody></table></div>`;
}

export function membersView(members: { email: string; name: string; role: string }[], csrf: string, canEdit: boolean, error: string | null): string {
  return `<h1>Members</h1>
    ${error ? `<p class="banner">${esc(error)}</p>` : ""}
    <div class="table-wrap"><table><thead><tr><th>Name</th><th>Email</th><th>Role</th></tr></thead><tbody>
      ${members.map((member) => `<tr><td>${esc(member.name)}</td><td>${esc(member.email)}</td><td>${esc(member.role)}</td></tr>`).join("")}
    </tbody></table></div>
    ${canEdit ? `<form class="stack" method="post" action="/members">${hidden(csrf)}
      <p>Add a person who already has a Northline account. This form does not send email.</p>
      <label>Email <input type="email" name="email" required></label>
      <label>Role <select name="role">${["owner", "admin", "member", "viewer"].map((role) => `<option>${role}</option>`).join("")}</select></label>
      <button type="submit">Update membership</button>
    </form>` : `<p>Only an owner can change memberships.</p>`}`;
}

export function integrationsView(search: ProviderSnapshot, analytics: ProviderSnapshot): string {
  const card = (item: ProviderSnapshot) => `<article class="card">
      <p class="pill">${esc(item.label)}</p>
      <h2>${esc(item.provider)}</h2>
      <p class="disclaimer">${esc(item.disclaimer)}</p>
      <p>Mode: ${esc(item.mode)}. Credentials present: ${item.configured ? "yes" : "no"}.</p>
      ${item.error ? `<p>Error code: ${esc(item.error)}</p>` : ""}
      <pre>${esc(JSON.stringify(item.data, null, 2))}</pre>
    </article>`;
  return `<h1>Integrations</h1>
    <p>Adapters run on the server. When credentials are absent, the fixture adapter is what you are looking at. It is labeled because it is not a connected account and it does not invent metrics.</p>
    <div class="grid">${card(search)}${card(analytics)}</div>`;
}

export function privacyView(contact: string | null): string {
  return `<h1>Privacy</h1>
    <p>Northline stores account names, email addresses, password hashes, project settings, and the crawl fields shown in the page inspector. Crawl records can include titles and URLs from the sites you were authorized to fetch. Those strings can contain personal data if the site published them.</p>
    <p>The application does not load a third-party analytics tag. Activity names such as tool_complete and self_serve_cta_click are written to this organization's activity log. They are not sent to Google Analytics by this build.</p>
    <p>Password hashes use scrypt. Session cookies are HTTP-only. Verification tokens are shown to project admins and are not included in CSV exports.</p>
    <p>Retention follows the project. Deleting the database, or a future project-deletion control, removes the rows. This build does not offer in-app project deletion.</p>
    <p>Privacy contact: ${contact ? esc(contact) : "None is configured. Set PRIVACY_CONTACT before production use."}</p>`;
}

export function messageView(title: string, text: string): string {
  return `<h1>${esc(title)}</h1><p>${esc(text)}</p>`;
}
