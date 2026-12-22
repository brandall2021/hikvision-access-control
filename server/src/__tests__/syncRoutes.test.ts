import { describe, expect, it, vi } from "vitest";
const { db, sync } = vi.hoisted(() => ({
  db: {
    user: { findUnique: vi.fn() },
    person: { findUnique: vi.fn() },
    device: { findUnique: vi.fn() },
  },
  sync: { syncPersonToAllAssignedDevices: vi.fn(), syncDevice: vi.fn(), listPendingSyncs: vi.fn() },
}));
vi.mock("../db.js", () => ({ prisma: db }));
vi.mock("../services/syncService.js", () => sync);
import { buildApp } from "../app.js";

const id = "00000000-0000-4000-8000-000000000001";

describe("sync routes", () => {
  it("requires authentication and permits only admin/operator to initiate sync", async () => {
    const app = await buildApp();
    db.person.findUnique.mockResolvedValue({ id });
    db.device.findUnique.mockResolvedValue({ id });
    sync.syncPersonToAllAssignedDevices.mockResolvedValue([]);
    sync.syncDevice.mockResolvedValue([]);
    sync.listPendingSyncs.mockResolvedValue([{ personId: id, deviceId: id, status: "PENDING" }]);
    expect((await app.inject({ method: "GET", url: "/api/sync/pending" })).statusCode).toBe(401);
    for (const role of ["VIEWER", "OPERATOR", "ADMIN"] as const) {
      db.user.findUnique.mockResolvedValue({ id, username: role, name: role, active: true, role });
      const token = app.jwt.sign({
        id,
        sub: id,
        username: role,
        role,
        exp: Math.floor(Date.now() / 1000) + 3600,
      });
      const headers = { cookie: `session=${token}` };
      expect(
        (await app.inject({ method: "GET", url: "/api/sync/pending", headers })).statusCode,
      ).toBe(200);
      for (const url of [`/api/persons/${id}/sync`, `/api/devices/${id}/sync`]) {
        expect((await app.inject({ method: "POST", url, headers })).statusCode).toBe(
          role === "VIEWER" ? 403 : 200,
        );
      }
    }
    await app.close();
  });
});
