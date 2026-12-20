import { Router } from "express";
import { sendValidationError } from "../lib/validation.js";
import { requireRole } from "../middleware/auth.js";
import { listPayments, toPublicPayment } from "../services/payments.js";
import { paymentListQuerySchema } from "./payments.schemas.js";

/**
 * Admin payment oversight, mounted at `/api/admin/transactions`.
 * Every route requires an authenticated admin (401/403 from requireRole).
 */
export const adminTransactionsRouter = Router();

adminTransactionsRouter.use(requireRole("admin"));

function pageMeta(total: number, page: number, limit: number) {
  return {
    total,
    page,
    limit,
    totalPages: Math.ceil(total / limit),
    hasNextPage: page * limit < total,
    hasPreviousPage: page > 1,
  };
}

/**
 * GET /api/admin/transactions
 * Admin-wide listing of all payments/transactions (no role scoping).
 * Supports the same query filters as `GET /api/payments`: status,
 * appointmentId, patientId, doctorId, bookingRef, date, fromDate, toDate,
 * sort, page, limit. Returns `{ data: PaymentPublic[], meta }`.
 */
adminTransactionsRouter.get("/", async (req, res, next) => {
  try {
    const parsed = paymentListQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      sendValidationError(res, parsed.error, "(query)");
      return;
    }

    const { docs, total, page, limit } = await listPayments(
      { id: req.user!.id, role: req.user!.role },
      parsed.data,
    );
    res.json({
      data: docs.map(toPublicPayment),
      meta: pageMeta(total, page, limit),
    });
  } catch (error) {
    next(error);
  }
});
