import { beforeEach, describe, expect, it, vi } from "vitest";

const { db } = vi.hoisted(() => {
  const db = {
    auditLog: { create: vi.fn(), findMany: vi.fn(), count: vi.fn() },
    user: { findUnique: vi.fn() },
  };
  return { db };
});
vi.mock("../db.js", () => ({ prisma: db }));

import { buildApp } from "../app.js";
import { recordAudit } from "../services/auditService.js";

const adminId = "00000000-0000-4000-8000-000000000001";
const viewerId = "00000000-0000-4000-8000-000000000002";

describe("audit", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    db.auditLog.create.mockResolvedValue({ id: "log1" });
    db.auditLog.findMany.mockResolvedValue([]);
    db.auditLog.count.mockResolvedValue(0);
  });

  it("no registra passwords ni tokens y conserva campos seguros", async () => {
    await recordAudit({
      actorId: "a",
      action: "user.update",
      entity: "User",
      entityId: "u",
      detail: {
        password: "x",
        passwordHash: "y",
        token: "t",
        secret: "s",
        APP_SECRET: "app",
        JWT_SECRET: "jwt",
        name: "Ana",
        nested: { passwordEncrypted: "pe", ok: true },
      },
    });
    expect(db.auditLog.create).toHaveBeenCalledOnce();
    const data = db.auditLog.create.mock.calls[0][0].data;
    expect(JSON.stringify(data.detail)).not.toContain('"x"');
    expect(JSON.stringify(data.detail)).not.toContain('"y"');
    expect(JSON.stringify(data.detail)).not.toContain('"t"');
    expect(JSON.stringify(data.detail)).not.toContain('"s"');
    expect(JSON.stringify(data.detail)).not.toContain('"app"');
    expect(JSON.stringify(data.detail)).not.toContain('"jwt"');
    expect(JSON.stringify(data.detail)).not.toContain('"pe"');
    expect(data.detail).toMatchObject({ name: "Ana", nested: { ok: true } });
    expect(data.detail.password).toBe("[redacted]");
    expect(data.detail.passwordHash).toBe("[redacted]");
    expect(data.detail.token).toBe("[redacted]");
    expect(data.detail.secret).toBe("[redacted]");
    expect(data.detail.APP_SECRET).toBe("[redacted]");
    expect(data.detail.JWT_SECRET).toBe("[redacted]");
    expect(data.detail.nested.passwordEncrypted).toBe("[redacted]");
  });

  it("trunca strings largos y omite funciones", async () => {
    const long = "z".repeat(1500);
    await recordAudit({
      actorId: null,
      action: "x",
      entity: "X",
      detail: { long, fn: () => 1 } as any,
    });
    const detail = db.auditLog.create.mock.calls[0][0].data.detail;
    expect(detail.long).toHaveLength(1000);
    expect(detail.fn).toBeUndefined();
  });

  it("GET /api/audit exige ADMIN, pagina y filtra", async () => {
    const app = await buildApp();
    db.auditLog.findMany.mockResolvedValue([
      {
        id: "l1",
        actorUserId: adminId,
        action: "user.update",
        entity: "User",
        entityId: "u1",
        detail: { name: "Ana" },
        createdAt: new Date("2026-01-01T00:00:00Z"),
        actorUser: { id: adminId, username: "admin", name: "Admin" },
      },
    ]);
    db.auditLog.count.mockResolvedValue(1);

    expect((await app.inject({ url: "/api/audit" })).statusCode).toBe(401);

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
    const viewerRes = await app.inject({
      url: "/api/audit",
      headers: { cookie: `session=${viewerToken}` },
    });
    expect(viewerRes.statusCode).toBe(403);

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
    const res = await app.inject({
      url: "/api/audit?entity=User&page=1&pageSize=10",
      headers: { cookie: `session=${adminToken}` },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.items).toHaveLength(1);
    expect(body.meta).toEqual({ page: 1, pageSize: 10, total: 1 });
    expect(db.auditLog.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ entity: "User" }),
        skip: 0,
        take: 10,
      }),
    );
    expect(JSON.stringify(body)).not.toContain("password");
    await app.close();
  });

  it("GET /api/audit aplica filtros from/to/q/actorUserId/entityId", async () => {
    const app = await buildApp();
    db.auditLog.findMany.mockResolvedValue([]);
    db.auditLog.count.mockResolvedValue(0);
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
    const res = await app.inject({
      url: `/api/audit?entity=User&entityId=u1&actorUserId=${adminId}&from=2026-01-01T00:00:00.000Z&to=2026-01-02T00:00:00.000Z&q=login&page=2&pageSize=5`,
      headers: { cookie: `session=${adminToken}` },
    });
    expect(res.statusCode).toBe(200);
    expect(db.auditLog.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          entity: "User",
          entityId: "u1",
          actorUserId: adminId,
          createdAt: {
            gte: new Date("2026-01-01T00:00:00.000Z"),
            lte: new Date("2026-01-02T00:00:00.000Z"),
          },
        }),
        skip: 5,
        take: 5,
      }),
    );
    await app.close();
  });
});
