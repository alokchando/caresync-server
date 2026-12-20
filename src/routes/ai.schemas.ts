import { z } from "zod";

/**
 * Body for `POST /api/ai/triage`.
 * Not strict: any extra fields are stripped. `history` is optional; the
 * combined text is bounded to keep prompts (and token usage) reasonable.
 */
export const triageBodySchema = z.object({
  symptoms: z
    .string()
    .trim()
    .min(3, "symptoms must be at least 3 characters")
    .max(2000, "symptoms must be at most 2000 characters"),
  history: z
    .string()
    .trim()
    .max(2000, "history must be at most 2000 characters")
    .optional(),
});
