import type { FieldIssue } from "./validation.js";

/**
 * Error thrown by services/routes that should be rendered as a specific HTTP
 * error by the app-level error handler:
 * `{ error: { code, message, details? } }`.
 */
export class HttpError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly details?: FieldIssue[],
  ) {
    super(message);
    this.name = "HttpError";
  }
}
