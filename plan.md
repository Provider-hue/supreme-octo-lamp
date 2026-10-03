# Equalsunisexsalon Backend — Master Build Plan

Target: Node.js/Express backend for a unisex salon, with customer DB, admin panel, WhatsApp messaging (manual + automatic), and service reviews.

This document is written for an autonomous coding agent. Follow phases in order — each phase has a Definition of Done (DoD) that must be met before moving to the next. Do not skip ahead.

---

## 1. Locked Decisions (do not re-litigate these)

| Area | Decision | Why |
|---|---|---|
| Language/runtime | Node.js + Express | Client requirement |
| Database | PostgreSQL | Relational, filter-heavy queries (DOB month, joins for reviews/messages) |
| ORM | Prisma | Type-safe schema, easy migrations |
| WhatsApp provider | Meta WhatsApp Cloud API, **direct** (no Twilio/BSP) | Cheapest at this volume — Meta's own fee only, no per-message markup. Setup cost is one HTTP call, no SDK needed. |
| Hosting | Vercel (serverless) | Client's stated preference |
| Scheduled jobs | Vercel Cron Jobs hitting `/api/jobs/daily` | In-process `node-cron` does not survive serverless cold starts — must use platform cron |
| DB host | Neon or Vercel Postgres | Serverless-friendly connection pooling |
| Admin accounts | Single admin, env-var credentials + JWT | No multi-user requirement; skip an `Admin` table entirely |
| Visit tracking | Manual "Log Visit" button in admin panel | No booking system in scope; this is the cheapest way to know "last visit" |
| WhatsApp send flow | Manual/filtered: admin picks users + template, clicks send. Automatic: birthday + 30-day-no-visit, cron-triggered, zero human involvement | Confirmed with client |

**Known external constraint:** WhatsApp requires pre-approved message templates for business-initiated messages (can't send free text outside a 24h customer-reply window). Template creation/approval happens in Meta Business Manager — it is **not code**, but it blocks end-to-end testing of Phase 7/8. Start template submission early, in parallel with Phase 0–2.

---

## 2. Environment Variables

```
DATABASE_URL=              # Postgres connection string (pooled, for serverless)
DIRECT_URL=                # Postgres direct connection (for Prisma migrations)
JWT_SECRET=                # random 32+ char string
ADMIN_USERNAME=            # name only — the password lives in Supabase (AppSetting.adminAuth)
# ADMIN_PASSWORD_HASH=     # transitional bootstrap hash; delete once AppSetting.adminAuth exists
WHATSAPP_PHONE_NUMBER_ID=  # from Meta App dashboard
WHATSAPP_ACCESS_TOKEN=     # permanent token (System User token, not temp)
WHATSAPP_BUSINESS_ACCOUNT_ID=
CRON_SECRET=                # shared secret; Vercel Cron sends this in a header, route rejects calls without it
```

---

## 3. Data Model (Prisma schema)

```prisma
model User {
  id               String    @id @default(cuid())
  name             String
  wpNo             String    @unique
  dob              DateTime
  lastVisitAt      DateTime?
  lastBirthdayYear Int?
  reengagementSent Boolean   @default(false)
  createdAt        DateTime  @default(now())

  visits      Visit[]
  reviews     Review[]
  messageLogs MessageLog[]
}

model Service {
  id          String   @id @default(cuid())
  name        String
  description String?
  active      Boolean  @default(true)
  createdAt   DateTime @default(now())

  reviews Review[]
}

model Review {
  id        String   @id @default(cuid())
  userId    String
  serviceId String
  rating    Int      // 1-5, validate in app layer
  comment   String?
  createdAt DateTime @default(now())

  user    User    @relation(fields: [userId], references: [id])
  service Service @relation(fields: [serviceId], references: [id])
}

model Visit {
  id        String   @id @default(cuid())
  userId    String
  visitedAt DateTime @default(now())

  user User @relation(fields: [userId], references: [id])
}

enum MessageTrigger {
  MANUAL
  BIRTHDAY_AUTO
  REENGAGEMENT_AUTO
}

enum MessageStatus {
  SENT
  FAILED
}

model MessageLog {
  id                String         @id @default(cuid())
  userId            String
  templateName      String
  triggerType       MessageTrigger
  status            MessageStatus
  providerMessageId String?
  errorMessage      String?
  sentAt            DateTime       @default(now())

  user User @relation(fields: [userId], references: [id])
}
```

---

## 4. Full API Surface

```
# Auth
POST   /api/admin/login                 { username, password } -> { token }

# Users
POST   /api/users                       create
GET    /api/users                       ?search=&dobMonth=&dobDay=&inactiveDays=
GET    /api/users/:id
PATCH  /api/users/:id
DELETE /api/users/:id

# Services
GET    /api/services
POST   /api/services                    admin
PATCH  /api/services/:id                admin

# Reviews
POST   /api/reviews                     { userId, serviceId, rating, comment }  — public
GET    /api/reviews                     ?serviceId=

# Visits
POST   /api/visits                      { userId }  — admin, "Log Visit" button

# WhatsApp — manual
POST   /api/admin/send-wp-message       { userIds: [], templateName, params }  — admin
GET    /api/admin/message-logs          ?trigger=&status=

# Scheduled job (called by Vercel Cron, not by humans)
POST   /api/jobs/daily                  header: x-cron-secret — runs birthday + re-engagement checks
```

All `/api/admin/*` and `/api/users` (write), `/api/services` (write), `/api/visits` routes require the JWT auth middleware. `/api/reviews` (POST) and `/api/services` (GET) are public.

---

## 5. Folder Structure

```
/prisma
  schema.prisma
/src
  /routes
    auth.routes.js
    users.routes.js
    services.routes.js
    reviews.routes.js
    visits.routes.js
    admin-messages.routes.js
    jobs.routes.js
  /controllers
    auth.controller.js
    users.controller.js
    services.controller.js
    reviews.controller.js
    visits.controller.js
    messages.controller.js
    jobs.controller.js
  /middleware
    auth.middleware.js       # JWT check
    cronSecret.middleware.js # x-cron-secret check
    errorHandler.js
  /services
    whatsapp.service.js       # thin wrapper around Meta Cloud API HTTP call
    scheduler.service.js      # birthday + re-engagement query + send logic (shared by manual test + cron)
  /lib
    prisma.js                 # singleton Prisma client (important for serverless — avoid connection exhaustion)
  app.js                      # Express app, mounts all routes
/api
  index.js                    # Vercel entry point, wraps app.js as serverless handler
vercel.json                    # cron config + rewrites
.env.example
package.json
```

---

## 6. Build Phases

### Phase 0 — Bootstrap
- [ ] `npm init`, install: `express`, `@prisma/client`, `prisma` (dev), `bcrypt`, `jsonwebtoken`, `axios`, `dotenv`, `cors`, `zod` (input validation)
- [ ] Set up `.env.example` with all vars from Section 2
- [ ] Basic `app.js` with health check route `GET /api/health`
- [ ] `vercel.json` with rewrite `{ "source": "/api/(.*)", "destination": "/api/index" }`
- **DoD:** `vercel dev` (or local Express) serves `/api/health` returning 200.

### Phase 1 — Database & Prisma
- [ ] Provision Neon/Vercel Postgres, get pooled + direct connection strings
- [ ] Write `schema.prisma` (Section 3)
- [ ] Run initial migration
- [ ] Create Prisma client singleton in `src/lib/prisma.js` (critical: reuse client across invocations to avoid exhausting serverless connection limits)
- **DoD:** `prisma studio` shows all 5 tables/enums correctly.

### Phase 2 — Admin Auth
- [ ] `POST /api/admin/login`: compare username/password against env vars (bcrypt.compare), issue JWT (short expiry, e.g. 24h)
- [ ] `auth.middleware.js`: verify JWT from `Authorization: Bearer` header, reject if missing/invalid
- **DoD:** Login with correct creds returns a token; protected route rejects requests without it and accepts with it.

### Phase 3 — User Management
- [ ] `POST /api/users` — validate name, wpNo (E.164-ish format), dob
- [ ] `GET /api/users` — support `search` (name/wpNo), `dobMonth`, `dobDay`, `inactiveDays` (computed from `lastVisitAt`) filters
- [ ] `GET/PATCH/DELETE /api/users/:id`
- **DoD:** Can create a user and filter for "birthdays this month" and "no visit in 30+ days" via query params.

### Phase 4 — Services & Reviews
- [ ] `GET/POST/PATCH /api/services`
- [ ] `POST /api/reviews` — validate rating 1–5, userId + serviceId exist
- [ ] `GET /api/reviews?serviceId=`
- **DoD:** Can create a service, submit a review against it, and fetch reviews filtered by service.

### Phase 5 — Visit Logging
- [ ] `POST /api/visits` — creates `Visit` row, updates `User.lastVisitAt = now()`, resets `User.reengagementSent = false`
- **DoD:** Logging a visit updates the user's `lastVisitAt` and clears the re-engagement flag.

### Phase 6 — WhatsApp Service Layer
- [ ] Register app in Meta for Developers, get `WHATSAPP_PHONE_NUMBER_ID` + permanent access token (System User token)
- [ ] `whatsapp.service.js`: single function `sendTemplateMessage(toNumber, templateName, params)` — POST to `https://graph.facebook.com/v20.0/{WHATSAPP_PHONE_NUMBER_ID}/messages`
- [ ] Wrap every send in try/catch, always write a `MessageLog` row (status SENT or FAILED + error message)
- **DoD:** Can send one real template message to a test number and see it logged correctly on both success and induced failure (e.g. bad number).

### Phase 7 — Manual/Filtered Messaging (Admin)
- [ ] `POST /api/admin/send-wp-message` — accepts `userIds[]`, `templateName`, `params`; loops and calls `whatsapp.service.js`, tags each log `MANUAL`
- [ ] `GET /api/admin/message-logs` — filterable by trigger/status, for admin visibility
- **DoD:** Admin can filter users (e.g. via `GET /api/users?dobMonth=`) then send a message to that filtered set in one call, and see the log.

### Phase 8 — Automatic Messaging (Cron)
- [ ] `scheduler.service.js`:
  - `runBirthdayCheck()` — find users where `dob` month+day = today AND (`lastBirthdayYear` null or ≠ current year) → send → update `lastBirthdayYear`
  - `runReengagementCheck()` — find users where `lastVisitAt <= now - 30 days` AND `reengagementSent = false` → send → set `reengagementSent = true`
- [ ] `POST /api/jobs/daily` — protected by `cronSecret.middleware.js`, calls both functions, returns summary counts
- [ ] `vercel.json` — add `crons` array: `{ "path": "/api/jobs/daily", "schedule": "0 9 * * *" }` (9am daily; adjust timezone expectations — Vercel cron runs in UTC)
- **DoD:** Manually POST to `/api/jobs/daily` with correct secret and confirm it sends to a seeded test user with today's DOB and another with `lastVisitAt` 31 days ago, and skips users already flagged.

### Phase 9 — Hardening
- [ ] Input validation (zod schemas) on every POST/PATCH body
- [ ] Rate limiting on `/api/admin/login` (prevent brute force)
- [ ] Centralized error handler middleware, no stack traces leaked in responses
- [ ] CORS configured for the actual frontend origin only
- **DoD:** Invalid payloads return 400 with clear messages; 5 failed logins in a row get throttled.

### Phase 10 — Deployment
- [ ] Set all env vars in Vercel dashboard (Production + Preview)
- [ ] Deploy, confirm `vercel.json` cron is registered (visible in Vercel dashboard → Cron Jobs tab)
- [ ] Run one end-to-end smoke test in production: create user → log visit → submit review → admin login → manual send → check log
- [ ] Verify WhatsApp templates used in code exactly match the **approved** template names/params in Meta Business Manager (mismatches fail silently as API errors)
- **DoD:** Full smoke test passes in production; cron job visibly ran at scheduled time (check Vercel logs next day).

---

## 7. Parallel Track (non-code, do not block on this but track it)

- [ ] Submit `birthday_wish` template to Meta for approval
- [ ] Submit `reengagement_nudge` template to Meta for approval
- [ ] Submit any general "promo/marketing" template admin will use for manual filtered sends
- Approval can take hours to days — start this the moment Phase 0 begins.

---

## 8. Explicit Non-Goals (confirmed out of scope)

- Appointment/booking system
- Multi-admin roles/permissions
- Customer-facing login/portal
- In-app chat / two-way WhatsApp conversation handling
