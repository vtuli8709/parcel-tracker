import Fastify from "fastify";
import SQLite from "better-sqlite3";
import { v4 as uuidv4 } from "uuid";
import Tesseract from "tesseract.js";
import fs from "fs";

// load .env (simple)
try {
  const envText = fs.readFileSync(new URL("../.env", import.meta.url), "utf8");
  for (const line of envText.split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (!m) continue;
    if (process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^"|"$/g, "");
  }
} catch {}

// Database setup with better-sqlite3
const db = new SQLite("./api.db", { readonly: false });

// Helper: run a SQL statement with error handling
function run(sql: string, params: any[] = []) {
  try {
    return db.exec(sql.replace(/`/g, ""), params);
  } catch (e) {
    console.error("SQL Error:", e);
    throw e;
  }
}

// Helper: prepare a SQL statement
function prepare(sql: string) {
  return db.prepare(sql.replace(/`/g, ""));
}

// Helper: run a prepared statement and return first row
function get(stmt: any, ...params: any[]) {
  if (params.length === 0) return stmt.get();
  if (params.length === 1) {
    const p = params[0];
    if (Array.isArray(p)) return stmt.get(...p);
    if (typeof p === "object" && p !== null) return stmt.get(p);
    return stmt.get(p);
  }
  return stmt.get(...params);
}

function all(stmt: any, ...params: any[]) {
  if (params.length === 0) return stmt.all();
  if (params.length === 1) {
    const p = params[0];
    if (Array.isArray(p)) return stmt.all(...p);
    if (typeof p === "object" && p !== null) return stmt.all(p);
    return stmt.all(p);
  }
  return stmt.all(...params);
}

function initDb() {
  // Users table
  run(`CREATE TABLE IF NOT EXISTS Users (
    id TEXT PRIMARY KEY,
    email TEXT UNIQUE,
    displayName TEXT,
    plan TEXT DEFAULT 'free',
    createdAt TEXT DEFAULT (datetime('now'))
  )`);

  // Packages table
  run(`
    CREATE TABLE IF NOT EXISTS Package (
      id TEXT PRIMARY KEY,
      userId TEXT,
      title TEXT,
      retailer TEXT DEFAULT 'other',
      orderNumber TEXT,
      trackingNumber TEXT UNIQUE,
      trackingNumberNormalized TEXT UNIQUE,
      carrierCode TEXT DEFAULT '',
      carrierName TEXT DEFAULT '',
      status TEXT,
      statusDetail TEXT,
      etaAt TEXT,
      shippedAt TEXT,
      deliveredAt TEXT,
      source TEXT,
      sourceMeta TEXT,
      lastProviderPayload TEXT,
      lastCheckedAt TEXT,
      nextCheckAt TEXT,
      isArchived INTEGER DEFAULT 0,
      createdAt TEXT DEFAULT (datetime('now')),
      updatedAt TEXT DEFAULT (datetime('now')),
      FOREIGN KEY (userId) REFERENCES Users(id)
    )
  `);

  // Tracking events table
  run(`
    CREATE TABLE IF NOT EXISTS TrackingEvent (
      id TEXT PRIMARY KEY,
      packageId TEXT,
      occurredAt TEXT,
      carrierStatusCode TEXT,
      carrierStatusText TEXT,
      location TEXT,
      normalizedStatus TEXT,
      provider TEXT,
      raw TEXT,
      FOREIGN KEY (packageId) REFERENCES Package(id)
    )
  `);

  // Index for fast lookups
  run(`CREATE INDEX IF NOT EXISTS idx_tracking_package ON TrackingEvent(packageId)`);
  run(`CREATE INDEX IF NOT EXISTS idx_tracking_number ON Package(trackingNumberNormalized)`);

  // Notification prefs table
  run(`
    CREATE TABLE IF NOT EXISTS NotificationPrefs (
      userId TEXT PRIMARY KEY,
      enabled INTEGER DEFAULT 1,
      notifyShipped INTEGER DEFAULT 1,
      notifyOutForDelivery INTEGER DEFAULT 1,
      notifyDelivered INTEGER DEFAULT 1,
      notifyException INTEGER DEFAULT 1,
      notifyMilestones INTEGER DEFAULT 1,
      quietHoursStart TEXT DEFAULT '22:00',
      quietHoursEnd TEXT DEFAULT '08:00',
      timezone TEXT DEFAULT 'UTC'
    )
  `);

  // Devices table
  run(`
    CREATE TABLE IF NOT EXISTS Device (
      id TEXT PRIMARY KEY,
      userId TEXT UNIQUE,
      expoPushToken TEXT UNIQUE,
      platform TEXT DEFAULT 'ios',
      lastSeenAt TEXT DEFAULT (datetime('now'))
    )
  `);

  // Per-provider tracking credentials added from the app (override .env values)
  run(`
    CREATE TABLE IF NOT EXISTS ProviderCredential (
      provider TEXT PRIMARY KEY,
      apiKey TEXT,
      clientId TEXT,
      clientSecret TEXT,
      enabled INTEGER DEFAULT 1,
      updatedAt TEXT DEFAULT (datetime('now'))
    )
  `);

  // Package checks table
  run(`
    CREATE TABLE IF NOT EXISTS PackageCheck (
      packageId TEXT PRIMARY KEY,
      nextCheckAt TEXT,
      lastCheckedAt TEXT DEFAULT (datetime('now'))
    )
  `);
}

// Initialize the database
initDb();
// Normalize tracking event sources to canonical IDs (older rows stored carrier names, e.g. "FedEx").
try {
  run("UPDATE TrackingEvent SET provider = '17track' WHERE provider IS NOT NULL AND provider NOT IN ('ups','fedex','usps','mock','17track')");
} catch (e) {
  // ignore if schema differs
}
// Remember which source produced the latest refresh (ups/fedex/usps direct, 17track, mock).
try {
  const cols = db.prepare("PRAGMA table_info(Package)").all() as any[];
  if (!cols.some((c) => c.name === "trackingSource")) {
    db.exec("ALTER TABLE Package ADD COLUMN trackingSource TEXT");
  }
} catch (e) {
  // ignore
}
// Ensure default personal MVP user exists
try {
  const stmt = db.prepare("INSERT OR IGNORE INTO Users (id, email, plan) VALUES (?, ?, ?)");
  stmt.run("personal-mvp-user", "personal-mvp@example.com", "free");
} catch (e) {
  // ignore if schema differs
}

// Create a default user for personal MVP
function getOrCreateUser(token: string) {
  const userId = token === "personal-mvp-user" ? "personal-mvp-user" : uuidv4();
  // Ensure user exists
  const user = getUser(token);
  if (!user) {
    // Insert default user
    const stmt = db.prepare(
      `INSERT OR IGNORE INTO Users (id, email, plan) VALUES (?, 'personal-mvp@example.com', 'free')`
    );
    stmt.run(userId);
  }
  return userId;
}

function getUser(token: string) {
  const userId = token === "personal-mvp-user" ? "personal-mvp-user" : null;
  if (userId) {
    const stmt = db.prepare(`SELECT id, email, plan FROM Users WHERE id = ?`);
    return stmt.get(userId);
  }
  return null;
}

// API server
async function main() {
  const fastify = Fastify({
    logger: true,
    bodyLimit: 10 * 1024 * 1024,
  });

  // Simple auth: read userId from query token (personal MVP - no DB lookup needed)
  function requireAuth(request, reply, next) {
    const token = (request.query as any).token as string || process.env.MVP_TOKEN || "personal-mvp-user";
    const userId = token === "personal-mvp-user" ? "personal-mvp-user" : null;
    if (!userId) return reply.code(401).send({ error: "unauthorized" });
    (request as any).jwtPayload = { userId };
    next();
  }

  // Health check (no auth)
  fastify.get("/v1/health", async () => {
    return { status: "ok", timestamp: new Date().toISOString() };
  });

  // List packages
  fastify.get("/v1/packages", {
    preHandler: [requireAuth],
    handler: async (request, reply) => {
      const userId = (request as any).jwtPayload.userId;
      const stmt = db.prepare(
        `SELECT p.id, p.title, p.retailer, p.orderNumber, p.trackingNumber, p.trackingNumberNormalized, p.carrierCode, p.carrierName, p.status, p.statusDetail, p.etaAt, p.shippedAt, p.deliveredAt, p.source, p.isArchived, p.createdAt, p.updatedAt, p.lastCheckedAt, p.nextCheckAt, p.trackingSource,
          (SELECT te.provider FROM TrackingEvent te WHERE te.packageId = p.id ORDER BY te.occurredAt DESC LIMIT 1) AS lastProvider
         FROM Package p WHERE p.userId = ? ORDER BY p.createdAt DESC`
      );
      const packages = all(stmt, userId).map((p: any) => ({ ...p, lastCheckedAt: toIsoUtc(p.lastCheckedAt), nextCheckAt: toIsoUtc(p.nextCheckAt) }));
      return packages;
    },
  });

  // Get single package with events
  fastify.get("/v1/packages/:id", {
    preHandler: [requireAuth],
    handler: async (request, reply) => {
      const userId = (request as any).jwtPayload.userId;
      const pkgId = (request.params as any).id;

      // Verify ownership
      const pkgStmt = db.prepare(
        `SELECT * FROM Package WHERE id = ? AND userId = ?`
      );
      const pkg = get(pkgStmt, pkgId, userId);
      if (!pkg) return reply.code(404).send({ error: "not found" });

      // Get events
      const eventStmt = db.prepare(
        `SELECT * FROM TrackingEvent WHERE packageId = ? ORDER BY occurredAt DESC`
      );
      const events = all(eventStmt, pkgId);

      return { package: { ...pkg, lastCheckedAt: toIsoUtc(pkg.lastCheckedAt), nextCheckAt: toIsoUtc(pkg.nextCheckAt), trackingUrl: trackingUrl(pkg?.carrierName, pkg?.trackingNumber, pkg?.carrierCode), events } };
    },
  });

  // Add package (manual entry)
  fastify.post("/v1/packages", {
    preHandler: [requireAuth],
    handler: async (request, reply) => {
      const userId = (request as any).jwtPayload.userId;
      const { trackingNumber, retailer, title, carrierCode } = request.body as any;

      // Normalize tracking number
      const normalized = trackingNumber
        ? trackingNumber.toUpperCase().replace(/[^A-Z0-9]/g, "")
        : null;

      // Detect carrier if not provided
      const carrierInfo = detectCarrier(normalized || "", carrierCode);

      const pkgId = uuidv4();
      const now = new Date().toISOString();

      // Insert package using raw SQL (bypass Prisma create issue)
      const insertStmt = db.prepare(
        `INSERT INTO Package (id, userId, title, retailer, orderNumber, trackingNumber, trackingNumberNormalized, carrierCode, carrierName, status, source, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      insertStmt.run(
        pkgId,
        userId,
        title,
        retailer || "other",
        null,
        trackingNumber,
        normalized,
        carrierInfo.carrierCode,
        carrierInfo.carrierName,
        "ordered",
        "manual",
        now,
        now
      );

      // Enqueue immediate poll (synchronous for MVP)
      try { await fetchTrackingAndUpdate(pkgId); } catch (e) { console.error('tracking update failed', e); }

      return { package: { id: pkgId, message: "Tracking started" }, success: true };
    },
  });

  // Refresh/package force poll
  fastify.post("/v1/packages/:id/refresh", {
    preHandler: [requireAuth],
    handler: async (request, reply) => {
      const userId = (request as any).jwtPayload.userId;
      const pkgId = (request.params as any).id;

      const pkgStmt = db.prepare(`SELECT id FROM Package WHERE id = ? AND userId = ?`);
      const pkg = get(pkgStmt, pkgId, userId);
      if (!pkg) return reply.code(404).send({ error: "not found" });

      try {
        const result: any = await fetchTrackingAndUpdate(pkgId);
        if (result && result.updated === false) {
          return { message: "No live update", reason: result.reason || "no_live_update" };
        }
        return { message: "Refresh completed" };
      } catch (e) {
        console.error("refresh failed", e);
        return reply.code(502).send({ error: "refresh_failed", message: "Could not refresh tracking right now." });
      }
    },
  });

  function extractTrackingCandidates(text: string) {
    const raw = (String(text || "").toUpperCase().match(/[A-Z0-9]{8,40}/g) || []).map((s: string) => s.replace(/[^A-Z0-9]/g, ""));
    const scored = Array.from(new Set(raw)).map((s: string) => {
      let score = 0;
      let carrier = "unknown";
      if (/^1Z[A-Z0-9]{16}$/.test(s)) { score += 100; carrier = "ups"; }
      else if (/^9\d{20,21}$/.test(s)) { score += 95; carrier = "usps"; }
      else if (/^\d{20}$/.test(s)) { score += 85; carrier = "usps"; }
      else if (/^\d{12}$/.test(s)) { score += 80; carrier = "fedex"; }
      else if (/^\d{15}$/.test(s)) { score += 70; carrier = "fedex"; }
      else if (/^[A-Z]{2}\d{9}[A-Z]{2}$/.test(s)) { score += 75; carrier = "international"; }
      else if (/^[A-Z]{2}\d{9,30}[A-Z]{0,2}$/.test(s)) { score += 60; carrier = "international"; }
      else if (/^\d{10,22}$/.test(s)) { score += 50; carrier = "unknown"; }
      else if (/[A-Z]/.test(s) && /\d/.test(s) && s.length >= 10) { score += 30; carrier = "unknown"; }
      if (s.length >= 12 && s.length <= 22) score += 5;
      return { trackingNumber: s, carrier, score };
    }).filter(x => x.score > 0).sort((a,b)=> b.score-a.score || b.trackingNumber.length-a.trackingNumber.length);
    return { candidates: scored.map(x => x.trackingNumber), best: scored[0] || null, matches: scored.slice(0, 8) };
  }

  // Extract tracking numbers from pasted text/email
  fastify.post("/v1/import/text", {
    preHandler: [requireAuth],
    handler: async (request, reply) => {
      const { text } = request.body as any;
      if (!text || !String(text).trim()) return reply.code(400).send({ error: "text required" });
      const result = extractTrackingCandidates(String(text));
      return { ...result, textLength: String(text).length };
    },
  });

  // Extract tracking number from image (OCR)
  fastify.post("/v1/scan/tracking", {
    preHandler: [requireAuth],
    handler: async (request, reply) => {
      const { imageBase64 } = request.body as any;
      if (!imageBase64) return reply.code(400).send({ error: "imageBase64 required" });
      try {
        const dataUrl = imageBase64.startsWith("data:") ? imageBase64 : `data:image/jpeg;base64,${imageBase64}`;
        const result = await Tesseract.recognize(dataUrl, "eng");
        const text = result?.data?.text || "";
        const extracted = extractTrackingCandidates(text);
        return { text, ...extracted };
      } catch (e: any) {
        request.log.error(e);
        return reply.code(500).send({ error: "ocr_failed", message: e?.message || "OCR failed" });
      }
    },
  });

  function trackingUrl(carrierName: string | null, trackingNumber: string | null, carrierCode?: string | null) {
    const n = (trackingNumber || "").trim();
    const c = `${carrierName || ""} ${carrierCode || ""}`.toLowerCase();
    if (!n) return null;
    if (c.includes("ups") || /^1Z/i.test(n)) return "https://www.ups.com/track?tracknum=" + encodeURIComponent(n);
    if (c.includes("usps")) return "https://tools.usps.com/go/TrackConfirmAction?tLabels=" + encodeURIComponent(n);
    if (c.includes("fedex")) return "https://www.fedex.com/fedextrack/?trknbr=" + encodeURIComponent(n);
    if (c.includes("dhl")) return "https://www.dhl.com/us-en/home/tracking.html?tracking-id=" + encodeURIComponent(n);
    if (c.includes("amazon")) return "https://track.amazon.com/tracking/" + encodeURIComponent(n);
    return "https://t.17track.net/en#nums=" + encodeURIComponent(n);
  }

  // Update package
  fastify.patch("/v1/packages/:id", {
    preHandler: [requireAuth],
    handler: async (request, reply) => {
      const userId = (request as any).jwtPayload.userId;
      const pkgId = (request.params as any).id;
      const pkgStmt = db.prepare(`SELECT * FROM Package WHERE id = ? AND userId = ?`);
      const pkg = get(pkgStmt, pkgId, userId);
      if (!pkg) return reply.code(404).send({ error: "not found" });
      const body = request.body as any || {};
      const title = body.title !== undefined ? String(body.title) : pkg.title;
      const isArchived = body.isArchived !== undefined ? (body.isArchived ? 1 : 0) : pkg.isArchived;
      const markDelivered = body.markDelivered === true;
      const status = markDelivered ? "delivered" : (body.status || pkg.status);
      const deliveredAt = markDelivered ? new Date().toISOString() : pkg.deliveredAt;
      db.prepare("UPDATE Package SET title=?, isArchived=?, status=?, deliveredAt=?, updatedAt=datetime('now') WHERE id=? AND userId=?")
        .run(title, isArchived, status, deliveredAt, pkgId, userId);
      const updated = get(db.prepare("SELECT * FROM Package WHERE id=? AND userId=?"), pkgId, userId);
      return { package: { ...updated, trackingUrl: trackingUrl(updated?.carrierName, updated?.trackingNumber, updated?.carrierCode) } };
    },
  });

  // Delete package
  fastify.delete("/v1/packages/:id", {
    preHandler: [requireAuth],
    handler: async (request, reply) => {
      const userId = (request as any).jwtPayload.userId;
      const pkgId = (request.params as any).id;
      const pkgStmt = db.prepare(`SELECT id FROM Package WHERE id = ? AND userId = ?`);
      const pkg = get(pkgStmt, pkgId, userId);
      if (!pkg) return reply.code(404).send({ error: "not found" });
      db.prepare("DELETE FROM TrackingEvent WHERE packageId = ?").run(pkgId);
      db.prepare("DELETE FROM Package WHERE id = ? AND userId = ?").run(pkgId, userId);
      return { success: true };
    },
  });

  // --- Tracking sources: users connect their own API keys from the app ---
  function maskKey(v?: string | null) {
    if (!v) return null;
    const s = String(v);
    return s.length <= 4 ? "••••" : "••••" + s.slice(-4);
  }

  function sourceSummary(provider: string) {
    const c = resolveCredential(provider);
    return {
      provider,
      configured: !!(c.apiKey || (c.clientId && c.clientSecret)),
      enabled: !!c.enabled,
      origin: c.origin, // "app" = added in the app, "server" = from .env, null = not configured
      masked: maskKey(c.apiKey || c.clientId),
    };
  }

  fastify.get("/v1/tracking-sources", {
    preHandler: [requireAuth],
    handler: async () => TRACKING_PROVIDERS.map((p) => sourceSummary(p)),
  });

  fastify.put("/v1/tracking-sources/:provider", {
    preHandler: [requireAuth],
    handler: async (request, reply) => {
      const provider = String((request.params as any).provider || "").toLowerCase();
      if (!(TRACKING_PROVIDERS as readonly string[]).includes(provider)) return reply.code(400).send({ error: "unknown provider" });
      const body = ((request.body as any) || {}) as any;
      const existing = dbCredential(provider) || {};
      const pick = (k: string) => (body[k] != null ? String(body[k]).trim() : existing[k] || null);
      const apiKey = pick("apiKey");
      const clientId = pick("clientId");
      const clientSecret = pick("clientSecret");
      const enabled = body.enabled === undefined ? (existing.enabled ?? 1) : (body.enabled ? 1 : 0);

      if ((provider === "fedex" || provider === "usps") && (!clientId || !clientSecret)) {
        return reply.code(400).send({ error: "clientId and clientSecret are both required" });
      }
      if ((provider === "17track" || provider === "trackingmore") && !apiKey) {
        return reply.code(400).send({ error: "apiKey is required" });
      }

      db.prepare(`INSERT INTO ProviderCredential (provider, apiKey, clientId, clientSecret, enabled, updatedAt)
        VALUES (?, ?, ?, ?, ?, datetime('now'))
        ON CONFLICT(provider) DO UPDATE SET apiKey=excluded.apiKey, clientId=excluded.clientId, clientSecret=excluded.clientSecret, enabled=excluded.enabled, updatedAt=excluded.updatedAt`)
        .run(provider, apiKey, clientId, clientSecret, enabled);

      return sourceSummary(provider);
    },
  });

  fastify.delete("/v1/tracking-sources/:provider", {
    preHandler: [requireAuth],
    handler: async (request, reply) => {
      const provider = String((request.params as any).provider || "").toLowerCase();
      if (!(TRACKING_PROVIDERS as readonly string[]).includes(provider)) return reply.code(400).send({ error: "unknown provider" });
      db.prepare("DELETE FROM ProviderCredential WHERE provider = ?").run(provider);
      return sourceSummary(provider);
    },
  });

  // Notification preferences
  fastify.get("/v1/notification-prefs", {
    preHandler: [requireAuth],
    handler: async (request, reply) => {
      const userId = (request as any).jwtPayload.userId;
      const stmt = db.prepare(`SELECT * FROM NotificationPrefs WHERE userId = ?`);
      const prefs = get(stmt, userId);
      return prefs || { userId, enabled: true, notifyShipped: true, notifyOutForDelivery: true, notifyDelivered: true, notifyException: true, notifyMilestones: true, quietHoursStart: "22:00", quietHoursEnd: "08:00", timezone: "UTC" };
    },
  });

  fastify.patch("/v1/notification-prefs", {
    preHandler: [requireAuth],
    handler: async (request, reply) => {
      const userId = (request as any).jwtPayload.userId;
      const body = (request.body as any) || {};
      const existing = get(db.prepare("SELECT * FROM NotificationPrefs WHERE userId = ?"), userId) || {
        enabled: 1, notifyShipped: 1, notifyOutForDelivery: 1, notifyDelivered: 1, notifyException: 1, notifyMilestones: 1, quietHoursStart: "22:00", quietHoursEnd: "08:00", timezone: "UTC"
      };
      const b = (k: string, def: any) => (k in body ? (body[k] ? 1 : 0) : (existing[k] ?? def));
      const sVal = (k: string, def: any) => (k in body && body[k] != null ? String(body[k]) : (existing[k] ?? def));
      const enabled = b("enabled", 1);
      const notifyShipped = b("notifyShipped", 1);
      const notifyOutForDelivery = b("notifyOutForDelivery", 1);
      const notifyDelivered = b("notifyDelivered", 1);
      const notifyException = b("notifyException", 1);
      const notifyMilestones = b("notifyMilestones", 1);
      const quietHoursStart = sVal("quietHoursStart", "22:00");
      const quietHoursEnd = sVal("quietHoursEnd", "08:00");
      const timezone = sVal("timezone", "UTC");

      const stmt = db.prepare(`
        INSERT INTO NotificationPrefs (userId, enabled, notifyShipped, notifyOutForDelivery, notifyDelivered, notifyException, notifyMilestones, quietHoursStart, quietHoursEnd, timezone)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(userId) DO UPDATE SET
          enabled = excluded.enabled,
          notifyShipped = excluded.notifyShipped,
          notifyOutForDelivery = excluded.notifyOutForDelivery,
          notifyDelivered = excluded.notifyDelivered,
          notifyException = excluded.notifyException,
          notifyMilestones = excluded.notifyMilestones,
          quietHoursStart = excluded.quietHoursStart,
          quietHoursEnd = excluded.quietHoursEnd,
          timezone = excluded.timezone
      `);
      stmt.run(userId, enabled, notifyShipped, notifyOutForDelivery, notifyDelivered, notifyException, notifyMilestones, quietHoursStart, quietHoursEnd, timezone);

      return get(db.prepare("SELECT * FROM NotificationPrefs WHERE userId = ?"), userId);
    },
  });

  // Email connections (multi-account)
  fastify.get("/v1/email-connections", {
    preHandler: [requireAuth],
    handler: async (request) => {
      const userId = (request as any).jwtPayload.userId;
      const rows = all(db.prepare("SELECT id, provider, emailAddress, status, lastSyncAt, createdAt FROM EmailConnection WHERE userId=? ORDER BY createdAt DESC"), userId);
      return rows;
    },
  });

  fastify.get("/v1/email-connections/start", {
    preHandler: [requireAuth],
    handler: async (request, reply) => {
      const userId = (request as any).jwtPayload.userId;
      const provider = String((request.query as any)?.provider || "gmail");
      const id = uuidv4();
      const base = process.env.PUBLIC_BASE_URL || "http://127.0.0.1:3000";

      if (provider === "gmail") {
        const clientId = process.env.GOOGLE_CLIENT_ID;
        const redirectUri = process.env.GOOGLE_REDIRECT_URI || (base + "/v1/email-connections/callback/google");
        if (!clientId) return reply.code(400).send({ error: "missing_google_client_id", message: "Missing GOOGLE_CLIENT_ID in api/.env" });
        db.prepare("INSERT INTO EmailConnection (id, userId, provider, status) VALUES (?, ?, 'gmail', 'pending')").run(id, userId);
        const params = new URLSearchParams({
          client_id: clientId,
          redirect_uri: redirectUri,
          response_type: "code",
          access_type: "offline",
          prompt: "consent",
          scope: "openid email profile https://www.googleapis.com/auth/gmail.readonly",
          state: id,
        });
        return { url: "https://accounts.google.com/o/oauth2/v2/auth?" + params.toString(), id };
      }

      if (provider === "outlook") {
        const clientId = process.env.MICROSOFT_CLIENT_ID;
        const redirectUri = process.env.MICROSOFT_REDIRECT_URI || (base + "/v1/email-connections/callback/outlook");
        if (!clientId) return reply.code(400).send({ error: "missing_microsoft_client_id", message: "Missing MICROSOFT_CLIENT_ID in api/.env" });
        db.prepare("INSERT INTO EmailConnection (id, userId, provider, status) VALUES (?, ?, 'outlook', 'pending')").run(id, userId);
        const params = new URLSearchParams({
          client_id: clientId,
          redirect_uri: redirectUri,
          response_type: "code",
          response_mode: "query",
          scope: "offline_access openid email profile Mail.Read",
          state: id,
        });
        const tenant = process.env.MICROSOFT_TENANT || "common";
        return { url: "https://login.microsoftonline.com/" + tenant + "/oauth2/v2.0/authorize?" + params.toString(), id };
      }

      if (provider === "yahoo") {
        const clientId = process.env.YAHOO_CLIENT_ID;
        const redirectUri = process.env.YAHOO_REDIRECT_URI || (base + "/v1/email-connections/callback/yahoo");
        if (!clientId) return reply.code(400).send({ error: "missing_yahoo_client_id", message: "Missing YAHOO_CLIENT_ID in api/.env" });
        db.prepare("INSERT INTO EmailConnection (id, userId, provider, status) VALUES (?, ?, 'yahoo', 'pending')").run(id, userId);
        const params = new URLSearchParams({
          client_id: clientId,
          redirect_uri: redirectUri,
          response_type: "code",
          scope: "openid email profile mail-r",
          state: id,
        });
        return { url: "https://api.login.yahoo.com/oauth2/request_auth?" + params.toString(), id };
      }

      return reply.code(400).send({ error: "unsupported_provider" });
    },
  });

  fastify.get("/v1/email-connections/callback/google", {
    handler: async (request, reply) => {
      const { code, state, error } = request.query as any;
      if (error) return reply.type("text/html").send("<h3>Google connect failed</h3><p>"+String(error)+"</p>");
      const conn = get(db.prepare("SELECT * FROM EmailConnection WHERE id=? AND provider='gmail'"), state);
      if (!conn) return reply.code(400).send("Invalid state");
      const clientId = process.env.GOOGLE_CLIENT_ID;
      const clientSecret = process.env.GOOGLE_CLIENT_SECRET;
      const redirectUri = process.env.GOOGLE_REDIRECT_URI || ((process.env.PUBLIC_BASE_URL || "http://127.0.0.1:3000") + "/v1/email-connections/callback/google");
      const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ code, client_id: clientId || "", client_secret: clientSecret || "", redirect_uri: redirectUri, grant_type: "authorization_code" }),
      });
      const tokenJson: any = await tokenRes.json().catch(() => ({}));
      if (!tokenRes.ok) {
        db.prepare("UPDATE EmailConnection SET status='error', updatedAt=datetime('now') WHERE id=?").run(state);
        return reply.type("text/html").send("<h3>Google connect failed</h3><pre>"+JSON.stringify(tokenJson).slice(0,500)+"</pre>");
      }
      // get email
      let emailAddress = null;
      try {
        const prof = await fetch("https://www.googleapis.com/oauth2/v2/userinfo", { headers: { Authorization: "Bearer " + tokenJson.access_token } });
        const pj: any = await prof.json();
        emailAddress = pj.email || null;
      } catch {}
      const expiresAt = tokenJson.expires_in ? new Date(Date.now() + tokenJson.expires_in*1000).toISOString() : null;
      db.prepare("UPDATE EmailConnection SET status='connected', emailAddress=?, accessToken=?, refreshToken=COALESCE(?, refreshToken), tokenExpiresAt=?, scopes=?, updatedAt=datetime('now') WHERE id=?")
        .run(emailAddress, tokenJson.access_token || null, tokenJson.refresh_token || null, expiresAt, tokenJson.scope || null, state);
      return reply.type("text/html").send("<h3>Gmail connected</h3><p>"+(emailAddress||"Account connected")+". You can close this window and go back to the app.</p>");
    },
  });

  fastify.get("/v1/email-connections/callback/outlook", {
    handler: async (request, reply) => {
      const { code, state, error, error_description } = request.query as any;
      if (error) return reply.type("text/html").send("<h3>Outlook connect failed</h3><p>"+String(error_description||error)+"</p>");
      const conn = get(db.prepare("SELECT * FROM EmailConnection WHERE id=? AND provider='outlook'"), state);
      if (!conn) return reply.code(400).send("Invalid state");
      const clientId = process.env.MICROSOFT_CLIENT_ID;
      const clientSecret = process.env.MICROSOFT_CLIENT_SECRET;
      const redirectUri = process.env.MICROSOFT_REDIRECT_URI || ((process.env.PUBLIC_BASE_URL || "http://127.0.0.1:3000") + "/v1/email-connections/callback/outlook");
      const tenant = process.env.MICROSOFT_TENANT || "common";
      const tokenRes = await fetch("https://login.microsoftonline.com/" + tenant + "/oauth2/v2.0/token", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ code, client_id: clientId || "", client_secret: clientSecret || "", redirect_uri: redirectUri, grant_type: "authorization_code", scope: "offline_access openid email profile Mail.Read" }),
      });
      const tokenJson: any = await tokenRes.json().catch(() => ({}));
      if (!tokenRes.ok) {
        db.prepare("UPDATE EmailConnection SET status='error', updatedAt=datetime('now') WHERE id=?").run(state);
        return reply.type("text/html").send("<h3>Outlook connect failed</h3><pre>"+JSON.stringify(tokenJson).slice(0,500)+"</pre>");
      }
      let emailAddress = null;
      try {
        const prof = await fetch("https://graph.microsoft.com/v1.0/me", { headers: { Authorization: "Bearer " + tokenJson.access_token } });
        const pj: any = await prof.json();
        emailAddress = pj.mail || pj.userPrincipalName || null;
      } catch {}
      const expiresAt = tokenJson.expires_in ? new Date(Date.now() + tokenJson.expires_in*1000).toISOString() : null;
      db.prepare("UPDATE EmailConnection SET status='connected', emailAddress=?, accessToken=?, refreshToken=COALESCE(?, refreshToken), tokenExpiresAt=?, scopes=?, updatedAt=datetime('now') WHERE id=?")
        .run(emailAddress, tokenJson.access_token || null, tokenJson.refresh_token || null, expiresAt, tokenJson.scope || null, state);
      return reply.type("text/html").send("<h3>Outlook connected</h3><p>"+(emailAddress||"Account connected")+". You can close this window and go back to the app.</p>");
    },
  });

  fastify.get("/v1/email-connections/callback/yahoo", {
    handler: async (request, reply) => {
      const { code, state, error } = request.query as any;
      if (error) return reply.type("text/html").send("<h3>Yahoo connect failed</h3><p>"+String(error)+"</p>");
      const conn = get(db.prepare("SELECT * FROM EmailConnection WHERE id=? AND provider='yahoo'"), state);
      if (!conn) return reply.code(400).send("Invalid state");
      const clientId = process.env.YAHOO_CLIENT_ID;
      const clientSecret = process.env.YAHOO_CLIENT_SECRET;
      const redirectUri = process.env.YAHOO_REDIRECT_URI || ((process.env.PUBLIC_BASE_URL || "http://127.0.0.1:3000") + "/v1/email-connections/callback/yahoo");
      const basic = Buffer.from((clientId||"") + ":" + (clientSecret||"")).toString("base64");
      const tokenRes = await fetch("https://api.login.yahoo.com/oauth2/get_token", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded", "Authorization": "Basic " + basic },
        body: new URLSearchParams({ code, redirect_uri: redirectUri, grant_type: "authorization_code" }),
      });
      const tokenJson: any = await tokenRes.json().catch(() => ({}));
      if (!tokenRes.ok) {
        db.prepare("UPDATE EmailConnection SET status='error', updatedAt=datetime('now') WHERE id=?").run(state);
        return reply.type("text/html").send("<h3>Yahoo connect failed</h3><pre>"+JSON.stringify(tokenJson).slice(0,500)+"</pre>");
      }
      let emailAddress = tokenJson.email || null;
      const expiresAt = tokenJson.expires_in ? new Date(Date.now() + tokenJson.expires_in*1000).toISOString() : null;
      db.prepare("UPDATE EmailConnection SET status='connected', emailAddress=?, accessToken=?, refreshToken=COALESCE(?, refreshToken), tokenExpiresAt=?, scopes=?, updatedAt=datetime('now') WHERE id=?")
        .run(emailAddress, tokenJson.access_token || null, tokenJson.refresh_token || null, expiresAt, tokenJson.scope || null, state);
      return reply.type("text/html").send("<h3>Yahoo connected</h3><p>"+(emailAddress||"Account connected")+". You can close this window and go back to the app.</p>");
    },
  });

  fastify.post("/v1/email-connections/:id/disconnect", {
    preHandler: [requireAuth],
    handler: async (request, reply) => {
      const userId = (request as any).jwtPayload.userId;
      const id = (request.params as any).id;
      db.prepare("DELETE FROM EmailConnection WHERE id=? AND userId=?").run(id, userId);
      return { success: true };
    },
  });

  // Device token registration
  fastify.post("/v1/devices", {
    preHandler: [requireAuth],
    handler: async (request, reply) => {
      const userId = (request as any).jwtPayload.userId;
      const { expoPushToken, platform } = request.body as any;
      if (!expoPushToken) return reply.code(400).send({ error: "expoPushToken required" });
      const existing = get(db.prepare("SELECT id FROM Device WHERE userId=? AND expoPushToken=?"), userId, expoPushToken);
      if (existing) {
        db.prepare("UPDATE Device SET lastSeenAt=datetime('now'), platform=? WHERE id=?").run(platform || "unknown", existing.id);
      } else {
        db.prepare("INSERT INTO Device (id, userId, expoPushToken, platform, lastSeenAt) VALUES (?, ?, ?, ?, datetime('now'))")
          .run(uuidv4(), userId, expoPushToken, platform || "unknown");
      }
      return { message: "device registered" };
    },
  });

  async function sendPushToUser(userId: string, title: string, body: string, data: any = {}) {
    try {
      const devices = all(db.prepare("SELECT expoPushToken FROM Device WHERE userId=?"), userId) as any[];
      const messages = devices
        .map((d: any) => d.expoPushToken)
        .filter((t: string) => typeof t === "string" && t.startsWith("ExponentPushToken"))
        .map((to: string) => ({ to, sound: "default", title, body, data }));
      if (messages.length === 0) return;
      await fetch("https://exp.host/--/api/v2/push/send", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(messages),
      });
    } catch (e) {
      console.error("push send failed", e);
    }
  }

  function isInQuietHours(prefs: any) {
    try {
      const start = prefs?.quietHoursStart || "22:00";
      const end = prefs?.quietHoursEnd || "08:00";
      const tz = prefs?.timezone || "UTC";
      const nowStr = new Date().toLocaleTimeString("en-GB", { timeZone: tz, hour12: false, hour: "2-digit", minute: "2-digit" });
      const [nh, nm] = nowStr.split(":").map(Number);
      const [sh, sm] = start.split(":").map(Number);
      const [eh, em] = end.split(":").map(Number);
      const now = nh*60+nm, sMin = sh*60+sm, eMin = eh*60+em;
      if (sMin === eMin) return false;
      if (sMin < eMin) return now >= sMin && now < eMin;
      return now >= sMin || now < eMin; // overnight
    } catch { return false; }
  }

  function shouldNotifyStatus(status: string, prefs: any) {
    if (!prefs) return ["shipped","in_transit","out_for_delivery","delivered","exception","available_for_pickup"].includes(status);
    if (prefs.enabled === 0 || prefs.enabled === false) return false;
    if (isInQuietHours(prefs)) return false;
    const map: any = {
      shipped: !!prefs.notifyShipped,
      label_created: !!prefs.notifyMilestones,
      in_transit: !!prefs.notifyMilestones,
      out_for_delivery: !!prefs.notifyOutForDelivery,
      available_for_pickup: !!prefs.notifyOutForDelivery,
      delivered: !!prefs.notifyDelivered,
      exception: !!prefs.notifyException,
    };
    if (status in map) return map[status];
    return false;
  }

  // --- Tracking source credentials: values added in the app override .env ---
  const TRACKING_PROVIDERS = ["17track", "trackingmore", "fedex", "usps"] as const;

  function envCredential(provider: string) {
    switch (provider) {
      case "17track": return { apiKey: process.env.TRACKING_API_KEY || process.env["17TRACK_TOKEN"] || "" };
      case "trackingmore": return { apiKey: process.env.TRACKINGMORE_API_KEY || "" };
      case "fedex": return { clientId: process.env.FEDEX_CLIENT_ID || "", clientSecret: process.env.FEDEX_CLIENT_SECRET || "" };
      case "usps": return { clientId: process.env.USPS_CLIENT_ID || "", clientSecret: process.env.USPS_CLIENT_SECRET || "" };
      default: return {} as any;
    }
  }

  function dbCredential(provider: string): any {
    try {
      return get(db.prepare("SELECT * FROM ProviderCredential WHERE provider = ?"), provider);
    } catch { return null; }
  }

  function resolveCredential(provider: string) {
    const row = dbCredential(provider);
    if (row) {
      const apiKey = row.apiKey || "";
      const clientId = row.clientId || "";
      const clientSecret = row.clientSecret || "";
      return { apiKey, clientId, clientSecret, enabled: row.enabled !== 0, origin: "app" as "app" | "server" | null };
    }
    const env = envCredential(provider) as any;
    const configured = !!(env.apiKey || (env.clientId && env.clientSecret));
    return { apiKey: env.apiKey || "", clientId: env.clientId || "", clientSecret: env.clientSecret || "", enabled: configured, origin: configured ? ("server" as const) : null };
  }

  // --- Internal: fetch tracking and update package ---
  async function fetchTrackingAndUpdate(pkgId: string) {
    const pkgStmt = db.prepare("SELECT * FROM Package WHERE id = ?");
    const pkg = get(pkgStmt, pkgId);
    if (!pkg || pkg.isArchived) return;
    const previousStatus = pkg.status;

    const trackingNum = pkg.trackingNumberNormalized || pkg.trackingNumber || "";
    let events: any[] = [];
    let meta: any = {};
    let source = "none";
    const carrierText = `${pkg.carrierCode || ""} ${pkg.carrierName || ""}`.toLowerCase();
    const isUps = carrierText.includes("ups") || /^1Z[A-Z0-9]{16}$/i.test(trackingNum);
    const isFedex = carrierText.includes("fedex") || /^\d{12}$/.test(trackingNum) || /^\d{15}$/.test(trackingNum) || /^\d{20}$/.test(trackingNum) || /^96\d{18,20}$/.test(trackingNum);
    const isUsps = !isUps && !isFedex && (carrierText.includes("usps") || /^(94|92|93|95)\d{18,20}$/.test(trackingNum) || /^\d{20,22}$/.test(trackingNum) || /^420\d{27,31}$/.test(trackingNum) || /^9\d{15,21}$/.test(trackingNum));

    if (isUps) {
      try {
        const res = await fetchUpsTracking(trackingNum);
        events = res.events || [];
        meta = res.meta || {};
        source = "ups";
        console.log(`[track] ${trackingNum} via UPS direct: ${events.length} events, status=${meta.packageStatus || "?"}`);
      } catch (e: any) {
        console.error(`[track] UPS direct failed for ${trackingNum}, falling back to 17TRACK: ${normalizeUpsError(e)}`);
      }
    }

    const fedexCred = resolveCredential("fedex");
    if (!events.length && isFedex && fedexCred.enabled && fedexCred.clientId && fedexCred.clientSecret) {
      try {
        const res = await fetchFedexTracking(trackingNum);
        events = res.events || [];
        meta = res.meta || {};
        source = "fedex";
        console.log(`[track] ${trackingNum} via FedEx direct: ${events.length} events`);
      } catch (e: any) {
        console.error(`[track] FedEx direct failed for ${trackingNum}, falling back to 17TRACK: ${normalizeUpsError(e)}`);
      }
    }

    const uspsCred = resolveCredential("usps");
    if (!events.length && isUsps && uspsCred.enabled && uspsCred.clientId && uspsCred.clientSecret) {
      try {
        const res = await fetchUspsTracking(trackingNum);
        events = res.events || [];
        meta = res.meta || {};
        source = "usps";
        console.log(`[track] ${trackingNum} via USPS direct: ${events.length} events`);
      } catch (e: any) {
        console.error(`[track] USPS direct failed for ${trackingNum}, falling back to 17TRACK: ${normalizeUpsError(e)}`);
      }
    }

    // Aggregators: tried one by one, in order, until one returns events.
    type Aggregator = { name: string; fetch: (tn: string, hint: { carrierName?: string; carrierCode?: string }) => Promise<{ events: any[]; meta: any }> };
    const aggregators: Aggregator[] = [];
    const c17 = resolveCredential("17track");
    if (c17.enabled && c17.apiKey) aggregators.push({ name: "17track", fetch: (tn, hint) => fetch17TrackEvents(tn, c17.apiKey, hint) });
    const cTm = resolveCredential("trackingmore");
    if (cTm.enabled && cTm.apiKey) aggregators.push({ name: "trackingmore", fetch: (tn, hint) => fetchTrackingMoreEvents(tn, cTm.apiKey, hint) });
    // To add another aggregator (e.g. Ship24), implement a fetchX function and push it here.

    for (const agg of aggregators) {
      if (events.length) break;
      try {
        const res = await agg.fetch(trackingNum, { carrierName: pkg.carrierName, carrierCode: pkg.carrierCode });
        if ((res.events || []).length) {
          events = res.events;
          meta = res.meta || {};
          source = agg.name;
          console.log(`[track] ${trackingNum} via ${agg.name}: ${events.length} events`);
        }
      } catch (e) {
        console.error(`${agg.name} fetch failed`, e);
      }
    }

    // No fabricated/mock events. If no real source returned data, record the check and preserve last known status.
    if (!events.length) {
      db.prepare("UPDATE Package SET lastCheckedAt = datetime('now'), nextCheckAt = ? WHERE id = ?")
        .run(new Date(Date.now() + 6 * 60 * 60 * 1000).toISOString(), pkgId);
      console.log(`[track] ${trackingNum}: no live update (source=${source}, aggregators=${aggregators.length})`);
      return { updated: false, reason: "no_live_update", source };
    }

    for (const ev of events) {
      const occurredAt = ev.occurredAt || new Date().toISOString();
      const carrierStatusText = ev.carrierStatusText || "Update";
      const location = ev.location || null;
      const provider = ev.provider || (source === "17track" ? "17track" : source === "none" ? "mock" : source);
      const eventCheckStmt = db.prepare(
        "SELECT id FROM TrackingEvent WHERE packageId = ? AND occurredAt = ? AND carrierStatusText = ? AND ((location IS NULL AND ? IS NULL) OR location = ?)"
      );
      let existing = get(eventCheckStmt, [pkgId, occurredAt, carrierStatusText, location, location]);
      // Direct carrier data is canonical: if an aggregator already stored the same scan at the same time, merge into it.
      if (!existing && source === "ups") {
        existing = get(
          db.prepare("SELECT id FROM TrackingEvent WHERE packageId = ? AND occurredAt = ? ORDER BY CASE WHEN provider = 'ups' THEN 0 ELSE 1 END LIMIT 1"),
          [pkgId, occurredAt]
        );
      }

      if (!existing) {
        const eventId = uuidv4();
        const eventStmt = db.prepare(
          "INSERT INTO TrackingEvent (id, packageId, occurredAt, carrierStatusCode, carrierStatusText, location, normalizedStatus, provider, raw) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"
        );
        eventStmt.run(
          eventId,
          pkgId,
          occurredAt,
          ev.carrierStatusCode ?? null,
          carrierStatusText,
          location,
          ev.normalizedStatus || "unknown",
          provider,
          typeof ev.raw === "string" ? ev.raw : JSON.stringify(ev.raw ?? {})
        );
      } else if (source === "ups") {
        db.prepare("UPDATE TrackingEvent SET normalizedStatus = ?, carrierStatusCode = COALESCE(?, carrierStatusCode), carrierStatusText = ?, location = ?, provider = 'ups' WHERE id = ?")
          .run(ev.normalizedStatus || "unknown", ev.carrierStatusCode ?? null, carrierStatusText, location, existing.id);
      } else {
        db.prepare("UPDATE TrackingEvent SET normalizedStatus = ?, carrierStatusCode = COALESCE(?, carrierStatusCode) WHERE id = ?")
          .run(ev.normalizedStatus || "unknown", ev.carrierStatusCode ?? null, existing.id);
      }
    }

    const latestEventStmt = db.prepare(
      "SELECT normalizedStatus, carrierStatusText FROM TrackingEvent WHERE packageId = ? ORDER BY occurredAt DESC LIMIT 1"
    );
    const latest = get(latestEventStmt, pkgId);

    if (latest) {
      const next = computeNextCheck(latest.normalizedStatus);
      const updateStmt = db.prepare(
        "UPDATE Package SET status = ?, statusDetail = ?, etaAt = COALESCE(?, etaAt), carrierName = COALESCE(?, carrierName), carrierCode = COALESCE(?, carrierCode), trackingSource = COALESCE(?, trackingSource), lastCheckedAt = datetime('now'), nextCheckAt = ? WHERE id = ?"
      );
      updateStmt.run(latest.normalizedStatus, latest.carrierStatusText, meta.etaAt || null, meta.carrierName || null, meta.carrierCode || null, source === "none" ? null : source, next ? next.toISOString() : null, pkgId);

      if (previousStatus !== latest.normalizedStatus) {
        const prefs = get(db.prepare("SELECT * FROM NotificationPrefs WHERE userId = ?"), pkg.userId);
        if (shouldNotifyStatus(latest.normalizedStatus, prefs)) {
          const label = (pkg.title || pkg.trackingNumber || "Package");
          const statusLabel = latest.normalizedStatus.replace(/_/g, " ");
          await sendPushToUser(pkg.userId, "Package update", label + ": " + statusLabel, { packageId: pkgId, status: latest.normalizedStatus });
        }
      }
    } else {
      db.prepare("UPDATE Package SET etaAt = COALESCE(?, etaAt), carrierName = COALESCE(?, carrierName), carrierCode = COALESCE(?, carrierCode), trackingSource = COALESCE(?, trackingSource), lastCheckedAt = datetime('now'), nextCheckAt = ? WHERE id = ?")
        .run(meta.etaAt || null, meta.carrierName || null, meta.carrierCode || null, source === "none" ? null : source, new Date(Date.now() + 6*60*60*1000).toISOString(), pkgId);
    }
    return { updated: true, source, events: events.length };
  }

  function trackingUrlFor(carrierName: string, tracking: string, carrierCode?: string) {
    const c = `${carrierName || ""} ${carrierCode || ""}`.toLowerCase();
    const t = encodeURIComponent(tracking || "");
    if (!t) return null;
    if (c.includes("ups")) return `https://www.ups.com/track?tracknum=${t}`;
    if (c.includes("usps")) return `https://tools.usps.com/go/TrackConfirmAction?tLabels=${t}`;
    if (c.includes("fedex")) return `https://www.fedex.com/fedextrack/?trknbr=${t}`;
    if (c.includes("dhl")) return `https://www.dhl.com/us-en/home/tracking.html?tracking-id=${t}`;
    if (c.includes("amazon")) return `https://track.amazon.com/tracking/${t}`;
    return `https://t.17track.net/en#nums=${t}`;
  }

  function toIsoUtc(v?: string | null) {
    if (!v) return v ?? null;
    if (/[zZ]$|[+-]\d{2}:?\d{2}$/.test(v)) return v;
    const s = v.includes("T") ? v : v.replace(" ", "T");
    return s + "Z";
  }

  function withTrackingUrl(pkg: any) {
    if (!pkg) return pkg;
    return { ...pkg, trackingUrl: trackingUrlFor(pkg.carrierName || "", pkg.trackingNumber || "", pkg.carrierCode || "") };
  }

  function detectCarrier(tracking: string, carrierCodeHint?: string) {
    const t = (tracking || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
    const hint = (carrierCodeHint || "").toLowerCase();
    if (hint === "ups" || /^1Z[A-Z0-9]{16}$/.test(t)) return { carrierCode: "ups", carrierName: "UPS" };
    if (hint === "usps" || /^(94|92|93|95)\d{18,20}$/.test(t) || /^\d{20,22}$/.test(t) || /^420\d{27,31}$/.test(t)) return { carrierCode: "usps", carrierName: "USPS" };
    if (hint === "fedex" || /^\d{12}$/.test(t) || /^\d{15}$/.test(t) || /^\d{20}$/.test(t) || /^96\d{18,20}$/.test(t)) return { carrierCode: "fedex", carrierName: "FedEx" };
    if (hint === "dhl" || /^\d{10,11}$/.test(t) || /^JD\d+/.test(t)) return { carrierCode: "dhl", carrierName: "DHL" };
    if (hint === "amazon" || /^TBA\d{12,}$/.test(t)) return { carrierCode: "amazon", carrierName: "Amazon" };
    if (/^9\d{15,21}$/.test(t)) return { carrierCode: "usps", carrierName: "USPS" };
    return { carrierCode: hint || (t ? t.slice(0,2).toLowerCase() : ""), carrierName: "Unknown" };
  }

  // --- Direct carrier tracking: UPS (same live feed the UPS tracking site uses) ---
  const BROWSER_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

  function parseUpsActivityTime(a: any): string {
    // Preferred: exact UTC date/time from UPS, e.g. gmtDate "20261221", gmtTime "18:56:02".
    // Note: UPS's gmtTime is already UTC; gmtOffset describes the local zone (do NOT add it again).
    try {
      if (a?.gmtDate && a?.gmtTime) {
        const gd = String(a.gmtDate);
        const gt = String(a.gmtTime);
        const iso = `${gd.slice(0, 4)}-${gd.slice(4, 6)}-${gd.slice(6, 8)}T${gt}Z`;
        const d = new Date(iso);
        if (!Number.isNaN(d.getTime())) return d.toISOString();
      }
    } catch {}
    // Fallback: date "12/21/2026" + time "1:56 P.M." (US Central/Eastern offsets vary; use provided offset or -05:00)
    try {
      const dateStr = String(a?.date || "").trim();
      const timeStr = String(a?.time || "12:00 P.M.").trim();
      // Also accept ISO-ish dates
      if (/^\d{4}-\d{2}-\d{2}/.test(dateStr)) {
        const d = new Date(timeStr ? `${dateStr} ${timeStr}` : dateStr);
        if (!Number.isNaN(d.getTime())) return d.toISOString();
      }
      const m = dateStr.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
      const tm = timeStr.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(A\.?M\.?|P\.?M\.?)?$/i);
      if (m) {
        let hh = tm ? Number(tm[1]) : 12;
        const mm = tm ? Number(tm[2]) : 0;
        const ss = tm && tm[3] ? Number(tm[3]) : 0;
        const ap = (tm?.[4] || "").toUpperCase().replace(/\./g, "");
        if (ap === "PM" && hh < 12) hh += 12;
        if (ap === "AM" && hh === 12) hh = 0;
        const off = /^[+-]\d{2}:\d{2}$/.test(String(a?.gmtOffset || "")) ? String(a.gmtOffset) : "-05:00";
        const d = new Date(`${m[3]}-${m[1].padStart(2, "0")}-${m[2].padStart(2, "0")}T${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}:${String(ss).padStart(2, "0")}${off}`);
        if (!Number.isNaN(d.getTime())) return d.toISOString();
      }
    } catch {}
    return new Date().toISOString();
  }

  function cleanUpsText(input: string): string {
    return String(input || "")
      .replace(/&amp;/g, "&")
      .replace(/&#39;|&apos;/g, "'")
      .replace(/&quot;/g, '"')
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&nbsp;/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  function mapUpsTextStatus(input: string): string {
    const s = (input || "").toLowerCase();
    if (!s) return "unknown";
    if (s.includes("delivered") && !s.includes("attempt") && !s.includes("reschedul") && !s.includes("will be delivered") && !s.includes("scheduled") && !s.includes("out for delivery")) return "delivered";
    if (s.includes("out for delivery")) return "out_for_delivery";
    if (s.includes("available for pickup") || s.includes("ready for pickup") || s.includes("access point") || s.includes("held for pickup") || s.includes("hold for pickup") || s.includes("pickup point")) return "available_for_pickup";
    if (s.includes("returned to sender") || s.includes("returning to sender") || s.includes("return to sender")) return "returned";
    if (s.includes("shipper created a label") || s.includes("label created") || s.includes("order processed") || s.includes("billing information received") || s.includes("ready for ups")) return "label_created";
    if (s.includes("exception") || s.includes("delay") || s.includes("reschedul") || s.includes("attempt") || s.includes("unable") || s.includes("undeliver") || s.includes("damaged") || s.includes("hold") || s.includes("failed") || s.includes("not available") || s.includes("address")) return "exception";
    if (s.includes("on the way") || s.includes("in transit") || s.includes("loaded on delivery vehicle") || s.includes("departed") || s.includes("arrived") || s.includes("processing") || s.includes("origin scan") || s.includes("destination scan") || s.includes("picked up") || s.includes("we have your package") || s.includes("received")) return "in_transit";
    return "unknown";
  }

  function mapUpsPackageStatus(d: any): string {
    const candidates = [d?.packageStatus, d?.progressBarType, d?.currentMilestone?.name];
    for (const c of candidates) {
      const m = mapUpsTextStatus(String(c || ""));
      if (m !== "unknown") return m;
    }
    const key = String(d?.currentMilestone?.nameKey || "").toLowerCase();
    if (key.includes("delivered")) return "delivered";
    if (key.includes("outfordelivery")) return "out_for_delivery";
    if (key.includes("intransit")) return "in_transit";
    if (key.includes("orderreceived")) return "label_created";
    return "unknown";
  }

  function normalizeUpsError(err: any): string {
    const msg = err?.message || String(err);
    return msg.length > 200 ? msg.slice(0, 200) : msg;
  }

  async function fetchUpsTracking(trackingNum: string) {
    const tn = trackingNum.trim();
    if (!tn) throw new Error("missing tracking number");
    const pageUrl = `https://www.ups.com/track?loc=en_US&tracknum=${encodeURIComponent(tn)}`;

    // 1) Open the public tracking page to obtain the XSRF/session cookies the site itself uses.
    const pageRes = await fetch(pageUrl, {
      headers: {
        "User-Agent": BROWSER_UA,
        "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "en-US,en;q=0.9",
      },
      signal: AbortSignal.timeout(20000),
    });
    if (!pageRes.ok) throw new Error(`UPS page HTTP ${pageRes.status}`);
    const rawCookies: string[] = typeof (pageRes.headers as any).getSetCookie === "function"
      ? (pageRes.headers as any).getSetCookie()
      : [pageRes.headers.get("set-cookie")].filter(Boolean) as string[];
    const jar: Record<string, string> = {};
    for (const c of rawCookies) {
      const [kv] = String(c).split(";");
      const i = kv.indexOf("=");
      if (i > 0) jar[kv.slice(0, i).trim()] = kv.slice(i + 1).trim();
    }
    const cookieHeader = Object.entries(jar).map(([k, v]) => `${k}=${v}`).join("; ");
    const xsrf = decodeURIComponent(jar["X-XSRF-TOKEN-ST"] || jar["XSRF-TOKEN"] || jar["X-CSRF-TOKEN"] || "");
    if (!cookieHeader) throw new Error("UPS page returned no cookies");

    // 2) Ask UPS for live tracking details (the exact request the UPS tracking page makes).
    const body = {
      Locale: "en_US",
      TrackingNumber: [tn.toLowerCase()],
      isBarcodeScanned: false,
      Requester: "st",
      ClientUrl: `${pageUrl}&requester=ST/trackdetails`,
      returnToValue: "",
      AssociatedBcdnNumber: null,
    };
    const res = await fetch("https://webapis.ups.com/track/api/Track/GetStatus?loc=en_US", {
      method: "POST",
      headers: {
        "User-Agent": BROWSER_UA,
        "Accept": "application/json, text/plain, */*",
        "Accept-Language": "en-US,en;q=0.9",
        "Content-Type": "application/json",
        "Referer": `${pageUrl}&requester=ST/trackdetails`,
        "Origin": "https://www.ups.com",
        "Cookie": cookieHeader,
        ...(xsrf ? { "x-xsrf-token": xsrf } : {}),
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(20000),
    });
    if (!res.ok) throw new Error(`UPS tracking HTTP ${res.status}`);
    const json: any = await res.json().catch(() => null);
    const details = json?.trackDetails;
    if (!Array.isArray(details) || details.length === 0) throw new Error("UPS tracking returned no details");
    const d = details[0] || {};
    if (d?.errorCode || d?.errorText) throw new Error(`UPS tracking error: ${d.errorText || d.errorCode}`);
    if (String(d?.errorCode || "") === "0" && d?.errorText) throw new Error(`UPS tracking error: ${d.errorText}`);

    const activities: any[] = Array.isArray(d.shipmentProgressActivities) ? d.shipmentProgressActivities : [];
    const events: any[] = activities.map((a: any) => {
      let text = cleanUpsText(String(a?.activityScan || a?.milestoneName?.name || "UPS update")) || "UPS update";
      if (text.length > 2 && text === text.toUpperCase() && /[A-Z]/.test(text)) {
        text = text.charAt(0) + text.slice(1).toLowerCase();
      }
      let norm = mapUpsTextStatus(text);
      if (norm === "unknown" && a?.milestoneName?.name) norm = mapUpsTextStatus(String(a.milestoneName.name));
      if (norm === "unknown") {
        const key = String(a?.milestoneName?.nameKey || "").toLowerCase();
        if (key.includes("delivered")) norm = "delivered";
        else if (key.includes("outfordelivery")) norm = "out_for_delivery";
        else if (key.includes("intransit")) norm = "in_transit";
        else if (key.includes("orderreceived")) norm = "label_created";
      }
      return {
        occurredAt: parseUpsActivityTime(a),
        carrierStatusCode: a?.actCode ? String(a.actCode) : (d.packageStatusCode ? String(d.packageStatusCode) : null),
        carrierStatusText: text,
        location: a?.location ? String(a.location).trim() : null,
        normalizedStatus: norm,
        provider: "ups",
        raw: a,
      };
    });

    // Fallback to milestones if the activity feed is empty
    if (events.length === 0) {
      const milestones: any[] = Array.isArray(d.milestones) ? d.milestones : [];
      for (const m of milestones) {
        if (m?.isFuture) continue;
        const text = String(m?.name || "UPS update").trim();
        let norm = mapUpsTextStatus(text);
        if (norm === "unknown") {
          const key = String(m?.nameKey || "").toLowerCase();
          if (key.includes("delivered")) norm = "delivered";
          else if (key.includes("outfordelivery")) norm = "out_for_delivery";
          else if (key.includes("intransit")) norm = "in_transit";
          else if (key.includes("orderreceived")) norm = "label_created";
        }
        events.push({
          occurredAt: parseUpsActivityTime(m),
          carrierStatusCode: d.packageStatusCode ? String(d.packageStatusCode) : null,
          carrierStatusText: text,
          location: m?.location ? String(m.location).trim() : null,
          normalizedStatus: norm,
          provider: "ups",
          raw: m,
        });
      }
    }

    // UPS package-level status is authoritative for the newest event
    const pkgNorm = mapUpsPackageStatus(d);
    if (events.length > 0 && pkgNorm !== "unknown") {
      let newestIdx = 0;
      for (let i = 1; i < events.length; i++) {
        if (new Date(events[i].occurredAt).getTime() > new Date(events[newestIdx].occurredAt).getTime()) newestIdx = i;
      }
      events[newestIdx].normalizedStatus = pkgNorm;
    }
    for (const e of events) if (e.normalizedStatus === "unknown") e.normalizedStatus = "in_transit";

    const meta: any = { carrierName: "UPS", carrierCode: "ups", packageStatus: d.packageStatus || null };

    // ETA (if UPS provides a scheduled/estimated delivery date)
    let etaRaw = "";
    for (const k of Object.keys(d || {})) {
      if (/^(scheduled|estimated|expected).*date/i.test(k) || /^scheduleddelivery/i.test(k) || /^estimateddelivery/i.test(k)) {
        const v = (d as any)[k];
        if (typeof v === "string" && v.trim()) { etaRaw = v.trim(); break; }
        if (v && typeof v === "object") {
          const cand = v.date || v.value || v.deliveryDate || "";
          if (typeof cand === "string" && cand.trim()) { etaRaw = cand.trim(); break; }
        }
      }
    }
    if (!etaRaw) {
      const future = (Array.isArray(d.milestones) ? d.milestones : []).find((m: any) => m?.isFuture && m?.date);
      if (future) etaRaw = `${future.date} ${future.time || ""}`.trim();
    }
    if (etaRaw) {
      const parsedIso = parseUpsActivityTime({ date: etaRaw, time: "", gmtOffset: "-05:00" });
      if (parsedIso) meta.etaAt = parsedIso;
    }

    const seen = new Set<string>();
    const deduped = events.filter((e) => {
      const k = e.occurredAt + "|" + e.carrierStatusText + "|" + (e.location || "");
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
    return { events: deduped, meta };
  }

  // --- Direct carrier tracking: FedEx (official API; requires FEDEX_CLIENT_ID/SECRET) ---
  let fedexTokenCache: { token: string; exp: number } | null = null;
  async function getFedexToken(base = "https://apis.fedex.com"): Promise<string> {
    const now = Date.now();
    if (fedexTokenCache && fedexTokenCache.exp > now + 60_000 && (fedexTokenCache as any).base === base) return fedexTokenCache.token;
    const fedexCreds = resolveCredential("fedex");
    const id = fedexCreds.clientId;
    const secret = fedexCreds.clientSecret;
    if (!id || !secret) throw new Error("FedEx credentials missing");
    const res = await fetch(`${base}/oauth/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "client_credentials", client_id: id, client_secret: secret }).toString(),
      signal: AbortSignal.timeout(20000),
    });
    if (!res.ok) throw new Error(`FedEx oauth HTTP ${res.status}`);
    const json: any = await res.json().catch(() => ({}));
    const token = json?.access_token;
    if (!token) throw new Error("FedEx oauth missing access_token");
    fedexTokenCache = { token, exp: now + (Number(json.expires_in || 3600) * 1000), base } as any;
    return token;
  }

  function mapFedexStatus(text: string): string {
    const s = (text || "").toLowerCase();
    if (!s) return "unknown";
    if (s.includes("delivered") && !s.includes("not")) return "delivered";
    if (s.includes("out for delivery") || s.includes("on fedex vehicle")) return "out_for_delivery";
    if (s.includes("pickup") || s.includes("ready for pickup")) return "available_for_pickup";
    if (s.includes("return")) return "returned";
    if (s.includes("label") || s.includes("shipment information sent") || s.includes("picked up")) return s.includes("picked up") ? "in_transit" : "label_created";
    if (s.includes("exception") || s.includes("delay") || s.includes("cancel")) return "exception";
    if (s.includes("transit") || s.includes("departed") || s.includes("arrived") || s.includes("in progress")) return "in_transit";
    return "unknown";
  }

  async function fetchFedexTracking(trackingNum: string) {
    // Only the production endpoint is used. The FedEx sandbox returns sample/test data,
    // which must never be shown as real package status.
    const base = (process.env.FEDEX_API_BASE || "https://apis.fedex.com").trim().replace(/\/+$/, "");
    const token = await getFedexToken(base);
    const body = { includeDetailedScans: true, trackingInfo: [{ trackingNumberInfo: { trackingNumber: trackingNum } }] };
    const res = await fetch(`${base}/track/v1/trackingnumbers`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Authorization": `Bearer ${token}`, "X-locale": "en_US" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(20000),
    });
    if (!res.ok) throw new Error(`FedEx track HTTP ${res.status}`);
    const json: any = await res.json().catch(() => ({}));
    const result = parseFedexTrackResponse(json);
    if (!result) throw new Error("FedEx track response had no events");
    return result;
  }

  function parseFedexTrackResponse(json: any) {
    const results = json?.output?.completeTrackResults?.[0]?.trackResults || json?.output?.completeTrackResults || [];
    const track = Array.isArray(results) ? (results[0]?.trackResults?.[0] || results[0]) : results;
    const scans = track?.scanEvents || track?.dateAndTimes || [];
    const events: any[] = (Array.isArray(scans) ? scans : []).map((ev: any) => {
      const text = cleanUpsText(ev?.eventDescription || ev?.statusDetail || ev?.eventType || "FedEx update");
      const when = ev?.date || ev?.actDeliveryDt || new Date().toISOString();
      const loc = [ev?.scanLocation?.city, ev?.scanLocation?.stateOrProvinceCode, ev?.scanLocation?.countryCode].filter(Boolean).join(", ") || ev?.scanLocation?.postalCode || null;
      const norm = mapFedexStatus(ev?.derivedStatus || text);
      return { occurredAt: new Date(when).toISOString(), carrierStatusCode: ev?.eventType || null, carrierStatusText: text, location: loc, normalizedStatus: norm === "unknown" ? mapUpsTextStatus(text) : norm, provider: "fedex", raw: ev };
    }).filter((e: any) => !Number.isNaN(new Date(e.occurredAt).getTime()));

    const latest = track?.latestStatusDetail || track?.latestStatus || {};
    const meta: any = { carrierName: "FedEx", carrierCode: "fedex" };
    const est = track?.dateAndTimes?.find((d: any) => /estimatedDelivery|delivery/i.test(d?.type || ""))?.dateTime || track?.estimatedDeliveryTimeWindow?.window?.begins;
    if (est) { const d = new Date(est); if (!Number.isNaN(d.getTime())) meta.etaAt = d.toISOString(); }
    if (events.length === 0 && latest?.description) {
      const norm = mapFedexStatus(latest?.derivedCode || latest?.statusByLocale || latest?.description);
      events.push({ occurredAt: new Date().toISOString(), carrierStatusCode: latest?.derivedCode || null, carrierStatusText: cleanUpsText(latest.description), location: null, normalizedStatus: norm, provider: "fedex", raw: latest });
    }
    if (events.length === 0) return null;
    return { events, meta };
  }

  // --- Direct carrier tracking: USPS (official API; requires USPS_CLIENT_ID/SECRET) ---
  let uspsTokenCache: { token: string; exp: number } | null = null;
  async function getUspsToken(): Promise<string> {
    const now = Date.now();
    if (uspsTokenCache && uspsTokenCache.exp > now + 60_000) return uspsTokenCache.token;
    const uspsCreds = resolveCredential("usps");
    const id = uspsCreds.clientId;
    const secret = uspsCreds.clientSecret;
    if (!id || !secret) throw new Error("USPS credentials missing");
    // USPS OAuth2 (developers.usps.com) - client_credentials
    const res = await fetch("https://apis.usps.com/oauth2/v3/token", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ grant_type: "client_credentials", client_id: id, client_secret: secret }),
      signal: AbortSignal.timeout(20000),
    });
    if (!res.ok) throw new Error(`USPS oauth HTTP ${res.status}`);
    const json: any = await res.json().catch(() => ({}));
    const token = json?.access_token;
    if (!token) throw new Error("USPS oauth missing access_token");
    uspsTokenCache = { token, exp: now + (Number(json.expires_in || 3600) * 1000) };
    return token;
  }

  function mapUspsStatus(text: string): string {
    const s = (text || "").toLowerCase();
    if (!s) return "unknown";
    if (s.includes("delivered")) return "delivered";
    if (s.includes("out for delivery")) return "out_for_delivery";
    if (s.includes("available for pickup") || s.includes("ready for pickup")) return "available_for_pickup";
    if (s.includes("return")) return "returned";
    if (s.includes("label created") || s.includes("pre-shipment") || s.includes("shipping label")) return "label_created";
    if (s.includes("alert") || s.includes("exception") || s.includes("delay")) return "exception";
    if (s.includes("in transit") || s.includes("arrived") || s.includes("departed") || s.includes("accepted") || s.includes("moving through")) return "in_transit";
    return "unknown";
  }

  async function fetchUspsTracking(trackingNum: string) {
    const token = await getUspsToken();
    // USPS Tracking API v3 (developers.usps.com)
    const res = await fetch(`https://apis.usps.com/tracking/v3/tracking/${encodeURIComponent(trackingNum)}`, {
      headers: { "Authorization": `Bearer ${token}`, "Accept": "application/json" },
      signal: AbortSignal.timeout(20000),
    });
    if (!res.ok) throw new Error(`USPS track HTTP ${res.status}`);
    const json: any = await res.json().catch(() => ({}));
    const scanEvents = json?.trackingEvents || json?.scanEvents || json?.TrackingEvents || [];
    const events: any[] = (Array.isArray(scanEvents) ? scanEvents : []).map((ev: any) => {
      const text = cleanUpsText(ev?.eventType || ev?.eventDescription || ev?.status || ev?.scanEventType || "USPS update");
      const when = ev?.eventTimestamp || ev?.eventDate || ev?.date || ev?.GMTDate || new Date().toISOString();
      const loc = [ev?.eventCity, ev?.eventState, ev?.eventZIP].filter(Boolean).join(", ") || ev?.location || null;
      return { occurredAt: new Date(when).toISOString(), carrierStatusCode: ev?.eventCode || null, carrierStatusText: text, location: loc || null, normalizedStatus: mapUspsStatus(text), provider: "usps", raw: ev };
    }).filter((e: any) => !Number.isNaN(new Date(e.occurredAt).getTime()));
    const meta: any = { carrierName: "USPS", carrierCode: "usps" };
    const est = json?.expectedDeliveryDate || json?.predictedDeliveryDate;
    if (est) { const d = new Date(est); if (!Number.isNaN(d.getTime())) meta.etaAt = d.toISOString(); }
    return { events, meta };
  }

  function map17TrackStatus(status: string): { normalized: string; detail: string } {
    const s = (status || "").toLowerCase();
    if (s.includes("notfound") || s === "not_found" || s === "not found") return { normalized: "not_found", detail: "Not found yet" };
    if (s.includes("inforeceived") || s.includes("info received")) return { normalized: "label_created", detail: "Label created / info received" };
    if (s.includes("outfordelivery") || s.includes("out for delivery") || s.includes("on the way") || s.includes("loaded on delivery vehicle")) return { normalized: "out_for_delivery", detail: "Out for delivery" };
    if (s.includes("availableforpickup") || s.includes("pickup")) return { normalized: "available_for_pickup", detail: "Available for pickup" };
    if (s.includes("delivered")) return { normalized: "delivered", detail: "Delivered" };
    if (s.includes("undelivered") || s.includes("exception") || s.includes("alert") || s.includes("expired") || s.includes("failed") || s.includes("failure") || s.includes("attempt")) return { normalized: "exception", detail: status || "Delivery issue" };
    if (s.includes("intransit") || s.includes("in transit") || s.includes("transit") || s.includes("arrived") || s.includes("departed") || s.includes("processing")) return { normalized: "in_transit", detail: "In transit" };
    return { normalized: "unknown", detail: status || "Tracking update" };
  }

  function carrierTo17Track(carrierName?: string, carrierCode?: string): number | undefined {
    const s = `${carrierCode || ""} ${carrierName || ""}`.toLowerCase();
    if (s.includes("ups")) return 100002;
    if (s.includes("fedex")) return 100003;
    if (s.includes("usps")) return 21051;
    if (s.includes("dhl")) return 100001;
    if (s.includes("amazon")) return 100143;
    return undefined;
  }

  async function fetch17TrackEvents(trackingNum: string, key: string, carrierHint?: { carrierName?: string; carrierCode?: string }) {
    const headers = { "Content-Type": "application/json", "17token": key };
    const carrier = carrierTo17Track(carrierHint?.carrierName, carrierHint?.carrierCode);
    const item: any = { number: trackingNum };
    if (carrier) item.carrier = carrier;
    const body = JSON.stringify([item]);
    try {
      const regRes = await fetch("https://api.17track.net/track/v2.2/register", { method: "POST", headers, body });
      const regJson: any = await regRes.json().catch(() => null);
      const rejectedReg = regJson?.data?.rejected || [];
      // If register rejected because carrier not detected but we didn't send one, or for other reasons, log it.
      if (rejectedReg.length > 0) {
        const code = rejectedReg[0]?.error?.code;
        // -18019901 = already registered (fine), -18019902 = not registered (we'll still try gettrackinfo)
        if (code !== -18019901) console.log("17track register note", JSON.stringify(rejectedReg).slice(0, 400));
      }
    } catch (e) {
      // ignore
    }
    const res = await fetch("https://api.17track.net/track/v2.2/gettrackinfo", { method: "POST", headers, body });
    const json: any = await res.json().catch(() => ({}));
    const accepted = json?.data?.accepted || [];
    const rejected = json?.data?.rejected || [];
    const events: any[] = [];
    const meta: any = {};

    for (const item of accepted) {
      const ti = item?.track_info || item?.track || {};
      const providers = ti?.tracking?.providers || [];
      const p0 = providers?.[0]?.provider;
      if (p0?.name && !meta.carrierName) meta.carrierName = p0.name;
      if (p0?.key && !meta.carrierCode) meta.carrierCode = String(p0.key);

      // ETA
      const ed = ti?.time_metrics?.estimated_delivery_date;
      const etaRaw = (typeof ed === "string" ? ed : (ed?.to || ed?.from || null));
      if (etaRaw && !meta.etaAt) {
        const d = new Date(etaRaw);
        if (!Number.isNaN(d.getTime())) meta.etaAt = d.toISOString();
      }

      let rawEvents: any[] = [];
      for (const p of providers) {
        const evs = p?.events || [];
        for (const ev of evs) rawEvents.push({ ev, provider: "17track" });
      }
      if (rawEvents.length === 0) {
        const latestStatus = ti?.latest_status?.status || ti?.latest_event?.status || "";
        const latestEvent = ti?.latest_event || {};
        if (latestStatus || latestEvent?.description) {
          rawEvents.push({ ev: { time_iso: latestEvent?.time_iso || latestEvent?.time_utc || new Date().toISOString(), description: latestEvent?.description || latestStatus, location: latestEvent?.location || "", sub_status: latestStatus }, provider: "17track" });
        }
      }
      for (const { ev, provider } of rawEvents) {
        const desc = ev?.description || ev?.content || ev?.stage || "Tracking update";
        const location = ev?.location || [ev?.city, ev?.state, ev?.country].filter(Boolean).join(", ") || "";
        const when = ev?.time_iso || ev?.time_utc || ev?.time_raw?.date || new Date().toISOString();
        const statusKey = ev?.sub_status || ev?.stage || ti?.latest_status?.status || desc;
        const mapped = map17TrackStatus(String(statusKey || desc));
        const mappedDesc = map17TrackStatus(String(desc));
        const finalMapped = (mappedDesc.normalized !== "unknown" ? mappedDesc : mapped);
        events.push({
          occurredAt: new Date(when).toISOString(),
          carrierStatusCode: String(statusKey || ""),
          carrierStatusText: desc,
          location: location || null,
          normalizedStatus: finalMapped.normalized,
          provider,
          raw: ev,
        });
      }
    }

    if (events.length === 0 && rejected.length > 0) {
      console.log("17track rejected", JSON.stringify(rejected).slice(0,500));
    }

    const seen = new Set<string>();
    const deduped = events.filter(e => {
      const k = e.occurredAt + "|" + e.carrierStatusText + "|" + (e.location||"");
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
    return { events: deduped, meta };
  }

  function carrierToCourierCode(carrierName?: string, carrierCode?: string): string | undefined {
    const s = `${carrierCode || ""} ${carrierName || ""}`.toLowerCase();
    if (s.includes("ups")) return "ups";
    if (s.includes("fedex")) return "fedex";
    if (s.includes("usps")) return "usps";
    if (s.includes("dhl")) return "dhl";
    if (s.includes("amazon")) return "amazon";
    return undefined;
  }

  // TrackingMore aggregator (only used when TRACKINGMORE_API_KEY is set).
  async function fetchTrackingMoreEvents(trackingNum: string, key: string, hint?: { carrierName?: string; carrierCode?: string }) {
    const headers = { "Content-Type": "application/json", "Tracking-Api-Key": key };
    const courier = carrierToCourierCode(hint?.carrierName, hint?.carrierCode);
    try {
      await fetch("https://api.trackingmore.com/v4/trackings/create", {
        method: "POST",
        headers,
        body: JSON.stringify({ tracking_number: trackingNum, ...(courier ? { courier_code: courier } : {}) }),
      });
    } catch (e) {
      // already registered / ignore
    }
    const res = await fetch(`https://api.trackingmore.com/v4/trackings/get?tracking_numbers=${encodeURIComponent(trackingNum)}`, { headers });
    const json: any = await res.json().catch(() => ({}));
    const rows = Array.isArray(json?.data) ? json.data : json?.data ? [json.data] : [];
    const row = rows[0];
    if (!row) return { events: [], meta: {} };
    const infos = [...(row?.origin_info?.trackinfo || []), ...(row?.destination_info?.trackinfo || [])];
    const events = infos.map((ev: any) => {
      const text = cleanUpsText(ev?.Details || ev?.StatusDescription || "Tracking update");
      const when = ev?.Date || new Date().toISOString();
      const mapped = map17TrackStatus(String(row?.status || ev?.StatusDescription || text));
      return {
        occurredAt: new Date(when).toISOString(),
        carrierStatusCode: ev?.checkpoint_status || null,
        carrierStatusText: text,
        location: ev?.Location || null,
        normalizedStatus: mapped.normalized === "unknown" ? mapUpsTextStatus(text) : mapped.normalized,
        provider: "trackingmore",
        raw: ev,
      };
    }).filter((e: any) => !Number.isNaN(new Date(e.occurredAt).getTime()));
    const meta: any = { carrierName: row?.courier_code ? String(row.courier_code).toUpperCase() : hint?.carrierName, carrierCode: row?.courier_code || hint?.carrierCode };
    return { events, meta };
  }

  function computeNextCheck(status: string) {
    const now = new Date();
    switch (status) {
      case "out_for_delivery":
        return new Date(now.getTime() + 10 * 60 * 1000);
      case "available_for_pickup":
        return new Date(now.getTime() + 30 * 60 * 1000);
      case "in_transit":
        return new Date(now.getTime() + 45 * 60 * 1000);
      case "ordered":
      case "label_created":
        return new Date(now.getTime() + 2 * 60 * 60 * 1000);
      case "exception":
        return new Date(now.getTime() + 60 * 60 * 1000);
      case "delivered":
      case "returned":
        return null;
      default:
        return new Date(now.getTime() + 3 * 60 * 60 * 1000);
    }
  }

  // Background refresher: keeps active packages close to the carrier's latest status.
  // Runs while the API is up; due times come from nextCheckAt (tighter for out-for-delivery / in transit).
  let pollerRunning = false;
  const pollerTimer = setInterval(async () => {
    if (pollerRunning) return;
    pollerRunning = true;
    try {
      const due = all(db.prepare(
        `SELECT id FROM Package
         WHERE isArchived = 0 AND status NOT IN ('delivered','returned')
           AND (nextCheckAt IS NULL OR datetime(nextCheckAt) <= datetime('now'))
         ORDER BY datetime(COALESCE(nextCheckAt, '1970-01-01')) ASC LIMIT 3`
      )) as any[];
      for (const row of due) {
        try { await fetchTrackingAndUpdate(row.id); } catch (e) { console.error("background refresh failed", row.id, e); }
      }
    } catch (e) {
      console.error("background poller error", e);
    } finally {
      pollerRunning = false;
    }
  }, 60_000);
  (pollerTimer as any).unref?.();

  // Start server
  const port = process.env.PORT ? Number(process.env.PORT) : 3000;
  await fastify.listen({ port, host: "0.0.0.0" });
  fastify.log.info(`API running at http://0.0.0.0:${port}`);
}

// Run the server
main().catch((err) => {
  console.error(err);
  process.exit(1);
});
