-- CreateEnum
CREATE TYPE "Role" AS ENUM ('ADMIN', 'OPERATOR', 'VIEWER');

-- CreateEnum
CREATE TYPE "SyncStatus" AS ENUM ('PENDING', 'SYNCED', 'ERROR');

-- CreateEnum
CREATE TYPE "AccessEventResult" AS ENUM ('GRANTED', 'DENIED', 'ALARM', 'UNKNOWN');

-- CreateTable
CREATE TABLE "User" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "username" TEXT NOT NULL,
    "passwordHash" TEXT NOT NULL,
    "role" "Role" NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "User_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Device" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "location" TEXT,
    "ip" TEXT NOT NULL,
    "port" INTEGER NOT NULL DEFAULT 80,
    "username" TEXT NOT NULL,
    "passwordEncrypted" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "lastSeenAt" TIMESTAMP(3),
    "lastSyncAt" TIMESTAMP(3),
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Device_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Person" (
    "id" UUID NOT NULL,
    "employeeNo" TEXT NOT NULL,
    "firstName" TEXT NOT NULL,
    "lastName" TEXT NOT NULL,
    "document" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Person_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Card" (
    "id" UUID NOT NULL,
    "personId" UUID NOT NULL,
    "cardNo" TEXT NOT NULL,
    "cardNoNormalized" TEXT NOT NULL,
    "type" TEXT NOT NULL DEFAULT 'mifare',
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Card_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AccessSchedule" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,

    CONSTRAINT "AccessSchedule_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AccessScheduleWindow" (
    "id" UUID NOT NULL,
    "scheduleId" UUID NOT NULL,
    "dayOfWeek" INTEGER NOT NULL,
    "startTime" TEXT NOT NULL,
    "endTime" TEXT NOT NULL,

    CONSTRAINT "AccessScheduleWindow_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AccessRule" (
    "id" UUID NOT NULL,
    "personId" UUID NOT NULL,
    "deviceId" UUID NOT NULL,
    "scheduleId" UUID NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "AccessRule_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PersonDeviceSync" (
    "id" UUID NOT NULL,
    "personId" UUID NOT NULL,
    "deviceId" UUID NOT NULL,
    "status" "SyncStatus" NOT NULL,
    "lastSyncAt" TIMESTAMP(3),
    "lastError" TEXT,
    "payloadHash" TEXT,

    CONSTRAINT "PersonDeviceSync_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AccessEvent" (
    "id" UUID NOT NULL,
    "deviceId" UUID NOT NULL,
    "personId" UUID,
    "cardNo" TEXT,
    "eventTime" TIMESTAMP(3) NOT NULL,
    "eventType" TEXT NOT NULL,
    "eventCode" TEXT,
    "door" TEXT,
    "verifyMode" TEXT,
    "result" "AccessEventResult" NOT NULL,
    "rawPayload" JSONB NOT NULL,
    "dedupeKey" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AccessEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AuditLog" (
    "id" UUID NOT NULL,
    "actorUserId" UUID,
    "action" TEXT NOT NULL,
    "entity" TEXT NOT NULL,
    "entityId" TEXT,
    "detail" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AuditLog_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "User_username_key" ON "User"("username");

-- CreateIndex
CREATE UNIQUE INDEX "Person_employeeNo_key" ON "Person"("employeeNo");

-- CreateIndex
CREATE UNIQUE INDEX "Card_cardNoNormalized_key" ON "Card"("cardNoNormalized");

-- CreateIndex
CREATE INDEX "Card_personId_idx" ON "Card"("personId");

-- CreateIndex
CREATE UNIQUE INDEX "AccessSchedule_name_key" ON "AccessSchedule"("name");

-- CreateIndex
CREATE INDEX "AccessScheduleWindow_scheduleId_idx" ON "AccessScheduleWindow"("scheduleId");

-- CreateIndex
CREATE INDEX "AccessRule_deviceId_idx" ON "AccessRule"("deviceId");

-- CreateIndex
CREATE INDEX "AccessRule_scheduleId_idx" ON "AccessRule"("scheduleId");

-- CreateIndex
CREATE UNIQUE INDEX "AccessRule_personId_deviceId_key" ON "AccessRule"("personId", "deviceId");

-- CreateIndex
CREATE INDEX "PersonDeviceSync_deviceId_status_idx" ON "PersonDeviceSync"("deviceId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "PersonDeviceSync_personId_deviceId_key" ON "PersonDeviceSync"("personId", "deviceId");

-- CreateIndex
CREATE UNIQUE INDEX "AccessEvent_dedupeKey_key" ON "AccessEvent"("dedupeKey");

-- CreateIndex
CREATE INDEX "AccessEvent_eventTime_idx" ON "AccessEvent"("eventTime");

-- CreateIndex
CREATE INDEX "AccessEvent_deviceId_eventTime_idx" ON "AccessEvent"("deviceId", "eventTime");

-- CreateIndex
CREATE INDEX "AccessEvent_personId_eventTime_idx" ON "AccessEvent"("personId", "eventTime");

-- CreateIndex
CREATE INDEX "AuditLog_entity_entityId_idx" ON "AuditLog"("entity", "entityId");

-- CreateIndex
CREATE INDEX "AuditLog_createdAt_idx" ON "AuditLog"("createdAt");

-- AddForeignKey
ALTER TABLE "Card" ADD CONSTRAINT "Card_personId_fkey" FOREIGN KEY ("personId") REFERENCES "Person"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AccessScheduleWindow" ADD CONSTRAINT "AccessScheduleWindow_scheduleId_fkey" FOREIGN KEY ("scheduleId") REFERENCES "AccessSchedule"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AccessRule" ADD CONSTRAINT "AccessRule_personId_fkey" FOREIGN KEY ("personId") REFERENCES "Person"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AccessRule" ADD CONSTRAINT "AccessRule_deviceId_fkey" FOREIGN KEY ("deviceId") REFERENCES "Device"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AccessRule" ADD CONSTRAINT "AccessRule_scheduleId_fkey" FOREIGN KEY ("scheduleId") REFERENCES "AccessSchedule"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PersonDeviceSync" ADD CONSTRAINT "PersonDeviceSync_personId_fkey" FOREIGN KEY ("personId") REFERENCES "Person"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PersonDeviceSync" ADD CONSTRAINT "PersonDeviceSync_deviceId_fkey" FOREIGN KEY ("deviceId") REFERENCES "Device"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AccessEvent" ADD CONSTRAINT "AccessEvent_deviceId_fkey" FOREIGN KEY ("deviceId") REFERENCES "Device"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AccessEvent" ADD CONSTRAINT "AccessEvent_personId_fkey" FOREIGN KEY ("personId") REFERENCES "Person"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuditLog" ADD CONSTRAINT "AuditLog_actorUserId_fkey" FOREIGN KEY ("actorUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

