import { Router } from "express";
import { sendValidationError } from "../lib/validation.js";
import { requireAuth } from "../middleware/auth.js";
import { runTriage } from "../services/triage.js";
import { triageBodySchema } from "./ai.schemas.js";

/**
 * AI features, mounted at `/api/ai`. All routes require an authenticated user.
 */
export const aiRouter = Router();

/**
 * POST /api/ai/triage
 * Body: { symptoms, history? }.
 * Returns an AI triage summary, the recommended CareSync department,
 * matching non-suspended doctors from the database, and the mandatory
 * non-medical-advice disclaimer.
 */
aiRouter.post("/triage", requireAuth, async (req, res, next) => {
  try {
    const parsed = triageBodySchema.safeParse(req.body);
    if (!parsed.success) {
      sendValidationError(res, parsed.error);
      return;
    }

    const result = await runTriage(parsed.data);
    res.json(result);
  } catch (error) {
    next(error);
  }
});
