import { z } from "zod";

const OBJECT_ID_PATTERN = /^[a-f0-9]{24}$/i;

const doctorIdSchema = z
  .string()
  .trim()
  .regex(OBJECT_ID_PATTERN, "doctorId must be a valid 24-character id");

/**
 * Body for `POST /api/wishlist`.
 * Not strict: only `doctorId` is used; user identity comes from the session.
 */
export const wishlistAddBodySchema = z.object({
  doctorId: doctorIdSchema,
});

/** Body/query for the collection-level `DELETE /api/wishlist` alias. */
export const wishlistRemoveSchema = z.object({
  doctorId: doctorIdSchema,
});
