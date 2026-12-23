import { betterAuth } from "better-auth";
import { mongodbAdapter } from "better-auth/adapters/mongodb";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { toNodeHandler } from "better-auth/node";
import { bearer, jwt } from "better-auth/plugins";
import { env, isProduction } from "../config/env.js";
import { getClient, getDbSync } from "../db/mongo.js";
import {
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  validatePasswordPolicy,
} from "./password-policy.js";
import { DEFAULT_ROLE } from "./roles.js";

/** Public URL of this API as seen by Better Auth (OAuth callbacks, cookies). */
export const authBaseURL = env.BETTER_AUTH_URL ?? env.SERVER_URL;

export const authBasePath = "/api/auth";

/** Google OAuth is active only when both credentials are configured. */
export const googleOAuthEnabled = Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET);

if (!googleOAuthEnabled && env.NODE_ENV !== "test") {
  console.warn(
    "[auth] GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET not set — Google sign-in is disabled, email/password still works",
  );
}

/**
 * Endpoints whose body carries a new password. Better Auth enforces min/max
 * length itself; this hook layers the uppercase/lowercase rules on top before
 * the password is hashed and stored.
 */
const PASSWORD_POLICY_FIELDS = {
  "/sign-up/email": "password",
  "/reset-password": "password",
  "/change-password": "newPassword",
  "/set-password": "newPassword",
} as const satisfies Record<string, "password" | "newPassword">;

export const auth = betterAuth({
  appName: "CareSync",
  secret: env.BETTER_AUTH_SECRET,
  baseURL: authBaseURL,
  basePath: authBasePath,
  trustedOrigins: env.CLIENT_URL,

  // `bearer`: accept `Authorization: Bearer <token>` (token from the
  //   `set-auth-token` response header) as an alternative to the session cookie.
  // `jwt`: issue short-lived JWTs via `GET /api/auth/token` (and the
  //   `set-auth-jwt` header on get-session) that `requireAuth`/`requireRole`
  //   verify through `auth.api.verifyJWT`.
  plugins: [bearer(), jwt()],

  database: mongodbAdapter(getDbSync(), {
    client: getClient(),
    // Transactions require a replica set; local standalone mongod does not
    // support them, so Better Auth runs its multi-step writes sequentially.
    transaction: false,
  }),

  emailAndPassword: {
    enabled: true,
    minPasswordLength: PASSWORD_MIN_LENGTH,
    maxPasswordLength: PASSWORD_MAX_LENGTH,
    autoSignIn: true,
    requireEmailVerification: false,
  },

  socialProviders: googleOAuthEnabled
    ? {
        google: {
          clientId: env.GOOGLE_CLIENT_ID as string,
          clientSecret: env.GOOGLE_CLIENT_SECRET as string,
        },
      }
    : {},

  user: {
    additionalFields: {
      // Patients self-register as "user". `input: false` keeps the field out
      // of sign-up payloads so nobody can grant themselves a higher role.
      role: {
        type: "string",
        required: false,
        defaultValue: DEFAULT_ROLE,
        input: false,
      },
      // Editable through PATCH /api/auth/profile only (`input: false` keeps
      // them out of Better Auth's generic update-user endpoint).
      bio: {
        type: "string",
        required: false,
        defaultValue: "",
        input: false,
      },
      phone: {
        type: "string",
        required: false,
        defaultValue: "",
        input: false,
      },
      avatarUrl: {
        type: "string",
        required: false,
        defaultValue: "",
        input: false,
      },
      // Operator's clinic name; injected into slots they create.
      clinic: {
        type: "string",
        required: false,
        defaultValue: "",
        input: false,
      },
    },
  },

  session: {
    expiresIn: 60 * 60 * 24 * 7, // 7 days
    updateAge: 60 * 60 * 24, // refresh the sliding expiry once per day
  },

  advanced: {
    // Production is always HTTPS (client and API are on separate Vercel
    // domains), so use the secure cookie prefix there regardless of BETTER_AUTH_URL.
    useSecureCookies: isProduction,
    defaultCookieAttributes: {
      httpOnly: true,
      // The client and API live on separate Vercel domains in production, so
      // the session cookie must survive cross-site requests.
      sameSite: isProduction ? "none" : "lax",
      secure: isProduction,
      path: "/",
    },
  },

  hooks: {
    before: createAuthMiddleware(async (ctx) => {
      const field = PASSWORD_POLICY_FIELDS[ctx.path as keyof typeof PASSWORD_POLICY_FIELDS];
      if (!field) return;

      const body = ctx.body as Record<string, unknown> | undefined;
      const password = body?.[field];
      if (typeof password !== "string") return;

      const message = validatePasswordPolicy(password);
      if (message) {
        throw new APIError("BAD_REQUEST", { code: "INVALID_PASSWORD", message });
      }
    }),
  },

  telemetry: { enabled: false },
});

/** Express/Node handler for every route under `/api/auth/*`. */
export const authHandler = toNodeHandler(auth);

export type AuthSession = typeof auth.$Infer.Session;
export type AuthUser = AuthSession["user"];
