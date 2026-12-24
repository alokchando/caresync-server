# CareSync API (`caresync-server`)

Backend API for **CareSync**, a healthcare appointment platform. It powers the patient, operator (doctor) and admin dashboards with:

- **Authentication & roles** — Better Auth (email/password + optional Google OAuth), session cookies, opaque bearer tokens and EdDSA JWTs, roles `user | operator | admin`
- **Doctor directory & moderation** — verified/unverified profiles, department filters, search, admin approve/reject/verify/badge/suspend
- **Slots & appointments** — doctor schedules with overlap checks and atomic, collision-safe booking plus a status state machine
- **Stripe payments** — Checkout sessions, signed webhooks, status reconciliation, audit trail and admin transaction oversight
- **Gemini AI triage** — symptom intake with structured output, urgency, doctor recommendations and a fixed medical disclaimer
- **Analytics** — MongoDB aggregation pipelines for operator and admin dashboards
- **Wishlist** — patients can bookmark/unbookmark doctors
- **Admin user management** — list transactions and change user roles

Stack: **Express 4 + TypeScript (ESM) + native MongoDB driver + Zod + Better Auth + Stripe + Google Gen AI**, deployed as a Vercel serverless function.

- Repository: <https://github.com/alokchando/caresync-server>
- Full endpoint contracts and data models: [`SPEC.md`](./SPEC.md)

## Live deployment

- **Live API URL:** <https://caresync-server.vercel.app>
- **Health check:** <https://caresync-server.vercel.app/api/health>

> If your Vercel project uses a different domain, update the URL above and set `SERVER_URL` / `BETTER_AUTH_URL` and `CLIENT_URL` in the Vercel project to match your deployments.

`vercel.json` builds `src/app.ts` with `@vercel/node` and routes every request to that Express app.

## Quick start (local)

Requirements: Node.js 20+, a MongoDB connection string (local or Atlas).

```bash
cp .env.example .env          # fill in MONGODB_URI and BETTER_AUTH_SECRET
npm install
npm run seed                  # idempotent demo data (admin, operators, patient, doctors, slots, transactions)
npm run dev                   # http://localhost:4000
```

`GET http://localhost:4000/api/health` returns `{ "status": "ok", ... }` when MongoDB is reachable.

### Scripts

| Script | Description |
| --- | --- |
| `npm run dev` | Start the API with `tsx watch` (`src/index.ts`) |
| `npm run build` | Compile TypeScript to `dist/` |
| `npm start` | Run the compiled server (`node dist/index.js`) |
| `npm run typecheck` | Type-check with `tsc --noEmit` |
| `npm run seed` | Seed the full demo dataset idempotently (`src/scripts/seed.ts`) |
| `npm run seed:admin` | Seed / promote only the admin account |

## Test credentials

`npm run seed` (and server boot for the admin) creates these accounts. All passwords satisfy the policy (min 6 chars, 1 uppercase, 1 lowercase).

| Role | Email | Password | Profile |
| --- | --- | --- | --- |
| `admin` | `admin@gmail.com` | `12345678` | Seeded admin (fixed by spec; configurable via `ADMIN_EMAIL` / `ADMIN_PASSWORD`) |
| `operator` | `operator1@gmail.com` | `Operator123` | Dr. Imran Hossain — Cardiology |
| `operator` | `operator2@gmail.com` | `Operator123` | Dr. Farzana Akter — Dermatology |
| `user` (patient) | `patient1@gmail.com` | `Patient123` | Rahim Uddin |

### What the demo seed creates

Running `npm run seed` is safe to repeat (deterministic ids + upserts; existing records are not duplicated or overwritten):

- Admin (`admin@gmail.com`), 2 operator accounts, 1 patient account
- 6 approved doctor profiles across 6 specialties: Cardiology, Dermatology, General Medicine, Neurology, Orthopedics, Pediatrics
- 36 upcoming available slots (6 doctors × 3 days × 2 times) plus booked slots for sample visits
- 6 sample appointments/payments: 4 paid & completed (2 paid this month, 2 last month), 1 failed & pending, 1 pending & confirmed, with payment audit entries
- 2 wishlist bookmarks for the patient

## Environment variables

Copy `.env.example` to `.env`. `MONGODB_URI` and `BETTER_AUTH_SECRET` are required; third-party keys are optional and only validated when their feature is used.

| Variable | Required | Default | Purpose |
| --- | --- | --- | --- |
| `NODE_ENV` | no | `development` | `development \| test \| production` |
| `PORT` | no | `4000` | Local HTTP port (ignored on Vercel) |
| `SERVER_URL` | no | `http://localhost:4000` | Public API URL (auth callbacks, webhooks) |
| `CLIENT_URL` | no | `http://localhost:3000` | Client origin(s) for CORS + Better Auth trusted origins; comma-separated |
| `MONGODB_URI` | **yes** | — | MongoDB connection string |
| `MONGODB_DB` | no | `caresync` | Database name |
| `BETTER_AUTH_SECRET` | **yes** | — | ≥ 32 random characters; signs sessions/cookies |
| `BETTER_AUTH_URL` | no | `SERVER_URL` | Public API URL used by Better Auth |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | no | — | Both needed to enable Google sign-in |
| `STRIPE_SECRET_KEY` | no | — | Starts with `sk_`; enables Stripe Checkout |
| `STRIPE_WEBHOOK_SECRET` | no | — | Starts with `whsec_`; verifies webhook signatures |
| `STRIPE_SUCCESS_URL` | no | `<CLIENT_URL>/payments/success?session_id={CHECKOUT_SESSION_ID}` | Checkout success redirect |
| `STRIPE_CANCEL_URL` | no | `<CLIENT_URL>/payments/cancel?session_id={CHECKOUT_SESSION_ID}` | Checkout cancel redirect |
| `GEMINI_API_KEY` | no | — | Enables `POST /api/ai/triage` |
| `GEMINI_MODEL` | no | `gemini-3.8-flash` | Gemini model id (read from `GEMINI_MODEL`; fallback used only when unset or blank) |
| `ADMIN_EMAIL` / `ADMIN_PASSWORD` | no | `admin@gmail.com` / `12345678` | Seeded admin credentials |

Never commit `.env`. Configure the same variables in the Vercel project settings for deployments.

## API notes

Base URL locally: `http://localhost:4000`. All routes are under `/api`.

### Conventions

- JSON only; request body limit `1mb`. Errors always use `{ "error": { "code", "message", "details?" } }`.
- Common error codes: `400 VALIDATION_ERROR`, `400 INVALID_JSON`, `401 UNAUTHORIZED`, `403 FORBIDDEN`, `404 ..._NOT_FOUND`, `409 ...` conflicts, `413 PAYLOAD_TOO_LARGE`, `500 INTERNAL_ERROR`.
- List endpoints return `{ data: [...], meta: { total, page, limit, ... } }`; single resources return `{ resource }`.
- **Auth** works with the Better Auth session cookie, `Authorization: Bearer <session-token>` (from the `set-auth-token` header), or `Authorization: Bearer <jwt>` (`GET /api/auth/token` or `GET /api/auth/get-session` → `set-auth-jwt`). JWTs are validated then reloaded from MongoDB, so role changes apply immediately.
- Roles are enforced server-side with `requireAuth` / `requireRole`: `user` (patient), `operator` (doctor/operator; inherits patient capabilities), `admin` (inherits operator capabilities).

### Endpoints at a glance

| Area | Endpoints | Access |
| --- | --- | --- |
| Health | `GET /api/health` | Public |
| Auth | `/api/auth/*` (Better Auth: sign-up, sign-in email/Google, session, sign-out, token); `GET /api/auth/me`, `PATCH /api/auth/profile` | Public (Better Auth) / signed in |
| Doctors | `GET /api/doctors`, `GET /api/doctors/:id`; `GET\|PUT /api/doctors/me` | Public; operator/admin |
| Admin doctors | `GET /api/admin/doctors`, `PATCH /api/admin/doctors/:id/(verify\|approve\|reject\|badge\|suspend)` | Admin |
| Slots | `GET /api/slots`; `POST /api/slots`, `PATCH\|DELETE /api/slots/:id` | Public; operator/admin |
| Appointments | `POST /api/appointments`; `GET /api/appointments` (role-scoped: patient owns, operator treating doctor, admin all); `PATCH /api/appointments/:id/status` | Signed in |
| Wishlist | `GET\|POST /api/wishlist`, `DELETE /api/wishlist/:doctorId` (and `DELETE /api/wishlist` with `?doctorId=` or body `{ doctorId }`) | Signed in (own bookmarks only) |
| Payments | `POST /api/payments/checkout`; `GET /api/payments`, `GET /api/payments/:bookingRef`, `GET /api/payments/audit`, `GET /api/payments/:bookingRef/audit`; `GET\|POST /api/payments/success`, `/fail`, `/cancel`, `/status/:bookingRef`, `POST /api/payments/status/:bookingRef` | Signed in (role-scoped) |
| Stripe webhook | `POST /api/payments/webhook` | Stripe signature (`Stripe-Signature` + raw body) |
| AI triage | `POST /api/ai/triage` — body `{ symptoms, history? }`; returns triage summary, recommended department, urgency, red flags, next steps, matching doctors and a fixed medical disclaimer | Signed in (any role) |
| Analytics | `GET /api/analytics/operator` (own metrics: revenue, appointments, rating); `GET /api/analytics/admin` (platform revenue, users by role, active bookings, top specialties) | Operator/admin; admin |
| Admin transactions | `GET /api/admin/transactions` — payment listing with filters (`status`, patient/doctor, date range, search, sort, pagination) | Admin |
| Admin users | `PATCH /api/admin/users/:id/role` — body `{ role: "user" \| "operator" \| "admin" }` | Admin |

### Integration setup notes

- **Better Auth**: Google OAuth redirect URI is `<BETTER_AUTH_URL>/api/auth/callback/google`. Without Google keys, email/password still works.
- **Stripe**: point a webhook at `<SERVER_URL>/api/payments/webhook` with events `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, `checkout.session.expired`, `payment_intent.succeeded`, `payment_intent.payment_failed`. The webhook route is mounted before `express.json()` so signatures are verified against the raw body. Card amounts are in cents in `PaymentPublic.amount`.
- **Gemini**: triage requires `GEMINI_API_KEY`; otherwise it returns `503 GEMINI_NOT_CONFIGURED`. Output is validated server-side and always includes the non-medical-advice disclaimer.
- **Analytics**: operator metrics are scoped to `req.user.id` (caller cannot choose another doctor); admin revenue counts `payments.status === "paid"`, "this month" uses UTC `paidAt`, and top specialties group appointments by doctor `department` (limit 5).
- **Passwords**: user-chosen passwords need at least 6 characters with 1 uppercase and 1 lowercase letter. The seeded admin password `12345678` is fixed by the project spec.
- **CORS**: only origins in `CLIENT_URL` are allowed with credentials; requests without an `Origin` header (curl, Stripe webhooks) pass.

## Deploying to Vercel

1. Import this repository into Vercel (root directory = repo root). `vercel.json` is already configured.
2. Add the environment variables from the table above (at minimum `MONGODB_URI`, `BETTER_AUTH_SECRET`, `SERVER_URL`, `CLIENT_URL`, `BETTER_AUTH_URL`, and `NODE_ENV=production`).
3. Set `SERVER_URL` and `BETTER_AUTH_URL` to the live API URL and `CLIENT_URL` to the deployed client URL.
4. Run the seed against the production database once (locally with `MONGODB_URI` pointing at production): `npm run seed`.
5. Update the Stripe webhook endpoint and Google OAuth redirect URI to the live URLs.

Full contracts, schemas and error codes live in [`SPEC.md`](./SPEC.md).
