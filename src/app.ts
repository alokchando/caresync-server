import cors from "cors";
import express, { type ErrorRequestHandler, type RequestHandler } from "express";
import { clientOrigins, env, isProduction } from "./config/env.js";
import { resetDbConnectionOnTopologyClosedError } from "./db/mongo.js";
import { authBasePath, getAuthHandler } from "./lib/auth.js";
import { HttpError } from "./lib/http-error.js";
import { adminDoctorsRouter } from "./routes/admin-doctors.js";
import { adminTransactionsRouter } from "./routes/admin-transactions.js";
import { adminUsersRouter } from "./routes/admin-users.js";
import { aiRouter } from "./routes/ai.js";
import { analyticsRouter } from "./routes/analytics.js";
import { appointmentsRouter } from "./routes/appointments.js";
import { authRouter } from "./routes/auth.js";
import { doctorsRouter } from "./routes/doctors.js";
import { healthRouter } from "./routes/health.js";
import { paymentsRouter } from "./routes/payments.js";
import { slotsRouter } from "./routes/slots.js";
import { wishlistRouter } from "./routes/wishlist.js";

export const app = express();

app.disable("x-powered-by");
app.set("trust proxy", 1);

/**
 * CORS: only the client app(s) listed in CLIENT_URL may call this API with
 * credentials. Requests without an Origin header (curl, server-to-server,
 * Stripe webhooks) are allowed through.
 */
app.use(
  cors({
    origin(origin, callback) {
      if (!origin || clientOrigins.includes(origin)) {
        callback(null, true);
        return;
      }
      callback(new Error(`Origin ${origin} is not allowed by CORS`));
    },
    credentials: true,
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization"],
    // Let the browser client read the bearer token / JWT returned by Better Auth.
    exposedHeaders: ["set-auth-token", "set-auth-jwt"],
    maxAge: 86_400,
  }),
);

// Custom routes that live under `/api/auth` (GET /me, PATCH /profile). They
// must be registered before Better Auth's catch-all handler below; the profile
// route parses its own JSON body so the Better Auth handler keeps raw streams.
app.use(authBasePath, authRouter);

// Better Auth handles every `/api/auth/*` route itself (web-standard Request/
// Response bridged to Node). It must run before `express.json()` because it
// reads the raw request stream.
app.all(`${authBasePath}/*`, async (req, res, next) => {
  try {
    const handler = await getAuthHandler();
    await handler(req, res);
  } catch (error) {
    next(error);
  }
});

// Stripe webhooks need the raw body for signature verification, so the JSON
// parser is mounted on every route except that one.
app.use((req, res, next) => {
  if (req.path === "/api/payments/webhook") {
    next();
    return;
  }
  express.json({ limit: "1mb" })(req, res, next);
});
app.use(express.urlencoded({ extended: true, limit: "1mb" }));

if (!isProduction) {
  const logger: RequestHandler = (req, res, next) => {
    const start = Date.now();
    res.on("finish", () => {
      console.log(`[http] ${req.method} ${req.originalUrl} ${res.statusCode} ${Date.now() - start}ms`);
    });
    next();
  };
  app.use(logger);
}

app.use("/api/health", healthRouter);
app.use("/api/doctors", doctorsRouter);
app.use("/api/admin/doctors", adminDoctorsRouter);
app.use("/api/admin/transactions", adminTransactionsRouter);
app.use("/api/admin/users", adminUsersRouter);
app.use("/api/slots", slotsRouter);
app.use("/api/appointments", appointmentsRouter);
app.use("/api/payments", paymentsRouter);
app.use("/api/ai", aiRouter);
app.use("/api/analytics", analyticsRouter);
app.use("/api/wishlist", wishlistRouter);

app.use((_req, res) => {
  res.status(404).json({
    error: { code: "NOT_FOUND", message: "Route not found" },
  });
});

const errorHandler: ErrorRequestHandler = (error, _req, res, next) => {
  if (res.headersSent) {
    next(error);
    return;
  }

  // A closed Mongo topology is cached on globalThis; discard it so the next
  // request reconnects instead of reusing the dead client.
  resetDbConnectionOnTopologyClosedError(error);

  const bodyError = error as { type?: unknown; status?: unknown };
  if (bodyError?.type === "entity.parse.failed") {
    res.status(400).json({
      error: { code: "INVALID_JSON", message: "Request body must be valid JSON" },
    });
    return;
  }
  if (bodyError?.type === "entity.too.large") {
    res.status(413).json({
      error: { code: "PAYLOAD_TOO_LARGE", message: "Request body is too large" },
    });
    return;
  }

  if (error instanceof HttpError) {
    res.status(error.status).json({
      error: {
        code: error.code,
        message: error.message,
        ...(error.details ? { details: error.details } : {}),
      },
    });
    return;
  }

  const message = error instanceof Error ? error.message : "Internal server error";
  const isCorsError = message.includes("not allowed by CORS");

  if (!isCorsError) {
    console.error("[error]", error);
  }

  res.status(isCorsError ? 403 : 500).json({
    error: {
      code: isCorsError ? "CORS_FORBIDDEN" : "INTERNAL_ERROR",
      message: isProduction && !isCorsError ? "Internal server error" : message,
    },
  });
};

app.use(errorHandler);

export default app;
