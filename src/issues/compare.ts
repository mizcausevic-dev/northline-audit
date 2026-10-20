export interface ComparePage {
  urlKey: string;
  requestedUrl: string;
  finalUrl: string | null;
  statusCode: number | null;
  title: string | null;
  metaDescription: string | null;
  canonicalUrl: string | null;
  metaRobots: string | null;
  xRobotsTag: string | null;
  fetchError: string | null;
  skipReason: string | null;
  bodySha256: string | null;
}

export interface CompareRun {
  id: string;
  status: string;
  incomplete: boolean;
  incompleteReason: string | null;
  scopeFingerprint: string;
  robotsStatus: string | null;
  maxPages: number;
  maxDepth: number;
  timeoutMs: number;
  pages: ComparePage[];
}

export interface FieldChange {
  field: string;
  before: string | null;
  after: string | null;
}

export interface CompareResult {
  compatible: boolean;
  warnings: string[];
  added: { urlKey: string; url: string }[];
  removed: { urlKey: string; url: string }[];
  changed: { urlKey: string; url: string; changes: FieldChange[] }[];
  unchangedCount: number;
}

function signature(page: ComparePage): Record<string, string | null> {
  return {
    status: page.statusCode == null ? null : String(page.statusCode),
    finalUrl: page.finalUrl,
    title: page.title,
    metaDescription: page.metaDescription,
    canonicalUrl: page.canonicalUrl,
    metaRobots: page.metaRobots,
    xRobotsTag: page.xRobotsTag,
    fetchError: page.fetchError,
    skipReason: page.skipReason,
    bodySha256: page.bodySha256,
  };
}

export function compareRuns(left: CompareRun, right: CompareRun): CompareResult {
  const warnings: string[] = [];
  const compatible = left.scopeFingerprint === right.scopeFingerprint;
  if (!compatible) {
    warnings.push("Scope fingerprint differs. Origin, query handling, exclusions, or robots failure policy do not match. This diff is not a like-for-like comparison.");
  }
  if (left.maxPages !== right.maxPages) {
    warnings.push(`Page limits differ (${left.maxPages} vs ${right.maxPages}). URLs only the larger crawl could reach will look like additions or removals.`);
  }
  if (left.maxDepth !== right.maxDepth) {
    warnings.push(`Depth limits differ (${left.maxDepth} vs ${right.maxDepth}).`);
  }
  if (left.timeoutMs !== right.timeoutMs) {
    warnings.push(`Timeouts differ (${left.timeoutMs}ms vs ${right.timeoutMs}ms). Slow URLs may appear only on one side.`);
  }
  for (const run of [left, right]) {
    if (run.status !== "completed" || run.incomplete) {
      warnings.push(`Run ${run.id} is ${run.status}${run.incompleteReason ? ` (${run.incompleteReason})` : ""}. Its URL set can be incomplete.`);
    }
  }
  if (left.robotsStatus !== right.robotsStatus) {
    warnings.push(`Robots status differs (${left.robotsStatus ?? "unknown"} vs ${right.robotsStatus ?? "unknown"}).`);
  }

  const a = new Map(left.pages.map((page) => [page.urlKey, page]));
  const b = new Map(right.pages.map((page) => [page.urlKey, page]));
  const added = [];
  const removed = [];
  const changed = [];
  let unchangedCount = 0;
  for (const [key, page] of b) {
    if (!a.has(key)) added.push({ urlKey: key, url: page.requestedUrl });
  }
  for (const [key, page] of a) {
    const other = b.get(key);
    if (!other) {
      removed.push({ urlKey: key, url: page.requestedUrl });
      continue;
    }
    const before = signature(page);
    const after = signature(other);
    const changes: FieldChange[] = [];
    for (const field of Object.keys(before)) {
      if (before[field] !== after[field]) changes.push({ field, before: before[field] ?? null, after: after[field] ?? null });
    }
    if (changes.length > 0) changed.push({ urlKey: key, url: page.requestedUrl, changes });
    else unchangedCount += 1;
  }
  added.sort((x, y) => x.url.localeCompare(y.url));
  removed.sort((x, y) => x.url.localeCompare(y.url));
  changed.sort((x, y) => x.url.localeCompare(y.url));
  return { compatible, warnings, added, removed, changed, unchangedCount };
}
