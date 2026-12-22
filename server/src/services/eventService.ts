import { createHash, randomUUID } from "node:crypto";
import { Prisma, type AccessEventResult } from "@prisma/client";
import { env } from "../env.js";
import { prisma } from "../db.js";
import { isValidCardNo, normalizeCardNo } from "../lib/card.js";
import { clientForDevice } from "./deviceService.js";
import { fetchAcsEvents } from "../integrations/hikvision/hikvisionApi.js";
import { classifyEvent } from "../integrations/hikvision/mapper.js";
import { OverflowJsonNumber } from "../integrations/hikvision/jsonNumbers.js";
import { notifyQuarantineCreated } from "./notificationService.js";
import { withPollingDbDeadline } from "./pollingDb.js";

type EventFilters = {
  from?: Date;
  to?: Date;
  deviceId?: string;
  personId?: string;
  result?: AccessEventResult;
  q?: string;
  page: number;
  pageSize: number;
};
const text = (value: unknown): string | null =>
  typeof value === "string" && value.trim()
    ? value.trim()
    : typeof value === "number" && Number.isFinite(value)
      ? String(value)
      : null;
const deviceTimestampToDate = (timestamp: string, offsetMinutes: number) => {
  const parsed = new Date(
    /(?:[zZ]|[+-]\d{2}:\d{2})$/.test(timestamp) ? timestamp : `${timestamp}Z`,
  );
  return new Date(parsed.getTime() - offsetMinutes * 60_000);
};

function stableJson(value: unknown): string {
  type Part = { value: unknown } | { token: string };
  const stack: Part[] = [{ value }];
  const parts: string[] = [];
  while (stack.length) {
    const part = stack.pop()!;
    if ("token" in part) {
      parts.push(part.token);
      continue;
    }
    const current = part.value;
    if (Array.isArray(current)) {
      parts.push("[");
      stack.push({ token: "]" });
      for (let i = current.length - 1; i >= 0; i--) {
        stack.push({ value: current[i] });
        if (i > 0) stack.push({ token: "," });
      }
    } else if (current && typeof current === "object") {
      const object = current as Record<string, unknown>;
      const keys = Object.keys(object).sort();
      parts.push("{");
      stack.push({ token: "}" });
      for (let i = keys.length - 1; i >= 0; i--) {
        stack.push({ value: object[keys[i]] }, { token: ":" }, { token: JSON.stringify(keys[i]) });
        if (i > 0) stack.push({ token: "," });
      }
    } else {
      parts.push(JSON.stringify(current) ?? "null");
    }
  }
  return parts.join("");
}

// Every node is tagged, so vendor objects/strings can never impersonate a
// non-finite number. Kept as text to avoid Prisma's recursive JSON traversal.
function taggedJson(value: unknown): string {
  type Part = { value: unknown } | { token: string };
  const stack: Part[] = [{ value }];
  const parts: string[] = [];
  while (stack.length) {
    const part = stack.pop()!;
    if ("token" in part) {
      parts.push(part.token);
      continue;
    }
    const current = part.value;
    if (current instanceof OverflowJsonNumber) {
      parts.push(`["nonfinite-json-number",${JSON.stringify(current.source)}]`);
    } else if (Array.isArray(current)) {
      parts.push('["array",[');
      stack.push({ token: "]]" });
      for (let i = current.length - 1; i >= 0; i--) {
        stack.push({ value: current[i] });
        if (i > 0) stack.push({ token: "," });
      }
    } else if (current && typeof current === "object") {
      const object = current as Record<string, unknown>;
      const keys = Object.keys(object).sort();
      parts.push('["object",[');
      stack.push({ token: "]]" });
      for (let i = keys.length - 1; i >= 0; i--) {
        stack.push(
          { token: "]" },
          { value: object[keys[i]] },
          { token: "," },
          { token: JSON.stringify(keys[i]) },
          { token: "[" },
        );
        if (i > 0) stack.push({ token: "," });
      }
    } else if (typeof current === "number" && !Number.isFinite(current)) {
      const kind = Number.isNaN(current)
        ? "nan"
        : current > 0
          ? "positive-infinity"
          : "negative-infinity";
      parts.push(`["nonfinite",${JSON.stringify(kind)}]`);
    } else if (current === null) {
      parts.push('["null"]');
    } else {
      parts.push(`[${JSON.stringify(typeof current)},${JSON.stringify(current) ?? "null"}]`);
    }
  }
  return parts.join("");
}

// Keep Prisma and PostgreSQL JSON serialization safely shallow. The complete
// canonical JSON remains recoverable in a string in the quarantine record.
function unsafeJsonReason(value: unknown): string | null {
  // Intentionally detects PostgreSQL JSONB-incompatible control/surrogate characters.
  const unsafeText =
    // eslint-disable-next-line no-control-regex
    /\u0000|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
  const stack: { value: unknown; depth: number }[] = [{ value, depth: 0 }];
  let reason: string | null = null;
  while (stack.length) {
    const current = stack.pop()!;
    if (current.value instanceof OverflowJsonNumber) return "Event contains non-finite number";
    if (typeof current.value === "number" && !Number.isFinite(current.value))
      return "Event contains non-finite number";
    if (typeof current.value === "string" && unsafeText.test(current.value))
      reason ??= "Event contains JSON incompatible with database";
    if (!current.value || typeof current.value !== "object") continue;
    if (current.depth >= 100) reason ??= "Event nesting exceeds safe limit";
    for (const [key, child] of Object.entries(current.value)) {
      if (unsafeText.test(key)) reason ??= "Event contains JSON incompatible with database";
      stack.push({ value: child, depth: current.depth + 1 });
    }
  }
  return reason;
}

export async function ingestEvents(
  deviceId: string,
  rawEvents: unknown[],
  database: Pick<Prisma.TransactionClient, "eventQuarantine" | "card" | "accessEvent"> = prisma,
  quarantineNotifications?: Date[],
) {
  for (const item of rawEvents) {
    const unsafeReason = unsafeJsonReason(item);
    if (unsafeReason) {
      const hasNonFinite = unsafeReason === "Event contains non-finite number";
      const encoding = hasNonFinite ? "tagged-json-v1" : "canonical-json-text";
      const json = hasNonFinite ? taggedJson(item) : stableJson(item);
      const dedupeKey = createHash("sha256")
        .update(JSON.stringify(deviceId))
        .update(hasNonFinite ? "tagged-json-v1:" : "")
        .update(json)
        .digest("hex");
      const quarantine = await database.eventQuarantine.upsert({
        where: { dedupeKey },
        update: {},
        create: { deviceId, dedupeKey, error: unsafeReason, rawPayload: { encoding, json } },
      });
      if (quarantineNotifications) quarantineNotifications.push(quarantine.createdAt);
      else {
        try {
          await notifyQuarantineCreated({ deviceId, timestamp: quarantine.createdAt });
        } catch {
          // Best effort: ingestion must continue even if notification delivery fails.
        }
      }
      continue;
    }
    const raw =
      item && typeof item === "object" && !Array.isArray(item)
        ? (item as Record<string, unknown>)
        : null;
    if (!raw) {
      const dedupeKey = createHash("sha256")
        .update(JSON.stringify(deviceId))
        .update(stableJson(item))
        .digest("hex");
      const quarantine = await database.eventQuarantine.upsert({
        where: { dedupeKey },
        update: {},
        create: {
          deviceId,
          dedupeKey,
          error: "Invalid event record",
          rawPayload: item === null ? Prisma.JsonNull : (item as Prisma.InputJsonValue),
        },
      });
      if (quarantineNotifications) quarantineNotifications.push(quarantine.createdAt);
      else {
        try {
          await notifyQuarantineCreated({ deviceId, timestamp: quarantine.createdAt });
        } catch {
          // Best effort: ingestion must continue even if notification delivery fails.
        }
      }
      continue;
    }
    const timestamp = text(raw.time);
    const eventTime = timestamp
      ? deviceTimestampToDate(timestamp, env.DEVICE_EVENT_TIMEZONE_OFFSET_MINUTES)
      : new Date(NaN);
    // Not verified against hardware; applies the configured device offset when
    // converting the device-local timestamp to UTC.
    if (!timestamp || !Number.isFinite(eventTime.getTime())) {
      const dedupeKey = createHash("sha256")
        .update(JSON.stringify(deviceId))
        .update(stableJson(raw))
        .digest("hex");
      const quarantine = await database.eventQuarantine.upsert({
        where: { dedupeKey },
        update: {},
        create: {
          deviceId,
          dedupeKey,
          error: "Invalid event timestamp",
          rawPayload: raw as Prisma.InputJsonObject,
        },
      });
      if (quarantineNotifications) quarantineNotifications.push(quarantine.createdAt);
      else {
        try {
          await notifyQuarantineCreated({ deviceId, timestamp: quarantine.createdAt });
        } catch {
          // Best effort: ingestion must continue even if notification delivery fails.
        }
      }
      continue;
    }
    const inputCard = text(raw.cardNo);
    let cardNo: string | null = null;
    if (inputCard && isValidCardNo(inputCard)) cardNo = normalizeCardNo(inputCard);
    const card = cardNo
      ? await database.card.findUnique({
          where: { cardNoNormalized: cardNo },
          select: { personId: true },
        })
      : null;
    const major = text(raw.major);
    const minor = text(raw.minor);
    const serial = text(raw.serialNo) ?? text(raw.id);
    // Include event type and door to avoid collapsing distinct simultaneous
    // events when firmware omits serial numbers.
    const cardKey = cardNo ?? (raw.cardNo == null ? null : { invalidCard: stableJson(raw.cardNo) });
    const key = [
      deviceId,
      eventTime.toISOString(),
      cardKey,
      serial,
      major,
      minor,
      text(raw.doorNo),
      text(raw.verifyMode),
    ];
    const dedupeKey = createHash("sha256").update(JSON.stringify(key)).digest("hex");
    await database.accessEvent.upsert({
      where: { dedupeKey },
      update: {},
      create: {
        deviceId,
        personId: card?.personId ?? null,
        cardNo,
        eventTime,
        eventType: classifyEvent(Number(major), Number(minor)),
        eventCode: minor,
        door: text(raw.doorNo),
        verifyMode: text(raw.verifyMode),
        result: "UNKNOWN",
        rawPayload: raw as Prisma.InputJsonObject,
        dedupeKey,
      },
    });
  }
}

export async function pollDeviceEvents(deviceId: string, now = new Date()) {
  const device = await withPollingDbDeadline((tx) =>
    tx.device.findUnique({ where: { id: deviceId } }),
  );
  if (!device || !device.enabled) return;
  const startTime =
    device.eventSearchStartAt ??
    (device.lastEventAt ? new Date(device.lastEventAt.getTime() - 1000) : now);
  const endTime = device.eventSearchEndAt ?? now;
  const searchId = device.eventSearchId ?? randomUUID();
  const startPosition = device.eventSearchPosition ?? 0;
  if (startTime > endTime) throw new Error("Event cursor is in the future");
  if (!device.eventSearchStartAt || !device.eventSearchEndAt || !device.eventSearchId) {
    await withPollingDbDeadline((tx) =>
      tx.device.update({
        where: { id: deviceId },
        data: {
          eventSearchStartAt: startTime,
          eventSearchEndAt: endTime,
          eventSearchId: searchId,
          eventSearchPosition: startPosition,
        },
      }),
    );
  }
  const batch = await fetchAcsEvents(clientForDevice(device), {
    startTime,
    endTime,
    searchId,
    startPosition,
    maxResults: 100,
    maxPages: 2,
  });
  const notifications: Date[] = [];
  await withPollingDbDeadline(async (tx) => {
    await ingestEvents(deviceId, batch.events, tx, notifications);
    if (batch.nextPosition !== null) {
      await tx.device.update({
        where: { id: deviceId },
        data: { eventSearchPosition: batch.nextPosition, lastSeenAt: now, lastError: null },
      });
    } else {
      await tx.device.update({
        where: { id: deviceId },
        data: {
          lastEventAt: endTime,
          eventSearchStartAt: null,
          eventSearchEndAt: null,
          eventSearchId: null,
          eventSearchPosition: 0,
          lastSeenAt: now,
          lastError: null,
        },
      });
    }
  });
  for (const timestamp of notifications) {
    try {
      await notifyQuarantineCreated({ deviceId, timestamp });
    } catch {
      // Best effort and only after the quarantine record is committed.
    }
  }
}

const safeSelect = {
  id: true,
  deviceId: true,
  personId: true,
  cardNo: true,
  eventTime: true,
  eventType: true,
  eventCode: true,
  door: true,
  verifyMode: true,
  result: true,
  createdAt: true,
  device: { select: { id: true, name: true, location: true } },
  person: { select: { id: true, firstName: true, lastName: true, employeeNo: true } },
} satisfies Prisma.AccessEventSelect;

export async function listEvents(filters: EventFilters) {
  const { from, to, deviceId, personId, result, q, page, pageSize } = filters;
  if (result && result !== "UNKNOWN") return { events: [], total: 0, page, pageSize };
  const where: Prisma.AccessEventWhereInput = {
    ...(from || to
      ? { eventTime: { ...(from ? { gte: from } : {}), ...(to ? { lte: to } : {}) } }
      : {}),
    ...(deviceId ? { deviceId } : {}),
    ...(personId ? { personId } : {}),
    ...(q
      ? {
          OR: [
            { cardNo: { contains: q, mode: "insensitive" } },
            { device: { name: { contains: q, mode: "insensitive" } } },
            { person: { firstName: { contains: q, mode: "insensitive" } } },
            { person: { lastName: { contains: q, mode: "insensitive" } } },
            { person: { employeeNo: { contains: q, mode: "insensitive" } } },
          ],
        }
      : {}),
  };
  const [events, total] = await Promise.all([
    prisma.accessEvent.findMany({
      where,
      select: safeSelect,
      orderBy: [{ eventTime: "desc" }, { id: "desc" }],
      skip: (page - 1) * pageSize,
      take: pageSize,
    }),
    prisma.accessEvent.count({ where }),
  ]);
  return {
    events: events.map((event) => ({ ...event, result: "UNKNOWN" as const })),
    total,
    page,
    pageSize,
  };
}

export async function eventSummary(now = new Date()) {
  const from = new Date(now.getTime() - 24 * 60 * 60 * 1000);
  const groups = await prisma.accessEvent.groupBy({
    by: ["result"],
    where: { eventTime: { gte: from, lte: now } },
    _count: { _all: true },
  });
  const counts: Record<AccessEventResult, number> = { GRANTED: 0, DENIED: 0, ALARM: 0, UNKNOWN: 0 };
  for (const group of groups) counts.UNKNOWN += group._count._all;
  return { from, to: now, counts, total: Object.values(counts).reduce((a, b) => a + b, 0) };
}

type QuarantineFilters = { deviceId?: string; q?: string; page: number; pageSize: number };

export async function listQuarantine(filters: QuarantineFilters) {
  const { deviceId, q, page, pageSize } = filters;
  const where: Prisma.EventQuarantineWhereInput = {
    ...(deviceId ? { deviceId } : {}),
    ...(q
      ? {
          OR: [
            { error: { contains: q, mode: "insensitive" } },
            { device: { name: { contains: q, mode: "insensitive" } } },
            { device: { location: { contains: q, mode: "insensitive" } } },
          ],
        }
      : {}),
  };
  const [items, total] = await Promise.all([
    prisma.eventQuarantine.findMany({
      where,
      include: { device: { select: { id: true, name: true, location: true } } },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      skip: (page - 1) * pageSize,
      take: pageSize,
    }),
    prisma.eventQuarantine.count({ where }),
  ]);
  return { items, meta: { page, pageSize, total } };
}

export async function deleteQuarantine(id: string) {
  await prisma.eventQuarantine.delete({ where: { id } });
  return { ok: true as const };
}
