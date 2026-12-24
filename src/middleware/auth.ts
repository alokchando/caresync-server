import { fromNodeHeaders } from "better-auth/node";
import type { NextFunction, Request, RequestHandler, Response } from "express";
import { getAuth, type AuthSession } from "../lib/auth.js";
import { resetDbConnectionOnTopologyClosedError } from "../db/mongo.js";
import type { Role } from "../lib/roles.js";
import { findUserById, toPublicUser, type PublicUser } from "../lib/users.js";

export type AuthMethod = "session" | "jwt";

export interface RequestAuth {
  user: PublicUser;
  session?: AuthSession["session"];
  method: AuthMethod;
}

const JWT_PATTERN = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;

/** Extract the token from `Authorization: Bearer <token>`, if present. */
export function getBearerToken(req: Request): string | null {
  const header = req.headers.authorization;
  if (!header) return null;
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  return match?.[1]?.trim() || null;
}

/**
 * Resolve the Better Auth session from request headers.
 * Supports the session cookie and opaque bearer tokens (Better Auth `bearer`
 * plugin, token from the `set-auth-token` response header).
 */
export async function getSession(req: Request): Promise<AuthSession | null> {
  const auth = await getAuth();
  return auth.api.getSession({ headers: fromNodeHeaders(req.headers) });
}

/** Verify a Better Auth JWT (from `GET /api/auth/token`) and load the current user. */
async function authenticateJwt(token: string): Promise<RequestAuth | null> {
  try {
    const auth = await getAuth();
    const result = await auth.api.verifyJWT({ body: { token } });
    const payload = result.payload;
    const userId = payload && typeof payload.sub === "string" ? payload.sub : null;
    if (!userId) return null;

    // Role and profile are read from the database rather than trusted from
    // the token claims, so promotions/demotions apply immediately and deleted
    // users lose access before the token expires.
    const user = await findUserById(userId);
    return user ? { user, method: "jwt" } : null;
  } catch (error) {
    resetDbConnectionOnTopologyClosedError(error);
    return null;
  }
}

/**
 * Authenticate a request using either a Better Auth JWT or a Better Auth
 * session (cookie or opaque bearer token).
 */
export async function resolveAuth(req: Request): Promise<RequestAuth | null> {
  const bearer = getBearerToken(req);
  if (bearer && JWT_PATTERN.test(bearer)) {
    return authenticateJwt(bearer);
  }

  const session = await getSession(req);
  if (!session) return null;

  return {
    user: toPublicUser(session.user as unknown as Record<string, unknown>),
    session: session.session,
    method: "session",
  };
}

function attach(req: Request, authResult: RequestAuth): void {
  req.user = authResult.user;
  req.session = authResult.session;
  req.authMethod = authResult.method;
}

function unauthorized(res: Response): void {
  res.status(401).json({
    error: { code: "UNAUTHORIZED", message: "Authentication required" },
  });
}

function forbidden(res: Response): void {
  res.status(403).json({
    error: { code: "FORBIDDEN", message: "You do not have permission to perform this action" },
  });
}

/**
 * Require a valid Better Auth JWT or session. Responds `401` otherwise and
 * exposes the normalized user as `req.user` (`req.session` for cookie/token
 * sessions).
 */
export const requireAuth: RequestHandler = async (req, res, next) => {
  try {
    const authResult = await resolveAuth(req);
    if (!authResult) {
      unauthorized(res);
      return;
    }
    attach(req, authResult);
    next();
  } catch (error) {
    next(error);
  }
};

/**
 * Require a valid Better Auth JWT or session whose role is one of `allowed`.
 * Responds `401` when unauthenticated and `403` when the role is insufficient.
 */
export function requireRole(...allowed: Role[]): RequestHandler {
  return async (req: Request, res: Response, next: NextFunction) => {
    try {
      const authResult = await resolveAuth(req);
      if (!authResult) {
        unauthorized(res);
        return;
      }
      if (!allowed.includes(authResult.user.role)) {
        forbidden(res);
        return;
      }
      attach(req, authResult);
      next();
    } catch (error) {
      next(error);
    }
  };
}
