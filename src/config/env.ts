import "dotenv/config";
import { z } from "zod";

/**
 * Environment contract for the CareSync API.
 *
 * Only the values required to boot the HTTP server are mandatory.
 * Third-party integrations (Better Auth, Stripe, Gemini) are optional so the
 * API can run locally before those accounts are provisioned — each feature
 * module validates its own keys at the point of use.
 */

/** Treat `KEY=` in a .env file as "not set" instead of an empty string. */
const emptyToUndefined = (value: unknown): unknown =>
  typeof value === "string" && value.trim() === "" ? undefined : value;

const optional = <T extends z.ZodTypeAny>(schema: T) =>
  z.preprocess(emptyToUndefined, schema.optional());

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.preprocess(
    emptyToUndefined,
    z.coerce.number().int().min(1).max(65535).default(4000),
  ),

  SERVER_URL: z.string().url().default("http://localhost:4000"),
  CLIENT_URL: z.preprocess(
    emptyToUndefined,
    z
      .string()
      .min(1, "CLIENT_URL is required")
      .default("http://localhost:3000")
      .transform((value) =>
        value
          .split(",")
          .map((origin) => origin.trim().replace(/\/+$/, ""))
          .filter(Boolean),
      )
      .pipe(z.array(z.string().url()).min(1)),
  ),

  MONGODB_URI: z.string().min(1, "MONGODB_URI is required"),
  MONGODB_DB: z.string().min(1).default("caresync"),

  // Better Auth needs a signing secret to boot; Google keys are optional so
  // email/password works before the OAuth client is provisioned.
  BETTER_AUTH_SECRET: z.string().min(32, "BETTER_AUTH_SECRET must be at least 32 characters"),
  BETTER_AUTH_URL: optional(z.string().url()),
  GOOGLE_CLIENT_ID: optional(z.string().min(1)),
  GOOGLE_CLIENT_SECRET: optional(z.string().min(1)),

  STRIPE_SECRET_KEY: optional(z.string().startsWith("sk_")),
  STRIPE_WEBHOOK_SECRET: optional(z.string().startsWith("whsec_")),
  // Redirect targets for Stripe Checkout; `{CHECKOUT_SESSION_ID}` is expanded
  // by Stripe. Defaults point at `<CLIENT_URL>/payments/{success,cancel}`.
  STRIPE_SUCCESS_URL: optional(z.string().url()),
  STRIPE_CANCEL_URL: optional(z.string().url()),

  GEMINI_API_KEY: optional(z.string().min(1)),
  GEMINI_MODEL: z.string().min(1).default("gemini-2.0-flash"),

  ADMIN_EMAIL: z.string().email().default("admin@gmail.com"),
  ADMIN_PASSWORD: z.string().min(8).default("12345678"),
});

export type Env = z.infer<typeof envSchema>;

function loadEnv(): Env {
  const parsed = envSchema.safeParse(process.env);

  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `  - ${issue.path.join(".") || "(root)"}: ${issue.message}`)
      .join("\n");

    console.error(`[env] Invalid environment configuration:\n${details}\n`);
    console.error("[env] Copy .env.example to .env and fill in the missing values.");
    process.exit(1);
  }

  return parsed.data;
}

export const env = loadEnv();

export const isProduction = env.NODE_ENV === "production";
export const isDevelopment = env.NODE_ENV === "development";

/** Origins allowed by CORS, derived from CLIENT_URL. */
export const clientOrigins = env.CLIENT_URL;
