import { Prisma } from "@prisma/client";
import { prisma } from "../db.js";

export const DEFAULT_SCHEDULE_NAME = "Siempre (24/7)";
export type WindowInput = { dayOfWeek: number; startTime: string; endTime: string };
export type ScheduleInput = { name: string; description?: string | null; windows: WindowInput[] };
const scheduleInclude = {
  windows: { orderBy: [{ dayOfWeek: "asc" }, { startTime: "asc" }] },
} satisfies Prisma.AccessScheduleInclude;
const ruleInclude = {
  device: { select: { id: true, name: true, location: true } },
  schedule: { include: scheduleInclude },
} satisfies Prisma.AccessRuleInclude;

// Task 7 can extend this durable marker to enqueue actual device synchronization.
export async function markPersonDeviceSyncPending(
  personId: string,
  deviceId: string,
  tx: Prisma.TransactionClient = prisma,
) {
  await tx.personDeviceSync.upsert({
    where: { personId_deviceId: { personId, deviceId } },
    create: { personId, deviceId, status: "PENDING" },
    update: { status: "PENDING" },
  });
}

export async function ensureDefaultSchedule() {
  try {
    return await prisma.accessSchedule.upsert({
      where: { name: DEFAULT_SCHEDULE_NAME },
      create: {
        name: DEFAULT_SCHEDULE_NAME,
        windows: {
          create: Array.from({ length: 7 }, (_, dayOfWeek) => ({
            dayOfWeek,
            startTime: "00:00",
            endTime: "23:59",
          })),
        },
      },
      update: {},
      include: scheduleInclude,
    });
  } catch (error) {
    // Nested writes cannot always use a native upsert; another request may win creation.
    if ((error as { code?: string }).code === "P2002") {
      const existing = await prisma.accessSchedule.findUnique({
        where: { name: DEFAULT_SCHEDULE_NAME },
        include: scheduleInclude,
      });
      if (existing) return existing;
    }
    throw error;
  }
}

export async function listSchedules() {
  await ensureDefaultSchedule();
  return prisma.accessSchedule.findMany({ include: scheduleInclude, orderBy: { name: "asc" } });
}

export async function getSchedule(id: string) {
  return prisma.accessSchedule.findUnique({ where: { id }, include: scheduleInclude });
}

export async function createSchedule(data: ScheduleInput) {
  return prisma.accessSchedule.create({
    data: { name: data.name, description: data.description, windows: { create: data.windows } },
    include: scheduleInclude,
  });
}

export async function updateSchedule(id: string, data: Partial<ScheduleInput>) {
  return prisma.$transaction(async (tx) => {
    const schedule = await tx.accessSchedule.update({
      where: { id },
      data: {
        name: data.name,
        description: data.description,
        ...(data.windows ? { windows: { deleteMany: {}, create: data.windows } } : {}),
      },
      include: scheduleInclude,
    });
    const rules = await tx.accessRule.findMany({ where: { scheduleId: id } });
    for (const rule of rules) await markPersonDeviceSyncPending(rule.personId, rule.deviceId, tx);
    return schedule;
  });
}

export async function deleteSchedule(id: string) {
  return prisma.accessSchedule.delete({ where: { id } });
}

export async function listAccessRules(personId: string) {
  const person = await prisma.person.findUnique({ where: { id: personId }, select: { id: true } });
  if (!person) return null;
  return prisma.accessRule.findMany({ where: { personId }, include: ruleInclude });
}

export async function upsertAccessRule(data: {
  personId: string;
  deviceId: string;
  scheduleId: string;
  enabled?: boolean;
}) {
  return prisma.$transaction(async (tx) => {
    const [person, device, schedule] = await Promise.all([
      tx.person.findUnique({ where: { id: data.personId }, select: { id: true } }),
      tx.device.findUnique({ where: { id: data.deviceId }, select: { id: true } }),
      tx.accessSchedule.findUnique({ where: { id: data.scheduleId }, select: { id: true } }),
    ]);
    if (!person || !device || !schedule) return null;
    const enabled = data.enabled ?? true;
    const rule = await tx.accessRule.upsert({
      where: { personId_deviceId: { personId: data.personId, deviceId: data.deviceId } },
      create: {
        personId: data.personId,
        deviceId: data.deviceId,
        scheduleId: data.scheduleId,
        enabled,
      },
      update: { scheduleId: data.scheduleId, enabled },
      include: ruleInclude,
    });
    await markPersonDeviceSyncPending(data.personId, data.deviceId, tx);
    return rule;
  });
}

export async function removeAccessRule(personId: string, ruleId: string) {
  return prisma.$transaction(async (tx) => {
    const rule = await tx.accessRule.findFirst({ where: { id: ruleId, personId } });
    if (!rule) return null;
    const updated = await tx.accessRule.update({
      where: { id: ruleId, personId },
      data: { enabled: false },
      include: ruleInclude,
    });
    await markPersonDeviceSyncPending(personId, rule.deviceId, tx);
    return updated;
  });
}
