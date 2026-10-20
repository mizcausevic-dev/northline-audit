import { pathToFileURL } from "node:url";
import { assertProcessEnv } from "../env.js";
import { logger } from "../log.js";
import { pool } from "../db/pool.js";
import { migrate } from "../db/migrate.js";
import { queueFromBoss, startBoss } from "../queue/publisher.js";
import { buildApp } from "./app.js";

const log = logger.child({ service: "web" });

export async function startWeb(): Promise<void> {
  assertProcessEnv("web");
  await migrate();
  const boss = await startBoss();
  const app = await buildApp({ queue: queueFromBoss(boss) });
  const port = Number(process.env.PORT ?? 3000);
  const host = process.env.HOST ?? "127.0.0.1";
  await app.listen({ port, host });
  log.info({ port, host }, "web process listening. Crawl jobs stay queued until the worker process is running.");
  const shutdown = async () => {
    await app.close();
    await boss.stop();
    await pool.end();
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  startWeb().catch(async (error) => {
    log.error({ err: error instanceof Error ? error.message : "start" }, "web failed to start");
    await pool.end();
    process.exit(1);
  });
}
