import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { ObjectId, type AnyBulkWriteOperation, type Document } from "mongodb";
import { closeDb, connectDb, getDb } from "../db/mongo.js";
import { DOCTORS_COLLECTION } from "../services/doctors.js";

interface SeedDoctorInput {
  name: string;
  email: string;
  department: string;
  specialization: string;
  clinic: string;
  city: string;
  fee: number;
  experienceYears: number;
  rating?: number;
  verified: boolean;
  mode?: string[];
  avatarUrl?: string;
}

const DOCTORS_JSON_PATH = resolve(import.meta.dirname, "doctors.json");

function deterministicObjectId(key: string): ObjectId {
  const hex = createHash("sha256")
    .update(`caresync-seed-doctors:${key}`)
    .digest("hex")
    .slice(0, 24);
  return new ObjectId(hex);
}

function loadDoctors(): SeedDoctorInput[] {
  const raw = readFileSync(DOCTORS_JSON_PATH, "utf8");
  const parsed: unknown = JSON.parse(raw);
  if (!Array.isArray(parsed)) {
    throw new Error("doctors.json must contain an array of doctors");
  }
  return parsed as SeedDoctorInput[];
}

export async function seedDoctors(): Promise<{ matched: number; upserted: number }> {
  await connectDb();
  const db = await getDb();
  const doctors = db.collection<Document>(DOCTORS_COLLECTION);
  const inputs = loadDoctors();
  const now = new Date();

  const operations: AnyBulkWriteOperation<Document>[] = inputs.map((doctor) => {
    const email = doctor.email.trim().toLowerCase();
    const verified = doctor.verified === true;

    const $setOnInsert: Document = {
      ...doctor,
      email,
      _id: deterministicObjectId(`doctor:${email}`),
      userId: deterministicObjectId(`doctor-user:${email}`),
      fullName: doctor.name,
      location: doctor.city,
      verificationStatus: verified ? "approved" : "pending",
      verified,
      rejectionReason: null,
      badge: null,
      suspended: false,
      suspensionReason: null,
      suspendedAt: null,
      verifiedAt: verified ? now : null,
      verifiedBy: null,
      qualifications: [],
      bio: "",
      languages: [],
      createdAt: now,
      updatedAt: now,
    };

    return {
      updateOne: {
        filter: { email },
        update: { $setOnInsert },
        upsert: true,
      },
    };
  });

  if (operations.length === 0) {
    return { matched: 0, upserted: 0 };
  }

  const result = await doctors.bulkWrite(operations, { ordered: false });
  return { matched: result.matchedCount, upserted: result.upsertedCount };
}

async function main(): Promise<void> {
  const result = await seedDoctors();
  console.log(
    `[seed] doctors ready: ${result.matched} matched, ${result.upserted} inserted`,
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
