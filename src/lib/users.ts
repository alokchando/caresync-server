import { ObjectId, type WithId, type Document } from "mongodb";
import { getDb } from "../db/mongo.js";
import { toRole, type Role } from "./roles.js";

/** The user shape returned by the API (never includes secrets or Better Auth internals). */
export interface PublicUser {
  id: string;
  name: string;
  email: string;
  emailVerified: boolean;
  image: string | null;
  role: Role;
  bio: string;
  phone: string;
  avatarUrl: string;
  /** Clinic name for operators; injected into slots they create. */
  clinic: string;
  createdAt: Date | null;
  updatedAt: Date | null;
}

/** Fields a patient may change on their own profile. */
export interface ProfileUpdate {
  name?: string;
  bio?: string;
  phone?: string;
  avatarUrl?: string;
  clinic?: string;
}

const OBJECT_ID_PATTERN = /^[a-f0-9]{24}$/i;

export function parseObjectId(id: string): ObjectId | null {
  return OBJECT_ID_PATTERN.test(id) ? new ObjectId(id) : null;
}

function asString(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function asNullableString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function asDate(value: unknown): Date | null {
  if (value instanceof Date) return value;
  if (typeof value === "string" || typeof value === "number") {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? null : date;
  }
  return null;
}

/**
 * Normalize a Better Auth session user or a raw MongoDB `user` document into
 * the stable `PublicUser` DTO. Works for both shapes: `id` (session) or
 * `_id` (Mongo document), and fills missing profile fields on old documents.
 */
export function toPublicUser(raw: Record<string, unknown>): PublicUser {
  const rawId = raw.id ?? raw._id;
  let id = "";
  if (typeof rawId === "string") id = rawId;
  else if (rawId instanceof ObjectId) id = rawId.toHexString();
  else if (rawId !== undefined && rawId !== null) id = String(rawId);

  return {
    id,
    name: asString(raw.name),
    email: asString(raw.email),
    emailVerified: raw.emailVerified === true,
    image: asNullableString(raw.image),
    role: toRole(raw.role),
    bio: asString(raw.bio),
    phone: asString(raw.phone),
    avatarUrl: asString(raw.avatarUrl),
    clinic: asString(raw.clinic),
    createdAt: asDate(raw.createdAt),
    updatedAt: asDate(raw.updatedAt),
  };
}

export async function findUserById(id: string): Promise<PublicUser | null> {
  const _id = parseObjectId(id);
  if (!_id) return null;

  const db = await getDb();
  const doc = await db.collection("user").findOne({ _id });
  return doc ? toPublicUser(doc) : null;
}

/**
 * Admin-only role change on a user document. Returns the updated `PublicUser`
 * or `null` when the id is invalid or the user does not exist.
 */
export async function updateUserRole(id: string, role: Role): Promise<PublicUser | null> {
  const _id = parseObjectId(id);
  if (!_id) return null;

  const db = await getDb();
  const updated = (await db.collection("user").findOneAndUpdate(
    { _id },
    { $set: { role, updatedAt: new Date() } },
    { returnDocument: "after" },
  )) as WithId<Document> | null;

  return updated ? toPublicUser(updated) : null;
}

/**
 * Apply a validated profile patch to the user document. Only the keys present
 * in `updates` are written; `updatedAt` is always bumped.
 */
export async function updateUserProfile(
  id: string,
  updates: ProfileUpdate,
): Promise<PublicUser | null> {
  const _id = parseObjectId(id);
  if (!_id) return null;

  const db = await getDb();
  const updated = (await db.collection("user").findOneAndUpdate(
    { _id },
    { $set: { ...updates, updatedAt: new Date() } },
    { returnDocument: "after" },
  )) as WithId<Document> | null;

  return updated ? toPublicUser(updated) : null;
}
