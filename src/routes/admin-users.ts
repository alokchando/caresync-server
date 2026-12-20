import { Router } from "express";
import { HttpError } from "../lib/http-error.js";
import { parseObjectId, updateUserRole } from "../lib/users.js";
import { sendValidationError } from "../lib/validation.js";
import { requireRole } from "../middleware/auth.js";
import { userRoleBodySchema } from "./admin-users.schemas.js";

/**
 * Admin user management, mounted at `/api/admin/users`.
 * Every route requires an authenticated admin (401/403 from requireRole).
 */
export const adminUsersRouter = Router();

adminUsersRouter.use(requireRole("admin"));

/**
 * PATCH /api/admin/users/:id/role
 * Body: `{ role: "user" | "operator" | "admin" }`.
 * Updates the target user's role and returns `{ user }` (PublicUser). Admins
 * cannot change their own role, preventing accidental self-lockout.
 */
adminUsersRouter.patch("/:id/role", async (req, res, next) => {
  try {
    const parsed = userRoleBodySchema.safeParse(req.body);
    if (!parsed.success) {
      sendValidationError(res, parsed.error);
      return;
    }

    const id = req.params.id ?? "";
    if (!parseObjectId(id)) {
      throw new HttpError(400, "INVALID_ID", "Invalid user id");
    }
    if (id.toLowerCase() === req.user!.id.toLowerCase()) {
      throw new HttpError(
        409,
        "CANNOT_MODIFY_OWN_ROLE",
        "Admins cannot change their own role",
      );
    }

    const user = await updateUserRole(id, parsed.data.role);
    if (!user) {
      throw new HttpError(404, "USER_NOT_FOUND", "User not found");
    }

    res.json({ user });
  } catch (error) {
    next(error);
  }
});
