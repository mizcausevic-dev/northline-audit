import { readFile } from "node:fs/promises";
import path from "node:path";
import { randomBytes } from "node:crypto";
import Fastify, { type FastifyReply, type FastifyRequest } from "fastify";
import cookie from "@fastify/cookie";
import formbody from "@fastify/formbody";
import { verifyPassword } from "../auth/password.js";
import { createSession, newCsrf, readSession } from "../auth/session.js";
import { loopbackCrawlsAllowed, nodeEnv, privacyContact } from "../env.js";
import { analyticsSnapshot, searchConsoleSnapshot } from "../integrations/providers.js";
import { safeFetch, screenDestination } from "../net/safe-fetch.js";
import type { CrawlQueue } from "../queue/types.js";
import { nextRunAt, validateCron } from "../schedule/cron.js";
import {
  AUTHORIZATION_STATEMENT,
  defaultSettings,
  scopeFingerprint,
  validateSettings,
  type CrawlSettings,
  type QueryMode,
  type RobotsFailurePolicy,
} from "../settings.js";
import { fingerprintHash, normalizeUrl } from "../url/normalize.js";
import { compareRuns } from "../issues/compare.js";
import {
  addActivity,
  addMembership,
  confirmAuthorization,
  disableSchedule,
  findUserByEmail,
  findUserById,
  getIssue,
  getPage,
  getProject,
  getRun,
  hasActivity,
  insertProject,
  insertRun,
  insertSchedule,
  issuesForPage,
  listActivity,
  listEvents,
  listInventory,
  listIssues,
  listMembers,
  listPages,
  listProjects,
  listRuns,
  listSchedules,
  markDomainVerified,
  markRunQueueFailed,
  membershipsForUser,
  pageImages,
  pageLinks,
  queryPages,
  replaceInventory,
  requestCancel,
  requeueFailed,
  setRunJob,
  setVerificationToken,
  severityCounts,
  updateProjectSettings,
  upsertRemediation,
  workerHeartbeat,
  type Role,
} from "../db/repo.js";
import { toCsv } from "./csv.js";
import { layout, safeTheme } from "./html.js";
import {
  activityView,
  compareView,
  integrationsView,
  inventoryView,
  issueView,
  issuesView,
  loginView,
  membersView,
  messageView,
  newProjectView,
  pageDetailView,
  pagesView,
  privacyView,
  projectView,
  projectsView,
  remediationView,
  reportView,
  runView,
  schedulesView,
  settingsView,
  tokenView,
} from "./views.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const RANK: Record<Role, number> = { viewer: 1, member: 2, admin: 3, owner: 4 };
const loginFailures = new Map<string, { count: number; until: number }>();

interface Ctx {
  user: { id: string; email: string; name: string };
  orgId: string;
  orgName: string;
  role: Role;
  orgs: { id: string; name: string }[];
  csrf: string;
}

export async function buildApp(deps: { queue: CrawlQueue }) {
  const app = Fastify({ logger: false, trustProxy: process.env.TRUST_PROXY === "1" });
  await app.register(cookie);
  await app.register(formbody);
  app.addHook("onSend", async (_request, reply, payload) => {
    reply.header("x-content-type-options", "nosniff");
    reply.header("x-frame-options", "DENY");
    reply.header("referrer-policy", "no-referrer");
    reply.header("x-robots-tag", "noindex");
    reply.header(
      "content-security-policy",
      "default-src 'self'; style-src 'self'; script-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
    );
    reply.header("cache-control", "no-store");
    return payload;
  });

  app.get("/health", async (_request, reply) => {
    try {
      const { pool } = await import("../db/pool.js");
      await pool.query("SELECT 1");
    } catch {
      return reply.code(503).send({ ok: false, service: "web", database: "down" });
    }
    const beat = await workerHeartbeat().catch(() => null);
    const stale = !beat || Date.now() - beat.getTime() > 20_000;
    return {
      ok: true,
      service: "web",
      database: "up",
      workerLastSeenAt: beat ? beat.toISOString() : null,
      workerStale: stale,
      note: "This response is from the web process. It does not mean the crawler worker is running.",
    };
  });

  app.get("/robots.txt", async (_request, reply) => reply.type("text/plain").send("User-agent: *\nDisallow: /\n"));
  app.get("/favicon.svg", async (_request, reply) =>
    reply.type("image/svg+xml").send('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" fill="#0b0c10"/><path d="M6 24 L16 6 L26 24" fill="none" stroke="#66fcf1" stroke-width="3"/></svg>'),
  );
  app.get("/assets/app.css", async (_request, reply) => reply.type("text/css; charset=utf-8").send(await asset("app.css")));
  app.get("/assets/app.js", async (_request, reply) => reply.type("text/javascript; charset=utf-8").send(await asset("app.js")));

  app.get("/login", async (request, reply) => {
    const token = newCsrf();
    setCookie(reply, "nl_csrf", token, true);
    return html(reply, request, loginView(token, null), { title: "Sign in", csrf: token });
  });

  app.post("/login", async (request, reply) => {
    const email = field(request.body, "email").toLowerCase();
    const password = field(request.body, "password");
    const csrf = field(request.body, "_csrf");
    const cookieToken = request.cookies.nl_csrf ?? "";
    if (!csrf || csrf !== cookieToken) return html(reply, request, loginView(cookieToken, "The sign-in form expired. Reload and try again."), { title: "Sign in", csrf: cookieToken, status: 400 });
    const key = `${request.ip}:${email}`;
    const locked = loginFailures.get(key);
    if (locked && locked.until > Date.now()) {
      return html(reply, request, loginView(cookieToken, "Too many sign-in attempts. Wait a few minutes."), { title: "Sign in", csrf: cookieToken, status: 429 });
    }
    const user = await findUserByEmail(email);
    const valid = user ? await verifyPassword(password, user.password_hash) : false;
    if (!user || !valid) {
      const next = { count: (locked?.count ?? 0) + 1, until: 0 };
      if (next.count >= 8) next.until = Date.now() + 5 * 60_000;
      loginFailures.set(key, next);
      return html(reply, request, loginView(cookieToken, "Email or password is wrong."), { title: "Sign in", csrf: cookieToken, status: 401 });
    }
    loginFailures.delete(key);
    const memberships = await membershipsForUser(user.id);
    const first = memberships[0];
    if (!first) return html(reply, request, loginView(cookieToken, "This account has no organization."), { title: "Sign in", csrf: cookieToken, status: 403 });
    const session = createSession(user.id, first.organization_id);
    setCookie(reply, "nl_session", session.token, true);
    return reply.code(303).redirect("/");
  });

  app.post("/logout", async (request, reply) => {
    const ctx = await loadCtx(request);
    if (!ctx || !csrfOk(request, ctx)) return reply.code(400).send("Bad request");
    reply.clearCookie("nl_session", { path: "/" });
    return reply.code(303).redirect("/login");
  });

  app.post("/org", async (request, reply) => {
    const ctx = await requireCtx(request, reply);
    if (!ctx) return;
    if (!csrfOk(request, ctx)) return reply.code(400).type("text/plain; charset=utf-8").send("The form token did not match.");
    const orgId = field(request.body, "organizationId");
    if (!ctx.orgs.some((org) => org.id === orgId)) return reply.code(404).send("Not found");
    const user = await findUserById(ctx.user.id);
    if (!user) return reply.code(401).send("Sign in");
    const session = createSession(user.id, orgId);
    setCookie(reply, "nl_session", session.token, true);
    return reply.code(303).redirect("/");
  });

  app.get("/", async (request, reply) => {
    const ctx = await requireCtx(request, reply);
    if (!ctx) return;
    const projects = await listProjects(ctx.orgId);
    return page(reply, request, ctx, "Projects", projectsView(projects.map((project) => ({
      id: project.id,
      name: project.name,
      origin: project.origin,
      verified: Boolean(project.domain_verified_at),
      authorized: Boolean(project.authorization_confirmed_at),
    }))));
  });

  app.get("/projects/new", async (request, reply) => {
    const ctx = await requireRole(request, reply, "admin");
    if (!ctx) return;
    return page(reply, request, ctx, "New project", newProjectView(ctx.csrf, null));
  });

  app.post("/projects", async (request, reply) => {
    const ctx = await requireRole(request, reply, "admin");
    if (!ctx) return;
    if (!csrfOk(request, ctx)) return reply.code(400).type("text/plain; charset=utf-8").send("The form token did not match.");
    const name = field(request.body, "name").trim();
    const seedRaw = field(request.body, "seedUrl").trim();
    if (!name || name.length > 120) return page(reply, request, ctx, "New project", newProjectView(ctx.csrf, "Name is required."), 400);
    let normalized;
    try {
      normalized = normalizeUrl(seedRaw, undefined, defaultSettings());
    } catch {
      return page(reply, request, ctx, "New project", newProjectView(ctx.csrf, "Seed URL is not a valid absolute URL."), 400);
    }
    const screened = await screenDestination(normalized.href, loopbackCrawlsAllowed());
    if (!screened.ok) return page(reply, request, ctx, "New project", newProjectView(ctx.csrf, `Seed URL was rejected (${screened.error}).`), 400);
    const id = await insertProject({
      organizationId: ctx.orgId,
      name,
      seedUrl: normalized.href,
      origin: normalized.origin,
      settings: defaultSettings(),
    });
    await addActivity({ organizationId: ctx.orgId, projectId: id, userId: ctx.user.id, action: "project.created", detail: { origin: normalized.origin } });
    return reply.code(303).redirect(`/projects/${id}`);
  });

  app.get("/projects/:id", async (request, reply) => {
    const ctx = await requireCtx(request, reply);
    if (!ctx) return;
    const project = await projectOr404(ctx, request, reply);
    if (!project) return;
    const runs = await listRuns(ctx.orgId, project.id);
    const counts = await severityCounts(ctx.orgId, project.id);
    const trends = new Map<string, { runId: string; createdAt: string; status: string; incomplete: boolean; counts: Record<string, number> }>();
    for (const row of counts) {
      const current = trends.get(row.crawl_run_id) ?? {
        runId: row.crawl_run_id,
        createdAt: row.created_at.toISOString(),
        status: row.status,
        incomplete: row.incomplete,
        counts: {},
      };
      current.counts[row.severity] = Number(row.count);
      trends.set(row.crawl_run_id, current);
    }
    return page(reply, request, ctx, project.name, projectView({
      project,
      runs,
      trends: [...trends.values()],
      csrf: ctx.csrf,
      canCrawl: allows(ctx.role, "member"),
    }));
  });

  app.post("/projects/:id/crawls", async (request, reply) => {
    const ctx = await requireRole(request, reply, "member");
    if (!ctx) return;
    if (!csrfOk(request, ctx)) return reply.code(400).type("text/plain; charset=utf-8").send("The form token did not match.");
    const project = await projectOr404(ctx, request, reply);
    if (!project) return;
    if (!project.authorization_confirmed_at) return page(reply, request, ctx, project.name, messageView("Authorization required", "Store the authorization confirmation before queueing a crawl."), 400);
    const errors = validateSettings(project.settings, { domainVerified: Boolean(project.domain_verified_at), scheduled: false });
    if (errors.length) return page(reply, request, ctx, project.name, messageView("Settings are not crawlable", errors.join(" ")), 400);
    let seed;
    try {
      seed = normalizeUrl(project.seed_url, undefined, project.settings);
    } catch {
      return page(reply, request, ctx, project.name, messageView("Seed URL is invalid", "Update the project seed."), 400);
    }
    const runId = await insertRun({
      organizationId: ctx.orgId,
      projectId: project.id,
      trigger: "manual",
      config: { seedUrl: seed.href, origin: project.origin, settings: project.settings },
      scopeFingerprint: fingerprintHash(scopeFingerprint(project.origin, project.settings)),
      createdBy: ctx.user.id,
    });
    try {
      const jobId = await deps.queue.publish(runId);
      await setRunJob(ctx.orgId, runId, jobId);
      if (!jobId) await markRunQueueFailed(ctx.orgId, runId, "queue_rejected");
    } catch (error) {
      await markRunQueueFailed(ctx.orgId, runId, error instanceof Error ? error.message : "queue_unavailable");
    }
    await addActivity({ organizationId: ctx.orgId, projectId: project.id, userId: ctx.user.id, action: "crawl.queued", detail: { runId, trigger: "manual" } });
    return reply.code(303).redirect(`/projects/${project.id}/crawls/${runId}`);
  });

  app.get("/projects/:id/settings", async (request, reply) => renderSettings(request, reply));
  app.post("/projects/:id/settings", async (request, reply) => {
    const ctx = await requireRole(request, reply, "admin");
    if (!ctx) return;
    if (!csrfOk(request, ctx)) return reply.code(400).type("text/plain; charset=utf-8").send("The form token did not match.");
    const project = await projectOr404(ctx, request, reply);
    if (!project) return;
    const settings = settingsFromBody(request.body);
    const errors = validateSettings(settings, { domainVerified: Boolean(project.domain_verified_at), scheduled: false });
    if (errors.length) {
      return page(reply, request, ctx, "Settings", settingsView({
        projectId: project.id, settings, authorized: Boolean(project.authorization_confirmed_at),
        verified: Boolean(project.domain_verified_at), csrf: ctx.csrf, error: errors.join(" "), canEdit: true,
      }), 400);
    }
    await updateProjectSettings(ctx.orgId, project.id, settings);
    await addActivity({ organizationId: ctx.orgId, projectId: project.id, userId: ctx.user.id, action: "project.settings_updated", detail: { queryMode: settings.queryMode, maxPages: settings.maxPages } });
    return reply.code(303).redirect(`/projects/${project.id}/settings`);
  });

  app.post("/projects/:id/authorize", async (request, reply) => {
    const ctx = await requireRole(request, reply, "admin");
    if (!ctx) return;
    if (!csrfOk(request, ctx)) return reply.code(400).type("text/plain; charset=utf-8").send("The form token did not match.");
    const project = await projectOr404(ctx, request, reply);
    if (!project) return;
    if (field(request.body, "confirm") !== "yes") return page(reply, request, ctx, "Settings", messageView("Confirmation missing", "Check the authorization statement to store it."), 400);
    await confirmAuthorization(ctx.orgId, project.id, ctx.user.id, AUTHORIZATION_STATEMENT);
    await addActivity({ organizationId: ctx.orgId, projectId: project.id, userId: ctx.user.id, action: "project.authorized", detail: {} });
    return reply.code(303).redirect(`/projects/${project.id}/settings`);
  });

  app.post("/projects/:id/verification-token", async (request, reply) => {
    const ctx = await requireRole(request, reply, "admin");
    if (!ctx) return;
    if (!csrfOk(request, ctx)) return reply.code(400).type("text/plain; charset=utf-8").send("The form token did not match.");
    const project = await projectOr404(ctx, request, reply);
    if (!project) return;
    const token = randomBytes(16).toString("hex");
    await setVerificationToken(ctx.orgId, project.id, token);
    await addActivity({ organizationId: ctx.orgId, projectId: project.id, userId: ctx.user.id, action: "project.verification_token_created", detail: { tokenStored: true } });
    return page(reply, request, ctx, "Verification token", tokenView(project.id, token));
  });

  app.post("/projects/:id/verify", async (request, reply) => {
    const ctx = await requireRole(request, reply, "admin");
    if (!ctx) return;
    if (!csrfOk(request, ctx)) return reply.code(400).type("text/plain; charset=utf-8").send("The form token did not match.");
    const project = await projectOr404(ctx, request, reply);
    if (!project) return;
    if (!project.verification_token) return page(reply, request, ctx, "Verification", messageView("No token", "Generate a token first."), 400);
    const target = new URL("/.well-known/northline-verify.txt", project.origin).href;
    const response = await safeFetch(target, {
      userAgent: project.settings.userAgent,
      timeoutMs: project.settings.timeoutMs,
      maxBytes: 256,
      allowLoopback: loopbackCrawlsAllowed(),
    });
    const type = response.ok ? response.headers["content-type"] ?? "" : "";
    const body = response.ok ? response.body.toString("utf8").trim() : "";
    const ok = response.ok && response.status === 200 && !response.truncated && body === project.verification_token && (type === "" || type.startsWith("text/plain"));
    if (!ok) {
      await addActivity({ organizationId: ctx.orgId, projectId: project.id, userId: ctx.user.id, action: "project.domain_verification_failed", detail: { status: response.ok ? response.status : response.error } });
      return page(reply, request, ctx, "Verification", messageView("Verification failed", "The well-known file did not match the current token as text/plain."), 400);
    }
    await markDomainVerified(ctx.orgId, project.id, ctx.user.id);
    await addActivity({ organizationId: ctx.orgId, projectId: project.id, userId: ctx.user.id, action: "project.domain_verified", detail: {} });
    return reply.code(303).redirect(`/projects/${project.id}/settings`);
  });

  app.get("/projects/:id/inventory", async (request, reply) => {
    const ctx = await requireCtx(request, reply);
    if (!ctx) return;
    const project = await projectOr404(ctx, request, reply);
    if (!project) return;
    const rows = await listInventory(ctx.orgId, project.id);
    return page(reply, request, ctx, "Inventory", inventoryView(project.id, rows.map((row) => row.url), ctx.csrf, allows(ctx.role, "admin"), null));
  });

  app.post("/projects/:id/inventory", async (request, reply) => {
    const ctx = await requireRole(request, reply, "admin");
    if (!ctx) return;
    if (!csrfOk(request, ctx)) return reply.code(400).type("text/plain; charset=utf-8").send("The form token did not match.");
    const project = await projectOr404(ctx, request, reply);
    if (!project) return;
    const lines = field(request.body, "urls").split(/\r?\n/).map((line) => line.trim()).filter(Boolean).slice(0, 5000);
    const rows: { url: string; urlKey: string }[] = [];
    for (const line of lines) {
      try {
        const normalized = normalizeUrl(line, undefined, project.settings);
        if (normalized.origin !== project.origin) continue;
        rows.push({ url: normalized.href, urlKey: normalized.key });
      } catch {
        continue;
      }
    }
    await replaceInventory(ctx.orgId, project.id, rows);
    await addActivity({ organizationId: ctx.orgId, projectId: project.id, userId: ctx.user.id, action: "project.inventory_replaced", detail: { count: rows.length, ignored: lines.length - rows.length } });
    return page(reply, request, ctx, "Inventory", inventoryView(project.id, rows.map((row) => row.url), ctx.csrf, true, `Stored ${rows.length} same-origin URLs.`));
  });

  app.get("/projects/:id/schedules", async (request, reply) => renderSchedules(request, reply, null));
  app.post("/projects/:id/schedules", async (request, reply) => {
    const ctx = await requireRole(request, reply, "admin");
    if (!ctx) return;
    if (!csrfOk(request, ctx)) return reply.code(400).type("text/plain; charset=utf-8").send("The form token did not match.");
    const project = await projectOr404(ctx, request, reply);
    if (!project) return;
    if (!project.authorization_confirmed_at || !project.domain_verified_at) {
      return renderSchedules(request, reply, "Schedules require stored authorization and a verified domain.", 400);
    }
    const cron = field(request.body, "cron").trim();
    const cronError = validateCron(cron);
    if (cronError) return renderSchedules(request, reply, cronError, 400);
    const errors = validateSettings(project.settings, { domainVerified: true, scheduled: true });
    if (errors.length) return renderSchedules(request, reply, errors.join(" "), 400);
    await insertSchedule({ organizationId: ctx.orgId, projectId: project.id, cron, nextRunAt: nextRunAt(cron, new Date()), userId: ctx.user.id });
    await addActivity({ organizationId: ctx.orgId, projectId: project.id, userId: ctx.user.id, action: "project.schedule_saved", detail: { cron } });
    return reply.code(303).redirect(`/projects/${project.id}/schedules`);
  });

  app.post("/projects/:id/schedules/:scheduleId/disable", async (request, reply) => {
    const ctx = await requireRole(request, reply, "admin");
    if (!ctx) return;
    if (!csrfOk(request, ctx)) return reply.code(400).type("text/plain; charset=utf-8").send("The form token did not match.");
    const project = await projectOr404(ctx, request, reply);
    if (!project) return;
    const scheduleId = param(request, "scheduleId");
    if (!UUID.test(scheduleId)) return notFound(reply, request, ctx);
    await disableSchedule(ctx.orgId, project.id, scheduleId, "disabled_by_user");
    return reply.code(303).redirect(`/projects/${project.id}/schedules`);
  });

  app.get("/projects/:id/crawls/:runId", async (request, reply) => {
    const loaded = await loadRun(request, reply);
    if (!loaded) return;
    const events = await listEvents(loaded.ctx.orgId, loaded.run.id);
    return page(reply, request, loaded.ctx, "Crawl", runView({
      projectId: loaded.project.id,
      run: loaded.run,
      events: events as { level: string; message: string; created_at: Date }[],
      csrf: loaded.ctx.csrf,
      canControl: allows(loaded.ctx.role, "member"),
    }));
  });

  app.get("/projects/:id/crawls/:runId.json", async (request, reply) => {
    const loaded = await loadRun(request, reply);
    if (!loaded) return;
    const terminal = ["cancelled", "completed", "completed_limited", "failed"].includes(loaded.run.status);
    return {
      status: loaded.run.status,
      incomplete: loaded.run.incomplete,
      pagesFetched: loaded.run.pages_fetched,
      pagesSkipped: loaded.run.pages_skipped,
      pagesFailed: loaded.run.pages_failed,
      queueDepth: loaded.run.queue_depth,
      terminal,
    };
  });

  app.post("/projects/:id/crawls/:runId/cancel", async (request, reply) => {
    const loaded = await loadRun(request, reply, "member");
    if (!loaded) return;
    if (!csrfOk(request, loaded.ctx)) return reply.code(400).type("text/plain; charset=utf-8").send("The form token did not match.");
    await requestCancel(loaded.ctx.orgId, loaded.run.id);
    await addActivity({ organizationId: loaded.ctx.orgId, projectId: loaded.project.id, userId: loaded.ctx.user.id, action: "crawl.cancel_requested", detail: { runId: loaded.run.id } });
    return reply.code(303).redirect(`/projects/${loaded.project.id}/crawls/${loaded.run.id}`);
  });

  app.post("/projects/:id/crawls/:runId/retry", async (request, reply) => {
    const loaded = await loadRun(request, reply, "member");
    if (!loaded) return;
    if (!csrfOk(request, loaded.ctx)) return reply.code(400).type("text/plain; charset=utf-8").send("The form token did not match.");
    const ok = await requeueFailed(loaded.ctx.orgId, loaded.run.id);
    if (!ok) return notFound(reply, request, loaded.ctx);
    try {
      const jobId = await deps.queue.publish(loaded.run.id);
      await setRunJob(loaded.ctx.orgId, loaded.run.id, jobId);
      if (!jobId) await markRunQueueFailed(loaded.ctx.orgId, loaded.run.id, "queue_rejected");
    } catch (error) {
      await markRunQueueFailed(loaded.ctx.orgId, loaded.run.id, error instanceof Error ? error.message : "queue_unavailable");
    }
    await addActivity({ organizationId: loaded.ctx.orgId, projectId: loaded.project.id, userId: loaded.ctx.user.id, action: "crawl.retry_queued", detail: { runId: loaded.run.id } });
    return reply.code(303).redirect(`/projects/${loaded.project.id}/crawls/${loaded.run.id}`);
  });

  app.get("/projects/:id/crawls/:runId/pages", async (request, reply) => {
    const loaded = await loadRun(request, reply);
    if (!loaded) return;
    const query = request.query as Record<string, string | undefined>;
    const pageNumber = Math.max(1, Number(query.page ?? 1) || 1);
    const result = await queryPages(loaded.ctx.orgId, loaded.run.id, {
      q: query.q,
      status: query.status,
      sort: query.sort,
      page: pageNumber,
      pageSize: 25,
    });
    return page(reply, request, loaded.ctx, "Pages", pagesView({
      projectId: loaded.project.id,
      runId: loaded.run.id,
      rows: result.rows,
      total: result.total,
      page: pageNumber,
      pageSize: 25,
      query: { q: query.q ?? "", status: query.status ?? "", sort: query.sort ?? "url_asc" },
    }));
  });

  app.get("/projects/:id/crawls/:runId/pages/:pageId", async (request, reply) => {
    const loaded = await loadRun(request, reply);
    if (!loaded) return;
    const pageId = param(request, "pageId");
    if (!UUID.test(pageId)) return notFound(reply, request, loaded.ctx);
    const row = await getPage(loaded.ctx.orgId, loaded.run.id, pageId);
    if (!row) return notFound(reply, request, loaded.ctx);
    const [links, images, related] = await Promise.all([
      pageLinks(loaded.ctx.orgId, row.id),
      pageImages(loaded.ctx.orgId, row.id),
      issuesForPage(loaded.ctx.orgId, loaded.run.id, row.requested_url),
    ]);
    await addActivity({ organizationId: loaded.ctx.orgId, projectId: loaded.project.id, userId: loaded.ctx.user.id, action: "content_engagement_click", detail: { runId: loaded.run.id, pageId, cta_target: "page_inspector" } });
    return page(reply, request, loaded.ctx, "Page", pageDetailView({
      projectId: loaded.project.id,
      runId: loaded.run.id,
      page: row as unknown as Record<string, unknown>,
      links: links as Record<string, unknown>[],
      images: images as Record<string, unknown>[],
      issues: related,
    }));
  });

  app.get("/projects/:id/crawls/:runId/issues", async (request, reply) => {
    const loaded = await loadRun(request, reply);
    if (!loaded) return;
    const issues = await listIssues(loaded.ctx.orgId, loaded.run.id);
    const terminal = ["cancelled", "completed", "completed_limited", "failed"].includes(loaded.run.status);
    if (terminal && !(await hasActivity(loaded.ctx.orgId, "tool_complete", loaded.run.id))) {
      await addActivity({ organizationId: loaded.ctx.orgId, projectId: loaded.project.id, userId: loaded.ctx.user.id, action: "tool_complete", detail: { runId: loaded.run.id, content_type: "issue_list" } });
    }
    return page(reply, request, loaded.ctx, "Issues", issuesView({
      projectId: loaded.project.id,
      runId: loaded.run.id,
      issues,
      canExport: allows(loaded.ctx.role, "member"),
    }));
  });

  app.get("/projects/:id/crawls/:runId/issues/:issueId", async (request, reply) => {
    const loaded = await loadRun(request, reply);
    if (!loaded) return;
    const issueId = param(request, "issueId");
    if (!UUID.test(issueId)) return notFound(reply, request, loaded.ctx);
    const issue = await getIssue(loaded.ctx.orgId, issueId);
    if (!issue || issue.crawl_run_id !== loaded.run.id) return notFound(reply, request, loaded.ctx);
    return page(reply, request, loaded.ctx, issue.rule_id, issueView({ projectId: loaded.project.id, issue, csrf: loaded.ctx.csrf, canEdit: allows(loaded.ctx.role, "member") }));
  });

  app.post("/projects/:id/remediations", async (request, reply) => {
    const ctx = await requireRole(request, reply, "member");
    if (!ctx) return;
    if (!csrfOk(request, ctx)) return reply.code(400).type("text/plain; charset=utf-8").send("The form token did not match.");
    const project = await projectOr404(ctx, request, reply);
    if (!project) return;
    const status = field(request.body, "status");
    if (!["open", "in_progress", "fixed", "accepted"].includes(status)) return reply.code(400).send("Bad status");
    const fingerprint = field(request.body, "fingerprint");
    const ruleId = field(request.body, "ruleId");
    if (!fingerprint || !ruleId) return reply.code(400).send("Missing fingerprint");
    await upsertRemediation({
      organizationId: ctx.orgId,
      projectId: project.id,
      fingerprint,
      ruleId,
      status,
      note: field(request.body, "note").slice(0, 2000) || null,
      userId: ctx.user.id,
    });
    await addActivity({ organizationId: ctx.orgId, projectId: project.id, userId: ctx.user.id, action: "issue.remediation_updated", detail: { fingerprint, status, ruleId } });
    const fallback = `/projects/${project.id}/remediation`;
    return reply.code(303).redirect(safeReturn(field(request.body, "returnTo"), fallback));
  });

  app.get("/projects/:id/remediation", async (request, reply) => {
    const ctx = await requireCtx(request, reply);
    if (!ctx) return;
    const project = await projectOr404(ctx, request, reply);
    if (!project) return;
    const runs = await listRuns(ctx.orgId, project.id);
    const latest = runs.find((run) => ["completed", "completed_limited", "cancelled", "failed"].includes(run.status)) ?? runs[0];
    const issues = latest ? await listIssues(ctx.orgId, latest.id) : [];
    return page(reply, request, ctx, "Remediation", remediationView(project.id, issues));
  });

  app.get("/projects/:id/compare", async (request, reply) => {
    const ctx = await requireCtx(request, reply);
    if (!ctx) return;
    const project = await projectOr404(ctx, request, reply);
    if (!project) return;
    const runs = await listRuns(ctx.orgId, project.id);
    const query = request.query as { a?: string; b?: string };
    let result = null;
    if (query.a && query.b && UUID.test(query.a) && UUID.test(query.b)) {
      const left = runs.find((run) => run.id === query.a);
      const right = runs.find((run) => run.id === query.b);
      if (left && right) {
        const [leftPages, rightPages] = await Promise.all([listPages(ctx.orgId, left.id), listPages(ctx.orgId, right.id)]);
        result = compareRuns(toCompare(left, leftPages), toCompare(right, rightPages));
        await addActivity({ organizationId: ctx.orgId, projectId: project.id, userId: ctx.user.id, action: "content_engagement_click", detail: { cta_target: "compare", runA: left.id, runB: right.id } });
      }
    }
    return page(reply, request, ctx, "Compare", compareView({
      projectId: project.id,
      runs,
      result,
      selectedA: query.a ?? "",
      selectedB: query.b ?? "",
    }));
  });

  app.get("/projects/:id/crawls/:runId/report", async (request, reply) => {
    const loaded = await loadRun(request, reply);
    if (!loaded) return;
    const [issues, pages] = await Promise.all([listIssues(loaded.ctx.orgId, loaded.run.id), listPages(loaded.ctx.orgId, loaded.run.id)]);
    await addActivity({ organizationId: loaded.ctx.orgId, projectId: loaded.project.id, userId: loaded.ctx.user.id, action: "self_serve_cta_click", detail: { cta_target: "printable_report", runId: loaded.run.id } });
    return page(reply, request, loaded.ctx, "Report", reportView({
      projectName: loaded.project.name,
      origin: loaded.project.origin,
      run: loaded.run,
      issues,
      pageCount: pages.length,
    }));
  });

  app.get("/projects/:id/crawls/:runId/issues.csv", async (request, reply) => {
    const loaded = await loadRun(request, reply, "member");
    if (!loaded) return;
    const issues = await listIssues(loaded.ctx.orgId, loaded.run.id);
    const rows = [["rule", "severity", "summary", "affected_urls", "remediation_status", "limitations", "evidence"], ...issues.map((issue) => [
      issue.rule_id, issue.severity, issue.summary, issue.affected_urls.join(" | "), issue.remediation_status, issue.limitations, JSON.stringify(issue.evidence),
    ])];
    await addActivity({ organizationId: loaded.ctx.orgId, projectId: loaded.project.id, userId: loaded.ctx.user.id, action: "self_serve_cta_click", detail: { cta_target: "issues_csv", runId: loaded.run.id } });
    return reply.type("text/csv; charset=utf-8").header("content-disposition", "attachment; filename=issues.csv").send(toCsv(rows));
  });

  app.get("/projects/:id/crawls/:runId/pages.csv", async (request, reply) => {
    const loaded = await loadRun(request, reply, "member");
    if (!loaded) return;
    const pages = await listPages(loaded.ctx.orgId, loaded.run.id);
    const rows = [["requested_url", "final_url", "status", "title", "meta_description", "canonical", "meta_robots", "x_robots_tag", "fetch_error", "skip_reason", "fetch_ms"], ...pages.map((item) => [
      item.requested_url, item.final_url ?? "", item.status_code == null ? "" : String(item.status_code), item.title ?? "", item.meta_description ?? "", item.canonical_url ?? "", item.meta_robots ?? "", item.x_robots_tag ?? "", item.fetch_error ?? "", item.skip_reason ?? "", item.fetch_ms == null ? "" : String(item.fetch_ms),
    ])];
    await addActivity({ organizationId: loaded.ctx.orgId, projectId: loaded.project.id, userId: loaded.ctx.user.id, action: "self_serve_cta_click", detail: { cta_target: "pages_csv", runId: loaded.run.id } });
    return reply.type("text/csv; charset=utf-8").header("content-disposition", "attachment; filename=pages.csv").send(toCsv(rows));
  });

  app.get("/projects/:id/activity", async (request, reply) => {
    const ctx = await requireCtx(request, reply);
    if (!ctx) return;
    const project = await projectOr404(ctx, request, reply);
    if (!project) return;
    const rows = await listActivity(ctx.orgId, project.id);
    return page(reply, request, ctx, "Activity", activityView(rows as { created_at: Date; action: string; actor_email: string | null; detail: unknown }[], project.id));
  });

  app.get("/activity", async (request, reply) => {
    const ctx = await requireCtx(request, reply);
    if (!ctx) return;
    const rows = await listActivity(ctx.orgId);
    return page(reply, request, ctx, "Activity", activityView(rows as { created_at: Date; action: string; actor_email: string | null; detail: unknown }[]));
  });

  app.get("/members", async (request, reply) => renderMembers(request, reply, null));
  app.post("/members", async (request, reply) => {
    const ctx = await requireRole(request, reply, "owner");
    if (!ctx) return;
    if (!csrfOk(request, ctx)) return reply.code(400).type("text/plain; charset=utf-8").send("The form token did not match.");
    const email = field(request.body, "email").toLowerCase();
    const role = field(request.body, "role") as Role;
    if (!["owner", "admin", "member", "viewer"].includes(role)) return renderMembers(request, reply, "Unknown role.", 400);
    const user = await findUserByEmail(email);
    if (!user) return renderMembers(request, reply, "No account uses that email. Northline does not send an invitation.", 404);
    const members = await listMembers(ctx.orgId);
    const owners = members.filter((member) => member.role === "owner");
    const existing = members.find((member) => member.id === user.id);
    if (existing?.role === "owner" && role !== "owner" && owners.length < 2) {
      return renderMembers(request, reply, "The organization needs at least one owner.", 400);
    }
    await addMembership(ctx.orgId, user.id, role);
    await addActivity({ organizationId: ctx.orgId, userId: ctx.user.id, action: "org.member_added", detail: { email, role } });
    return reply.code(303).redirect("/members");
  });

  app.get("/integrations", async (request, reply) => {
    const ctx = await requireCtx(request, reply);
    if (!ctx) return;
    return page(reply, request, ctx, "Integrations", integrationsView(searchConsoleSnapshot(), analyticsSnapshot()));
  });

  app.get("/privacy", async (request, reply) => {
    const ctx = await loadCtx(request);
    const body = privacyView(privacyContact());
    if (!ctx) return html(reply, request, body, { title: "Privacy", csrf: "" });
    return page(reply, request, ctx, "Privacy", body);
  });

  app.setNotFoundHandler(async (request, reply) => {
    const ctx = await loadCtx(request);
    if (!ctx) return html(reply, request, messageView("Not found", "That page is not available."), { title: "Not found", csrf: "", status: 404 });
    return notFound(reply, request, ctx);
  });

  return app;

  async function renderSettings(request: FastifyRequest, reply: FastifyReply, error: string | null = null, status = 200) {
    const ctx = await requireCtx(request, reply);
    if (!ctx) return;
    const project = await projectOr404(ctx, request, reply);
    if (!project) return;
    return page(reply, request, ctx, "Settings", settingsView({
      projectId: project.id,
      settings: project.settings,
      authorized: Boolean(project.authorization_confirmed_at),
      verified: Boolean(project.domain_verified_at),
      csrf: ctx.csrf,
      error,
      canEdit: allows(ctx.role, "admin"),
    }), status);
  }

  async function renderSchedules(request: FastifyRequest, reply: FastifyReply, error: string | null, status = 200) {
    const ctx = await requireCtx(request, reply);
    if (!ctx) return;
    const project = await projectOr404(ctx, request, reply);
    if (!project) return;
    const schedules = await listSchedules(ctx.orgId, project.id);
    return page(reply, request, ctx, "Schedules", schedulesView({
      projectId: project.id,
      schedules,
      csrf: ctx.csrf,
      canEdit: allows(ctx.role, "admin"),
      error,
    }), status);
  }

  async function renderMembers(request: FastifyRequest, reply: FastifyReply, error: string | null, status = 200) {
    const ctx = await requireCtx(request, reply);
    if (!ctx) return;
    const members = await listMembers(ctx.orgId);
    return page(reply, request, ctx, "Members", membersView(members, ctx.csrf, allows(ctx.role, "owner"), error), status);
  }

  async function loadRun(request: FastifyRequest, reply: FastifyReply, minimum?: Role) {
    const ctx = minimum ? await requireRole(request, reply, minimum) : await requireCtx(request, reply);
    if (!ctx) return null;
    const project = await projectOr404(ctx, request, reply);
    if (!project) return null;
    const runId = param(request, "runId");
    if (!UUID.test(runId)) {
      await notFound(reply, request, ctx);
      return null;
    }
    const run = await getRun(ctx.orgId, runId);
    if (!run || run.project_id !== project.id) {
      await notFound(reply, request, ctx);
      return null;
    }
    return { ctx, project, run };
  }
}

function allows(role: Role, minimum: Role): boolean {
  return RANK[role] >= RANK[minimum];
}

function field(body: unknown, name: string): string {
  if (!body || typeof body !== "object") return "";
  const value = (body as Record<string, unknown>)[name];
  return typeof value === "string" ? value : "";
}

function param(request: FastifyRequest, name: string): string {
  const value = (request.params as Record<string, unknown>)[name];
  return typeof value === "string" ? value : "";
}

function csrfOk(request: FastifyRequest, ctx: Ctx): boolean {
  return field(request.body, "_csrf") === ctx.csrf;
}

function settingsFromBody(body: unknown): CrawlSettings {
  const base = defaultSettings();
  const queryMode = field(body, "queryMode") as QueryMode;
  const robotsFailurePolicy = field(body, "robotsFailurePolicy") as RobotsFailurePolicy;
  return {
    ...base,
    maxPages: Number(field(body, "maxPages")),
    maxDepth: Number(field(body, "maxDepth")),
    concurrency: Number(field(body, "concurrency")),
    perOriginDelayMs: Number(field(body, "perOriginDelayMs")),
    timeoutMs: Number(field(body, "timeoutMs")),
    maxResponseBytes: Number(field(body, "maxResponseBytes")),
    maxRedirects: Number(field(body, "maxRedirects")),
    userAgent: field(body, "userAgent"),
    queryMode: queryMode || base.queryMode,
    stripParams: field(body, "stripParams").split(",").map((item) => item.trim()).filter(Boolean),
    exclusions: field(body, "exclusions").split(/\r?\n/).map((item) => item.trim()).filter(Boolean),
    robotsFailurePolicy: robotsFailurePolicy || base.robotsFailurePolicy,
    renderJavaScript: false,
  };
}

async function loadCtx(request: FastifyRequest): Promise<Ctx | null> {
  const session = readSession(request.cookies.nl_session);
  if (!session) return null;
  const user = await findUserById(session.uid);
  if (!user) return null;
  const memberships = await membershipsForUser(user.id);
  const current = memberships.find((item) => item.organization_id === session.oid);
  if (!current) return null;
  return {
    user: { id: user.id, email: user.email, name: user.name },
    orgId: current.organization_id,
    orgName: current.organization_name,
    role: current.role,
    orgs: memberships.map((item) => ({ id: item.organization_id, name: item.organization_name })),
    csrf: session.csrf,
  };
}

async function requireCtx(request: FastifyRequest, reply: FastifyReply): Promise<Ctx | null> {
  const ctx = await loadCtx(request);
  if (!ctx) {
    await reply.code(303).redirect("/login");
    return null;
  }
  return ctx;
}

async function requireRole(request: FastifyRequest, reply: FastifyReply, minimum: Role): Promise<Ctx | null> {
  const ctx = await requireCtx(request, reply);
  if (!ctx) return null;
  if (!allows(ctx.role, minimum)) {
    await page(reply, request, ctx, "Not allowed", messageView("Not allowed", "Your role cannot do that."), 403);
    return null;
  }
  return ctx;
}

async function projectOr404(ctx: Ctx, request: FastifyRequest, reply: FastifyReply) {
  const id = param(request, "id");
  if (!UUID.test(id)) {
    await notFound(reply, request, ctx);
    return null;
  }
  const project = await getProject(ctx.orgId, id);
  if (!project) {
    await notFound(reply, request, ctx);
    return null;
  }
  return project;
}

async function notFound(reply: FastifyReply, request: FastifyRequest, ctx: Ctx) {
  return page(reply, request, ctx, "Not found", messageView("Not found", "That record is not in this organization."), 404);
}

async function page(reply: FastifyReply, request: FastifyRequest, ctx: Ctx, title: string, body: string, status = 200) {
  const beat = await workerHeartbeat().catch(() => null);
  const stale = !beat || Date.now() - beat.getTime() > 20_000;
  return html(reply, request, body, { title, csrf: ctx.csrf, status, ctx, workerStale: stale });
}

function html(
  reply: FastifyReply,
  request: FastifyRequest,
  body: string,
  opts: { title: string; csrf: string; status?: number; ctx?: Ctx; workerStale?: boolean },
) {
  const theme = safeTheme(request.cookies.nl_theme);
  const document = layout({
    title: opts.title,
    theme,
    csrf: opts.csrf,
    body,
    workerStale: opts.workerStale,
    user: opts.ctx ? { name: opts.ctx.user.name, email: opts.ctx.user.email, org: opts.ctx.orgName, role: opts.ctx.role, orgs: opts.ctx.orgs } : undefined,
  });
  return reply.code(opts.status ?? 200).type("text/html; charset=utf-8").send(document);
}

function setCookie(reply: FastifyReply, name: string, value: string, httpOnly: boolean) {
  reply.setCookie(name, value, {
    httpOnly,
    sameSite: "lax",
    path: "/",
    secure: nodeEnv() === "production",
    maxAge: 60 * 60 * 24 * 7,
  });
}

function safeReturn(value: string, fallback: string): string {
  if (value.startsWith("/") && !value.startsWith("//") && !value.includes("://") && !value.includes("\\")) return value;
  return fallback;
}

function toCompare(run: { id: string; status: string; incomplete: boolean; incomplete_reason: string | null; scope_fingerprint: string; robots_status: string | null; config: { settings: CrawlSettings } }, pages: Awaited<ReturnType<typeof listPages>>) {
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
    pages: pages.map((item) => ({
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
    })),
  };
}

async function asset(name: string): Promise<Buffer> {
  const local = new URL(`./public/${name}`, import.meta.url);
  try {
    return await readFile(local);
  } catch {
    return readFile(path.join(process.cwd(), "src/web/public", name));
  }
}

