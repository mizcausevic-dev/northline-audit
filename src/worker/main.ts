import { pathToFileURL } from "node:url";
import { assertProcessEnv } from "../env.js";
import { logger } from "../log.js";
import { executeCrawl } from "../crawl/execute.js";
import { beat } from "../db/repo.js";
import { pool } from "../db/pool.js";
import { CRAWL_QUEUE } from "../queue/types.js";
import { queueFromBoss, startBoss } from "../queue/publisher.js";
import { tickSchedules } from "./scheduler.js";

const log = logger.child({ service: "worker" });

export async function runWorker(): Promise<void> {
  assertProcessEnv("worker");
  const boss = await startBoss();
  const queue = queueFromBoss(boss);
  await boss.work<{ crawlRunId: string }>(CRAWL_QUEUE, { batchSize: 1, localConcurrency: 2 }, async ([job]) => {
    if (!job) return;
    log.info({ jobId: job.id, crawlRunId: job.data.crawlRunId }, "crawl job started");
    await executeCrawl(job.data.crawlRunId, {
      signal: job.signal,
      onProgress: async () => {
        await boss.touch(CRAWL_QUEUE, job.id);
      },
    });
  });
  const timer = setInterval(() => {
    beat("worker", { pid: process.pid })
      .then(() => tickSchedules(queue))
      .catch((error) => log.error({ err: error instanceof Error ? error.message : "tick" }, "worker tick failed"));
  }, 10_000);
  await beat("worker", { pid: process.pid });
  log.info("crawler worker online. This process is separate from the web application.");
  const shutdown = async () => {
    clearInterval(timer);
    await boss.stop();
    await pool.end();
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  runWorker().catch(async (error) => {
    log.error({ err: error instanceof Error ? error.message : "start" }, "worker failed to start");
    await pool.end();
    process.exit(1);
  });
}
