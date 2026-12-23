# Parcel Tracker 📦

A simple, personal parcel-tracking app: one dashboard for all your packages, with the same status you see on the carrier's own website.

- **Mobile app** (Expo / React Native) for Android & iOS
- **Backend API** (Fastify + SQLite) that does the tracking, storing and notifications
- **Tracking sources**: UPS (direct), FedEx / USPS / DHL / others (17TRACK aggregator), official carrier APIs when keys are available
- **Extras**: barcode & photo scanning, paste-email/text import, push notifications, quiet hours, package sorting, background auto-check

---

## Install the Android app (no coding needed)

1. Open the **Releases** page of this repository.
2. Download the latest **`parcel-tracker.apk`** file on your phone.
3. Tap the file. Android will ask to allow installing from this source - allow it, then tap **Install**.
4. Open **Parcel Tracker**.
5. **Set up your own server first** (the app ships with no server address):
   - Run the Parcel Tracker server yourself - see [Run the backend server](#run-the-backend-server) below.
   - Then open **Settings → Server**, paste your server address (e.g. `http://192.168.1.20:3000` on the same Wi-Fi, or `https://your-server.example.com`), and tap **Save server URL**.
   - Until a server is configured the app shows "Set your server URL in Settings to start tracking."

> The app never points at someone else's server - you decide where your data lives.
> iPhone: no APK - you would need an Apple Developer account or use Expo Go with the source code (see below).

## Run the backend server

The app is a client; the tracking "brain" is this small server.

Requirements: [Node.js](https://nodejs.org) 18+.

```bash
cd api
npm install                # or: pnpm install
copy .env.example .env     # Windows  (macOS/Linux: cp .env.example .env)
```

Edit `api/.env` - at minimum add your tracking key if you have one:

```env
# 17TRACK aggregator key (free tier available at https://api.17track.net)
TRACKING_API_KEY=your_key_here
```

Then start it:

```bash
npx tsx src/index.ts
```

The API listens on `http://localhost:3000`. Check it works: open `http://localhost:3000/v1/health` in a browser.

To use the app away from home, expose the server with a tunnel (e.g. `cloudflared tunnel --url http://localhost:3000`) and put that URL in the app's Settings → Server.

## Run the mobile app from source (developers)

```bash
cd mobile
pnpm install               # or: npm install
npx expo start
```

Scan the QR code with **Expo Go**, or press `a` for an Android emulator / `w` for the web version.

## How tracking works

For each package the server tries, in order:

1. **UPS** - direct UPS tracking feed (same data as ups.com)
2. **FedEx** - official Track API (only if FedEx keys are configured - production keys require a FedEx shipping account)
3. **USPS** - official API (only if USPS keys are configured - requires a USPS business account)
4. **17TRACK** - aggregator fallback for all carriers
5. **TrackingMore** - optional second aggregator
6. **Mock data** - only if nothing is configured

Aggregators are tried one by one in order until one returns events.

### Connect your own tracking keys

You don't have to edit `.env` - open the app's **Settings → Tracking sources** and add your own keys (17TRACK, TrackingMore, FedEx, USPS). Keys added in the app are stored in your local database and override `.env` values. UPS direct is built in and needs no key.

The app shows which source each package used ("UPS direct", "FedEx direct", "17TRACK", "TrackingMore") plus when it was last checked.

The app shows which source each package used ("UPS direct", "FedEx direct", "17TRACK") plus when it was last checked.

## Project structure

```
parcel-tracker/
├── api/       # Fastify + SQLite backend (tracking, notifications, email import)
└── mobile/    # Expo React Native app
```

## Privacy

- The app ships with **no default server** - nothing is sent anywhere until you enter your own server address.
- All package data stays in your own SQLite database (`api/api.db`) on your server.
- API keys live in `api/.env` (never committed to git).
- The app sends only the tracking numbers to the carriers/17TRACK.

## Known limitations

- FedEx / USPS official APIs require business/shipping accounts from the carriers - without them those carriers use 17TRACK (can lag a few minutes behind the carrier site).
- Push notifications in a standalone build need FCM credentials configured in Expo; in Expo Go, local notifications work.
- Email auto-import (Gmail/Outlook/Yahoo) is built into the API but needs OAuth app credentials to be enabled.
