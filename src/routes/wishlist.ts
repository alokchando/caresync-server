import { Router } from "express";
import { sendValidationError } from "../lib/validation.js";
import { requireAuth } from "../middleware/auth.js";
import {
  addToWishlist,
  listWishlist,
  removeFromWishlist,
} from "../services/wishlist.js";
import { wishlistAddBodySchema, wishlistRemoveSchema } from "./wishlist.schemas.js";

/**
 * Patient wishlist (bookmarked doctors), mounted at `/api/wishlist`.
 * Every route requires an authenticated user; bookmarks are always scoped to
 * the session user id (`req.user.id`), never to a client-supplied user id.
 */
export const wishlistRouter = Router();

wishlistRouter.use(requireAuth);

/**
 * GET /api/wishlist
 * Returns `{ data: WishlistItemPublic[], meta: { total } }` for the signed-in
 * user, newest bookmark first.
 */
wishlistRouter.get("/", async (req, res, next) => {
  try {
    const data = await listWishlist(req.user!.id);
    res.json({ data, meta: { total: data.length } });
  } catch (error) {
    next(error);
  }
});

/**
 * POST /api/wishlist
 * Body: `{ doctorId }`. Bookmarks a non-suspended doctor profile.
 * `201 { wishlistItem, created: true }` when newly added; idempotently returns
 * `200 { wishlistItem, created: false }` when already bookmarked.
 */
wishlistRouter.post("/", async (req, res, next) => {
  try {
    const parsed = wishlistAddBodySchema.safeParse(req.body);
    if (!parsed.success) {
      sendValidationError(res, parsed.error);
      return;
    }

    const { item, created } = await addToWishlist(req.user!.id, parsed.data.doctorId);
    res.status(created ? 201 : 200).json({ wishlistItem: item, created });
  } catch (error) {
    next(error);
  }
});

/**
 * DELETE /api/wishlist/:doctorId
 * Removes a bookmark owned by the signed-in user → `200 { deleted: true, doctorId }`.
 */
wishlistRouter.delete("/:doctorId", async (req, res, next) => {
  try {
    const doctorId = await removeFromWishlist(req.user!.id, req.params.doctorId ?? "");
    res.json({ deleted: true, doctorId });
  } catch (error) {
    next(error);
  }
});

/**
 * DELETE /api/wishlist
 * Collection-level alias accepting `{ doctorId }` in the JSON body or
 * `?doctorId=...` query string.
 */
wishlistRouter.delete("/", async (req, res, next) => {
  try {
    const fromBody =
      req.body !== null &&
      typeof req.body === "object" &&
      Object.prototype.hasOwnProperty.call(req.body, "doctorId");
    const source = fromBody ? req.body : req.query;
    const parsed = wishlistRemoveSchema.safeParse(source);
    if (!parsed.success) {
      sendValidationError(res, parsed.error, fromBody ? "(body)" : "(query)");
      return;
    }

    const doctorId = await removeFromWishlist(req.user!.id, parsed.data.doctorId);
    res.json({ deleted: true, doctorId });
  } catch (error) {
    next(error);
  }
});
