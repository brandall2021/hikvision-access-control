-- Preserve existing device behavior while allowing HTTPS configuration.
CREATE TYPE "DeviceProtocol" AS ENUM ('HTTP', 'HTTPS');

ALTER TABLE "Device" ADD COLUMN "protocol" "DeviceProtocol" NOT NULL DEFAULT 'HTTP';
