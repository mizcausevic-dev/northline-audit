import { hashPassword } from "../src/auth/password.js";
import { buildApp } from "../src/web/app.js";
import { migrate } from "../src/db/migrate.js";
import { pool } from "../src/db/pool.js";
import { addMembership, createOrganization, createUser, truncateAppTables } from "../src/db/repo.js";
import type { CrawlQueue } from "../src/queue/types.js";

export async function resetDb(): Promise<void> {
  await migrate();
  await truncateAppTables();
}

export async function makeUser(input: { email: string; name: string; org: string; slug: string; role?: "owner" | "admin" | "member" | "viewer"; organizationId?: string }) {
  const passwordHash = await hashPassword("local-dev-only");
  const organizationId = input.organizationId ?? (await createOrganization(input.org, input.slug));
  const userId = await createUser(input.email, input.name, passwordHash);
  await addMembership(organizationId, userId, input.role ?? "owner");
  return { organizationId, userId, email: input.email, password: "local-dev-only" };
}

export function cookieValue(setCookie: string | string[] | undefined, name: string): string {
  const list = Array.isArray(setCookie) ? setCookie : [setCookie ?? ""];
  const line = list.find((item) => item.startsWith(`${name}=`));
  return line?.split(";")[0]?.slice(name.length + 1) ?? "";
}

export async function login(app: Awaited<ReturnType<typeof buildApp>>, email: string) {
  const page = await app.inject({ method: "GET", url: "/login" });
  const csrf = cookieValue(page.headers["set-cookie"], "nl_csrf");
  const posted = await app.inject({
    method: "POST",
    url: "/login",
    headers: { cookie: `nl_csrf=${csrf}`, "content-type": "application/x-www-form-urlencoded" },
    payload: new URLSearchParams({ email, password: "local-dev-only", _csrf: csrf }).toString(),
  });
  const session = cookieValue(posted.headers["set-cookie"], "nl_session");
  const home = await app.inject({ method: "GET", url: "/", headers: { cookie: `nl_session=${session}` } });
  const token = /name="csrf" content="([^"]+)"/.exec(home.body)?.[1] ?? "";
  return { session, csrf: token, status: posted.statusCode };
}

export function recordingQueue(): CrawlQueue & { ids: string[] } {
  const ids: string[] = [];
  return {
    ids,
    async publish(crawlRunId: string) {
      ids.push(crawlRunId);
      return `job-${crawlRunId}`;
    },
  };
}

export async function closeDb(): Promise<void> {
  await pool.end();
}
