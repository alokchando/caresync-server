import { Router, type RequestHandler } from "express";
import { requireRole } from "../middleware/auth.js";
import { getOperatorAnalytics } from "../services/analytics.js";

/**
 * Dashboard analytics, mounted at `/api/analytics`.
 * Operators (and admins, who inherit operator capabilities) only; metrics are
 * always scoped to the authenticated caller's own user id.
 */
export const analyticsRouter = Router();

const requireOperator: RequestHandler = requireRole("operator", "admin");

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
