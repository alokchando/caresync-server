import { ObjectId, type Db, type WithId } from "mongodb";
import { getDb } from "../db/mongo.js";
import { HttpError } from "../lib/http-error.js";
import { parseObjectId } from "../lib/users.js";
import { getPublicDoctorById } from "./doctors.js";

export const WISHLIST_COLLECTION = "wishlists";

/**
 * One document per bookmarked doctor for a user. The unique compound index
 * `{ userId, doctorId }` guarantees a doctor can only be bookmarked once per
 * account.
 */
export interface WishlistDocument {
  _id: ObjectId;
  /** Account that owns the bookmark (Better Auth user id). */
  userId: ObjectId;
  /** Bookmarked doctor profile id (`doctors._id`). */
  doctorId: ObjectId;
  createdAt: Date;
}

export interface WishlistItemPublic {
  id: string;
  doctorId: string;
  createdAt: Date;
}

export interface WishlistBookmarkResult {
  item: WishlistItemPublic;
  /** True when the bookmark was newly created; false when it already existed. */
  created: boolean;
}

async function collection(db?: Db) {
  const database = db ?? (await getDb());
  return database.collection<WishlistDocument>(WISHLIST_COLLECTION);
}

/** Idempotent index creation; call on boot (and from scripts/tests). */
export async function ensureWishlistIndexes(db?: Db): Promise<void> {
  const wishlists = await collection(db);
  await wishlists.createIndexes([
    {
      key: { userId: 1, doctorId: 1 },
      name: "wishlist_user_doctor_uidx",
      unique: true,
    },
    { key: { userId: 1, createdAt: -1 }, name: "wishlist_user_created_idx" },
  ]);
}

export function toPublicWishlistItem(doc: WithId<WishlistDocument> | WishlistDocument): WishlistItemPublic {
  return {
    id: doc._id.toHexString(),
    doctorId: doc.doctorId.toHexString(),
    createdAt: doc.createdAt,
  };
}

function requireUserId(userId: string): ObjectId {
  const userObjectId = parseObjectId(userId);
  if (!userObjectId) throw new HttpError(401, "UNAUTHORIZED", "Authentication required");
  return userObjectId;
}

function requireDoctorId(doctorId: string): ObjectId {
  const doctorObjectId = parseObjectId(doctorId);
  if (!doctorObjectId) throw new HttpError(400, "INVALID_ID", "Invalid doctor id");
  return doctorObjectId;
}

function isDuplicateKeyError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { code?: unknown }).code === 11000
  );
}

/**
 * List the signed-in user's bookmarks, newest first. Only bookmarks owned by
 * `userId` are ever returned.
 */
export async function listWishlist(userId: string): Promise<WishlistItemPublic[]> {
  const userObjectId = requireUserId(userId);
  const wishlists = await collection();
  const docs = await wishlists
    .find({ userId: userObjectId })
    .sort({ createdAt: -1, _id: 1 })
    .toArray();
  return docs.map(toPublicWishlistItem);
}

/**
 * Bookmark a doctor profile for `userId`.
 * - The doctor must exist and not be suspended (`404 DOCTOR_NOT_FOUND`).
 * - Idempotent: bookmarking an already-bookmarked doctor returns the existing
 *   item with `created: false` instead of creating a duplicate.
 */
export async function addToWishlist(
  userId: string,
  doctorId: string,
): Promise<WishlistBookmarkResult> {
  const userObjectId = requireUserId(userId);
  const doctorObjectId = requireDoctorId(doctorId);

  const doctor = await getPublicDoctorById(doctorObjectId.toHexString());
  if (!doctor) throw new HttpError(404, "DOCTOR_NOT_FOUND", "Doctor profile not found");

  const wishlists = await collection();
  const now = new Date();
  const _id = new ObjectId();

  try {
    const result = await wishlists.updateOne(
      { userId: userObjectId, doctorId: doctorObjectId },
      { $setOnInsert: { _id, userId: userObjectId, doctorId: doctorObjectId, createdAt: now } },
      { upsert: true },
    );

    if (result.upsertedCount > 0) {
      return {
        item: {
          id: _id.toHexString(),
          doctorId: doctorObjectId.toHexString(),
          createdAt: now,
        },
        created: true,
      };
    }
  } catch (error) {
    // Concurrent upserts can race on the unique index; fall through to the
    // existing bookmark if one was created by the other request.
    if (!isDuplicateKeyError(error)) throw error;
  }

  const existing = await wishlists.findOne({ userId: userObjectId, doctorId: doctorObjectId });
  if (!existing) {
    throw new HttpError(409, "WISHLIST_CONFLICT", "Could not bookmark this doctor, please retry");
  }
  return { item: toPublicWishlistItem(existing), created: false };
}

/**
 * Remove a bookmark for `userId`. Scoped to the caller, so one user can never
 * delete another user's bookmark. Missing bookmark → `404 WISHLIST_ITEM_NOT_FOUND`.
 */
export async function removeFromWishlist(userId: string, doctorId: string): Promise<string> {
  const userObjectId = requireUserId(userId);
  const doctorObjectId = requireDoctorId(doctorId);

  const wishlists = await collection();
  const result = await wishlists.deleteOne({
    userId: userObjectId,
    doctorId: doctorObjectId,
  });
  if (result.deletedCount === 0) {
    throw new HttpError(404, "WISHLIST_ITEM_NOT_FOUND", "Doctor is not in your wishlist");
  }
  return doctorObjectId.toHexString();
}
