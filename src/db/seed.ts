import { pathToFileURL } from "node:url";
import { hashPassword } from "../auth/password.js";
import { nodeEnv } from "../env.js";
import { pool } from "./pool.js";
import { addMembership, createOrganization, createUser, findUserByEmail } from "./repo.js";
import { migrate } from "./migrate.js";

export async function seed(): Promise<void> {
  if (nodeEnv() === "production") throw new Error("Refusing to seed a production database.");
  await migrate();
  const password = await hashPassword("local-dev-only");
  const people = [
    { email: "ada@harbor.test", name: "Ada Ferry", org: "Harbor and Co", slug: "harbor-and-co" },
    { email: "ben@other.test", name: "Ben Other", org: "Other Firm", slug: "other-firm" },
  ];
  for (const person of people) {
    const existing = await findUserByEmail(person.email);
    if (existing) continue;
    const orgId = await createOrganization(person.org, person.slug);
    const userId = await createUser(person.email, person.name, password);
    await addMembership(orgId, userId, "owner");
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  seed()
    .then(async () => {
      console.log("Seeded ada@harbor.test and ben@other.test with password local-dev-only.");
      await pool.end();
    })
    .catch(async (error) => {
      console.error(error);
      await pool.end();
      process.exit(1);
    });
}
