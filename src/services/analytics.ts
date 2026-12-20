import { getDb } from "../db/mongo.js";
import { HttpError } from "../lib/http-error.js";
import { ROLES, type Role } from "../lib/roles.js";
import { parseObjectId } from "../lib/users.js";
import { APPOINTMENTS_COLLECTION } from "./appointments.js";
import { DOCTORS_COLLECTION } from "./doctors.js";
import { PAYMENTS_COLLECTION } from "./payments.js";

/**
 * Optional ratings collection (`{ doctorId, rating }`). It is not created by
 * any other feature yet; if it does not exist the aggregation simply returns
 * an empty cursor and `avgRating` falls back to `rating` on appointments.
 */
export const REVIEWS_COLLECTION = "reviews";

export interface OperatorAnalytics {
  /** Paid revenue in USD (major units), rounded to 2 decimals. */
  totalRevenue: number;
  /** Appointments scheduled in the current UTC month (`YYYY-MM`). */
  monthlyAppointments: number;
  /** Average rating in [1, 5] rounded to 2 decimals, or null when unrated. */
  avgRating: number | null;
  /** Appointments with status `completed`. */
  completedCount: number;
  /** All appointments where the operator is the treating doctor. */
  totalAppointments: number;
  /** Number of paid payments counted in `totalRevenue`. */
  paidCount: number;
  /** Number of ratings counted in `avgRating`. */
  ratingCount: number;
  currency: "usd";
  /** UTC month used for `monthlyAppointments` (`YYYY-MM`). */
  month: string;
}

interface AppointmentAggregateRow {
  totalAppointments: number;
  completedCount: number;
  monthlyAppointments: number;
  avgAppointmentRating: number | null;
  appointmentRatingCount: number;
}

interface PaymentAggregateRow {
  totalRevenueCents: number;
  paidCount: number;
}

interface ReviewAggregateRow {
  avgRating: number | null;
  ratingCount: number;
}

export const TOP_SPECIALTIES_LIMIT = 5;
const ACTIVE_BOOKING_STATUSES = ["pending", "confirmed", "in-progress"] as const;

export interface AdminTopSpecialty {
  department: string;
  appointments: number;
  completed: number;
}

export interface AdminAnalytics {
  /** All-time paid revenue in USD (major units), rounded to 2 decimals. */
  revenue: number;
  /** Paid revenue in USD for payments paid in the current UTC month. */
  revenueThisMonth: number;
  /** Number of paid payments counted in `revenue`. */
  paidCount: number;
  /** Total user accounts. */
  users: number;
  /** User accounts grouped by normalized role (unknown/missing → `user`). */
  usersByRole: Record<Role, number>;
  /** Appointments with status `pending`, `confirmed` or `in-progress`. */
  activeBookings: number;
  /** All appointments. */
  totalAppointments: number;
  /** Appointments with status `completed`. */
  completedAppointments: number;
  /** Most-booked doctor departments (max 5), by appointment count. */
  topSpecialties: AdminTopSpecialty[];
  currency: "usd";
  /** UTC month used for `revenueThisMonth` (`YYYY-MM`). */
  month: string;
}

interface RevenueAggregateRow {
  totalCents: number;
  paidCount: number;
}

interface MonthRevenueAggregateRow {
  totalCents: number;
}

interface UserAggregateRow {
  total: number;
  user: number;
  operator: number;
  admin: number;
}

interface AdminAppointmentAggregateRow {
  totalAppointments: number;
  completedAppointments: number;
  activeBookings: number;
}

interface TopSpecialtyRow {
  department: string;
  appointments: number;
  completed: number;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * Operator dashboard metrics for the authenticated operator (`doctorId =
 * user id`), computed with MongoDB aggregation pipelines using `$match`,
 * `$group` and `$project`:
 *
 * - appointments: `totalAppointments`, `completedCount`, `monthlyAppointments`
 *   (scheduled `date` in the current UTC month) and any embedded `rating`s;
 * - payments: `totalRevenue` (sum of `amount` cents over `status: "paid"`);
 * - reviews: `avgRating` from the `reviews` collection when it has ratings,
 *   otherwise from numeric `rating` fields on the operator's appointments.
 */
export async function getOperatorAnalytics(operatorId: string): Promise<OperatorAnalytics> {
  const doctorId = parseObjectId(operatorId);
  if (!doctorId) throw new HttpError(401, "UNAUTHORIZED", "Authentication required");

  const month = new Date().toISOString().slice(0, 7);
  const db = await getDb();
  const appointments = db.collection(APPOINTMENTS_COLLECTION);
  const payments = db.collection(PAYMENTS_COLLECTION);
  const reviews = db.collection(REVIEWS_COLLECTION);

  // A rating expression usable inside $group: numeric values in [1, 5] only.
  const validAppointmentRating = {
    $and: [
      { $isNumber: "$rating" },
      { $gte: ["$rating", 1] },
      { $lte: ["$rating", 5] },
    ],
  };

  const [appointmentRows, paymentRows, reviewRows] = await Promise.all([
    appointments
      .aggregate<AppointmentAggregateRow>([
        { $match: { doctorId } },
        {
          $group: {
            _id: null,
            totalAppointments: { $sum: 1 },
            completedCount: {
              $sum: { $cond: [{ $eq: ["$status", "completed"] }, 1, 0] },
            },
            monthlyAppointments: {
              $sum: {
                $cond: [
                  {
                    $eq: [
                      { $substrCP: [{ $ifNull: ["$date", ""] }, 0, 7] },
                      month,
                    ],
                  },
                  1,
                  0,
                ],
              },
            },
            avgAppointmentRating: {
              $avg: { $cond: [validAppointmentRating, "$rating", null] },
            },
            appointmentRatingCount: {
              $sum: { $cond: [validAppointmentRating, 1, 0] },
            },
          },
        },
        {
          $project: {
            _id: 0,
            totalAppointments: 1,
            completedCount: 1,
            monthlyAppointments: 1,
            avgAppointmentRating: 1,
            appointmentRatingCount: 1,
          },
        },
      ])
      .toArray(),
    payments
      .aggregate<PaymentAggregateRow>([
        { $match: { doctorId, status: "paid" } },
        {
          $group: {
            _id: null,
            totalRevenueCents: { $sum: "$amount" },
            paidCount: { $sum: 1 },
          },
        },
        {
          $project: {
            _id: 0,
            totalRevenueCents: 1,
            paidCount: 1,
          },
        },
      ])
      .toArray(),
    reviews
      .aggregate<ReviewAggregateRow>([
        { $match: { doctorId, rating: { $gte: 1, $lte: 5 } } },
        {
          $group: {
            _id: null,
            avgRating: { $avg: "$rating" },
            ratingCount: { $sum: 1 },
          },
        },
        {
          $project: {
            _id: 0,
            avgRating: 1,
            ratingCount: 1,
          },
        },
      ])
      .toArray(),
  ]);

  const appointmentRow = appointmentRows[0];
  const paymentRow = paymentRows[0];
  const reviewRow = reviewRows[0];

  let avgRating: number | null = null;
  let ratingCount = 0;

  if (reviewRow && reviewRow.ratingCount > 0 && typeof reviewRow.avgRating === "number") {
    avgRating = round2(reviewRow.avgRating);
    ratingCount = reviewRow.ratingCount;
  } else if (
    appointmentRow &&
    appointmentRow.appointmentRatingCount > 0 &&
    typeof appointmentRow.avgAppointmentRating === "number"
  ) {
    avgRating = round2(appointmentRow.avgAppointmentRating);
    ratingCount = appointmentRow.appointmentRatingCount;
  }

  return {
    totalRevenue: round2((paymentRow?.totalRevenueCents ?? 0) / 100),
    monthlyAppointments: appointmentRow?.monthlyAppointments ?? 0,
    avgRating,
    completedCount: appointmentRow?.completedCount ?? 0,
    totalAppointments: appointmentRow?.totalAppointments ?? 0,
    paidCount: paymentRow?.paidCount ?? 0,
    ratingCount,
    currency: "usd",
    month,
  };
}

/**
 * Platform-wide admin dashboard metrics computed with MongoDB aggregation
 * pipelines using `$match`, `$group` and `$project`:
 *
 * - payments: all-time revenue + current UTC month revenue (`status: "paid"`);
 * - users: total accounts and counts per role from the Better Auth `user`
 *   collection (unknown or missing roles are counted as `user`);
 * - appointments: active bookings (`pending`, `confirmed`, `in-progress`),
 *   total and completed counts;
 * - top specialties: appointments joined to `doctors` by
 *   `appointments.doctorId → doctors.userId` and grouped by department
 *   (missing doctor profile → `Unassigned`), sorted by appointment count.
 */
export async function getAdminAnalytics(): Promise<AdminAnalytics> {
  const now = new Date();
  const month = now.toISOString().slice(0, 7);
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const nextMonthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));

  const db = await getDb();
  const payments = db.collection(PAYMENTS_COLLECTION);
  const users = db.collection("user");
  const appointments = db.collection(APPOINTMENTS_COLLECTION);

  const [revenueRows, monthRevenueRows, userRows, appointmentRows, specialtyRows] =
    await Promise.all([
      payments
        .aggregate<RevenueAggregateRow>([
          { $match: { status: "paid" } },
          {
            $group: {
              _id: null,
              totalCents: { $sum: "$amount" },
              paidCount: { $sum: 1 },
            },
          },
          {
            $project: {
              _id: 0,
              totalCents: 1,
              paidCount: 1,
            },
          },
        ])
        .toArray(),
      payments
        .aggregate<MonthRevenueAggregateRow>([
          {
            $match: {
              status: "paid",
              paidAt: { $gte: monthStart, $lt: nextMonthStart },
            },
          },
          {
            $group: {
              _id: null,
              totalCents: { $sum: "$amount" },
            },
          },
          {
            $project: {
              _id: 0,
              totalCents: 1,
            },
          },
        ])
        .toArray(),
      users
        .aggregate<UserAggregateRow>([
          { $match: {} },
          {
            $group: {
              _id: {
                $cond: [{ $in: ["$role", [...ROLES]] }, "$role", "user"],
              },
              count: { $sum: 1 },
            },
          },
          {
            $group: {
              _id: null,
              total: { $sum: "$count" },
              user: { $sum: { $cond: [{ $eq: ["$_id", "user"] }, "$count", 0] } },
              operator: { $sum: { $cond: [{ $eq: ["$_id", "operator"] }, "$count", 0] } },
              admin: { $sum: { $cond: [{ $eq: ["$_id", "admin"] }, "$count", 0] } },
            },
          },
          {
            $project: {
              _id: 0,
              total: 1,
              user: 1,
              operator: 1,
              admin: 1,
            },
          },
        ])
        .toArray(),
      appointments
        .aggregate<AdminAppointmentAggregateRow>([
          { $match: {} },
          {
            $group: {
              _id: null,
              totalAppointments: { $sum: 1 },
              completedAppointments: {
                $sum: { $cond: [{ $eq: ["$status", "completed"] }, 1, 0] },
              },
              activeBookings: {
                $sum: {
                  $cond: [{ $in: ["$status", [...ACTIVE_BOOKING_STATUSES]] }, 1, 0],
                },
              },
            },
          },
          {
            $project: {
              _id: 0,
              totalAppointments: 1,
              completedAppointments: 1,
              activeBookings: 1,
            },
          },
        ])
        .toArray(),
      appointments
        .aggregate<TopSpecialtyRow>([
          { $match: {} },
          {
            $lookup: {
              from: DOCTORS_COLLECTION,
              localField: "doctorId",
              foreignField: "userId",
              as: "doctor",
            },
          },
          {
            $addFields: {
              department: {
                $let: {
                  vars: { dept: { $arrayElemAt: ["$doctor.department", 0] } },
                  in: {
                    $cond: [
                      {
                        $and: [
                          { $eq: [{ $type: "$$dept" }, "string"] },
                          { $ne: ["$$dept", ""] },
                        ],
                      },
                      "$$dept",
                      "Unassigned",
                    ],
                  },
                },
              },
            },
          },
          {
            $group: {
              _id: "$department",
              appointments: { $sum: 1 },
              completed: {
                $sum: { $cond: [{ $eq: ["$status", "completed"] }, 1, 0] },
              },
            },
          },
          { $sort: { appointments: -1, completed: -1, _id: 1 } },
          { $limit: TOP_SPECIALTIES_LIMIT },
          {
            $project: {
              _id: 0,
              department: "$_id",
              appointments: 1,
              completed: 1,
            },
          },
        ])
        .toArray(),
    ]);

  const revenueRow = revenueRows[0];
  const monthRevenueRow = monthRevenueRows[0];
  const userRow = userRows[0];
  const appointmentRow = appointmentRows[0];

  return {
    revenue: round2((revenueRow?.totalCents ?? 0) / 100),
    revenueThisMonth: round2((monthRevenueRow?.totalCents ?? 0) / 100),
    paidCount: revenueRow?.paidCount ?? 0,
    users: userRow?.total ?? 0,
    usersByRole: {
      user: userRow?.user ?? 0,
      operator: userRow?.operator ?? 0,
      admin: userRow?.admin ?? 0,
    },
    activeBookings: appointmentRow?.activeBookings ?? 0,
    totalAppointments: appointmentRow?.totalAppointments ?? 0,
    completedAppointments: appointmentRow?.completedAppointments ?? 0,
    topSpecialties: specialtyRows.map((row) => ({
      department: row.department,
      appointments: row.appointments,
      completed: row.completed,
    })),
    currency: "usd",
    month,
  };
}
