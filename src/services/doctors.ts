import { ObjectId, type Db, type Filter, type Sort, type WithId } from "mongodb";
import { getDb } from "../db/mongo.js";
import { HttpError } from "../lib/http-error.js";
import { parseObjectId } from "../lib/users.js";

export const DOCTORS_COLLECTION = "doctors";

export const DEPARTMENTS = [
  "Cardiology",
  "Dermatology",
  "Endocrinology",
  "Gastroenterology",
  "General Medicine",
  "Neurology",
  "Obstetrics & Gynecology",
  "Ophthalmology",
  "Orthopedics",
  "Pediatrics",
  "Psychiatry",
  "Pulmonology",
] as const;
export type Department = (typeof DEPARTMENTS)[number];

export const DOCTOR_BADGES = ["featured", "top-rated", "rising-star"] as const;
export type DoctorBadge = (typeof DOCTOR_BADGES)[number];

export const VERIFICATION_STATUSES = ["pending", "approved", "rejected"] as const;
export type VerificationStatus = (typeof VERIFICATION_STATUSES)[number];

export const DOCTOR_SORTS = ["newest", "fee_asc", "fee_desc", "experience_desc", "name_asc"] as const;
export type DoctorSort = (typeof DOCTOR_SORTS)[number];

/** Fields a doctor can set on their own profile (admin fields are never accepted). */
export interface DoctorProfileInput {
  fullName?: string;
  department?: Department;
  specialization?: string;
  fee?: number;
  location?: string;
  bio?: string;
  qualifications?: string[];
  experienceYears?: number;
  languages?: string[];
  avatarUrl?: string;
}

export interface DoctorDocument {
  _id: ObjectId;
  userId: ObjectId;
  fullName: string;
  department: Department;
  specialization: string;
  qualifications: string[];
  bio: string;
  /** Consultation fee in USD (whole units). */
  fee: number;
  location: string;
  experienceYears: number;
  languages: string[];
  avatarUrl: string;
  // Admin-controlled moderation state
  verificationStatus: VerificationStatus;
  verified: boolean;
  rejectionReason: string | null;
  badge: DoctorBadge | null;
  suspended: boolean;
  suspensionReason: string | null;
  suspendedAt: Date | null;
  verifiedAt: Date | null;
  verifiedBy: ObjectId | null;
  createdAt: Date;
  updatedAt: Date;
}

/** Public doctor shape returned by `GET /api/doctors` and `GET /api/doctors/:id`. */
export interface DoctorPublic {
  id: string;
  fullName: string;
  department: Department;
  specialization: string;
  qualifications: string[];
  bio: string;
  fee: number;
  location: string;
  experienceYears: number;
  languages: string[];
  avatarUrl: string;
  verified: boolean;
  badge: DoctorBadge | null;
  verifiedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

/** Owner/admin shape: public fields plus moderation state. */
export interface DoctorProfile extends DoctorPublic {
  userId: string;
  verificationStatus: VerificationStatus;
  rejectionReason: string | null;
  suspended: boolean;
  suspensionReason: string | null;
  suspendedAt: Date | null;
  verifiedBy: string | null;
}

export interface DoctorListFilters {
  department?: Department;
  minFee?: number;
  maxFee?: number;
  location?: string;
  verified?: boolean;
  q?: string;
  sort?: DoctorSort;
  page?: number;
  limit?: number;
  /** Admin-only filters */
  verificationStatus?: VerificationStatus;
  /** `false` hides suspended doctors (public list); `undefined` returns all. */
  suspended?: boolean;
}

export interface DoctorPage {
  docs: WithId<DoctorDocument>[];
  total: number;
  page: number;
  limit: number;
}

const DEFAULT_SORT: DoctorSort = "newest";
const DEFAULT_PAGE = 1;
const DEFAULT_LIMIT = 12;

const SORT_SPECS: Record<DoctorSort, Sort> = {
  newest: { createdAt: -1, _id: 1 },
  fee_asc: { fee: 1, _id: 1 },
  fee_desc: { fee: -1, _id: 1 },
  experience_desc: { experienceYears: -1, _id: 1 },
  name_asc: { fullName: 1, _id: 1 },
};

const REQUIRED_ON_CREATE = ["department", "specialization", "fee", "location"] as const;

async function collection(db?: Db) {
  const database = db ?? (await getDb());
  return database.collection<DoctorDocument>(DOCTORS_COLLECTION);
}

/** Escape user input so `q`/`location` are matched literally inside RegExp. */
export function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Idempotent index creation; call on boot (and from scripts/tests). */
export async function ensureDoctorIndexes(db?: Db): Promise<void> {
  const doctors = await collection(db);
  await doctors.createIndexes([
    { key: { userId: 1 }, name: "doctor_userId_uidx", unique: true },
    { key: { verified: 1, suspended: 1, department: 1, fee: 1 }, name: "doctor_directory_idx" },
    { key: { location: 1 }, name: "doctor_location_idx" },
    { key: { fullName: 1 }, name: "doctor_name_idx" },
    { key: { createdAt: -1 }, name: "doctor_created_idx" },
  ]);
}

export function toPublicDoctor(doc: DoctorDocument): DoctorPublic {
  return {
    id: doc._id.toHexString(),
    fullName: doc.fullName,
    department: doc.department,
    specialization: doc.specialization,
    qualifications: doc.qualifications ?? [],
    bio: doc.bio ?? "",
    fee: doc.fee,
    location: doc.location,
    experienceYears: doc.experienceYears ?? 0,
    languages: doc.languages ?? [],
    avatarUrl: doc.avatarUrl ?? "",
    verified: doc.verified === true,
    badge: doc.badge ?? null,
    verifiedAt: doc.verifiedAt ?? null,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

export function toDoctorProfile(doc: DoctorDocument): DoctorProfile {
  return {
    ...toPublicDoctor(doc),
    userId: doc.userId.toHexString(),
    verificationStatus: doc.verificationStatus,
    rejectionReason: doc.rejectionReason ?? null,
    suspended: doc.suspended === true,
    suspensionReason: doc.suspensionReason ?? null,
    suspendedAt: doc.suspendedAt ?? null,
    verifiedBy: doc.verifiedBy ? doc.verifiedBy.toHexString() : null,
  };
}

function requireDoctorId(id: string) {
  const objectId = parseObjectId(id);
  if (!objectId) throw new HttpError(400, "INVALID_ID", "Invalid doctor id");
  return objectId;
}

function requireObjectId(id: string, label: string) {
  const objectId = parseObjectId(id);
  if (!objectId) throw new HttpError(400, "INVALID_ID", `Invalid ${label} id`);
  return objectId;
}

/**
 * Create or update the doctor profile owned by `userId`.
 *
 * - First call requires `department`, `specialization`, `fee` and `location`;
 *   `fullName` defaults to the account name. New profiles start `pending`,
 *   unverified, unbadged and active.
 * - Later calls may send any subset of profile fields; only those keys change.
 * - Admin-controlled fields (verification, badge, suspension) are never
 *   touched here. Editing a rejected profile re-submits it as `pending`.
 */
export async function upsertDoctorProfile(
  userId: string,
  input: DoctorProfileInput,
  defaults?: { fullName?: string },
): Promise<{ doctor: DoctorProfile; created: boolean }> {
  const userObjectId = requireObjectId(userId, "user");
  const doctors = await collection();
  const now = new Date();

  const applyUpdate = async (existing: DoctorDocument) => {
    const $set: Record<string, unknown> = { ...input, updatedAt: now };

    if (existing.verificationStatus === "rejected") {
      // Editing after a rejection re-submits the profile for review.
      $set.verificationStatus = "pending";
      $set.rejectionReason = null;
    }

    const updated = await doctors.findOneAndUpdate(
      { _id: existing._id },
      { $set },
      { returnDocument: "after" },
    );
    if (!updated) throw new HttpError(404, "DOCTOR_NOT_FOUND", "Doctor profile not found");
    return { doctor: toDoctorProfile(updated), created: false };
  };

  const existing = await doctors.findOne({ userId: userObjectId });
  if (existing) return applyUpdate(existing);

  const missing = REQUIRED_ON_CREATE.filter((field) => input[field] === undefined);
  if (missing.length > 0) {
    throw new HttpError(
      400,
      "VALIDATION_ERROR",
      `Missing required field(s) for a new doctor profile: ${missing.join(", ")}`,
      missing.map((field) => ({ path: field, message: `${field} is required when creating a doctor profile` })),
    );
  }

  const doc: DoctorDocument = {
    _id: new ObjectId(),
    userId: userObjectId,
    fullName: input.fullName ?? defaults?.fullName ?? "Doctor",
    department: input.department as Department,
    specialization: input.specialization as string,
    qualifications: input.qualifications ?? [],
    bio: input.bio ?? "",
    fee: input.fee as number,
    location: input.location as string,
    experienceYears: input.experienceYears ?? 0,
    languages: input.languages ?? [],
    avatarUrl: input.avatarUrl ?? "",
    verificationStatus: "pending",
    verified: false,
    rejectionReason: null,
    badge: null,
    suspended: false,
    suspensionReason: null,
    suspendedAt: null,
    verifiedAt: null,
    verifiedBy: null,
    createdAt: now,
    updatedAt: now,
  };

  try {
    await doctors.insertOne(doc);
    return { doctor: toDoctorProfile(doc), created: true };
  } catch (error) {
    // Unique index on userId: a concurrent request created the profile first.
    if (typeof error === "object" && error !== null && (error as { code?: unknown }).code === 11000) {
      const raced = await doctors.findOne({ userId: userObjectId });
      if (raced) return applyUpdate(raced);
    }
    throw error;
  }
}

export async function getDoctorByUserId(userId: string): Promise<DoctorProfile | null> {
  const userObjectId = parseObjectId(userId);
  if (!userObjectId) return null;
  const doctors = await collection();
  const doc = await doctors.findOne({ userId: userObjectId });
  return doc ? toDoctorProfile(doc) : null;
}

/** Public detail; suspended doctors are hidden (returns `null` → 404). */
export async function getPublicDoctorById(id: string): Promise<DoctorPublic | null> {
  const _id = parseObjectId(id);
  if (!_id) return null;
  const doctors = await collection();
  const doc = await doctors.findOne({ _id, suspended: { $ne: true } });
  return doc ? toPublicDoctor(doc) : null;
}

/** Build the MongoDB filter for the compound doctor search. */
export function buildDoctorFilter(filters: DoctorListFilters): Filter<DoctorDocument> {
  const filter: Filter<DoctorDocument> = {};

  if (filters.verified !== undefined) filter.verified = filters.verified;
  if (filters.verificationStatus !== undefined) filter.verificationStatus = filters.verificationStatus;
  if (filters.suspended !== undefined) filter.suspended = filters.suspended;
  if (filters.department !== undefined) filter.department = filters.department;

  if (filters.location !== undefined) {
    filter.location = { $regex: escapeRegex(filters.location), $options: "i" };
  }

  if (filters.minFee !== undefined || filters.maxFee !== undefined) {
    const fee: { $gte?: number; $lte?: number } = {};
    if (filters.minFee !== undefined) fee.$gte = filters.minFee;
    if (filters.maxFee !== undefined) fee.$lte = filters.maxFee;
    filter.fee = fee;
  }

  if (filters.q !== undefined) {
    const pattern = new RegExp(escapeRegex(filters.q), "i");
    filter.$or = [
      { fullName: pattern },
      { specialization: pattern },
      { department: pattern },
      { location: pattern },
      { bio: pattern },
      { languages: pattern },
      { qualifications: pattern },
    ];
  }

  return filter;
}

export async function listDoctors(filters: DoctorListFilters = {}): Promise<DoctorPage> {
  const doctors = await collection();
  const filter = buildDoctorFilter(filters);

  const sort = filters.sort ?? DEFAULT_SORT;
  const page = filters.page ?? DEFAULT_PAGE;
  const limit = filters.limit ?? DEFAULT_LIMIT;
  const skip = (page - 1) * limit;

  const [docs, total] = await Promise.all([
    doctors.find(filter).sort(SORT_SPECS[sort]).skip(skip).limit(limit).toArray(),
    doctors.countDocuments(filter),
  ]);

  return { docs, total, page, limit };
}

async function approve(doctorId: string, adminId: string, requireExistingVerified: boolean): Promise<DoctorProfile> {
  const _id = requireDoctorId(doctorId);
  const adminObjectId = requireObjectId(adminId, "admin");
  const doctors = await collection();
  const now = new Date();

  const doc = await doctors.findOne({ _id });
  if (!doc) throw new HttpError(404, "DOCTOR_NOT_FOUND", "Doctor profile not found");

  if (
    requireExistingVerified &&
    doc.verificationStatus === "approved" &&
    doc.verified === true &&
    doc.rejectionReason === null
  ) {
    return toDoctorProfile(doc);
  }

  const updated = await doctors.findOneAndUpdate(
    { _id },
    {
      $set: {
        verificationStatus: "approved",
        verified: true,
        rejectionReason: null,
        verifiedAt: now,
        verifiedBy: adminObjectId,
        updatedAt: now,
      },
    },
    { returnDocument: "after" },
  );
  if (!updated) throw new HttpError(404, "DOCTOR_NOT_FOUND", "Doctor profile not found");
  return toDoctorProfile(updated);
}

/** Admin: approve/verify a doctor profile. Idempotent for already-approved profiles. */
export function approveDoctor(doctorId: string, adminId: string): Promise<DoctorProfile> {
  return approve(doctorId, adminId, true);
}

/** Admin: reject a doctor profile with a reason. Clears any badge. */
export async function rejectDoctor(
  doctorId: string,
  adminId: string,
  reason: string,
): Promise<DoctorProfile> {
  const _id = requireDoctorId(doctorId);
  const adminObjectId = requireObjectId(adminId, "admin");
  const doctors = await collection();
  const now = new Date();

  const updated = await doctors.findOneAndUpdate(
    { _id },
    {
      $set: {
        verificationStatus: "rejected",
        verified: false,
        rejectionReason: reason,
        badge: null,
        verifiedAt: null,
        verifiedBy: adminObjectId,
        updatedAt: now,
      },
    },
    { returnDocument: "after" },
  );
  if (!updated) throw new HttpError(404, "DOCTOR_NOT_FOUND", "Doctor profile not found");
  return toDoctorProfile(updated);
}

/** Admin: assign or clear a badge. Only approved/verified doctors can hold one. */
export async function setDoctorBadge(
  doctorId: string,
  badge: DoctorBadge | null,
): Promise<DoctorProfile> {
  const _id = requireDoctorId(doctorId);
  const doctors = await collection();
  const now = new Date();

  const updated = await doctors.findOneAndUpdate(
    { _id, verified: true },
    { $set: { badge, updatedAt: now } },
    { returnDocument: "after" },
  );
  if (updated) return toDoctorProfile(updated);

  const exists = await doctors.findOne({ _id }, { projection: { _id: 1, verified: 1 } });
  if (!exists) throw new HttpError(404, "DOCTOR_NOT_FOUND", "Doctor profile not found");
  throw new HttpError(409, "DOCTOR_NOT_VERIFIED", "Only approved doctors can be given a badge");
}

/** Admin: suspend (hide from the public directory) or reinstate a doctor. */
export async function setDoctorSuspended(
  doctorId: string,
  suspended: boolean,
  reason?: string,
): Promise<DoctorProfile> {
  const _id = requireDoctorId(doctorId);
  const doctors = await collection();
  const now = new Date();

  const fields = suspended
    ? { suspended: true, suspensionReason: reason ?? null, suspendedAt: now, updatedAt: now }
    : { suspended: false, suspensionReason: null, suspendedAt: null, updatedAt: now };

  const updated = await doctors.findOneAndUpdate(
    { _id },
    { $set: fields },
    { returnDocument: "after" },
  );
  if (!updated) throw new HttpError(404, "DOCTOR_NOT_FOUND", "Doctor profile not found");
  return toDoctorProfile(updated);
}

export function doctorCollection(db: Db) {
  return db.collection<DoctorDocument>(DOCTORS_COLLECTION);
}
