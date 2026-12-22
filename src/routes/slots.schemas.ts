import { z } from "zod";
import { SLOT_MODES, SLOT_SORTS } from "../services/slots.js";

const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;

/** True for real calendar dates in `YYYY-MM-DD` (rejects e.g. 2026-02-30). */
export function isValidDateOnly(value: string): boolean {
  const match = DATE_PATTERN.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

export const dateOnlySchema = z
  .string()
  .trim()
  .refine(isValidDateOnly, { message: "date must be a valid calendar date in YYYY-MM-DD format" });

export const timeOnlySchema = z
  .string()
  .trim()
  .regex(TIME_PATTERN, "Time must be in 24-hour HH:mm format (e.g. 09:30 or 14:00)");

/** Consultation fee in whole USD, matching the doctor profile fee limits. */
const feeSchema = z
  .number({ invalid_type_error: "Fee must be a number" })
  .int("Fee must be a whole number")
  .min(0, "Fee cannot be negative")
  .max(10_000, "Fee cannot exceed 10000");

const modeSchema = z.enum(SLOT_MODES, {
  message: `Mode must be one of: ${SLOT_MODES.join(", ")}`,
});

/** Treat `?q=` / empty inputs as omitted instead of failing validation. */
const blankToUndefined = (value: unknown): unknown =>
  typeof value === "string" && value.trim() === "" ? undefined : value;

const queryString = <T extends z.ZodTypeAny>(schema: T) =>
  z.preprocess(blankToUndefined, schema.optional());

const queryBoolean = z.preprocess(
  blankToUndefined,
  z
    .enum(["true", "false"])
    .transform((value) => value === "true")
    .optional(),
);

/**
 * Body for `POST /api/slots`.
 * Not strict: `doctorId`, `doctorName`, `clinic`, `isBooked` etc. are stripped
 * and always injected server-side from the operator's session.
 */
export const slotCreateBodySchema = z
  .object({
    date: dateOnlySchema,
    startTime: timeOnlySchema,
    endTime: timeOnlySchema,
    // Optional for backwards compatibility; the operator UI always sends both.
    fee: feeSchema.optional().default(0),
    mode: modeSchema.optional().default("in-person"),
  })
  .refine((data) => data.endTime > data.startTime, {
    message: "endTime must be after startTime",
    path: ["endTime"],
  });

/**
 * Body for `PATCH /api/slots/:id`. Only scheduling fields are editable;
 * doctor/clinic fields and booking state are stripped if sent.
 */
export const slotUpdateBodySchema = z
  .object({
    date: dateOnlySchema.optional(),
    startTime: timeOnlySchema.optional(),
    endTime: timeOnlySchema.optional(),
    fee: feeSchema.optional(),
    mode: modeSchema.optional(),
  })
  .refine((data) => Object.keys(data).length > 0, {
    message:
      "Provide at least one field to update: date, startTime, endTime, fee or mode",
  })
  .refine(
    (data) => data.startTime === undefined || data.endTime === undefined || data.endTime > data.startTime,
    { message: "endTime must be after startTime", path: ["endTime"] },
  );

/** Query for `GET /api/slots`. Blank params are treated as omitted. */
export const slotListQuerySchema = z
  .object({
    doctorId: queryString(
      z.string().trim().regex(/^[a-f0-9]{24}$/i, "doctorId must be a valid id"),
    ),
    date: queryString(dateOnlySchema),
    fromDate: queryString(dateOnlySchema),
    toDate: queryString(dateOnlySchema),
    clinic: queryString(z.string().trim().max(120, "clinic must be at most 120 characters")),
    isBooked: queryBoolean,
    sort: z.preprocess(blankToUndefined, z.enum(SLOT_SORTS).default("date_time_asc")),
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
