import { Router } from "express";
import { sendValidationError } from "../lib/validation.js";
import { requireAuth } from "../middleware/auth.js";
import {
  createAppointment,
  listAppointments,
  toPublicAppointment,
  updateAppointmentStatus,
  type AppointmentActor,
} from "../services/appointments.js";
import {
  appointmentCreateBodySchema,
  appointmentListQuerySchema,
  appointmentStatusBodySchema,
} from "./appointments.schemas.js";

/**
 * Appointment booking and lifecycle, mounted at `/api/appointments`.
 * All routes require an authenticated user (session cookie, bearer token or JWT).
 * Patient identity always comes from the session; listings are role-scoped.
 */
export const appointmentsRouter = Router();

function actorOf(user: { id: string; role: AppointmentActor["role"] }): AppointmentActor {
  return { id: user.id, role: user.role };
}

/**
 * GET /api/appointments — role-scoped list.
 * - user: own appointments (as patient)
 * - operator: appointments where they are the treating doctor
 * - admin: all appointments
 * Query: status, doctorId, patientId, slotId, date, fromDate, toDate, sort, page, limit
 */
appointmentsRouter.get("/", requireAuth, async (req, res, next) => {
  try {
    const parsed = appointmentListQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      sendValidationError(res, parsed.error, "(query)");
      return;
    }

    const { docs, total, page, limit } = await listAppointments(
      actorOf(req.user!),
      parsed.data,
    );

    res.json({
      data: docs.map(toPublicAppointment),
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
 * POST /api/appointments — book an available slot for the signed-in user.
 * Body: { slotId, reason? }. Creates a `pending` appointment; the unique
 * partial index + atomic slot claim reject collisions for the same
 * doctorId+date+slotId with 409 APPOINTMENT_CONFLICT.
 */
appointmentsRouter.post("/", requireAuth, async (req, res, next) => {
  try {
    const parsed = appointmentCreateBodySchema.safeParse(req.body);
    if (!parsed.success) {
      sendValidationError(res, parsed.error);
      return;
    }

    const user = req.user!;
    const appointment = await createAppointment({
      patientId: user.id,
      patientName: user.name,
      slotId: parsed.data.slotId,
      reason: parsed.data.reason,
    });

    res.status(201).json({ appointment });
  } catch (error) {
    next(error);
  }
});

/**
 * PATCH /api/appointments/:id/status — state transition with optional
 * `notes` / `prescription` (attending doctor or admin only).
 * Body: { status?, notes?, prescription? }. `status` may be omitted to save
 * clinical notes without changing the appointment's current status.
 */
appointmentsRouter.patch("/:id/status", requireAuth, async (req, res, next) => {
  try {
    const parsed = appointmentStatusBodySchema.safeParse(req.body);
    if (!parsed.success) {
      sendValidationError(res, parsed.error);
      return;
    }

    const appointment = await updateAppointmentStatus(
      req.params.id ?? "",
      actorOf(req.user!),
      parsed.data,
    );
    res.json({ appointment });
  } catch (error) {
    next(error);
  }
});
