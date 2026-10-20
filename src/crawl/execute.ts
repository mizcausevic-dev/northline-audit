import { logger } from "../log.js";
import { loopbackCrawlsAllowed } from "../env.js";
import { MIN_DELAY_MS_PUBLIC } from "../settings.js";
import { htmlBase, parseHtml } from "./parse-html.js";
import { buildIssues } from "../issues/engine.js";
import {
  addActivity,
  addEvent,
  claimFrontier,
  claimRun,
  enqueueFrontier,
  finishRun,
  getRun,
  listImages,
  listInventory,
  listLinks,
  listPages,
  markFrontier,
  noteFrontierDone,
  processedCount,
  queuedCount,
  refreshRunCounts,
  replaceIssues,
  resetInFlight,
  setRobotsMeta,
  upsertPage,
  type FrontierItem,
  type PageWrite,
} from "../db/repo.js";
import { classifyRobotsResponse, parseRobots, ROBOTS_CRAWL_DELAY_CAP_MS, robotsAllows } from "../net/robots.js";
import { safeFetch, type SafeFailure, type SafeResponse } from "../net/safe-fetch.js";
import { isLoopbackAddress } from "../net/blocklist.js";
import { normalizeUrl, pathExcluded, sameOrigin, sha256 } from "../url/normalize.js";
import { isIP } from "node:net";

export interface CrawlHooks {
  throwAfterPersistedPages?: number;
  signal?: AbortSignal;
  onProgress?: () => Promise<void>;
}

class OriginPacer {
  private nextAt = 0;
  constructor(private delayMs: number) {}
  async wait(): Promise<void> {
    const now = Date.now();
    const start = Math.max(now, this.nextAt);
    this.nextAt = start + this.delayMs;
    const wait = start - now;
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
  }
}

function emptyPage(base: Omit<PageWrite, "links" | "images">): PageWrite {
  return { ...base, links: [], images: [] };
}

async function fetchWithRetry(
  url: string,
  options: { userAgent: string; timeoutMs: number; maxBytes: number; allowLoopback: boolean },
): Promise<SafeResponse | SafeFailure> {
  let last: SafeFailure | null = null;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const result = await safeFetch(url, options);
    if (!result.ok) {
      last = result;
      if (!result.retryable || result.blocked || attempt === 2) return result;
      await new Promise((resolve) => setTimeout(resolve, 100 * (attempt + 1)));
      continue;
    }
    if ((result.status === 429 || result.status === 503) && attempt < 2) {
      await new Promise((resolve) => setTimeout(resolve, 100 * (attempt + 1)));
      continue;
    }
    return result;
  }
  return last ?? { ok: false, url, error: "network_error", blocked: false, retryable: false };
}

export async function executeCrawl(crawlRunId: string, hooks: CrawlHooks = {}): Promise<void> {
  const claimed = await claimRun(crawlRunId);
  if (!claimed) {
    logger.info({ crawlRunId }, "crawl not claimable");
    return;
  }
  const organizationId = claimed.organization_id;
  const projectId = claimed.project_id;
  const config = claimed.config;
  const settings = config.settings;
  const allowLoopback = loopbackCrawlsAllowed();
  let persistedFetches = 0;

  try {
    await resetInFlight(crawlRunId, organizationId);
    await addEvent(organizationId, crawlRunId, "info", "Crawl worker claimed the run.", {
      attempt: claimed.attempts,
      mode: settings.mode,
    });
    if (await stopRequested(crawlRunId, organizationId, hooks.signal)) {
      await finishRun({
        organizationId,
        runId: crawlRunId,
        status: "cancelled",
        incomplete: true,
        incompleteReason: "cancelled_by_user",
        error: null,
      });
      await addActivity({
        organizationId,
        projectId,
        action: "crawl.finished",
        detail: { runId: crawlRunId, status: "cancelled" },
      });
      return;
    }

    const host = new URL(config.origin).hostname;
    const loopbackTarget = isIP(host) !== 0 && isLoopbackAddress(host);
    let delayMs = loopbackTarget ? settings.perOriginDelayMs : Math.max(settings.perOriginDelayMs, MIN_DELAY_MS_PUBLIC);
    const robots = await loadRobots(config.origin, settings, allowLoopback);
    await setRobotsMeta(organizationId, crawlRunId, robots.status, robots.warning);
    await addEvent(organizationId, crawlRunId, robots.warning ? "warn" : "info", "Robots.txt policy applied.", {
      status: robots.status,
      warning: robots.warning,
    });
    if (robots.stop) {
      await finishRun({
        organizationId,
        runId: crawlRunId,
        status: "failed",
        incomplete: true,
        incompleteReason: robots.status,
        error: robots.warning,
        robotsStatus: robots.status,
        robotsWarning: robots.warning,
      });
      await addActivity({
        organizationId,
        projectId,
        action: "crawl.finished",
        detail: { runId: crawlRunId, status: "failed", reason: robots.status },
      });
      return;
    }
    if (robots.crawlDelayMs > delayMs) delayMs = robots.crawlDelayMs;
    const pacer = new OriginPacer(delayMs);

    let stoppedForLimit = false;
    while (true) {
      if (await stopRequested(crawlRunId, organizationId, hooks.signal)) break;
      const processed = await processedCount(crawlRunId);
      const waiting = await queuedCount(crawlRunId);
      if (processed >= settings.maxPages && waiting > 0) {
        stoppedForLimit = true;
        break;
      }
      const room = settings.maxPages - processed;
      if (room <= 0) {
        stoppedForLimit = waiting > 0;
        break;
      }
      const batch = await claimFrontier(crawlRunId, organizationId, Math.min(settings.concurrency, room));
      if (batch.length === 0) break;
      let index = 0;
      const workers = Array.from({ length: Math.min(settings.concurrency, batch.length) }, async () => {
        while (index < batch.length) {
          const item = batch[index];
          index += 1;
          if (!item) return;
          if (await stopRequested(crawlRunId, organizationId, hooks.signal)) {
            await markFrontier(crawlRunId, organizationId, item.url_key, "queued");
            return;
          }
          const fetched = await processFrontierItem({
            item,
            crawlRunId,
            organizationId,
            projectId,
            origin: config.origin,
            settings,
            allowLoopback,
            pacer,
            robots,
          });
          if (fetched) {
            persistedFetches += 1;
            if (hooks.throwAfterPersistedPages && persistedFetches >= hooks.throwAfterPersistedPages) {
              throw new Error("injected_failure");
            }
          }
          await refreshRunCounts(crawlRunId, organizationId);
          if (hooks.onProgress) await hooks.onProgress();
        }
      });
      await Promise.all(workers);
    }

    const latest = await getRun(organizationId, crawlRunId);
    const cancel = latest?.status === "cancel_requested" || latest?.status === "cancelled" || hooks.signal?.aborted;
    const waiting = await queuedCount(crawlRunId);
    const incomplete = Boolean(cancel || stoppedForLimit || waiting > 0 || robots.warning);
    const status = cancel ? "cancelled" : stoppedForLimit || waiting > 0 ? "completed_limited" : "completed";
    const reason = cancel
      ? "cancelled_by_user"
      : stoppedForLimit || waiting > 0
        ? "page_limit"
        : robots.warning
          ? "robots_unverified"
          : null;
    await persistIssues(organizationId, projectId, crawlRunId, config.seedUrl);
    await finishRun({
      organizationId,
      runId: crawlRunId,
      status,
      incomplete: status !== "completed" || Boolean(robots.warning),
      incompleteReason: reason,
      error: null,
      robotsStatus: robots.status,
      robotsWarning: robots.warning,
    });
    await addEvent(organizationId, crawlRunId, "info", "Crawl reached a terminal state.", { status, incomplete, reason });
    await addActivity({
      organizationId,
      projectId,
      action: "crawl.finished",
      detail: { runId: crawlRunId, status, incomplete: status !== "completed" || Boolean(robots.warning) },
    });
    logger.info({ crawlRunId, status }, "crawl finished");
    void incomplete;
  } catch (error) {
    const message = error instanceof Error ? error.message : "worker_error";
    logger.error({ crawlRunId, err: message }, "crawl failed");
    await addEvent(organizationId, crawlRunId, "error", "Crawl failed. Partial pages were kept.", { error: message });
    await finishRun({
      organizationId,
      runId: crawlRunId,
      status: "failed",
      incomplete: true,
      incompleteReason: "worker_error",
      error: message,
    }).catch(() => undefined);
    throw error;
  }
}

async function stopRequested(runId: string, organizationId: string, signal?: AbortSignal): Promise<boolean> {
  if (signal?.aborted) return true;
  const run = await getRun(organizationId, runId);
  return !run || run.status === "cancel_requested" || run.status === "cancelled";
}

async function loadRobots(
  origin: string,
  settings: { userAgent: string; timeoutMs: number; maxResponseBytes: number; robotsFailurePolicy: "abort" | "crawl_with_warning"; maxRedirects: number },
  allowLoopback: boolean,
): Promise<{ status: string; warning: string | null; stop: boolean; rules: ReturnType<typeof parseRobots> | null; crawlDelayMs: number }> {
  const robotsUrl = new URL("/robots.txt", origin).href;
  let current = robotsUrl;
  let response: SafeResponse | SafeFailure | null = null;
  for (let hop = 0; hop <= 2; hop += 1) {
    response = await safeFetch(current, {
      userAgent: settings.userAgent,
      timeoutMs: settings.timeoutMs,
      maxBytes: Math.min(settings.maxResponseBytes, 500_000),
      allowLoopback,
    });
    if (!response.ok) break;
    if (response.status >= 300 && response.status < 400 && response.headers.location && hop < 2) {
      let next: URL;
      try {
        next = new URL(response.headers.location, current);
      } catch {
        response = { ok: false, url: current, error: "invalid_robots_redirect", blocked: false, retryable: false };
        break;
      }
      if (next.origin !== new URL(origin).origin) {
        response = { ok: false, url: current, error: "robots_redirected_off_origin", blocked: false, retryable: false };
        break;
      }
      current = next.href;
      continue;
    }
    break;
  }
  if (!response) return { status: "unavailable", warning: "robots.txt was not requested", stop: true, rules: null, crawlDelayMs: 0 };
  if (!response.ok) {
    const failure = classifyRobotsResponse(null, response.error);
    const stop = settings.robotsFailurePolicy === "abort";
    return {
      status: failure.kind,
      warning: stop ? response.error : `robots.txt unavailable (${response.error}); crawl continued with a warning`,
      stop,
      rules: null,
      crawlDelayMs: 0,
    };
  }
  const classified = classifyRobotsResponse(response.status, null);
  if (classified.kind === "absent") return { status: "absent", warning: null, stop: false, rules: null, crawlDelayMs: 0 };
  if (classified.kind === "forbidden") {
    return { status: "forbidden", warning: "robots.txt returned 401 or 403. The crawl was not started.", stop: true, rules: null, crawlDelayMs: 0 };
  }
  if (classified.kind === "unavailable") {
    const stop = settings.robotsFailurePolicy === "abort";
    return {
      status: "unavailable",
      warning: stop ? classified.detail : `${classified.detail}; crawl continued with a warning`,
      stop,
      rules: null,
      crawlDelayMs: 0,
    };
  }
  const rules = parseRobots(response.body.toString("utf8"));
  const decision = robotsAllows(rules, settings.userAgent, "/");
  let crawlDelayMs = 0;
  let warning: string | null = null;
  if (decision.crawlDelaySec != null) {
    const requested = Math.round(decision.crawlDelaySec * 1000);
    crawlDelayMs = Math.min(requested, ROBOTS_CRAWL_DELAY_CAP_MS);
    if (requested > ROBOTS_CRAWL_DELAY_CAP_MS) warning = "robots.txt crawl-delay was capped at 10 seconds";
  }
  return { status: "enforced", warning, stop: false, rules, crawlDelayMs };
}

async function processFrontierItem(input: {
  item: FrontierItem;
  crawlRunId: string;
  organizationId: string;
  projectId: string;
  origin: string;
  settings: import("../settings.js").CrawlSettings;
  allowLoopback: boolean;
  pacer: OriginPacer;
  robots: { rules: ReturnType<typeof parseRobots> | null };
}): Promise<boolean> {
  const { item, settings } = input;
  let normalized: ReturnType<typeof normalizeUrl>;
  try {
    normalized = normalizeUrl(item.requested_url, undefined, settings);
  } catch {
    await upsertPage(emptyPage(baseRecord(input, item.url_key, item.requested_url, {
      fetchError: "invalid_url",
      skipReason: null,
    })));
    await markFrontier(input.crawlRunId, input.organizationId, item.url_key, "done");
    return false;
  }
  if (normalized.origin !== input.origin) {
    await upsertPage(emptyPage(baseRecord(input, normalized.key, normalized.href, { skipReason: "out_of_scope", fetchError: null })));
    await markFrontier(input.crawlRunId, input.organizationId, item.url_key, "skipped");
    return false;
  }
  if (item.depth > settings.maxDepth && item.discovered_from?.startsWith("canonical:") !== true) {
    await upsertPage(emptyPage(baseRecord(input, normalized.key, normalized.href, { skipReason: "depth_limit", fetchError: null })));
    await markFrontier(input.crawlRunId, input.organizationId, item.url_key, "skipped");
    return false;
  }
  if (pathExcluded(normalized.pathname, settings.exclusions)) {
    await upsertPage(emptyPage(baseRecord(input, normalized.key, normalized.href, { skipReason: "excluded", fetchError: null })));
    await markFrontier(input.crawlRunId, input.organizationId, item.url_key, "skipped");
    return false;
  }
  if (input.robots.rules) {
    const decision = robotsAllows(input.robots.rules, settings.userAgent, normalized.pathname);
    if (!decision.allowed) {
      await upsertPage(emptyPage(baseRecord(input, normalized.key, normalized.href, { skipReason: "robots_disallow", fetchError: null })));
      await markFrontier(input.crawlRunId, input.organizationId, item.url_key, "skipped");
      await addEvent(input.organizationId, input.crawlRunId, "info", "Skipped a URL disallowed by robots.txt.", { url: normalized.href });
      return false;
    }
  }

  const chain: { url: string; status: number | null; note?: string; response?: SafeResponse }[] = [];
  const seen = new Set<string>();
  let current = normalized.href;
  let hops = 0;
  while (true) {
    let currentKey: string;
    try {
      currentKey = normalizeUrl(current, undefined, settings).key;
    } catch {
      chain.push({ url: current, status: null, note: "invalid_url" });
      await saveSource(input, chain, "invalid_url");
      return false;
    }
    if (seen.has(currentKey)) {
      chain.push({ url: current, status: null, note: "loop" });
      await saveSource(input, chain, "redirect_loop");
      return true;
    }
    seen.add(currentKey);
    if (!sameOrigin(current, input.origin)) {
      chain.push({ url: current, status: null, note: "out_of_scope" });
      await saveSource(input, chain, null, "redirect_out_of_scope");
      return true;
    }
    await input.pacer.wait();
    const started = Date.now();
    const response = await fetchWithRetry(current, {
      userAgent: settings.userAgent,
      timeoutMs: settings.timeoutMs,
      maxBytes: settings.maxResponseBytes,
      allowLoopback: input.allowLoopback,
    });
    if (!response.ok) {
      chain.push({ url: current, status: null, note: response.error });
      await saveSource(input, chain, response.error, null, Date.now() - started);
      return true;
    }
    chain.push({ url: response.url, status: response.status, response });
    if (response.status >= 300 && response.status < 400 && response.headers.location) {
      hops += 1;
      if (hops > settings.maxRedirects) {
        await saveSource(input, chain, "redirect_limit", null, Date.now() - started);
        return true;
      }
      try {
        current = normalizeUrl(response.headers.location, response.url, settings).href;
      } catch {
        await saveSource(input, chain, "invalid_redirect", null, Date.now() - started);
        return true;
      }
      continue;
    }
    break;
  }

  const last = chain[chain.length - 1];
  const redirected = chain.filter((hop) => hop.status != null && hop.status >= 300 && hop.status < 400).length > 0;
  if (!last?.response || redirected) {
    await saveSource(input, chain, null);
    if (last?.response && last.response.status >= 200 && last.response.status < 300 && sameOrigin(last.response.url, input.origin)) {
      const finalKey = normalizeUrl(last.response.url, undefined, settings).key;
      await saveDocument(input, finalKey, last.response.url, last.response, item.depth, `redirect:${item.requested_url}`, [{ url: last.response.url, status: last.response.status }]);
      await noteFrontierDone(input.crawlRunId, input.organizationId, finalKey, last.response.url, item.depth, `redirect:${item.requested_url}`);
    }
    return true;
  }
  await saveDocument(input, item.url_key, normalized.href, last.response, item.depth, item.discovered_from, chain.map(publicHop));
  await markFrontier(input.crawlRunId, input.organizationId, item.url_key, "done");
  return true;
}

function publicHop(hop: { url: string; status: number | null; note?: string }) {
  return { url: hop.url, status: hop.status, note: hop.note };
}

function baseRecord(
  input: { crawlRunId: string; organizationId: string; projectId: string; item: FrontierItem },
  urlKey: string,
  requestedUrl: string,
  extra: { fetchError: string | null; skipReason: string | null },
): Omit<PageWrite, "links" | "images"> {
  return {
    crawlRunId: input.crawlRunId,
    organizationId: input.organizationId,
    projectId: input.projectId,
    urlKey,
    requestedUrl,
    finalUrl: null,
    statusCode: null,
    redirectChain: [],
    fetchMs: null,
    responseHeaders: {},
    title: null,
    metaDescription: null,
    headings: [],
    canonicalUrl: null,
    metaRobots: null,
    xRobotsTag: null,
    contentType: null,
    fetchError: extra.fetchError,
    skipReason: extra.skipReason,
    extractionLimitations: extra.skipReason ? [`skipped:${extra.skipReason}`] : [],
    parsed: false,
    depth: input.item.depth,
    discoveredFrom: input.item.discovered_from,
    bodySha256: null,
  };
}

async function saveSource(
  input: {
    item: FrontierItem;
    crawlRunId: string;
    organizationId: string;
    projectId: string;
    settings: import("../settings.js").CrawlSettings;
    origin: string;
  },
  chain: { url: string; status: number | null; note?: string; response?: SafeResponse }[],
  fetchError: string | null,
  skipReason: string | null = null,
  fetchMs: number | null = null,
): Promise<void> {
  const first = chain.find((hop) => hop.response);
  const last = chain[chain.length - 1];
  await upsertPage(emptyPage({
    crawlRunId: input.crawlRunId,
    organizationId: input.organizationId,
    projectId: input.projectId,
    urlKey: input.item.url_key,
    requestedUrl: input.item.requested_url,
    finalUrl: last?.url ?? null,
    statusCode: first?.status ?? null,
    redirectChain: chain.map(publicHop),
    fetchMs,
    responseHeaders: first?.response?.headers ?? {},
    title: null,
    metaDescription: null,
    headings: [],
    canonicalUrl: null,
    metaRobots: null,
    xRobotsTag: null,
    contentType: first?.response?.headers["content-type"] ?? null,
    fetchError,
    skipReason,
    extractionLimitations: ["redirect_source_not_parsed_as_its_own_document"],
    parsed: false,
    depth: input.item.depth,
    discoveredFrom: input.item.discovered_from,
    bodySha256: null,
  }));
  await markFrontier(input.crawlRunId, input.organizationId, input.item.url_key, "done");
}

async function saveDocument(
  input: {
    crawlRunId: string;
    organizationId: string;
    projectId: string;
    origin: string;
    settings: import("../settings.js").CrawlSettings;
    item: FrontierItem;
  },
  urlKey: string,
  requestedUrl: string,
  response: SafeResponse,
  depth: number,
  discoveredFrom: string | null,
  chain: { url: string; status: number | null; note?: string }[],
): Promise<void> {
  const contentType = response.headers["content-type"] ?? null;
  const html = isHtml(contentType);
  const success = response.status >= 200 && response.status < 300;
  const limitations: string[] = [];
  if (!contentType) limitations.push("missing_content_type_not_parsed");
  else if (!html) limitations.push("unsupported_content_type");
  if (response.truncated) limitations.push("response_truncated");
  if (!success) limitations.push("not_parsed_non_success_status");
  const canParse = success && html && !response.truncated;
  const parsed = canParse ? parseHtml(response.body.toString("utf8")) : null;
  if (parsed) limitations.push(...parsed.limitations);
  const base = parsed ? htmlBase(response.body.toString("utf8"), response.url) : response.url;
  let canonicalUrl: string | null = null;
  if (parsed?.canonicalHref) {
    try {
      const canonical = normalizeUrl(parsed.canonicalHref, base, input.settings);
      canonicalUrl = canonical.href;
      if (canonical.origin === input.origin && canonical.key !== urlKey) {
        await enqueueFrontier({
          runId: input.crawlRunId,
          organizationId: input.organizationId,
          urlKey: canonical.key,
          requestedUrl: canonical.href,
          depth,
          discoveredFrom: `canonical:${requestedUrl}`,
        });
      }
    } catch {
      limitations.push("canonical_unresolved");
    }
  }
  const links = [];
  let beyondDepth = 0;
  if (parsed) {
    for (const link of parsed.links) {
      let resolved: ReturnType<typeof normalizeUrl>;
      try {
        resolved = normalizeUrl(link.rawHref, base, input.settings);
      } catch {
        continue;
      }
      if (resolved.href.startsWith("http:") || resolved.href.startsWith("https:")) {
        const internal = resolved.origin === input.origin;
        links.push({
          rawHref: link.rawHref,
          toUrl: resolved.href,
          toUrlKey: resolved.key,
          kind: internal ? "internal" as const : "external" as const,
          anchorText: link.anchorText,
          rel: link.rel,
        });
        if (internal && !pathExcluded(resolved.pathname, input.settings.exclusions)) {
          if (depth + 1 > input.settings.maxDepth) beyondDepth += 1;
          else {
            await enqueueFrontier({
              runId: input.crawlRunId,
              organizationId: input.organizationId,
              urlKey: resolved.key,
              requestedUrl: resolved.href,
              depth: depth + 1,
              discoveredFrom: requestedUrl,
            });
          }
        }
      }
    }
  }
  if (beyondDepth > 0) limitations.push("links_beyond_max_depth");
  const images = parsed
    ? parsed.images.map((image) => {
        let resolvedUrl: string | null = null;
        try {
          resolvedUrl = new URL(image.src, base).href;
        } catch {
          resolvedUrl = null;
        }
        return {
          src: image.src,
          resolvedUrl,
          altAttributePresent: image.altAttributePresent,
          altText: image.altText,
          emptyAlt: image.emptyAlt,
        };
      })
    : [];
  await upsertPage({
    crawlRunId: input.crawlRunId,
    organizationId: input.organizationId,
    projectId: input.projectId,
    urlKey,
    requestedUrl,
    finalUrl: response.url,
    statusCode: response.status,
    redirectChain: chain,
    fetchMs: null,
    responseHeaders: response.headers,
    title: parsed?.title ?? null,
    metaDescription: parsed?.metaDescription ?? null,
    headings: parsed?.headings ?? [],
    canonicalUrl,
    metaRobots: parsed?.metaRobots ?? null,
    xRobotsTag: response.headers["x-robots-tag"] ?? null,
    contentType,
    fetchError: null,
    skipReason: null,
    extractionLimitations: limitations,
    parsed: Boolean(parsed),
    depth,
    discoveredFrom,
    bodySha256: sha256(response.body),
    links,
    images,
  });
  if (urlKey === input.item.url_key) {
    await markFrontier(input.crawlRunId, input.organizationId, urlKey, "done");
  }
}

function isHtml(contentType: string | null): boolean {
  if (!contentType) return false;
  const base = contentType.split(";")[0]?.trim().toLowerCase();
  return base === "text/html" || base === "application/xhtml+xml";
}

async function persistIssues(organizationId: string, projectId: string, runId: string, seedUrl: string): Promise<void> {
  const pages = await listPages(organizationId, runId);
  const links = await listLinks(organizationId, runId);
  const images = await listImages(organizationId, runId);
  const inventory = await listInventory(organizationId, projectId);
  const pageKey = new Map(pages.map((page) => [page.id, page.url_key]));
  const issues = buildIssues({
    seedUrlKey: seedUrl,
    pages: pages.map((page) => ({
      urlKey: page.url_key,
      requestedUrl: page.requested_url,
      finalUrl: page.final_url,
      statusCode: page.status_code,
      redirectChain: page.redirect_chain ?? [],
      title: page.title,
      metaDescription: page.meta_description,
      canonicalUrl: page.canonical_url,
      metaRobots: page.meta_robots,
      xRobotsTag: page.x_robots_tag,
      fetchError: page.fetch_error,
      skipReason: page.skip_reason,
      parsed: page.parsed,
    })),
    links: links.map((link) => ({
      fromUrl: link.from_url,
      toUrl: link.to_url,
      toUrlKey: link.to_url_key,
      kind: link.kind,
      anchorText: link.anchor_text,
    })),
    images: images.map((image) => ({
      pageUrl: image.page_url,
      pageUrlKey: pageKey.get(image.page_id) ?? image.page_url,
      src: image.src,
      resolvedUrl: image.resolved_url,
      altAttributePresent: image.alt_attribute_present,
      altText: image.alt_text,
      emptyAlt: image.empty_alt,
    })),
    inventory: inventory.map((row) => ({ url: row.url, urlKey: row.url_key })),
  });
  await replaceIssues(organizationId, projectId, runId, issues);
}
