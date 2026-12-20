import app from "./app.js";
import { env } from "./config/env.js";
import { closeDb, connectDb } from "./db/mongo.js";

async function bootstrap(): Promise<void> {
  // A failed initial connection must not stop the HTTP server: `/api/health`
  // reports the database state and the client reconnects on the next query.
  try {
    await connectDb();
  } catch (error) {
    console.error(
      "[mongo] initial connection failed:",
      error instanceof Error ? error.message : error,
    );
  }

  const server = app.listen(env.PORT, () => {
    console.log(`[server] CareSync API listening on port ${env.PORT} (${env.NODE_ENV})`);
    console.log(`[server] Public URL: ${env.SERVER_URL}`);
    console.log(`[server] CORS allowed origins: ${env.CLIENT_URL.join(", ")}`);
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
