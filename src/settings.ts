export const LOW_PAGE_LIMIT = 25;
export const LOW_DEPTH_LIMIT = 3;
export const LOW_CONCURRENCY_LIMIT = 2;
export const ABSOLUTE_MAX_PAGES = 2000;
export const ABSOLUTE_MAX_DEPTH = 8;
export const ABSOLUTE_MAX_CONCURRENCY = 4;
export const MIN_DELAY_MS_PUBLIC = 100;
export const DEFAULT_USER_AGENT =
  "NorthlineAudit/0.1 (+https://github.com/mizcausevic-dev/northline-audit; authorized consultant crawl)";

export const DEFAULT_STRIP_PARAMS = [
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "utm_term",
  "utm_content",
  "utm_id",
  "gclid",
  "fbclid",
  "mc_cid",
  "mc_eid",
];

export const AUTHORIZATION_STATEMENT =
  "I confirm I am authorized by the site operator to crawl this origin for this audit. I understand the crawl sends requests with the configured user agent, stays inside the limits on this page, and applies the robots.txt policy shown here.";

export type QueryMode = "preserve" | "strip_listed" | "strip_all";
export type RobotsFailurePolicy = "abort" | "crawl_with_warning";

export interface CrawlSettings {
  mode: "static_html";
  scope: "same_origin";
  maxPages: number;
  maxDepth: number;
  concurrency: number;
  perOriginDelayMs: number;
  timeoutMs: number;
  maxResponseBytes: number;
  maxRedirects: number;
  userAgent: string;
  queryMode: QueryMode;
  stripParams: string[];
  exclusions: string[];
  robotsFailurePolicy: RobotsFailurePolicy;
  renderJavaScript: false;
}

export function defaultSettings(): CrawlSettings {
  return {
    mode: "static_html",
    scope: "same_origin",
    maxPages: 25,
    maxDepth: 3,
    concurrency: 2,
    perOriginDelayMs: 200,
    timeoutMs: 10000,
    maxResponseBytes: 1_000_000,
    maxRedirects: 5,
    userAgent: DEFAULT_USER_AGENT,
    queryMode: "preserve",
    stripParams: [...DEFAULT_STRIP_PARAMS],
    exclusions: [],
    robotsFailurePolicy: "abort",
    renderJavaScript: false,
  };
}

export function validateUserAgent(userAgent: string): string | null {
  const ua = userAgent.trim();
  if (ua.length < 20 || ua.length > 240) {
    return "User agent must be 20 to 240 characters and identify the operator.";
  }
  if (!/https?:\/\/|@/.test(ua)) {
    return "User agent must include a contact URL or email address.";
  }
  if (/googlebot|bingbot|duckduckbot|baiduspider|yandexbot|slurp/i.test(ua)) {
    return "User agent must not impersonate a search engine crawler.";
  }
  return null;
}

export function validateSettings(
  input: CrawlSettings,
  opts: { domainVerified: boolean; scheduled: boolean },
): string[] {
  const errors: string[] = [];
  if (input.mode !== "static_html") {
    errors.push("Only static HTML crawling is implemented. Browser rendering is not available.");
  }
  if (input.scope !== "same_origin") {
    errors.push("Scope must be same_origin.");
  }
  if (input.renderJavaScript !== false) {
    errors.push("Browser rendering is not implemented.");
  }
  const uaError = validateUserAgent(input.userAgent);
  if (uaError) errors.push(uaError);
  if (!Number.isInteger(input.maxPages) || input.maxPages < 1 || input.maxPages > ABSOLUTE_MAX_PAGES) {
    errors.push(`Page limit must be an integer from 1 to ${ABSOLUTE_MAX_PAGES}.`);
  }
  if (!Number.isInteger(input.maxDepth) || input.maxDepth < 0 || input.maxDepth > ABSOLUTE_MAX_DEPTH) {
    errors.push(`Depth must be an integer from 0 to ${ABSOLUTE_MAX_DEPTH}.`);
  }
  if (
    !Number.isInteger(input.concurrency) ||
    input.concurrency < 1 ||
    input.concurrency > ABSOLUTE_MAX_CONCURRENCY
  ) {
    errors.push(`Concurrency must be an integer from 1 to ${ABSOLUTE_MAX_CONCURRENCY}.`);
  }
  if (!Number.isInteger(input.perOriginDelayMs) || input.perOriginDelayMs < 0 || input.perOriginDelayMs > 10000) {
    errors.push("Per-origin delay must be an integer from 0 to 10000 milliseconds.");
  }
  if (!Number.isInteger(input.timeoutMs) || input.timeoutMs < 1000 || input.timeoutMs > 30000) {
    errors.push("Timeout must be an integer from 1000 to 30000 milliseconds.");
  }
  if (
    !Number.isInteger(input.maxResponseBytes) ||
    input.maxResponseBytes < 10000 ||
    input.maxResponseBytes > 2_000_000
  ) {
    errors.push("Response size limit must be an integer from 10000 to 2000000 bytes.");
  }
  if (!Number.isInteger(input.maxRedirects) || input.maxRedirects < 0 || input.maxRedirects > 10) {
    errors.push("Redirect limit must be an integer from 0 to 10.");
  }
  if (!["preserve", "strip_listed", "strip_all"].includes(input.queryMode)) {
    errors.push("Query handling must be preserve, strip_listed, or strip_all.");
  }
  if (!["abort", "crawl_with_warning"].includes(input.robotsFailurePolicy)) {
    errors.push("Robots failure policy must be abort or crawl_with_warning.");
  }
  if (input.exclusions.length > 100) errors.push("At most 100 exclusion patterns are allowed.");
  for (const pattern of input.exclusions) {
    if (pattern.length > 200 || /[\r\n]/.test(pattern)) errors.push(`Invalid exclusion pattern: ${pattern}`);
  }
  const higherLimit =
    input.maxPages > LOW_PAGE_LIMIT ||
    input.maxDepth > LOW_DEPTH_LIMIT ||
    input.concurrency > LOW_CONCURRENCY_LIMIT;
  if ((higherLimit || opts.scheduled) && !opts.domainVerified) {
    errors.push(
      "Scheduled crawls and limits above 25 pages, depth 3, or concurrency 2 require a verified domain.",
    );
  }
  if (opts.scheduled && input.robotsFailurePolicy !== "abort") {
    errors.push("Scheduled crawls must abort when robots.txt cannot be retrieved.");
  }
  if (opts.scheduled && input.perOriginDelayMs < 200) {
    errors.push("Scheduled crawls must wait at least 200 milliseconds between requests to an origin.");
  }
  return errors;
}

export function scopeFingerprint(origin: string, settings: CrawlSettings): string {
  const payload = JSON.stringify({
    v: 1,
    origin,
    scope: settings.scope,
    queryMode: settings.queryMode,
    stripParams: [...settings.stripParams].map((p) => p.toLowerCase()).sort(),
    exclusions: [...settings.exclusions].map((p) => p.trim()).filter(Boolean).sort(),
    robotsFailurePolicy: settings.robotsFailurePolicy,
  });
  return payload;
}

export function settingsNeedVerification(settings: CrawlSettings): boolean {
  return (
    settings.maxPages > LOW_PAGE_LIMIT ||
    settings.maxDepth > LOW_DEPTH_LIMIT ||
    settings.concurrency > LOW_CONCURRENCY_LIMIT
  );
}
