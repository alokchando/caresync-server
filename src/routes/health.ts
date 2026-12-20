import { Router } from "express";
import { env } from "../config/env.js";
import { getDbState, pingDb } from "../db/mongo.js";

const startedAt = Date.now();

function withTimeout<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((resolve) => setTimeout(() => resolve(fallback), ms)),
  ]);
}

export const healthRouter = Router();

/**
 * GET /api/health
 *
 * Liveness + readiness summary. Always answers 200 so the client can tell the
 * difference between "API unreachable" and "API up, database down".
 */
healthRouter.get("/", async (_req, res) => {
  const dbReachable = await withTimeout(pingDb(), 2_000, false);
  const dbState = getDbState();

  res.status(200).json({
    status: dbReachable ? "ok" : "degraded",
    service: "caresync-api",
    environment: env.NODE_ENV,
    uptimeSeconds: Math.round((Date.now() - startedAt) / 1000),
    timestamp: new Date().toISOString(),
    database: {
      name: env.MONGODB_DB,
      state: dbState,
      reachable: dbReachable,
    },
  });
});
