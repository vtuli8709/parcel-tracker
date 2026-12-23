const Database = require('better-sqlite3');
const db = new Database('./api.db', { readonly: false });

db.exec(`
CREATE TABLE IF NOT EXISTS Users (
  id TEXT PRIMARY KEY,
  email TEXT UNIQUE,
  displayName TEXT,
  plan TEXT DEFAULT "free",
  createdAt TEXT,
  updatedAt TEXT
)
`);

db.exec(`
CREATE TABLE IF NOT EXISTS Package (
  id TEXT PRIMARY KEY,
  userId TEXT,
  trackingNumber TEXT UNIQUE,
  trackingNumberNormalized TEXT UNIQUE,
  carrier TEXT DEFAULT "",
  status TEXT,
  title TEXT,
  retailer TEXT DEFAULT "other",
  source TEXT
)
`);

db.exec(`
CREATE TABLE IF NOT EXISTS TrackingEvent (
  id TEXT PRIMARY KEY,
  packageId TEXT,
  status TEXT,
  location TEXT,
  occurredAt TEXT,
  provider TEXT,
  raw TEXT
`)
`);

db.exec(`
CREATE TABLE IF NOT EXISTS NotificationPrefs (
  userId TEXT PRIMARY KEY,
  enabled INTEGER DEFAULT 1,
  notifyShipped INTEGER DEFAULT 1,
  notifyOutForDelivery INTEGER DEFAULT 1,
  notifyDelivered INTEGER DEFAULT 1,
  notifyException INTEGER DEFAULT 1,
  notifyMilestones INTEGER DEFAULT 1,
  quietHoursStart TEXT DEFAULT "22:00",
  quietHoursEnd TEXT DEFAULT "08:00",
  timezone TEXT DEFAULT "UTC"
`)
`);

db.exec(`
CREATE TABLE IF NOT EXISTS Device (
  id TEXT PRIMARY KEY,
  userId TEXT UNIQUE,
  expoPushToken TEXT UNIQUE,
  platform TEXT DEFAULT "ios",
  lastSeenAt TEXT
`)
`);

db.exec(`
CREATE TABLE IF NOT EXISTS PackageCheck (
  packageId TEXT PRIMARY KEY,
  nextCheckAt TEXT,
  lastCheckedAt TEXT
`)
`);

console.log('Database initialized successfully');
db.close();