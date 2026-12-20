import type { Response } from "express";
import type { ZodError } from "zod";

export interface FieldIssue {
  path: string;
  message: string;
}

/** Map Zod issues into the `details` array returned by validation errors. */
export function toIssueDetails(error: ZodError, rootPath = "(body)"): FieldIssue[] {
  return error.issues.map((issue) => ({
    path: issue.path.length > 0 ? issue.path.join(".") : rootPath,
    message: issue.message,
  }));
}

/** Send the standard `400 VALIDATION_ERROR` envelope for a failed Zod parse. */
export function sendValidationError(res: Response, error: ZodError, rootPath = "(body)"): void {
  res.status(400).json({
    error: {
      code: "VALIDATION_ERROR",
      message: error.issues[0]?.message ?? "Invalid request",
      details: toIssueDetails(error, rootPath),
    },
  });
}
