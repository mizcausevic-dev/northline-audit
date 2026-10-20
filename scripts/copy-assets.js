import { cp, mkdir } from "node:fs/promises";

await mkdir("dist/src/web/public", { recursive: true });
await cp("src/web/public", "dist/src/web/public", { recursive: true });
