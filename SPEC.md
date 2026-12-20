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
- API: `/api/health`, `/api/auth/*`, `/api/doctors`, `/api/slots`, `/api/appointments`, `/api/payments/*`, `/api/ai/triage`, `/api/analytics/operator`, `/api/analytics/admin`, `/api/wishlist`, `/api/admin/doctors/*`
- Dashboards: `/dashboard/patient`, `/dashboard/operator`, `/dashboard/admin`

---

## Server (this repo: `caresync-server`)

### Layout
```
src/
  index.ts                 # bootstrap: connect DB, seed admin, doctor + slot + appointment + payment + wishlist indexes, listen, graceful shutdown
  app.ts                   # Express app: CORS, Better Auth handler, body parsers, routes, 404 + errors
  config/env.ts            # Zod-validated environment contract (fail fast on boot)
  db/mongo.ts              # Native MongoDB client singleton: connectDb, getDb, getDbSync, pingDb, getDbState, closeDb
  db/seed-admin.ts         # Idempotent admin seed (seedAdmin)
  scripts/seed-admin.ts    # CLI entry: npm run seed:admin
  scripts/seed.ts          # Idempotent demo seed (seedAll): admin + 2 operators + patient + 6 specialties/doctors, slots, sample appointments/payments/audits, wishlist
  lib/auth.ts              # Better Auth instance (+ bearer & jwt plugins), authHandler, AuthSession/AuthUser types
  lib/users.ts             # PublicUser DTO, findUserById, updateUserProfile, updateUserRole, toPublicUser
  lib/password-policy.ts   # validatePasswordPolicy (min 6, 1 upper, 1 lower)
  lib/roles.ts             # ROLES, Role, DEFAULT_ROLE ("user"), toRole
  lib/http-error.ts        # HttpError(status, code, message, details?) rendered by the app error handler
  lib/validation.ts        # sendValidationError → 400 VALIDATION_ERROR { message, details[] }
  lib/regex.ts             # escapeRegex (literal matching for user input in MongoDB $regex)
  lib/stripe.ts            # Stripe SDK singleton, webhook secret guard, Checkout redirect URLs (STRIPE_SUCCESS_URL/CANCEL_URL)
  lib/gemini.ts            # Google Gen AI (@google/genai) SDK singleton + GEMINI_API_KEY guard
  middleware/auth.ts       # getSession, resolveAuth, requireAuth (401), requireRole (403); session cookie / bearer token / JWT
  services/doctors.ts      # doctors collection: constants, indexes, upsert, listing/filter builder, admin moderation ops, DTOs
  services/slots.ts        # slots collection: indexes, create/update/delete with overlap checks, listing/filter, DTOs
  services/appointments.ts # appointments collection: atomic booking + active-slot unique index, status state machine, role-scoped listing
  services/payments.ts     # payments + payment_audits + stripe_webhook_events: Checkout sessions, webhook state machine, status sync, audit trail
  services/triage.ts       # Gemini triage: prompt + structured JSON output, normalization, department doctor matching, disclaimer
  services/analytics.ts    # operator + admin analytics via MongoDB aggregation ($match/$group/$project): revenue, appointments, rating, users, specialties
  services/wishlist.ts     # wishlists collection: patient bookmarked doctors, list/add/remove with unique (userId, doctorId) index
  types/express.d.ts       # req.user / req.session / req.authMethod augmentation
  routes/auth.ts           # GET /api/auth/me, PATCH /api/auth/profile
  routes/doctors.ts        # GET /api/doctors, GET|PUT /api/doctors/me, GET /api/doctors/:id
  routes/doctors.schemas.ts# Zod schemas for doctor profile, list query, admin moderation bodies
  routes/admin-doctors.ts  # GET /api/admin/doctors, PATCH verify/approve/reject/badge/suspend
  routes/admin-transactions.ts # GET /api/admin/transactions (admin-wide payment listing)
  routes/admin-users.ts    # PATCH /api/admin/users/:id/role
  routes/admin-users.schemas.ts # Zod schema for the role update body
  routes/slots.ts          # GET /api/slots, POST /api/slots, PATCH|DELETE /api/slots/:id
  routes/slots.schemas.ts  # Zod schemas for slot create/update bodies and list query
  routes/appointments.ts   # GET|POST /api/appointments, PATCH /api/appointments/:id/status
  routes/appointments.schemas.ts # Zod schemas for booking body, status transition body, list query
  routes/payments.ts       # POST /api/payments/checkout, POST /api/payments/webhook, success/fail/cancel/status sync, audit list, payment list/detail
  routes/payments.schemas.ts # Zod schemas for checkout body, payment refs, outcome body, list/audit queries
  routes/ai.ts             # POST /api/ai/triage
  routes/ai.schemas.ts     # Zod schema for the triage body (symptoms, history)
  routes/analytics.ts      # GET /api/analytics/operator, GET /api/analytics/admin
  routes/wishlist.ts       # GET|POST|DELETE /api/wishlist, DELETE /api/wishlist/:doctorId
  routes/wishlist.schemas.ts # Zod schemas for wishlist add/remove bodies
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
| `STRIPE_SUCCESS_URL` | no | `<CLIENT_URL>/payments/success?session_id={CHECKOUT_SESSION_ID}` | Checkout success redirect; `{CHECKOUT_SESSION_ID}` is expanded by Stripe |
| `STRIPE_CANCEL_URL` | no | `<CLIENT_URL>/payments/cancel?session_id={CHECKOUT_SESSION_ID}` | Checkout cancel redirect |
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
- Plugins: `bearer()` and `jwt()`.
  - `bearer` accepts `Authorization: Bearer <token>` where the token is the signed session token returned in the `set-auth-token` response header (also exposed via CORS).
  - `jwt` issues EdDSA JWTs (15 min default): `GET /api/auth/token` → `{ token }`, and the `set-auth-jwt` header on get-session. Keys live in the `jwks` collection. Use a JWT as `Authorization: Bearer <jwt>` against API routes.
- Client usage (Next.js): call `http://localhost:4000/api/auth/*` with `credentials: "include"`.
  - `POST /api/auth/sign-up/email` `{ name, email, password }`
  - `POST /api/auth/sign-in/email` `{ email, password }`
  - `POST /api/auth/sign-in/social` `{ provider: "google", callbackURL }` → `{ url }` to redirect to
  - `GET  /api/auth/get-session` → `{ session, user } | null`
  - `GET  /api/auth/token` → `{ token }` JWT (requires a session)
  - `POST /api/auth/sign-out`
  - `GET  /api/auth/me` → `{ user }` (session, bearer token or JWT)
  - `PATCH /api/auth/profile` → `{ user }` (session, bearer token or JWT)

### Profile & current user (`src/routes/auth.ts`, `src/lib/users.ts`)
Registered under `/api/auth` **before** Better Auth's catch-all handler; `PATCH /profile` parses its own JSON body so Better Auth keeps raw streams.

- `PublicUser` (response DTO for `req.user`, `/me`, `/profile`):
  `{ id, name, email, emailVerified, image, role, bio, phone, avatarUrl, clinic, createdAt, updatedAt }` — never exposes password hashes or internal account data.
- `bio`, `phone`, `avatarUrl`, `clinic` are Better Auth user `additionalFields` (`input: false`, defaults `""`) written only through the validated profile route.
- `clinic` is the operator's clinic name; it is copied into every slot the operator creates (required before creating slots).
- `GET /api/auth/me` → `200 { user }`; `401 UNAUTHORIZED` when not signed in.
- `PATCH /api/auth/profile` — all fields optional, at least one required, unknown keys rejected (`.strict()`), `$set` only the provided keys + `updatedAt`:
  - `name`: string, trimmed, 2–80 chars
  - `bio`: string, trimmed, 0–500 chars (`""` clears)
  - `phone`: `""` to clear, or `+?` then 7–20 digits/spaces/`-`/`()` 
  - `avatarUrl`: `""` to clear, or valid URL ≤ 2048 chars
  - `clinic`: string, trimmed, 0–120 chars (`""` clears); used as the clinic for slots the operator creates
  - Errors: `400 { error: { code: "VALIDATION_ERROR", message, details: [{ path, message }] } }`, `400 INVALID_JSON` for malformed JSON, `404 USER_NOT_FOUND` if the user row is gone.

### Doctors directory (`src/services/doctors.ts`, `src/routes/doctors.ts`, `src/routes/admin-doctors.ts`)
Collection: `doctors` (one document per doctor account, unique `userId`). Indexes (created at boot via `ensureDoctorIndexes()`): `doctor_userId_uidx` (unique), `doctor_directory_idx` (`verified, suspended, department, fee`), `doctor_location_idx`, `doctor_name_idx`, `doctor_created_idx`.

**Document**
```
{
  _id, userId (ObjectId -> user),
  fullName, department, specialization, qualifications[], bio,
  fee (whole USD, 0-10000), location, experienceYears, languages[], avatarUrl,
  // admin-controlled only:
  verificationStatus: "pending" | "approved" | "rejected",
  verified: boolean,                 // true iff approved
  rejectionReason: string | null,
  badge: "featured" | "top-rated" | "rising-star" | null,
  suspended: boolean, suspensionReason: string | null, suspendedAt: Date | null,
  verifiedAt: Date | null, verifiedBy: ObjectId | null,
  createdAt, updatedAt
}
```
- `department` must be one of: Cardiology, Dermatology, Endocrinology, Gastroenterology, General Medicine, Neurology, Obstetrics & Gynecology, Ophthalmology, Orthopedics, Pediatrics, Psychiatry, Pulmonology (input is matched case-insensitively and stored canonical).
- **`DoctorPublic`** DTO (public endpoints): `id, fullName, department, specialization, qualifications, bio, fee, location, experienceYears, languages, avatarUrl, verified, badge, verifiedAt, createdAt, updatedAt`.
- **`DoctorProfile`** DTO (owner `/me` and admin routes): `DoctorPublic` + `userId, verificationStatus, rejectionReason, suspended, suspensionReason, suspendedAt, verifiedBy`. No credentials/emails are ever returned.

**Profile (signed-in doctor; cookie, bearer token or JWT)**
- `GET /api/doctors/me` → `200 { doctor: DoctorProfile }`, or `404 DOCTOR_PROFILE_NOT_FOUND`.
- `PUT /api/doctors/me` — upsert. Body `.strict()`; admin fields are rejected by validation.
  - Fields: `fullName` (2-80, defaults to account name on create), `department`, `specialization` (2-100), `fee` (int 0-10000, USD), `location` (2-100), `bio` (≤1000), `qualifications` (≤10 strings ≤120), `experienceYears` (int 0-70), `languages` (≤10 strings ≤40), `avatarUrl` (URL or `""`).
  - Create: requires `department`, `specialization`, `fee`, `location` → `201 { doctor, created: true }`; starts `pending`, `verified: false`, `badge: null`, `suspended: false`.
  - Update: any subset → `200 { doctor, created: false }`; only provided keys change. Admin fields are never modified. Editing a `rejected` profile re-submits it (`verificationStatus: "pending"`, `rejectionReason: null`).
- `GET /api/doctors/:id` → `200 { doctor: DoctorPublic }` for a non-suspended doctor; `404 DOCTOR_NOT_FOUND` if missing, invalid id or suspended.

**Public directory — `GET /api/doctors`**
- Always excludes `suspended: true` doctors. Response `{ data: DoctorPublic[], meta: { total, page, limit, totalPages, hasNextPage, hasPreviousPage } }` where `total` is the count for the whole filter (before `.skip()`/`.limit()`).
- Compound filters (all ANDed; blank params are treated as omitted):
  - `department` — canonical name, case-insensitive (unknown → `400 VALIDATION_ERROR`)
  - `minFee`, `maxFee` — integer USD bounds inclusive (`$gte` / `$lte`); `minFee <= maxFee`
  - `location` — case-insensitive substring (`$regex`, escaped)
  - `verified` — `true | false`
  - `q` — case-insensitive escaped regex over `fullName, specialization, department, location, bio, languages, qualifications`
- `sort` — `newest` (default, `createdAt desc`), `fee_asc`, `fee_desc`, `experience_desc`, `name_asc`; `_id asc` tiebreaker for stable pages.
- `page` (≥1, default 1), `limit` (1-50, default 12); `skip = (page - 1) * limit`; queries run in parallel with `countDocuments`.

**Admin moderation — `/api/admin/doctors` (`requireRole("admin")`; `401`/`403` otherwise)**
- `GET /api/admin/doctors` — same filters as public plus `status` (`pending | approved | rejected`) and `suspended` (`true | false`); includes suspended/hidden profiles. Returns `{ data: DoctorProfile[], meta }`.
- `PATCH /api/admin/doctors/:id/verify` (alias `/approve`) — no body. Sets `approved`, `verified: true`, `verifiedAt`, `verifiedBy: admin`, clears `rejectionReason`. Idempotent for already-approved profiles (keeps original `verifiedAt`). → `{ doctor }`.
- `PATCH /api/admin/doctors/:id/reject` — body `{ reason }` (3-300 chars). Sets `rejected`, `verified: false`, `rejectionReason`, `verifiedBy`, clears `verifiedAt` and `badge`. → `{ doctor }`.
- `PATCH /api/admin/doctors/:id/badge` — body `{ badge: "featured" | "top-rated" | "rising-star" | null }` (`null` removes). Requires `verified: true`, else `409 DOCTOR_NOT_VERIFIED`. → `{ doctor }`.
- `PATCH /api/admin/doctors/:id/suspend` — body `{ suspended: boolean, reason? }` (3-300 chars). Suspend sets `suspended: true`, `suspensionReason`, `suspendedAt` (hides from public list/detail; keeps verification); reinstate clears them. → `{ doctor }`.
- Errors: `400 INVALID_ID` (malformed ObjectId), `400 VALIDATION_ERROR`, `404 DOCTOR_NOT_FOUND`, `409 DOCTOR_NOT_VERIFIED`.

### Slots (`src/services/slots.ts`, `src/routes/slots.ts`, `src/routes/slots.schemas.ts`)
Collection: `slots` (one document per consultation window offered by a doctor at their clinic). Indexes (created at boot via `ensureSlotIndexes()`): `slot_doctor_schedule_idx` (`doctorId, date, startTime, endTime`), `slot_datetime_idx` (`date, startTime`), `slot_created_idx` (`createdAt: -1`).

**Document**
```
{
  _id, doctorId (ObjectId -> operator user), doctorName, clinic,
  date: "YYYY-MM-DD" (real calendar date), startTime, endTime: "HH:mm" (24h),
  isBooked: boolean (default false),
  createdAt, updatedAt
}
```
- `SlotPublic` DTO: `id, doctorId, doctorName, clinic, date, startTime, endTime, isBooked, createdAt, updatedAt`.
- Times are zero-padded 24-hour `HH:mm` strings, so ordering is lexicographic and independent of server timezone.
- Intervals are half-open `[startTime, endTime)`: two slots for the same doctor on the same `date` overlap iff `existing.startTime < new.endTime && existing.endTime > new.startTime`. Adjacent slots (`09:00-09:30` and `09:30-10:00`) are allowed; the same range for a different doctor or a different date is allowed.
- **Identity injection**: `doctorId` (`req.user.id`), `doctorName` (`req.user.name`) and `clinic` (`req.user.clinic`) always come from the session. Request bodies are non-strict Zod schemas, so any `doctorId`/`doctorName`/`clinic`/`isBooked` sent by the client is stripped.
- **Clinic requirement**: creating a slot requires a non-empty profile `clinic` (set via `PATCH /api/auth/profile`), else `400 CLINIC_REQUIRED`.
- **Ownership**: operators may `PATCH`/`DELETE` only their own slots (`slot.doctorId` equals the caller's id); admins may manage any slot. Foreign slot → `403 FORBIDDEN` (`"You can only manage your own slots"`).
- **Booked slots** (`isBooked: true`) cannot be modified or deleted → `409 SLOT_BOOKED` (checked after ownership). `isBooked` is driven by appointments: booking sets it `true`, cancelling the appointment sets it back to `false` (slot reusable), completing leaves it `true` (time window consumed).
- **Overlap enforcement**: checked before insert/update via the schedule index. There is no multi-document transaction on this deployment (standalone MongoDB), so a check-then-write race between two concurrent requests is possible; the unique constraint is intentionally not used because the interval rule cannot be expressed as a unique index. The same overlap query is run on update with `_id: { $ne: slotId }` so a slot never conflicts with itself.
- **Error codes**: `400 VALIDATION_ERROR` (bad date/time, `endTime <= startTime`, empty PATCH), `400 INVALID_ID` (malformed slot id or `doctorId`), `400 CLINIC_REQUIRED`, `401 UNAUTHORIZED`, `403 FORBIDDEN`, `404 SLOT_NOT_FOUND`, `409 SLOT_OVERLAP` (message includes the conflicting `startTime-endTime`), `409 SLOT_BOOKED`.

**Endpoints**
- `POST /api/slots` — `requireRole("operator", "admin")`; body `{ date, startTime, endTime }` → `201 { slot: SlotPublic }`. Rejects `endTime <= startTime` and any overlapping existing slot for the same doctor/date with `409 SLOT_OVERLAP`.
- `PATCH /api/slots/:id` — `requireRole("operator", "admin")`; body any subset of `{ date, startTime, endTime }` (at least one) → `200 { slot }`. The merged `(date, startTime, endTime)` is re-validated (`endTime > startTime`) and overlap-checked against the doctor's other slots → `409 SLOT_OVERLAP` on conflict. Spoofed non-scheduling fields are stripped.
- `DELETE /api/slots/:id` — `requireRole("operator", "admin")` → `200 { deleted: true, id }`; booked slots → `409 SLOT_BOOKED`; own/any per ownership rule.
- `GET /api/slots` — public; returns `{ data: SlotPublic[], meta: { total, page, limit, totalPages, hasNextPage, hasPreviousPage } }` where `total` is the count for the whole filter (before `.skip()`/`.limit()`).
  - Filters (all ANDed; blank params treated as omitted):
    - `doctorId` — 24-hex ObjectId; non-hex → `400 VALIDATION_ERROR`
    - `date` — single valid calendar date; mutually exclusive with `fromDate`/`toDate`
    - `fromDate` / `toDate` — inclusive date range (`$gte` / `$lte`); `fromDate <= toDate`
    - `clinic` — case-insensitive substring match (`$regex`, escaped via `escapeRegex`)
    - `isBooked` — `true | false`
  - `sort`: `date_time_asc` (default; `date, startTime, _id`), `date_time_desc` (`date, startTime` desc, `_id` asc), `newest` (`createdAt: -1, _id: 1`).
  - `page` (≥ 1, default 1), `limit` (1–100, default 20); `skip = (page - 1) * limit`; the page query and `countDocuments` run in parallel.

### Appointments (`src/services/appointments.ts`, `src/routes/appointments.ts`, `src/routes/appointments.schemas.ts`)
Collection: `appointments` (one document per booking attempt; cancelled/completed history is kept alongside newer bookings for the same slot). Indexes (created at boot via `ensureAppointmentIndexes()`): `appt_active_slot_uidx` — **unique partial** on `(doctorId, date, slotId)` with `partialFilterExpression: { isActive: true }`; `appt_patient_idx` (`patientId, createdAt: -1`), `appt_doctor_idx` (`doctorId, date, startTime`), `appt_slot_idx` (`slotId`), `appt_status_idx` (`status, date`), `appt_created_idx` (`createdAt: -1`).

**Document**
```
{
  _id, patientId (ObjectId -> user), patientName,
  doctorId (ObjectId -> operator user), doctorName, clinic,
  slotId (ObjectId -> slots), date, startTime, endTime,   // snapshot copied from the slot
  status: "pending" | "confirmed" | "in-progress" | "completed" | "cancelled",
  isActive: boolean,          // true while status is pending, confirmed or in-progress (not exposed)
  reason, notes, prescription,
  completedAt: Date | null, cancelledAt: Date | null,
  createdAt, updatedAt
}
```
- `AppointmentPublic` DTO: `id, patientId, patientName, doctorId, doctorName, clinic, slotId, date, startTime, endTime, status, reason, notes, prescription, completedAt, cancelledAt, createdAt, updatedAt` (`isActive` is never returned).
- New appointments start `status: "pending"`, `isActive: true`, empty `notes`/`prescription`, null `completedAt`/`cancelledAt`.

**Atomic booking & collision rule — `POST /api/appointments`**
- Any authenticated user (`requireAuth`). Body is a non-strict Zod object `{ slotId, reason? }` (`slotId` 24-hex → else `400 VALIDATION_ERROR`; `reason` ≤ 500 chars). Spoofed `patientId`, `patientName`, `doctorId`, `doctorName`, `clinic`, `date`, `startTime`, `endTime`, `status`, `notes`, `prescription`, `isActive`, timestamps are stripped.
- `patientId`/`patientName` are injected from the session; `doctorId`, `doctorName`, `clinic`, `date`, `startTime`, `endTime` are snapshotted from the referenced slot. Unknown slot → `404 SLOT_NOT_FOUND`.
- **Collision key**: `(doctorId, date, slotId)` — at most one appointment in a blocking status (`pending`, `confirmed`, `in-progress`) may exist for that key; another booking returns `409 APPOINTMENT_CONFLICT`.
- **How atomicity is guaranteed without multi-document transactions** (standalone MongoDB):
  1. `slots.findOneAndUpdate({ _id: slotId, isBooked: false }, { $set: { isBooked: true } })` — single-document compare-and-set: exactly one concurrent request can claim a free slot; losers get `409 APPOINTMENT_CONFLICT`.
  2. The appointment is inserted with `isActive: true`, guarded by the unique partial index `appt_active_slot_uidx`. A duplicate-key error (11000) rolls the slot claim back to `isBooked: false` and returns `409 APPOINTMENT_CONFLICT`.
  - Any other insert failure also reverts the slot claim before rethrowing. Cancelling an appointment sets `isActive: false`, removing it from the partial index so the same slot can be booked again.
- Responses: `201 { appointment: AppointmentPublic }`.

**Status transitions — `PATCH /api/appointments/:id/status`**
- Authenticated (`requireAuth`). Body (non-strict) `{ status, notes?, prescription? }`; `status` required and one of the five statuses (else `400 VALIDATION_ERROR`), `notes`/`prescription` trimmed ≤ 2000 chars (empty string clears; spoofed ids/dates/`isActive`/etc. are stripped).
- **Staff** = admin (any appointment) or operator whose id equals `appointment.doctorId` (attending doctor). Allowed transitions:
  - `pending` → `confirmed` | `in-progress` | `cancelled`
  - `confirmed` → `in-progress` | `cancelled`
  - `in-progress` → `completed` | `cancelled`
  - `completed` and `cancelled` are terminal; same-status, reverse, back-to-`pending` or skipping-ahead transitions → `409 INVALID_STATUS_TRANSITION` (message lists allowed next statuses).
- **Patient** = caller whose id equals `appointment.patientId` (when not staff): may only cancel their own `pending` or `confirmed` appointment → `cancelled`; any other target → `403 FORBIDDEN`; cancelling an `in-progress` appointment → `409 INVALID_STATUS_TRANSITION`; sending `notes` or `prescription` → `403 FORBIDDEN`.
- Unrelated users/operators → `403 FORBIDDEN`.
- `notes` and `prescription` are written only by staff, on any status change (only when supplied). Completing sets `completedAt`; cancelling sets `cancelledAt`.
- The update is a conditional `findOneAndUpdate({ _id, status: previousStatus }, ...)`; if the appointment changed concurrently the service re-reads and re-validates (up to 3 attempts), so concurrent opposite transitions end with one `200` and one `409` (`INVALID_STATUS_TRANSITION`, or `APPOINTMENT_CONFLICT` if retries are exhausted).
- Effects on the slot: blocking statuses (`pending`, `confirmed`, `in-progress`) keep `isActive: true` and the slot `isBooked: true`; `cancelled` sets `isActive: false` and releases the slot (`isBooked: false` if true); `completed` sets `isActive: false` but leaves the slot `isBooked: true`.
- Responses: `200 { appointment: AppointmentPublic }`.

**Role-scoped listing — `GET /api/appointments`**
- Authenticated (`requireAuth`). Returns `{ data: AppointmentPublic[], meta: { total, page, limit, totalPages, hasNextPage, hasPreviousPage } }` (`total` is the count before `.skip()`/`.limit()`).
- Scope (always applied first; filters are ANDed with it and can only narrow):
  - `user` (patient): `patientId == req.user.id`
  - `operator`: `doctorId == req.user.id` (appointments where they are the treating doctor)
  - `admin`: all appointments
- Optional filters (blank params treated as omitted):
  - `status` — one of the five statuses
  - `doctorId`, `patientId`, `slotId` — 24-hex ObjectIds (malformed → `400 VALIDATION_ERROR`)
  - `date` — single valid calendar date; mutually exclusive with `fromDate`/`toDate`
  - `fromDate` / `toDate` — inclusive date range (`$gte`/`$lte`); `fromDate <= toDate`
- `sort`: `newest` (default; `createdAt: -1, _id: 1`), `date_time_asc` (`date, startTime, _id`), `date_time_desc` (`date, startTime` desc, `_id` asc).
- `page` (≥ 1, default 1), `limit` (1–100, default 20); `skip = (page - 1) * limit`; page query and `countDocuments` run in parallel.
- Errors: `400 VALIDATION_ERROR` (bad query/body), `400 INVALID_ID` (malformed path id), `401 UNAUTHORIZED`, `403 FORBIDDEN`, `404 APPOINTMENT_NOT_FOUND` / `SLOT_NOT_FOUND`, `409 APPOINTMENT_CONFLICT`, `409 INVALID_STATUS_TRANSITION`.

### Wishlist — `/api/wishlist` (`src/services/wishlist.ts`, `src/routes/wishlist.ts`, `src/routes/wishlist.schemas.ts`)
Collection: `wishlists` (one document per bookmarked doctor per user). Indexes (created at boot via `ensureWishlistIndexes()`): `wishlist_user_doctor_uidx` (unique `userId, doctorId`), `wishlist_user_created_idx` (`userId, createdAt: -1`).

**Document**
```
{
  _id, userId (ObjectId -> user), doctorId (ObjectId -> doctors._id),
  createdAt
}
```
- `WishlistItemPublic` DTO: `{ id, doctorId, createdAt }`.
- Every route requires authentication (`requireAuth`; cookie, bearer token or JWT; `401 UNAUTHORIZED` otherwise). Bookmarks are always scoped to `req.user.id`; no client-supplied user id is accepted. Operators/admins inherit patient capabilities, so any signed-in user can manage their own wishlist.
- **`GET /api/wishlist`** → `200 { data: WishlistItemPublic[], meta: { total } }`, newest bookmark first (`createdAt` desc). Returns only the caller's bookmarks.
- **`POST /api/wishlist`** — body (non-strict, extra keys stripped) `{ doctorId }` where `doctorId` is a 24-character hex id (else `400 VALIDATION_ERROR`). The doctor must exist and not be suspended (`getPublicDoctorById`), else `404 DOCTOR_NOT_FOUND`. Idempotent: an upsert `$setOnInsert` on `{ userId, doctorId }`; newly created → `201 { wishlistItem: WishlistItemPublic, created: true }`, already bookmarked → `200 { wishlistItem, created: false }` (no duplicate). Concurrent upserts racing on the unique index resolve to the existing bookmark.
- **`DELETE /api/wishlist/:doctorId`** → removes the caller's bookmark → `200 { deleted: true, doctorId }`. Invalid id → `400 INVALID_ID`; not bookmarked for this caller → `404 WISHLIST_ITEM_NOT_FOUND` (another user's bookmark can never be removed). Works even if the doctor profile was later suspended or deleted.
- **`DELETE /api/wishlist`** — collection-level alias accepting `{ doctorId }` in the JSON body or `?doctorId=...` query string (same behavior/errors as the path-param route; malformed id in body/query → `400 VALIDATION_ERROR`).
- Errors: `400 VALIDATION_ERROR`, `400 INVALID_ID`, `401 UNAUTHORIZED`, `404 DOCTOR_NOT_FOUND`, `404 WISHLIST_ITEM_NOT_FOUND`, `409 WISHLIST_CONFLICT` (rare upsert retry failure).

### Payments — Stripe Checkout + webhook (`src/services/payments.ts`, `src/routes/payments.ts`, `src/routes/payments.schemas.ts`)

Collections (indexes created at boot via `ensurePaymentIndexes()`):
- `payments` — one document per Checkout Session attempt. Indexes: `pay_bookingRef_uidx` (unique `bookingRef`), `pay_pending_appointment_uidx` (unique partial on `appointmentId` where `status: "pending"` — at most one open checkout per appointment), `pay_session_uidx` (unique partial on `stripeSessionId` where string), `pay_patient_idx`, `pay_doctor_idx`, `pay_status_idx`, `pay_created_idx`.
- `payment_audits` — append-only audit trail. Indexes: `payaudit_payment_idx`, `payaudit_booking_idx`, `payaudit_patient_idx`, `payaudit_doctor_idx`, `payaudit_action_idx`, `payaudit_event_idx`, `payaudit_created_idx`.
- `stripe_webhook_events` — processed Stripe event ids (`_id: event.id`, TTL 30 days) for idempotency.

**Payment document**
```
{
  _id, appointmentId, patientId, patientName,
  doctorId, doctorName, clinic, date, startTime, endTime,   // snapshot from the appointment
  amount (cents, from doctor.fee * 100), currency: "usd",
  status: "pending" | "paid" | "failed" | "cancelled" | "expired",
  bookingRef: "CS-XXXXXXXXXX" (10 uppercase hex, unique),
  description,
  stripeSessionId, stripePaymentIntentId, checkoutUrl, checkoutExpiresAt,
  txId (Stripe PaymentIntent id, set when paid),
  paidAt, failedAt, cancelledAt, expiredAt,
  createdAt, updatedAt
}
```
- `PaymentPublic` DTO: `id, appointmentId, patientId, patientName, doctorId, doctorName, clinic, date, startTime, endTime, amount, currency, status, bookingRef, description, sessionId, checkoutUrl, checkoutExpiresAt, txId, paidAt, failedAt, cancelledAt, expiredAt, createdAt, updatedAt`.
- `PaymentAuditPublic` DTO: `id, paymentId, bookingRef, appointmentId, patientId, doctorId, action, status, actorType ("user" | "stripe" | "system"), actorId, stripeEventId, eventType, txId, message, metadata, createdAt`.
- Audit actions: `checkout.created`, `checkout.reused`, `checkout.failed`, `payment.paid`, `payment.failed`, `payment.cancelled`, `payment.expired`, `webhook.received`.
- Status rules: Stripe is authoritative — a `paid` payment is never downgraded; client `fail`/`cancel` still yields to a later verified webhook/status sync. `paid` sets `paidAt` (Stripe event timestamp for webhooks), `txId` / `stripePaymentIntentId` (PaymentIntent id), and keeps `bookingRef`. `failed` / `cancelled` / `expired` set their timestamps. Every transition appends an audit entry with `bookingRef`, `txId`, `status`, `stripeEventId`/`eventType` and timestamp.
- **Identity/amount**: checkout accepts only `appointmentId`; amount and currency come from the doctors collection (`fee` USD whole units → cents), and patient/doctor/slot details are snapshotted from the appointment. Non-strict body strips spoofed fields.

**Endpoints**
- `POST /api/payments/checkout` — `requireAuth`. Body `{ appointmentId }`. Only the appointment's patient (or an admin) may pay; appointment must be `pending` or `confirmed` (else `409 APPOINTMENT_NOT_PAYABLE`); already paid → `409 ALREADY_PAID`; doctor fee < $0.50 or missing → `400 FEE_NOT_CONFIGURED`; missing keys → `503 STRIPE_NOT_CONFIGURED`. Creates a Stripe Checkout Session (`mode: "payment"`, card/dynamic payment methods, 60-minute expiry, `client_reference_id` + `metadata` = `bookingRef`/`paymentId`/`appointmentId`/patient/doctor, `STRIPE_SUCCESS_URL`/`STRIPE_CANCEL_URL` redirects) and stores the session id, URL and expiry. An unexpired open session for the same appointment is reused (`200`, `reused: true`); an expired pending attempt is marked `expired` and a new payment is created (`201`, `reused: false`). Response: `{ payment, checkoutUrl, sessionId, reused }`. Stripe API failures → `502 STRIPE_ERROR` and the attempt is marked `failed`.
- `POST /api/payments/webhook` — no auth; raw JSON body (`express.raw`) with `Stripe-Signature` verified with `STRIPE_WEBHOOK_SECRET` against the raw bytes. Missing/invalid signature → `400 INVALID_SIGNATURE`; missing raw body → `400 INVALID_PAYLOAD`; missing secret → `503 STRIPE_WEBHOOK_NOT_CONFIGURED`. Event ids are claimed in `stripe_webhook_events` before handling (duplicate delivery → `200 { received: true, duplicate: true, ... }`); a failed handler releases the claim so Stripe's retry is processed. Handled events: `checkout.session.completed` / `checkout.session.async_payment_succeeded` (only when `payment_status === "paid"` → mark `paid`, save `txId`, `bookingRef` in audit, timestamp = event `created`), `checkout.session.async_payment_failed` → `failed`, `checkout.session.expired` → `expired`, `payment_intent.succeeded` → mark `paid` with `txId = payment_intent.id`, `payment_intent.payment_failed` → audit only (Checkout stays open for retry). Unknown types are acknowledged and ignored. Response: `{ received, duplicate, handled, bookingRef, status }`.
- **Status sync after the Stripe redirect** (`requireAuth`; payment visible to its patient, attending doctor, or admin):
  - `GET /api/payments/success?session_id=…` or `?bookingRef=…` — reconciles with Stripe (`checkout.sessions.retrieve`) and returns `{ payment, paid }`. Never trusts the client: marks `paid` only when Stripe reports `payment_status === "paid"`, marks `expired` when the session expired.
  - `GET|POST /api/payments/fail` — accepts `bookingRef` / `session_id` (query for GET, JSON body for POST). Re-checks Stripe first (a paid session stays `paid`); otherwise expires the Stripe Checkout Session and marks the payment `failed` (if still `pending`). Returns `{ payment, paid, status }`.
  - `GET|POST /api/payments/cancel` — same as `/fail` but marks the payment `cancelled` (sets `cancelledAt`).
  - `GET /api/payments/status/:bookingRef` — sync from Stripe and return `{ payment }`.
  - `POST /api/payments/status/:bookingRef` — body `{ outcome: "success" | "fail" | "cancel" }`; single entry point for the redirect page (same rules as above).
- **Audit list** — `GET /api/payments/audit` (`requireAuth`), newest first by default. Role scope: `user` sees their own payments' entries, `operator` sees entries where they are patient or doctor, `admin` sees all. Query filters: `paymentId`, `appointmentId`, `bookingRef`, `action`, `status`, `fromDate` / `toDate` (UTC calendar days on `createdAt`), `sort` (`newest` default, `oldest`), `page` (≥1, default 1), `limit` (1–100, default 20). Response: `{ data: PaymentAuditPublic[], meta }`. `GET /api/payments/:bookingRef/audit` returns the same envelope scoped to one payment (authorized via the payment).
- **Listing / detail** — `GET /api/payments` (`requireAuth`, role-scoped like the audit list; filters `status`, `appointmentId`, `patientId`, `doctorId`, `bookingRef`, `date`/`fromDate`/`toDate`, `sort`, `page`, `limit`) → `{ data: PaymentPublic[], meta }`; `GET /api/payments/:bookingRef` → `{ payment }`.
- Errors: `400 VALIDATION_ERROR`, `400 INVALID_ID`, `400 INVALID_BOOKING_REF`, `400 INVALID_SIGNATURE`, `400 INVALID_PAYLOAD`, `400 FEE_NOT_CONFIGURED`, `401 UNAUTHORIZED`, `403 FORBIDDEN`, `404 APPOINTMENT_NOT_FOUND` / `DOCTOR_NOT_FOUND` / `PAYMENT_NOT_FOUND`, `409 APPOINTMENT_NOT_PAYABLE` / `ALREADY_PAID` / `CHECKOUT_IN_PROGRESS`, `502 STRIPE_ERROR`, `503 STRIPE_NOT_CONFIGURED` / `STRIPE_WEBHOOK_NOT_CONFIGURED`.

### AI triage — `POST /api/ai/triage` (`src/services/triage.ts`, `src/routes/ai.ts`, `src/routes/ai.schemas.ts`)
- Authenticated (`requireAuth`; any role). Uses the official Google Gen AI SDK (`@google/genai`) with `GEMINI_API_KEY` / `GEMINI_MODEL`; missing key → `503 GEMINI_NOT_CONFIGURED`.
- Body (non-strict, extra keys stripped):
  - `symptoms`: string, trimmed, 3–2000 chars (required)
  - `history`: string, trimmed, ≤ 2000 chars (optional; may be `""`)
- Gemini is called via `ai.models.generateContent` with a system instruction that forbids diagnosis/prescribing and a JSON `responseSchema` forcing `{ summary, recommendedDepartment, urgency, redFlags[], nextSteps[] }`. User-supplied text is delimited and treated as untrusted intake data; output is validated/normalized server-side (unknown department → `General Medicine`, unknown urgency → `routine`, lists deduped/capped, emergency results always lead `nextSteps` with the emergency-services action). Upstream failure or invalid JSON → `502 GEMINI_ERROR` (details logged server-side only).
- `recommendedDepartment` is always one of the 12 canonical `DEPARTMENTS`. Matching doctors come from the `doctors` collection: non-suspended, verified doctors in that department sorted by `experience_desc` (max 5); if no verified doctor exists in the department, non-suspended doctors in that department are returned instead (`meta.verifiedOnly: false`). Doctors use the `DoctorPublic` DTO.
- Response `200`:
```json
{
  "triage": {
    "summary": "Chest discomfort with exertion; prompt evaluation is advised.",
    "recommendedDepartment": "Cardiology",
    "urgency": "urgent",
    "redFlags": ["Chest pain on exertion"],
    "nextSteps": ["Book an appointment with a Cardiology doctor.", "Seek urgent care if symptoms worsen."]
  },
  "doctors": [ /* DoctorPublic[] */ ],
  "disclaimer": "This triage summary is generated by AI for informational purposes only and is not a medical diagnosis, treatment plan, or substitute for professional medical advice. Always consult a qualified healthcare provider about your symptoms. If you think you are experiencing a medical emergency, call your local emergency services or go to the nearest emergency department immediately.",
  "meta": { "model": "gemini-2.0-flash", "doctorCount": 3, "verifiedOnly": true, "generatedAt": "2026-12-20T10:00:00.000Z" }
}
```
- `urgency`: `emergency | urgent | routine | self-care`.
- The `disclaimer` is a fixed server-side string and is always included in every successful response.
- Errors: `400 VALIDATION_ERROR`, `401 UNAUTHORIZED`, `502 GEMINI_ERROR`, `503 GEMINI_NOT_CONFIGURED`.

### Analytics — `GET /api/analytics/operator` (`src/services/analytics.ts`, `src/routes/analytics.ts`)
- `requireRole("operator", "admin")` (`401 UNAUTHORIZED` when unauthenticated, `403 FORBIDDEN` for `user`). Metrics are always scoped to the caller's own user id (`doctorId = req.user.id`); no operator id is accepted from the request.
- Computed with three MongoDB aggregation pipelines that each use `$match` → `$group` → `$project` (run in parallel):
  - **Appointments** (`appointments`, `$match: { doctorId }`): `totalAppointments`, `completedCount` (`status === "completed"`), `monthlyAppointments` (scheduled `date` starts with the current UTC `YYYY-MM`), and any numeric `rating` in `[1, 5]` embedded on appointments.
  - **Payments** (`payments`, `$match: { doctorId, status: "paid" }`): sum of `amount` (cents) → `totalRevenue` in USD major units (rounded to 2 decimals), plus `paidCount`.
  - **Reviews** (`reviews` collection, `$match: { doctorId, rating: { $gte: 1, $lte: 5 } }`): `$avg` → `avgRating` (rounded to 2 decimals) + `ratingCount`. The `reviews` collection (`{ doctorId: ObjectId, rating: number }`) is not managed by another feature yet; if it has no ratings, the pipeline result for numeric `rating` fields embedded on the operator's appointments is used instead. If neither has ratings, `avgRating` is `null` and `ratingCount` is `0`.
- Response `200`:
```json
{
  "totalRevenue": 1240.5,
  "monthlyAppointments": 8,
  "avgRating": 4.75,
  "completedCount": 23,
  "totalAppointments": 41,
  "paidCount": 19,
  "ratingCount": 12,
  "currency": "usd",
  "month": "2026-12"
}
```
- Empty data returns zeros (`avgRating: null`) rather than an error. Errors: `401 UNAUTHORIZED`, `403 FORBIDDEN`.

### Admin analytics — `GET /api/analytics/admin` (`src/services/analytics.ts`, `src/routes/analytics.ts`)
- `requireRole("admin")`: unauthenticated → `401 UNAUTHORIZED`, `user`/`operator` → `403 FORBIDDEN`.
- Platform-wide metrics via MongoDB aggregation pipelines (`$match` → `$group` → `$project`, run in parallel):
  - **Revenue** (`payments`): all-time `revenue` = sum of `amount` (cents) over `status: "paid"` converted to USD (rounded to 2 decimals) + `paidCount`; `revenueThisMonth` = same sum restricted to paid payments whose `paidAt` falls in the current UTC month.
  - **Users** (Better Auth `user` collection): `users` = total accounts; `usersByRole` = counts per role (`user`, `operator`, `admin`); missing or unknown stored roles are counted as `user`.
  - **Appointments** (`appointments`): `activeBookings` = status `pending | confirmed | in-progress`; `totalAppointments`; `completedAppointments` = status `completed`.
  - **Top specialties** (`appointments` joined to `doctors` via `appointments.doctorId → doctors.userId`): grouped by doctor `department` (missing doctor profile → `Unassigned`), returning the top 5 departments sorted by appointment count desc (ties: completed desc, department asc). Each item is `{ department, appointments, completed }`.
- Response `200`:
```json
{
  "revenue": 4820.75,
  "revenueThisMonth": 640.5,
  "paidCount": 41,
  "users": 128,
  "usersByRole": { "user": 116, "operator": 10, "admin": 2 },
  "activeBookings": 9,
  "totalAppointments": 164,
  "completedAppointments": 121,
  "topSpecialties": [
    { "department": "Cardiology", "appointments": 34, "completed": 27 },
    { "department": "General Medicine", "appointments": 29, "completed": 22 }
  ],
  "currency": "usd",
  "month": "2026-12"
}
```
- Empty data returns zeros and `topSpecialties: []`. Errors: `401 UNAUTHORIZED`, `403 FORBIDDEN`.

### Admin transactions — `GET /api/admin/transactions` (`src/routes/admin-transactions.ts`)
- `requireRole("admin")`: unauthenticated → `401 UNAUTHORIZED`, `user`/`operator` → `403 FORBIDDEN`.
- Lists all payments/transactions across the platform (no patient/doctor scoping), newest first by default. Query filters are the same as `GET /api/payments` (validated by `paymentListQuerySchema`): `status` (`pending | paid | failed | cancelled | expired`), `appointmentId`, `patientId`, `doctorId`, `bookingRef`, `date` or `fromDate`/`toDate` (UTC calendar days, not both), `sort` (`newest` default, `oldest`), `page` (≥1, default 1), `limit` (1–100, default 20).
- Response `200`: `{ data: PaymentPublic[], meta }`; `meta` = `{ total, page, limit, totalPages, hasNextPage, hasPreviousPage }`. `PaymentPublic.amount` is in cents (same DTO as `GET /api/payments`).
- Errors: `400 VALIDATION_ERROR`, `401 UNAUTHORIZED`, `403 FORBIDDEN`.

### Admin user role management — `PATCH /api/admin/users/:id/role` (`src/routes/admin-users.ts`, `src/routes/admin-users.schemas.ts`, `src/lib/users.ts`)
- `requireRole("admin")`: unauthenticated → `401 UNAUTHORIZED`, `user`/`operator` → `403 FORBIDDEN`.
- Body (strict; extra keys rejected): `{ role: "user" | "operator" | "admin" }`.
- `:id` must be a 24-character hex ObjectId (`400 INVALID_ID` otherwise); unknown user → `404 USER_NOT_FOUND`.
- Admins cannot change their own role → `409 CANNOT_MODIFY_OWN_ROLE` (prevents self-demotion lockout).
- Updates the user's `role` and `updatedAt` in MongoDB (`user` collection) and returns `200 { user: PublicUser }`. The new role takes effect immediately on subsequent requests (JWT auth reloads the user from MongoDB).
- Errors: `400 VALIDATION_ERROR`, `400 INVALID_ID`, `401 UNAUTHORIZED`, `403 FORBIDDEN`, `404 USER_NOT_FOUND`, `409 CANNOT_MODIFY_OWN_ROLE`.

### Roles & access control
- `role` is a Better Auth user `additionalFields` entry: `type: "string"`, `defaultValue: "user"`, `input: false` (clients cannot set or escalate it at sign-up), `required: false`. Same for profile fields `bio`, `phone`, `avatarUrl`, `clinic` (default `""`, editable only via `PATCH /api/auth/profile`).
- Valid values: `user | operator | admin` (`src/lib/roles.ts`). Unknown stored values are treated as `user`.
- Every new email/password or Google user gets `role: "user"`.
- Admin promotes users to `operator` / `admin` server-side via `PATCH /api/admin/users/:id/role` (no admin plugin; role is a plain user field).

| Role | Capabilities |
| --- | --- |
| `user` (patient) | Book/cancel own appointments, view own records, manage wishlist, use AI triage |
| `operator` | Everything a user can + manage doctors, slots, appointments, view `/api/analytics/operator` |
| `admin` | Everything an operator can + user role management, payments oversight, `/api/analytics/admin` |

### Auth middleware (`src/middleware/auth.ts`)
- `getSession(req)` → `auth.api.getSession({ headers: fromNodeHeaders(req.headers) })` (session cookie or `Authorization: Bearer <set-auth-token>`), returns `{ user, session } | null`.
- `resolveAuth(req)` → `{ user: PublicUser, session?, method: "session" | "jwt" } | null`:
  - `Authorization: Bearer <a.b.c>` → verified with `auth.api.verifyJWT({ body: { token } })`; the user (role, profile, existence) is then loaded from MongoDB by `sub`, so role changes and deletions apply immediately even while a JWT is still unexpired. Invalid/expired/forged tokens → `null`.
  - otherwise → Better Auth session (cookie or opaque bearer token).
- `requireAuth` — any signed-in role; populates `req.user`, `req.session` (absent for JWT) and `req.authMethod`; `401 { error: { code: "UNAUTHORIZED", message: "Authentication required" } }`.
- `requireRole("admin")`, `requireRole("operator", "admin")` — same as `requireAuth` plus role check; insufficient role → `403 { error: { code: "FORBIDDEN", message: "You do not have permission to perform this action" } }`.
- `req.user` is the normalized `PublicUser`; `AuthSession` / `AuthUser` types are exported from `src/lib/auth.ts`.

### Admin seed (`src/db/seed-admin.ts`)
- Runs automatically on server boot after the DB connects (non-fatal if DB is down) and standalone via `npm run seed:admin`.
- Idempotent:
  - missing user → inserted with `role: "admin"`, `emailVerified: true`;
  - existing user with non-admin role → promoted to `admin`;
  - missing `credential` account → created with the Better Auth scrypt hash of `ADMIN_PASSWORD`; an existing password hash is never overwritten.
- Writes the same shape as Better Auth's MongoDB adapter (`ObjectId` `_id`, `account.userId` as `ObjectId`, `accountId` = user id hex, `providerId: "credential"`).
- The seeded password `12345678` is fixed by the spec and intentionally bypasses the password policy; the policy applies to user-chosen passwords.

### Demo seed (`src/scripts/seed.ts`, `npm run seed`)
- Idempotent full demo dataset via `seedAll()`; deterministic ObjectIds derived from a fixed namespace and `$setOnInsert` upserts, so re-running never duplicates or overwrites existing demo records. Ensures all collection indexes before writing.
- Accounts: admin (`ADMIN_EMAIL`/`ADMIN_PASSWORD`, seeded with `seedAdmin`), 2 operators (`operator1@gmail.com` / `operator2@gmail.com`, password `Operator123`) linked to verified doctor profiles, 1 patient (`patient1@gmail.com`, password `Patient123`).
- Doctor profiles: 6 verified/approved profiles across 6 specialties (`Cardiology`, `Dermatology`, `General Medicine`, `Neurology`, `Orthopedics`, `Pediatrics`). The first two belong to the operator accounts; the other four are directory profiles keyed by deterministic user ids.
- Slots: 36 upcoming available slots (6 doctors × next 3 UTC days × 09:00 and 14:00) plus booked slots for the sample appointments.
- Sample transactions/appointments: 6 appointments/payments — 4 paid & completed (2 with `paidAt` in the current UTC month, 2 in the previous month), 1 failed/pending active appointment, 1 pending/confirmed active appointment — with matching `payment_audits` entries; plus 2 patient wishlist bookmarks.
- `seedAll()` is exported for reuse/tests; the CLI `main()` only runs when the file is executed directly.

### Deployment (Vercel)
- `vercel.json` uses `@vercel/node` to build `src/app.ts` and rewrites `/(.*)` to it, so the Express app runs as a single serverless function.
- `src/index.ts` (local bootstrap: DB connect, admin seed, index creation, listen) is not used by the serverless entry; run `npm run seed` against the production database to create data and indexes.
- Set environment variables in the Vercel project; point `SERVER_URL`/`BETTER_AUTH_URL` to the live API URL and `CLIENT_URL` to the client URL.
- `README.md` documents overview, live URL, test credentials, env vars, API notes and deploy steps.

### API conventions
- JSON only. Body limit `1mb`. `x-powered-by` disabled; `trust proxy` enabled (Vercel).
- Success responses return the resource or `{ data, meta }` (auth routes return `{ user }`); errors always return `{ error: { code, message, details? } }` (Better Auth routes return Better Auth's own `{ code, message }` shape).
- `400` validation → `{ error: { code: "VALIDATION_ERROR", message, details } }`; malformed JSON → `INVALID_JSON`; payload > 1 MB → `413 PAYLOAD_TOO_LARGE`.
- `401 UNAUTHORIZED`, `403 FORBIDDEN`, `404` → `{ error: { code: "NOT_FOUND", message: "Route not found" } }`, `409` conflict (`DOCTOR_NOT_VERIFIED`, `SLOT_OVERLAP`, `SLOT_BOOKED`, `APPOINTMENT_CONFLICT`, `INVALID_STATUS_TRANSITION`).
- Service/route errors use `HttpError(status, code, message, details?)` (`src/lib/http-error.ts`) and are rendered by the app error handler.
- `500` → generic message in production; stack logged server-side only.
- `/api/payments/webhook` is excluded from `express.json()` so it can verify Stripe signatures against the raw body.
- `/api/auth/me` and `/api/auth/profile` are registered before Better Auth's `/api/auth/*` catch-all; the profile route uses a route-level JSON parser.
- All non-public, non-auth routes use `requireAuth` / `requireRole` from `src/middleware/auth.ts`.

### Build & run
- `npm run dev` — tsx watch on `src/index.ts`
- `npm run build` — `tsc` → `dist/`
- `npm start` — `node dist/index.js`
- `npm run seed:admin` — seed/promote the admin account without starting the server
- `npm run seed` — seed the full demo dataset without starting the server
- `npm run typecheck` — `tsc --noEmit`
- ESM (`"type": "module"`, NodeNext): relative imports require `.js` extensions.
