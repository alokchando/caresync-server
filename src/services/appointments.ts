import { ObjectId, type Db, type Filter, type Sort, type WithId } from "mongodb";
import { getDb, resetDbConnectionOnTopologyClosedError } from "../db/mongo.js";
import { HttpError } from "../lib/http-error.js";
import type { Role } from "../lib/roles.js";
import { parseObjectId } from "../lib/users.js";
import { SLOTS_COLLECTION, type SlotDocument } from "./slots.js";

export const APPOINTMENTS_COLLECTION = "appointments";

export const APPOINTMENT_STATUSES = [
  "pending",
  "confirmed",
  "in-progress",
  "completed",
  "cancelled",
] as const;
export type AppointmentStatus = (typeof APPOINTMENT_STATUSES)[number];

export const APPOINTMENT_SORTS = ["newest", "date_time_asc", "date_time_desc"] as const;
export type AppointmentSort = (typeof APPOINTMENT_SORTS)[number];

/**
 * Statuses that occupy the appointment's `(doctorId, date, slotId)` slot.
 * A unique partial index on `{ isActive: true }` guarantees atomically that
 * only one pending, confirmed or in-progress appointment can exist per slot.
 */
export function isActiveStatus(status: AppointmentStatus): boolean {
  return status === "pending" || status === "confirmed" || status === "in-progress";
}

/** Allowed status transitions for the attending doctor / an admin. */
export const APPOINTMENT_TRANSITIONS: Record<AppointmentStatus, readonly AppointmentStatus[]> = {
  pending: ["confirmed", "in-progress", "cancelled"],
  confirmed: ["in-progress", "cancelled"],
  "in-progress": ["completed", "cancelled"],
  completed: [],
  cancelled: [],
};

export interface AppointmentDocument {
  _id: ObjectId;
  patientId: ObjectId;
  patientName: string;
  doctorId: ObjectId;
  doctorName: string;
  clinic: string;
  slotId: ObjectId;
  /** Slot snapshot: `date` (`YYYY-MM-DD`) plus 24-hour `HH:mm` times. */
  date: string;
  startTime: string;
  endTime: string;
  status: AppointmentStatus;
  /**
   * Mirrors `isActiveStatus(status)`. Kept as a field so the unique partial
   * index `{ doctorId, date, slotId } where isActive: true` only covers
   * blocking statuses; completed/cancelled documents drop out of the index.
   */
  isActive: boolean;
  reason: string;
  notes: string;
  prescription: string;
  completedAt: Date | null;
  cancelledAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface AppointmentPublic {
  id: string;
  patientId: string;
  patientName: string;
  doctorId: string;
  doctorName: string;
  clinic: string;
  slotId: string;
  date: string;
  startTime: string;
  endTime: string;
  status: AppointmentStatus;
  reason: string;
  notes: string;
  prescription: string;
  completedAt: Date | null;
  cancelledAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

/** Who is performing the request (from the authenticated session). */
export interface AppointmentActor {
  id: string;
  role: Role;
}

export interface CreateAppointmentInput {
  patientId: string;
  patientName: string;
  slotId: string;
  reason?: string;
}

export interface UpdateAppointmentStatusInput {
  status?: AppointmentStatus;
  notes?: string;
  prescription?: string;
}

export interface AppointmentListFilters {
  status?: AppointmentStatus;
  doctorId?: string;
  patientId?: string;
  slotId?: string;
  date?: string;
  fromDate?: string;
  toDate?: string;
  sort?: AppointmentSort;
  page?: number;
  limit?: number;
}

export interface AppointmentPage {
  docs: WithId<AppointmentDocument>[];
  total: number;
  page: number;
  limit: number;
}

const DEFAULT_SORT: AppointmentSort = "newest";
const DEFAULT_PAGE = 1;
const DEFAULT_LIMIT = 20;

const SORT_SPECS: Record<AppointmentSort, Sort> = {
  newest: { createdAt: -1, _id: 1 },
  date_time_asc: { date: 1, startTime: 1, _id: 1 },
  date_time_desc: { date: -1, startTime: -1, _id: 1 },
};

async function collection(db?: Db) {
  const database = db ?? (await getDb());
  return database.collection<AppointmentDocument>(APPOINTMENTS_COLLECTION);
}

/** Idempotent index creation; call on boot (and from scripts/tests). */
export async function ensureAppointmentIndexes(db?: Db): Promise<void> {
  const appointments = await collection(db);
  await appointments.createIndexes([
    {
      key: { doctorId: 1, date: 1, slotId: 1 },
      name: "appt_active_slot_uidx",
      unique: true,
      partialFilterExpression: { isActive: true },
    },
    { key: { patientId: 1, createdAt: -1 }, name: "appt_patient_idx" },
    { key: { doctorId: 1, date: 1, startTime: 1 }, name: "appt_doctor_idx" },
    { key: { slotId: 1 }, name: "appt_slot_idx" },
    { key: { status: 1, date: 1 }, name: "appt_status_idx" },
    { key: { createdAt: -1 }, name: "appt_created_idx" },
  ]);
}

export function toPublicAppointment(doc: AppointmentDocument): AppointmentPublic {
  return {
    id: doc._id.toHexString(),
    patientId: doc.patientId.toHexString(),
    patientName: doc.patientName,
    doctorId: doc.doctorId.toHexString(),
    doctorName: doc.doctorName,
    clinic: doc.clinic,
    slotId: doc.slotId.toHexString(),
    date: doc.date,
    startTime: doc.startTime,
    endTime: doc.endTime,
    status: doc.status,
    reason: doc.reason ?? "",
    notes: doc.notes ?? "",
    prescription: doc.prescription ?? "",
    completedAt: doc.completedAt ?? null,
    cancelledAt: doc.cancelledAt ?? null,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

function requireAppointmentId(id: string): ObjectId {
  const objectId = parseObjectId(id);
  if (!objectId) throw new HttpError(400, "INVALID_ID", "Invalid appointment id");
  return objectId;
}

function isDuplicateKeyError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { code?: unknown }).code === 11000
  );
}

function appointmentConflict(date: string): HttpError {
  return new HttpError(
    409,
    "APPOINTMENT_CONFLICT",
    `This slot is already booked or held by an active appointment for this doctor on ${date}`,
  );
}

/**
 * Book the signed-in patient into an available slot.
 *
 * Atomicity on a standalone MongoDB (no multi-document transactions):
 * 1. `findOneAndUpdate({ _id: slotId, isBooked: false }, { $set: { isBooked: true } })`
 *    is a single-document compare-and-set, so only one concurrent request can
 *    claim a free slot. Losers see `isBooked: true` and receive `409`.
 * 2. The appointment is inserted with `isActive: true`, guarded by the unique
 *    partial index `appt_active_slot_uidx` on `(doctorId, date, slotId)` for
 *    active statuses. A duplicate key (even if the slot flag was out of sync)
 *    rolls the slot back to `isBooked: false` and returns `409`.
 * Cancelling an appointment flips `isActive` to false and frees the slot, so
 * the same slot can be booked again.
 */
export async function createAppointment(
  input: CreateAppointmentInput,
): Promise<AppointmentPublic> {
  const patientObjectId = parseObjectId(input.patientId);
  if (!patientObjectId) throw new HttpError(400, "INVALID_ID", "Invalid patient id");
  const slotObjectId = parseObjectId(input.slotId);
  if (!slotObjectId) throw new HttpError(400, "INVALID_ID", "Invalid slot id");

  const db = await getDb();
  const slots = db.collection<SlotDocument>(SLOTS_COLLECTION);
  const appointments = db.collection<AppointmentDocument>(APPOINTMENTS_COLLECTION);
  const now = new Date();

  const slot = await slots.findOneAndUpdate(
    { _id: slotObjectId, isBooked: false },
    { $set: { isBooked: true, updatedAt: now } },
    { returnDocument: "before" },
  );
  if (!slot) {
    const existing = await slots.findOne({ _id: slotObjectId });
    if (!existing) throw new HttpError(404, "SLOT_NOT_FOUND", "Slot not found");
    throw appointmentConflict(existing.date);
  }

  const doc: AppointmentDocument = {
    _id: new ObjectId(),
    patientId: patientObjectId,
    patientName: input.patientName,
    doctorId: slot.doctorId,
    doctorName: slot.doctorName,
    clinic: slot.clinic,
    slotId: slot._id,
    date: slot.date,
    startTime: slot.startTime,
    endTime: slot.endTime,
    status: "pending",
    isActive: true,
    reason: input.reason ?? "",
    notes: "",
    prescription: "",
    completedAt: null,
    cancelledAt: null,
    createdAt: now,
    updatedAt: now,
  };

  try {
    await appointments.insertOne(doc);
  } catch (error) {
    // Compensate the slot claim so a failed insert does not leave the slot
    // stuck as booked. Best-effort: the original error is more important.
    await slots
      .updateOne({ _id: slot._id, isBooked: true }, { $set: { isBooked: false, updatedAt: new Date() } })
      .catch((rollbackError: unknown) => {
        resetDbConnectionOnTopologyClosedError(rollbackError);
      });
    if (isDuplicateKeyError(error)) throw appointmentConflict(slot.date);
    throw error;
  }

  return toPublicAppointment(doc);
}

type AppointmentCapability = "staff" | "patient" | "none";

/**
 * - Admin: staff on every appointment.
 * - Operator whose id is the appointment's `doctorId`: staff (attending doctor).
 * - The appointment's patient: may only cancel while pending/confirmed.
 */
function capabilityFor(doc: AppointmentDocument, actor: AppointmentActor): AppointmentCapability {
  if (actor.role === "admin") return "staff";
  if (actor.role === "operator" && doc.doctorId.toHexString() === actor.id) return "staff";
  if (doc.patientId.toHexString() === actor.id) return "patient";
  return "none";
}

/**
 * Transition an appointment's status.
 *
 * Allowed staff flow: pending → confirmed → in-progress → completed, with
 * cancellation possible from pending, confirmed or in-progress. Patients may
 * only cancel their own pending/confirmed appointments. `notes` and
 * `prescription` are written only by the attending doctor or an admin.
 *
 * The status write is guarded by the previously read status so two concurrent
 * transitions cannot both succeed; the loser re-reads and re-validates.
 * Leaving an active status drops the appointment out of the unique partial
 * index; cancelling also releases the slot (`isBooked: false`). Completed
 * appointments keep the slot booked (the time window was used).
 */
export async function updateAppointmentStatus(
  id: string,
  actor: AppointmentActor,
  input: UpdateAppointmentStatusInput,
): Promise<AppointmentPublic> {
  const _id = requireAppointmentId(id);
  const actorObjectId = parseObjectId(actor.id);
  if (!actorObjectId) throw new HttpError(401, "UNAUTHORIZED", "Authentication required");

  const appointments = await collection();
  const next = input.status;
  const hasClinicalUpdate =
    input.notes !== undefined || input.prescription !== undefined;

  for (let attempt = 0; attempt < 3; attempt += 1) {
    const appointment = await appointments.findOne({ _id });
    if (!appointment) {
      throw new HttpError(404, "APPOINTMENT_NOT_FOUND", "Appointment not found");
    }

    const capability = capabilityFor(appointment, actor);
    if (capability === "none") {
      throw new HttpError(403, "FORBIDDEN", "You do not have permission to manage this appointment");
    }

    if (capability === "patient") {
      if (next !== "cancelled") {
        throw new HttpError(
          403,
          "FORBIDDEN",
          "Patients can only cancel their own pending or confirmed appointments",
        );
      }
      if (appointment.status !== "pending" && appointment.status !== "confirmed") {
        throw new HttpError(
          409,
          "INVALID_STATUS_TRANSITION",
          `An appointment that is ${appointment.status} can no longer be cancelled by the patient`,
        );
      }
      if (hasClinicalUpdate) {
        throw new HttpError(
          403,
          "FORBIDDEN",
          "Only the attending doctor or an admin can update notes or prescription",
        );
      }
    } else if (appointment.status === "cancelled") {
      throw new HttpError(
        409,
        "INVALID_STATUS_TRANSITION",
        "Cancelled appointments can no longer be updated",
      );
    } else if (next === undefined) {
      if (!hasClinicalUpdate) {
        throw new HttpError(
          400,
          "VALIDATION_ERROR",
          "Provide at least one field to update: status, notes or prescription",
          [{ path: "status", message: "Provide status, notes or prescription" }],
        );
      }
    } else if (next !== appointment.status && !APPOINTMENT_TRANSITIONS[appointment.status].includes(next)) {
      const allowed = APPOINTMENT_TRANSITIONS[appointment.status];
      const detail = allowed.length > 0 ? ` (allowed: ${allowed.join(", ")})` : "";
      throw new HttpError(
        409,
        "INVALID_STATUS_TRANSITION",
        `Cannot change appointment status from ${appointment.status} to ${next}${detail}`,
      );
    } else if (next === appointment.status && !hasClinicalUpdate) {
      const allowed = APPOINTMENT_TRANSITIONS[appointment.status];
      const detail = allowed.length > 0 ? ` (allowed: ${allowed.join(", ")})` : "";
      throw new HttpError(
        409,
        "INVALID_STATUS_TRANSITION",
        `Cannot change appointment status from ${appointment.status} to ${next}${detail}`,
      );
    }

    const targetStatus: AppointmentStatus = next ?? appointment.status;
    const isTransition = targetStatus !== appointment.status;
    const now = new Date();
    const update: {
      status: AppointmentStatus;
      isActive: boolean;
      updatedAt: Date;
      completedAt?: Date;
      cancelledAt?: Date;
      notes?: string;
      prescription?: string;
    } = {
      status: targetStatus,
      isActive: isActiveStatus(targetStatus),
      updatedAt: now,
    };
    if (isTransition && targetStatus === "completed") update.completedAt = now;
    if (isTransition && targetStatus === "cancelled") update.cancelledAt = now;
    if (input.notes !== undefined) update.notes = input.notes;
    if (input.prescription !== undefined) update.prescription = input.prescription;

    const updated = await appointments.findOneAndUpdate(
      { _id, status: appointment.status },
      { $set: update },
      { returnDocument: "after" },
    );

    if (updated) {
      if (isTransition && targetStatus === "cancelled") {
        // A cancelled appointment no longer occupies its slot; free it so the
        // operator can edit/delete/reuse it and patients can book it again.
        const db = await getDb();
        await db
          .collection<SlotDocument>(SLOTS_COLLECTION)
          .updateOne(
            { _id: updated.slotId, isBooked: true },
            { $set: { isBooked: false, updatedAt: now } },
          );
      }
      return toPublicAppointment(updated);
    }
    // Another request changed the status between read and write: re-read and
    // validate the transition against the new state.
  }

  throw new HttpError(
    409,
    "APPOINTMENT_CONFLICT",
    "Appointment was modified concurrently; please retry",
  );
}

/**
 * Role-scoped appointment listing:
 * - `user`: only appointments where they are the patient;
 * - `operator`: only appointments where they are the treating doctor;
 * - `admin`: all appointments.
 * Filters are ANDed with the role scope, so they can only narrow the visible
 * set, never widen it.
 */
export async function listAppointments(
  actor: AppointmentActor,
  filters: AppointmentListFilters = {},
): Promise<AppointmentPage> {
  const actorObjectId = parseObjectId(actor.id);
  if (!actorObjectId) throw new HttpError(401, "UNAUTHORIZED", "Authentication required");

  const appointments = await collection();
  const conditions: Filter<AppointmentDocument>[] = [];

  if (actor.role === "operator") {
    conditions.push({ doctorId: actorObjectId });
  } else if (actor.role !== "admin") {
    conditions.push({ patientId: actorObjectId });
  }

  if (filters.status !== undefined) conditions.push({ status: filters.status });

  if (filters.doctorId !== undefined) {
    const doctorObjectId = parseObjectId(filters.doctorId);
    if (!doctorObjectId) throw new HttpError(400, "INVALID_ID", "Invalid doctor id");
    conditions.push({ doctorId: doctorObjectId });
  }

  if (filters.patientId !== undefined) {
    const patientObjectId = parseObjectId(filters.patientId);
    if (!patientObjectId) throw new HttpError(400, "INVALID_ID", "Invalid patient id");
    conditions.push({ patientId: patientObjectId });
  }

  if (filters.slotId !== undefined) {
    const slotObjectId = parseObjectId(filters.slotId);
    if (!slotObjectId) throw new HttpError(400, "INVALID_ID", "Invalid slot id");
    conditions.push({ slotId: slotObjectId });
  }

  if (filters.date !== undefined) {
    conditions.push({ date: filters.date });
  } else if (filters.fromDate !== undefined || filters.toDate !== undefined) {
    const range: { $gte?: string; $lte?: string } = {};
    if (filters.fromDate !== undefined) range.$gte = filters.fromDate;
    if (filters.toDate !== undefined) range.$lte = filters.toDate;
    conditions.push({ date: range });
  }

  const filter: Filter<AppointmentDocument> =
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
    appointments.find(filter).sort(SORT_SPECS[sort]).skip(skip).limit(limit).toArray(),
    appointments.countDocuments(filter),
  ]);

  return { docs, total, page, limit };
}
