import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { hashPassword } from "better-auth/crypto";
import { ObjectId, type Db } from "mongodb";
import { env } from "../config/env.js";
import { closeDb, connectDb, getDb } from "../db/mongo.js";
import { seedAdmin } from "../db/seed-admin.js";
import type { Role } from "../lib/roles.js";
import {
  APPOINTMENTS_COLLECTION,
  ensureAppointmentIndexes,
  type AppointmentDocument,
  type AppointmentStatus,
} from "../services/appointments.js";
import {
  DOCTORS_COLLECTION,
  ensureDoctorIndexes,
  type Department,
  type DoctorBadge,
  type DoctorDocument,
} from "../services/doctors.js";
import {
  PAYMENT_AUDITS_COLLECTION,
  PAYMENTS_COLLECTION,
  ensurePaymentIndexes,
  type PaymentAuditDocument,
  type PaymentDocument,
  type PaymentStatus,
} from "../services/payments.js";
import {
  SLOTS_COLLECTION,
  ensureSlotIndexes,
  type SlotDocument,
} from "../services/slots.js";
import {
  WISHLIST_COLLECTION,
  ensureWishlistIndexes,
  type WishlistDocument,
} from "../services/wishlist.js";

/**
 * Idempotent CareSync demo seed.
 *
 * Seeds:
 * - admin@gmail.com / 12345678 (role `admin`, via the existing admin seed)
 * - 2 operators (roles `operator`, each linked to a verified doctor profile)
 * - 1 patient (role `user`)
 * - 6 verified doctor profiles across 6 specialties
 * - upcoming consultation slots for every doctor
 * - completed/upcoming appointments for the patient
 * - sample transactions (paid / failed / pending payments) + payment audits
 * - two wishlist bookmarks for the patient
 *
 * Every seeded document uses a deterministic ObjectId (or natural key for
 * users/emails) and is written with `$setOnInsert`, so running the seed again
 * never creates duplicates and does not overwrite changed demo records.
 */

const SEED_NAMESPACE = "caresync-seed-v1";

function seedId(key: string): ObjectId {
  const hex = createHash("sha256")
    .update(`${SEED_NAMESPACE}:id:${key}`)
    .digest("hex")
    .slice(0, 24);
  return new ObjectId(hex);
}

function seedHex(key: string, length: number): string {
  return createHash("sha256")
    .update(`${SEED_NAMESPACE}:hex:${key}`)
    .digest("hex")
    .slice(0, length)
    .toUpperCase();
}

function seedBookingRef(key: string): string {
  return `CS-${seedHex(`bookingRef:${key}`, 10)}`;
}

const now = new Date();
const year = now.getUTCFullYear();
const month = now.getUTCMonth();

/** UTC calendar date relative to today (`YYYY-MM-DD`). */
function utcDate(offsetDays: number): string {
  return new Date(Date.UTC(year, month, now.getUTCDate() + offsetDays))
    .toISOString()
    .slice(0, 10);
}

/** A timestamp in the previous UTC month (used for older paid transactions). */
function previousMonthDate(day: number, hour: number, minute = 0): Date {
  return new Date(Date.UTC(year, month - 1, day, hour, minute, 0));
}

function dateOf(date: Date): string {
  return date.toISOString().slice(0, 10);
}

interface SeedUserSpec {
  key: string;
  email: string;
  name: string;
  role: Role;
  password: string;
  clinic?: string;
  phone?: string;
  bio?: string;
}

async function ensureSeedUser(db: Db, spec: SeedUserSpec): Promise<ObjectId> {
  const users = db.collection("user");
  const accounts = db.collection("account");
  const email = spec.email.trim().toLowerCase();
  const timestamp = new Date();

  const existing = await users.findOne<{ _id: ObjectId; role?: string }>({ email });
  if (existing) {
    if (existing.role !== spec.role) {
      await users.updateOne(
        { _id: existing._id },
        { $set: { role: spec.role, updatedAt: timestamp } },
      );
    }
    const existingAccount = await accounts.findOne({
      userId: existing._id,
      providerId: "credential",
    });
    if (!existingAccount) {
      await accounts.insertOne({
        _id: seedId(`account:${spec.key}`),
        userId: existing._id,
        accountId: existing._id.toHexString(),
        providerId: "credential",
        password: await hashPassword(spec.password),
        createdAt: timestamp,
        updatedAt: timestamp,
      });
    }
    return existing._id;
  }

  const _id = seedId(`user:${spec.key}`);
  await users.insertOne({
    _id,
    name: spec.name,
    email,
    emailVerified: true,
    image: null,
    role: spec.role,
    bio: spec.bio ?? "",
    phone: spec.phone ?? "",
    avatarUrl: "",
    clinic: spec.clinic ?? "",
    createdAt: timestamp,
    updatedAt: timestamp,
  });
  await accounts.insertOne({
    _id: seedId(`account:${spec.key}`),
    userId: _id,
    accountId: _id.toHexString(),
    providerId: "credential",
    password: await hashPassword(spec.password),
    createdAt: timestamp,
    updatedAt: timestamp,
  });
  return _id;
}

interface SeedDoctorSpec {
  key: string;
  userId: ObjectId;
  fullName: string;
  department: Department;
  specialization: string;
  qualifications: string[];
  bio: string;
  fee: number;
  location: string;
  experienceYears: number;
  languages: string[];
  clinic: string;
  badge: DoctorBadge | null;
}

async function ensureSeedDoctor(
  db: Db,
  spec: SeedDoctorSpec,
  adminId: ObjectId,
): Promise<DoctorDocument> {
  const doctors = db.collection<DoctorDocument>(DOCTORS_COLLECTION);
  const existing = await doctors.findOne({ userId: spec.userId });
  if (existing) return existing;

  const timestamp = new Date();
  const doc: DoctorDocument = {
    _id: seedId(`doctor:${spec.key}`),
    userId: spec.userId,
    fullName: spec.fullName,
    department: spec.department,
    specialization: spec.specialization,
    qualifications: spec.qualifications,
    bio: spec.bio,
    fee: spec.fee,
    location: spec.location,
    experienceYears: spec.experienceYears,
    languages: spec.languages,
    avatarUrl: "",
    verificationStatus: "approved",
    verified: true,
    rejectionReason: null,
    badge: spec.badge,
    suspended: false,
    suspensionReason: null,
    suspendedAt: null,
    verifiedAt: timestamp,
    verifiedBy: adminId,
    createdAt: timestamp,
    updatedAt: timestamp,
  };

  await doctors.updateOne({ _id: doc._id }, { $setOnInsert: doc }, { upsert: true });
  return doc;
}

interface SeedTxSpec {
  key: string;
  doctorKey: string;
  paymentStatus: PaymentStatus;
  appointmentStatus: AppointmentStatus;
  isActive: boolean;
  date: string;
  startTime: string;
  endTime: string;
  reason: string;
  notes: string;
  prescription: string;
  createdAt: Date;
  paidAt: Date | null;
  failedAt: Date | null;
}

export interface SeedSummary {
  adminEmail: string;
  adminUserId: string;
  operatorIds: string[];
  patientId: string;
  doctorProfiles: number;
  specialties: number;
  availableSlotsCreated: number;
  transactionsCreated: number;
  auditEntriesCreated: number;
  wishlistItemsCreated: number;
}

export async function seedAll(): Promise<SeedSummary> {
  await connectDb();
  const db = await getDb();

  // Indexes first so the unique constraints protect the seed upserts.
  await ensureDoctorIndexes(db);
  await ensureSlotIndexes(db);
  await ensureAppointmentIndexes(db);
  await ensurePaymentIndexes(db);
  await ensureWishlistIndexes(db);

  const adminResult = await seedAdmin(db);
  const adminDoc = await db
    .collection("user")
    .findOne<{ _id: ObjectId }>({ email: adminResult.email });
  if (!adminDoc) {
    throw new Error(`Admin user ${adminResult.email} was not found after seeding`);
  }
  const adminId = adminDoc._id;

  // -------------------------------------------------------------------------
  // Accounts: 2 operators + 1 patient (admin seeded above)
  // -------------------------------------------------------------------------
  const operator1Id = await ensureSeedUser(db, {
    key: "operator1",
    email: "operator1@gmail.com",
    name: "Dr. Imran Hossain",
    role: "operator",
    password: "Operator123",
    clinic: "CareSync Heart & Vascular Clinic",
    phone: "+8801711001122",
    bio: "Consultant cardiologist focused on preventive heart care and long-term blood pressure management.",
  });
  const operator2Id = await ensureSeedUser(db, {
    key: "operator2",
    email: "operator2@gmail.com",
    name: "Dr. Farzana Akter",
    role: "operator",
    password: "Operator123",
    clinic: "CareSync Skin & Wellness Clinic",
    phone: "+8801711002233",
    bio: "Consultant dermatologist with a special interest in acne, eczema and tele-dermatology follow-ups.",
  });
  const patientId = await ensureSeedUser(db, {
    key: "patient1",
    email: "patient1@gmail.com",
    name: "Rahim Uddin",
    role: "user",
    password: "Patient123",
    phone: "+8801812345678",
  });

  // -------------------------------------------------------------------------
  // 6 doctor profiles across 6 specialties. The first two are linked to the
  // operator logins; the other four are verified directory profiles.
  // -------------------------------------------------------------------------
  const doctorSpecs: SeedDoctorSpec[] = [
    {
      key: "cardiology",
      userId: operator1Id,
      fullName: "Dr. Imran Hossain",
      department: "Cardiology",
      specialization: "Interventional Cardiologist",
      qualifications: ["MBBS", "MD (Cardiology)", "Fellow, Interventional Cardiology"],
      bio: "Dr. Imran Hossain treats hypertension, coronary artery disease and heart failure, with a focus on preventive cardiology and patient education.",
      fee: 120,
      location: "Dhaka",
      experienceYears: 12,
      languages: ["English", "Bengali"],
      clinic: "CareSync Heart & Vascular Clinic",
      badge: "featured",
    },
    {
      key: "dermatology",
      userId: operator2Id,
      fullName: "Dr. Farzana Akter",
      department: "Dermatology",
      specialization: "Consultant Dermatologist",
      qualifications: ["MBBS", "DDV (Dermatology)"],
      bio: "Dr. Farzana Akter provides evidence-based care for acne, eczema, psoriasis and hair loss, with a special interest in tele-dermatology follow-ups.",
      fee: 90,
      location: "Dhaka",
      experienceYears: 9,
      languages: ["English", "Bengali"],
      clinic: "CareSync Skin & Wellness Clinic",
      badge: "top-rated",
    },
    {
      key: "general-medicine",
      userId: seedId("specialist:general-medicine"),
      fullName: "Dr. Tanvir Ahmed",
      department: "General Medicine",
      specialization: "Internal Medicine Specialist",
      qualifications: ["MBBS", "FCPS (Medicine)"],
      bio: "Dr. Tanvir Ahmed manages diabetes, respiratory infections, fever and routine health checks, coordinating specialist referrals when needed.",
      fee: 70,
      location: "Chattogram",
      experienceYears: 11,
      languages: ["English", "Bengali"],
      clinic: "CareSync General Medicine Clinic",
      badge: "rising-star",
    },
    {
      key: "neurology",
      userId: seedId("specialist:neurology"),
      fullName: "Dr. Nusrat Jahan",
      department: "Neurology",
      specialization: "Consultant Neurologist",
      qualifications: ["MBBS", "FCPS (Neurology)"],
      bio: "Dr. Nusrat Jahan evaluates migraine, epilepsy, stroke recovery and movement disorders with a calm, explanation-first approach.",
      fee: 130,
      location: "Dhaka",
      experienceYears: 10,
      languages: ["English", "Bengali"],
      clinic: "CareSync Neuro Care Clinic",
      badge: "featured",
    },
    {
      key: "orthopedics",
      userId: seedId("specialist:orthopedics"),
      fullName: "Dr. Rafiq Islam",
      department: "Orthopedics",
      specialization: "Orthopedic Surgeon",
      qualifications: ["MBBS", "MS (Orthopedics)"],
      bio: "Dr. Rafiq Islam treats sports injuries, back pain, osteoarthritis and fractures, emphasizing rehabilitation and return-to-activity plans.",
      fee: 110,
      location: "Sylhet",
      experienceYears: 14,
      languages: ["English", "Bengali"],
      clinic: "CareSync Bone & Joint Clinic",
      badge: "top-rated",
    },
    {
      key: "pediatrics",
      userId: seedId("specialist:pediatrics"),
      fullName: "Dr. Sadia Karim",
      department: "Pediatrics",
      specialization: "Consultant Pediatrician",
      qualifications: ["MBBS", "FCPS (Pediatrics)"],
      bio: "Dr. Sadia Karim cares for newborns, children and adolescents with common illnesses, growth concerns and vaccination schedules.",
      fee: 80,
      location: "Dhaka",
      experienceYears: 8,
      languages: ["English", "Bengali"],
      clinic: "CareSync Child Health Clinic",
      badge: "rising-star",
    },
  ];

  const doctorsByKey = new Map<string, { spec: SeedDoctorSpec; doc: DoctorDocument }>();
  for (const spec of doctorSpecs) {
    const doc = await ensureSeedDoctor(db, spec, adminId);
    doctorsByKey.set(spec.key, { spec, doc });
  }

  // -------------------------------------------------------------------------
  // Upcoming available slots: 2 times per doctor on each of the next 3 days.
  // -------------------------------------------------------------------------
  const slots = db.collection<SlotDocument>(SLOTS_COLLECTION);
  const availableTimes = [
    { startTime: "09:00", endTime: "09:30" },
    { startTime: "14:00", endTime: "14:30" },
  ];
  let availableSlotsCreated = 0;
  for (const spec of doctorSpecs) {
    const doctor = doctorsByKey.get(spec.key)!.doc;
    for (const dayOffset of [1, 2, 3]) {
      const date = utcDate(dayOffset);
      for (const time of availableTimes) {
        const _id = seedId(`slot:available:${spec.key}:${dayOffset}:${time.startTime}`);
        const doc: SlotDocument = {
          _id,
          doctorId: doctor.userId,
          doctorName: doctor.fullName,
          clinic: spec.clinic,
          date,
          startTime: time.startTime,
          endTime: time.endTime,
          fee: spec.fee,
          mode: time.startTime < "12:00" ? "in-person" : "online",
          isBooked: false,
          createdAt: now,
          updatedAt: now,
        };
        const result = await slots.updateOne({ _id }, { $setOnInsert: doc }, { upsert: true });
        // Backfill fee/mode on older seeded slots without overwriting edits.
        if (result.matchedCount > 0) {
          await slots.updateOne(
            { _id, $or: [{ fee: { $exists: false } }, { mode: { $exists: false } }] },
            { $set: { fee: spec.fee, mode: doc.mode } },
          );
        }
        availableSlotsCreated += result.upsertedCount;
      }
    }
  }

  // -------------------------------------------------------------------------
  // Sample appointments + transactions (payments) + payment audits.
  // 4 paid/completed, 1 failed/pending appointment, 1 pending/confirmed.
  // -------------------------------------------------------------------------
  const txSpecs: SeedTxSpec[] = [
    {
      key: "cardiology",
      doctorKey: "cardiology",
      paymentStatus: "paid",
      appointmentStatus: "completed",
      isActive: false,
      date: dateOf(now),
      startTime: "09:30",
      endTime: "10:00",
      reason: "Follow-up for blood pressure control",
      notes: "Blood pressure well controlled at home; continue lifestyle measures and current medication.",
      prescription: "Continue current antihypertensive regimen; review in 4 weeks.",
      createdAt: new Date(now.getTime() - 4 * 86_400_000),
      paidAt: now,
      failedAt: null,
    },
    {
      key: "dermatology",
      doctorKey: "dermatology",
      paymentStatus: "paid",
      appointmentStatus: "completed",
      isActive: false,
      date: dateOf(now),
      startTime: "14:30",
      endTime: "15:00",
      reason: "Recurring acne and skin irritation",
      notes: "Mild inflammatory acne; discussed gentle skin care and daily sun protection.",
      prescription: "Topical retinoid at night and non-comedogenic moisturizer; review in 6 weeks.",
      createdAt: new Date(now.getTime() - 5 * 86_400_000),
      paidAt: new Date(now.getTime() - 60_000),
      failedAt: null,
    },
    {
      key: "general-medicine",
      doctorKey: "general-medicine",
      paymentStatus: "paid",
      appointmentStatus: "completed",
      isActive: false,
      date: dateOf(previousMonthDate(15, 10)),
      startTime: "10:00",
      endTime: "10:30",
      reason: "Fever and persistent cough",
      notes: "Likely viral upper respiratory infection; advised hydration and rest.",
      prescription: "Symptomatic care; return if fever persists beyond 3 days.",
      createdAt: previousMonthDate(14, 9),
      paidAt: previousMonthDate(15, 10, 30),
      failedAt: null,
    },
    {
      key: "neurology",
      doctorKey: "neurology",
      paymentStatus: "paid",
      appointmentStatus: "completed",
      isActive: false,
      date: dateOf(previousMonthDate(18, 11)),
      startTime: "11:00",
      endTime: "11:30",
      reason: "Recurring migraine episodes",
      notes: "Migraine without aura; triggers and sleep hygiene reviewed.",
      prescription: "Abortive therapy as needed; keep a headache diary; follow up in 8 weeks.",
      createdAt: previousMonthDate(17, 9),
      paidAt: previousMonthDate(18, 11, 30),
      failedAt: null,
    },
    {
      key: "orthopedics",
      doctorKey: "orthopedics",
      paymentStatus: "failed",
      appointmentStatus: "pending",
      isActive: true,
      date: utcDate(1),
      startTime: "10:00",
      endTime: "10:30",
      reason: "Lower back pain after lifting",
      notes: "",
      prescription: "",
      createdAt: new Date(now.getTime() - 2 * 3_600_000),
      paidAt: null,
      failedAt: new Date(now.getTime() - 3_600_000),
    },
    {
      key: "pediatrics",
      doctorKey: "pediatrics",
      paymentStatus: "pending",
      appointmentStatus: "confirmed",
      isActive: true,
      date: utcDate(2),
      startTime: "11:00",
      endTime: "11:30",
      reason: "Routine child health check and vaccination review",
      notes: "",
      prescription: "",
      createdAt: new Date(now.getTime() - 3_600_000),
      paidAt: null,
      failedAt: null,
    },
  ];

  const patientName = "Rahim Uddin";
  const appointments = db.collection<AppointmentDocument>(APPOINTMENTS_COLLECTION);
  const payments = db.collection<PaymentDocument>(PAYMENTS_COLLECTION);
  const audits = db.collection<PaymentAuditDocument>(PAYMENT_AUDITS_COLLECTION);

  let transactionsCreated = 0;
  let auditEntriesCreated = 0;

  for (const tx of txSpecs) {
    const entry = doctorsByKey.get(tx.doctorKey);
    if (!entry) throw new Error(`Unknown seed doctor: ${tx.doctorKey}`);
    const { spec: doctorSpec, doc: doctor } = entry;

    // Slot for this appointment snapshot (booked for active/completed visits).
    const slotId = seedId(`slot:tx:${tx.key}`);
    const slotDoc: SlotDocument = {
      _id: slotId,
      doctorId: doctor.userId,
      doctorName: doctor.fullName,
      clinic: doctorSpec.clinic,
      date: tx.date,
      startTime: tx.startTime,
      endTime: tx.endTime,
      fee: doctorSpec.fee,
      mode: tx.startTime < "12:00" ? "in-person" : "online",
      isBooked: true,
      createdAt: tx.createdAt,
      updatedAt: tx.paidAt ?? tx.failedAt ?? now,
    };
    const slotResult = await slots.updateOne({ _id: slotId }, { $setOnInsert: slotDoc }, { upsert: true });
    if (slotResult.matchedCount > 0) {
      await slots.updateOne(
        { _id: slotId, $or: [{ fee: { $exists: false } }, { mode: { $exists: false } }] },
        { $set: { fee: doctorSpec.fee, mode: slotDoc.mode } },
      );
    }

    const appointmentId = seedId(`appointment:${tx.key}`);
    const completedAt = tx.paymentStatus === "paid" ? tx.paidAt : null;
    const appointmentDoc: AppointmentDocument = {
      _id: appointmentId,
      patientId,
      patientName,
      doctorId: doctor.userId,
      doctorName: doctor.fullName,
      clinic: doctorSpec.clinic,
      slotId,
      date: tx.date,
      startTime: tx.startTime,
      endTime: tx.endTime,
      status: tx.appointmentStatus,
      isActive: tx.isActive,
      reason: tx.reason,
      notes: tx.notes,
      prescription: tx.prescription,
      completedAt,
      cancelledAt: null,
      createdAt: tx.createdAt,
      updatedAt: completedAt ?? tx.failedAt ?? tx.createdAt,
    };
    await appointments.updateOne(
      { _id: appointmentId },
      { $setOnInsert: appointmentDoc },
      { upsert: true },
    );

    const paymentId = seedId(`payment:${tx.key}`);
    const bookingRef = seedBookingRef(tx.key);
    const amount = Math.round(doctor.fee * 100);
    const txId = tx.paymentStatus === "paid" ? `pi_seed_${seedHex(`tx:${tx.key}`, 16).toLowerCase()}` : null;
    const description = `${doctor.fullName} · ${doctorSpec.clinic} · ${tx.date} ${tx.startTime}-${tx.endTime}`;
    const paymentDoc: PaymentDocument = {
      _id: paymentId,
      appointmentId,
      patientId,
      patientName,
      doctorId: doctor.userId,
      doctorName: doctor.fullName,
      clinic: doctorSpec.clinic,
      date: tx.date,
      startTime: tx.startTime,
      endTime: tx.endTime,
      amount,
      currency: "usd",
      status: tx.paymentStatus,
      bookingRef,
      description,
      stripeSessionId: null,
      stripePaymentIntentId: txId,
      checkoutUrl: null,
      checkoutExpiresAt: null,
      txId,
      paidAt: tx.paidAt,
      failedAt: tx.failedAt,
      cancelledAt: null,
      expiredAt: null,
      createdAt: tx.createdAt,
      updatedAt: tx.paidAt ?? tx.failedAt ?? tx.createdAt,
    };
    const paymentResult = await payments.updateOne(
      { _id: paymentId },
      { $setOnInsert: paymentDoc },
      { upsert: true },
    );
    transactionsCreated += paymentResult.upsertedCount;

    const auditDocs: PaymentAuditDocument[] = [
      {
        _id: seedId(`audit:${tx.key}:checkout.created`),
        paymentId,
        bookingRef,
        appointmentId,
        patientId,
        doctorId: doctor.userId,
        action: "checkout.created",
        status: "pending",
        actorType: "user",
        actorId: patientId.toHexString(),
        stripeEventId: null,
        eventType: null,
        txId: null,
        message: `Checkout created for ${bookingRef}`,
        metadata: { bookingRef, amount, currency: "usd" },
        createdAt: tx.createdAt,
      },
    ];

    if (tx.paymentStatus === "paid" && tx.paidAt && txId) {
      auditDocs.push({
        _id: seedId(`audit:${tx.key}:payment.paid`),
        paymentId,
        bookingRef,
        appointmentId,
        patientId,
        doctorId: doctor.userId,
        action: "payment.paid",
        status: "paid",
        actorType: "stripe",
        actorId: null,
        stripeEventId: `evt_seed_${seedHex(`evt:${tx.key}`, 16).toLowerCase()}`,
        eventType: "checkout.session.completed",
        txId,
        message: `Payment ${bookingRef} marked paid (txId ${txId})`,
        metadata: {
          bookingRef,
          txId,
          amount,
          currency: "usd",
          paidAt: tx.paidAt,
        },
        createdAt: tx.paidAt,
      });
    } else if (tx.paymentStatus === "failed" && tx.failedAt) {
      auditDocs.push({
        _id: seedId(`audit:${tx.key}:payment.failed`),
        paymentId,
        bookingRef,
        appointmentId,
        patientId,
        doctorId: doctor.userId,
        action: "payment.failed",
        status: "failed",
        actorType: "user",
        actorId: patientId.toHexString(),
        stripeEventId: null,
        eventType: null,
        txId: null,
        message: `Payment ${bookingRef} marked failed`,
        metadata: { bookingRef, amount, currency: "usd" },
        createdAt: tx.failedAt,
      });
    }

    for (const audit of auditDocs) {
      const auditResult = await audits.updateOne(
        { _id: audit._id },
        { $setOnInsert: audit },
        { upsert: true },
      );
      auditEntriesCreated += auditResult.upsertedCount;
    }
  }

  // -------------------------------------------------------------------------
  // Patient wishlist bookmarks (2 doctors across different specialties)
  // -------------------------------------------------------------------------
  const wishlists = db.collection<WishlistDocument>(WISHLIST_COLLECTION);
  let wishlistItemsCreated = 0;
  for (const [key, createdAt] of [
    ["cardiology", new Date(now.getTime() - 2 * 86_400_000)],
    ["pediatrics", new Date(now.getTime() - 86_400_000)],
  ] as const) {
    const doctor = doctorsByKey.get(key)?.doc;
    if (!doctor) continue;
    const _id = seedId(`wishlist:${key}`);
    const doc: WishlistDocument = {
      _id,
      userId: patientId,
      doctorId: doctor._id,
      createdAt,
    };
    // Keyed on the unique (userId, doctorId) pair so a bookmark created through
    // the API before seeding is reused instead of triggering a duplicate key.
    const result = await wishlists.updateOne(
      { userId: patientId, doctorId: doctor._id },
      { $setOnInsert: doc },
      { upsert: true },
    );
    wishlistItemsCreated += result.upsertedCount;
  }

  return {
    adminEmail: adminResult.email,
    adminUserId: adminId.toHexString(),
    operatorIds: [operator1Id.toHexString(), operator2Id.toHexString()],
    patientId: patientId.toHexString(),
    doctorProfiles: doctorSpecs.length,
    specialties: new Set(doctorSpecs.map((spec) => spec.department)).size,
    availableSlotsCreated,
    transactionsCreated,
    auditEntriesCreated,
    wishlistItemsCreated,
  };
}

async function main(): Promise<void> {
  const summary = await seedAll();
  console.log(`[seed] admin ${summary.adminEmail} ready (${summary.adminUserId})`);
  console.log(`[seed] accounts: 2 operators, 1 patient (${summary.patientId})`);
  console.log(
    `[seed] doctor profiles: ${summary.doctorProfiles} across ${summary.specialties} specialties`,
  );
  console.log(
    `[seed] demo data ready: ${summary.availableSlotsCreated} new available slots, ${summary.transactionsCreated} new transactions, ${summary.auditEntriesCreated} new audit entries, ${summary.wishlistItemsCreated} new wishlist items`,
  );
}

const entryPath = process.argv[1] ? pathToFileURL(resolve(process.argv[1])).href : "";
if (import.meta.url === entryPath) {
  main()
    .catch((error: unknown) => {
      console.error("[seed] failed:", error);
      process.exitCode = 1;
    })
    .finally(async () => {
      await closeDb().catch(() => undefined);
    });
}
