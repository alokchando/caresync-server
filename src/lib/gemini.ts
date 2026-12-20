import { GoogleGenAI } from "@google/genai";
import { env } from "../config/env.js";
import { HttpError } from "./http-error.js";

/**
 * Gemini (Google Gen AI) SDK access.
 *
 * `GEMINI_API_KEY` is optional in `config/env.ts` so the API can boot without
 * an AI account; the triage entry point calls these guards and fails with a
 * clear `503` instead of a crash.
 */
let client: GoogleGenAI | null = null;

export function isGeminiConfigured(): boolean {
  return Boolean(env.GEMINI_API_KEY);
}

export function getGemini(): GoogleGenAI {
  if (!env.GEMINI_API_KEY) {
    throw new HttpError(
      503,
      "GEMINI_NOT_CONFIGURED",
      "AI triage is not configured. Set GEMINI_API_KEY to enable it.",
    );
  }

  if (!client) {
    client = new GoogleGenAI({ apiKey: env.GEMINI_API_KEY });
  }

  return client;
}

/** Safe, human-readable message for a Gemini SDK/network failure. */
export function geminiErrorMessage(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  return "Unknown Gemini error";
}
