import { createHash } from "node:crypto";
import { prisma } from "../db.js";

const operationalRoles = ["ADMIN", "OPERATOR"] as const;

export type NotificationListItem = {
  id: string;
  type: string;
  title: string;
  body: string;
  entityType: string | null;
  entityId: string | null;
  read: boolean;
  createdAt: Date;
};

const notificationSelect = {
  id: true,
  type: true,
  title: true,
  body: true,
  entityType: true,
  entityId: true,
  read: true,
  createdAt: true,
} as const;

function notificationDedupeKey(
  userId: string,
  type: string,
  title: string,
  body: string,
  entityType?: string | null,
  entityId?: string | null,
) {
  return createHash("sha256")
    .update([userId, type, title, body, entityType ?? "", entityId ?? ""].join("\u001f"))
    .digest("hex");
}

function quarantineBucketKey(deviceId: string, timestamp: Date) {
  return `${deviceId}:${timestamp.toISOString().slice(0, 13)}`;
}

async function operationalRecipients() {
  return prisma.user.findMany({
    where: { active: true, role: { in: [...operationalRoles] } },
    select: { id: true },
  });
}

async function deviceLabel(deviceId: string) {
  const device = await prisma.device.findUnique({
    where: { id: deviceId },
    select: { name: true, location: true },
  });
  if (!device) return deviceId;
  return device.location ? `${device.name} · ${device.location}` : device.name;
}

async function personLabel(personId: string) {
  const person = await prisma.person.findUnique({
    where: { id: personId },
    select: { firstName: true, lastName: true, employeeNo: true },
  });
  if (!person) return personId;
  const fullName = `${person.firstName} ${person.lastName}`.trim();
  return fullName || person.employeeNo || personId;
}

export async function notifyUser(
  userId: string,
  type: string,
  title: string,
  body: string,
  entityType?: string,
  entityId?: string,
) {
  const dedupeKey = notificationDedupeKey(userId, type, title, body, entityType, entityId);
  return prisma.notification.upsert({
    where: { dedupeKey },
    update: { title, body, entityType: entityType ?? null, entityId: entityId ?? null },
    create: {
      userId,
      dedupeKey,
      type,
      title,
      body,
      entityType: entityType ?? null,
      entityId: entityId ?? null,
    },
    select: notificationSelect,
  });
}

export async function listNotifications(userId: string, page: number, pageSize: number) {
  const where = { userId };
  const [items, total, unreadCount] = await Promise.all([
    prisma.notification.findMany({
      where,
      select: notificationSelect,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      skip: (page - 1) * pageSize,
      take: pageSize,
    }),
    prisma.notification.count({ where }),
    prisma.notification.count({ where: { userId, read: false } }),
  ]);
  return {
    items,
    meta: { page, pageSize, total },
    unreadCount,
  };
}

export async function markNotificationRead(userId: string, id: string) {
  const result = await prisma.notification.updateMany({
    where: { id, userId },
    data: { read: true },
  });
  return result.count > 0;
}

export async function markAllNotificationsRead(userId: string) {
  const result = await prisma.notification.updateMany({
    where: { userId, read: false },
    data: { read: true },
  });
  return result.count;
}

export async function notifySyncError(input: { personId: string; deviceId: string }) {
  const [person, device, recipients] = await Promise.all([
    personLabel(input.personId),
    deviceLabel(input.deviceId),
    operationalRecipients(),
  ]);
  if (!recipients.length) return [];
  const title = "Fallo de sincronización";
  const body = `No se pudo sincronizar ${person} con ${device}.`;
  return Promise.allSettled(
    recipients.map((recipient) => notifyUser(recipient.id, "SYNC_ERROR", title, body)),
  );
}

export async function notifyQuarantineCreated(input: { deviceId: string; timestamp: Date }) {
  const [device, recipients] = await Promise.all([
    deviceLabel(input.deviceId),
    operationalRecipients(),
  ]);
  if (!recipients.length) return [];
  const bucket = quarantineBucketKey(input.deviceId, input.timestamp);
  const title = "Evento en cuarentena";
  const body = `Se registraron eventos en cuarentena en ${device} durante ${input.timestamp.toISOString().slice(0, 13)} UTC.`;
  return Promise.allSettled(
    recipients.map((recipient) =>
      notifyUser(recipient.id, "QUARANTINE", title, body, "QuarantineBucket", bucket),
    ),
  );
}
