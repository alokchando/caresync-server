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
  index.ts              # bootstrap: connect DB (non-fatal), listen, graceful shutdown
  app.ts                # Express app: CORS, body parsers, routes, 404 + error handler
  config/env.ts         # Zod-validated environment contract (fail fast on boot)
  db/mongo.ts           # Native MongoDB client singleton: connectDb, getDb, pingDb, getDbState, closeDb
  routes/health.ts      # GET /api/health
```

### Environment (`src/config/env.ts`)
- Validated with Zod at import time; invalid values print every failing key and exit(1).
- `MONGODB_URI` is the only required secret to boot. Integration keys are optional and ignored when blank, so features validate their own keys at point of use.
- Empty values in `.env` (`KEY=`) count as unset for optional keys.
- `.env.example` documents every variable; `.env` is git-ignored.

| Variable | Required | Default | Notes |
| --- | --- | --- | --- |
| `NODE_ENV` | no | `development` | `development \| test \| production` |
| `PORT` | no | `4000` | |
| `SERVER_URL` | no | `http://localhost:4000` | Public API URL (auth callbacks, webhooks) |
| `CLIENT_URL` | no | `http://localhost:3000` | CORS allow-list; comma-separated origins supported |
| `MONGODB_URI` | **yes** | — | Connection string |
| `MONGODB_DB` | no | `caresync` | Database name |
| `BETTER_AUTH_SECRET` | no | — | ≥ 32 chars, required once auth routes are enabled |
| `BETTER_AUTH_URL` | no | — | Public URL of the API for Better Auth |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | no | — | Google OAuth |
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

### API conventions
- JSON only. Body limit `1mb`. `x-powered-by` disabled; `trust proxy` enabled (Vercel).
- Success responses return the resource or `{ data, meta }`; errors always return `{ error: { code, message } }`.
- `404` → `{ error: { code: "NOT_FOUND", message: "Route not found" } }`.
- `500` → generic message in production; stack logged server-side only.
- `/api/payments/webhook` is excluded from `express.json()` so it can verify Stripe signatures against the raw body.
- Auth routes are mounted under `/api/auth/*` (Better Auth handler); all non-public routes require a session and check role.

### RBAC
| Role | Capabilities |
| --- | --- |
| `user` (patient) | Book/cancel own appointments, view own records, manage wishlist, use AI triage |
| `operator` | Everything a user can + manage doctors, slots, appointments, view `/api/analytics/operator` |
| `admin` | Everything an operator can + user role management, payments oversight, `/api/analytics/admin` |

- Role is stored on the user document in MongoDB as `role: "admin" | "operator" | "user"` (default `user`).
- The seeded admin (`admin@gmail.com`) uses the `admin` role; password satisfies the password policy (≥ 6 chars, 1 uppercase, 1 lowercase — applied to patient-chosen passwords; the seeded admin password is fixed by the spec).

### Build & run
- `npm run dev` — tsx watch on `src/index.ts`
- `npm run build` — `tsc` → `dist/`
- `npm start` — `node dist/index.js`
- `npm run typecheck` — `tsc --noEmit`
- ESM (`"type": "module"`, NodeNext): relative imports require `.js` extensions.
