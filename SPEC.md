# CareSync SPEC

## Stack
- Client: Next.js (App Router), TS, Tailwind v4, shadcn/ui, Lucide, Sonner, Recharts, jsPDF
- Server: Express, TS, Native MongoDB driver, Zod
- Auth: Better Auth (MongoDB adapter) + Google OAuth, roles: `admin | operator | user`
- Payments: Stripe Checkout + Webhook
- AI: Gemini API SDK (triage + non-medical-advice disclaimer)
- Hosting: Two separate Vercel repos (`caresync-client`, `caresync-server`)

## Rules
- Seeded admin: `admin@gmail.com` / `12345678` (role: `admin`)
- Password: min 6 chars, 1 uppercase, 1 lowercase
- Zero `alert()` / `confirm()` / `prompt()` (use Sonner toasts)
- Zero Lorem Ipsum (use realistic medical data)
- Env secrets in `.env` / `.env.local` only

## Key Routes
- API: `/api/health`, `/api/auth/*`, `/api/doctors`, `/api/slots`, `/api/appointments`, `/api/payments/*`, `/api/ai/triage`, `/api/analytics/operator`, `/api/analytics/admin`, `/api/wishlist`
- Dashboards: `/dashboard/patient`, `/dashboard/operator`, `/dashboard/admin`

---

## Server (this repo: `caresync-server`)

### Layout
```
src/
  index.ts                 # bootstrap: connect DB, seed admin, listen, graceful shutdown
  app.ts                   # Express app: CORS, Better Auth handler, body parsers, routes, 404 + errors
  config/env.ts            # Zod-validated environment contract (fail fast on boot)
  db/mongo.ts              # Native MongoDB client singleton: connectDb, getDb, getDbSync, pingDb, getDbState, closeDb
  db/seed-admin.ts         # Idempotent admin seed (seedAdmin)
  scripts/seed-admin.ts    # CLI entry: npm run seed:admin
  lib/auth.ts              # Better Auth instance, authHandler, AuthSession/AuthUser types
  lib/session.ts           # getSession helper, requireAuth, requireRole middlewares
  lib/password-policy.ts   # validatePasswordPolicy (min 6, 1 upper, 1 lower)
  lib/roles.ts             # ROLES, Role, DEFAULT_ROLE ("user"), toRole
  types/express.d.ts       # req.user / req.session augmentation
  routes/health.ts         # GET /api/health
```

### Environment (`src/config/env.ts`)
- Validated with Zod at import time; invalid values print every failing key and exit(1).
- `MONGODB_URI` and `BETTER_AUTH_SECRET` are required to boot. Integration keys (Google, Stripe, Gemini) are optional and ignored when blank, so features validate their own keys at point of use.
- Empty values in `.env` (`KEY=`) count as unset for optional keys.
- `.env.example` documents every variable; `.env` is git-ignored.

| Variable | Required | Default | Notes |
| --- | --- | --- | --- |
| `NODE_ENV` | no | `development` | `development \| test \| production` |
| `PORT` | no | `4000` | |
| `SERVER_URL` | no | `http://localhost:4000` | Public API URL (auth callbacks, webhooks) |
| `CLIENT_URL` | no | `http://localhost:3000` | CORS allow-list **and** Better Auth trusted origins; comma-separated supported |
| `MONGODB_URI` | **yes** | — | Connection string |
| `MONGODB_DB` | no | `caresync` | Database name |
| `BETTER_AUTH_SECRET` | **yes** | — | ≥ 32 chars; signs sessions/cookies |
| `BETTER_AUTH_URL` | no | `SERVER_URL` | Public URL of the API for Better Auth |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | no | — | Both required to enable Google sign-in; otherwise provider is disabled with a warning |
| `STRIPE_SECRET_KEY` | no | — | Must start with `sk_` |
| `STRIPE_WEBHOOK_SECRET` | no | — | Must start with `whsec_` |
| `GEMINI_API_KEY` | no | — | Gemini triage |
| `GEMINI_MODEL` | no | `gemini-2.0-flash` | |
| `ADMIN_EMAIL` / `ADMIN_PASSWORD` | no | `admin@gmail.com` / `12345678` | Seed admin |

### CORS
- Only origins listed in `CLIENT_URL` are allowed, with credentials.
- Requests without an `Origin` header (curl, Stripe webhooks, server-to-server) pass.
- Rejected origins return `403` with `{ error: { code: "CORS_FORBIDDEN", message } }`.

### Health check — `GET /api/health`
Always returns `200` so the client can distinguish "API down" from "API up, DB down". Runs a `ping` against MongoDB with a 2s cap.

```json
{
  "status": "ok",
  "service": "caresync-api",
  "environment": "development",
  "uptimeSeconds": 12,
  "timestamp": "2026-12-20T10:00:00.000Z",
  "database": { "name": "caresync", "state": "connected", "reachable": true }
}
```
- `status`: `ok` when the DB answers, otherwise `degraded`.
- `database.state`: `connected | connecting | disconnected`.

### Authentication (Better Auth 1.x, `src/lib/auth.ts`)
- Base path: `/api/auth/*`, handled natively by `toNodeHandler(auth)` mounted **before** `express.json()`.
- Adapter: `mongodbAdapter(getDbSync(), { client: getClient(), transaction: false })`; collections `user`, `session`, `account`, `verification` in `MONGODB_DB`. Transactions are off because standalone local `mongod` does not support them.
- Email/password: enabled, `autoSignIn` on, no email verification (no mailer yet).
- Password policy (min 6, 1 uppercase, 1 lowercase): Better Auth `minPasswordLength: 6` plus a `hooks.before` guard on `/sign-up/email`, `/reset-password`, `/change-password`, `/set-password` → `400 { code: "INVALID_PASSWORD", message }`.
- Google OAuth: enabled only when `GOOGLE_CLIENT_ID` + `GOOGLE_CLIENT_SECRET` are set. Authorized redirect URI: `<BETTER_AUTH_URL>/api/auth/callback/google`.
- Session: 7-day expiry, refreshed once per day; cookie `httpOnly`, `sameSite: "lax"` in dev and `"none"; secure` in production (client and API are on separate Vercel domains).
- Trusted origins: `CLIENT_URL` entries.
- Client usage (Next.js): call `http://localhost:4000/api/auth/*` with `credentials: "include"`.
  - `POST /api/auth/sign-up/email` `{ name, email, password }`
  - `POST /api/auth/sign-in/email` `{ email, password }`
  - `POST /api/auth/sign-in/social` `{ provider: "google", callbackURL }` → `{ url }` to redirect to
  - `GET  /api/auth/get-session` → `{ session, user } | null`
  - `POST /api/auth/sign-out`

### Roles & access control
- `role` is a Better Auth user `additionalFields` entry: `type: "string"`, `defaultValue: "user"`, `input: false` (clients cannot set or escalate it at sign-up), `required: false`.
- Valid values: `user | operator | admin` (`src/lib/roles.ts`). Unknown stored values are treated as `user`.
- Every new email/password or Google user gets `role: "user"`.
- Admin promotes users to `operator` / `admin` server-side (no admin plugin; role is a plain user field).

| Role | Capabilities |
| --- | --- |
| `user` (patient) | Book/cancel own appointments, view own records, manage wishlist, use AI triage |
| `operator` | Everything a user can + manage doctors, slots, appointments, view `/api/analytics/operator` |
| `admin` | Everything an operator can + user role management, payments oversight, `/api/analytics/admin` |

### Session helper & middleware (`src/lib/session.ts`)
- `getSession(req)` → `auth.api.getSession({ headers: fromNodeHeaders(req.headers) })`, returns `{ user, session } | null`.
- `requireAuth` (any signed-in role), `requireRole("admin")`, `requireRole("operator", "admin")` — populate `req.user` / `req.session`; `401 UNAUTHORIZED` when unauthenticated, `403 FORBIDDEN` when the role is insufficient.
- Types: `AuthSession`, `AuthUser` exported from `src/lib/auth.ts`; `req.user` includes `role`.

### Admin seed (`src/db/seed-admin.ts`)
- Runs automatically on server boot after the DB connects (non-fatal if DB is down) and standalone via `npm run seed:admin`.
- Idempotent:
  - missing user → inserted with `role: "admin"`, `emailVerified: true`;
  - existing user with non-admin role → promoted to `admin`;
  - missing `credential` account → created with the Better Auth scrypt hash of `ADMIN_PASSWORD`; an existing password hash is never overwritten.
- Writes the same shape as Better Auth's MongoDB adapter (`ObjectId` `_id`, `account.userId` as `ObjectId`, `accountId` = user id hex, `providerId: "credential"`).
- The seeded password `12345678` is fixed by the spec and intentionally bypasses the password policy; the policy applies to user-chosen passwords.

### API conventions
- JSON only. Body limit `1mb`. `x-powered-by` disabled; `trust proxy` enabled (Vercel).
- Success responses return the resource or `{ data, meta }`; errors always return `{ error: { code, message } }` (Better Auth routes return Better Auth's own `{ code, message }` shape).
- `404` → `{ error: { code: "NOT_FOUND", message: "Route not found" } }`.
- `500` → generic message in production; stack logged server-side only.
- `/api/payments/webhook` is excluded from `express.json()` so it can verify Stripe signatures against the raw body.
- All non-public, non-auth routes require a session and check role.

### Build & run
- `npm run dev` — tsx watch on `src/index.ts`
- `npm run build` — `tsc` → `dist/`
- `npm start` — `node dist/index.js`
- `npm run seed:admin` — seed/promote the admin account without starting the server
- `npm run typecheck` — `tsc --noEmit`
- ESM (`"type": "module"`, NodeNext): relative imports require `.js` extensions.
