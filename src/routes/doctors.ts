import { Router, type RequestHandler } from "express";
import { HttpError } from "../lib/http-error.js";
import { sendValidationError } from "../lib/validation.js";
import { requireAuth } from "../middleware/auth.js";
import {
  getDoctorByUserId,
  getPublicDoctorById,
  listDoctors,
  toPublicDoctor,
  upsertDoctorProfile,
  type DoctorListFilters,
} from "../services/doctors.js";
import { doctorListQuerySchema, doctorProfileBodySchema } from "./doctors.schemas.js";

export const doctorsRouter = Router();

/**
 * GET /api/doctors
 * Public directory. Always excludes suspended doctors.
 *
 * Query: department, minFee, maxFee, location, verified, q, sort, page, limit
 */
doctorsRouter.get("/", async (req, res, next) => {
  try {
    const parsed = doctorListQuerySchema.safeParse(req.query);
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
      suspended: false,
    };

    const { docs, total, page, limit } = await listDoctors(filters);

    res.json({
      data: docs.map(toPublicDoctor),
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

/** GET /api/doctors/me — the signed-in user's own profile (includes moderation state). */
doctorsRouter.get("/me", requireAuth, async (req, res, next) => {
  try {
    const doctor = await getDoctorByUserId(req.user!.id);
    if (!doctor) {
      throw new HttpError(404, "DOCTOR_PROFILE_NOT_FOUND", "You do not have a doctor profile yet");
    }
    res.json({ doctor });
  } catch (error) {
    next(error);
  }
});

/**
 * PUT /api/doctors/me — upsert the signed-in user's doctor profile.
 * Creating requires department, specialization, fee and location; updating
 * accepts any subset of profile fields. Admin fields (verification, badge,
 * suspension) can never be set here.
 */
doctorsRouter.put("/me", requireAuth, async (req, res, next) => {
  try {
    const parsed = doctorProfileBodySchema.safeParse(req.body);
    if (!parsed.success) {
      sendValidationError(res, parsed.error);
      return;
    }

    const { doctor, created } = await upsertDoctorProfile(req.user!.id, parsed.data, {
      fullName: req.user!.name,
    });

    res.status(created ? 201 : 200).json({ doctor, created });
  } catch (error) {
    next(error);
  }
});

/** GET /api/doctors/:id — public profile of one non-suspended doctor. */
const getDoctorById: RequestHandler = async (req, res, next) => {
  try {
    const doctor = await getPublicDoctorById(req.params.id ?? "");
    if (!doctor) {
      throw new HttpError(404, "DOCTOR_NOT_FOUND", "Doctor profile not found");
    }
    res.json({ doctor });
  } catch (error) {
    next(error);
  }
};

doctorsRouter.get("/:id", getDoctorById);
