import { beforeEach, describe, expect, it, vi } from "vitest";

const { db, fetchEvents, clientForDevice } = vi.hoisted(() => ({
  db: {
    device: { findUnique: vi.fn(), update: vi.fn(), findMany: vi.fn() },
    card: { findUnique: vi.fn() },
    accessEvent: { upsert: vi.fn(), findMany: vi.fn(), count: vi.fn(), groupBy: vi.fn() },
  },
  fetchEvents: vi.fn(),
  clientForDevice: vi.fn(),
}));
vi.mock("../db.js", () => ({ prisma: db }));
vi.mock("../services/deviceService.js", () => ({ clientForDevice }));
vi.mock("../integrations/hikvision/hikvisionApi.js", () => ({ fetchAcsEvents: fetchEvents }));
import { ingestEvents, listEvents, pollDeviceEvents, eventSummary } from "../services/eventService.js";
import { pollEventsOnce, startEventPolling } from "../jobs/pollEvents.js";

const time = "2026-12-18T10:00:00.000Z";
const event = { time, major: 5, minor: 1, cardNo: "aa:bb", serialNo: 42 };

beforeEach(() => {
  vi.resetAllMocks();
  db.card.findUnique.mockResolvedValue({ personId: "person-1" });
  db.accessEvent.upsert.mockResolvedValue({});
});

describe("event ingestion", () => {
  it("deduplicates normalized events and links the matching person", async () => {
    await ingestEvents("device-1", [event, { ...event, cardNo: "AA-BB" }]);
    const [first, second] = db.accessEvent.upsert.mock.calls.map(([args]) => args);
    expect(first.where.dedupeKey).toBe(second.where.dedupeKey);
    expect(first.create).toMatchObject({ cardNo: "AABB", personId: "person-1", result: "GRANTED", rawPayload: event });
    expect(first.update).toEqual({});
  });

  it("stores unmatched cards and maps only documented code pairs", async () => {
    db.card.findUnique.mockResolvedValue(null);
    await ingestEvents("device-1", [
      { ...event, minor: 3 }, { ...event, major: 1, minor: 1028 }, { ...event, major: 5, minor: 999 },
    ]);
    expect(db.accessEvent.upsert.mock.calls.map(([arg]) => [arg.create.personId, arg.create.result]))
      .toEqual([[null, "DENIED"], [null, "ALARM"], [null, "UNKNOWN"]]);
  });

  it("does not ingest an event without a valid timestamp", async () => {
    await expect(ingestEvents("device-1", [{ ...event, time: "bad" }])).rejects.toThrow();
    expect(db.accessEvent.upsert).not.toHaveBeenCalled();
  });
});

describe("event queries", () => {
  it("uses all requested filters and pagination against stored events", async () => {
    db.accessEvent.findMany.mockResolvedValue([{ id: "e" }]);
    db.accessEvent.count.mockResolvedValue(1);
    const filters = { from: new Date(time), to: new Date("2026-12-19T00:00:00Z"), deviceId: "d", personId: "p", result: "DENIED" as const, q: "abc", page: 2, pageSize: 10 };
    expect(await listEvents(filters)).toMatchObject({ events: [{ id: "e" }], total: 1, page: 2, pageSize: 10 });
    const args = db.accessEvent.findMany.mock.calls[0][0];
    expect(args.where).toMatchObject({ deviceId: "d", personId: "p", result: "DENIED", eventTime: { gte: filters.from, lte: filters.to } });
    expect(args.where.OR).toBeDefined();
    expect(args.skip).toBe(10);
    expect(args.take).toBe(10);
  });

  it("returns recent counts including absent categories", async () => {
    db.accessEvent.groupBy.mockResolvedValue([{ result: "DENIED", _count: { _all: 2 } }]);
    expect(await eventSummary()).toMatchObject({ counts: { GRANTED: 0, DENIED: 2, ALARM: 0, UNKNOWN: 0 }, total: 2 });
  });
});

describe("polling", () => {
  it("resumes from the persisted cursor with overlap and advances after ingestion", async () => {
    const cursor = new Date("2026-12-18T09:59:00Z");
    db.device.findUnique.mockResolvedValue({ id: "d", enabled: true, lastEventAt: cursor });
    clientForDevice.mockReturnValue({});
    fetchEvents.mockResolvedValue([event]);
    db.device.update.mockResolvedValue({});
    await pollDeviceEvents("d", new Date("2026-12-18T10:01:00Z"));
    expect(fetchEvents.mock.calls[0][1]).toMatchObject({ startTime: new Date("2026-12-18T09:58:59Z"), endTime: new Date("2026-12-18T10:01:00Z") });
    expect(db.device.update.mock.calls[0][0].data.lastEventAt).toEqual(new Date("2026-12-18T10:01:00Z"));
    expect(db.accessEvent.upsert.mock.invocationCallOrder[0]).toBeLessThan(db.device.update.mock.invocationCallOrder[0]);
  });

  it("starts a new device at now and never advances the cursor on failure", async () => {
    db.device.findUnique.mockResolvedValue({ id: "d", enabled: true, lastEventAt: null });
    fetchEvents.mockRejectedValue(new Error("secret password"));
    await expect(pollDeviceEvents("d", new Date(time))).rejects.toThrow();
    expect(fetchEvents.mock.calls[0][1].startTime).toEqual(new Date(time));
    expect(db.device.update).not.toHaveBeenCalled();
  });

  it("continues after a device error and records a sanitized error", async () => {
    db.device.findMany.mockResolvedValue([{ id: "bad" }, { id: "good" }]);
    db.device.findUnique.mockImplementation(async ({ where }) => ({ id: where.id, enabled: true, lastEventAt: null }));
    fetchEvents.mockRejectedValueOnce(new Error("secret password")).mockResolvedValueOnce([]);
    db.device.update.mockResolvedValue({});
    await pollEventsOnce();
    expect(fetchEvents).toHaveBeenCalledTimes(2);
    expect(db.device.update.mock.calls[0][0].data.lastError).not.toContain("secret");
    expect(db.device.update.mock.calls[1][0].data.lastEventAt).toBeInstanceOf(Date);
  });

  it("does not advance the cursor when ingestion fails", async () => {
    db.device.findUnique.mockResolvedValue({ id: "d", enabled: true, lastEventAt: new Date(time) });
    fetchEvents.mockResolvedValue([event]);
    db.accessEvent.upsert.mockRejectedValue(new Error("DB failed"));
    await expect(pollDeviceEvents("d", new Date("2026-12-18T10:01:00Z"))).rejects.toThrow();
    expect(db.device.update).not.toHaveBeenCalled();
  });

  it("retries a failed first poll from its original start while the process remains running", async () => {
    db.device.findUnique.mockResolvedValue({ id: "new-device", enabled: true, lastEventAt: null });
    fetchEvents.mockRejectedValueOnce(new Error("failed")).mockResolvedValueOnce([]);
    db.device.update.mockResolvedValue({});
    await expect(pollDeviceEvents("new-device", new Date(time))).rejects.toThrow();
    await pollDeviceEvents("new-device", new Date("2026-12-18T10:01:00Z"));
    expect(fetchEvents.mock.calls[1][1].startTime).toEqual(new Date(time));
  });

  it("does not overlap interval runs and stops future polls on shutdown", async () => {
    vi.useFakeTimers();
    let finish!: (value: never[]) => void;
    db.device.findMany.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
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
});
