import { Router, type RequestHandler } from "express";
import { requireRole } from "../middleware/auth.js";
import { getAdminAnalytics, getOperatorAnalytics } from "../services/analytics.js";

/**
 * Dashboard analytics, mounted at `/api/analytics`.
 * - `/operator`: operators and admins, scoped to the authenticated caller's
 *   own user id.
 * - `/admin`: admins only, platform-wide metrics.
 */
export const analyticsRouter = Router();

const requireOperator: RequestHandler = requireRole("operator", "admin");
const requireAdmin: RequestHandler = requireRole("admin");

/**
 * GET /api/analytics/operator
 * Returns `{ totalRevenue, monthlyAppointments, avgRating, completedCount,
 * totalAppointments, paidCount, ratingCount, currency, month }` for the
 * signed-in operator.
 */
analyticsRouter.get("/operator", requireOperator, async (req, res, next) => {
  try {
    const analytics = await getOperatorAnalytics(req.user!.id);
    res.json(analytics);
  } catch (error) {
    next(error);
  }
});

/**
 * GET /api/analytics/admin
 * Returns platform-wide metrics: `{ revenue, revenueThisMonth, paidCount,
 * users, usersByRole, activeBookings, totalAppointments,
 * completedAppointments, topSpecialties, currency, month }`.
 */
analyticsRouter.get("/admin", requireAdmin, async (_req, res, next) => {
  try {
    const analytics = await getAdminAnalytics();
    res.json(analytics);
  } catch (error) {
    next(error);
  }
});
