import { createHash } from "node:crypto";
import { prisma } from "../db.js";
import { mapDesiredState } from "../integrations/hikvision/mapper.js";
import {
  applyAccess,
  revokeCard,
  unlinkAccess,
  upsertCard,
  upsertUser,
} from "../integrations/hikvision/hikvisionApi.js";
import { clientForDevice } from "./deviceService.js";
import { notifySyncError } from "./notificationService.js";

export type SyncResult = {
  personId: string;
  deviceId: string;
  status: "SYNCED" | "ERROR";
  error?: string;
};
const safeError = "Device synchronization failed; verify device configuration and firmware support";

export async function syncPersonToDevice(personId: string, deviceId: string): Promise<SyncResult> {
  // Commit PENDING before any device operation: a transaction timeout must never
  // roll back to a previous SYNCED marker after a partial device write.
  await prisma.personDeviceSync.upsert({
    where: { personId_deviceId: { personId, deviceId } },
    create: { personId, deviceId, status: "PENDING" },
    update: { status: "PENDING", lastError: null },
  });
  try {
    return await prisma.$transaction(
      async (tx) => {
        // Writers update this same row in their data transaction. The lock serializes
        // syncs and ensures a concurrent change marks PENDING after this sync commits.
        await tx.$queryRaw`SELECT id FROM "PersonDeviceSync" WHERE "personId" = ${personId}::uuid AND "deviceId" = ${deviceId}::uuid FOR UPDATE`;
        try {
          const [person, device] = await Promise.all([
            tx.person.findUnique({
              where: { id: personId },
              include: {
                cards: true,
                accessRules: {
                  where: { deviceId },
                  include: { schedule: { include: { windows: true } } },
                },
              },
            }),
            tx.device.findUnique({ where: { id: deviceId } }),
          ]);
          if (!person || !device || !device.enabled) throw new Error("Unavailable");
          const desired = mapDesiredState(person, person.cards, person.accessRules[0] ?? null);
          const hash = createHash("sha256").update(JSON.stringify(desired)).digest("hex");
          const client = clientForDevice(device);
          if (!desired.access) await unlinkAccess(client, person.employeeNo);
          for (const card of desired.revokeCards) await revokeCard(client, person.employeeNo, card);
          if (desired.access) {
            await upsertUser(client, desired.user);
            for (const card of desired.cards) await upsertCard(client, card);
            await applyAccess(client, desired.access);
          }
          await tx.personDeviceSync.update({
            where: { personId_deviceId: { personId, deviceId } },
            data: { status: "SYNCED", lastSyncAt: new Date(), lastError: null, payloadHash: hash },
          });
          return { personId, deviceId, status: "SYNCED" as const };
        } catch {
          await tx.personDeviceSync.update({
            where: { personId_deviceId: { personId, deviceId } },
            data: { status: "ERROR", lastError: safeError, payloadHash: null },
          });
          try {
            await notifySyncError({ personId, deviceId });
          } catch {
            // Best effort: sync result must not depend on notification delivery.
          }
          return { personId, deviceId, status: "ERROR" as const, error: safeError };
        }
      },
      { timeout: 120000 },
    );
  } catch {
    // The committed PENDING marker remains if the transaction cannot commit.
    try {
      await notifySyncError({ personId, deviceId });
    } catch {
      // Best effort: sync result must not depend on notification delivery.
    }
    return { personId, deviceId, status: "ERROR", error: safeError };
  }
}

export async function syncPersonToAllAssignedDevices(personId: string) {
  const [rules, syncs] = await Promise.all([
    prisma.accessRule.findMany({ where: { personId }, select: { deviceId: true } }),
    prisma.personDeviceSync.findMany({ where: { personId }, select: { deviceId: true } }),
  ]);
  const ids = [...new Set([...rules, ...syncs].map((entry) => entry.deviceId))].sort();
  const results: SyncResult[] = [];
  for (const id of ids) results.push(await syncPersonToDevice(personId, id));
  return results;
}

export async function syncDevice(deviceId: string) {
  const [rules, syncs] = await Promise.all([
    prisma.accessRule.findMany({ where: { deviceId }, select: { personId: true } }),
    prisma.personDeviceSync.findMany({ where: { deviceId }, select: { personId: true } }),
  ]);
  const ids = [...new Set([...rules, ...syncs].map((entry) => entry.personId))].sort();
  const results: SyncResult[] = [];
  for (const id of ids) results.push(await syncPersonToDevice(id, deviceId));
  return results;
}

export function listPendingSyncs() {
  return prisma.personDeviceSync.findMany({
    where: { status: { in: ["PENDING", "ERROR"] } },
    select: { personId: true, deviceId: true, status: true, lastSyncAt: true, lastError: true },
  });
}
