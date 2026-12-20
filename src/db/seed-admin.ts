import { hashPassword } from "better-auth/crypto";
import { ObjectId, type Db } from "mongodb";
import { env } from "../config/env.js";
import { getDb } from "./mongo.js";

export interface SeedAdminResult {
  email: string;
  userCreated: boolean;
  /** True when an existing user with the admin email was (re)promoted to admin. */
  roleFixed: boolean;
  accountCreated: boolean;
}

type UserDoc = {
  _id: ObjectId;
  role?: string;
};

/**
 * Idempotently ensure the seeded admin account exists and can sign in with
 * email/password.
 *
 * - Creates the user with role `admin` if missing.
 * - Promotes an existing user with that email to `admin` if needed.
 * - Creates the `credential` account (Better Auth's password store) if missing;
 *   an existing password hash is never overwritten.
 *
 * Writes the same documents Better Auth's MongoDB adapter produces: `user`
 * and `account` collections with ObjectId `_id` and `account.userId`.
 */
export async function seedAdmin(db?: Db): Promise<SeedAdminResult> {
  const database = db ?? (await getDb());
  const users = database.collection("user");
  const accounts = database.collection("account");

  const email = env.ADMIN_EMAIL.trim().toLowerCase();
  const password = env.ADMIN_PASSWORD;
  const now = new Date();

  const result: SeedAdminResult = {
    email,
    userCreated: false,
    roleFixed: false,
    accountCreated: false,
  };

  // Better Auth creates a unique index named `user_email_uidx` when it boots.
  // Reusing the same name keeps this call idempotent whether the seed runs
  // from the server (auth already initialised) or from the standalone CLI.
  await users.createIndex({ email: 1 }, { unique: true, name: "user_email_uidx" });

  const existing = await users.findOne<UserDoc>({ email });
  let userId: ObjectId;

  if (existing) {
    userId = existing._id;
    if (existing.role !== "admin") {
      await users.updateOne(
        { _id: userId },
        { $set: { role: "admin", updatedAt: now } },
      );
      result.roleFixed = true;
    }
  } else {
    userId = new ObjectId();
    await users.insertOne({
      _id: userId,
      name: "CareSync Admin",
      email,
      emailVerified: true,
      image: null,
      role: "admin",
      bio: "",
      phone: "",
      avatarUrl: "",
      clinic: "",
      createdAt: now,
      updatedAt: now,
    });
    result.userCreated = true;
  }

  const credentialAccount = await accounts.findOne({
    userId,
    providerId: "credential",
  });

  if (!credentialAccount) {
    await accounts.insertOne({
      _id: new ObjectId(),
      userId,
      accountId: userId.toHexString(),
      providerId: "credential",
      password: await hashPassword(password),
      createdAt: now,
      updatedAt: now,
    });
    result.accountCreated = true;
  }

  return result;
}
