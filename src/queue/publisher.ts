import { PgBoss } from "pg-boss";
import { databaseUrl } from "../env.js";
import { logger } from "../log.js";
import { CRAWL_QUEUE, type CrawlQueue } from "./types.js";

export async function startBoss(): Promise<PgBoss> {
  const boss = new PgBoss({ connectionString: databaseUrl(), supervise: true });
  boss.on("error", (error) => {
    logger.error({ err: error instanceof Error ? error.message : "pg-boss" }, "pg-boss error");
  });
  await boss.start();
  const existing = await boss.getQueue(CRAWL_QUEUE);
  if (!existing) {
    await boss.createQueue(CRAWL_QUEUE, {
      retryLimit: 2,
      retryDelay: 1,
      expireInSeconds: 60 * 60 * 4,
      deleteAfterSeconds: 60 * 60 * 24 * 7,
    });
  }
  return boss;
}

export function queueFromBoss(boss: PgBoss): CrawlQueue {
  return {
    async publish(crawlRunId: string): Promise<string | null> {
      return boss.send(CRAWL_QUEUE, { crawlRunId }, { singletonKey: crawlRunId, retryLimit: 2, retryDelay: 1 });
    },
  };
}
