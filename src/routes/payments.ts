import express, { Router, type RequestHandler } from "express";
import type Stripe from "stripe";
import { HttpError } from "../lib/http-error.js";
import { getStripe, getStripeWebhookSecret } from "../lib/stripe.js";
import { sendValidationError } from "../lib/validation.js";
import { requireAuth } from "../middleware/auth.js";
import {
  createCheckoutSession,
  getPayment,
  listPaymentAudits,
  listPayments,
  processStripeEvent,
  recordPaymentOutcome,
  syncPayment,
  syncPaymentStatus,
  toPublicPayment,
  toPublicPaymentAudit,
  type PaymentActor,
  type PaymentOutcome,
  type PaymentRefInput,
} from "../services/payments.js";
import {
  paymentAuditQuerySchema,
  paymentCheckoutBodySchema,
  paymentListQuerySchema,
  paymentOutcomeBodySchema,
  paymentRefBodySchema,
  paymentRefQuerySchema,
} from "./payments.schemas.js";

/**
 * Stripe Checkout payments for appointment bookings, mounted at
 * `/api/payments`.
 *
 * - Checkout Session creation: `POST /api/payments/checkout` (auth required).
 * - Webhook: `POST /api/payments/webhook` (Stripe signature verified against
 *   the raw body; excluded from the global `express.json()` in `app.ts`).
 * - Status sync after the Stripe redirect: `/success`, `/fail`, `/cancel` and
 *   `/status/:bookingRef`; `success` always reconciles with Stripe and never
 *   trusts the client to mark a payment paid.
 * - Audit trail: `GET /api/payments/audit` and
 *   `GET /api/payments/:bookingRef/audit` (role-scoped).
 */
export const paymentsRouter = Router();

function actorOf(user: { id: string; role: PaymentActor["role"] }): PaymentActor {
  return { id: user.id, role: user.role };
}

function pageMeta(total: number, page: number, limit: number) {
  return {
    total,
    page,
    limit,
    totalPages: Math.ceil(total / limit),
    hasNextPage: page * limit < total,
    hasPreviousPage: page > 1,
  };
}

function refFrom(data: {
  bookingRef?: string;
  sessionId?: string;
  session_id?: string;
}): PaymentRefInput {
  return {
    bookingRef: data.bookingRef,
    sessionId: data.sessionId ?? data.session_id,
  };
}

// ---------------------------------------------------------------------------
// Checkout Session creation
// ---------------------------------------------------------------------------

/**
 * POST /api/payments/checkout
 * Body: { appointmentId }. Creates (or reuses an open) Stripe Checkout Session
 * for the signed-in patient's appointment. `201` for a new session, `200` when
 * an unexpired session was reused.
 */
paymentsRouter.post("/checkout", requireAuth, async (req, res, next) => {
  try {
    const parsed = paymentCheckoutBodySchema.safeParse(req.body);
    if (!parsed.success) {
      sendValidationError(res, parsed.error);
      return;
    }

    const result = await createCheckoutSession(actorOf(req.user!), parsed.data);
    res.status(result.reused ? 200 : 201).json({
      payment: result.payment,
      checkoutUrl: result.checkoutUrl,
      sessionId: result.payment.sessionId,
      reused: result.reused,
    });
  } catch (error) {
    next(error);
  }
});

// ---------------------------------------------------------------------------
// Stripe webhook
// ---------------------------------------------------------------------------

/**
 * POST /api/payments/webhook
 * Raw JSON body + `Stripe-Signature` header. Verified, deduplicated by event
 * id, then `checkout.session.completed` / `payment_intent.succeeded` mark the
 * payment `paid` and persist `txId` (PaymentIntent id), `bookingRef` and the
 * paid/audit timestamps. Always returns `200` for events that are safely
 * ignored (unknown type / already processed); invalid signatures get `400`.
 */
paymentsRouter.post(
  "/webhook",
  express.raw({ type: "application/json", limit: "1mb" }),
  async (req, res, next) => {
    try {
      const signature = req.headers["stripe-signature"];
      if (!signature || typeof signature !== "string") {
        throw new HttpError(400, "INVALID_SIGNATURE", "Missing Stripe signature header");
      }

      const rawBody = Buffer.isBuffer(req.body) ? req.body : null;
      if (!rawBody || rawBody.length === 0) {
        throw new HttpError(400, "INVALID_PAYLOAD", "Webhook payload must be raw JSON");
      }

      const secret = getStripeWebhookSecret();
      let event: Stripe.Event;
      try {
        event = getStripe().webhooks.constructEvent(rawBody, signature, secret);
      } catch {
        throw new HttpError(400, "INVALID_SIGNATURE", "Stripe webhook signature verification failed");
      }

      const result = await processStripeEvent(event);
      res.json({
        received: true,
        duplicate: result.duplicate,
        handled: result.handled,
        bookingRef: result.payment?.bookingRef ?? null,
        status: result.payment?.status ?? null,
      });
    } catch (error) {
      next(error);
    }
  },
);

// ---------------------------------------------------------------------------
// Status sync routes (Stripe redirect landing pages)
// ---------------------------------------------------------------------------

/**
 * GET /api/payments/success?session_id=... | ?bookingRef=...
 * Reconciles the payment with Stripe and returns its current status. Marks
 * the payment paid only if Stripe reports `payment_status === "paid"`.
 */
paymentsRouter.get("/success", requireAuth, async (req, res, next) => {
  try {
    const parsed = paymentRefQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      sendValidationError(res, parsed.error, "(query)");
      return;
    }

    const payment = await syncPayment(actorOf(req.user!), refFrom(parsed.data));
    res.json({ payment, paid: payment.status === "paid" });
  } catch (error) {
    next(error);
  }
});

const failOrCancelHandler =
  (outcome: Extract<PaymentOutcome, "fail" | "cancel">): RequestHandler =>
  async (req, res, next) => {
    try {
      const fromQuery = req.method === "GET";
      const source = fromQuery ? req.query : req.body;
      const parsed = fromQuery
        ? paymentRefQuerySchema.safeParse(source)
        : paymentRefBodySchema.safeParse(source);
      if (!parsed.success) {
        sendValidationError(res, parsed.error, fromQuery ? "(query)" : "(body)");
        return;
      }

      const payment = await recordPaymentOutcome(
        actorOf(req.user!),
        refFrom(parsed.data),
        outcome,
      );
      res.json({ payment, paid: payment.status === "paid", status: payment.status });
    } catch (error) {
      next(error);
    }
  };

/**
 * GET|POST /api/payments/fail — record that Checkout failed for the customer.
 * Re-checks Stripe first so an already-paid session is never downgraded; if
 * still unpaid the Checkout Session is expired and the payment marked `failed`.
 */
paymentsRouter.get("/fail", requireAuth, failOrCancelHandler("fail"));
paymentsRouter.post("/fail", requireAuth, failOrCancelHandler("fail"));

/**
 * GET|POST /api/payments/cancel — record that the customer abandoned Checkout.
 * Same reconciliation/expiry rules as `/fail`, marking the payment `cancelled`.
 */
paymentsRouter.get("/cancel", requireAuth, failOrCancelHandler("cancel"));
paymentsRouter.post("/cancel", requireAuth, failOrCancelHandler("cancel"));

/**
 * GET /api/payments/status/:bookingRef — sync the payment status from Stripe
 * by booking reference and return `{ payment }`.
 */
paymentsRouter.get("/status/:bookingRef", requireAuth, async (req, res, next) => {
  try {
    const payment = await syncPaymentStatus(actorOf(req.user!), req.params.bookingRef ?? "");
    res.json({ payment });
  } catch (error) {
    next(error);
  }
});

/**
 * POST /api/payments/status/:bookingRef
 * Body: { outcome: "success" | "fail" | "cancel" }.
 * Single endpoint for the client redirect page to report what happened.
 */
paymentsRouter.post("/status/:bookingRef", requireAuth, async (req, res, next) => {
  try {
    const parsed = paymentOutcomeBodySchema.safeParse(req.body);
    if (!parsed.success) {
      sendValidationError(res, parsed.error);
      return;
    }

    const payment = await recordPaymentOutcome(
      actorOf(req.user!),
      { bookingRef: req.params.bookingRef ?? "" },
      parsed.data.outcome,
    );
    res.json({ payment, paid: payment.status === "paid" });
  } catch (error) {
    next(error);
  }
});

// ---------------------------------------------------------------------------
// Audit trail
// ---------------------------------------------------------------------------

/**
 * GET /api/payments/audit — role-scoped audit list (newest first).
 * Query: paymentId, appointmentId, bookingRef, action, status, fromDate,
 * toDate, sort, page, limit. `fromDate`/`toDate` are UTC calendar days.
 */
paymentsRouter.get("/audit", requireAuth, async (req, res, next) => {
  try {
    const parsed = paymentAuditQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      sendValidationError(res, parsed.error, "(query)");
      return;
    }

    const { docs, total, page, limit } = await listPaymentAudits(
      actorOf(req.user!),
      parsed.data,
    );
    res.json({
      data: docs.map(toPublicPaymentAudit),
      meta: pageMeta(total, page, limit),
    });
  } catch (error) {
    next(error);
  }
});

// ---------------------------------------------------------------------------
// Payment listing / detail
// ---------------------------------------------------------------------------

/**
 * GET /api/payments — role-scoped payment list.
 * Query: status, appointmentId, patientId, doctorId, bookingRef, date,
 * fromDate, toDate, sort, page, limit.
 */
paymentsRouter.get("/", requireAuth, async (req, res, next) => {
  try {
    const parsed = paymentListQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      sendValidationError(res, parsed.error, "(query)");
      return;
    }

    const { docs, total, page, limit } = await listPayments(actorOf(req.user!), parsed.data);
    res.json({
      data: docs.map(toPublicPayment),
      meta: pageMeta(total, page, limit),
    });
  } catch (error) {
    next(error);
  }
});

/**
 * GET /api/payments/:bookingRef/audit — audit entries for one payment.
 */
paymentsRouter.get("/:bookingRef/audit", requireAuth, async (req, res, next) => {
  try {
    const parsed = paymentAuditQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      sendValidationError(res, parsed.error, "(query)");
      return;
    }

    const payment = await getPayment(actorOf(req.user!), req.params.bookingRef ?? "");
    const { docs, total, page, limit } = await listPaymentAudits(actorOf(req.user!), {
      ...parsed.data,
      bookingRef: payment.bookingRef,
    });
    res.json({
      data: docs.map(toPublicPaymentAudit),
      meta: pageMeta(total, page, limit),
    });
  } catch (error) {
    next(error);
  }
});

/**
 * GET /api/payments/:bookingRef — single payment detail.
 */
paymentsRouter.get("/:bookingRef", requireAuth, async (req, res, next) => {
  try {
    const payment = await getPayment(actorOf(req.user!), req.params.bookingRef ?? "");
    res.json({ payment });
  } catch (error) {
    next(error);
  }
});
