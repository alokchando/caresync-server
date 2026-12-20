import app from "./app.js";
import { env } from "./config/env.js";
import { closeDb, connectDb } from "./db/mongo.js";
import { seedAdmin } from "./db/seed-admin.js";
import { googleOAuthEnabled } from "./lib/auth.js";
import { ensureAppointmentIndexes } from "./services/appointments.js";
import { ensureDoctorIndexes } from "./services/doctors.js";
import { ensurePaymentIndexes } from "./services/payments.js";
import { ensureSlotIndexes } from "./services/slots.js";
import { ensureWishlistIndexes } from "./services/wishlist.js";

async function bootstrap(): Promise<void> {
  // A failed initial connection must not stop the HTTP server: `/api/health`
  // reports the database state and the client reconnects on the next query.
  try {
    await connectDb();

    const seeded = await seedAdmin();
    const changes = [
      seeded.userCreated && "user created",
      seeded.roleFixed && "role promoted to admin",
      seeded.accountCreated && "credential account created",
    ].filter(Boolean);
    console.log(
      `[seed] admin ${seeded.email} ready${changes.length ? ` (${changes.join(", ")})` : " (no changes)"}`,
    );

    await ensureDoctorIndexes();
    await ensureSlotIndexes();
    await ensureAppointmentIndexes();
    await ensurePaymentIndexes();
    await ensureWishlistIndexes();
  } catch (error) {
    console.error(
      "[startup] database unavailable, skipping admin seed/indexes:",
      error instanceof Error ? error.message : error,
    );
  }

  const server = app.listen(env.PORT, () => {
    console.log(`[server] CareSync API listening on port ${env.PORT} (${env.NODE_ENV})`);
    console.log(`[server] Public URL: ${env.SERVER_URL}`);
    console.log(`[server] CORS allowed origins: ${env.CLIENT_URL.join(", ")}`);
    console.log(`[auth] Better Auth mounted at ${env.SERVER_URL}/api/auth`);
    console.log(`[auth] Google OAuth: ${googleOAuthEnabled ? "enabled" : "disabled"}`);
  });

  const shutdown = (signal: string) => {
    console.log(`\n[server] ${signal} received, shutting down`);
    server.close(async () => {
      await closeDb();
      process.exit(0);
    });
  };

  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
}

void bootstrap();
