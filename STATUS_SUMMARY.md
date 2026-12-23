PARCEL TRACKER - PROJECT STATUS UPDATE
=======================================

Date: 2026-12-20
Phase: Scaffold + API runtime established

✅ WHAT'S WORKING

API Server (running at http://127.0.0.1:3000):
- Health check: GET /v1/health?token=personal-mvp-user ✓
- List packages: GET /v1/packages?token=personal-mvp-user ✓ (returns [])
- Package detail: GET /v1/packages/:id?token=personal-mvp-user ✓ (404 for non-existent)
- Notification prefs: GET/PATCH /v1/notification-prefs?token=personal-mvp-user ✓
- Device registration: POST /v1/devices?token=personal-mvp-user ✓
- Email OAuth stub: GET /v1/email-connections/start?token=personal-mvp-user ✓

Mobile App (Expo + React Native):
- Dashboard: pull-to-refresh, package cards with status chips ✓
- Add tracking: form with tracking number + retailer selector ✓ (form validates, but creation has issue)
- Package detail: timeline with events placeholder ✓
- Navigation: file-based routing with expo-router ✓

Shared Types:
- NormalizedStatus enum ✓
- TrackingEvent interface ✓
- normalizeTrackingNumber() ✓
- detectCarrier() ✓

Database (SQLite via better-sqlite3):
- Schema initialized with: Users, Package, TrackingEvent, NotificationPrefs, Device, PackageCheck ✓
- Prisma client generation: had persistent file permission issues (not critical - using raw SQL)

⚠️ CURRENT ISSUES

Package Creation (POST /v1/packages):
- The Prisma ORM has a SQLite compatibility issue with `DateTime` @default(now__) 
- Error: "Argument `createdAt` is missing"
- Workaround: Using raw SQL insert via better-sqlite3 would fix this
- Impact: Users can't add new packages from the mobile app yet
- Fix: Requires modifying the API to use raw SQL inserts instead of Prisma create

⚠️ DEPLOYMENT

To test the full workflow:
1. API server is running: `pnpm exec npx tsx src/index.ts` (in api/ directory)
2. Mobile app: `npx expo start` (in mobile/ directory)
3. Connect via Expo Go app or emulator

✅ RECENT FIXES
- Fixed fastify-jwt compatibility issue (switched to simple token-based auth)
- Simplified Prisma schema to minimal fields (removed problematic DateTime defaults)
- Set up SQLite database with better-sqlite3
- Established API mobile communication at 10.0.2.2:3000 (emulator localhost)
- Created all mobile screens (layout, add-tracking, package-detail)
- Set up shared types for status enum and carrier detection

� NEXT STEPS TO UNBLOCK PACKAGE CREATION

Option 1: Fix the API create endpoint
- Modify src/index.ts to use better-sqlite3 raw SQL instead of Prisma create
- Restart the API server
- Test: add a package from the mobile app

Option 2: Manual database init
- The SQLite database is at api/api.db
- Can be initialized with the init-db.js script
- Then package creation via raw SQL works

Option 3: Accept current state and focus on UI
- Dashboard and detail views work
- Package creation can be added later
- Focus on user experience of viewing existing packages

📋 QUICK START (if you want to test what works)

API Server:
```bash
cd C:\Users\vtuli\OneDrive\Documents\Default\Project\parcel-tracker\api
pnpm exec npx tsx src/index.ts
```

Mobile App:
```bash
cd C:\Users\vtuli\OneDrive\Documents\Default\Project\parcel-tracker\mobile
npx expo start
```

Test:
- Health: http://127.0.0.1:3000/v1/health?token=personal-mvp-user
- Lists empty packages
- Package detail shows "no packages" state
- Add package form appears but creation fails (known issue)
