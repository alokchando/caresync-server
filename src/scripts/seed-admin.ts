import { seedAdmin } from "../db/seed-admin.js";
import { closeDb, connectDb } from "../db/mongo.js";

async function main(): Promise<void> {
  await connectDb();
  const result = await seedAdmin();

  const changes = [
    result.userCreated && "user created",
    result.roleFixed && "role promoted to admin",
    result.accountCreated && "credential account created",
  ].filter(Boolean);

  console.log(
    `[seed] admin ${result.email} is ready${changes.length ? ` (${changes.join(", ")})` : " (no changes)"}`,
  );
}

main()
  .catch((error: unknown) => {
    console.error("[seed] failed:", error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await closeDb().catch(() => undefined);
  });
