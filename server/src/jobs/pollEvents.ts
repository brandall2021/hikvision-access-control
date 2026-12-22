import { env } from "../env.js";
import { HikvisionError } from "../integrations/hikvision/client.js";
import { cleanupOldEvents } from "../services/retentionService.js";
import { pollDeviceEvents } from "../services/eventService.js";
import { withPollingDbDeadline } from "../services/pollingDb.js";
import { pollingLockClient } from "./pollingLockClient.js";

const POLLING_LOCK_ID = 723194;
const POLLING_LOCK_CLASSID = 0;
const POLLING_LOCK_OBJID = 723194;
const RETENTION_INTERVAL_MS = 24 * 60 * 60 * 1000;

let pollingLockAcquiring = false;
let pollingLockHeld = false;

function safeError(error: unknown) {
  if (error instanceof HikvisionError) {
    const messages = {
      TIMEOUT: "Event request timed out",
      NETWORK: "Event request failed",
      HTTP: "Device returned an HTTP error",
      AUTH: "Device authentication failed",
      RESPONSE: "Invalid event response",
    };
    return messages[error.code];
  }
  return "Event polling failed";
}

async function pollSafely(deviceId: string) {
  try {
    await pollDeviceEvents(deviceId);
  } catch (error) {
    try {
      await withPollingDbDeadline((tx) =>
        tx.device.update({
          where: { id: deviceId },
          data: { lastError: safeError(error) },
        }),
      );
    } catch {
      // A deleted device or database error must not prevent other devices.
    }
  }
}

async function assertPollingLockHeld() {
  if (!pollingLockHeld) return false;
  try {
    const rows = await pollingLockClient.$queryRawUnsafe<{ held: boolean }[]>(
      `SELECT EXISTS (SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND pid = pg_backend_pid() AND classid = ${POLLING_LOCK_CLASSID} AND objid = ${POLLING_LOCK_OBJID} AND objsubid = 1) AS held`,
    );
    if (rows[0]?.held === true) return true;
  } catch {
    // If the session disappeared or switched, the polling lock is no longer valid.
  }
  pollingLockHeld = false;
  return false;
}

export async function tryAcquirePollingLock() {
  if (pollingLockAcquiring || pollingLockHeld) return false;
  pollingLockAcquiring = true;
  try {
    const rows = await pollingLockClient.$queryRawUnsafe<{ acquired: boolean }[]>(
      `SELECT pg_try_advisory_lock(${POLLING_LOCK_ID}) AS acquired`,
    );
    if (rows[0]?.acquired !== true) return false;
    pollingLockHeld = true;
    return true;
  } catch {
    pollingLockHeld = false;
    return false;
  } finally {
    pollingLockAcquiring = false;
  }
}

export async function releasePollingLock() {
  if (!pollingLockHeld) return;
  try {
    await pollingLockClient.$queryRawUnsafe(`SELECT pg_advisory_unlock(${POLLING_LOCK_ID})`);
  } catch {
    // If the session was lost, PostgreSQL already dropped the advisory lock.
  } finally {
    pollingLockHeld = false;
  }
}

async function scheduleDevices(active: Map<string, Promise<void>>, canStart: () => boolean) {
  const devices = await withPollingDbDeadline((tx) =>
    tx.device.findMany({ where: { enabled: true }, select: { id: true } }),
  );
  if (!canStart()) return;
  for (const device of devices) {
    if (active.has(device.id)) continue;
    const job = Promise.resolve()
      .then(() => pollSafely(device.id))
      .finally(() => {
        active.delete(device.id);
      });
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
    if (!(await assertPollingLockHeld())) return;
    await safeCleanup();
    if (!(await assertPollingLockHeld())) return;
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
  const timer = setInterval(run, env.POLL_INTERVAL_MS);

  async function stopWithoutRelease() {
    stopped = true;
    lockHeld = false;
    clearInterval(timer);
    clearInterval(retentionTimer);
  }

  async function stopWithRelease() {
    stopped = true;
    clearInterval(timer);
    clearInterval(retentionTimer);
    if (lockHeld) {
      lockHeld = false;
      await releasePollingLock();
    }
  }

  function run() {
    if (!stopped && lockHeld && !scanning) {
      scanning = (async () => {
        if (!(await assertPollingLockHeld())) {
          console.info("Event polling stopped: advisory lock lost");
          await stopWithoutRelease();
          return;
        }
        if (stopped) return;
        await scheduleDevices(active, () => !stopped);
      })()
        .catch(() => {
          // Avoid logging database or transport errors which may contain secrets.
          console.error("Event polling failed");
        })
        .finally(() => {
          scanning = undefined;
        });
    }
  }

  const bootstrap = (async () => {
    const locked = await tryAcquirePollingLock();
    if (!locked) {
      console.info("Event polling skipped: another process already holds the lock");
      await stopWithoutRelease();
      return;
    }
    lockHeld = true;
    if (stopped) {
      await releasePollingLock();
      return;
    }
    retentionTimer = setInterval(() => {
      void safeCleanup();
    }, RETENTION_INTERVAL_MS);
    if (!(await assertPollingLockHeld())) {
      console.info("Event polling stopped: advisory lock lost");
      await stopWithoutRelease();
      return;
    }
    cleanup = safeCleanup();
    await cleanup;
    if (!(await assertPollingLockHeld())) {
      console.info("Event polling stopped: advisory lock lost");
      await stopWithoutRelease();
      return;
    }
    run();
  })().catch(() => {
    console.error("Event polling failed");
  });

  return async () => {
    await stopWithRelease();
    await bootstrap;
    await scanning;
    await cleanup;
    await Promise.all(active.values());
  };
}
