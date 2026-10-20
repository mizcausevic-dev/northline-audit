import assert from "node:assert/strict";
import test from "node:test";
import { executeCrawl } from "../src/crawl/execute.js";
import { getRun, insertProject, insertRun, listPages } from "../src/db/repo.js";
import { defaultSettings, scopeFingerprint } from "../src/settings.js";
import { fingerprintHash } from "../src/url/normalize.js";
import { CRAWL_QUEUE } from "../src/queue/types.js";
import { startBoss } from "../src/queue/publisher.js";
import { startFixture } from "../fixtures/site/server.js";
import { closeDb, makeUser, resetDb } from "./helpers.js";

test.after(async () => {
  await closeDb();
});

test("pg-boss retries a failed crawl job without duplicating page rows", async () => {
  await resetDb();
  const fixture = await startFixture({ scenario: "compare-a" });
  const boss = await startBoss();
  try {
    const user = await makeUser({ email: "queue@harbor.test", name: "Queue", org: "Queue Org", slug: "queue-org" });
    const settings = { ...defaultSettings(), perOriginDelayMs: 0, concurrency: 1 };
    const projectId = await insertProject({
      organizationId: user.organizationId,
      name: "Queue",
      seedUrl: `${fixture.origin}/`,
      origin: fixture.origin,
      settings,
    });
    const runId = await insertRun({
      organizationId: user.organizationId,
      projectId,
      trigger: "manual",
      config: { seedUrl: `${fixture.origin}/`, origin: fixture.origin, settings },
      scopeFingerprint: fingerprintHash(scopeFingerprint(fixture.origin, settings)),
      createdBy: user.userId,
    });
    let attempt = 0;
    await boss.work<{ crawlRunId: string }>(CRAWL_QUEUE, { batchSize: 1 }, async ([job]) => {
      if (!job) return;
      attempt += 1;
      await executeCrawl(job.data.crawlRunId, { throwAfterPersistedPages: attempt === 1 ? 1 : undefined });
    });
    await boss.send(CRAWL_QUEUE, { crawlRunId: runId }, { retryLimit: 1, retryDelay: 0, singletonKey: runId });
    const finished = await waitForStatus(user.organizationId, runId);
    const pages = await listPages(user.organizationId, runId);
    assert.equal(finished.status, "completed");
    assert.equal(attempt, 2);
    assert.equal(pages.length, 4);
    assert.equal(new Set(pages.map((page) => page.url_key)).size, 4);
  } finally {
    await boss.stop();
    await fixture.close();
  }
});

async function waitForStatus(organizationId: string, runId: string) {
  for (let i = 0; i < 40; i += 1) {
    const run = await getRun(organizationId, runId);
    if (run && ["completed", "completed_limited", "failed", "cancelled"].includes(run.status) && run.attempts >= 2) return run;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error("timed out waiting for the queue retry");
}
