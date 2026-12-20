import type { AuthSession } from "../lib/auth.js";

declare global {
  namespace Express {
    interface Request {
      /** Populated by `requireAuth` / `requireRole`. */
      user?: AuthSession["user"];
      session?: AuthSession["session"];
    }
  }
}

export {};
