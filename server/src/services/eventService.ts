import { createHash } from "node:crypto";
import type { AccessEventResult, Prisma } from "@prisma/client";
import { prisma } from "../db.js";
import { normalizeCardNo } from "../lib/card.js";
import { clientForDevice } from "./deviceService.js";
import { fetchAcsEvents } from "../integrations/hikvision/hikvisionApi.js";

type RawEvent = Record<string, unknown>;
type EventFilters = { from?: Date; to?: Date; deviceId?: string; personId?: string; result?: AccessEventResult; q?: string; page: number; pageSize: number };
const text = (value: unknown): string | null => typeof value === "string" && value.trim() ? value.trim() : typeof value === "number" && Number.isFinite(value) ? String(value) : null;
const initialStarts = new Map<string, Date>();

// Small subset from Hikvision's published SDK event table. The mapping to this
// ISAPI response and target firmware has not been verified on a terminal.
function resultFor(major: unknown, minor: unknown): AccessEventResult {
  const code = `${text(major)}:${text(minor)}`;
  if (["5:1", "5:2"].includes(code)) return "GRANTED";
  if (["5:3", "5:6", "5:7", "5:8", "5:9"].includes(code)) return "DENIED";
  if (code === "1:1028") return "ALARM";
  return "UNKNOWN";
}

export async function ingestEvents(deviceId: string, rawEvents: RawEvent[]) {
  for (const raw of rawEvents) {
    const timestamp = text(raw.time);
    const eventTime = timestamp ? new Date(timestamp) : new Date(NaN);
    if (!timestamp || !Number.isFinite(eventTime.getTime())) throw new Error("Invalid event timestamp");
    const inputCard = text(raw.cardNo);
    const cardNo = inputCard ? normalizeCardNo(inputCard) : null;
    const card = cardNo ? await prisma.card.findUnique({ where: { cardNoNormalized: cardNo }, select: { personId: true } }) : null;
    const major = text(raw.major);
    const minor = text(raw.minor);
    const serial = text(raw.serialNo) ?? text(raw.id);
    // Include event type and door to avoid collapsing distinct simultaneous
    // events when firmware omits serial numbers.
    const key = [deviceId, eventTime.toISOString(), cardNo, serial, major, minor, text(raw.doorNo), text(raw.verifyMode)];
    const dedupeKey = createHash("sha256").update(JSON.stringify(key)).digest("hex");
    await prisma.accessEvent.upsert({
      where: { dedupeKey }, update: {},
      create: {
        deviceId, personId: card?.personId ?? null, cardNo, eventTime,
        eventType: major ?? "UNKNOWN", eventCode: minor, door: text(raw.doorNo),
        verifyMode: text(raw.verifyMode), result: resultFor(raw.major, raw.minor),
        rawPayload: raw as Prisma.InputJsonObject, dedupeKey,
      },
    });
  }
}

export async function pollDeviceEvents(deviceId: string, now = new Date()) {
  const device = await prisma.device.findUnique({ where: { id: deviceId } });
  if (!device || !device.enabled) { initialStarts.delete(deviceId); return; }
  if (!device.lastEventAt && !initialStarts.has(deviceId)) initialStarts.set(deviceId, now);
  const startTime = device.lastEventAt ? new Date(device.lastEventAt.getTime() - 1000) : initialStarts.get(deviceId)!;
  if (startTime > now) throw new Error("Event cursor is in the future");
  const events = await fetchAcsEvents(clientForDevice(device), { startTime, endTime: now, maxResults: 100 });
  await ingestEvents(deviceId, events);
  await prisma.device.update({ where: { id: deviceId }, data: { lastEventAt: now, lastSeenAt: now, lastError: null } });
  initialStarts.delete(deviceId);
}

const safeSelect = {
  id: true, deviceId: true, personId: true, cardNo: true, eventTime: true, eventType: true,
  eventCode: true, door: true, verifyMode: true, result: true, createdAt: true,
  device: { select: { id: true, name: true, location: true } },
  person: { select: { id: true, firstName: true, lastName: true, employeeNo: true } },
} satisfies Prisma.AccessEventSelect;

export async function listEvents(filters: EventFilters) {
  const { from, to, deviceId, personId, result, q, page, pageSize } = filters;
  const where: Prisma.AccessEventWhereInput = {
    ...(from || to ? { eventTime: { ...(from ? { gte: from } : {}), ...(to ? { lte: to } : {}) } } : {}),
    ...(deviceId ? { deviceId } : {}), ...(personId ? { personId } : {}), ...(result ? { result } : {}),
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
  return { events, total, page, pageSize };
}

export async function eventSummary(now = new Date()) {
  const from = new Date(now.getTime() - 24 * 60 * 60 * 1000);
  const groups = await prisma.accessEvent.groupBy({ by: ["result"], where: { eventTime: { gte: from, lte: now } }, _count: { _all: true } });
  const counts: Record<AccessEventResult, number> = { GRANTED: 0, DENIED: 0, ALARM: 0, UNKNOWN: 0 };
  for (const group of groups) counts[group.result] = group._count._all;
  return { from, to: now, counts, total: Object.values(counts).reduce((a, b) => a + b, 0) };
}
