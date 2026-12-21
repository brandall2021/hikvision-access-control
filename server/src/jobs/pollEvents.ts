import { prisma } from "../db.js";
import { env } from "../env.js";
import { HikvisionError } from "../integrations/hikvision/client.js";
import { cleanupOldEvents } from "../services/retentionService.js";
import { pollDeviceEvents } from "../services/eventService.js";

const POLLING_LOCK_ID = 723194;
const RETENTION_INTERVAL_MS = 24 * 60 * 60 * 1000;
const POLLING_LOCK_TIMEOUT_MS = 24 * 60 * 60 * 1000;

let pollingLockAcquiring = false;
let pollingLockHeld = false;
let pollingLockRelease: (() => void) | null = null;
let pollingLockCompletion: Promise<void> | null = null;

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

export async function tryAcquirePollingLock() {
  if (pollingLockAcquiring || pollingLockHeld) return false;
  pollingLockAcquiring = true;

  let resolveAcquired!: (acquired: boolean) => void;
  let resolveCompletion!: () => void;
  const acquired = new Promise<boolean>((resolve) => { resolveAcquired = resolve; });
  pollingLockCompletion = new Promise<void>((resolve) => { resolveCompletion = resolve; });
  const hold = new Promise<void>((resolve) => { pollingLockRelease = resolve; });

  void prisma.$transaction(async (tx) => {
    try {
      const rows = await tx.$queryRawUnsafe<{ acquired: boolean }[]>(`SELECT pg_try_advisory_lock(${POLLING_LOCK_ID}) AS acquired`);
      if (rows[0]?.acquired !== true) {
        resolveAcquired(false);
        return false;
      }
      pollingLockHeld = true;
      resolveAcquired(true);
      await hold;
      await tx.$queryRawUnsafe(`SELECT pg_advisory_unlock(${POLLING_LOCK_ID})`);
      return true;
    } finally {
      pollingLockAcquiring = false;
      pollingLockHeld = false;
      pollingLockRelease = null;
      pollingLockCompletion = null;
      resolveCompletion();
    }
  }, { timeout: POLLING_LOCK_TIMEOUT_MS }).catch(() => {
    pollingLockAcquiring = false;
    pollingLockHeld = false;
    pollingLockRelease = null;
    pollingLockCompletion = null;
    resolveAcquired(false);
    resolveCompletion();
  });

  return acquired;
}

export async function releasePollingLock() {
  if (!pollingLockRelease) return;
  const completion = pollingLockCompletion;
  pollingLockRelease();
  pollingLockRelease = null;
  await completion;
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

async function safeCleanup() {
  try {
    await cleanupOldEvents();
  } catch {
    console.error("Event retention cleanup failed");
  }
}

export async function pollEventsOnce() {
  const active = new Map<string, Promise<void>>();
  const locked = await tryAcquirePollingLock();
  if (!locked) return;
  try {
    await safeCleanup();
    await scheduleDevices(active, () => true);
    await Promise.all(active.values());
  } finally {
    await releasePollingLock();
  }
}

export function startEventPolling() {
  const active = new Map<string, Promise<void>>();
  let scanning: Promise<void> | undefined;
  let cleanup: Promise<void> | undefined;
  let retentionTimer: ReturnType<typeof setInterval> | undefined;
  let stopped = false;
  let lockHeld = false;
  const run = () => {
    if (!stopped && lockHeld && !scanning) {
      scanning = (async () => {
        await scheduleDevices(active, () => !stopped);
      })().catch(() => {
        // Avoid logging database or transport errors which may contain secrets.
        console.error("Event polling failed");
      }).finally(() => { scanning = undefined; });
    }
  };
  const timer = setInterval(run, env.POLL_INTERVAL_MS);
  const bootstrap = (async () => {
    const locked = await tryAcquirePollingLock();
    if (!locked) {
      console.info("Event polling skipped: another process already holds the lock");
      stopped = true;
      clearInterval(timer);
      return;
    }
    lockHeld = true;
    retentionTimer = setInterval(() => { void safeCleanup(); }, RETENTION_INTERVAL_MS);
    cleanup = safeCleanup();
    await cleanup;
    run();
  })().catch(() => {
    console.error("Event polling failed");
  });
  return async () => {
    stopped = true;
    clearInterval(timer);
    clearInterval(retentionTimer);
    await bootstrap;
    await scanning;
    await cleanup;
    await Promise.all(active.values());
    if (lockHeld) {
      lockHeld = false;
      await releasePollingLock();
    }
  };
}
