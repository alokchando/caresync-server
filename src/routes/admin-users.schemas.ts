import { z } from "zod";
import { ROLES } from "../lib/roles.js";

/**
 * Body for `PATCH /api/admin/users/:id/role`.
 * Strict: only `role` is accepted and it must be a canonical CareSync role.
 */
export const userRoleBodySchema = z
  .object({
    role: z.enum(ROLES, {
      errorMap: () => ({
        message: `Role must be one of: ${ROLES.join(", ")}`,
      }),
    }),
  })
  .strict();
