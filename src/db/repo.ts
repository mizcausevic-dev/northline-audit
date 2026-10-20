import type { CrawlSettings } from "../settings.js";
import type { Db } from "./pool.js";
import { pool } from "./pool.js";

export type Role = "owner" | "admin" | "member" | "viewer";
export type RunStatus =
  | "queued"
  | "running"
  | "cancel_requested"
  | "cancelled"
  | "completed"
  | "completed_limited"
  | "failed";

export interface UserRow {
  id: string;
  email: string;
  name: string;
  password_hash: string;
}
export interface Membership {
  organization_id: string;
  organization_name: string;
  organization_slug: string;
  role: Role;
}
export interface ProjectRow {
  id: string;
  organization_id: string;
  name: string;
  seed_url: string;
  origin: string;
  settings: CrawlSettings;
  authorization_statement: string | null;
  authorization_confirmed_at: Date | null;
  authorization_confirmed_by: string | null;
  verification_token: string | null;
  domain_verified_at: Date | null;
  domain_verified_by: string | null;
  created_at: Date;
  updated_at: Date;
}
export interface RunConfig {
  seedUrl: string;
  origin: string;
  settings: CrawlSettings;
}
export interface CrawlRunRow {
  id: string;
  organization_id: string;
  project_id: string;
  status: RunStatus;
  trigger: "manual" | "schedule" | "retry";
  config: RunConfig;
  scope_fingerprint: string;
  pages_discovered: number;
  pages_fetched: number;
  pages_failed: number;
  pages_skipped: number;
  queue_depth: number;
  incomplete: boolean;
  incomplete_reason: string | null;
  robots_status: string | null;
  robots_warning: string | null;
  error: string | null;
  job_id: string | null;
  attempts: number;
  started_at: Date | null;
  finished_at: Date | null;
  created_by: string | null;
  created_at: Date;
}

const TERMINAL = new Set(["cancelled", "completed", "completed_limited", "failed"]);
export function isTerminal(status: string): boolean {
  return TERMINAL.has(status);
}

export async function findUserByEmail(email: string): Promise<UserRow | null> {
  const result = await pool.query<UserRow>("SELECT id, email, name, password_hash FROM users WHERE email = $1", [
    email.toLowerCase(),
  ]);
  return result.rows[0] ?? null;
}

export async function findUserById(id: string): Promise<UserRow | null> {
  const result = await pool.query<UserRow>("SELECT id, email, name, password_hash FROM users WHERE id = $1", [id]);
  return result.rows[0] ?? null;
}

export async function membershipsForUser(userId: string): Promise<Membership[]> {
  const result = await pool.query<Membership>(
    `SELECT m.organization_id, o.name AS organization_name, o.slug AS organization_slug, m.role
     FROM memberships m JOIN organizations o ON o.id = m.organization_id
     WHERE m.user_id = $1 ORDER BY o.name`,
    [userId],
  );
  return result.rows;
}

export async function createOrganization(name: string, slug: string, db: Db = pool): Promise<string> {
  const result = await db.query<{ id: string }>(
    "INSERT INTO organizations (name, slug) VALUES ($1, $2) RETURNING id",
    [name, slug],
  );
  return result.rows[0]!.id;
}

export async function createUser(email: string, name: string, passwordHash: string, db: Db = pool): Promise<string> {
  const result = await db.query<{ id: string }>(
    "INSERT INTO users (email, name, password_hash) VALUES ($1, $2, $3) RETURNING id",
    [email.toLowerCase(), name, passwordHash],
  );
  return result.rows[0]!.id;
}

export async function addMembership(organizationId: string, userId: string, role: Role, db: Db = pool): Promise<void> {
  await db.query(
    `INSERT INTO memberships (organization_id, user_id, role) VALUES ($1, $2, $3)
     ON CONFLICT (organization_id, user_id) DO UPDATE SET role = EXCLUDED.role`,
    [organizationId, userId, role],
  );
}

export async function listProjects(organizationId: string): Promise<ProjectRow[]> {
  const result = await pool.query<ProjectRow>(
    "SELECT * FROM projects WHERE organization_id = $1 ORDER BY created_at DESC",
    [organizationId],
  );
  return result.rows;
}

export async function getProject(organizationId: string, projectId: string): Promise<ProjectRow | null> {
  const result = await pool.query<ProjectRow>(
    "SELECT * FROM projects WHERE organization_id = $1 AND id = $2",
    [organizationId, projectId],
  );
  return result.rows[0] ?? null;
}

export async function insertProject(input: {
  organizationId: string;
  name: string;
  seedUrl: string;
  origin: string;
  settings: CrawlSettings;
}): Promise<string> {
  const result = await pool.query<{ id: string }>(
    `INSERT INTO projects (organization_id, name, seed_url, origin, settings)
     VALUES ($1, $2, $3, $4, $5::jsonb) RETURNING id`,
    [input.organizationId, input.name, input.seedUrl, input.origin, JSON.stringify(input.settings)],
  );
  return result.rows[0]!.id;
}

export async function updateProjectSettings(
  organizationId: string,
  projectId: string,
  settings: CrawlSettings,
): Promise<void> {
  await pool.query(
    "UPDATE projects SET settings = $3::jsonb, updated_at = now() WHERE organization_id = $1 AND id = $2",
    [organizationId, projectId, JSON.stringify(settings)],
  );
}

export async function confirmAuthorization(
  organizationId: string,
  projectId: string,
  userId: string,
  statement: string,
): Promise<void> {
  await pool.query(
    `UPDATE projects SET authorization_statement = $4, authorization_confirmed_at = now(),
      authorization_confirmed_by = $3, updated_at = now()
     WHERE organization_id = $1 AND id = $2`,
    [organizationId, projectId, userId, statement],
  );
}

export async function setVerificationToken(organizationId: string, projectId: string, token: string): Promise<void> {
  await pool.query(
    `UPDATE projects SET verification_token = $3, domain_verified_at = NULL, domain_verified_by = NULL, updated_at = now()
     WHERE organization_id = $1 AND id = $2`,
    [organizationId, projectId, token],
  );
}

export async function markDomainVerified(organizationId: string, projectId: string, userId: string): Promise<void> {
  await pool.query(
    `UPDATE projects SET domain_verified_at = now(), domain_verified_by = $3, updated_at = now()
     WHERE organization_id = $1 AND id = $2`,
    [organizationId, projectId, userId],
  );
}

export async function replaceInventory(
  organizationId: string,
  projectId: string,
  rows: { url: string; urlKey: string }[],
): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("DELETE FROM url_inventory WHERE organization_id = $1 AND project_id = $2", [
      organizationId,
      projectId,
    ]);
    for (const row of rows) {
      await client.query(
        `INSERT INTO url_inventory (project_id, organization_id, url, url_key) VALUES ($1, $2, $3, $4)
         ON CONFLICT (project_id, url_key) DO NOTHING`,
        [projectId, organizationId, row.url, row.urlKey],
      );
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function listInventory(organizationId: string, projectId: string): Promise<{ url: string; url_key: string }[]> {
  const result = await pool.query<{ url: string; url_key: string }>(
    "SELECT url, url_key FROM url_inventory WHERE organization_id = $1 AND project_id = $2 ORDER BY url",
    [organizationId, projectId],
  );
  return result.rows;
}

export async function insertRun(input: {
  organizationId: string;
  projectId: string;
  trigger: "manual" | "schedule" | "retry";
  config: RunConfig;
  scopeFingerprint: string;
  createdBy: string | null;
}): Promise<string> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await client.query<{ id: string }>(
      `INSERT INTO crawl_runs (organization_id, project_id, status, trigger, config, scope_fingerprint, created_by)
       VALUES ($1, $2, 'queued', $3, $4::jsonb, $5, $6) RETURNING id`,
      [
        input.organizationId,
        input.projectId,
        input.trigger,
        JSON.stringify(input.config),
        input.scopeFingerprint,
        input.createdBy,
      ],
    );
    const id = result.rows[0]!.id;
    await client.query(
      `INSERT INTO crawl_frontier (crawl_run_id, organization_id, url_key, requested_url, depth, discovered_from, state)
       VALUES ($1, $2, $3, $4, 0, NULL, 'queued')`,
      [id, input.organizationId, input.config.seedUrl, input.config.seedUrl],
    );
    await client.query("COMMIT");
    return id;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function setRunJob(organizationId: string, runId: string, jobId: string | null): Promise<void> {
  await pool.query("UPDATE crawl_runs SET job_id = $3 WHERE organization_id = $1 AND id = $2", [
    organizationId,
    runId,
    jobId,
  ]);
}

export async function markRunQueueFailed(organizationId: string, runId: string, error: string): Promise<void> {
  await pool.query(
    `UPDATE crawl_runs SET status = 'failed', error = $3, incomplete = true, incomplete_reason = 'queue_unavailable',
      finished_at = now()
     WHERE organization_id = $1 AND id = $2 AND status = 'queued'`,
    [organizationId, runId, error],
  );
}

export async function getRun(organizationId: string, runId: string): Promise<CrawlRunRow | null> {
  const result = await pool.query<CrawlRunRow>(
    "SELECT * FROM crawl_runs WHERE organization_id = $1 AND id = $2",
    [organizationId, runId],
  );
  return result.rows[0] ?? null;
}

export async function getRunById(runId: string): Promise<CrawlRunRow | null> {
  const result = await pool.query<CrawlRunRow>("SELECT * FROM crawl_runs WHERE id = $1", [runId]);
  return result.rows[0] ?? null;
}

export async function listRuns(organizationId: string, projectId: string): Promise<CrawlRunRow[]> {
  const result = await pool.query<CrawlRunRow>(
    "SELECT * FROM crawl_runs WHERE organization_id = $1 AND project_id = $2 ORDER BY created_at DESC",
    [organizationId, projectId],
  );
  return result.rows;
}

export async function requestCancel(organizationId: string, runId: string): Promise<RunStatus | null> {
  const result = await pool.query<{ status: RunStatus }>(
    `UPDATE crawl_runs SET
       status = CASE WHEN status = 'queued' THEN 'cancelled' ELSE 'cancel_requested' END,
       incomplete = true,
       incomplete_reason = 'cancelled_by_user',
       finished_at = CASE WHEN status = 'queued' THEN now() ELSE finished_at END
     WHERE organization_id = $1 AND id = $2 AND status IN ('queued', 'running')
     RETURNING status`,
    [organizationId, runId],
  );
  return result.rows[0]?.status ?? null;
}

export async function requeueFailed(organizationId: string, runId: string): Promise<boolean> {
  const result = await pool.query(
    `UPDATE crawl_runs SET status = 'queued', error = NULL, finished_at = NULL, trigger = 'retry'
     WHERE organization_id = $1 AND id = $2 AND status = 'failed'`,
    [organizationId, runId],
  );
  return (result.rowCount ?? 0) > 0;
}

export async function claimRun(runId: string): Promise<CrawlRunRow | null> {
  const result = await pool.query<CrawlRunRow>(
    `UPDATE crawl_runs SET status = 'running', started_at = COALESCE(started_at, now()), attempts = attempts + 1
     WHERE id = $1 AND status IN ('queued', 'failed')
     RETURNING *`,
    [runId],
  );
  return result.rows[0] ?? null;
}

export async function refreshRunCounts(runId: string, organizationId: string): Promise<void> {
  await pool.query(
    `UPDATE crawl_runs SET
       pages_discovered = (SELECT count(*) FROM crawl_frontier WHERE crawl_run_id = $1),
       pages_fetched = (SELECT count(*) FROM pages WHERE crawl_run_id = $1 AND status_code IS NOT NULL),
       pages_failed = (SELECT count(*) FROM pages WHERE crawl_run_id = $1 AND fetch_error IS NOT NULL),
       pages_skipped = (SELECT count(*) FROM pages WHERE crawl_run_id = $1 AND skip_reason IS NOT NULL),
       queue_depth = (SELECT count(*) FROM crawl_frontier WHERE crawl_run_id = $1 AND state = 'queued')
     WHERE id = $1 AND organization_id = $2`,
    [runId, organizationId],
  );
}

export async function finishRun(input: {
  organizationId: string;
  runId: string;
  status: RunStatus;
  incomplete: boolean;
  incompleteReason: string | null;
  error: string | null;
  robotsStatus?: string | null;
  robotsWarning?: string | null;
}): Promise<void> {
  await refreshRunCounts(input.runId, input.organizationId);
  await pool.query(
    `UPDATE crawl_runs SET status = CASE WHEN status = 'cancel_requested' THEN 'cancelled' ELSE $3 END,
       incomplete = CASE WHEN status = 'cancel_requested' THEN true ELSE $4 END,
       incomplete_reason = CASE WHEN status = 'cancel_requested' THEN 'cancelled_by_user' ELSE $5 END,
       error = $6,
       robots_status = COALESCE($7, robots_status), robots_warning = COALESCE($8, robots_warning),
       finished_at = now()
     WHERE organization_id = $1 AND id = $2 AND status IN ('running', 'cancel_requested')`,
    [
      input.organizationId,
      input.runId,
      input.status,
      input.incomplete,
      input.incompleteReason,
      input.error,
      input.robotsStatus ?? null,
      input.robotsWarning ?? null,
    ],
  );
}

export async function setRobotsMeta(
  organizationId: string,
  runId: string,
  status: string,
  warning: string | null,
): Promise<void> {
  await pool.query(
    "UPDATE crawl_runs SET robots_status = $3, robots_warning = $4 WHERE organization_id = $1 AND id = $2",
    [organizationId, runId, status, warning],
  );
}

export interface FrontierItem {
  url_key: string;
  requested_url: string;
  depth: number;
  discovered_from: string | null;
}

export async function resetInFlight(runId: string, organizationId: string): Promise<void> {
  await pool.query(
    `UPDATE crawl_frontier SET state = 'queued'
     WHERE crawl_run_id = $1 AND organization_id = $2 AND state = 'in_flight'`,
    [runId, organizationId],
  );
}

export async function claimFrontier(runId: string, organizationId: string, limit: number): Promise<FrontierItem[]> {
  const result = await pool.query<FrontierItem>(
    `WITH picked AS (
       SELECT url_key FROM crawl_frontier
       WHERE crawl_run_id = $1 AND organization_id = $2 AND state = 'queued'
       ORDER BY depth, url_key
       LIMIT $3
       FOR UPDATE SKIP LOCKED
     )
     UPDATE crawl_frontier f SET state = 'in_flight'
     FROM picked
     WHERE f.crawl_run_id = $1 AND f.url_key = picked.url_key
     RETURNING f.url_key, f.requested_url, f.depth, f.discovered_from`,
    [runId, organizationId, limit],
  );
  return result.rows;
}

export async function enqueueFrontier(input: {
  runId: string;
  organizationId: string;
  urlKey: string;
  requestedUrl: string;
  depth: number;
  discoveredFrom: string | null;
}): Promise<void> {
  await pool.query(
    `INSERT INTO crawl_frontier (crawl_run_id, organization_id, url_key, requested_url, depth, discovered_from, state)
     VALUES ($1, $2, $3, $4, $5, $6, 'queued')
     ON CONFLICT (crawl_run_id, url_key) DO NOTHING`,
    [input.runId, input.organizationId, input.urlKey, input.requestedUrl, input.depth, input.discoveredFrom],
  );
}

export async function noteFrontierDone(
  runId: string,
  organizationId: string,
  urlKey: string,
  requestedUrl: string,
  depth: number,
  discoveredFrom: string | null,
): Promise<void> {
  await pool.query(
    `INSERT INTO crawl_frontier (crawl_run_id, organization_id, url_key, requested_url, depth, discovered_from, state)
     VALUES ($1, $2, $3, $4, $5, $6, 'done')
     ON CONFLICT (crawl_run_id, url_key) DO UPDATE SET state = 'done'
     WHERE crawl_frontier.state <> 'in_flight'`,
    [runId, organizationId, urlKey, requestedUrl, depth, discoveredFrom],
  );
}

export async function markFrontier(
  runId: string,
  organizationId: string,
  urlKey: string,
  state: "done" | "skipped" | "queued",
): Promise<void> {
  await pool.query(
    `UPDATE crawl_frontier SET state = $4
     WHERE crawl_run_id = $1 AND organization_id = $2 AND url_key = $3`,
    [runId, organizationId, urlKey, state],
  );
}

export async function queuedCount(runId: string): Promise<number> {
  const result = await pool.query<{ count: string }>(
    "SELECT count(*)::text AS count FROM crawl_frontier WHERE crawl_run_id = $1 AND state = 'queued'",
    [runId],
  );
  return Number(result.rows[0]?.count ?? 0);
}

export async function processedCount(runId: string): Promise<number> {
  const result = await pool.query<{ count: string }>(
    "SELECT count(*)::text AS count FROM crawl_frontier WHERE crawl_run_id = $1 AND state IN ('done', 'skipped')",
    [runId],
  );
  return Number(result.rows[0]?.count ?? 0);
}

export interface PageWrite {
  crawlRunId: string;
  organizationId: string;
  projectId: string;
  urlKey: string;
  requestedUrl: string;
  finalUrl: string | null;
  statusCode: number | null;
  redirectChain: unknown;
  fetchMs: number | null;
  responseHeaders: Record<string, string>;
  title: string | null;
  metaDescription: string | null;
  headings: unknown;
  canonicalUrl: string | null;
  metaRobots: string | null;
  xRobotsTag: string | null;
  contentType: string | null;
  fetchError: string | null;
  skipReason: string | null;
  extractionLimitations: string[];
  parsed: boolean;
  depth: number;
  discoveredFrom: string | null;
  bodySha256: string | null;
  links: {
    rawHref: string;
    toUrl: string;
    toUrlKey: string;
    kind: "internal" | "external";
    anchorText: string;
    rel: string | null;
  }[];
  images: {
    src: string;
    resolvedUrl: string | null;
    altAttributePresent: boolean;
    altText: string | null;
    emptyAlt: boolean;
  }[];
}

export async function upsertPage(page: PageWrite): Promise<string> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await client.query<{ id: string }>(
      `INSERT INTO pages (
         crawl_run_id, organization_id, project_id, url_key, requested_url, final_url, status_code,
         redirect_chain, fetch_ms, response_headers, title, meta_description, headings, canonical_url,
         meta_robots, x_robots_tag, content_type, fetch_error, skip_reason, extraction_limitations,
         parsed, depth, discovered_from, body_sha256, fetched_at
       ) VALUES (
         $1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,$10::jsonb,$11,$12,$13::jsonb,$14,$15,$16,$17,$18,$19,$20::jsonb,$21,$22,$23,$24, now()
       )
       ON CONFLICT (crawl_run_id, url_key) DO UPDATE SET
         requested_url = EXCLUDED.requested_url,
         final_url = EXCLUDED.final_url,
         status_code = EXCLUDED.status_code,
         redirect_chain = EXCLUDED.redirect_chain,
         fetch_ms = EXCLUDED.fetch_ms,
         response_headers = EXCLUDED.response_headers,
         title = EXCLUDED.title,
         meta_description = EXCLUDED.meta_description,
         headings = EXCLUDED.headings,
         canonical_url = EXCLUDED.canonical_url,
         meta_robots = EXCLUDED.meta_robots,
         x_robots_tag = EXCLUDED.x_robots_tag,
         content_type = EXCLUDED.content_type,
         fetch_error = EXCLUDED.fetch_error,
         skip_reason = EXCLUDED.skip_reason,
         extraction_limitations = EXCLUDED.extraction_limitations,
         parsed = EXCLUDED.parsed,
         depth = EXCLUDED.depth,
         discovered_from = COALESCE(pages.discovered_from, EXCLUDED.discovered_from),
         body_sha256 = EXCLUDED.body_sha256,
         fetched_at = now()
       RETURNING id`,
      [
        page.crawlRunId,
        page.organizationId,
        page.projectId,
        page.urlKey,
        page.requestedUrl,
        page.finalUrl,
        page.statusCode,
        JSON.stringify(page.redirectChain),
        page.fetchMs,
        JSON.stringify(page.responseHeaders),
        page.title,
        page.metaDescription,
        JSON.stringify(page.headings),
        page.canonicalUrl,
        page.metaRobots,
        page.xRobotsTag,
        page.contentType,
        page.fetchError,
        page.skipReason,
        JSON.stringify(page.extractionLimitations),
        page.parsed,
        page.depth,
        page.discoveredFrom,
        page.bodySha256,
      ],
    );
    const pageId = result.rows[0]!.id;
    await client.query("DELETE FROM page_links WHERE page_id = $1 AND organization_id = $2", [
      pageId,
      page.organizationId,
    ]);
    await client.query("DELETE FROM page_images WHERE page_id = $1 AND organization_id = $2", [
      pageId,
      page.organizationId,
    ]);
    for (const link of page.links) {
      await client.query(
        `INSERT INTO page_links (crawl_run_id, page_id, organization_id, from_url, raw_href, to_url, to_url_key, kind, anchor_text, rel)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [
          page.crawlRunId,
          pageId,
          page.organizationId,
          page.requestedUrl,
          link.rawHref,
          link.toUrl,
          link.toUrlKey,
          link.kind,
          link.anchorText,
          link.rel,
        ],
      );
    }
    for (const image of page.images) {
      await client.query(
        `INSERT INTO page_images (crawl_run_id, page_id, organization_id, page_url, src, resolved_url, alt_attribute_present, alt_text, empty_alt)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [
          page.crawlRunId,
          pageId,
          page.organizationId,
          page.requestedUrl,
          image.src,
          image.resolvedUrl,
          image.altAttributePresent,
          image.altText,
          image.emptyAlt,
        ],
      );
    }
    await client.query("COMMIT");
    return pageId;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export interface StoredPage {
  id: string;
  crawl_run_id: string;
  organization_id: string;
  project_id: string;
  url_key: string;
  requested_url: string;
  final_url: string | null;
  status_code: number | null;
  redirect_chain: { url: string; status: number | null; note?: string }[];
  fetch_ms: number | null;
  response_headers: Record<string, string>;
  title: string | null;
  meta_description: string | null;
  headings: { level: number; text: string }[];
  canonical_url: string | null;
  meta_robots: string | null;
  x_robots_tag: string | null;
  content_type: string | null;
  fetch_error: string | null;
  skip_reason: string | null;
  extraction_limitations: string[];
  parsed: boolean;
  depth: number;
  discovered_from: string | null;
  body_sha256: string | null;
  fetched_at: Date | null;
}

export async function listPages(organizationId: string, runId: string): Promise<StoredPage[]> {
  const result = await pool.query<StoredPage>(
    "SELECT * FROM pages WHERE organization_id = $1 AND crawl_run_id = $2 ORDER BY requested_url",
    [organizationId, runId],
  );
  return result.rows;
}

export async function getPage(organizationId: string, runId: string, pageId: string): Promise<StoredPage | null> {
  const result = await pool.query<StoredPage>(
    "SELECT * FROM pages WHERE organization_id = $1 AND crawl_run_id = $2 AND id = $3",
    [organizationId, runId, pageId],
  );
  return result.rows[0] ?? null;
}

export interface PageQuery {
  q?: string;
  status?: string;
  sort?: string;
  page?: number;
  pageSize?: number;
}

const SORTS: Record<string, string> = {
  url_asc: "requested_url ASC",
  url_desc: "requested_url DESC",
  status_asc: "status_code ASC NULLS LAST",
  status_desc: "status_code DESC NULLS LAST",
  fetch_asc: "fetch_ms ASC NULLS LAST",
  fetch_desc: "fetch_ms DESC NULLS LAST",
  title_asc: "title ASC NULLS LAST",
  title_desc: "title DESC NULLS LAST",
  depth_asc: "depth ASC, requested_url ASC",
  depth_desc: "depth DESC, requested_url ASC",
};

export async function queryPages(
  organizationId: string,
  runId: string,
  query: PageQuery,
): Promise<{ rows: StoredPage[]; total: number }> {
  const where = ["organization_id = $1", "crawl_run_id = $2"];
  const params: unknown[] = [organizationId, runId];
  if (query.q) {
    params.push(`%${query.q.replace(/[\\%_]/g, (char) => `\\${char}`)}%`);
    where.push(`(requested_url ILIKE $${params.length} ESCAPE '\\' OR COALESCE(final_url, '') ILIKE $${params.length} ESCAPE '\\' OR COALESCE(title, '') ILIKE $${params.length} ESCAPE '\\')`);
  }
  if (query.status === "error") where.push("fetch_error IS NOT NULL");
  else if (query.status === "skipped") where.push("skip_reason IS NOT NULL");
  else if (query.status === "ok") where.push("status_code BETWEEN 200 AND 299");
  else if (query.status === "redirect") where.push("status_code BETWEEN 300 AND 399");
  else if (query.status === "client_error") where.push("status_code BETWEEN 400 AND 499");
  else if (query.status === "server_error") where.push("status_code >= 500");
  const pageSize = Math.min(100, Math.max(1, query.pageSize ?? 25));
  const page = Math.max(1, query.page ?? 1);
  const order = SORTS[query.sort ?? "url_asc"] ?? SORTS.url_asc;
  const count = await pool.query<{ count: string }>(
    `SELECT count(*)::text AS count FROM pages WHERE ${where.join(" AND ")}`,
    params,
  );
  params.push(pageSize, (page - 1) * pageSize);
  const result = await pool.query<StoredPage>(
    `SELECT * FROM pages WHERE ${where.join(" AND ")} ORDER BY ${order} LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params,
  );
  return { rows: result.rows, total: Number(count.rows[0]?.count ?? 0) };
}

export async function listLinks(organizationId: string, runId: string): Promise<
  { from_url: string; to_url: string; to_url_key: string; kind: "internal" | "external"; anchor_text: string | null; page_id: string; raw_href: string; rel: string | null }[]
> {
  const result = await pool.query<{
    from_url: string;
    to_url: string;
    to_url_key: string;
    kind: "internal" | "external";
    anchor_text: string | null;
    page_id: string;
    raw_href: string;
    rel: string | null;
  }>(
    "SELECT from_url, to_url, to_url_key, kind, anchor_text, page_id, raw_href, rel FROM page_links WHERE organization_id = $1 AND crawl_run_id = $2",
    [organizationId, runId],
  );
  return result.rows;
}

export async function listImages(organizationId: string, runId: string): Promise<
  { page_url: string; page_id: string; src: string; resolved_url: string | null; alt_attribute_present: boolean; alt_text: string | null; empty_alt: boolean }[]
> {
  const result = await pool.query<{
    page_url: string;
    page_id: string;
    src: string;
    resolved_url: string | null;
    alt_attribute_present: boolean;
    alt_text: string | null;
    empty_alt: boolean;
  }>(
    `SELECT i.page_url, i.page_id, i.src, i.resolved_url, i.alt_attribute_present, i.alt_text, i.empty_alt
     FROM page_images i WHERE i.organization_id = $1 AND i.crawl_run_id = $2`,
    [organizationId, runId],
  );
  return result.rows;
}

export async function pageLinks(organizationId: string, pageId: string) {
  const result = await pool.query(
    "SELECT raw_href, to_url, to_url_key, kind, anchor_text, rel FROM page_links WHERE organization_id = $1 AND page_id = $2 ORDER BY id",
    [organizationId, pageId],
  );
  return result.rows;
}

export async function pageImages(organizationId: string, pageId: string) {
  const result = await pool.query(
    "SELECT src, resolved_url, alt_attribute_present, alt_text, empty_alt FROM page_images WHERE organization_id = $1 AND page_id = $2 ORDER BY id",
    [organizationId, pageId],
  );
  return result.rows;
}

export async function replaceIssues(
  organizationId: string,
  projectId: string,
  runId: string,
  issues: {
    ruleId: string;
    severity: string;
    severityRationale: string;
    summary: string;
    detectionRule: string;
    limitations: string;
    fingerprint: string;
    affectedUrls: string[];
    evidence: unknown;
  }[],
): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("DELETE FROM issues WHERE organization_id = $1 AND crawl_run_id = $2", [organizationId, runId]);
    for (const issue of issues) {
      await client.query(
        `INSERT INTO issues (
           crawl_run_id, organization_id, project_id, rule_id, severity, severity_rationale, summary,
           detection_rule, limitations, fingerprint, affected_urls, evidence
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12::jsonb)
         ON CONFLICT (crawl_run_id, fingerprint) DO NOTHING`,
        [
          runId,
          organizationId,
          projectId,
          issue.ruleId,
          issue.severity,
          issue.severityRationale,
          issue.summary,
          issue.detectionRule,
          issue.limitations,
          issue.fingerprint,
          JSON.stringify(issue.affectedUrls),
          JSON.stringify(issue.evidence),
        ],
      );
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export interface IssueRow {
  id: string;
  crawl_run_id: string;
  organization_id: string;
  project_id: string;
  rule_id: string;
  severity: string;
  severity_rationale: string;
  summary: string;
  detection_rule: string;
  limitations: string;
  fingerprint: string;
  affected_urls: string[];
  evidence: unknown;
  created_at: Date;
  remediation_status: string;
  remediation_note: string | null;
}

export async function listIssues(organizationId: string, runId: string): Promise<IssueRow[]> {
  const result = await pool.query<IssueRow>(
    `SELECT i.*, COALESCE(r.status, 'open') AS remediation_status, r.note AS remediation_note
     FROM issues i
     LEFT JOIN remediations r ON r.project_id = i.project_id AND r.fingerprint = i.fingerprint
     WHERE i.organization_id = $1 AND i.crawl_run_id = $2
     ORDER BY CASE i.severity WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 WHEN 'low' THEN 3 ELSE 4 END, i.summary`,
    [organizationId, runId],
  );
  return result.rows;
}

export async function getIssue(organizationId: string, issueId: string): Promise<IssueRow | null> {
  const result = await pool.query<IssueRow>(
    `SELECT i.*, COALESCE(r.status, 'open') AS remediation_status, r.note AS remediation_note
     FROM issues i
     LEFT JOIN remediations r ON r.project_id = i.project_id AND r.fingerprint = i.fingerprint
     WHERE i.organization_id = $1 AND i.id = $2`,
    [organizationId, issueId],
  );
  return result.rows[0] ?? null;
}

export async function issuesForPage(organizationId: string, runId: string, url: string): Promise<IssueRow[]> {
  const result = await pool.query<IssueRow>(
    `SELECT i.*, COALESCE(r.status, 'open') AS remediation_status, r.note AS remediation_note
     FROM issues i
     LEFT JOIN remediations r ON r.project_id = i.project_id AND r.fingerprint = i.fingerprint
     WHERE i.organization_id = $1 AND i.crawl_run_id = $2 AND i.affected_urls @> jsonb_build_array($3::text)`,
    [organizationId, runId, url],
  );
  return result.rows;
}

export async function upsertRemediation(input: {
  organizationId: string;
  projectId: string;
  fingerprint: string;
  ruleId: string;
  status: string;
  note: string | null;
  userId: string;
}): Promise<void> {
  await pool.query(
    `INSERT INTO remediations (organization_id, project_id, fingerprint, rule_id, status, note, updated_by, updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7, now())
     ON CONFLICT (project_id, fingerprint) DO UPDATE SET
       status = EXCLUDED.status, note = EXCLUDED.note, updated_by = EXCLUDED.updated_by, updated_at = now(), rule_id = EXCLUDED.rule_id`,
    [input.organizationId, input.projectId, input.fingerprint, input.ruleId, input.status, input.note, input.userId],
  );
}

export async function addEvent(
  organizationId: string,
  runId: string,
  level: "debug" | "info" | "warn" | "error",
  message: string,
  context: Record<string, unknown> = {},
): Promise<void> {
  await pool.query(
    `INSERT INTO crawl_events (crawl_run_id, organization_id, level, message, context) VALUES ($1,$2,$3,$4,$5::jsonb)`,
    [runId, organizationId, level, message, JSON.stringify(context)],
  );
}

export async function listEvents(organizationId: string, runId: string) {
  const result = await pool.query(
    "SELECT id, level, message, context, created_at FROM crawl_events WHERE organization_id = $1 AND crawl_run_id = $2 ORDER BY id",
    [organizationId, runId],
  );
  return result.rows;
}

export async function addActivity(input: {
  organizationId: string;
  projectId?: string | null;
  userId?: string | null;
  action: string;
  detail?: Record<string, unknown>;
}): Promise<void> {
  await pool.query(
    `INSERT INTO activity_log (organization_id, project_id, actor_user_id, action, detail)
     VALUES ($1,$2,$3,$4,$5::jsonb)`,
    [
      input.organizationId,
      input.projectId ?? null,
      input.userId ?? null,
      input.action,
      JSON.stringify(input.detail ?? {}),
    ],
  );
}

export async function listActivity(organizationId: string, projectId?: string) {
  if (projectId) {
    const result = await pool.query(
      `SELECT a.*, u.email AS actor_email FROM activity_log a
       LEFT JOIN users u ON u.id = a.actor_user_id
       WHERE a.organization_id = $1 AND a.project_id = $2
       ORDER BY a.created_at DESC LIMIT 200`,
      [organizationId, projectId],
    );
    return result.rows;
  }
  const result = await pool.query(
    `SELECT a.*, u.email AS actor_email FROM activity_log a
     LEFT JOIN users u ON u.id = a.actor_user_id
     WHERE a.organization_id = $1
     ORDER BY a.created_at DESC LIMIT 200`,
    [organizationId],
  );
  return result.rows;
}

export async function hasActivity(organizationId: string, action: string, runId: string): Promise<boolean> {
  const result = await pool.query(
    `SELECT 1 FROM activity_log WHERE organization_id = $1 AND action = $2 AND detail->>'runId' = $3 LIMIT 1`,
    [organizationId, action, runId],
  );
  return (result.rowCount ?? 0) > 0;
}

export interface ScheduleRow {
  id: string;
  organization_id: string;
  project_id: string;
  cron_expression: string;
  enabled: boolean;
  next_run_at: Date | null;
  last_run_at: Date | null;
  last_skip_reason: string | null;
  created_by: string | null;
  created_at: Date;
}

export async function listSchedules(organizationId: string, projectId: string): Promise<ScheduleRow[]> {
  const result = await pool.query<ScheduleRow>(
    "SELECT * FROM schedules WHERE organization_id = $1 AND project_id = $2 ORDER BY created_at DESC",
    [organizationId, projectId],
  );
  return result.rows;
}

export async function insertSchedule(input: {
  organizationId: string;
  projectId: string;
  cron: string;
  nextRunAt: Date;
  userId: string;
}): Promise<string> {
  const result = await pool.query<{ id: string }>(
    `INSERT INTO schedules (organization_id, project_id, cron_expression, enabled, next_run_at, created_by)
     VALUES ($1,$2,$3,true,$4,$5) RETURNING id`,
    [input.organizationId, input.projectId, input.cron, input.nextRunAt, input.userId],
  );
  return result.rows[0]!.id;
}

export async function disableSchedule(organizationId: string, projectId: string, scheduleId: string, reason: string | null): Promise<void> {
  await pool.query(
    `UPDATE schedules SET enabled = false, last_skip_reason = $4
     WHERE organization_id = $1 AND project_id = $2 AND id = $3`,
    [organizationId, projectId, scheduleId, reason],
  );
}

export async function claimDueSchedules(limit = 10): Promise<ScheduleRow[]> {
  const result = await pool.query<ScheduleRow>(
    `WITH due AS (
       SELECT id FROM schedules
       WHERE enabled = true AND next_run_at IS NOT NULL AND next_run_at <= now()
       ORDER BY next_run_at
       LIMIT $1
       FOR UPDATE SKIP LOCKED
     )
     UPDATE schedules s SET last_run_at = now()
     FROM due WHERE s.id = due.id
     RETURNING s.*`,
    [limit],
  );
  return result.rows;
}

export async function setScheduleNext(scheduleId: string, organizationId: string, next: Date): Promise<void> {
  await pool.query(
    "UPDATE schedules SET next_run_at = $3, last_skip_reason = NULL WHERE id = $1 AND organization_id = $2",
    [scheduleId, organizationId, next],
  );
}

export async function beat(service: string, meta: Record<string, unknown>): Promise<void> {
  await pool.query(
    `INSERT INTO service_heartbeats (service, beat_at, meta) VALUES ($1, now(), $2::jsonb)
     ON CONFLICT (service) DO UPDATE SET beat_at = now(), meta = EXCLUDED.meta`,
    [service, JSON.stringify(meta)],
  );
}

export async function workerHeartbeat(): Promise<Date | null> {
  const result = await pool.query<{ beat_at: Date }>(
    "SELECT beat_at FROM service_heartbeats WHERE service = 'worker'",
  );
  return result.rows[0]?.beat_at ?? null;
}

export async function severityCounts(organizationId: string, projectId: string) {
  const result = await pool.query<{ crawl_run_id: string; severity: string; count: string; status: string; incomplete: boolean; created_at: Date }>(
    `SELECT i.crawl_run_id, i.severity, count(*)::text AS count, r.status, r.incomplete, r.created_at
     FROM issues i JOIN crawl_runs r ON r.id = i.crawl_run_id
     WHERE i.organization_id = $1 AND i.project_id = $2
     GROUP BY i.crawl_run_id, i.severity, r.status, r.incomplete, r.created_at
     ORDER BY r.created_at DESC`,
    [organizationId, projectId],
  );
  return result.rows;
}

export async function listMembers(organizationId: string) {
  const result = await pool.query(
    `SELECT u.id, u.email, u.name, m.role FROM memberships m JOIN users u ON u.id = m.user_id
     WHERE m.organization_id = $1 ORDER BY u.email`,
    [organizationId],
  );
  return result.rows as { id: string; email: string; name: string; role: Role }[];
}

export async function truncateAppTables(): Promise<void> {
  await pool.query(`TRUNCATE TABLE
    crawl_events, page_images, page_links, issues, pages, crawl_frontier, crawl_runs,
    remediations, url_inventory, schedules, activity_log, projects, memberships, users,
    organizations, service_heartbeats
    RESTART IDENTITY CASCADE`);
}
