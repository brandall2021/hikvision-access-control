import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { db } = vi.hoisted(() => ({
  db: {
    device: { findUnique: vi.fn(), update: vi.fn() },
    card: { findUnique: vi.fn() },
    accessEvent: { upsert: vi.fn() },
    eventQuarantine: { upsert: vi.fn() },
    user: { findMany: vi.fn() },
    notification: { upsert: vi.fn(), updateMany: vi.fn(), findMany: vi.fn(), count: vi.fn() },
    $transaction: vi.fn(),
    $executeRawUnsafe: vi.fn(),
  },
}));
vi.mock("../db.js", () => ({ prisma: db }));
vi.mock("../services/deviceService.js", async () => {
  const { HikvisionClient } = await import("../integrations/hikvision/client.js");
  return {
    clientForDevice: () =>
      new HikvisionClient({ host: "192.0.2.10", port: 80, username: "u", password: "p" }),
  };
});
import { pollDeviceEvents } from "../services/eventService.js";

const now = new Date("2026-12-18T10:01:00Z");
const nestedEvent = (value: string) =>
  `{"time":"bad","payload":${'{"a":'.repeat(120)}${value}${"}".repeat(120)}}`;
const responseBody = `{"AcsEvent":{"responseStatusStrg":"OK","numOfMatches":4,"InfoList":[${nestedEvent("1e400")},${nestedEvent("2e400")},${nestedEvent("-1e400")},${nestedEvent("null")}]}}`;

beforeEach(() => {
  vi.resetAllMocks();
  db.$transaction.mockImplementation(async (callback: (tx: typeof db) => Promise<unknown>) =>
    callback(db),
  );
  db.device.findUnique.mockResolvedValue({
    id: "device",
    enabled: true,
    lastEventAt: new Date("2026-12-18T10:00:00Z"),
  });
  db.device.update.mockResolvedValue({});
  db.user.findMany.mockResolvedValue([]);
  db.notification.upsert.mockResolvedValue({});
  db.notification.updateMany.mockResolvedValue({ count: 0 });
});
afterEach(() => vi.unstubAllGlobals());

describe("event numeric overflow at transport boundary", () => {
  it("preserves overflow distinctly from null through fetch, quarantine, and cursor update", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(responseBody)),
    );
    const records = new Map<string, any>();
    db.eventQuarantine.upsert.mockImplementation(async ({ where, create }) => {
      JSON.stringify(create);
      if (!records.has(where.dedupeKey)) records.set(where.dedupeKey, create);
      return create;
    });
    await pollDeviceEvents("device", now);
    expect(records.size).toBe(4);
    await pollDeviceEvents("device", now);
    expect(records.size).toBe(4);
    const saved = [...records.values()];
    const overflows = saved.filter((item) => item.rawPayload.encoding === "tagged-json-v1");
    expect(overflows).toHaveLength(3);
    const sources = overflows.map((overflow) => {
      let tagged = JSON.parse(overflow.rawPayload.json);
      expect(tagged[0]).toBe("object");
      tagged = tagged[1].find(([key]: string[]) => key === "payload")[1];
      for (let i = 0; i < 120; i++) tagged = tagged[1].find(([key]: string[]) => key === "a")[1];
      expect(tagged[0]).toBe("nonfinite-json-number");
      return tagged[1];
    });
    expect(sources).toEqual(["1e400", "2e400", "-1e400"]);
    expect(
      saved.some(
        (item) =>
          item.rawPayload.encoding === "canonical-json-text" &&
          item.rawPayload.json.includes(":null"),
      ),
    ).toBe(true);
    expect(db.device.update.mock.calls.at(-1)?.[0].data.lastEventAt).toEqual(now);
  });

  it("does not advance the cursor when a non-finite record cannot be quarantined", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(responseBody)),
    );
    db.eventQuarantine.upsert.mockRejectedValue(new Error("storage failed"));
    await expect(pollDeviceEvents("device", now)).rejects.toThrow("storage failed");
    expect(db.device.update.mock.calls.some(([arg]) => "lastEventAt" in arg.data)).toBe(false);
  });

  it("handles a deeply nested overflow response without recursive parser traversal", async () => {
    const depth = 20000;
    const event = `{"time":"bad","payload":${'{"a":'.repeat(depth)}1e400${"}".repeat(depth)}}`;
    const body = `{"AcsEvent":{"responseStatusStrg":"OK","numOfMatches":1,"InfoList":[${event}]}}`;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(body)),
    );
    db.eventQuarantine.upsert.mockImplementation(async ({ create }) => {
      JSON.stringify(create);
      return create;
    });
    await pollDeviceEvents("device", now);
    const data = db.eventQuarantine.upsert.mock.calls[0][0].create;
    let tagged = JSON.parse(data.rawPayload.json);
    tagged = tagged[1].find(([key]: string[]) => key === "payload")[1];
    for (let i = 0; i < depth; i++) tagged = tagged[1][0][1];
    expect(tagged).toEqual(["nonfinite-json-number", "1e400"]);
    expect(db.device.update.mock.calls.at(-1)?.[0].data.lastEventAt).toEqual(now);
  });

  it("quarantines a valid-looking overflow event separately from a null event", async () => {
    const body =
      '{"AcsEvent":{"responseStatusStrg":"OK","numOfMatches":2,"InfoList":[{"time":"2026-12-18T10:00:00Z","extra":1e400},{"time":"2026-12-18T10:00:00Z","extra":null}]}}';
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(body)),
    );
    db.eventQuarantine.upsert.mockResolvedValue({});
    db.accessEvent.upsert.mockResolvedValue({});
    await pollDeviceEvents("device", now);
    const quarantined = db.eventQuarantine.upsert.mock.calls[0][0].create;
    expect(quarantined.rawPayload.encoding).toBe("tagged-json-v1");
    expect(quarantined.rawPayload.json).toContain('"nonfinite-json-number","1e400"');
    expect(db.accessEvent.upsert.mock.calls[0][0].create.rawPayload.extra).toBeNull();
    expect(db.device.update.mock.calls.at(-1)?.[0].data.lastEventAt).toEqual(now);
  });

  it("does not confuse a vendor array resembling a tag with a numeric token", async () => {
    const body =
      '{"AcsEvent":{"responseStatusStrg":"OK","numOfMatches":2,"InfoList":[{"time":"bad","data":[1e400,["nonfinite-json-number","1e400"]]},{"time":"bad","data":[1e400,1e400]}]}}';
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(body)),
    );
    const saved = new Map<string, unknown>();
    db.eventQuarantine.upsert.mockImplementation(async ({ where, create }) => {
      saved.set(where.dedupeKey, create);
      return create;
    });
    await pollDeviceEvents("device", now);
    expect(saved.size).toBe(2);
  });

  it("fails closed if a duplicate key would hide an overflowing source literal", async () => {
    const body =
      '{"AcsEvent":{"responseStatusStrg":"OK","numOfMatches":1,"InfoList":[{"time":"bad","extra":1e400,"extra":null}]}}';
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(body)),
    );
    db.eventQuarantine.upsert.mockResolvedValue({});
    await expect(pollDeviceEvents("device", now)).rejects.toThrow();
    expect(db.device.update.mock.calls.some(([arg]) => "lastEventAt" in arg.data)).toBe(false);
    expect(db.eventQuarantine.upsert).not.toHaveBeenCalled();
  });
});
