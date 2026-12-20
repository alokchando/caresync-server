import express, { Router } from "express";
import { z } from "zod";
import { updateUserProfile, type ProfileUpdate } from "../lib/users.js";
import { requireAuth } from "../middleware/auth.js";

const PHONE_PATTERN = /^\+?[0-9][0-9\s\-()]{6,19}$/;

/** Empty string clears the field; otherwise it must be a valid phone number. */
const optionalPhone = z.union([
  z.literal(""),
  z
    .string()
    .trim()
    .regex(PHONE_PATTERN, "Enter a valid phone number (7-20 digits, optional + and separators)"),
]);

/** Empty string clears the avatar; otherwise it must be an http(s) URL. */
const optionalAvatarUrl = z.union([
  z.literal(""),
  z.string().trim().max(2048, "Avatar URL is too long").url("Avatar URL must be a valid URL"),
]);

const profileUpdateSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(2, "Name must be at least 2 characters")
      .max(80, "Name must be at most 80 characters")
      .optional(),
    bio: z.string().trim().max(500, "Bio must be at most 500 characters").optional(),
    phone: optionalPhone.optional(),
    avatarUrl: optionalAvatarUrl.optional(),
  })
  .strict()
  .refine((data) => Object.keys(data).length > 0, {
    message: "Provide at least one field to update: name, bio, phone or avatarUrl",
  });

/**
 * Custom auth routes mounted at `/api/auth` BEFORE Better Auth's catch-all
 * handler:
 *   GET   /api/auth/me       — current user (session cookie, bearer token or JWT)
 *   PATCH /api/auth/profile  — update own name, bio, phone, avatarUrl
 */
export const authRouter = Router();

authRouter.get("/me", requireAuth, (req, res) => {
  res.json({ user: req.user });
});

authRouter.patch(
  "/profile",
  requireAuth,
  // Route-level parser: Better Auth's catch-all must stay before the global
  // express.json() so it can read raw request streams.
  express.json({ limit: "1mb" }),
  async (req, res, next) => {
    try {
      const parsed = profileUpdateSchema.safeParse(req.body);

      if (!parsed.success) {
        res.status(400).json({
          error: {
            code: "VALIDATION_ERROR",
            message: parsed.error.issues[0]?.message ?? "Invalid request body",
            details: parsed.error.issues.map((issue) => ({
              path: issue.path.join(".") || "(body)",
              message: issue.message,
            })),
          },
        });
        return;
      }

      // req.user is guaranteed by requireAuth.
      const userId = req.user!.id;
      const updates: ProfileUpdate = {};
      if (parsed.data.name !== undefined) updates.name = parsed.data.name;
      if (parsed.data.bio !== undefined) updates.bio = parsed.data.bio;
      if (parsed.data.phone !== undefined) updates.phone = parsed.data.phone;
      if (parsed.data.avatarUrl !== undefined) updates.avatarUrl = parsed.data.avatarUrl;

      const updated = await updateUserProfile(userId, updates);
      if (!updated) {
        res.status(404).json({
          error: { code: "USER_NOT_FOUND", message: "User not found" },
        });
        return;
      }

      res.json({ user: updated });
    } catch (error) {
      next(error);
    }
  },
);
