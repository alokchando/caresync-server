import { getDb } from "../db/mongo.js";
import { HttpError } from "../lib/http-error.js";
import { parseObjectId } from "../lib/users.js";
import { APPOINTMENTS_COLLECTION } from "./appointments.js";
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
