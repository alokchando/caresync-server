import {
  MongoClient,
  MongoClientClosedError,
  MongoTopologyClosedError,
  type Db,
} from "mongodb";
import { env } from "../config/env.js";

interface MongoGlobalState {
  client?: MongoClient;
  clientPromise?: Promise<MongoClient>;
  db?: Db;
  connected: boolean;
  /** Bumped whenever the cached connection is discarded so dependent caches rebuild. */
  generation: number;
}

/**
 * The connection state lives on `globalThis` so every warm serverless
 * invocation (and every copy of this module) shares one MongoClient promise.
 * This prevents concurrent requests from creating competing connection pools
 * or reusing a client whose topology has already been closed.
 */
const globalForMongo = globalThis as typeof globalThis & {
  __caresyncMongoState?: MongoGlobalState;
};

const state: MongoGlobalState =
  globalForMongo.__caresyncMongoState ??
  (globalForMongo.__caresyncMongoState = { connected: false, generation: 0 });

// Normalize state created by an earlier module version (e.g. during HMR).
state.generation ??= 0;

function createClient(): MongoClient {
  return new MongoClient(env.MONGODB_URI, {
    maxPoolSize: 10,
    minPoolSize: 0,
    serverSelectionTimeoutMS: 5_000,
    retryWrites: true,
  });
}

function isClientClosed(client: MongoClient): boolean {
  const topology = (client as unknown as { topology?: { isClosed?: () => boolean } }).topology;
  try {
    return topology?.isClosed?.() === true;
  } catch {
    return false;
  }
}

/** True for errors caused by a closed topology/client (including wrapped causes). */
export function isTopologyClosedError(error: unknown): boolean {
  if (error instanceof MongoTopologyClosedError || error instanceof MongoClientClosedError) {
    return true;
  }
  if (!error || typeof error !== "object") return false;

  const candidate = error as { name?: unknown; cause?: unknown };
  if (
    candidate.name === "MongoTopologyClosedError" ||
    candidate.name === "MongoClientClosedError"
  ) {
    return true;
  }
  if (candidate.cause && candidate.cause !== error) {
    return isTopologyClosedError(candidate.cause);
  }
  return false;
}

/**
 * Discard the cached client/promise/Db without closing anything. The next
 * request lazily creates a fresh connection. Never call this from code that
 * owns the old client; topology-closed errors have already closed it.
 */
export function resetDbConnection(): void {
  state.client = undefined;
  state.clientPromise = undefined;
  state.db = undefined;
  state.connected = false;
  state.generation = (state.generation ?? 0) + 1;
}

/**
 * Reset the cached connection/promise when an operation fails because the
 * MongoDB topology/client was closed. Returns true when a reset happened.
 */
export function resetDbConnectionOnTopologyClosedError(error: unknown): boolean {
  if (!isTopologyClosedError(error)) return false;
  resetDbConnection();
  return true;
}

/** Monotonic cache version; changes whenever the shared connection is reset. */
export function getDbGeneration(): number {
  return state.generation;
}

function getOrCreateClient(): MongoClient {
  if (state.client && isClientClosed(state.client)) {
    resetDbConnection();
  }
  if (!state.client) {
    state.client = createClient();
  }
  return state.client;
}

/** Shared database handle bound to the cached MongoClient. */
function getDbInstance(): Db {
  if (!state.db) {
    state.db = getOrCreateClient().db(env.MONGODB_DB);
  }
  return state.db;
}

/**
 * Lazily create and connect the single shared client. The promise itself is
 * cached so concurrent request handlers await the same connection attempt.
 */
export function getClientPromise(): Promise<MongoClient> {
  if (state.client && isClientClosed(state.client)) {
    resetDbConnection();
  }

  if (!state.clientPromise) {
    const client = getOrCreateClient();
    const promise = client
      .connect()
      .then((instance) => {
        state.client = instance;
        state.connected = true;
        state.db = instance.db(env.MONGODB_DB);
        console.log(`[mongo] connected to database "${env.MONGODB_DB}"`);
        return instance;
      })
      .catch((error: unknown) => {
        state.connected = false;
        if (state.clientPromise === promise) {
          resetDbConnection();
        }
        throw error;
      });

    state.clientPromise = promise;
  }

  return state.clientPromise;
}

export function connectDb(): Promise<MongoClient> {
  return getClientPromise();
}

export function getClient(): MongoClient {
  return getOrCreateClient();
}

export async function getDb(): Promise<Db> {
  await connectDb();
  return getDbInstance();
}

/**
 * Database handle without waiting for a connection.
 *
 * The MongoDB driver connects on first operation, so this remains available
 * for scripts/tests that only need a handle. Request-time code (including
 * Better Auth setup) should await `getDb()` instead.
 */
export function getDbSync(): Db {
  return getDbInstance();
}

/** True when the client can reach the server (runs a `ping`). */
export async function pingDb(): Promise<boolean> {
  try {
    await connectDb();
    await getDbInstance().command({ ping: 1 });
    return true;
  } catch (error) {
    resetDbConnectionOnTopologyClosedError(error);
    console.error("[mongo] ping failed:", error instanceof Error ? error.message : error);
    return false;
  }
}

/** Connection state without touching the network. */
export function getDbState(): "connected" | "connecting" | "disconnected" {
  if (state.connected) return "connected";
  return state.clientPromise ? "connecting" : "disconnected";
}

/** Close the shared client (CLI scripts and graceful process shutdown only). */
export async function closeDb(): Promise<void> {
  const client = state.client;
  const pending = state.clientPromise;

  resetDbConnection();

  if (client) {
    await client.close();
  } else if (pending) {
    await pending
      .then((instance) => instance.close())
      .catch(() => undefined);
  }
}
