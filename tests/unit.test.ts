import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { classifyAddress } from "../src/net/blocklist.js";
import { safeFetch, screenDestination } from "../src/net/safe-fetch.js";
import { parseRobots, robotsAllows } from "../src/net/robots.js";
import { normalizeUrl } from "../src/url/normalize.js";
import { buildIssues } from "../src/issues/engine.js";
import { compareRuns } from "../src/issues/compare.js";
import { heuristicScore } from "../src/issues/score.js";
import { nextRunAt, validateCron } from "../src/schedule/cron.js";
import { csvCell } from "../src/web/csv.js";
import { defaultSettings } from "../src/settings.js";

const settings = defaultSettings();

test("address classification blocks private, loopback, link-local, and metadata ranges", () => {
  for (const ip of ["127.0.0.1", "10.1.2.3", "192.168.0.4", "172.16.4.1", "169.254.169.254", "0.0.0.0", "100.64.1.1", "100.100.100.200", "224.0.0.1", "203.0.113.9", "::1", "fd00::1", "fe80::1", "::ffff:127.0.0.1"]) {
    assert.equal(classifyAddress(ip).blocked, true, ip);
  }
  assert.equal(classifyAddress("1.1.1.1").blocked, false);
});

test("URL policy rejects non-http schemes, credentials, and disallowed ports", async () => {
  assert.equal((await screenDestination("ftp://example.com/", false)).ok, false);
  assert.equal((await screenDestination("http://user:pass@example.com/a", false)).ok, false);
  assert.equal((await screenDestination("http://example.com:22/", false)).ok, false);
  assert.equal((await screenDestination("http://2130706433/", false)).ok, false);
  assert.equal((await screenDestination("http://localhost/", true)).ok, false);
});

test("a public-looking hostname that resolves to loopback is blocked before connect", async () => {
  let lookups = 0;
  const result = await safeFetch("http://public.example/secret", {
    userAgent: settings.userAgent,
    timeoutMs: 1000,
    maxBytes: 1000,
    allowLoopback: false,
    resolve: async () => {
      lookups += 1;
      return [{ address: "127.0.0.1", family: 4 }];
    },
  });
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.blocked, true);
    assert.match(result.error, /blocked_address/);
  }
  assert.equal(lookups, 1);
});

test("connection uses the screened address rather than a second DNS lookup", async () => {
  let host = "";
  const server = createServer((req, res) => {
    host = String(req.headers.host);
    res.end("ok");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const port = (server.address() as { port: number }).port;
  const result = await safeFetch(`http://pinned.invalid:${port}/`, {
    userAgent: settings.userAgent,
    timeoutMs: 1000,
    maxBytes: 1000,
    allowLoopback: true,
    resolve: async () => [{ address: "127.0.0.1", family: 4 }],
  });
  server.close();
  assert.equal(result.ok, true);
  assert.equal(host, `pinned.invalid:${port}`);
});

test("query handling preserves parameters unless a mode says otherwise", () => {
  const kept = normalizeUrl("http://Example.com/a?b=1&utm_source=x#frag", undefined, settings);
  assert.equal(kept.href, "http://example.com/a?b=1&utm_source=x");
  const listed = normalizeUrl("http://example.com/a?b=1&utm_source=x", undefined, { ...settings, queryMode: "strip_listed" });
  assert.equal(listed.href, "http://example.com/a?b=1");
  const stripped = normalizeUrl("http://example.com/a?b=1&c=2", undefined, { ...settings, queryMode: "strip_all" });
  assert.equal(stripped.href, "http://example.com/a");
  assert.notEqual(normalizeUrl("http://example.com/a?id=1", undefined, settings).key, normalizeUrl("http://example.com/a?id=2", undefined, settings).key);
});

test("robots parser uses the product token and lets the longer allow win", () => {
  const file = parseRobots("User-agent: *\nDisallow: /\n\nUser-agent: NorthlineAudit\nDisallow: /blocked\nAllow: /blocked/public\nCrawl-delay: 1\n");
  assert.equal(robotsAllows(file, settings.userAgent, "/blocked").allowed, false);
  assert.equal(robotsAllows(file, settings.userAgent, "/blocked/public").allowed, true);
  assert.equal(robotsAllows(file, settings.userAgent, "/open").allowed, true);
  assert.equal(robotsAllows(file, "SomeOtherBot/1.0", "/open").allowed, false);
});

test("issue rules keep canonicals distinct and ignore empty alt text", () => {
  const issues = buildIssues({
    seedUrlKey: "http://example.com/",
    inventory: [],
    pages: [
      page("http://example.com/a", { title: "Same", canonicalUrl: "http://example.com/b" }),
      page("http://example.com/b", { title: "Same", statusCode: 200 }),
      page("http://example.com/c", { title: "Alone", canonicalUrl: "http://example.com/missing" }),
      page("http://example.com/d", { title: "Blocked", canonicalUrl: "http://example.com/d", metaRobots: "noindex" }),
    ],
    links: [{ fromUrl: "http://example.com/a", toUrl: "http://example.com/missing", toUrlKey: "http://example.com/missing", kind: "internal", anchorText: "gone" }],
    images: [
      { pageUrl: "http://example.com/a", pageUrlKey: "http://example.com/a", src: "/ok.png", resolvedUrl: null, altAttributePresent: true, altText: "Ok", emptyAlt: false },
      { pageUrl: "http://example.com/a", pageUrlKey: "http://example.com/a", src: "/blank.png", resolvedUrl: null, altAttributePresent: true, altText: "", emptyAlt: true },
      { pageUrl: "http://example.com/a", pageUrlKey: "http://example.com/a", src: "/no.png", resolvedUrl: null, altAttributePresent: false, altText: null, emptyAlt: false },
    ],
  });
  const rules = issues.map((issue) => issue.ruleId).sort();
  assert.deepEqual(rules, ["canonical_index_conflict", "canonical_target_failed", "duplicate_title", "image_missing_alt"].sort());
  assert.equal(issues.some((issue) => issue.ruleId === "orphan_candidate"), false);
  const withInventory = buildIssues({
    seedUrlKey: "http://example.com/",
    inventory: [{ url: "http://example.com/lonely", urlKey: "http://example.com/lonely" }],
    pages: [page("http://example.com/", { title: "Home" })],
    links: [],
    images: [],
  });
  assert.equal(withInventory.some((issue) => issue.ruleId === "orphan_candidate"), true);
});

test("comparisons warn when limits or completeness differ", () => {
  const left = run("a", [comparePage("http://example.com/old", "One")]);
  const right = { ...run("b", [comparePage("http://example.com/new", "Two"), comparePage("http://example.com/old", "One changed")]), maxPages: 10, incomplete: true, status: "completed_limited" };
  right.pages[1]!.title = "Changed";
  const result = compareRuns(left, right);
  assert.equal(result.added.length, 1);
  assert.equal(result.removed.length, 0);
  assert.equal(result.changed.length, 1);
  assert.ok(result.warnings.some((warning) => warning.includes("Page limits")));
  assert.ok(result.warnings.some((warning) => warning.includes("incomplete")));
});

test("heuristic score is labeled and capped", () => {
  const score = heuristicScore({ critical: 10, high: 0, medium: 0, low: 0 });
  assert.equal(score.score, 60);
  assert.match(score.disclaimer, /not a search engine ranking/i);
});

test("schedule expressions stay inside the documented subset", () => {
  assert.equal(validateCron("15 6 * * *"), null);
  assert.ok(validateCron("nope"));
  const next = nextRunAt("15 6 * * *", new Date("2026-01-01T06:15:00Z"));
  assert.equal(next.toISOString(), "2026-01-02T06:15:00.000Z");
});

test("csv cells neutralize formula prefixes", () => {
  assert.equal(csvCell("=1+1"), "'=1+1");
  assert.equal(csvCell("safe"), "safe");
});

test("the web process source does not import the crawl executor", async () => {
  const root = path.join(process.cwd(), "src/web");
  const files = await walk(root);
  for (const file of files) {
    const text = await readFile(file, "utf8");
    assert.equal(/executeCrawl|crawl\/execute/.test(text), false, file);
  }
});

async function walk(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...(await walk(full)));
    else if (entry.name.endsWith(".ts")) files.push(full);
  }
  return files;
}

function page(url: string, extra: Partial<Parameters<typeof buildIssues>[0]["pages"][number]> = {}) {
  return {
    urlKey: url,
    requestedUrl: url,
    finalUrl: url,
    statusCode: 200,
    redirectChain: [],
    title: "Title",
    metaDescription: "Description",
    canonicalUrl: null,
    metaRobots: null,
    xRobotsTag: null,
    fetchError: null,
    skipReason: null,
    parsed: true,
    ...extra,
  };
}

function comparePage(url: string, title: string) {
  return {
    urlKey: url,
    requestedUrl: url,
    finalUrl: url,
    statusCode: 200,
    title,
    metaDescription: null,
    canonicalUrl: null,
    metaRobots: null,
    xRobotsTag: null,
    fetchError: null,
    skipReason: null,
    bodySha256: "abc",
  };
}

function run(id: string, pages: ReturnType<typeof comparePage>[]) {
  return {
    id,
    status: "completed",
    incomplete: false,
    incompleteReason: null,
    scopeFingerprint: "same",
    robotsStatus: "enforced",
    maxPages: 25,
    maxDepth: 3,
    timeoutMs: 10000,
    pages,
  };
}
