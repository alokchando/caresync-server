import { fromNodeHeaders } from "better-auth/node";
import type { Request, RequestHandler } from "express";
import { auth, type AuthSession } from "./auth.js";
import { ROLES, toRole, type Role } from "./roles.js";

/** Resolve the Better Auth session for an Express request, or `null`. */
export async function getSession(req: Request): Promise<AuthSession | null> {
  return auth.api.getSession({ headers: fromNodeHeaders(req.headers) });
}

function unauthorized(res: Parameters<RequestHandler>[1]): void {
  res.status(401).json({
    error: { code: "UNAUTHORIZED", message: "Authentication required" },
  });
}

/**
 * Require a valid session and expose it as `req.user` / `req.session`.
 * Any authenticated role is accepted.
 */
export const requireAuth: RequestHandler = requireRole(...ROLES);

/**
 * Require a valid session whose role is one of `allowed`.
 * Responds `401` when unauthenticated and `403` when the role is insufficient.
 */
export function requireRole(...allowed: Role[]): RequestHandler {
  return async (req, res, next) => {
    try {
      const session = await getSession(req);
      if (!session) {
        unauthorized(res);
        return;
      }

      const role = toRole(session.user.role);
      if (!allowed.includes(role)) {
        res.status(403).json({
          error: { code: "FORBIDDEN", message: "You do not have permission to perform this action" },
        });
        return;
      }

      req.user = session.user;
      req.session = session.session;
      next();
    } catch (error) {
      next(error);
    }
  };
}
