import { hasNoindex } from "../crawl/parse-html.js";
import { collapseWhitespace } from "../url/normalize.js";

export interface IssuePage {
  urlKey: string;
  requestedUrl: string;
  finalUrl: string | null;
  statusCode: number | null;
  redirectChain: { url: string; status: number | null; note?: string }[];
  title: string | null;
  metaDescription: string | null;
  canonicalUrl: string | null;
  metaRobots: string | null;
  xRobotsTag: string | null;
  fetchError: string | null;
  skipReason: string | null;
  parsed: boolean;
}

export interface IssueLink {
  fromUrl: string;
  toUrl: string;
  toUrlKey: string;
  kind: "internal" | "external";
  anchorText: string | null;
}

export interface IssueImage {
  pageUrl: string;
  pageUrlKey: string;
  src: string;
  resolvedUrl: string | null;
  altAttributePresent: boolean;
  altText: string | null;
  emptyAlt: boolean;
}

export interface InventoryEntry {
  url: string;
  urlKey: string;
}

export interface BuiltIssue {
  ruleId: string;
  severity: "critical" | "high" | "medium" | "low" | "info";
  severityRationale: string;
  summary: string;
  detectionRule: string;
  limitations: string;
  fingerprint: string;
  affectedUrls: string[];
  evidence: unknown;
}

const GLOBAL_LIMIT =
  "Static HTML only. JavaScript-rendered tags are invisible. A response that is not blocked by an observed robots directive is not therefore indexable by a search engine. Records are not merged because they declare the same canonical URL.";

function withGlobal(text: string): string {
  return `${text} ${GLOBAL_LIMIT}`;
}

export function buildIssues(input: {
  pages: IssuePage[];
  links: IssueLink[];
  images: IssueImage[];
  inventory: InventoryEntry[];
  seedUrlKey: string;
}): BuiltIssue[] {
  const issues: BuiltIssue[] = [];
  const byKey = new Map(input.pages.map((page) => [page.urlKey, page]));

  for (const link of input.links) {
    if (link.kind !== "internal") continue;
    const target = byKey.get(link.toUrlKey);
    if (!target || target.skipReason) continue;
    const httpBroken = target.statusCode != null && target.statusCode >= 400;
    const networkBroken = target.fetchError != null && !target.fetchError.startsWith("redirect_");
    if (!httpBroken && !networkBroken) continue;
    issues.push({
      ruleId: "broken_internal_link",
      severity: "high",
      severityRationale: "An internal link reached a fetched URL that returned an error or could not be retrieved. Visitors and crawlers following that link hit a dead end inside the site.",
      summary: `${link.fromUrl} links to ${link.toUrl}, which was fetched unsuccessfully.`,
      detectionRule: "An anchor in parsed HTML points at a same-origin URL that was fetched in this crawl and returned HTTP 400 or higher, or failed with a network error. Redirect loops and redirect limits have their own rules and are not repeated here. Targets that were not fetched, or were skipped by robots.txt or an exclusion, are not called broken.",
      limitations: withGlobal("Only links extracted from successfully parsed HTML are checked. Links inside unparsed responses, iframes, and client-side routers are unknown."),
      fingerprint: `broken_internal_link|${link.fromUrl}|${link.toUrlKey}`,
      affectedUrls: [link.fromUrl, link.toUrl],
      evidence: {
        fromUrl: link.fromUrl,
        toUrl: link.toUrl,
        anchorText: link.anchorText,
        statusCode: target.statusCode,
        fetchError: target.fetchError,
      },
    });
  }

  for (const page of input.pages) {
    const redirectHops = page.redirectChain.filter((hop) => hop.status != null && hop.status >= 300 && hop.status < 400);
    const loop = page.fetchError === "redirect_loop";
    if (loop) {
      issues.push({
        ruleId: "redirect_loop",
        severity: "critical",
        severityRationale: "The URL never resolves. Clients and crawlers can cycle until they give up, and the requested URL has no successful document.",
        summary: `${page.requestedUrl} redirects in a loop.`,
        detectionRule: "While following redirects from the requested URL, a normalized URL already seen in that chain appeared again. The hop limit is separate. A single redirect to a new URL is not a loop.",
        limitations: withGlobal("The chain is bounded by the crawl's redirect limit. A loop that would only appear after that limit is reported as a redirect limit instead."),
        fingerprint: `redirect_loop|${page.urlKey}`,
        affectedUrls: [page.requestedUrl],
        evidence: { redirectChain: page.redirectChain },
      });
    } else if (redirectHops.length >= 2) {
      issues.push({
        ruleId: "redirect_chain",
        severity: "medium",
        severityRationale: "Two or more redirects add latency and create extra failure points. One hop is common for HTTP to HTTPS or host canonicalization and is not flagged.",
        summary: `${page.requestedUrl} passed through ${redirectHops.length} redirects before the chain stopped.`,
        detectionRule: "The stored redirect path for the requested URL contains two or more HTTP 3xx responses and does not repeat a URL.",
        limitations: withGlobal("Hops that left the crawl origin were not requested. Their targets are recorded and then the chain stops."),
        fingerprint: `redirect_chain|${page.urlKey}`,
        affectedUrls: [page.requestedUrl],
        evidence: { redirectChain: page.redirectChain, finalUrl: page.finalUrl },
      });
    }
  }

  const titleGroups = new Map<string, IssuePage[]>();
  for (const page of input.pages) {
    if (!page.parsed) continue;
    const title = page.title ? collapseWhitespace(page.title).toLowerCase() : "";
    if (!title) {
      issues.push({
        ruleId: "missing_title",
        severity: "high",
        severityRationale: "A parsed HTML document with an empty or missing title gives browsers and result snippets no document name.",
        summary: `${page.requestedUrl} has no title.`,
        detectionRule: "The parsed HTML response has no non-empty title element. The first title is used when several exist. Non-HTML and unsuccessful responses are not scored as missing titles.",
        limitations: withGlobal("A title created only by JavaScript is not visible in this mode."),
        fingerprint: `missing_title|${page.urlKey}`,
        affectedUrls: [page.requestedUrl],
        evidence: { title: page.title },
      });
    } else {
      const group = titleGroups.get(title) ?? [];
      group.push(page);
      titleGroups.set(title, group);
    }
    if (!page.metaDescription) {
      issues.push({
        ruleId: "missing_meta_description",
        severity: "low",
        severityRationale: "A missing meta description is a snippet-quality gap. It is not treated as a broken page.",
        summary: `${page.requestedUrl} has no meta description.`,
        detectionRule: "Parsed HTML has no non-empty meta name=description content. Open Graph descriptions are not accepted as a substitute.",
        limitations: withGlobal("Search engines may build a snippet from page text even when this tag is absent."),
        fingerprint: `missing_meta_description|${page.urlKey}`,
        affectedUrls: [page.requestedUrl],
        evidence: { metaDescription: page.metaDescription },
      });
    }
  }

  for (const [title, group] of titleGroups) {
    if (group.length < 2) continue;
    issues.push({
      ruleId: "duplicate_title",
      severity: "medium",
      severityRationale: "Several fetched HTML documents share one normalized title, which makes them harder to tell apart in browser tabs and result lists.",
      summary: `${group.length} URLs use the title "${group[0]?.title ?? title}".`,
      detectionRule: "Titles are trimmed, internal whitespace is collapsed, and case is folded. A title used by two or more parsed HTML documents in this crawl is one issue. Empty titles are missing-title issues, not duplicates of each other.",
      limitations: withGlobal("Duplication is only within this crawl's fetched HTML. The same title on an unfetched URL is unknown."),
      fingerprint: `duplicate_title|${title}`,
      affectedUrls: group.map((page) => page.requestedUrl),
      evidence: { normalizedTitle: title, urls: group.map((page) => page.requestedUrl) },
    });
  }

  for (const page of input.pages) {
    if (!page.parsed || !page.canonicalUrl) continue;
    const target = byKey.get(page.canonicalUrl);
    const self = page.canonicalUrl === page.urlKey;
    if (!self) {
      const failed = !target || target.skipReason != null || target.fetchError != null || (target.statusCode != null && target.statusCode >= 400);
      if (failed) {
        issues.push({
          ruleId: "canonical_target_failed",
          severity: target && target.statusCode != null && target.statusCode >= 400 ? "high" : "medium",
          severityRationale: "The page declares a canonical URL that this crawl did not retrieve successfully. The declaration cannot be checked against a successful response.",
          summary: `${page.requestedUrl} declares canonical ${page.canonicalUrl}, which was not fetched successfully.`,
          detectionRule: "A parsed page has a same-origin canonical URL key different from itself, and that key has no successful parsed-or-fetched 2xx record. Out-of-scope canonicals are not fetched and are reported with the skip or absence evidence. The source URL is kept as its own record.",
          limitations: withGlobal("Failure to fetch is not proof the canonical target is a broken URL on the live site. A crawl limit, robots rule, or exclusion can prevent the fetch."),
          fingerprint: `canonical_target_failed|${page.urlKey}|${page.canonicalUrl}`,
          affectedUrls: [page.requestedUrl, page.canonicalUrl],
          evidence: {
            canonicalUrl: page.canonicalUrl,
            targetStatus: target?.statusCode ?? null,
            targetFetchError: target?.fetchError ?? null,
            targetSkipReason: target?.skipReason ?? null,
            targetPresent: Boolean(target),
          },
        });
      }
    }
    const ownNoindex = hasNoindex(page.metaRobots, page.xRobotsTag);
    const targetNoindex = target ? hasNoindex(target.metaRobots, target.xRobotsTag) : false;
    if (ownNoindex || (target && targetNoindex && !self)) {
      const conflict = ownNoindex ? "canonical_and_noindex_on_same_response" : "canonical_target_observed_noindex";
      issues.push({
        ruleId: "canonical_index_conflict",
        severity: "high",
        severityRationale: "The response both points at a canonical URL and carries an observed noindex directive, or the fetched canonical target does. Those signals disagree about which URL, if any, should be indexed.",
        summary: `${page.requestedUrl} has a canonical conflict (${conflict}).`,
        detectionRule: "A parsed page declares a canonical URL, and either that same response has noindex in meta robots or X-Robots-Tag, or the fetched canonical target response has noindex. The token none counts as noindex. This does not judge indexability beyond the directives observed on the fetched responses.",
        limitations: withGlobal("robots.txt, unavailable headers, and bot-specific meta tags other than meta name=robots are not merged into this rule. Absence of this conflict is not a claim that a search engine will index the URL."),
        fingerprint: `canonical_index_conflict|${page.urlKey}|${conflict}`,
        affectedUrls: [page.requestedUrl, page.canonicalUrl],
        evidence: {
          canonicalUrl: page.canonicalUrl,
          metaRobots: page.metaRobots,
          xRobotsTag: page.xRobotsTag,
          targetMetaRobots: target?.metaRobots ?? null,
          targetXRobotsTag: target?.xRobotsTag ?? null,
          conflict,
        },
      });
    }
  }

  for (const image of input.images) {
    if (image.altAttributePresent) continue;
    issues.push({
      ruleId: "image_missing_alt",
      severity: "medium",
      severityRationale: "An img element without an alt attribute gives assistive technology no text alternative. An empty alt attribute is valid for a decorative image and is not flagged.",
      summary: `${image.pageUrl} includes an image without an alt attribute (${image.src}).`,
      detectionRule: "In parsed HTML, an img with a src has no alt attribute. alt=\"\" is recorded and is not an error. The rule does not judge whether non-empty alt text is accurate.",
      limitations: withGlobal("CSS backgrounds, SVG without img, and images injected by script are not in this check."),
      fingerprint: `image_missing_alt|${image.pageUrlKey}|${image.src}`,
      affectedUrls: [image.pageUrl],
      evidence: {
        pageUrl: image.pageUrl,
        src: image.src,
        resolvedUrl: image.resolvedUrl,
        altAttributePresent: false,
      },
    });
  }

  if (input.inventory.length > 0) {
    const inlinks = new Map<string, number>();
    for (const link of input.links) {
      if (link.kind !== "internal") continue;
      inlinks.set(link.toUrlKey, (inlinks.get(link.toUrlKey) ?? 0) + 1);
    }
    for (const entry of input.inventory) {
      if (entry.urlKey === input.seedUrlKey) continue;
      const count = inlinks.get(entry.urlKey) ?? 0;
      if (count > 0) continue;
      const crawled = byKey.get(entry.urlKey);
      issues.push({
        ruleId: "orphan_candidate",
        severity: "info",
        severityRationale: "The URL is on the uploaded inventory and no parsed internal link in this crawl pointed at it. That is a candidate for review, not proof the live site has no links to it.",
        summary: `${entry.url} is an orphan candidate against the uploaded inventory.`,
        detectionRule: "This rule runs only when the project has a separate URL inventory. An inventory URL other than the seed is a candidate when zero internal anchors extracted from this crawl target its normalized URL.",
        limitations: withGlobal("Links from pages that were not fetched, links outside anchor tags, and links on other hosts are not evidence. Do not treat this candidate as an orphaned URL in search indexes."),
        fingerprint: `orphan_candidate|${entry.urlKey}`,
        affectedUrls: [entry.url],
        evidence: {
          inventoryUrl: entry.url,
          observedInlinks: 0,
          crawled: Boolean(crawled),
          crawlStatus: crawled?.statusCode ?? null,
        },
      });
    }
  }

  return issues;
}
