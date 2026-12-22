import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { db, fetchEvents, clientForDevice } = vi.hoisted(() => ({
  db: {
    device: { findUnique: vi.fn(), update: vi.fn(), findMany: vi.fn() },
    card: { findUnique: vi.fn() },
    accessEvent: {
      upsert: vi.fn(),
      findMany: vi.fn(),
      count: vi.fn(),
      groupBy: vi.fn(),
      deleteMany: vi.fn(),
    },
    eventQuarantine: { upsert: vi.fn(), findMany: vi.fn(), count: vi.fn(), deleteMany: vi.fn() },
    user: { findMany: vi.fn() },
    notification: { upsert: vi.fn(), updateMany: vi.fn(), findMany: vi.fn(), count: vi.fn() },
    $queryRaw: vi.fn(),
    $queryRawUnsafe: vi.fn(),
    $executeRawUnsafe: vi.fn(),
    $transaction: vi.fn(),
  },
  fetchEvents: vi.fn(),
  clientForDevice: vi.fn(),
}));
vi.mock("../db.js", () => ({ prisma: db }));
vi.mock("../jobs/pollingLockClient.js", () => ({ pollingLockClient: db }));
vi.mock("../services/deviceService.js", () => ({ clientForDevice }));
vi.mock("../integrations/hikvision/hikvisionApi.js", () => ({ fetchAcsEvents: fetchEvents }));
import {
  ingestEvents,
  listEvents,
  pollDeviceEvents,
  eventSummary,
} from "../services/eventService.js";
import { pollEventsOnce, startEventPolling } from "../jobs/pollEvents.js";

const time = "2026-12-18T10:00:00.000Z";
const event = { time, major: 5, minor: 1, cardNo: "aa:bb", serialNo: 42 };

beforeEach(() => {
  vi.resetAllMocks();
  db.card.findUnique.mockResolvedValue({ personId: "person-1" });
  db.accessEvent.upsert.mockResolvedValue({});
  db.eventQuarantine.upsert.mockResolvedValue({});
  db.accessEvent.findMany.mockResolvedValue([]);
  db.accessEvent.count.mockResolvedValue(0);
  db.accessEvent.deleteMany.mockResolvedValue({ count: 0 });
  db.eventQuarantine.findMany.mockResolvedValue([]);
  db.eventQuarantine.count.mockResolvedValue(0);
  db.eventQuarantine.deleteMany.mockResolvedValue({ count: 0 });
  db.user.findMany.mockResolvedValue([]);
  db.notification.upsert.mockResolvedValue({});
  db.notification.updateMany.mockResolvedValue({ count: 0 });
  db.$queryRaw.mockResolvedValue([{ acquired: true }]);
  db.$transaction.mockImplementation(async (callback: (tx: typeof db) => Promise<unknown>) =>
    callback(db),
  );
  db.$queryRawUnsafe.mockImplementation(async (sql: string) => {
    if (sql.includes("pg_try_advisory_lock")) return [{ acquired: true }];
    if (sql.includes("pg_advisory_unlock")) return [{ released: true }];
    if (sql.includes("pg_locks")) return [{ held: true }];
    return [];
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("event ingestion", () => {
  it("deduplicates normalized events and links the matching person", async () => {
    await ingestEvents("device-1", [event, { ...event, cardNo: "AA-BB" }]);
    const [first, second] = db.accessEvent.upsert.mock.calls.map(([args]) => args);
    expect(first.where.dedupeKey).toBe(second.where.dedupeKey);
    expect(first.create).toMatchObject({
      cardNo: "AABB",
      personId: "person-1",
      result: "UNKNOWN",
      eventType: "UNKNOWN",
      eventCode: "1",
      rawPayload: event,
    });
    expect(first.update).toEqual({});
  });

  it("stores unmatched cards without asserting unverified categories", async () => {
    db.card.findUnique.mockResolvedValue(null);
    await ingestEvents("device-1", [
      { ...event, minor: 3 },
      { ...event, major: 1, minor: 1028 },
      { ...event, major: 5, minor: 999 },
    ]);
    expect(
      db.accessEvent.upsert.mock.calls.map(([arg]) => [arg.create.personId, arg.create.result]),
    ).toEqual([
      [null, "UNKNOWN"],
      [null, "UNKNOWN"],
      [null, "UNKNOWN"],
    ]);
  });

  it("quarantines invalid timestamps durably and deduplicates repeated malformed records", async () => {
    const malformed = { ...event, time: "bad" };
    await ingestEvents("device-1", [malformed, malformed, event]);
    const [first, second] = db.eventQuarantine.upsert.mock.calls.map(([args]) => args);
    expect(first.where.dedupeKey).toBe(second.where.dedupeKey);
    expect(first.create).toMatchObject({
      deviceId: "device-1",
      rawPayload: malformed,
      error: "Invalid event timestamp",
    });
    expect(db.accessEvent.upsert).toHaveBeenCalledTimes(1);
  });

  it("preserves invalid cards without a card or person match", async () => {
    const malformed = { ...event, cardNo: " : - " };
    const short = { ...event, cardNo: "ab", serialNo: 43 };
    await ingestEvents("device-1", [malformed, short]);
    expect(db.card.findUnique).not.toHaveBeenCalled();
    expect(db.accessEvent.upsert.mock.calls[0][0].create).toMatchObject({
      cardNo: null,
      personId: null,
      result: "UNKNOWN",
      rawPayload: malformed,
    });
    expect(db.accessEvent.upsert.mock.calls[1][0].create).toMatchObject({
      cardNo: null,
      personId: null,
      result: "UNKNOWN",
      rawPayload: short,
    });
  });

  it("quarantines malformed non-object events without blocking valid records", async () => {
    await ingestEvents("device-1", [null, "bad", event]);
    expect(db.eventQuarantine.upsert).toHaveBeenCalledTimes(2);
    expect(db.eventQuarantine.upsert.mock.calls[1][0].create.rawPayload).toBe("bad");
    expect(db.accessEvent.upsert).toHaveBeenCalledTimes(1);
  });

  it("keeps ingestion going when quarantine notifications fail", async () => {
    db.notification.upsert.mockRejectedValueOnce(new Error("notification down"));
    await expect(ingestEvents("device-1", [{ ...event, time: "bad" }])).resolves.toBeUndefined();
    expect(db.eventQuarantine.upsert).toHaveBeenCalledOnce();
  });

  it("classifies events using the configured major.minor map", async () => {
    vi.stubEnv("EVENT_CLASSIFICATION_MAP", '{"5.1":"GRANTED"}');
    vi.resetModules();
    const { loadClassificationMap } = await import("../integrations/hikvision/mapper.js");
    loadClassificationMap();
    const { ingestEvents: reloadedIngestEvents } = await import("../services/eventService.js");
    await reloadedIngestEvents("device-1", [event]);
    expect(db.accessEvent.upsert.mock.calls[0][0].create.eventType).toBe("GRANTED");
  });

  it("applies the configured device timezone offset when building eventTime", async () => {
    vi.stubEnv("DEVICE_EVENT_TIMEZONE_OFFSET_MINUTES", "180");
    vi.resetModules();
    const { ingestEvents: reloadedIngestEvents } = await import("../services/eventService.js");
    await reloadedIngestEvents("device-1", [{ ...event, time: "2026-01-01T00:00:00" }]);
    expect(db.accessEvent.upsert.mock.calls[0][0].create.eventTime).toEqual(
      new Date("2025-12-31T21:00:00.000Z"),
    );
  });

  it("does not collapse distinct invalid card values in otherwise identical events", async () => {
    await ingestEvents("device-1", [
      { ...event, serialNo: null, cardNo: " : " },
      { ...event, serialNo: null, cardNo: " - " },
    ]);
    const [first, second] = db.accessEvent.upsert.mock.calls.map(([args]) => args);
    expect(first.where.dedupeKey).not.toBe(second.where.dedupeKey);
  });

  it("durably quarantines very deep JSON as serializable text and deduplicates it", async () => {
    let nested: unknown = "bottom";
    for (let i = 0; i < 20000; i++) nested = { child: nested };
    const raw = { time: "bad", payload: nested };
    db.eventQuarantine.upsert.mockImplementation(async (args) => {
      // Prisma serializes query arguments; a mock must not hide stack overflow.
      JSON.stringify(args);
      return {};
    });
    db.device.findUnique.mockResolvedValue({
      id: "deep",
      enabled: true,
      lastEventAt: new Date(time),
    });
    db.device.update.mockResolvedValue({});
    fetchEvents.mockResolvedValue({ events: [raw, raw], nextPosition: null });
    await pollDeviceEvents("deep", new Date("2026-12-18T10:01:00Z"));
    const [first, second] = db.eventQuarantine.upsert.mock.calls.map(([args]) => args);
    expect(first.where.dedupeKey).toBe(second.where.dedupeKey);
    expect(first.create.rawPayload).toMatchObject({ encoding: "canonical-json-text" });
    let decoded: any = JSON.parse(first.create.rawPayload.json);
    expect(decoded.time).toBe("bad");
    decoded = decoded.payload;
    for (let i = 0; i < 20000; i++) decoded = decoded.child;
    expect(decoded).toBe("bottom");
    expect(db.device.update.mock.calls.at(-1)?.[0].data.lastEventAt).toEqual(
      new Date("2026-12-18T10:01:00Z"),
    );
  });

  it("quarantines deep valid-looking events before Prisma sees their nested payload", async () => {
    let nested: unknown = ["bottom"];
    for (let i = 0; i < 20000; i++) nested = [nested];
    db.eventQuarantine.upsert.mockImplementation(async (args) => {
      JSON.stringify(args);
      return {};
    });
    await ingestEvents("device-1", [{ ...event, extra: nested }]);
    expect(db.accessEvent.upsert).not.toHaveBeenCalled();
    const data = db.eventQuarantine.upsert.mock.calls[0][0].create;
    expect(data.error).toBe("Event nesting exceeds safe limit");
    let value: any = JSON.parse(data.rawPayload.json).extra;
    for (let i = 0; i < 20000; i++) value = value[0];
    expect(value[0]).toBe("bottom");
  });

  it("deduplicates malformed objects irrespective of JSON object key order", async () => {
    await ingestEvents("device-1", [
      { time: "bad", data: { b: 2, a: [1, 2] } },
      { data: { a: [1, 2], b: 2 }, time: "bad" },
    ]);
    const [first, second] = db.eventQuarantine.upsert.mock.calls.map(([args]) => args);
    expect(first.where.dedupeKey).toBe(second.where.dedupeKey);
  });

  it("preserves JSON strings PostgreSQL jsonb cannot represent in an encoded quarantine record", async () => {
    const raw = { time: "bad", data: "before\u0000after" };
    await ingestEvents("device-1", [raw]);
    const data = db.eventQuarantine.upsert.mock.calls[0][0].create;
    expect(data.rawPayload.encoding).toBe("canonical-json-text");
    expect(data.rawPayload.json).not.toContain("\u0000");
    expect(JSON.parse(data.rawPayload.json)).toEqual(raw);
  });
});

describe("event queries", () => {
  it("uses all requested filters and pagination against stored events", async () => {
    db.accessEvent.findMany.mockResolvedValue([{ id: "e" }]);
    db.accessEvent.count.mockResolvedValue(1);
    const filters = {
      from: new Date(time),
      to: new Date("2026-12-19T00:00:00Z"),
      deviceId: "d",
      personId: "p",
      result: "UNKNOWN" as const,
      q: "abc",
      page: 2,
      pageSize: 10,
    };
    expect(await listEvents(filters)).toMatchObject({
      events: [{ id: "e" }],
      total: 1,
      page: 2,
      pageSize: 10,
    });
    const args = db.accessEvent.findMany.mock.calls[0][0];
    expect(args.where).toMatchObject({
      deviceId: "d",
      personId: "p",
      eventTime: { gte: filters.from, lte: filters.to },
    });
    expect(args.where.OR).toBeDefined();
    expect(args.skip).toBe(10);
    expect(args.take).toBe(10);
  });

  it("returns recent counts including absent categories", async () => {
    db.accessEvent.groupBy.mockResolvedValue([{ result: "DENIED", _count: { _all: 2 } }]);
    expect(await eventSummary()).toMatchObject({
      counts: { GRANTED: 0, DENIED: 0, ALARM: 0, UNKNOWN: 2 },
      total: 2,
    });
  });

  it("exposes pre-migration classifications as UNKNOWN and excludes them from DENIED searches", async () => {
    db.accessEvent.findMany.mockResolvedValue([{ id: "old", result: "DENIED" }]);
    db.accessEvent.count.mockResolvedValue(1);
    const result = await listEvents({ page: 1, pageSize: 10 });
    expect(result.events[0].result).toBe("UNKNOWN");
    const denied = await listEvents({ result: "DENIED", page: 1, pageSize: 10 });
    expect(denied).toMatchObject({ events: [], total: 0 });
  });
});

describe("polling", () => {
  it("does not advance the cursor when a database deadline interrupts ingestion", async () => {
    db.device.findUnique.mockResolvedValue({
      id: "d",
      enabled: true,
      lastEventAt: new Date(time),
    });
    db.device.update.mockResolvedValue({});
    fetchEvents.mockResolvedValue({ events: [event], nextPosition: null });
    db.accessEvent.upsert.mockRejectedValueOnce(new Error("statement timeout"));

    await expect(pollDeviceEvents("d", new Date("2026-12-18T10:01:00Z"))).rejects.toThrow();
    expect(db.$transaction).toHaveBeenCalledWith(expect.any(Function), {
      maxWait: expect.any(Number),
      timeout: expect.any(Number),
    });
    expect(db.$executeRawUnsafe).toHaveBeenCalledWith("SET LOCAL statement_timeout = 5000");
    expect(db.device.update.mock.calls.every(([args]) => !("lastEventAt" in args.data))).toBe(true);
  });

  it("bounds the device scan with a database statement deadline", async () => {
    db.device.findMany.mockResolvedValue([]);
    await pollEventsOnce();
    expect(db.$transaction).toHaveBeenCalledWith(expect.any(Function), {
      maxWait: 5000,
      timeout: 5000,
    });
    expect(db.$executeRawUnsafe).toHaveBeenCalledWith("SET LOCAL statement_timeout = 5000");
  });
  it("resumes from the persisted cursor with overlap and advances after ingestion", async () => {
    const cursor = new Date("2026-12-18T09:59:00Z");
    db.device.findUnique.mockResolvedValue({ id: "d", enabled: true, lastEventAt: cursor });
    clientForDevice.mockReturnValue({});
    fetchEvents.mockResolvedValue({ events: [event], nextPosition: null });
    db.device.update.mockResolvedValue({});
    await pollDeviceEvents("d", new Date("2026-12-18T10:01:00Z"));
    expect(fetchEvents.mock.calls[0][1]).toMatchObject({
      startTime: new Date("2026-12-18T09:58:59Z"),
      endTime: new Date("2026-12-18T10:01:00Z"),
    });
    expect(db.device.update.mock.calls.at(-1)?.[0].data.lastEventAt).toEqual(
      new Date("2026-12-18T10:01:00Z"),
    );
    expect(db.accessEvent.upsert.mock.invocationCallOrder[0]).toBeLessThan(
      db.device.update.mock.invocationCallOrder.at(-1)!,
    );
  });

  it("persists the initial anchor before fetching without advancing the event cursor on failure", async () => {
    db.device.findUnique.mockResolvedValue({ id: "d", enabled: true, lastEventAt: null });
    db.device.update.mockResolvedValue({});
    fetchEvents.mockRejectedValue(new Error("secret password"));
    await expect(pollDeviceEvents("d", new Date(time))).rejects.toThrow();
    expect(fetchEvents.mock.calls[0][1].startTime).toEqual(new Date(time));
    expect(db.device.update.mock.calls[0][0].data).toMatchObject({
      eventSearchStartAt: new Date(time),
    });
    expect(db.device.update.mock.calls.every(([args]) => !("lastEventAt" in args.data))).toBe(true);
  });

  it("does not persist an unusable search window when the cursor is in the future", async () => {
    db.device.findUnique.mockResolvedValue({
      id: "d",
      enabled: true,
      lastEventAt: new Date("2026-12-18T11:00:00Z"),
    });
    await expect(pollDeviceEvents("d", new Date(time))).rejects.toThrow();
    expect(db.device.update).not.toHaveBeenCalled();
    expect(fetchEvents).not.toHaveBeenCalled();
  });

  it("continues after a device error and records a sanitized error", async () => {
    db.device.findMany.mockResolvedValue([{ id: "bad" }, { id: "good" }]);
    db.device.findUnique.mockImplementation(async ({ where }) => ({
      id: where.id,
      enabled: true,
      lastEventAt: null,
    }));
    fetchEvents
      .mockRejectedValueOnce(new Error("secret password"))
      .mockResolvedValueOnce({ events: [], nextPosition: null });
    db.device.update.mockResolvedValue({});
    await pollEventsOnce();
    expect(fetchEvents).toHaveBeenCalledTimes(2);
    const updates = db.device.update.mock.calls.map(([arg]) => arg);
    expect(
      updates.find((arg) => arg.where.id === "bad" && arg.data.lastError)?.data.lastError,
    ).not.toContain("secret");
    expect(
      updates.find((arg) => arg.where.id === "good" && arg.data.lastEventAt)?.data.lastEventAt,
    ).toBeInstanceOf(Date);
  });

  it("does not advance the cursor when ingestion fails", async () => {
    db.device.findUnique.mockResolvedValue({ id: "d", enabled: true, lastEventAt: new Date(time) });
    fetchEvents.mockResolvedValue({ events: [event], nextPosition: null });
    db.accessEvent.upsert.mockRejectedValue(new Error("DB failed"));
    await expect(pollDeviceEvents("d", new Date("2026-12-18T10:01:00Z"))).rejects.toThrow();
    expect(
      db.device.update.mock.calls.every(
        ([args]) => !("lastEventAt" in args.data) && !args.data.eventSearchPosition,
      ),
    ).toBe(true);
  });

  it("advances only after a malformed event has been quarantined", async () => {
    const cursor = new Date(time);
    const now = new Date("2026-12-18T10:01:00Z");
    db.device.findUnique.mockResolvedValue({ id: "d", enabled: true, lastEventAt: cursor });
    fetchEvents.mockResolvedValue({ events: [{ ...event, time: "bad" }], nextPosition: null });
    db.device.update.mockResolvedValue({});
    await pollDeviceEvents("d", now);
    expect(db.eventQuarantine.upsert).toHaveBeenCalledOnce();
    expect(db.device.update.mock.calls.at(-1)?.[0].data.lastEventAt).toEqual(now);
    expect(db.eventQuarantine.upsert.mock.invocationCallOrder[0]).toBeLessThan(
      db.device.update.mock.invocationCallOrder.at(-1)!,
    );
    db.device.update.mockClear();
    db.eventQuarantine.upsert.mockRejectedValue(new Error("database failed"));
    await expect(pollDeviceEvents("d", now)).rejects.toThrow();
    expect(
      db.device.update.mock.calls.every(
        ([args]) => !("lastEventAt" in args.data) && !args.data.eventSearchPosition,
      ),
    ).toBe(true);
  });

  it("resumes the persisted first anchor after a failed fetch and module restart", async () => {
    const device: Record<string, unknown> = { id: "new-device", enabled: true, lastEventAt: null };
    db.device.findUnique.mockImplementation(async () => ({ ...device }));
    db.device.update.mockImplementation(async ({ data }) => {
      Object.assign(device, data);
      return { ...device };
    });
    fetchEvents
      .mockRejectedValueOnce(new Error("failed"))
      .mockResolvedValueOnce({ events: [], nextPosition: null });
    await expect(pollDeviceEvents("new-device", new Date(time))).rejects.toThrow();
    vi.resetModules();
    const restarted = await import("../services/eventService.js");
    await restarted.pollDeviceEvents("new-device", new Date("2026-12-18T10:01:00Z"));
    expect(fetchEvents.mock.calls[1][1].startTime).toEqual(new Date(time));
  });

  it("checkpoints capped pages and resumes the same search window without advancing the cursor", async () => {
    const prior = new Date("2026-12-18T09:59:00Z");
    const end = new Date("2026-12-18T10:01:00Z");
    const device: Record<string, unknown> = {
      id: "d",
      enabled: true,
      lastEventAt: prior,
      eventSearchStartAt: null,
    };
    db.device.findUnique.mockImplementation(async () => ({ ...device }));
    db.device.update.mockImplementation(async ({ data }) => {
      Object.assign(device, data);
      return { ...device };
    });
    fetchEvents
      .mockResolvedValueOnce({ events: [event], nextPosition: 2 })
      .mockResolvedValueOnce({ events: [event], nextPosition: null });
    await pollDeviceEvents("d", end);
    expect(device.lastEventAt).toEqual(prior);
    expect(device.eventSearchPosition).toBe(2);
    const first = fetchEvents.mock.calls[0][1];
    expect(first.maxPages).toBeLessThanOrEqual(2);
    vi.resetModules();
    const restarted = await import("../services/eventService.js");
    await restarted.pollDeviceEvents("d", new Date("2026-12-18T10:05:00Z"));
    expect(fetchEvents.mock.calls[1][1]).toMatchObject({
      startTime: first.startTime,
      endTime: first.endTime,
      searchId: first.searchId,
      startPosition: 2,
    });
    expect(device.lastEventAt).toEqual(end);
    expect(device.eventSearchStartAt).toBeNull();
  });

  it("starts another device while the first device is still fetching", async () => {
    db.device.findMany.mockResolvedValue([{ id: "slow" }, { id: "fast" }]);
    db.device.findUnique.mockImplementation(async ({ where }) => ({
      id: where.id,
      enabled: true,
      lastEventAt: new Date(time),
    }));
    clientForDevice.mockImplementation((device) => device.id);
    let finish!: (value: unknown) => void;
    fetchEvents.mockImplementation((client) =>
      client === "slow"
        ? new Promise((resolve) => {
            finish = resolve;
          })
        : Promise.resolve({ events: [], nextPosition: null }),
    );
    db.device.update.mockResolvedValue({});
    const run = pollEventsOnce();
    await vi.waitFor(() =>
      expect(
        db.device.update.mock.calls.some(
          ([arg]) => arg.where.id === "fast" && arg.data.lastEventAt,
        ),
      ).toBe(true),
    );
    finish({ events: [], nextPosition: null });
    await run;
  });

  it("continues scheduling idle devices while a different device remains in flight", async () => {
    vi.useFakeTimers();
    db.device.findMany.mockResolvedValue([{ id: "slow" }, { id: "fast" }]);
    db.device.findUnique.mockImplementation(async ({ where }) => ({
      id: where.id,
      enabled: true,
      lastEventAt: new Date(time),
    }));
    clientForDevice.mockImplementation((device) => device.id);
    db.device.update.mockResolvedValue({});
    let release!: (value: unknown) => void;
    fetchEvents.mockImplementation((client) =>
      client === "slow"
        ? new Promise((resolve) => {
            release = resolve;
          })
        : Promise.resolve({ events: [], nextPosition: null }),
    );
    const stop = startEventPolling();
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(60000);
    expect(fetchEvents.mock.calls.filter(([client]) => client === "slow")).toHaveLength(1);
    expect(fetchEvents.mock.calls.filter(([client]) => client === "fast")).toHaveLength(2);
    let stopped = false;
    const closing = stop().then(() => {
      stopped = true;
    });
    await vi.advanceTimersByTimeAsync(120000);
    expect(stopped).toBe(false);
    expect(fetchEvents.mock.calls.filter(([client]) => client === "fast")).toHaveLength(2);
    release({ events: [], nextPosition: null });
    await closing;
    expect(stopped).toBe(true);
    vi.useRealTimers();
  });

  it("aborts polling when the advisory lock is no longer held", async () => {
    db.$queryRawUnsafe
      .mockResolvedValueOnce([{ acquired: true }])
      .mockResolvedValueOnce([{ held: false }]);
    db.device.findMany.mockResolvedValue([{ id: "stale" }]);
    await pollEventsOnce();
    expect(db.$queryRawUnsafe).toHaveBeenNthCalledWith(
      1,
      "SELECT pg_try_advisory_lock(723194) AS acquired",
    );
    expect(db.$queryRawUnsafe).toHaveBeenNthCalledWith(
      2,
      "SELECT EXISTS (SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND pid = pg_backend_pid() AND classid = 0 AND objid = 723194 AND objsubid = 1) AS held",
    );
    expect(db.device.findMany).not.toHaveBeenCalled();
    expect(fetchEvents).not.toHaveBeenCalled();
  });

  it("does not overlap interval runs and stops future polls on shutdown", async () => {
    vi.useFakeTimers();
    let finish!: (value: never[]) => void;
    db.device.findMany.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    const stop = startEventPolling();
    await vi.advanceTimersByTimeAsync(120000);
    expect(db.device.findMany).toHaveBeenCalledTimes(1);
    finish([]);
    await vi.advanceTimersByTimeAsync(0);
    await stop();
    await vi.advanceTimersByTimeAsync(120000);
    expect(db.device.findMany).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });

  it("waits for an in-flight device before shutdown completes", async () => {
    vi.useFakeTimers();
    db.device.findMany.mockResolvedValue([{ id: "slow" }]);
    db.device.findUnique.mockResolvedValue({
      id: "slow",
      enabled: true,
      lastEventAt: new Date(time),
    });
    db.device.update.mockResolvedValue({});
    let finish!: (value: unknown) => void;
    fetchEvents.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    const stop = startEventPolling();
    await vi.advanceTimersByTimeAsync(0);
    let stopped = false;
    const closing = stop().then(() => {
      stopped = true;
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(stopped).toBe(false);
    finish({ events: [], nextPosition: null });
    await closing;
    expect(stopped).toBe(true);
    vi.useRealTimers();
  });

  it("does not start jobs from a device scan that finishes after shutdown", async () => {
    vi.useFakeTimers();
    let finish!: (value: { id: string }[]) => void;
    db.device.findMany.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    const stop = startEventPolling();
    await vi.advanceTimersByTimeAsync(0);
    const closing = stop();
    finish([{ id: "late" }]);
    await closing;
    expect(db.device.findUnique).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(120000);
    expect(db.device.findMany).toHaveBeenCalledOnce();
    vi.useRealTimers();
  });
});
