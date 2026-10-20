import { pathToFileURL } from "node:url";
import { startFixture } from "./server.js";

const scenario = (process.env.FIXTURE_SCENARIO ?? "issues") as "issues";
const handle = await startFixture({ scenario, verificationToken: process.env.FIXTURE_TOKEN ?? null });
console.log(`fixture ${handle.origin}`);
console.log(`out of scope ${handle.outOrigin}`);

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  process.on("SIGINT", () => void handle.close().then(() => process.exit(0)));
}
