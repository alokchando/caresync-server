import { Router, type RequestHandler } from "express";
import { sendValidationError } from "../lib/validation.js";
import { requireRole } from "../middleware/auth.js";
import {
  approveDoctor,
  listDoctors,
  rejectDoctor,
  setDoctorBadge,
  setDoctorSuspended,
  toDoctorProfile,
  type DoctorListFilters,
} from "../services/doctors.js";
import {
  adminDoctorListQuerySchema,
  doctorBadgeBodySchema,
  rejectDoctorBodySchema,
  suspendDoctorBodySchema,
} from "./doctors.schemas.js";

/**
 * Admin doctor moderation, mounted at `/api/admin/doctors`.
 * Every route requires an authenticated admin (401/403 from requireRole).
 */
export const adminDoctorsRouter = Router();

adminDoctorsRouter.use(requireRole("admin"));

/**
 * GET /api/admin/doctors
 * Full directory including pending, rejected and suspended profiles.
 * Same filters as the public list plus `status` and `suspended`.
 */
adminDoctorsRouter.get("/", async (req, res, next) => {
  try {
    const parsed = adminDoctorListQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      sendValidationError(res, parsed.error, "(query)");
      return;
    }

    const query = parsed.data;
    const filters: DoctorListFilters = {
      department: query.department,
      minFee: query.minFee,
      maxFee: query.maxFee,
      location: query.location,
      verified: query.verified,
      q: query.q,
      sort: query.sort,
      page: query.page,
      limit: query.limit,
      verificationStatus: query.status,
      suspended: query.suspended,
    };

    const { docs, total, page, limit } = await listDoctors(filters);

    res.json({
      data: docs.map(toDoctorProfile),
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

/** PATCH /api/admin/doctors/:id/verify (alias: /approve) — approve the profile. */
const approveHandler: RequestHandler = async (req, res, next) => {
  try {
    const doctor = await approveDoctor(req.params.id ?? "", req.user!.id);
    res.json({ doctor });
  } catch (error) {
    next(error);
  }
};

adminDoctorsRouter.patch("/:id/verify", approveHandler);
adminDoctorsRouter.patch("/:id/approve", approveHandler);

/** PATCH /api/admin/doctors/:id/reject — body `{ reason }`. */
adminDoctorsRouter.patch("/:id/reject", async (req, res, next) => {
  try {
    const parsed = rejectDoctorBodySchema.safeParse(req.body);
    if (!parsed.success) {
      sendValidationError(res, parsed.error);
      return;
    }
    const doctor = await rejectDoctor(req.params.id ?? "", req.user!.id, parsed.data.reason);
    res.json({ doctor });
  } catch (error) {
    next(error);
  }
});

/** PATCH /api/admin/doctors/:id/badge — body `{ badge: "featured" | "top-rated" | "rising-star" | null }`. */
adminDoctorsRouter.patch("/:id/badge", async (req, res, next) => {
  try {
    const parsed = doctorBadgeBodySchema.safeParse(req.body);
    if (!parsed.success) {
      sendValidationError(res, parsed.error);
      return;
    }
    const doctor = await setDoctorBadge(req.params.id ?? "", parsed.data.badge);
    res.json({ doctor });
  } catch (error) {
    next(error);
  }
});

/** PATCH /api/admin/doctors/:id/suspend — body `{ suspended: boolean, reason?: string }`. */
adminDoctorsRouter.patch("/:id/suspend", async (req, res, next) => {
  try {
    const parsed = suspendDoctorBodySchema.safeParse(req.body);
    if (!parsed.success) {
      sendValidationError(res, parsed.error);
      return;
    }
    const doctor = await setDoctorSuspended(
      req.params.id ?? "",
      parsed.data.suspended,
      parsed.data.reason,
    );
    res.json({ doctor });
  } catch (error) {
    next(error);
  }
});
