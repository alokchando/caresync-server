import { z } from "zod";
import {
  DEPARTMENTS,
  DOCTOR_SORTS,
  VERIFICATION_STATUSES,
  type Department,
} from "../services/doctors.js";

/** Case-insensitive match against the canonical department list. */
export const departmentSchema = z
  .string()
  .trim()
  .transform((value) => DEPARTMENTS.find((dept) => dept.toLowerCase() === value.toLowerCase()))
  .refine((value): value is Department => value !== undefined, {
    message: `Department must be one of: ${DEPARTMENTS.join(", ")}`,
  });

/** Treat `?q=` / empty inputs as omitted instead of failing validation. */
const blankToUndefined = (value: unknown): unknown =>
  typeof value === "string" && value.trim() === "" ? undefined : value;

const queryString = <T extends z.ZodTypeAny>(schema: T) =>
  z.preprocess(blankToUndefined, schema.optional());

const queryBoolean = z.preprocess(
  blankToUndefined,
  z
    .enum(["true", "false"], { message: "Must be true or false" })
    .transform((value) => value === "true")
    .optional(),
);

const avatarUrlSchema = z.union([
  z.literal(""),
  z.string().trim().max(2048, "Avatar URL is too long").url("Avatar URL must be a valid URL"),
]);

/** Body for `PUT /api/doctors/me` (upsert). Unknown/admin fields are rejected. */
export const doctorProfileBodySchema = z
  .object({
    fullName: z
      .string()
      .trim()
      .min(2, "Full name must be at least 2 characters")
      .max(80, "Full name must be at most 80 characters")
      .optional(),
    department: departmentSchema.optional(),
    specialization: z
      .string()
      .trim()
      .min(2, "Specialization must be at least 2 characters")
      .max(100, "Specialization must be at most 100 characters")
      .optional(),
    fee: z
      .number({ invalid_type_error: "Fee must be a number" })
      .int("Fee must be a whole number")
      .min(0, "Fee cannot be negative")
      .max(10_000, "Fee cannot exceed 10000")
      .optional(),
    location: z
      .string()
      .trim()
      .min(2, "Location must be at least 2 characters")
      .max(100, "Location must be at most 100 characters")
      .optional(),
    bio: z.string().trim().max(1000, "Bio must be at most 1000 characters").optional(),
    qualifications: z
      .array(z.string().trim().min(1, "Qualification cannot be empty").max(120))
      .max(10, "At most 10 qualifications")
      .optional(),
    experienceYears: z
      .number({ invalid_type_error: "Experience must be a number" })
      .int("Experience must be a whole number")
      .min(0, "Experience cannot be negative")
      .max(70, "Experience cannot exceed 70 years")
      .optional(),
    languages: z
      .array(z.string().trim().min(1, "Language cannot be empty").max(40))
      .max(10, "At most 10 languages")
      .optional(),
    avatarUrl: avatarUrlSchema.optional(),
  })
  .strict()
  .refine((data) => Object.keys(data).length > 0, {
    message: "Provide at least one profile field to update",
  });

const listQueryFields = {
  department: queryString(departmentSchema),
  minFee: z.preprocess(
    blankToUndefined,
    z.coerce
      .number({ invalid_type_error: "minFee must be a number" })
      .int("minFee must be a whole number")
      .min(0, "minFee cannot be negative")
      .max(10_000, "minFee cannot exceed 10000")
      .optional(),
  ),
  maxFee: z.preprocess(
    blankToUndefined,
    z.coerce
      .number({ invalid_type_error: "maxFee must be a number" })
      .int("maxFee must be a whole number")
      .min(0, "maxFee cannot be negative")
      .max(10_000, "maxFee cannot exceed 10000")
      .optional(),
  ),
  location: queryString(z.string().trim().min(1).max(100, "location must be at most 100 characters")),
  verified: queryBoolean,
  q: queryString(z.string().trim().min(1).max(100, "q must be at most 100 characters")),
  sort: z.preprocess(blankToUndefined, z.enum(DOCTOR_SORTS).default("newest")),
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
      .max(50, "limit cannot exceed 50")
      .default(12),
  ),
};

const feeRangeValid = (data: { minFee?: number; maxFee?: number }) =>
  data.minFee === undefined || data.maxFee === undefined || data.minFee <= data.maxFee;

const feeRangeIssue = {
  message: "minFee must be less than or equal to maxFee",
  path: ["minFee"],
};

/** Query for the public `GET /api/doctors`. Unknown params are ignored. */
export const doctorListQuerySchema = z.object(listQueryFields).refine(feeRangeValid, feeRangeIssue);

/** Query for the admin directory: adds moderation filters. */
export const adminDoctorListQuerySchema = z
  .object({
    ...listQueryFields,
    status: queryString(z.enum(VERIFICATION_STATUSES)),
    suspended: queryBoolean,
  })
  .refine(feeRangeValid, feeRangeIssue);

/** Body for `PATCH /api/admin/doctors/:id/reject`. */
export const rejectDoctorBodySchema = z
  .object({
    reason: z
      .string()
      .trim()
      .min(3, "Rejection reason must be at least 3 characters")
      .max(300, "Rejection reason must be at most 300 characters"),
  })
  .strict();

/** Body for `PATCH /api/admin/doctors/:id/badge` (`null` removes the badge). */
export const doctorBadgeBodySchema = z
  .object({
    badge: z.enum(["featured", "top-rated", "rising-star"]).nullable(),
  })
  .strict();

/** Body for `PATCH /api/admin/doctors/:id/suspend`. */
export const suspendDoctorBodySchema = z
  .object({
    suspended: z.boolean({ invalid_type_error: "suspended must be a boolean" }),
    reason: z
      .string()
      .trim()
      .min(3, "Suspension reason must be at least 3 characters")
      .max(300, "Suspension reason must be at most 300 characters")
      .optional(),
  })
  .strict();
