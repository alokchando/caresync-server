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

/** Fallback used only when GEMINI_MODEL is not set or is blank. */
export const DEFAULT_GEMINI_MODEL = "gemini-3.8-flash";

export function isGeminiConfigured(): boolean {
  return Boolean(env.GEMINI_API_KEY);
}

/** Resolve the configured Gemini model, failing clearly on invalid config. */
export function getGeminiModel(): string {
  const model = env.GEMINI_MODEL?.trim();
  if (!model) return DEFAULT_GEMINI_MODEL;

  if (!/^(?:models\/)?gemini-[A-Za-z0-9._-]+$/.test(model)) {
    console.error("[ai] Invalid GEMINI_MODEL configuration:", JSON.stringify(model));
    throw new HttpError(
      503,
      "GEMINI_NOT_CONFIGURED",
      "AI triage model is not configured correctly. Set GEMINI_MODEL to a supported Gemini model.",
    );
  }

  return model;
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

function redactGeminiSecrets(text: string): string {
  const apiKey = env.GEMINI_API_KEY;
  const withoutKey = apiKey ? text.split(apiKey).join("[REDACTED]") : text;
  return withoutKey
    .replace(/AIza[0-9A-Za-z_-]{20,}/g, "[REDACTED]")
    .replace(
      /((?:x-goog-api-key|api[_-]?key|key)\s*[=:]\s*)["']?[^"'\s,&}]+/gi,
      "$1[REDACTED]",
    )
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi, "$1[REDACTED]");
}

/**
 * Safe, human-readable summary for a Gemini SDK/network failure.
 * Logs status/code/message only and redacts any credential-like values.
 */
export function geminiErrorMessage(error: unknown): string {
  const record =
    typeof error === "object" && error !== null
      ? (error as { status?: unknown; code?: unknown; message?: unknown })
      : null;
  const rawMessage =
    error instanceof Error
      ? error.message
      : typeof record?.message === "string"
        ? record.message
        : typeof error === "string"
          ? error
          : "Unknown Gemini error";
  const message = rawMessage.trim() || "Unknown Gemini error";

  const details: string[] = [];
  if (typeof record?.status === "number" || typeof record?.status === "string") {
    details.push(`status=${String(record.status)}`);
  }
  if (typeof record?.code === "number" || typeof record?.code === "string") {
    details.push(`code=${String(record.code)}`);
  }

  const summary = details.length > 0 ? `${details.join(" ")}: ${message}` : message;
  const hint = /status=404|\bNOT_FOUND\b/i.test(summary)
    ? " Check that GEMINI_MODEL is set to an available Gemini model."
    : "";
  return redactGeminiSecrets(`${summary}${hint}`);
}
