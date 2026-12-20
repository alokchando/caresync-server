import type { AuthSession } from "../lib/auth.js";
import type { PublicUser } from "../lib/users.js";

declare global {
  namespace Express {
    interface Request {
      /** Populated by `requireAuth` / `requireRole`. */
      user?: PublicUser;
      /** Better Auth session; absent when authenticated via JWT. */
      session?: AuthSession["session"];
      /** How the request was authenticated. */
      authMethod?: "session" | "jwt";
    }
  }
}

export {};
