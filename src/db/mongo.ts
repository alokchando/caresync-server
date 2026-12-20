import { MongoClient, type Db } from "mongodb";
import { env } from "../config/env.js";

/**
 * Native MongoDB client with a single shared connection.
 *
 * The connection is created lazily so the process can boot (and serve
 * `/api/health`) even when the database is temporarily unreachable, and so
 * serverless invocations can reuse a warm connection instead of reconnecting.
 */
const client = new MongoClient(env.MONGODB_URI, {
  maxPoolSize: 10,
  minPoolSize: 0,
  serverSelectionTimeoutMS: 5_000,
  retryWrites: true,
});

let connectPromise: Promise<MongoClient> | null = null;
let connected = false;

export async function connectDb(): Promise<MongoClient> {
  if (!connectPromise) {
    connectPromise = client
      .connect()
      .then((instance) => {
        connected = true;
        console.log(`[mongo] connected to database "${env.MONGODB_DB}"`);
        return instance;
      })
      .catch((error: unknown) => {
        connected = false;
        connectPromise = null;
        throw error;
      });
  }

  return connectPromise;
}

export function getClient(): MongoClient {
  return client;
}

export async function getDb(): Promise<Db> {
  await connectDb();
  return client.db(env.MONGODB_DB);
}

/**
 * Database handle without waiting for a connection.
 *
 * The MongoDB driver connects on first operation, so this is safe to hand to
 * the Better Auth adapter at module load time.
 */
export function getDbSync(): Db {
  return client.db(env.MONGODB_DB);
}

/** True when the client can reach the server (runs a `ping`). */
export async function pingDb(): Promise<boolean> {
  try {
    await connectDb();
    await client.db(env.MONGODB_DB).command({ ping: 1 });
    return true;
  } catch (error) {
    console.error("[mongo] ping failed:", error instanceof Error ? error.message : error);
    return false;
  }
}

/** Connection state without touching the network. */
export function getDbState(): "connected" | "connecting" | "disconnected" {
  if (connected) return "connected";
  return connectPromise ? "connecting" : "disconnected";
}

export async function closeDb(): Promise<void> {
  await client.close();
  connectPromise = null;
  connected = false;
}
