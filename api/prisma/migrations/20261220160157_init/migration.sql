-- CreateTable
CREATE TABLE "Users" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "email" TEXT NOT NULL,
    "displayName" TEXT,
    "plan" TEXT NOT NULL DEFAULT 'free',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "Devices" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL,
    "expoPushToken" TEXT NOT NULL,
    "platform" TEXT NOT NULL DEFAULT 'ios',
    "lastSeenAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Devices_userId_fkey" FOREIGN KEY ("userId") REFERENCES "Users" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "EmailConnections" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL,
    "provider" TEXT NOT NULL DEFAULT 'gmail',
    "emailAddress" TEXT NOT NULL,
    "accessTokenEnc" TEXT NOT NULL,
    "refreshTokenEnc" TEXT NOT NULL,
    "scopes" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'active',
    "lastSyncAt" DATETIME,
    "syncCursor" TEXT,
    "createdAt" DATETIME NOT NULL,
    CONSTRAINT "EmailConnections_userId_fkey" FOREIGN KEY ("userId") REFERENCES "Users" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "Package" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL,
    "title" TEXT,
    "retailer" TEXT DEFAULT 'other',
    "orderNumber" TEXT,
    "trackingNumber" TEXT,
    "trackingNumberNormalized" TEXT,
    "carrierCode" TEXT DEFAULT '',
    "carrierName" TEXT DEFAULT '',
    "status" TEXT NOT NULL,
    "statusDetail" TEXT,
    "etaAt" DATETIME,
    "shippedAt" DATETIME,
    "deliveredAt" DATETIME,
    "source" TEXT NOT NULL,
    "sourceMeta" TEXT,
    "lastProviderPayload" TEXT,
    "lastCheckedAt" DATETIME,
    "nextCheckAt" DATETIME,
    "isArchived" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" DATETIME NOT NULL,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "Package_userId_fkey" FOREIGN KEY ("userId") REFERENCES "Users" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "TrackingEvents" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "packageId" TEXT NOT NULL,
    "occurredAt" DATETIME NOT NULL,
    "carrierStatusCode" TEXT,
    "carrierStatusText" TEXT NOT NULL,
    "location" TEXT,
    "normalizedStatus" TEXT NOT NULL,
    "provider" TEXT,
    "raw" TEXT,
    "createdAt" DATETIME NOT NULL,
    CONSTRAINT "TrackingEvents_packageId_fkey" FOREIGN KEY ("packageId") REFERENCES "Package" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "NotificationPrefs" (
    "userId" TEXT NOT NULL PRIMARY KEY,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "notifyShipped" BOOLEAN NOT NULL DEFAULT true,
    "notifyOutForDelivery" BOOLEAN NOT NULL DEFAULT true,
    "notifyDelivered" BOOLEAN NOT NULL DEFAULT true,
    "notifyException" BOOLEAN NOT NULL DEFAULT true,
    "notifyMilestones" BOOLEAN NOT NULL DEFAULT true,
    "quietHoursStart" TEXT NOT NULL DEFAULT '22:00',
    "quietHoursEnd" TEXT NOT NULL DEFAULT '08:00',
    "timezone" TEXT NOT NULL DEFAULT 'UTC',
    CONSTRAINT "NotificationPrefs_userId_fkey" FOREIGN KEY ("userId") REFERENCES "Users" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "PackageChecks" (
    "packageId" TEXT NOT NULL PRIMARY KEY,
    "nextCheckAt" DATETIME NOT NULL,
    "lastCheckedAt" DATETIME NOT NULL
);

-- CreateIndex
CREATE UNIQUE INDEX "Users_email_key" ON "Users"("email");

-- CreateIndex
CREATE UNIQUE INDEX "Devices_userId_key" ON "Devices"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "Devices_expoPushToken_key" ON "Devices"("expoPushToken");

-- CreateIndex
CREATE UNIQUE INDEX "Package_trackingNumber_key" ON "Package"("trackingNumber");

-- CreateIndex
CREATE UNIQUE INDEX "Package_trackingNumberNormalized_key" ON "Package"("trackingNumberNormalized");

-- CreateIndex
CREATE UNIQUE INDEX "TrackingEvents_packageId_occurredAt_carrierStatusText_location_key" ON "TrackingEvents"("packageId", "occurredAt", "carrierStatusText", "location");

-- CreateIndex
CREATE UNIQUE INDEX "PackageChecks_packageId_key" ON "PackageChecks"("packageId");
