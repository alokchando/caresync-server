import { ObjectId, type Db, type Filter, type Sort, type WithId } from "mongodb";
import { getDb } from "../db/mongo.js";
import { HttpError } from "../lib/http-error.js";
import { escapeRegex } from "../lib/regex.js";
import type { Role } from "../lib/roles.js";
import { parseObjectId } from "../lib/users.js";

export const SLOTS_COLLECTION = "slots";

export const SLOT_SORTS = ["date_time_asc", "date_time_desc", "newest"] as const;
export type SlotSort = (typeof SLOT_SORTS)[number];

/** Consultation mode for a slot. Mirrors the specialist profile selector. */
export const SLOT_MODES = ["in-person", "online"] as const;
export type SlotMode = (typeof SLOT_MODES)[number];

/**
 * A bookable consultation window for one doctor on one calendar date.
 * Dates are `YYYY-MM-DD` and times are 24-hour `HH:mm` strings so intervals
 * can be compared lexicographically and never shift with server timezone.
 */
export interface SlotDocument {
  _id: ObjectId;
  doctorId: ObjectId;
  doctorName: string;
  clinic: string;
  date: string;
  startTime: string;
  /** Exclusive end of the interval: adjacent slots (10:00-10:30, 10:30-11:00) do not overlap. */
  endTime: string;
  /** Consultation fee in USD (whole units) for this slot. */
  fee: number;
  /** In-person clinic visit or online video consultation. */
  mode: SlotMode;
  isBooked: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export interface SlotPublic {
  id: string;
  doctorId: string;
  doctorName: string;
  clinic: string;
  date: string;
  startTime: string;
  endTime: string;
  fee: number;
  mode: SlotMode;
  isBooked: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export interface CreateSlotInput {
  doctorId: string;
  doctorName: string;
  clinic: string;
  date: string;
  startTime: string;
  endTime: string;
  fee?: number;
  mode?: SlotMode;
}

export interface UpdateSlotInput {
  date?: string;
  startTime?: string;
  endTime?: string;
  fee?: number;
  mode?: SlotMode;
}

export interface SlotListFilters {
  doctorId?: string;
  date?: string;
  fromDate?: string;
  toDate?: string;
  clinic?: string;
  isBooked?: boolean;
  sort?: SlotSort;
  page?: number;
  limit?: number;
}

/** Who is performing a mutation (from the authenticated session). */
export interface SlotActor {
  id: string;
  role: Role;
}

export interface SlotPage {
  docs: WithId<SlotDocument>[];
  total: number;
  page: number;
  limit: number;
}

const DEFAULT_SORT: SlotSort = "date_time_asc";
const DEFAULT_PAGE = 1;
const DEFAULT_LIMIT = 20;

const SORT_SPECS: Record<SlotSort, Sort> = {
  date_time_asc: { date: 1, startTime: 1, _id: 1 },
  date_time_desc: { date: -1, startTime: -1, _id: 1 },
  newest: { createdAt: -1, _id: 1 },
};

async function collection(db?: Db) {
  const database = db ?? (await getDb());
  return database.collection<SlotDocument>(SLOTS_COLLECTION);
}

/** Idempotent index creation; call on boot (and from scripts/tests). */
export async function ensureSlotIndexes(db?: Db): Promise<void> {
  const slots = await collection(db);
  await slots.createIndexes([
    { key: { doctorId: 1, date: 1, startTime: 1, endTime: 1 }, name: "slot_doctor_schedule_idx" },
    { key: { date: 1, startTime: 1 }, name: "slot_datetime_idx" },
    { key: { createdAt: -1 }, name: "slot_created_idx" },
  ]);
}

export function toPublicSlot(doc: SlotDocument): SlotPublic {
  return {
    id: doc._id.toHexString(),
    doctorId: doc.doctorId.toHexString(),
    doctorName: doc.doctorName,
    clinic: doc.clinic,
    date: doc.date,
    startTime: doc.startTime,
    endTime: doc.endTime,
    // Older slot documents may predate fee/mode; expose safe defaults.
    fee: typeof doc.fee === "number" && Number.isFinite(doc.fee) ? doc.fee : 0,
    mode: doc.mode === "online" ? "online" : "in-person",
    isBooked: doc.isBooked === true,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

function requireSlotId(id: string): ObjectId {
  const objectId = parseObjectId(id);
  if (!objectId) throw new HttpError(400, "INVALID_ID", "Invalid slot id");
  return objectId;
}

function invalidRange(message = "endTime must be after startTime"): HttpError {
  return new HttpError(400, "VALIDATION_ERROR", message, [{ path: "endTime", message }]);
}

/**
 * Two intervals [start, end) on the same date overlap when
 * existing.start < new.end AND existing.end > new.start.
 */
async function findOverlap(
  doctorId: ObjectId,
  date: string,
  startTime: string,
  endTime: string,
  excludeId?: ObjectId,
): Promise<{ startTime: string; endTime: string } | null> {
  const slots = await collection();
  const query: Filter<SlotDocument> = {
    doctorId,
    date,
    startTime: { $lt: endTime },
    endTime: { $gt: startTime },
  };
  if (excludeId) query._id = { $ne: excludeId };

  const conflict = await slots.findOne(query, {
    projection: { _id: 1, startTime: 1, endTime: 1 },
  });
  return conflict ? { startTime: conflict.startTime, endTime: conflict.endTime } : null;
}

function overlapError(date: string, conflict: { startTime: string; endTime: string }): HttpError {
  return new HttpError(
    409,
    "SLOT_OVERLAP",
    `This time range overlaps an existing slot (${conflict.startTime}-${conflict.endTime}) for this doctor on ${date}`,
  );
}

function assertCanManage(slot: SlotDocument, actor: SlotActor): void {
  if (actor.role !== "admin" && slot.doctorId.toHexString() !== actor.id) {
    throw new HttpError(403, "FORBIDDEN", "You can only manage your own slots");
  }
}

/** Operator creates a slot; doctor fields come from the caller's session, never the body. */
export async function createSlot(input: CreateSlotInput): Promise<SlotPublic> {
  const doctorObjectId = parseObjectId(input.doctorId);
  if (!doctorObjectId) throw new HttpError(400, "INVALID_ID", "Invalid doctor id");

  if (input.endTime <= input.startTime) throw invalidRange();

  const conflict = await findOverlap(doctorObjectId, input.date, input.startTime, input.endTime);
  if (conflict) throw overlapError(input.date, conflict);

  const slots = await collection();
  const now = new Date();
  const doc: SlotDocument = {
    _id: new ObjectId(),
    doctorId: doctorObjectId,
    doctorName: input.doctorName,
    clinic: input.clinic,
    date: input.date,
    startTime: input.startTime,
    endTime: input.endTime,
    fee: input.fee ?? 0,
    mode: input.mode ?? "in-person",
    isBooked: false,
    createdAt: now,
    updatedAt: now,
  };

  await slots.insertOne(doc);
  return toPublicSlot(doc);
}

/**
 * Operator updates their own slot (admins may update any). Rescheduling is
 * re-validated against the doctor's other slots; booked slots are immutable.
 */
export async function updateSlot(
  id: string,
  actor: SlotActor,
  input: UpdateSlotInput,
): Promise<SlotPublic> {
  const _id = requireSlotId(id);
  const slots = await collection();

  const slot = await slots.findOne({ _id });
  if (!slot) throw new HttpError(404, "SLOT_NOT_FOUND", "Slot not found");
  assertCanManage(slot, actor);
  if (slot.isBooked) {
    throw new HttpError(409, "SLOT_BOOKED", "Booked slots cannot be modified");
  }

  const date = input.date ?? slot.date;
  const startTime = input.startTime ?? slot.startTime;
  const endTime = input.endTime ?? slot.endTime;
  const fee =
    input.fee ?? (typeof slot.fee === "number" && Number.isFinite(slot.fee) ? slot.fee : 0);
  const mode: SlotMode = input.mode ?? (slot.mode === "online" ? "online" : "in-person");
  if (endTime <= startTime) throw invalidRange();

  const conflict = await findOverlap(slot.doctorId, date, startTime, endTime, slot._id);
  if (conflict) throw overlapError(date, conflict);

  const updated = await slots.findOneAndUpdate(
    { _id },
    { $set: { date, startTime, endTime, fee, mode, updatedAt: new Date() } },
    { returnDocument: "after" },
  );
  if (!updated) throw new HttpError(404, "SLOT_NOT_FOUND", "Slot not found");
  return toPublicSlot(updated);
}

/** Operator deletes their own slot (admins may delete any). Booked slots are protected. */
export async function deleteSlot(id: string, actor: SlotActor): Promise<string> {
  const _id = requireSlotId(id);
  const slots = await collection();

  const slot = await slots.findOne({ _id });
  if (!slot) throw new HttpError(404, "SLOT_NOT_FOUND", "Slot not found");
  assertCanManage(slot, actor);
  if (slot.isBooked) {
    throw new HttpError(409, "SLOT_BOOKED", "Booked slots cannot be deleted");
  }

  await slots.deleteOne({ _id });
  return _id.toHexString();
}

export async function listSlots(filters: SlotListFilters = {}): Promise<SlotPage> {
  const slots = await collection();
  const filter: Filter<SlotDocument> = {};

  if (filters.doctorId !== undefined) {
    const doctorObjectId = parseObjectId(filters.doctorId);
    if (!doctorObjectId) throw new HttpError(400, "INVALID_ID", "Invalid doctorId");
    filter.doctorId = doctorObjectId;
  }

  if (filters.date !== undefined) {
    filter.date = filters.date;
  } else if (filters.fromDate !== undefined || filters.toDate !== undefined) {
    const range: { $gte?: string; $lte?: string } = {};
    if (filters.fromDate !== undefined) range.$gte = filters.fromDate;
    if (filters.toDate !== undefined) range.$lte = filters.toDate;
    filter.date = range;
  }

  if (filters.clinic !== undefined) {
    filter.clinic = { $regex: escapeRegex(filters.clinic), $options: "i" };
  }

  if (filters.isBooked !== undefined) filter.isBooked = filters.isBooked;

  const sort = filters.sort ?? DEFAULT_SORT;
  const page = filters.page ?? DEFAULT_PAGE;
  const limit = filters.limit ?? DEFAULT_LIMIT;
  const skip = (page - 1) * limit;

  const [docs, total] = await Promise.all([
    slots.find(filter).sort(SORT_SPECS[sort]).skip(skip).limit(limit).toArray(),
    slots.countDocuments(filter),
  ]);

  return { docs, total, page, limit };
}
