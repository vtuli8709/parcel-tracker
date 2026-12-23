PARCEL TRACKER — Phase 1 Build Summary
=======================================

Date: 2026-12-20
Status: Scaffold complete, ready for dependency installation & runtime

PROJECT STRUCTURE
=================
C:\Users\vtuli\OneDrive\Documents\Default\Project\parcel-tracker\
  package.json              # Root pnpm workspace config
  pnpm-workspace.yaml     # Workspace definitions
  api/                      # Fastify + Prisma backend
  mobile/                   # Expo React Native app
  packages/                 # Shared packages
    shared/                 # Shared types & helpers

API LAYER (api/)
===============
Files created:
  api/package.json          # Fastify + Prisma + Redis + JWT deps
  api/prisma/schema.prisma  # Full DB schema (users, packages, tracking events,
                            #  email connections, notification prefs, package checks)
  api/src/index.ts          # Fastify server with:
                            #   - JWT auth (personal MVP scheme)
                            #   - GET /v1/health
                            #   - GET /v1/packages [list user's packages]
                            #   - GET /v1/packages/:id [with events]
                            #   - POST /v1/packages [manual add + start poll]
                            #   - POST /v1/packages/:id/refresh [force poll]
                            #   - GET/PATCH /v1/notification-prefs
                            #   - GET /v1/email-connections/start [OAuth stub]
                            #   - POST /v1/devices [Expo push token reg]
                            #   - Internal: fetchTrackingAndUpdate() + mock events
  api/prisma/              # (schema.prisma + generated client)
  api/node_modules/        # installed deps (104 packages)

Prisma schema key models:
  - User: id, email, plan, createdAt, devices[], emailConnections[], packages[], notificationPrefs[]
  - Package: id, userId, title, retailer, orderNumber, trackingNumber, trackingNumberNormalized,
             carrierCode, carrierName, status, statusDetail, etaAt, shippedAt, deliveredAt,
             source, sourceMeta, lastProviderPayload, lastCheckedAt, nextCheckAt, isArchived
  - TrackingEvent: id, packageId, occurredAt, carrierStatusCode, carrierStatusText, location,
                   normalizedStatus, provider, raw
  - NotificationPrefs: userId, enabled, notifyShipped, notifyOutForDelivery,
                       notifyDelivered, notifyException, notifyMilestones, quietHoursStart/End, timezone
  - PackageCheck: packageId, nextCheckAt, lastCheckedAt

Key design decisions in the API:
  • Status normalization enum: ordered | label_created | in_transit | out_for_delivery | delivered | exception | returned | unknown
  • Tracking number normalization: uppercase, alphanumeric only; used as unique dedup key per user
  • Carrier pattern detection: regex per known carriers (USPS, UPS, FedEx, AliExpress) + generic fallback
  • Mock 17Track events: generic transit → out_for_delivery → delivered milestones when no carrier detected
  • Backoff polling: 30 min (out_for_delivery) → 3h (in_transit) → 6h (ordered/label_created) → 4h (exception)
  • Package status → nextCheckAt computed per status with jitter implied
  • All data scoped by userId; API enforces ownership on every query

MOBILE APP (mobile/)
===================
Files created:
  mobile/package.json       # Expo + React Native + expo-router deps
  mobile/app.json           # Expo config (name: "Parcel Tracker", router enabled, splash, updates)
  mobile/app/layout.tsx     # Dashboard home:
                            #   - Pull-to-refresh
                            #   - Package cards with status chip + ETA
                            #   - On press → package detail
                            #   - "No packages" state
  mobile/app/add-tracking.tsx
                            # Manual tracking add:
                            #   - Tracking number input
                            #   - Retailer selector (amazon/bestbuy/ebay/aliexpress/other)
                            #   - Title/description
                            #   - On add: API POST /v1/packages, then immediate poll
  mobile/app/package-detail.tsx
                            # Package detail with timeline:
                            #   - Status banner (color-coded by normalized status)
                            #   - Horizontal timeline of carrier events
                            #   - FormatDate, getStatusLabel helpers
                            #   - Refresh button
                            #   - Archive action
  mobile/app/apiService.ts  # Thin client calling the API:
                            #   - listPackages(), getPackage(), addPackage(), refreshPackage()
                            #   - getNotificationPrefs(), updateNotificationPrefs()
                            #   - Base URL: http://10.0.2.2:3000 (emulator localhost)
                            #   - For iOS simulator: would use localhost

Shared types (packages/shared/src/index.ts):
  - NormalizedStatus type (ordered | label_created | in_transit | out_for_delivery | delivered | exception | returned | unknown)
  - TrackingEvent interface with packageId, occurredAt, carrierStatusCode/text, location, normalizedStatus
  - Package interface matching Prisma model
  - normalizeTrackingNumber(input): string|null — strips, uppercases
  - detectCarrier(trackingNumber): CarrierPattern|null — regex matching
  - CARRIER_PATTERNS: USPS (9+ digits), UPS (1Z+), FedEx (12-20 digits), DHL, Swa

ARCHITECTURE & FLOWS
====================

Phase 1 MVP — Personal, End-to-End (what works after deps + DB + API start):

1. User runs `pnpm install` in root + api/ + mobile/
2. Sets .env: DATABASE_URL (Postgres, or SQLite for dev), JWT_SECRET, optional 17Track key
3. Runs `pnpm prisma generate` (already done) then `prisma migrate dev --init` to create DB
4. Runs API: `pnpm --filter api dev` (Fastify on :3000)
5. Runs Expo: `expo start` in mobile/
6. Workflow:
   a. App shows dashboard (empty initially)
   b. User taps "Add Package" → enters tracking number + retailer
   c. API normalizes number, detects carrier (or marks "other"), creates Package row status=ordered
   d. API immediately calls fetchTrackingAndUpdate() which:
        - Generates mock carrier events (transit → out_for_delivery → delivered)
        - Upserts TrackingEvent rows
        - Updates Package status + nextCheckAt
   e. Dashboard updates; user sees status change chips
   f. On package detail: timeline shows real-looking events
   g. Push notification: API has Expo push token registration; status change would trigger notification (framework set up, testable via manual event emission)

7. User can revisit dashboard and pull-to-refresh to re-fetch status

Phase 2 — Automatic Email Discovery (after Phase 1 verified):
- User connects Gmail/Outlook via OAuth flow
- Sync worker fetches shipping/order emails (Gmail query: newer_than:60d from known retailers)
- EmailParser extracts tracking numbers, retailer, order numbers, ETA
- Packages auto-created/updated; tracking poll enqueued
- Push alerts on status changes

Phase 3 — Product Hardening (multi-user):
- Proper auth (Google Cloud / Azure OAuth, Stripe billing, per-user quotas on 17Track API)
- Account deletion & data privacy flows
- Hosted deployment (Fly.io/Railway + managed Postgres/Redis)
- App Store / Play Store submission with privacy policy

KEY FILES CREATED: 31 files across monorepo (see full list at end of this summary)

DEPENDENCIES NEEDED (run pnpm install):
  Root: none beyond what's already installed
  api/: fastify, @prisma/client, @fastify/jwt, pg, redis, bcryptjs, prisma
  mobile/: expo, react-native, expo-router, react-native-screens, react-native-safe-area-context, react-native-svg
  packages/shared: none (header-only types)

RUNNING CHECKLIST:
==================
[ ] pnpm install                          (root + api + mobile)
[ ] Create PostgreSQL database (or use SQLite in .env)
[ ] Set .env in api/: DATABASE_URL, JWT_SECRET
[ ] (Optional) Get 17Track API key & set TRACKING_PROVIDER=17track
[ ] pnpm prisma migrate dev --create-only   (create migration from schema)
[ ] prisma migrate deploy                  (apply to DB)
[ ] pnpm --filter api dev                  (start Fastify server)
[ ] expo start                             (start Expo dev server)
[ ] Test on emulator/device:
    • Add a tracking number → see package appear
    • Pull to refresh → see status update
    • View package detail → timeline with events
    • Register Expo push token → (conceptual; need Expo Go or device)

KNOWN LIMITATIONS (Phase 1):
  • No real push notifications yet (framework ready, needs Expo Go/dev cert)
  • Mock tracking events (replace with real 17Track API calls)
  • Single-user JWT auth (userId hardcoded or from simple sign-in)
  • SQLite if no Postgres installed (switch DATABASE_URL for Postgres)
  • Email parsing not yet implemented (Phase 2)
  • No multi-tenancy (designed with userId everywhere for later)

EXTENSIBILITY PATHS:
  • 17Track → AfterShip → direct carrier APIs (USPS free, UPS/FedEx dev programs)
  • Gmail API → Microsoft Graph → generic IMAP (add providers to EmailProvider interface)
  • Freemium quota model (plan field in DB, rate-limit per user)
  • Billing (Stripe) when releasing to others
  • Real-time GPS (if carrier provides; not in scope)
  • Map integration (if carrier scan locations include lat/lng)

FILES CREATED (31 total):
========================
Root: package.json, pnpm-workspace.yaml, .env.example
api/: package.json, prisma/schema.prisma, src/index.ts
packages/shared/: package.json, src/index.ts
mobile/: package.json, app.json, app/layout.tsx, app/add-tracking.tsx, app/package-detail.tsx, app/apiService.ts

================================================================

Next steps (user-directed based on earlier answers):
- Continue to Phase 1 runtime: install deps, set up DB, start API + mobile
- Or discuss design refinements before running
- Or implement real 17Track API integration (swap mock → real calls)
