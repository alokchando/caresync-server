import { Router, type RequestHandler } from "express";
import { HttpError } from "../lib/http-error.js";
import { sendValidationError } from "../lib/validation.js";
import { requireRole } from "../middleware/auth.js";
import {
  createSlot,
  deleteSlot,
  listSlots,
  toPublicSlot,
  updateSlot,
  type SlotActor,
} from "../services/slots.js";
import {
  slotCreateBodySchema,
  slotListQuerySchema,
  slotUpdateBodySchema,
} from "./slots.schemas.js";

/**
 * Slot management. Operators (and admins) own the slots they create; the
 * doctor identity (doctorId, doctorName, clinic) comes from the session user
 * and can never be supplied by the client.
 */
export const slotsRouter = Router();

/** Operators manage schedules; admins inherit operator capabilities. */
const requireOperator: RequestHandler = requireRole("operator", "admin");

/**
 * GET /api/slots
 * Public list of consultation slots.
 * Query: doctorId, date, fromDate, toDate, clinic, isBooked, sort, page, limit
 */
slotsRouter.get("/", async (req, res, next) => {
  try {
    const parsed = slotListQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      sendValidationError(res, parsed.error, "(query)");
      return;
    }

    const { docs, total, page, limit } = await listSlots(parsed.data);

    res.json({
      data: docs.map(toPublicSlot),
      meta: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
        hasNextPage: page * limit < total,
        hasPreviousPage: page > 1,
      },
    });
  } catch (error) {
    next(error);
  }
});

/**
 * POST /api/slots — operator only.
 * Body: { date, startTime, endTime, fee?, mode? }. doctorId/doctorName/clinic
 * are injected from the session. Overlapping ranges for the same doctor → 409 SLOT_OVERLAP.
 */
slotsRouter.post("/", requireOperator, async (req, res, next) => {
  try {
    const parsed = slotCreateBodySchema.safeParse(req.body);
    if (!parsed.success) {
      sendValidationError(res, parsed.error);
      return;
    }

    const user = req.user!;
    const clinic = user.clinic.trim();
    if (!clinic) {
      throw new HttpError(
        400,
        "CLINIC_REQUIRED",
        "Set your clinic with PATCH /api/auth/profile before creating slots",
      );
    }

    const slot = await createSlot({
      doctorId: user.id,
      doctorName: user.name,
      clinic,
      ...parsed.data,
    });

    res.status(201).json({ slot });
  } catch (error) {
    next(error);
  }
});

/**
 * PATCH /api/slots/:id — operator (own slots) or admin.
 * Body: any of { date, startTime, endTime, fee, mode }. Overlap is re-checked → 409 SLOT_OVERLAP.
 */
slotsRouter.patch("/:id", requireOperator, async (req, res, next) => {
  try {
    const parsed = slotUpdateBodySchema.safeParse(req.body);
    if (!parsed.success) {
      sendValidationError(res, parsed.error);
      return;
    }

    const actor: SlotActor = { id: req.user!.id, role: req.user!.role };
    const slot = await updateSlot(req.params.id ?? "", actor, parsed.data);
    res.json({ slot });
  } catch (error) {
    next(error);
  }
});

/**
 * DELETE /api/slots/:id — operator (own slots) or admin.
 * Returns `{ deleted: true, id }`.
 */
slotsRouter.delete("/:id", requireOperator, async (req, res, next) => {
  try {
    const actor: SlotActor = { id: req.user!.id, role: req.user!.role };
    const id = await deleteSlot(req.params.id ?? "", actor);
    res.json({ deleted: true, id });
  } catch (error) {
    next(error);
  }
});
