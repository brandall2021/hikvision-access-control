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

async function pollSafely(deviceId: string) {
  try {
    await pollDeviceEvents(deviceId);
  } catch (error) {
    try {
      await prisma.device.update({ where: { id: deviceId }, data: { lastError: safeError(error) } });
    } catch {
      // A deleted device or database error must not prevent other devices.
    }
  }
}

async function scheduleDevices(active: Map<string, Promise<void>>, canStart: () => boolean) {
  const devices = await prisma.device.findMany({ where: { enabled: true }, select: { id: true } });
  if (!canStart()) return;
  for (const device of devices) {
    if (active.has(device.id)) continue;
    const job = Promise.resolve().then(() => pollSafely(device.id)).finally(() => { active.delete(device.id); });
    active.set(device.id, job);
  }
}

export async function pollEventsOnce() {
  const active = new Map<string, Promise<void>>();
  await scheduleDevices(active, () => true);
  await Promise.all(active.values());
}

export function startEventPolling() {
  const active = new Map<string, Promise<void>>();
  let scanning: Promise<void> | undefined;
  let stopped = false;
  const run = () => {
    if (!stopped && !scanning) {
      scanning = scheduleDevices(active, () => !stopped).catch(() => {
        // Avoid logging database or transport errors which may contain secrets.
        console.error("Event polling failed");
      }).finally(() => { scanning = undefined; });
    }
  };
  const timer = setInterval(run, env.POLL_INTERVAL_MS);
  run();
  return async () => {
    stopped = true;
    clearInterval(timer);
    await scanning;
    await Promise.all(active.values());
  };
}
