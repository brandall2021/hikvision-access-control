import { beforeEach, describe, expect, it, vi } from "vitest";

const { db, api } = vi.hoisted(() => ({
  db: {
    user: { findUnique: vi.fn(), findMany: vi.fn() },
    device: { findUnique: vi.fn() },
    person: { findUnique: vi.fn() },
    notification: { upsert: vi.fn(), findMany: vi.fn(), count: vi.fn(), updateMany: vi.fn() },
    personDeviceSync: { upsert: vi.fn(), update: vi.fn(), findMany: vi.fn() },
    accessRule: { findMany: vi.fn() },
    $queryRaw: vi.fn(),
    $transaction: vi.fn(),
  },
  api: {
    upsertUser: vi.fn(),
    upsertCard: vi.fn(),
    revokeCard: vi.fn(),
    applyAccess: vi.fn(),
    unlinkAccess: vi.fn(),
  },
}));

vi.mock("../db.js", () => ({ prisma: db }));
vi.mock("../integrations/hikvision/hikvisionApi.js", () => api);
vi.mock("../services/deviceService.js", () => ({ clientForDevice: vi.fn(() => ({})) }));

import { buildApp } from "../app.js";
import { syncPersonToDevice } from "../services/syncService.js";

const adminId = "00000000-0000-4000-8000-000000000001";
const operatorId = "00000000-0000-4000-8000-000000000002";
const actorId = "00000000-0000-4000-8000-000000000010";

beforeEach(() => {
  vi.clearAllMocks();
  db.$transaction.mockImplementation(async (fn) => fn(db));
  db.user.findUnique.mockResolvedValue({
    id: actorId,
    username: "actor",
    name: "Actor",
    role: "ADMIN",
    active: true,
    tokenVersion: 0,
  });
  db.user.findMany.mockResolvedValue([{ id: adminId }, { id: operatorId }]);
  db.device.findUnique.mockResolvedValue({
    id: "device-1",
    name: "Entrada",
    location: "Principal",
  });
  db.person.findUnique.mockResolvedValue({
    id: "person-1",
    firstName: "Ana",
    lastName: "López",
    employeeNo: "EMP123",
  });
  db.notification.upsert.mockImplementation(async (args) => ({
    id: `n-${db.notification.upsert.mock.calls.length}`,
    read: false,
    createdAt: new Date("2026-12-21T10:00:00Z"),
    ...args.create,
  }));
  db.notification.findMany.mockResolvedValue([]);
  db.notification.count.mockResolvedValue(0);
  db.notification.updateMany.mockResolvedValue({ count: 0 });
  api.applyAccess.mockRejectedValue(new Error("device offline"));
});

describe("notificaciones", () => {
  it("crea notificaciones para ADMIN y OPERATOR ante un error de sync y excluye a VIEWER", async () => {
    db.person.findUnique.mockResolvedValue({
      id: "person-1",
      employeeNo: "EMP123",
      firstName: "Ana",
      lastName: "López",
      active: true,
      cards: [{ cardNoNormalized: "100", active: true }],
      accessRules: [
        {
          enabled: true,
          schedule: { windows: [{ dayOfWeek: 1, startTime: "08:00", endTime: "17:00" }] },
        },
      ],
    });
    db.device.findUnique.mockResolvedValue({
      id: "device-1",
      enabled: true,
      name: "Entrada",
      location: "Principal",
    });
    const result = await syncPersonToDevice("person-1", "device-1");
    expect(result.status).toBe("ERROR");
    expect(db.notification.upsert.mock.calls.map(([args]) => args.create.userId)).toEqual([
      adminId,
      operatorId,
    ]);
    expect(
      db.notification.upsert.mock.calls.every(([args]) => args.create.type === "SYNC_ERROR"),
    ).toBe(true);
    expect(db.notification.upsert.mock.calls.map(([args]) => args.where.dedupeKey)).toHaveLength(2);
    expect(db.notification.upsert.mock.calls[0][0].where.dedupeKey).not.toBe(
      db.notification.upsert.mock.calls[1][0].where.dedupeKey,
    );
  });

  it("lista solo las notificaciones del usuario autenticado y marca una como leída", async () => {
    db.notification.findMany.mockResolvedValueOnce([
      {
        id: "n-1",
        type: "SYNC_ERROR",
        title: "Fallo de sincronización",
        body: "Body",
        entityType: null,
        entityId: null,
        read: false,
        createdAt: new Date("2026-12-21T10:00:00Z"),
      },
    ]);
    db.notification.count
      .mockResolvedValueOnce(1)
      .mockResolvedValueOnce(1)
      .mockResolvedValueOnce(0);
    db.notification.updateMany
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 1 });
    const app = await buildApp();
    const token = app.jwt.sign({
      id: actorId,
      sub: actorId,
      username: "actor",
      role: "ADMIN",
      ver: 0,
      exp: Math.floor(Date.now() / 1000) + 3600,
    });
    const list = await app.inject({
      url: "/api/notifications?page=1&pageSize=10",
      headers: { cookie: `session=${token}` },
    });
    expect(list.statusCode).toBe(200);
    expect(db.notification.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { userId: actorId } }),
    );
    expect(list.json()).toMatchObject({
      meta: { page: 1, pageSize: 10, total: 1 },
      unreadCount: 1,
    });

    const read = await app.inject({
      method: "POST",
      url: "/api/notifications/00000000-0000-4000-8000-000000000001/read",
      headers: { cookie: `session=${token}` },
    });
    expect(read.statusCode).toBe(200);
    expect(db.notification.updateMany).toHaveBeenCalledWith({
      where: { id: "00000000-0000-4000-8000-000000000001", userId: actorId },
      data: { read: true },
    });

    const readAll = await app.inject({
      method: "POST",
      url: "/api/notifications/read-all",
      headers: { cookie: `session=${token}` },
    });
    expect(readAll.statusCode).toBe(200);
    expect(db.notification.updateMany).toHaveBeenLastCalledWith({
      where: { userId: actorId, read: false },
      data: { read: true },
    });
    await app.close();
  });

  it("no falla si la notificación no se puede persistir", async () => {
    db.notification.upsert.mockRejectedValueOnce(new Error("notification down"));
    const result = await syncPersonToDevice("person-1", "device-1");
    expect(result.status).toBe("ERROR");
  });

  it("rechaza leer una notificación ajena", async () => {
    const app = await buildApp();
    const token = app.jwt.sign({
      id: actorId,
      sub: actorId,
      username: "actor",
      role: "ADMIN",
      ver: 0,
      exp: Math.floor(Date.now() / 1000) + 3600,
    });
    db.notification.updateMany.mockResolvedValueOnce({ count: 0 });
    const res = await app.inject({
      method: "POST",
      url: "/api/notifications/00000000-0000-4000-8000-000000000099/read",
      headers: { cookie: `session=${token}` },
    });
    expect(res.statusCode).toBe(404);
    await app.close();
  });
});
