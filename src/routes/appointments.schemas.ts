import { z } from "zod";
import { APPOINTMENT_SORTS, APPOINTMENT_STATUSES } from "../services/appointments.js";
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

/**
 * Body for `POST /api/appointments`.
 * Not strict: `patientId`, `patientName`, `doctorId`, `doctorName`, `clinic`,
 * `date`, `startTime`, `endTime`, `status`, `notes`, `prescription` and any
 * other server-managed fields are stripped. Patient identity comes from the
 * session; doctor/date/time snapshot comes from the referenced slot.
 */
export const appointmentCreateBodySchema = z.object({
  slotId: z
    .string()
    .trim()
    .regex(OBJECT_ID_PATTERN, "slotId must be a valid 24-character id"),
  reason: z
    .string()
    .trim()
    .max(500, "Reason must be at most 500 characters")
    .optional(),
});

/**
 * Body for `PATCH /api/appointments/:id/status`.
 * Not strict: non-status fields (ids, dates, `isActive`, etc.) are stripped.
 * `status` is optional when saving clinical fields (`notes` / `prescription`),
 * which are only writable by the attending doctor or an admin (enforced in the
 * service). At least one of the three fields must be supplied.
 */
export const appointmentStatusBodySchema = z
  .object({
    status: z
      .enum(APPOINTMENT_STATUSES, {
        errorMap: () => ({
          message: `Status must be one of: ${APPOINTMENT_STATUSES.join(", ")}`,
        }),
      })
      .optional(),
    notes: z.string().trim().max(2000, "Notes must be at most 2000 characters").optional(),
    prescription: z
      .string()
      .trim()
      .max(2000, "Prescription must be at most 2000 characters")
      .optional(),
  })
  .refine(
    (data) =>
      data.status !== undefined ||
      data.notes !== undefined ||
      data.prescription !== undefined,
    {
      message: "Provide at least one field to update: status, notes or prescription",
      path: ["status"],
    },
  );

/** Query for `GET /api/appointments`. Blank params are treated as omitted. */
export const appointmentListQuerySchema = z
  .object({
    status: queryString(
      z.enum(APPOINTMENT_STATUSES, {
        errorMap: () => ({
          message: `Status must be one of: ${APPOINTMENT_STATUSES.join(", ")}`,
        }),
      }),
    ),
    doctorId: objectIdQuery,
    patientId: objectIdQuery,
    slotId: objectIdQuery,
    date: queryString(dateOnlySchema),
    fromDate: queryString(dateOnlySchema),
    toDate: queryString(dateOnlySchema),
    sort: z.preprocess(blankToUndefined, z.enum(APPOINTMENT_SORTS).default("newest")),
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
  })
  .refine((data) => !(data.date && (data.fromDate || data.toDate)), {
    message: "Use either date or fromDate/toDate, not both",
    path: ["date"],
  })
  .refine((data) => !data.fromDate || !data.toDate || data.fromDate <= data.toDate, {
    message: "fromDate must be on or before toDate",
    path: ["fromDate"],
  });
