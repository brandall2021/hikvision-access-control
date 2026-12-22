import { describe, expect, it, vi } from "vitest";
const { db, events } = vi.hoisted(() => ({
  db: { user: { findUnique: vi.fn() } },
  events: { listEvents: vi.fn(), eventSummary: vi.fn() },
}));
vi.mock("../db.js", () => ({ prisma: db }));
vi.mock("../services/eventService.js", () => events);
import { buildApp } from "../app.js";

const id = "00000000-0000-4000-8000-000000000001";

describe("event routes", () => {
  it("requires authentication, permits all three roles, and validates query parameters", async () => {
    const app = await buildApp();
    events.listEvents.mockResolvedValue({ events: [], total: 0, page: 1, pageSize: 50 });
    events.eventSummary.mockResolvedValue({ total: 0, counts: {} });
    expect((await app.inject({ url: "/api/events" })).statusCode).toBe(401);
    expect((await app.inject({ url: "/api/events/summary" })).statusCode).toBe(401);
    for (const role of ["VIEWER", "OPERATOR", "ADMIN"] as const) {
      db.user.findUnique.mockResolvedValue({ id, username: role, name: role, role, active: true });
      const token = app.jwt.sign({
        id,
        sub: id,
        username: role,
        role,
        exp: Math.floor(Date.now() / 1000) + 3600,
      });
      const headers = { cookie: `session=${token}` };
      expect(
        (await app.inject({ url: "/api/events?result=DENIED&page=2", headers })).statusCode,
      ).toBe(200);
      expect((await app.inject({ url: "/api/events/summary", headers })).statusCode).toBe(200);
      for (const q of [
        "page=0",
        "pageSize=101",
        "deviceId=bad",
        "from=bad",
        "result=foo",
        "from=2026-12-20T00:00:00Z&to=2026-12-19T00:00:00Z",
      ]) {
        expect((await app.inject({ url: `/api/events?${q}`, headers })).statusCode).toBe(400);
      }
    }
    await app.close();
  });

  it("does not expose database errors to API clients", async () => {
    const app = await buildApp();
    db.user.findUnique.mockResolvedValue({
      id,
      username: "viewer",
      name: "viewer",
      role: "VIEWER",
      active: true,
    });
    events.listEvents.mockRejectedValueOnce(new Error("private connection details"));
    const token = app.jwt.sign({
      id,
      sub: id,
      username: "viewer",
      role: "VIEWER",
      exp: Math.floor(Date.now() / 1000) + 3600,
    });
    const response = await app.inject({
      url: "/api/events",
      headers: { cookie: `session=${token}` },
    });
    expect(response.statusCode).toBe(500);
    expect(response.body).not.toContain("private connection details");
    await app.close();
  });
});
