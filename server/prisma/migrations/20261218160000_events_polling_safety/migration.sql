-- Prior classifications used an unverified mapping. Retain vendor codes and
-- payload, but do not expose these classifications as facts.
UPDATE "AccessEvent" SET "result" = 'UNKNOWN' WHERE "result" <> 'UNKNOWN';

ALTER TABLE "Device" ADD COLUMN "eventSearchStartAt" TIMESTAMP(3);
ALTER TABLE "Device" ADD COLUMN "eventSearchEndAt" TIMESTAMP(3),
                     ADD COLUMN "eventSearchId" TEXT,
                     ADD COLUMN "eventSearchPosition" INTEGER NOT NULL DEFAULT 0;

CREATE TABLE "EventQuarantine" (
    "id" UUID NOT NULL,
    "deviceId" UUID NOT NULL,
    "rawPayload" JSONB NOT NULL,
    "error" TEXT NOT NULL,
    "dedupeKey" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "EventQuarantine_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "EventQuarantine_dedupeKey_key" ON "EventQuarantine"("dedupeKey");
CREATE INDEX "EventQuarantine_deviceId_createdAt_idx" ON "EventQuarantine"("deviceId", "createdAt");
ALTER TABLE "EventQuarantine" ADD CONSTRAINT "EventQuarantine_deviceId_fkey" FOREIGN KEY ("deviceId") REFERENCES "Device"("id") ON DELETE CASCADE ON UPDATE CASCADE;
