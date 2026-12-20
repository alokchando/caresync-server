import Stripe from "stripe";
import { clientOrigins, env } from "../config/env.js";
import { HttpError } from "./http-error.js";

/**
 * Stripe SDK access.
 *
 * The keys are optional in `config/env.ts` so the API can boot without a
 * Stripe account; every payment entry point calls these guards and fails with
 * a clear `503` instead of a crash.
 */
let client: Stripe | null = null;

/** Stripe Checkout Sessions must live at least 30 minutes; one hour is used. */
export const CHECKOUT_SESSION_TTL_MS = 60 * 60 * 1000;

export function isStripeConfigured(): boolean {
  return Boolean(env.STRIPE_SECRET_KEY);
}

export function getStripe(): Stripe {
  if (!env.STRIPE_SECRET_KEY) {
    throw new HttpError(
      503,
      "STRIPE_NOT_CONFIGURED",
      "Stripe is not configured. Set STRIPE_SECRET_KEY to enable payments.",
    );
  }

  if (!client) {
    client = new Stripe(env.STRIPE_SECRET_KEY, {
      appInfo: { name: "caresync-api" },
      maxNetworkRetries: 2,
      timeout: 20_000,
    });
  }

  return client;
}

export function getStripeWebhookSecret(): string {
  if (!env.STRIPE_WEBHOOK_SECRET) {
    throw new HttpError(
      503,
      "STRIPE_WEBHOOK_NOT_CONFIGURED",
      "Stripe webhooks are not configured. Set STRIPE_WEBHOOK_SECRET.",
    );
  }

  return env.STRIPE_WEBHOOK_SECRET;
}

function clientBaseUrl(): string {
  return clientOrigins[0] ?? env.SERVER_URL;
}

/**
 * Where Stripe sends the browser after a successful payment. Stripe replaces
 * `{CHECKOUT_SESSION_ID}` with the real session id. Override with
 * `STRIPE_SUCCESS_URL` when the client app uses a different route.
 */
export function checkoutSuccessUrl(): string {
  return env.STRIPE_SUCCESS_URL ?? `${clientBaseUrl()}/payments/success?session_id={CHECKOUT_SESSION_ID}`;
}

/** Where Stripe sends the browser when the customer abandons Checkout. */
export function checkoutCancelUrl(): string {
  return env.STRIPE_CANCEL_URL ?? `${clientBaseUrl()}/payments/cancel?session_id={CHECKOUT_SESSION_ID}`;
}

/** Safe, human-readable message for a Stripe SDK/network failure. */
export function stripeErrorMessage(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  return "Unknown Stripe error";
}
