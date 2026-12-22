import { beforeEach, describe, expect, it, vi } from "vitest";

const { db } = vi.hoisted(() => ({
  db: {
    eventQuarantine: { findMany: vi.fn(), count: vi.fn(), delete: vi.fn(), deleteMany: vi.fn() },
    accessEvent: { findMany: vi.fn(), deleteMany: vi.fn() },
    device: { findMany: vi.fn() },
    user: { findUnique: vi.fn() },
    $queryRaw: vi.fn(),
    $queryRawUnsafe: vi.fn(),
  },
}));

vi.mock("../db.js", () => ({ prisma: db }));
vi.mock("../jobs/pollingLockClient.js", () => ({ pollingLockClient: db }));

import { buildApp } from "../app.js";
import { listQuarantine } from "../services/eventService.js";
import { cleanupOldEvents } from "../services/retentionService.js";
import { releasePollingLock, tryAcquirePollingLock } from "../jobs/pollEvents.js";

const adminId = "00000000-0000-4000-8000-000000000001";
const viewerId = "00000000-0000-4000-8000-000000000002";

describe("quarantine and retention", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    db.$queryRaw.mockResolvedValue([{ acquired: true }]);
    db.eventQuarantine.findMany.mockResolvedValue([]);
    db.eventQuarantine.count.mockResolvedValue(0);
    db.eventQuarantine.delete.mockResolvedValue({});
    db.eventQuarantine.deleteMany.mockResolvedValue({ count: 0 });
    db.accessEvent.findMany.mockResolvedValue([]);
    db.accessEvent.deleteMany.mockResolvedValue({ count: 0 });
    db.$queryRawUnsafe.mockImplementation(async (sql: string) => {
      if (sql.includes("pg_try_advisory_lock")) return [{ acquired: true }];
      if (sql.includes("pg_advisory_unlock")) return [{ released: true }];
      if (sql.includes("pg_locks")) return [{ held: true }];
      return [];
    });
    db.user.findUnique.mockResolvedValue({
      id: adminId,
      username: "admin",
      name: "Admin",
      role: "ADMIN",
      active: true,
      tokenVersion: 0,
    });
  });

  it("acquires and releases the polling advisory lock", async () => {
    db.$queryRawUnsafe.mockResolvedValueOnce([{ acquired: true }]).mockResolvedValueOnce(undefined);
    expect(await tryAcquirePollingLock()).toBe(true);
    expect(await tryAcquirePollingLock()).toBe(false);
    await releasePollingLock();
    expect(db.$queryRawUnsafe).toHaveBeenNthCalledWith(
      1,
      "SELECT pg_try_advisory_lock(723194) AS acquired",
    );
    expect(db.$queryRawUnsafe).toHaveBeenNthCalledWith(2, "SELECT pg_advisory_unlock(723194)");
  });

  it("cleans up old access events and quarantines in batches", async () => {
    db.accessEvent.findMany
      .mockResolvedValueOnce([{ id: "old-1" }, { id: "old-2" }])
      .mockResolvedValueOnce([]);
    db.eventQuarantine.findMany.mockResolvedValueOnce([{ id: "q-1" }]).mockResolvedValueOnce([]);
    db.accessEvent.deleteMany.mockResolvedValueOnce({ count: 2 });
    db.eventQuarantine.deleteMany.mockResolvedValueOnce({ count: 1 });
    const deleted = await cleanupOldEvents(new Date("2026-12-31T00:00:00Z"));
    expect(deleted).toBe(3);
    expect(db.accessEvent.deleteMany).toHaveBeenCalledWith({
      where: { id: { in: ["old-1", "old-2"] } },
    });
    expect(db.eventQuarantine.deleteMany).toHaveBeenCalledWith({ where: { id: { in: ["q-1"] } } });
  });

  it("lets admins inspect and delete quarantine rows while blocking viewers", async () => {
    db.eventQuarantine.findMany.mockResolvedValue([
      {
        id: "00000000-0000-4000-8000-0000000000a1",
        deviceId: "device-1",
        error: "Invalid event timestamp",
        rawPayload: { time: "bad" },
        createdAt: new Date("2026-12-18T10:00:00Z"),
        device: { id: "device-1", name: "Gate", location: "Lobby" },
      },
    ]);
    db.eventQuarantine.count.mockResolvedValue(1);
    const app = await buildApp();

    db.user.findUnique.mockResolvedValue({
      id: viewerId,
      username: "viewer",
      name: "Viewer",
      role: "VIEWER",
      active: true,
      tokenVersion: 0,
    });
    const viewerToken = app.jwt.sign({
      id: viewerId,
      sub: viewerId,
      username: "viewer",
      role: "VIEWER",
      ver: 0,
      exp: Math.floor(Date.now() / 1000) + 3600,
    });
    expect(
      (
        await app.inject({
          url: "/api/events/quarantine",
          headers: { cookie: `session=${viewerToken}` },
        })
      ).statusCode,
    ).toBe(403);

    db.user.findUnique.mockResolvedValue({
      id: adminId,
      username: "admin",
      name: "Admin",
      role: "ADMIN",
      active: true,
      tokenVersion: 0,
    });
    const adminToken = app.jwt.sign({
      id: adminId,
      sub: adminId,
      username: "admin",
      role: "ADMIN",
      ver: 0,
      exp: Math.floor(Date.now() / 1000) + 3600,
    });
    const list = await app.inject({
      url: "/api/events/quarantine?page=1&pageSize=10",
      headers: { cookie: `session=${adminToken}` },
    });
    expect(list.statusCode).toBe(200);
    const body = list.json();
    expect(body.meta).toEqual({ page: 1, pageSize: 10, total: 1 });
    expect(db.eventQuarantine.findMany).toHaveBeenCalledOnce();
    expect(db.eventQuarantine.findMany.mock.calls[0][0]).toMatchObject({
      where: {},
      skip: 0,
      take: 10,
    });
    expect(db.eventQuarantine.findMany).toHaveBeenCalledOnce();
    expect((await listQuarantine({ page: 1, pageSize: 10 })).items[0].rawPayload).toEqual({
      time: "bad",
    });

    const removed = await app.inject({
      method: "DELETE",
      url: "/api/events/quarantine/00000000-0000-4000-8000-0000000000a1",
      headers: { cookie: `session=${adminToken}` },
    });
    expect(removed.statusCode).toBe(200);
    expect(db.eventQuarantine.delete).toHaveBeenCalledWith({
      where: { id: "00000000-0000-4000-8000-0000000000a1" },
    });
    await app.close();
  });
});
