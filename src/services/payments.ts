import { randomBytes } from "node:crypto";
import { ObjectId, type Db, type Filter, type Sort, type WithId } from "mongodb";
import type Stripe from "stripe";
import { getDb, resetDbConnectionOnTopologyClosedError } from "../db/mongo.js";
import { HttpError } from "../lib/http-error.js";
import type { Role } from "../lib/roles.js";
import {
  CHECKOUT_SESSION_TTL_MS,
  checkoutCancelUrl,
  checkoutSuccessUrl,
  getStripe,
  isStripeConfigured,
  stripeErrorMessage,
} from "../lib/stripe.js";
import { parseObjectId } from "../lib/users.js";
import {
  APPOINTMENTS_COLLECTION,
  type AppointmentDocument,
} from "./appointments.js";
import { DOCTORS_COLLECTION, type DoctorDocument } from "./doctors.js";

export const PAYMENTS_COLLECTION = "payments";
export const PAYMENT_AUDITS_COLLECTION = "payment_audits";
export const STRIPE_WEBHOOK_EVENTS_COLLECTION = "stripe_webhook_events";

export const PAYMENT_STATUSES = ["pending", "paid", "failed", "cancelled", "expired"] as const;
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

/** Outcomes reported by the client after the Stripe redirect. */
export const PAYMENT_OUTCOMES = ["success", "fail", "cancel"] as const;
export type PaymentOutcome = (typeof PAYMENT_OUTCOMES)[number];

export const PAYMENT_AUDIT_ACTIONS = [
  "checkout.created",
  "checkout.reused",
  "checkout.failed",
  "payment.paid",
  "payment.failed",
  "payment.cancelled",
  "payment.expired",
  "webhook.received",
] as const;
export type PaymentAuditAction = (typeof PAYMENT_AUDIT_ACTIONS)[number];

export const PAYMENT_SORTS = ["newest", "oldest"] as const;
export type PaymentSort = (typeof PAYMENT_SORTS)[number];

export const BOOKING_REF_PATTERN = /^CS-[A-F0-9]{10}$/i;

const PAYMENT_CURRENCY = "usd";
/** Stripe's minimum charge for USD is $0.50. */
const MINIMUM_AMOUNT_CENTS = 50;
/** Reuse an open Checkout Session only when it has at least this long left. */
const REUSE_MARGIN_MS = 60_000;

/**
 * One document per Checkout Session attempt for an appointment. A unique
 * partial index on `{ appointmentId } where status: "pending"` guarantees at
 * most one open checkout per appointment; failed/cancelled/expired attempts
 * stay as history and do not block a retry.
 */
export interface PaymentDocument {
  _id: ObjectId;
  appointmentId: ObjectId;
  patientId: ObjectId;
  patientName: string;
  doctorId: ObjectId;
  doctorName: string;
  clinic: string;
  /** Slot snapshot copied from the appointment. */
  date: string;
  startTime: string;
  endTime: string;
  /** Amount in minor units (cents). */
  amount: number;
  currency: string;
  status: PaymentStatus;
  /** Human-readable reference (also sent to Stripe as `client_reference_id`). */
  bookingRef: string;
  description: string;
  stripeSessionId: string | null;
  stripePaymentIntentId: string | null;
  checkoutUrl: string | null;
  checkoutExpiresAt: Date | null;
  /** Transaction id from Stripe (the PaymentIntent id) once paid. */
  txId: string | null;
  paidAt: Date | null;
  failedAt: Date | null;
  cancelledAt: Date | null;
  expiredAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface PaymentPublic {
  id: string;
  appointmentId: string;
  patientId: string;
  patientName: string;
  doctorId: string;
  doctorName: string;
  clinic: string;
  date: string;
  startTime: string;
  endTime: string;
  amount: number;
  currency: string;
  status: PaymentStatus;
  bookingRef: string;
  description: string;
  sessionId: string | null;
  checkoutUrl: string | null;
  checkoutExpiresAt: Date | null;
  txId: string | null;
  paidAt: Date | null;
  failedAt: Date | null;
  cancelledAt: Date | null;
  expiredAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

/** Append-only trail of everything that happened to a payment. */
export interface PaymentAuditDocument {
  _id: ObjectId;
  paymentId: ObjectId;
  bookingRef: string;
  appointmentId: ObjectId;
  patientId: ObjectId;
  doctorId: ObjectId;
  action: PaymentAuditAction;
  /** Payment status after the event. */
  status: PaymentStatus;
  actorType: "user" | "stripe" | "system";
  actorId: string | null;
  stripeEventId: string | null;
  eventType: string | null;
  txId: string | null;
  message: string;
  metadata: Record<string, unknown>;
  createdAt: Date;
}

export interface PaymentAuditPublic {
  id: string;
  paymentId: string;
  bookingRef: string;
  appointmentId: string;
  patientId: string;
  doctorId: string;
  action: PaymentAuditAction;
  status: PaymentStatus;
  actorType: "user" | "stripe" | "system";
  actorId: string | null;
  stripeEventId: string | null;
  eventType: string | null;
  txId: string | null;
  message: string;
  metadata: Record<string, unknown>;
  createdAt: Date;
}

/** Idempotency guard: one document per processed Stripe event id. */
interface StripeWebhookEventDocument {
  _id: string;
  type: string;
  createdAt: Date;
}

export interface PaymentActor {
  id: string;
  role: Role;
}

export interface CreateCheckoutInput {
  appointmentId: string;
}

export interface PaymentRefInput {
  bookingRef?: string;
  sessionId?: string;
}

export interface CheckoutResult {
  payment: PaymentPublic;
  checkoutUrl: string;
  reused: boolean;
}

export interface StripeEventResult {
  duplicate: boolean;
  handled: boolean;
  payment: PaymentPublic | null;
}

export interface PaymentListFilters {
  status?: PaymentStatus;
  appointmentId?: string;
  patientId?: string;
  doctorId?: string;
  bookingRef?: string;
  date?: string;
  fromDate?: string;
  toDate?: string;
  sort?: PaymentSort;
  page?: number;
  limit?: number;
}

export interface PaymentAuditListFilters {
  paymentId?: string;
  appointmentId?: string;
  bookingRef?: string;
  action?: PaymentAuditAction;
  status?: PaymentStatus;
  fromDate?: string;
  toDate?: string;
  sort?: PaymentSort;
  page?: number;
  limit?: number;
}

export interface PaymentPage {
  docs: WithId<PaymentDocument>[];
  total: number;
  page: number;
  limit: number;
}

export interface PaymentAuditPage {
  docs: WithId<PaymentAuditDocument>[];
  total: number;
  page: number;
  limit: number;
}

const DEFAULT_SORT: PaymentSort = "newest";
const DEFAULT_PAGE = 1;
const DEFAULT_LIMIT = 20;

const SORT_SPECS: Record<PaymentSort, Sort> = {
  newest: { createdAt: -1, _id: 1 },
  oldest: { createdAt: 1, _id: 1 },
};

async function paymentsCollection(db?: Db) {
  const database = db ?? (await getDb());
  return database.collection<PaymentDocument>(PAYMENTS_COLLECTION);
}

async function auditsCollection(db?: Db) {
  const database = db ?? (await getDb());
  return database.collection<PaymentAuditDocument>(PAYMENT_AUDITS_COLLECTION);
}

/** Idempotent index creation; call on boot (and from scripts/tests). */
export async function ensurePaymentIndexes(db?: Db): Promise<void> {
  const database = db ?? (await getDb());

  await database.collection<PaymentDocument>(PAYMENTS_COLLECTION).createIndexes([
    { key: { bookingRef: 1 }, name: "pay_bookingRef_uidx", unique: true },
    {
      key: { appointmentId: 1 },
      name: "pay_pending_appointment_uidx",
      unique: true,
      partialFilterExpression: { status: "pending" },
    },
    {
      key: { stripeSessionId: 1 },
      name: "pay_session_uidx",
      unique: true,
      partialFilterExpression: { stripeSessionId: { $type: "string" } },
    },
    { key: { patientId: 1, createdAt: -1 }, name: "pay_patient_idx" },
    { key: { doctorId: 1, createdAt: -1 }, name: "pay_doctor_idx" },
    { key: { status: 1, createdAt: -1 }, name: "pay_status_idx" },
    { key: { createdAt: -1 }, name: "pay_created_idx" },
  ]);

  await database.collection<PaymentAuditDocument>(PAYMENT_AUDITS_COLLECTION).createIndexes([
    { key: { paymentId: 1, createdAt: -1 }, name: "payaudit_payment_idx" },
    { key: { bookingRef: 1, createdAt: -1 }, name: "payaudit_booking_idx" },
    { key: { patientId: 1, createdAt: -1 }, name: "payaudit_patient_idx" },
    { key: { doctorId: 1, createdAt: -1 }, name: "payaudit_doctor_idx" },
    { key: { action: 1, createdAt: -1 }, name: "payaudit_action_idx" },
    { key: { stripeEventId: 1 }, name: "payaudit_event_idx" },
    { key: { createdAt: -1 }, name: "payaudit_created_idx" },
  ]);

  await database.collection<StripeWebhookEventDocument>(STRIPE_WEBHOOK_EVENTS_COLLECTION).createIndexes([
    { key: { createdAt: 1 }, name: "stripe_event_ttl", expireAfterSeconds: 60 * 60 * 24 * 30 },
  ]);
}

export function toPublicPayment(doc: PaymentDocument): PaymentPublic {
  return {
    id: doc._id.toHexString(),
    appointmentId: doc.appointmentId.toHexString(),
    patientId: doc.patientId.toHexString(),
    patientName: doc.patientName,
    doctorId: doc.doctorId.toHexString(),
    doctorName: doc.doctorName,
    clinic: doc.clinic,
    date: doc.date,
    startTime: doc.startTime,
    endTime: doc.endTime,
    amount: doc.amount,
    currency: doc.currency,
    status: doc.status,
    bookingRef: doc.bookingRef,
    description: doc.description,
    sessionId: doc.stripeSessionId,
    checkoutUrl: doc.checkoutUrl,
    checkoutExpiresAt: doc.checkoutExpiresAt,
    txId: doc.txId,
    paidAt: doc.paidAt,
    failedAt: doc.failedAt,
    cancelledAt: doc.cancelledAt,
    expiredAt: doc.expiredAt,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

export function toPublicPaymentAudit(doc: PaymentAuditDocument): PaymentAuditPublic {
  return {
    id: doc._id.toHexString(),
    paymentId: doc.paymentId.toHexString(),
    bookingRef: doc.bookingRef,
    appointmentId: doc.appointmentId.toHexString(),
    patientId: doc.patientId.toHexString(),
    doctorId: doc.doctorId.toHexString(),
    action: doc.action,
    status: doc.status,
    actorType: doc.actorType,
    actorId: doc.actorId,
    stripeEventId: doc.stripeEventId,
    eventType: doc.eventType,
    txId: doc.txId,
    message: doc.message,
    metadata: doc.metadata,
    createdAt: doc.createdAt,
  };
}

function isDuplicateKeyError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { code?: unknown }).code === 11000
  );
}

function generateBookingRef(): string {
  return `CS-${randomBytes(5).toString("hex").toUpperCase()}`;
}

/** Validate and canonicalize a booking reference (`CS-XXXXXXXXXX`). */
export function parseBookingRef(value: string): string {
  const normalized = value.trim().toUpperCase();
  if (!BOOKING_REF_PATTERN.test(normalized)) {
    throw new HttpError(400, "INVALID_BOOKING_REF", "bookingRef must look like CS-XXXXXXXXXX");
  }
  return normalized;
}

function formatAmount(amount: number, currency: string): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: currency.toUpperCase(),
  }).format(amount / 100);
}

/** Admins see everything; the patient and the attending doctor see their own. */
function canViewPayment(doc: PaymentDocument, actor: PaymentActor): boolean {
  if (actor.role === "admin") return true;
  return (
    doc.patientId.toHexString() === actor.id || doc.doctorId.toHexString() === actor.id
  );
}

function forbiddenPayment(): HttpError {
  return new HttpError(403, "FORBIDDEN", "You do not have permission to access this payment");
}

async function requirePaymentByRef(bookingRef: string): Promise<WithId<PaymentDocument>> {
  const normalized = parseBookingRef(bookingRef);
  const payments = await paymentsCollection();
  const payment = await payments.findOne({ bookingRef: normalized });
  if (!payment) throw new HttpError(404, "PAYMENT_NOT_FOUND", "Payment not found");
  return payment;
}

async function requirePaymentByRefOrSession(
  actor: PaymentActor,
  ref: PaymentRefInput,
): Promise<WithId<PaymentDocument>> {
  const payments = await paymentsCollection();
  let payment: WithId<PaymentDocument> | null = null;

  if (ref.bookingRef) {
    payment = await payments.findOne({ bookingRef: parseBookingRef(ref.bookingRef) });
  }
  if (!payment && ref.sessionId) {
    payment = await payments.findOne({ stripeSessionId: ref.sessionId });
  }
  if (!payment) throw new HttpError(404, "PAYMENT_NOT_FOUND", "Payment not found");
  if (!canViewPayment(payment, actor)) throw forbiddenPayment();
  return payment;
}

// ---------------------------------------------------------------------------
// Audit trail
// ---------------------------------------------------------------------------

interface AuditContext {
  actorType: "user" | "stripe" | "system";
  actorId?: string | null;
  stripeEventId?: string | null;
  eventType?: string | null;
  txId?: string | null;
  message: string;
  metadata?: Record<string, unknown>;
  createdAt?: Date;
}

/**
 * Best-effort audit write: the payment state change has already happened, so a
 * failed audit insert is logged rather than failing the request (Stripe would
 * otherwise retry an already-applied event, which is deduplicated).
 */
async function recordAudit(
  payment: PaymentDocument,
  action: PaymentAuditAction,
  status: PaymentStatus,
  context: AuditContext,
): Promise<void> {
  try {
    const audits = await auditsCollection();
    await audits.insertOne({
      _id: new ObjectId(),
      paymentId: payment._id,
      bookingRef: payment.bookingRef,
      appointmentId: payment.appointmentId,
      patientId: payment.patientId,
      doctorId: payment.doctorId,
      action,
      status,
      actorType: context.actorType,
      actorId: context.actorId ?? null,
      stripeEventId: context.stripeEventId ?? null,
      eventType: context.eventType ?? null,
      txId: context.txId ?? payment.txId ?? null,
      message: context.message,
      metadata: context.metadata ?? {},
      createdAt: context.createdAt ?? new Date(),
    });
  } catch (error) {
    resetDbConnectionOnTopologyClosedError(error);
    console.error(
      "[payments] failed to write audit entry:",
      error instanceof Error ? error.message : error,
    );
  }
}

// ---------------------------------------------------------------------------
// Status state machine
// ---------------------------------------------------------------------------

interface StatusDetails {
  /** Event timestamp; defaults to now. */
  at?: Date;
  txId?: string | null;
  sessionId?: string | null;
}

interface StatusAuditContext {
  actorType: "user" | "stripe" | "system";
  actorId?: string | null;
  stripeEventId?: string | null;
  eventType?: string | null;
  message?: string;
  metadata?: Record<string, unknown>;
}

/**
 * Apply a status transition.
 *
 * Stripe is authoritative: a `paid` payment is never downgraded by a redirect
 * or an out-of-order event. A client-reported `failed`/`cancelled` can still be
 * corrected to `paid` when the webhook (or a status sync) confirms the charge.
 */
async function applyStatus(
  payment: WithId<PaymentDocument>,
  target: PaymentStatus,
  details: StatusDetails = {},
): Promise<{ payment: WithId<PaymentDocument>; changed: boolean }> {
  if (payment.status === "paid" && target !== "paid") {
    return { payment, changed: false };
  }

  const now = new Date();
  const set: Partial<PaymentDocument> = { updatedAt: now };
  let changed = false;

  if (target === "paid") {
    if (payment.status !== "paid") {
      set.status = "paid";
      set.paidAt = details.at ?? now;
      changed = true;
    }
    // The transaction id is immutable once recorded.
    if (!payment.txId && details.txId) {
      set.txId = details.txId;
      set.stripePaymentIntentId = details.txId;
      changed = true;
    }
    if (!payment.stripeSessionId && details.sessionId) {
      set.stripeSessionId = details.sessionId;
      changed = true;
    }
  } else {
    // failed / cancelled / expired are terminal for client/failure/expiry
    // signals; only a verified Stripe payment may override them.
    if (payment.status !== "pending") return { payment, changed: false };
    set.status = target;
    if (target === "failed") set.failedAt = now;
    if (target === "cancelled") set.cancelledAt = now;
    if (target === "expired") set.expiredAt = now;
    changed = true;
  }

  if (!changed) return { payment, changed: false };

  const payments = await paymentsCollection();
  const updated = await payments.findOneAndUpdate(
    { _id: payment._id },
    { $set: set },
    { returnDocument: "after" },
  );
  return { payment: updated ?? payment, changed: true };
}

async function markPaid(
  payment: WithId<PaymentDocument>,
  details: StatusDetails,
  context: StatusAuditContext,
): Promise<WithId<PaymentDocument>> {
  const { payment: updated, changed } = await applyStatus(payment, "paid", details);
  if (changed) {
    await recordAudit(updated, "payment.paid", "paid", {
      actorType: context.actorType,
      actorId: context.actorId ?? null,
      stripeEventId: context.stripeEventId ?? null,
      eventType: context.eventType ?? null,
      txId: updated.txId,
      message:
        context.message ??
        `Payment ${updated.bookingRef} marked paid${updated.txId ? ` (txId ${updated.txId})` : ""}`,
      metadata: {
        bookingRef: updated.bookingRef,
        txId: updated.txId,
        amount: updated.amount,
        currency: updated.currency,
        paidAt: updated.paidAt,
        ...(context.metadata ?? {}),
      },
      createdAt: details.at,
    });
  }
  return updated;
}

async function markFailed(
  payment: WithId<PaymentDocument>,
  context: StatusAuditContext,
): Promise<WithId<PaymentDocument>> {
  const { payment: updated, changed } = await applyStatus(payment, "failed");
  if (changed) {
    await recordAudit(updated, "payment.failed", "failed", {
      actorType: context.actorType,
      actorId: context.actorId ?? null,
      stripeEventId: context.stripeEventId ?? null,
      eventType: context.eventType ?? null,
      message: context.message ?? `Payment ${updated.bookingRef} marked failed`,
      metadata: context.metadata,
    });
  }
  return updated;
}

async function markCancelled(
  payment: WithId<PaymentDocument>,
  context: StatusAuditContext,
): Promise<WithId<PaymentDocument>> {
  const { payment: updated, changed } = await applyStatus(payment, "cancelled");
  if (changed) {
    await recordAudit(updated, "payment.cancelled", "cancelled", {
      actorType: context.actorType,
      actorId: context.actorId ?? null,
      stripeEventId: context.stripeEventId ?? null,
      eventType: context.eventType ?? null,
      message: context.message ?? `Payment ${updated.bookingRef} marked cancelled`,
      metadata: context.metadata,
    });
  }
  return updated;
}

async function markExpired(
  payment: WithId<PaymentDocument>,
  context: StatusAuditContext,
): Promise<WithId<PaymentDocument>> {
  const { payment: updated, changed } = await applyStatus(payment, "expired");
  if (changed) {
    await recordAudit(updated, "payment.expired", "expired", {
      actorType: context.actorType,
      actorId: context.actorId ?? null,
      stripeEventId: context.stripeEventId ?? null,
      eventType: context.eventType ?? null,
      message: context.message ?? `Payment ${updated.bookingRef} expired`,
      metadata: context.metadata,
    });
  }
  return updated;
}

// ---------------------------------------------------------------------------
// Checkout session creation
// ---------------------------------------------------------------------------

/**
 * Create (or reuse) a Stripe Checkout Session for an appointment.
 *
 * Flow: book the slot first (`POST /api/appointments`), then call this route
 * with the returned appointment id. The amount comes from the doctor's
 * `fee` (whole USD) and is stored in cents. Identity and slot details are
 * snapshotted onto the payment so the record stays meaningful if the
 * appointment is later edited.
 */
export async function createCheckoutSession(
  actor: PaymentActor,
  input: CreateCheckoutInput,
): Promise<CheckoutResult> {
  if (!isStripeConfigured()) {
    throw new HttpError(
      503,
      "STRIPE_NOT_CONFIGURED",
      "Stripe is not configured. Set STRIPE_SECRET_KEY to enable payments.",
    );
  }
  const stripe = getStripe();

  const appointmentObjectId = parseObjectId(input.appointmentId);
  if (!appointmentObjectId) throw new HttpError(400, "INVALID_ID", "Invalid appointment id");

  const db = await getDb();
  const appointment = await db
    .collection<AppointmentDocument>(APPOINTMENTS_COLLECTION)
    .findOne({ _id: appointmentObjectId });
  if (!appointment) {
    throw new HttpError(404, "APPOINTMENT_NOT_FOUND", "Appointment not found");
  }

  const isPatient = appointment.patientId.toHexString() === actor.id;
  if (!isPatient && actor.role !== "admin") {
    throw new HttpError(403, "FORBIDDEN", "You can only pay for your own appointments");
  }
  if (appointment.status !== "pending" && appointment.status !== "confirmed") {
    throw new HttpError(
      409,
      "APPOINTMENT_NOT_PAYABLE",
      `An appointment that is ${appointment.status} cannot be paid`,
    );
  }

  const doctor = await db
    .collection<DoctorDocument>(DOCTORS_COLLECTION)
    .findOne({ userId: appointment.doctorId });
  if (!doctor) {
    throw new HttpError(404, "DOCTOR_NOT_FOUND", "Doctor profile not found for this appointment");
  }

  const amount = Math.round(doctor.fee * 100);
  if (!Number.isFinite(amount) || amount < MINIMUM_AMOUNT_CENTS) {
    throw new HttpError(
      400,
      "FEE_NOT_CONFIGURED",
      `The doctor consultation fee must be at least ${formatAmount(MINIMUM_AMOUNT_CENTS, PAYMENT_CURRENCY)} before a Checkout session can be created`,
    );
  }

  const payments = await paymentsCollection();
  const paid = await payments.findOne({ appointmentId: appointment._id, status: "paid" });
  if (paid) {
    throw new HttpError(
      409,
      "ALREADY_PAID",
      `This appointment has already been paid (${paid.bookingRef})`,
    );
  }

  const now = new Date();
  const pending = await payments.findOne(
    { appointmentId: appointment._id, status: "pending" },
    { sort: { createdAt: -1 } },
  );

  if (
    pending?.checkoutUrl &&
    pending.checkoutExpiresAt &&
    pending.checkoutExpiresAt.getTime() > now.getTime() + REUSE_MARGIN_MS
  ) {
    await recordAudit(pending, "checkout.reused", pending.status, {
      actorType: "user",
      actorId: actor.id,
      message: `Reused the open Checkout Session for ${pending.bookingRef}`,
      metadata: { sessionId: pending.stripeSessionId },
    });
    return {
      payment: toPublicPayment(pending),
      checkoutUrl: pending.checkoutUrl,
      reused: true,
    };
  }

  if (pending) {
    // The stored session is expired (or never got a URL). Close it out so the
    // unique partial index frees the appointment for a fresh attempt.
    await markExpired(pending, {
      actorType: "system",
      message: `Checkout Session for ${pending.bookingRef} expired before payment`,
    });
  }

  const paymentId = new ObjectId();
  const bookingRef = generateBookingRef();
  const description = `${appointment.doctorName} · ${appointment.clinic} · ${appointment.date} ${appointment.startTime}-${appointment.endTime}`;

  const doc: PaymentDocument = {
    _id: paymentId,
    appointmentId: appointment._id,
    patientId: appointment.patientId,
    patientName: appointment.patientName,
    doctorId: appointment.doctorId,
    doctorName: appointment.doctorName,
    clinic: appointment.clinic,
    date: appointment.date,
    startTime: appointment.startTime,
    endTime: appointment.endTime,
    amount,
    currency: PAYMENT_CURRENCY,
    status: "pending",
    bookingRef,
    description,
    stripeSessionId: null,
    stripePaymentIntentId: null,
    checkoutUrl: null,
    checkoutExpiresAt: null,
    txId: null,
    paidAt: null,
    failedAt: null,
    cancelledAt: null,
    expiredAt: null,
    createdAt: now,
    updatedAt: now,
  };

  try {
    await payments.insertOne(doc);
  } catch (error) {
    if (isDuplicateKeyError(error)) {
      // Another request won the race for this appointment's open checkout.
      const concurrent = await payments.findOne(
        { appointmentId: appointment._id, status: "pending" },
        { sort: { createdAt: -1 } },
      );
      if (concurrent?.checkoutUrl) {
        return {
          payment: toPublicPayment(concurrent),
          checkoutUrl: concurrent.checkoutUrl,
          reused: true,
        };
      }
      throw new HttpError(
        409,
        "CHECKOUT_IN_PROGRESS",
        "A checkout session is already being created for this appointment",
      );
    }
    throw error;
  }

  const expiresAt = new Date(now.getTime() + CHECKOUT_SESSION_TTL_MS);
  const metadata: Record<string, string> = {
    bookingRef,
    paymentId: paymentId.toHexString(),
    appointmentId: appointment._id.toHexString(),
    patientId: appointment.patientId.toHexString(),
    doctorId: appointment.doctorId.toHexString(),
  };

  let session: Stripe.Checkout.Session;
  try {
    session = await stripe.checkout.sessions.create({
      mode: "payment",
      line_items: [
        {
          quantity: 1,
          price_data: {
            currency: PAYMENT_CURRENCY,
            unit_amount: amount,
            product_data: {
              name: `Consultation with ${appointment.doctorName}`,
              description,
            },
          },
        },
      ],
      client_reference_id: bookingRef,
      metadata,
      payment_intent_data: { metadata },
      success_url: checkoutSuccessUrl(),
      cancel_url: checkoutCancelUrl(),
      expires_at: Math.floor(expiresAt.getTime() / 1000),
    });
  } catch (error) {
    await markFailed(doc, {
      actorType: "user",
      actorId: actor.id,
      message: `Stripe Checkout session creation failed: ${stripeErrorMessage(error)}`,
      metadata: { source: "checkout" },
    });
    console.error("[payments] Checkout Session creation failed:", stripeErrorMessage(error));
    throw new HttpError(
      502,
      "STRIPE_ERROR",
      `Could not create the Stripe Checkout session: ${stripeErrorMessage(error)}`,
      undefined,
    );
  }

  if (!session.url) {
    await markFailed(doc, {
      actorType: "user",
      actorId: actor.id,
      message: "Stripe did not return a Checkout URL",
      metadata: { source: "checkout", sessionId: session.id },
    });
    throw new HttpError(502, "STRIPE_ERROR", "Stripe did not return a Checkout URL");
  }

  const checkoutExpiresAt = new Date(session.expires_at * 1000);
  const updated = await payments.findOneAndUpdate(
    { _id: paymentId },
    {
      $set: {
        stripeSessionId: session.id,
        checkoutUrl: session.url,
        checkoutExpiresAt,
        updatedAt: new Date(),
      },
    },
    { returnDocument: "after" },
  );
  const finalDoc: PaymentDocument = updated ?? {
    ...doc,
    stripeSessionId: session.id,
    checkoutUrl: session.url,
    checkoutExpiresAt,
  };

  await recordAudit(finalDoc, "checkout.created", "pending", {
    actorType: "user",
    actorId: actor.id,
    message: `Checkout Session created for ${formatAmount(amount, PAYMENT_CURRENCY)} (${bookingRef})`,
    metadata: {
      bookingRef,
      sessionId: session.id,
      amount,
      currency: PAYMENT_CURRENCY,
      expiresAt: checkoutExpiresAt,
    },
  });

  return {
    payment: toPublicPayment(finalDoc),
    checkoutUrl: session.url,
    reused: false,
  };
}

// ---------------------------------------------------------------------------
// Stripe webhook processing
// ---------------------------------------------------------------------------

async function claimStripeEvent(event: Stripe.Event): Promise<boolean> {
  const db = await getDb();
  try {
    await db.collection<StripeWebhookEventDocument>(STRIPE_WEBHOOK_EVENTS_COLLECTION).insertOne({
      _id: event.id,
      type: event.type,
      createdAt: new Date(),
    });
    return true;
  } catch (error) {
    if (isDuplicateKeyError(error)) return false;
    throw error;
  }
}

async function releaseStripeEvent(eventId: string): Promise<void> {
  try {
    const db = await getDb();
    await db
      .collection<StripeWebhookEventDocument>(STRIPE_WEBHOOK_EVENTS_COLLECTION)
      .deleteOne({ _id: eventId });
  } catch (error) {
    resetDbConnectionOnTopologyClosedError(error);
    console.error(
      "[payments] failed to release Stripe event claim:",
      error instanceof Error ? error.message : error,
    );
  }
}

async function findPaymentForSession(
  session: Stripe.Checkout.Session,
): Promise<WithId<PaymentDocument> | null> {
  const payments = await paymentsCollection();
  const bySession = await payments.findOne({ stripeSessionId: session.id });
  if (bySession) return bySession;

  const bookingRef = session.client_reference_id ?? session.metadata?.bookingRef ?? null;
  if (bookingRef) return payments.findOne({ bookingRef });
  return null;
}

async function findPaymentForIntent(
  intent: Stripe.PaymentIntent,
): Promise<WithId<PaymentDocument> | null> {
  const payments = await paymentsCollection();
  const byIntent = await payments.findOne({ stripePaymentIntentId: intent.id });
  if (byIntent) return byIntent;

  const bookingRef = intent.metadata?.bookingRef ?? null;
  if (bookingRef) return payments.findOne({ bookingRef });
  return null;
}

function paymentIntentId(session: Stripe.Checkout.Session): string | null {
  if (typeof session.payment_intent === "string") return session.payment_intent;
  return session.payment_intent?.id ?? null;
}

async function handleCheckoutSessionCompleted(
  event: Stripe.Event,
): Promise<{ handled: boolean; payment: PaymentPublic | null }> {
  const session = event.data.object as Stripe.Checkout.Session;
  const payment = await findPaymentForSession(session);
  if (!payment) {
    console.warn(
      `[payments] no payment found for Checkout Session ${session.id} (${event.type})`,
    );
    return { handled: false, payment: null };
  }

  if (session.payment_status !== "paid") {
    // Asynchronous payment methods complete later; wait for
    // `checkout.session.async_payment_succeeded`.
    await recordAudit(payment, "webhook.received", payment.status, {
      actorType: "stripe",
      stripeEventId: event.id,
      eventType: event.type,
      message: `Checkout Session completed with payment_status=${session.payment_status}; awaiting asynchronous payment`,
      metadata: { sessionId: session.id },
    });
    return { handled: true, payment: toPublicPayment(payment) };
  }

  const txId = paymentIntentId(session);
  const at = new Date(event.created * 1000);
  const updated = await markPaid(
    payment,
    { at, txId, sessionId: session.id },
    {
      actorType: "stripe",
      stripeEventId: event.id,
      eventType: event.type,
      message: `Stripe confirmed payment for ${payment.bookingRef}${txId ? ` (txId ${txId})` : ""}`,
      metadata: {
        bookingRef: payment.bookingRef,
        sessionId: session.id,
        paymentStatus: session.payment_status,
        amountTotal: session.amount_total ?? null,
        currency: session.currency ?? null,
      },
    },
  );
  return { handled: true, payment: toPublicPayment(updated) };
}

async function handleCheckoutSessionFailed(
  event: Stripe.Event,
): Promise<{ handled: boolean; payment: PaymentPublic | null }> {
  const session = event.data.object as Stripe.Checkout.Session;
  const payment = await findPaymentForSession(session);
  if (!payment) {
    console.warn(
      `[payments] no payment found for Checkout Session ${session.id} (${event.type})`,
    );
    return { handled: false, payment: null };
  }

  const updated = await markFailed(payment, {
    actorType: "stripe",
    stripeEventId: event.id,
    eventType: event.type,
    message: `Stripe reported the asynchronous payment failed for ${payment.bookingRef}`,
    metadata: { sessionId: session.id },
  });
  return { handled: true, payment: toPublicPayment(updated) };
}

async function handleCheckoutSessionExpired(
  event: Stripe.Event,
): Promise<{ handled: boolean; payment: PaymentPublic | null }> {
  const session = event.data.object as Stripe.Checkout.Session;
  const payment = await findPaymentForSession(session);
  if (!payment) {
    console.warn(
      `[payments] no payment found for Checkout Session ${session.id} (${event.type})`,
    );
    return { handled: false, payment: null };
  }

  const updated = await markExpired(payment, {
    actorType: "stripe",
    stripeEventId: event.id,
    eventType: event.type,
    message: `Stripe Checkout Session ${session.id} expired for ${payment.bookingRef}`,
    metadata: { sessionId: session.id },
  });
  return { handled: true, payment: toPublicPayment(updated) };
}

async function handlePaymentIntentSucceeded(
  event: Stripe.Event,
): Promise<{ handled: boolean; payment: PaymentPublic | null }> {
  const intent = event.data.object as Stripe.PaymentIntent;
  const payment = await findPaymentForIntent(intent);
  if (!payment) {
    console.warn(`[payments] no payment found for PaymentIntent ${intent.id} (${event.type})`);
    return { handled: false, payment: null };
  }

  const at = new Date(event.created * 1000);
  const updated = await markPaid(
    payment,
    { at, txId: intent.id },
    {
      actorType: "stripe",
      stripeEventId: event.id,
      eventType: event.type,
      message: `Stripe confirmed PaymentIntent ${intent.id} for ${payment.bookingRef}`,
      metadata: { paymentIntentId: intent.id, amountReceived: intent.amount_received },
    },
  );
  return { handled: true, payment: toPublicPayment(updated) };
}

async function handlePaymentIntentFailed(
  event: Stripe.Event,
): Promise<{ handled: boolean; payment: PaymentPublic | null }> {
  const intent = event.data.object as Stripe.PaymentIntent;
  const payment = await findPaymentForIntent(intent);
  if (!payment) {
    console.warn(`[payments] no payment found for PaymentIntent ${intent.id} (${event.type})`);
    return { handled: false, payment: null };
  }

  // A declined attempt inside Checkout does not close the session: the
  // customer can retry with another card, so the payment stays pending.
  await recordAudit(payment, "webhook.received", payment.status, {
    actorType: "stripe",
    stripeEventId: event.id,
    eventType: event.type,
    txId: intent.id,
    message: `Stripe reported a failed payment attempt (${intent.last_payment_error?.message ?? "declined"}); Checkout may still be open for retry`,
    metadata: { paymentIntentId: intent.id, paymentIntentStatus: intent.status },
  });
  return { handled: true, payment: toPublicPayment(payment) };
}

async function handleStripeEvent(
  event: Stripe.Event,
): Promise<{ handled: boolean; payment: PaymentPublic | null }> {
  switch (event.type) {
    case "checkout.session.completed":
    case "checkout.session.async_payment_succeeded":
      return handleCheckoutSessionCompleted(event);
    case "checkout.session.async_payment_failed":
      return handleCheckoutSessionFailed(event);
    case "checkout.session.expired":
      return handleCheckoutSessionExpired(event);
    case "payment_intent.succeeded":
      return handlePaymentIntentSucceeded(event);
    case "payment_intent.payment_failed":
      return handlePaymentIntentFailed(event);
    default:
      console.log(`[payments] ignoring Stripe event ${event.type} (${event.id})`);
      return { handled: false, payment: null };
  }
}

/**
 * Process an already signature-verified Stripe event exactly once.
 *
 * The event id is claimed in `stripe_webhook_events` before handling, so
 * Stripe's at-least-once delivery cannot double-apply a payment. If handling
 * throws, the claim is released so Stripe's retry is processed again.
 */
export async function processStripeEvent(event: Stripe.Event): Promise<StripeEventResult> {
  const claimed = await claimStripeEvent(event);
  if (!claimed) {
    return { duplicate: true, handled: false, payment: null };
  }

  try {
    const result = await handleStripeEvent(event);
    return { duplicate: false, ...result };
  } catch (error) {
    await releaseStripeEvent(event.id);
    throw error;
  }
}

// ---------------------------------------------------------------------------
// Status sync (success / fail / cancel) and reads
// ---------------------------------------------------------------------------

/** Pull the authoritative state of the Checkout Session from Stripe. */
async function reconcileWithStripe(
  payment: WithId<PaymentDocument>,
): Promise<WithId<PaymentDocument>> {
  if (!payment.stripeSessionId || !isStripeConfigured()) return payment;

  let session: Stripe.Checkout.Session;
  try {
    session = await getStripe().checkout.sessions.retrieve(payment.stripeSessionId);
  } catch (error) {
    // A transient Stripe outage must not break the status endpoint; the stored
    // state is returned and the webhook will reconcile later.
    console.error(
      `[payments] failed to retrieve Checkout Session ${payment.stripeSessionId}:`,
      stripeErrorMessage(error),
    );
    return payment;
  }

  const txId = paymentIntentId(session);

  if (session.payment_status === "paid") {
    return markPaid(
      payment,
      { txId, sessionId: session.id },
      {
        actorType: "system",
        message: `Reconciled ${payment.bookingRef} with Stripe: Checkout Session ${session.id} is paid`,
        metadata: {
          sessionId: session.id,
          amountTotal: session.amount_total ?? null,
          currency: session.currency ?? null,
          source: "status_sync",
        },
      },
    );
  }

  if (session.status === "expired") {
    return markExpired(payment, {
      actorType: "system",
      message: `Reconciled ${payment.bookingRef} with Stripe: Checkout Session ${session.id} expired`,
      metadata: { sessionId: session.id, source: "status_sync" },
    });
  }

  return payment;
}

/** Close the Stripe session so a fail/cancel redirect cannot be paid later. */
async function expireCheckoutSession(payment: WithId<PaymentDocument>): Promise<void> {
  if (!payment.stripeSessionId || !isStripeConfigured()) return;
  try {
    await getStripe().checkout.sessions.expire(payment.stripeSessionId);
  } catch (error) {
    // Sessions that are already paid/expired cannot be expired; the webhook
    // remains the source of truth and can still mark the payment paid.
    console.warn(
      `[payments] could not expire Checkout Session ${payment.stripeSessionId}: ${stripeErrorMessage(error)}`,
    );
  }
}

/** Sync a payment from Stripe by booking reference (or Stripe session id). */
export async function syncPayment(
  actor: PaymentActor,
  ref: PaymentRefInput,
): Promise<PaymentPublic> {
  const payment = await requirePaymentByRefOrSession(actor, ref);
  return toPublicPayment(await reconcileWithStripe(payment));
}

/** Sync a payment from Stripe by booking reference. */
export async function syncPaymentStatus(
  actor: PaymentActor,
  bookingRef: string,
): Promise<PaymentPublic> {
  const payment = await requirePaymentByRef(bookingRef);
  if (!canViewPayment(payment, actor)) throw forbiddenPayment();
  return toPublicPayment(await reconcileWithStripe(payment));
}

/**
 * Record the result reported by the client redirect.
 *
 * `success` only ever syncs with Stripe (a client claim never marks a payment
 * paid). `fail`/`cancel` first re-check Stripe, then close the session and
 * record the outcome; a later verified webhook can still correct it to paid.
 */
export async function recordPaymentOutcome(
  actor: PaymentActor,
  ref: PaymentRefInput,
  outcome: PaymentOutcome,
): Promise<PaymentPublic> {
  const payment = await requirePaymentByRefOrSession(actor, ref);
  const reconciled = await reconcileWithStripe(payment);

  if (reconciled.status === "paid" || outcome === "success") {
    return toPublicPayment(reconciled);
  }

  await expireCheckoutSession(reconciled);

  if (outcome === "fail") {
    const failed = await markFailed(reconciled, {
      actorType: "user",
      actorId: actor.id,
      message: `Checkout reported as failed for ${reconciled.bookingRef}`,
      metadata: { source: "client_redirect", outcome },
    });
    return toPublicPayment(failed);
  }

  const cancelled = await markCancelled(reconciled, {
    actorType: "user",
    actorId: actor.id,
    message: `Checkout cancelled for ${reconciled.bookingRef}`,
    metadata: { source: "client_redirect", outcome },
  });
  return toPublicPayment(cancelled);
}

/** Single payment by booking reference, visible to its patient/doctor/admins. */
export async function getPayment(
  actor: PaymentActor,
  bookingRef: string,
): Promise<PaymentPublic> {
  const payment = await requirePaymentByRef(bookingRef);
  if (!canViewPayment(payment, actor)) throw forbiddenPayment();
  return toPublicPayment(payment);
}

function actorObjectId(actor: PaymentActor): ObjectId {
  const objectId = parseObjectId(actor.id);
  if (!objectId) throw new HttpError(401, "UNAUTHORIZED", "Authentication required");
  return objectId;
}

/**
 * Role-scoped payment listing:
 * - `user`: own payments (as patient);
 * - `operator`: payments where they are the patient or the doctor;
 * - `admin`: everything.
 */
export async function listPayments(
  actor: PaymentActor,
  filters: PaymentListFilters = {},
): Promise<PaymentPage> {
  const actorId = actorObjectId(actor);
  const payments = await paymentsCollection();
  const conditions: Filter<PaymentDocument>[] = [];

  if (actor.role === "operator") {
    conditions.push({ $or: [{ patientId: actorId }, { doctorId: actorId }] });
  } else if (actor.role !== "admin") {
    conditions.push({ patientId: actorId });
  }

  if (filters.status !== undefined) conditions.push({ status: filters.status });

  if (filters.appointmentId !== undefined) {
    const appointmentId = parseObjectId(filters.appointmentId);
    if (!appointmentId) throw new HttpError(400, "INVALID_ID", "Invalid appointment id");
    conditions.push({ appointmentId });
  }

  if (filters.patientId !== undefined) {
    const patientId = parseObjectId(filters.patientId);
    if (!patientId) throw new HttpError(400, "INVALID_ID", "Invalid patient id");
    conditions.push({ patientId });
  }

  if (filters.doctorId !== undefined) {
    const doctorId = parseObjectId(filters.doctorId);
    if (!doctorId) throw new HttpError(400, "INVALID_ID", "Invalid doctor id");
    conditions.push({ doctorId });
  }

  if (filters.bookingRef !== undefined) {
    conditions.push({ bookingRef: parseBookingRef(filters.bookingRef) });
  }

  if (filters.date !== undefined) {
    conditions.push({ date: filters.date });
  } else if (filters.fromDate !== undefined || filters.toDate !== undefined) {
    const range: { $gte?: string; $lte?: string } = {};
    if (filters.fromDate !== undefined) range.$gte = filters.fromDate;
    if (filters.toDate !== undefined) range.$lte = filters.toDate;
    conditions.push({ date: range });
  }

  const filter: Filter<PaymentDocument> =
    conditions.length === 0
      ? {}
      : conditions.length === 1
        ? conditions[0]!
        : { $and: conditions };

  const sort = filters.sort ?? DEFAULT_SORT;
  const page = filters.page ?? DEFAULT_PAGE;
  const limit = filters.limit ?? DEFAULT_LIMIT;
  const skip = (page - 1) * limit;

  const [docs, total] = await Promise.all([
    payments.find(filter).sort(SORT_SPECS[sort]).skip(skip).limit(limit).toArray(),
    payments.countDocuments(filter),
  ]);

  return { docs, total, page, limit };
}

/**
 * Role-scoped audit trail. Same visibility rules as `listPayments`, with
 * optional filters on payment, appointment, action, status and created date
 * (UTC day boundaries).
 */
export async function listPaymentAudits(
  actor: PaymentActor,
  filters: PaymentAuditListFilters = {},
): Promise<PaymentAuditPage> {
  const actorId = actorObjectId(actor);
  const audits = await auditsCollection();
  const conditions: Filter<PaymentAuditDocument>[] = [];

  if (actor.role === "operator") {
    conditions.push({ $or: [{ patientId: actorId }, { doctorId: actorId }] });
  } else if (actor.role !== "admin") {
    conditions.push({ patientId: actorId });
  }

  if (filters.paymentId !== undefined) {
    const paymentId = parseObjectId(filters.paymentId);
    if (!paymentId) throw new HttpError(400, "INVALID_ID", "Invalid payment id");
    conditions.push({ paymentId });
  }

  if (filters.appointmentId !== undefined) {
    const appointmentId = parseObjectId(filters.appointmentId);
    if (!appointmentId) throw new HttpError(400, "INVALID_ID", "Invalid appointment id");
    conditions.push({ appointmentId });
  }

  if (filters.bookingRef !== undefined) {
    conditions.push({ bookingRef: parseBookingRef(filters.bookingRef) });
  }

  if (filters.action !== undefined) conditions.push({ action: filters.action });
  if (filters.status !== undefined) conditions.push({ status: filters.status });

  if (filters.fromDate !== undefined || filters.toDate !== undefined) {
    const range: { $gte?: Date; $lte?: Date } = {};
    if (filters.fromDate !== undefined) range.$gte = new Date(`${filters.fromDate}T00:00:00.000Z`);
    if (filters.toDate !== undefined) range.$lte = new Date(`${filters.toDate}T23:59:59.999Z`);
    conditions.push({ createdAt: range });
  }

  const filter: Filter<PaymentAuditDocument> =
    conditions.length === 0
      ? {}
      : conditions.length === 1
        ? conditions[0]!
        : { $and: conditions };

  const sort = filters.sort ?? DEFAULT_SORT;
  const page = filters.page ?? DEFAULT_PAGE;
  const limit = filters.limit ?? DEFAULT_LIMIT;
  const skip = (page - 1) * limit;

  const [docs, total] = await Promise.all([
    audits.find(filter).sort(SORT_SPECS[sort]).skip(skip).limit(limit).toArray(),
    audits.countDocuments(filter),
  ]);

  return { docs, total, page, limit };
}
