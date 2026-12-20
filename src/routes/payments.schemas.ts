import { z } from "zod";
import {
  BOOKING_REF_PATTERN,
  PAYMENT_AUDIT_ACTIONS,
  PAYMENT_OUTCOMES,
  PAYMENT_SORTS,
  PAYMENT_STATUSES,
} from "../services/payments.js";
import { dateOnlySchema } from "./slots.schemas.js";

const OBJECT_ID_PATTERN = /^[a-f0-9]{24}$/i;

/** Treat `?status=` / empty inputs as omitted instead of failing validation. */
const blankToUndefined = (value: unknown): unknown =>
  typeof value === "string" && value.trim() === "" ? undefined : value;

const queryString = <T extends z.ZodTypeAny>(schema: T) =>
  z.preprocess(blankToUndefined, schema.optional());

const objectIdQuery = queryString(
  z.string().trim().regex(OBJECT_ID_PATTERN, "Must be a valid 24-character id"),
);

const bookingRefSchema = z
  .string()
  .trim()
  .regex(BOOKING_REF_PATTERN, "bookingRef must look like CS-XXXXXXXXXX");

const sessionIdSchema = z
  .string()
  .trim()
  .min(1, "session id is required")
  .max(255, "session id is too long");

const paginationFields = {
  sort: z.preprocess(blankToUndefined, z.enum(PAYMENT_SORTS).default("newest")),
  page: z.preprocess(
    blankToUndefined,
    z.coerce
      .number({ invalid_type_error: "page must be a number" })
      .int("page must be a whole number")
      .min(1, "page must be at least 1")
      .default(1),
  ),
  limit: z.preprocess(
    blankToUndefined,
    z.coerce
      .number({ invalid_type_error: "limit must be a number" })
      .int("limit must be a whole number")
      .min(1, "limit must be at least 1")
      .max(100, "limit cannot exceed 100")
      .default(20),
  ),
};

const noDateOrRange = <T extends { date?: string; fromDate?: string; toDate?: string }>(
  data: T,
): boolean => !(data.date !== undefined && (data.fromDate !== undefined || data.toDate !== undefined));

const orderedRange = <T extends { fromDate?: string; toDate?: string }>(data: T): boolean =>
  !data.fromDate || !data.toDate || data.fromDate <= data.toDate;

/**
 * Body for `POST /api/payments/checkout`.
 * Only `appointmentId` is accepted; amount, currency, identity and slot
 * details are derived server-side from the appointment and doctor profile.
 */
export const paymentCheckoutBodySchema = z.object({
  appointmentId: z
    .string()
    .trim()
    .regex(OBJECT_ID_PATTERN, "appointmentId must be a valid 24-character id"),
});

const hasRef = (data: { bookingRef?: string; session_id?: string; sessionId?: string }) =>
  Boolean(data.bookingRef || data.session_id || data.sessionId);

const refRequiredMessage = {
  message: "Provide bookingRef or session_id",
};

/**
 * Query for the redirect status routes (`GET /api/payments/success|fail|cancel`).
 * Stripe appends `session_id={CHECKOUT_SESSION_ID}` to the redirect URL; a
 * `bookingRef` is accepted as well.
 */
export const paymentRefQuerySchema = z
  .object({
    bookingRef: queryString(bookingRefSchema),
    session_id: queryString(sessionIdSchema),
    sessionId: queryString(sessionIdSchema),
  })
  .refine(hasRef, refRequiredMessage);

/** Body for `POST /api/payments/fail|cancel`. */
export const paymentRefBodySchema = z
  .object({
    bookingRef: bookingRefSchema.optional(),
    session_id: sessionIdSchema.optional(),
    sessionId: sessionIdSchema.optional(),
  })
  .refine(hasRef, refRequiredMessage);

/** Body for `POST /api/payments/status/:bookingRef`. */
export const paymentOutcomeBodySchema = z.object({
  outcome: z.enum(PAYMENT_OUTCOMES, {
    errorMap: () => ({
      message: `outcome must be one of: ${PAYMENT_OUTCOMES.join(", ")}`,
    }),
  }),
});

/** Query for `GET /api/payments`. Blank params are treated as omitted. */
export const paymentListQuerySchema = z
  .object({
    status: queryString(
      z.enum(PAYMENT_STATUSES, {
        errorMap: () => ({
          message: `Status must be one of: ${PAYMENT_STATUSES.join(", ")}`,
        }),
      }),
    ),
    appointmentId: objectIdQuery,
    patientId: objectIdQuery,
    doctorId: objectIdQuery,
    bookingRef: queryString(bookingRefSchema),
    date: queryString(dateOnlySchema),
    fromDate: queryString(dateOnlySchema),
    toDate: queryString(dateOnlySchema),
    ...paginationFields,
  })
  .refine(noDateOrRange, {
    message: "Use either date or fromDate/toDate, not both",
    path: ["date"],
  })
  .refine(orderedRange, {
    message: "fromDate must be on or before toDate",
    path: ["fromDate"],
  });

/** Query for `GET /api/payments/audit` and `GET /api/payments/:bookingRef/audit`. */
export const paymentAuditQuerySchema = z
  .object({
    paymentId: objectIdQuery,
    appointmentId: objectIdQuery,
    bookingRef: queryString(bookingRefSchema),
    action: queryString(
      z.enum(PAYMENT_AUDIT_ACTIONS, {
        errorMap: () => ({
          message: `action must be one of: ${PAYMENT_AUDIT_ACTIONS.join(", ")}`,
        }),
      }),
    ),
    status: queryString(
      z.enum(PAYMENT_STATUSES, {
        errorMap: () => ({
          message: `Status must be one of: ${PAYMENT_STATUSES.join(", ")}`,
        }),
      }),
    ),
    fromDate: queryString(dateOnlySchema),
    toDate: queryString(dateOnlySchema),
    ...paginationFields,
  })
  .refine(orderedRange, { message: "fromDate must be on or before toDate", path: ["fromDate"] });
