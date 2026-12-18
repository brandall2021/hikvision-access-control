import { prisma } from "../db.js";
import { env } from "../env.js";
import { HikvisionError } from "../integrations/hikvision/client.js";
import { pollDeviceEvents } from "../services/eventService.js";

function safeError(error: unknown) {
  if (error instanceof HikvisionError) {
    const messages = { TIMEOUT: "Event request timed out", NETWORK: "Event request failed", HTTP: "Device returned an HTTP error", AUTH: "Device authentication failed", RESPONSE: "Invalid event response" };
    return messages[error.code];
  }
  return "Event polling failed";
}

export async function pollEventsOnce() {
  const devices = await prisma.device.findMany({ where: { enabled: true }, select: { id: true } });
  await Promise.all(devices.map(async (device) => {
    try {
      await pollDeviceEvents(device.id);
    } catch (error) {
      try {
        await prisma.device.update({ where: { id: device.id }, data: { lastError: safeError(error) } });
      } catch {
        // A deleted device or database error must not prevent other devices.
      }
    }
  }));
}

export function startEventPolling() {
  let running: Promise<void> | undefined;
  const run = () => {
    if (!running) {
      running = pollEventsOnce().catch(() => {
        // Avoid logging database or transport errors which may contain secrets.
        console.error("Event polling failed");
      }).finally(() => { running = undefined; });
    }
  };
  const timer = setInterval(run, env.POLL_INTERVAL_MS);
  run();
  return async () => {
    clearInterval(timer);
    await running;
  };
}
