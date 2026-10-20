import assert from "node:assert/strict";
import test from "node:test";
import { executeCrawl } from "../src/crawl/execute.js";
import { pool } from "../src/db/pool.js";
import {
  getProject,
  getRun,
  insertProject,
  insertRun,
  listIssues,
  listPages,
  replaceInventory,
  requestCancel,
  setVerificationToken,
  updateProjectSettings,
} from "../src/db/repo.js";
import { defaultSettings, scopeFingerprint } from "../src/settings.js";
import { fingerprintHash, normalizeUrl } from "../src/url/normalize.js";
import { startFixture } from "../fixtures/site/server.js";
import { tickSchedules } from "../src/worker/scheduler.js";
import { buildApp } from "../src/web/app.js";
import { closeDb, login, makeUser, recordingQueue, resetDb } from "./helpers.js";

test("a viewer can read a report and cannot export CSV", async () => {
  const owner = await makeUser({ email: "owner-export@harbor.test", name: "Owner", org: "Export Org", slug: "export-org" });
  await makeUser({ email: "viewer-export@harbor.test", name: "Viewer", org: "Export Org", slug: "export-org-unused", role: "viewer", organizationId: owner.organizationId });
  const queue = recordingQueue();
  const app = await buildApp({ queue });
  const viewer = await login(app, "viewer-export@harbor.test");
  const projectId = await insertProject({
    organizationId: owner.organizationId,
    name: "Export",
    seedUrl: "http://127.0.0.1:9/",
    origin: "http://127.0.0.1:9",
    settings: defaultSettings(),
  });
  const runId = await insertRun({
    organizationId: owner.organizationId,
    projectId,
    trigger: "manual",
    config: { seedUrl: "http://127.0.0.1:9/", origin: "http://127.0.0.1:9", settings: defaultSettings() },
    scopeFingerprint: "export-test",
    createdBy: owner.userId,
  });
  const report = await app.inject({ method: "GET", url: `/projects/${projectId}/crawls/${runId}/report`, headers: { cookie: `nl_session=${viewer.session}` } });
  const csv = await app.inject({ method: "GET", url: `/projects/${projectId}/crawls/${runId}/issues.csv`, headers: { cookie: `nl_session=${viewer.session}` } });
  assert.equal(report.statusCode, 200);
  assert.equal(csv.statusCode, 403);
  await app.close();
});

test.after(async () => {
  await closeDb();
});

test.before(async () => {
  await resetDb();
});

test("fixture crawl finds the known issues and does not request out-of-scope hosts", async () => {
  const fixture = await startFixture({ scenario: "issues" });
  try {
    const user = await makeUser({ email: "ada@harbor.test", name: "Ada Ferry", org: "Harbor and Co", slug: "harbor-and-co" });
    const other = await makeUser({ email: "ben@other.test", name: "Ben Other", org: "Other Firm", slug: "other-firm" });
    const queue = recordingQueue();
    const app = await buildApp({ queue });
    const ada = await login(app, user.email);
    const created = await app.inject({
      method: "POST",
      url: "/projects",
      headers: { cookie: `nl_session=${ada.session}`, "content-type": "application/x-www-form-urlencoded" },
      payload: new URLSearchParams({ _csrf: ada.csrf, name: "Fixture", seedUrl: `${fixture.origin}/` }).toString(),
    });
    assert.equal(created.statusCode, 303);
    assert.equal(fixture.hits.length, 0);
    const projectId = created.headers.location?.split("/").pop() ?? "";
    const queued = await app.inject({
      method: "POST",
      url: `/projects/${projectId}/crawls`,
      headers: { cookie: `nl_session=${ada.session}`, "content-type": "application/x-www-form-urlencoded" },
      payload: new URLSearchParams({ _csrf: ada.csrf }).toString(),
    });
    assert.equal(queued.statusCode, 400);
    const project = await getProject(user.organizationId, projectId);
    assert.ok(project);
    await pool.query(
      "UPDATE projects SET authorization_confirmed_at = now(), authorization_confirmed_by = $2, authorization_statement = 'test' WHERE id = $1",
      [projectId, user.userId],
    );
    const queuedOk = await app.inject({
      method: "POST",
      url: `/projects/${projectId}/crawls`,
      headers: { cookie: `nl_session=${ada.session}`, "content-type": "application/x-www-form-urlencoded" },
      payload: new URLSearchParams({ _csrf: ada.csrf }).toString(),
    });
    assert.equal(queuedOk.statusCode, 303);
    assert.equal(fixture.outHits.length, 0);
    assert.equal(fixture.hits.some((hit) => hit.path !== "/robots.txt" && hit.path !== "/.well-known/northline-verify.txt"), false);
    const runId = queuedOk.headers.location?.split("/").pop() ?? "";
    const queuedRun = await getRun(user.organizationId, runId);
    assert.equal(queuedRun?.status, "queued");
    assert.equal(queue.ids[0], runId);

    await executeCrawl(runId);
    const finished = await getRun(user.organizationId, runId);
    assert.equal(finished?.status, "completed");
    assert.equal(fixture.outHits.length, 0);
    assert.equal(fixture.hits.some((hit) => hit.path === "/blocked"), false);
    assert.ok(fixture.hits.every((hit) => hit.userAgent.includes("NorthlineAudit") && hit.cookie === ""));
    const pages = await listPages(user.organizationId, runId);
    const keys = new Set(pages.map((item) => item.url_key));
    assert.equal(keys.size, pages.length);
    assert.ok(keys.has(`${fixture.origin}/chain`));
    assert.ok(keys.has(`${fixture.origin}/about`));
    assert.ok(keys.has(`${fixture.origin}/go`));
    const blocked = pages.find((item) => item.url_key === `${fixture.origin}/blocked`);
    assert.equal(blocked?.skip_reason, "robots_disallow");
    assert.equal(blocked?.status_code, null);
    const issues = await listIssues(user.organizationId, runId);
    const counts = new Map<string, number>();
    for (const issue of issues) counts.set(issue.rule_id, (counts.get(issue.rule_id) ?? 0) + 1);
    assert.equal(counts.get("broken_internal_link"), 1);
    assert.equal(counts.get("redirect_chain"), 1);
    assert.equal(counts.get("redirect_loop"), 1);
    assert.equal(counts.get("duplicate_title"), 1);
    assert.equal(counts.get("missing_title"), 1);
    assert.equal(counts.get("missing_meta_description"), 1);
    assert.equal(counts.get("canonical_target_failed"), 1);
    assert.equal(counts.get("canonical_index_conflict"), 2);
    assert.equal(counts.get("image_missing_alt"), 1);
    assert.equal(counts.get("orphan_candidate") ?? 0, 0);
    assert.equal([...counts.keys()].every((rule) => [
      "broken_internal_link", "redirect_chain", "redirect_loop", "duplicate_title", "missing_title",
      "missing_meta_description", "canonical_target_failed", "canonical_index_conflict", "image_missing_alt",
    ].includes(rule)), true);

    const ben = await login(app, other.email);
    const cross = await app.inject({ method: "GET", url: `/projects/${projectId}`, headers: { cookie: `nl_session=${ben.session}` } });
    assert.equal(cross.statusCode, 404);
    const crossExport = await app.inject({
      method: "GET",
      url: `/projects/${projectId}/crawls/${runId}/issues.csv`,
      headers: { cookie: `nl_session=${ben.session}` },
    });
    assert.equal(crossExport.statusCode, 404);
    const report = await app.inject({
      method: "GET",
      url: `/projects/${projectId}/crawls/${runId}/report`,
      headers: { cookie: `nl_session=${ada.session}` },
    });
    assert.equal(report.statusCode, 200);
    assert.match(report.body, /Heuristic issue load/);
    assert.match(report.body, /not a search engine ranking/i);
    const csv = await app.inject({
      method: "GET",
      url: `/projects/${projectId}/crawls/${runId}/issues.csv`,
      headers: { cookie: `nl_session=${ada.session}` },
    });
    assert.equal(csv.statusCode, 200);
    assert.match(csv.body, /^rule,severity/);
    await app.close();
  } finally {
    await fixture.close();
  }
});

test("cancel keeps a labeled partial result and retry does not duplicate pages", async () => {
  const slow = await startFixture({ scenario: "slow" });
  try {
    const user = await makeUser({ email: "slow@harbor.test", name: "Slow", org: "Slow Org", slug: "slow-org" });
    const runId = await seedRun(user.organizationId, user.userId, slow.origin, { ...defaultSettings(), perOriginDelayMs: 0, concurrency: 1 });
    const running = executeCrawl(runId);
    await waitForPages(runId, 1);
    await requestCancel(user.organizationId, runId);
    await running;
    const cancelled = await getRun(user.organizationId, runId);
    const pages = await listPages(user.organizationId, runId);
    assert.equal(cancelled?.status, "cancelled");
    assert.equal(cancelled?.incomplete, true);
    assert.equal(cancelled?.incomplete_reason, "cancelled_by_user");
    assert.ok(pages.length >= 1);
    assert.ok(pages.length < 9);
  } finally {
    await slow.close();
  }

  const again = await startFixture({ scenario: "compare-a" });
  try {
    const user = await makeUser({ email: "retry@harbor.test", name: "Retry", org: "Retry Org", slug: "retry-org" });
    const runId = await seedRun(user.organizationId, user.userId, again.origin, { ...defaultSettings(), perOriginDelayMs: 0, concurrency: 1 });
    await assert.rejects(() => executeCrawl(runId, { throwAfterPersistedPages: 1 }), /injected_failure/);
    const failed = await getRun(user.organizationId, runId);
    assert.equal(failed?.status, "failed");
    const partial = await listPages(user.organizationId, runId);
    assert.ok(partial.length >= 1);
    await executeCrawl(runId);
    const done = await getRun(user.organizationId, runId);
    const pages = await listPages(user.organizationId, runId);
    assert.equal(done?.status, "completed");
    assert.equal(pages.length, 4);
    assert.equal(new Set(pages.map((item) => item.url_key)).size, 4);
  } finally {
    await again.close();
  }
});

test("two fixture generations show the known URL diff and a weakened diff is labeled", async () => {
  const fixture = await startFixture({ scenario: "compare-a" });
  try {
    const user = await makeUser({ email: "cmp@harbor.test", name: "Cmp", org: "Compare Org", slug: "compare-org" });
    const settings = { ...defaultSettings(), perOriginDelayMs: 0 };
    const leftId = await seedRun(user.organizationId, user.userId, fixture.origin, settings);
    await executeCrawl(leftId);
    fixture.setScenario("compare-b");
    const rightSettings = { ...settings, maxPages: 10 };
    const project = await getRun(user.organizationId, leftId);
    assert.ok(project);
    const rightId = await insertRun({
      organizationId: user.organizationId,
      projectId: project.project_id,
      trigger: "manual",
      config: { seedUrl: `${fixture.origin}/`, origin: fixture.origin, settings: rightSettings },
      scopeFingerprint: fingerprintHash(scopeFingerprint(fixture.origin, rightSettings)),
      createdBy: user.userId,
    });
    await executeCrawl(rightId);
    const leftPages = await listPages(user.organizationId, leftId);
    const rightPages = await listPages(user.organizationId, rightId);
    const { compareRuns } = await import("../src/issues/compare.js");
    const leftRun = await getRun(user.organizationId, leftId);
    const rightRun = await getRun(user.organizationId, rightId);
    assert.ok(leftRun && rightRun);
    const fair = compareRuns(
      { ...snapshot(leftRun, leftPages), scopeFingerprint: leftRun.scope_fingerprint, maxPages: leftRun.config.settings.maxPages },
      { ...snapshot(rightRun, rightPages), scopeFingerprint: "different-scope", maxPages: rightRun.config.settings.maxPages },
    );
    assert.equal(fair.compatible, false);
    assert.ok(fair.warnings.some((warning) => warning.includes("not a like-for-like")));
    assert.ok(fair.warnings.some((warning) => warning.includes("Page limits")));
    assert.ok(fair.added.some((item) => item.url.endsWith("/new-page")));
    assert.ok(fair.removed.some((item) => item.url.endsWith("/retired")));
    assert.ok(fair.changed.some((item) => item.url.endsWith("/about")));
  } finally {
    await fixture.close();
  }
});

test("orphan candidates appear only after an inventory exists, and verification gates higher limits", async () => {
  const fixture = await startFixture({ scenario: "issues", verificationToken: "verify-token" });
  try {
    const user = await makeUser({ email: "gate@harbor.test", name: "Gate", org: "Gate Org", slug: "gate-org" });
    const queue = recordingQueue();
    const app = await buildApp({ queue });
    const session = await login(app, user.email);
    const projectId = await insertProject({
      organizationId: user.organizationId,
      name: "Gate",
      seedUrl: `${fixture.origin}/`,
      origin: fixture.origin,
      settings: defaultSettings(),
    });
    await pool.query("UPDATE projects SET authorization_confirmed_at = now() WHERE id = $1", [projectId]);
    const tooHigh = await app.inject({
      method: "POST",
      url: `/projects/${projectId}/settings`,
      headers: { cookie: `nl_session=${session.session}`, "content-type": "application/x-www-form-urlencoded" },
      payload: settingsBody(session.csrf, { ...defaultSettings(), maxPages: 26 }),
    });
    assert.equal(tooHigh.statusCode, 400);
    await setVerificationToken(user.organizationId, projectId, "verify-token");
    const verified = await app.inject({
      method: "POST",
      url: `/projects/${projectId}/verify`,
      headers: { cookie: `nl_session=${session.session}`, "content-type": "application/x-www-form-urlencoded" },
      payload: new URLSearchParams({ _csrf: session.csrf }).toString(),
    });
    assert.equal(verified.statusCode, 303);
    const project = await getProject(user.organizationId, projectId);
    assert.ok(project?.domain_verified_at);
    await updateProjectSettings(user.organizationId, projectId, { ...defaultSettings(), maxPages: 26, perOriginDelayMs: 0 });
    const runId = await seedRun(user.organizationId, user.userId, fixture.origin, { ...defaultSettings(), maxPages: 26, perOriginDelayMs: 0 }, projectId);
    await replaceInventory(user.organizationId, projectId, [
      { url: `${fixture.origin}/unlinked-inventory`, urlKey: `${fixture.origin}/unlinked-inventory` },
    ]);
    await executeCrawl(runId);
    const issues = await listIssues(user.organizationId, runId);
    assert.equal(issues.filter((issue) => issue.rule_id === "orphan_candidate").length, 1);
    const skipped = await tickSchedules({ async publish() { throw new Error("should not publish"); } });
    assert.equal(skipped, 0);
    await app.close();
  } finally {
    await fixture.close();
  }
});

async function seedRun(organizationId: string, userId: string, origin: string, settings: ReturnType<typeof defaultSettings>, projectId?: string) {
  const id = projectId ?? await insertProject({
    organizationId,
    name: "Seeded",
    seedUrl: `${origin}/`,
    origin,
    settings,
  });
  const seed = normalizeUrl(`${origin}/`, undefined, settings).href;
  return insertRun({
    organizationId,
    projectId: id,
    trigger: "manual",
    config: { seedUrl: seed, origin, settings },
    scopeFingerprint: fingerprintHash(scopeFingerprint(origin, settings)),
    createdBy: userId,
  });
}

async function waitForPages(runId: string, minimum: number) {
  for (let i = 0; i < 50; i += 1) {
    const result = await pool.query("SELECT count(*)::int AS count FROM pages WHERE crawl_run_id = $1", [runId]);
    if ((result.rows[0]?.count ?? 0) >= minimum) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error("timed out waiting for pages");
}

function settingsBody(csrf: string, settings: ReturnType<typeof defaultSettings>): string {
  return new URLSearchParams({
    _csrf: csrf,
    maxPages: String(settings.maxPages),
    maxDepth: String(settings.maxDepth),
    concurrency: String(settings.concurrency),
    perOriginDelayMs: String(settings.perOriginDelayMs),
    timeoutMs: String(settings.timeoutMs),
    maxResponseBytes: String(settings.maxResponseBytes),
    maxRedirects: String(settings.maxRedirects),
    userAgent: settings.userAgent,
    queryMode: settings.queryMode,
    stripParams: settings.stripParams.join(", "),
    exclusions: settings.exclusions.join("\n"),
    robotsFailurePolicy: settings.robotsFailurePolicy,
  }).toString();
}

function snapshot(run: NonNullable<Awaited<ReturnType<typeof getRun>>>, pages: Awaited<ReturnType<typeof listPages>>) {
  return {
    id: run.id,
    status: run.status,
    incomplete: run.incomplete,
    incompleteReason: run.incomplete_reason,
    scopeFingerprint: run.scope_fingerprint,
    robotsStatus: run.robots_status,
    maxPages: run.config.settings.maxPages,
    maxDepth: run.config.settings.maxDepth,
    timeoutMs: run.config.settings.timeoutMs,
    pages: pages.map(asCompare),
  };
}

function asCompare(item: Awaited<ReturnType<typeof listPages>>[number]) {
  return {
    urlKey: item.url_key,
    requestedUrl: item.requested_url,
    finalUrl: item.final_url,
    statusCode: item.status_code,
    title: item.title,
    metaDescription: item.meta_description,
    canonicalUrl: item.canonical_url,
    metaRobots: item.meta_robots,
    xRobotsTag: item.x_robots_tag,
    fetchError: item.fetch_error,
    skipReason: item.skip_reason,
    bodySha256: item.body_sha256,
  };
}
