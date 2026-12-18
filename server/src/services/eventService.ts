import { createHash, randomUUID } from "node:crypto";
import { Prisma, type AccessEventResult } from "@prisma/client";
import { prisma } from "../db.js";
import { isValidCardNo, normalizeCardNo } from "../lib/card.js";
import { clientForDevice } from "./deviceService.js";
import { fetchAcsEvents } from "../integrations/hikvision/hikvisionApi.js";

type EventFilters = { from?: Date; to?: Date; deviceId?: string; personId?: string; result?: AccessEventResult; q?: string; page: number; pageSize: number };
const text = (value: unknown): string | null => typeof value === "string" && value.trim() ? value.trim() : typeof value === "number" && Number.isFinite(value) ? String(value) : null;

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    const object = value as Record<string, unknown>;
    return `{${Object.keys(object).sort().map((key) => `${JSON.stringify(key)}:${stableJson(object[key])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

export async function ingestEvents(deviceId: string, rawEvents: unknown[]) {
  for (const item of rawEvents) {
    const raw = item && typeof item === "object" && !Array.isArray(item) ? item as Record<string, unknown> : null;
    if (!raw) {
      const dedupeKey = createHash("sha256").update(JSON.stringify(deviceId)).update(stableJson(item)).digest("hex");
      await prisma.eventQuarantine.upsert({
        where: { dedupeKey }, update: {},
        create: { deviceId, dedupeKey, error: "Invalid event record", rawPayload: item === null ? Prisma.JsonNull : item as Prisma.InputJsonValue },
      });
      continue;
    }
    const timestamp = text(raw.time);
    const eventTime = timestamp ? new Date(timestamp) : new Date(NaN);
    if (!timestamp || !Number.isFinite(eventTime.getTime())) {
      const dedupeKey = createHash("sha256").update(JSON.stringify(deviceId)).update(stableJson(raw)).digest("hex");
      await prisma.eventQuarantine.upsert({
        where: { dedupeKey }, update: {},
        create: { deviceId, dedupeKey, error: "Invalid event timestamp", rawPayload: raw as Prisma.InputJsonObject },
      });
      continue;
    }
    const inputCard = text(raw.cardNo);
    let cardNo: string | null = null;
    if (inputCard && isValidCardNo(inputCard)) cardNo = normalizeCardNo(inputCard);
    const card = cardNo ? await prisma.card.findUnique({ where: { cardNoNormalized: cardNo }, select: { personId: true } }) : null;
    const major = text(raw.major);
    const minor = text(raw.minor);
    const serial = text(raw.serialNo) ?? text(raw.id);
    // Include event type and door to avoid collapsing distinct simultaneous
    // events when firmware omits serial numbers.
    const cardKey = cardNo ?? (raw.cardNo == null ? null : { invalidCard: stableJson(raw.cardNo) });
    const key = [deviceId, eventTime.toISOString(), cardKey, serial, major, minor, text(raw.doorNo), text(raw.verifyMode)];
    const dedupeKey = createHash("sha256").update(JSON.stringify(key)).digest("hex");
    await prisma.accessEvent.upsert({
      where: { dedupeKey }, update: {},
      create: {
        deviceId, personId: card?.personId ?? null, cardNo, eventTime,
        eventType: major ?? "UNKNOWN", eventCode: minor, door: text(raw.doorNo),
        verifyMode: text(raw.verifyMode), result: "UNKNOWN",
        rawPayload: raw as Prisma.InputJsonObject, dedupeKey,
      },
    });
  }
}

export async function pollDeviceEvents(deviceId: string, now = new Date()) {
  const device = await prisma.device.findUnique({ where: { id: deviceId } });
  if (!device || !device.enabled) return;
  const startTime = device.eventSearchStartAt ?? (device.lastEventAt ? new Date(device.lastEventAt.getTime() - 1000) : now);
  const endTime = device.eventSearchEndAt ?? now;
  const searchId = device.eventSearchId ?? randomUUID();
  const startPosition = device.eventSearchPosition ?? 0;
  if (startTime > endTime) throw new Error("Event cursor is in the future");
  if (!device.eventSearchStartAt || !device.eventSearchEndAt || !device.eventSearchId) {
    await prisma.device.update({
      where: { id: deviceId },
      data: { eventSearchStartAt: startTime, eventSearchEndAt: endTime, eventSearchId: searchId, eventSearchPosition: startPosition },
    });
  }
  const batch = await fetchAcsEvents(clientForDevice(device), { startTime, endTime, searchId, startPosition, maxResults: 100, maxPages: 2 });
  await ingestEvents(deviceId, batch.events);
  if (batch.nextPosition !== null) {
    await prisma.device.update({ where: { id: deviceId }, data: { eventSearchPosition: batch.nextPosition, lastSeenAt: now, lastError: null } });
  } else {
    await prisma.device.update({
      where: { id: deviceId },
      data: { lastEventAt: endTime, eventSearchStartAt: null, eventSearchEndAt: null, eventSearchId: null, eventSearchPosition: 0, lastSeenAt: now, lastError: null },
    });
  }
}

const safeSelect = {
  id: true, deviceId: true, personId: true, cardNo: true, eventTime: true, eventType: true,
  eventCode: true, door: true, verifyMode: true, result: true, createdAt: true,
  device: { select: { id: true, name: true, location: true } },
  person: { select: { id: true, firstName: true, lastName: true, employeeNo: true } },
} satisfies Prisma.AccessEventSelect;

export async function listEvents(filters: EventFilters) {
  const { from, to, deviceId, personId, result, q, page, pageSize } = filters;
  if (result && result !== "UNKNOWN") return { events: [], total: 0, page, pageSize };
  const where: Prisma.AccessEventWhereInput = {
    ...(from || to ? { eventTime: { ...(from ? { gte: from } : {}), ...(to ? { lte: to } : {}) } } : {}),
    ...(deviceId ? { deviceId } : {}), ...(personId ? { personId } : {}),
    ...(q ? { OR: [
      { cardNo: { contains: q, mode: "insensitive" } }, { device: { name: { contains: q, mode: "insensitive" } } },
      { person: { firstName: { contains: q, mode: "insensitive" } } }, { person: { lastName: { contains: q, mode: "insensitive" } } },
      { person: { employeeNo: { contains: q, mode: "insensitive" } } },
    ] } : {}),
  };
  const [events, total] = await Promise.all([
    prisma.accessEvent.findMany({ where, select: safeSelect, orderBy: [{ eventTime: "desc" }, { id: "desc" }], skip: (page - 1) * pageSize, take: pageSize }),
    prisma.accessEvent.count({ where }),
  ]);
  return { events: events.map((event) => ({ ...event, result: "UNKNOWN" as const })), total, page, pageSize };
}

export async function eventSummary(now = new Date()) {
  const from = new Date(now.getTime() - 24 * 60 * 60 * 1000);
  const groups = await prisma.accessEvent.groupBy({ by: ["result"], where: { eventTime: { gte: from, lte: now } }, _count: { _all: true } });
  const counts: Record<AccessEventResult, number> = { GRANTED: 0, DENIED: 0, ALARM: 0, UNKNOWN: 0 };
  for (const group of groups) counts.UNKNOWN += group._count._all;
  return { from, to: now, counts, total: Object.values(counts).reduce((a, b) => a + b, 0) };
}
