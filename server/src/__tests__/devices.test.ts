import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { decryptSecret } from "../lib/crypto.js";
import { env } from "../env.js";

const id = "00000000-0000-4000-8000-000000000001";
const state = vi.hoisted(() => ({
  rows: [] as any[],
  syncs: [] as any[],
  role: "ADMIN",
  failure: false,
  dbFailure: false,
}));
vi.mock("../db.js", () => {
  const prisma: any = {
    user: {
      findUnique: async () => ({
        id,
        name: "User",
        username: "user",
        role: state.role,
        active: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      }),
    },
    device: {
      findMany: async (args: any = {}) => {
        let rows = [...state.rows];
        const where = args.where;
        if (where?.OR) {
          rows = rows.filter((d) =>
            where.OR.some((clause: any) =>
              Object.entries(clause).some(([k, v]: any) =>
                String(d[k] ?? "")
                  .toLowerCase()
                  .includes(String(v?.contains ?? "").toLowerCase()),
              ),
            ),
          );
        }
        if (typeof args.skip === "number") rows = rows.slice(args.skip);
        if (typeof args.take === "number") rows = rows.slice(0, args.take);
        return rows;
      },
      count: async (args: any = {}) => {
        let rows = [...state.rows];
        const where = args.where;
        if (where?.OR) {
          rows = rows.filter((d) =>
            where.OR.some((clause: any) =>
              Object.entries(clause).some(([k, v]: any) =>
                String(d[k] ?? "")
                  .toLowerCase()
                  .includes(String(v?.contains ?? "").toLowerCase()),
              ),
            ),
          );
        }
        return rows.length;
      },
      findUnique: async ({ where }: any) => state.rows.find((d) => d.id === where.id) ?? null,
      create: async ({ data }: any) => {
        if (state.dbFailure) throw new Error("passwordEncrypted: sensitive database input");
        const row = {
          id,
          location: null,
          port: 80,
          protocol: "HTTP",
          enabled: true,
          lastSeenAt: null,
          lastSyncAt: null,
          lastError: null,
          createdAt: new Date(),
          updatedAt: new Date(),
          ...data,
        };
        state.rows.push(row);
        return row;
      },
      update: async ({ where, data }: any) => {
        const index = state.rows.findIndex((d) => d.id === where.id);
        if (index < 0) throw Object.assign(new Error("missing"), { code: "P2025" });
        return (state.rows[index] = { ...state.rows[index], ...data });
      },
      delete: async ({ where }: any) => {
        const index = state.rows.findIndex((d) => d.id === where.id);
        if (index < 0) throw Object.assign(new Error("missing"), { code: "P2025" });
        return state.rows.splice(index, 1)[0];
      },
    },
    personDeviceSync: {
      updateMany: async ({ where, data }: any) => {
        for (const sync of state.syncs.filter((item) => item.deviceId === where.deviceId))
          Object.assign(sync, data);
      },
    },
    $transaction: async (fn: any) => fn(prisma),
  };
  return { prisma };
});
import { buildApp } from "../app.js";

const payload = { name: "Door", ip: "192.0.2.10", username: "admin", password: "terminal-secret" };
beforeEach(() => {
  state.rows = [];
  state.syncs = [];
  state.role = "ADMIN";
  state.failure = false;
  state.dbFailure = false;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, options: RequestInit) => {
      if (state.failure) throw new Error("terminal-secret");
      if (!(options.headers as Record<string, string>).Authorization) {
        return new Response("", {
          status: 401,
          headers: { "www-authenticate": 'Digest realm="local", nonce="nonce", qop="auth"' },
        });
      }
      return new Response('{"DeviceInfo":{"model":"K1","deviceName":"Gate"}}');
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());
async function setup() {
  const app = await buildApp();
  const token = app.jwt.sign({
    id,
    sub: id,
    username: "user",
    role: "ADMIN",
    exp: Math.floor(Date.now() / 1000) + 3600,
  });
  return { app, headers: { cookie: `session=${token}` } };
}

describe("devices", () => {
  it("accepts IPv4 and IPv6 device addresses and rejects invalid addresses", async () => {
    const { app, headers } = await setup();
    for (const ip of ["192.0.2.10", "2001:db8::1"]) {
      const response = await app.inject({
        method: "POST",
        url: "/api/devices",
        headers,
        payload: { ...payload, ip },
      });
      expect(response.statusCode).toBe(201);
      expect(response.json().device.ip).toBe(ip);
    }
    for (const ip of ["example.com", "999.0.2.1", "2001:db8:::1"]) {
      const response = await app.inject({
        method: "POST",
        url: "/api/devices",
        headers,
        payload: { ...payload, ip },
      });
      expect(response.statusCode).toBe(400);
    }
    expect(
      (
        await app.inject({
          method: "PATCH",
          url: `/api/devices/${id}`,
          headers,
          payload: { ip: "2001:db8::2" },
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await app.inject({
          method: "PATCH",
          url: `/api/devices/${id}`,
          headers,
          payload: { ip: "invalid" },
        })
      ).statusCode,
    ).toBe(400);
    await app.close();
  });

  it("encrypts credentials on creation and never returns them on create, list, or update", async () => {
    const { app, headers } = await setup();
    const created = await app.inject({ method: "POST", url: "/api/devices", headers, payload });
    expect(created.statusCode).toBe(201);
    expect(decryptSecret(state.rows[0].passwordEncrypted, env.APP_SECRET)).toBe(payload.password);
    expect(created.body).not.toContain("password");
    const list = await app.inject({ method: "GET", url: "/api/devices", headers });
    expect(list.json().devices).toHaveLength(1);
    expect(list.body).not.toContain("password");
    const updated = await app.inject({
      method: "PATCH",
      url: `/api/devices/${id}`,
      headers,
      payload: { password: "new-terminal-secret", name: "New" },
    });
    expect(updated.statusCode).toBe(200);
    expect(updated.body).not.toContain("password");
    expect(decryptSecret(state.rows[0].passwordEncrypted, env.APP_SECRET)).toBe(
      "new-terminal-secret",
    );
    await app.close();
  });

  it("enforces viewer read-only and operator connection-test-only permissions", async () => {
    const { app, headers } = await setup();
    await app.inject({ method: "POST", url: "/api/devices", headers, payload });
    for (const role of ["VIEWER", "OPERATOR"]) {
      state.role = role;
      expect((await app.inject({ method: "GET", url: "/api/devices", headers })).statusCode).toBe(
        200,
      );
      for (const [method, url] of [
        ["POST", "/api/devices"],
        ["PATCH", `/api/devices/${id}`],
        ["DELETE", `/api/devices/${id}`],
      ] as const) {
        expect(
          (
            await app.inject({
              method,
              url,
              headers,
              payload: method === "DELETE" ? undefined : payload,
            })
          ).statusCode,
        ).toBe(403);
      }
      expect(
        (await app.inject({ method: "POST", url: `/api/devices/${id}/test-connection`, headers }))
          .statusCode,
      ).toBe(role === "VIEWER" ? 403 : 200);
    }
    await app.close();
  });

  it("persists success and safe failures, and deletes devices", async () => {
    const { app, headers } = await setup();
    await app.inject({ method: "POST", url: "/api/devices", headers, payload });
    const result = await app.inject({
      method: "POST",
      url: `/api/devices/${id}/test-connection`,
      headers,
    });
    expect(result.json()).toEqual({ ok: true, model: "K1", deviceName: "Gate" });
    expect(state.rows[0].lastSeenAt).toBeInstanceOf(Date);
    expect(state.rows[0].lastError).toBeNull();
    state.failure = true;
    const failed = await app.inject({
      method: "POST",
      url: `/api/devices/${id}/test-connection`,
      headers,
    });
    expect(failed.json().ok).toBe(false);
    expect(failed.body).not.toContain("terminal-secret");
    expect(state.rows[0].lastError).not.toContain("terminal-secret");
    expect(
      (await app.inject({ method: "DELETE", url: `/api/devices/${id}`, headers })).statusCode,
    ).toBe(200);
    expect(
      (await app.inject({ method: "POST", url: `/api/devices/${id}/test-connection`, headers }))
        .statusCode,
    ).toBe(404);
    await app.close();
  });

  it("requires authentication, validates inputs, and returns safe detail and missing-record responses", async () => {
    const { app, headers } = await setup();
    expect((await app.inject({ method: "GET", url: "/api/devices" })).statusCode).toBe(401);
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/devices",
          headers,
          payload: { ...payload, ip: "example.com" },
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/devices",
          headers,
          payload: { ...payload, port: 65536 },
        })
      ).statusCode,
    ).toBe(400);
    await app.inject({ method: "POST", url: "/api/devices", headers, payload });
    const originalSecret = state.rows[0].passwordEncrypted;
    const detail = await app.inject({ method: "GET", url: `/api/devices/${id}`, headers });
    expect(detail.statusCode).toBe(200);
    expect(detail.body).not.toContain("password");
    expect(
      (
        await app.inject({
          method: "PATCH",
          url: `/api/devices/${id}`,
          headers,
          payload: { name: "New" },
        })
      ).statusCode,
    ).toBe(200);
    expect(state.rows[0].passwordEncrypted).toBe(originalSecret);
    await app.inject({ method: "DELETE", url: `/api/devices/${id}`, headers });
    expect(
      (await app.inject({ method: "GET", url: `/api/devices/${id}`, headers })).statusCode,
    ).toBe(404);
    expect(
      (
        await app.inject({
          method: "PATCH",
          url: `/api/devices/${id}`,
          headers,
          payload: { name: "New" },
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (await app.inject({ method: "DELETE", url: `/api/devices/${id}`, headers })).statusCode,
    ).toBe(404);
    await app.close();
  });

  it("does not expose sensitive database errors in device responses", async () => {
    const { app, headers } = await setup();
    state.dbFailure = true;
    const response = await app.inject({ method: "POST", url: "/api/devices", headers, payload });
    expect(response.statusCode).toBe(500);
    expect(response.body).not.toContain("passwordEncrypted");
    expect(response.body).not.toContain("sensitive database input");
    await app.close();
  });

  it("omits terminal username from all device responses for every role", async () => {
    const { app, headers } = await setup();
    const created = await app.inject({ method: "POST", url: "/api/devices", headers, payload });
    expect(created.json().device).not.toHaveProperty("username");
    const updated = await app.inject({
      method: "PATCH",
      url: `/api/devices/${id}`,
      headers,
      payload: { username: "terminal-new" },
    });
    expect(updated.json().device).not.toHaveProperty("username");
    expect(state.rows[0].username).toBe("terminal-new");
    for (const role of ["ADMIN", "OPERATOR", "VIEWER"]) {
      state.role = role;
      const detail = await app.inject({ method: "GET", url: `/api/devices/${id}`, headers });
      const list = await app.inject({ method: "GET", url: "/api/devices", headers });
      expect(detail.json().device).not.toHaveProperty("username");
      expect(list.json().devices[0]).not.toHaveProperty("username");
    }
    await app.close();
  });

  it("persists HTTP/HTTPS selection and uses it for connection tests", async () => {
    const { app, headers } = await setup();
    const created = await app.inject({
      method: "POST",
      url: "/api/devices",
      headers,
      payload: { ...payload, protocol: "HTTPS", port: 443 },
    });
    expect(created.statusCode).toBe(201);
    expect(created.json().device.protocol).toBe("HTTPS");
    expect(state.rows[0].protocol).toBe("HTTPS");
    expect(
      (
        await app.inject({ method: "POST", url: `/api/devices/${id}/test-connection`, headers })
      ).json().ok,
    ).toBe(true);
    expect(vi.mocked(fetch).mock.calls[0][0]).toBe("https://192.0.2.10/ISAPI/System/deviceInfo");
    const updated = await app.inject({
      method: "PATCH",
      url: `/api/devices/${id}`,
      headers,
      payload: { protocol: "HTTP", port: 80 },
    });
    expect(updated.json().device.protocol).toBe("HTTP");
    expect(state.rows[0].protocol).toBe("HTTP");
    await app.inject({ method: "POST", url: `/api/devices/${id}/test-connection`, headers });
    expect(vi.mocked(fetch).mock.calls[2][0]).toBe("http://192.0.2.10/ISAPI/System/deviceInfo");
    expect(
      (
        await app.inject({
          method: "PATCH",
          url: `/api/devices/${id}`,
          headers,
          payload: { protocol: "ftp" },
        })
      ).statusCode,
    ).toBe(400);
    await app.close();
  });

  it("defaults new devices to HTTP and keeps protocol on unrelated updates", async () => {
    const { app, headers } = await setup();
    const created = await app.inject({ method: "POST", url: "/api/devices", headers, payload });
    expect(created.json().device.protocol).toBe("HTTP");
    const updated = await app.inject({
      method: "PATCH",
      url: `/api/devices/${id}`,
      headers,
      payload: { name: "New" },
    });
    expect(updated.json().device.protocol).toBe("HTTP");
    await app.close();
  });

  it("marks historical syncs pending when a device connection target changes", async () => {
    const { app, headers } = await setup();
    await app.inject({ method: "POST", url: "/api/devices", headers, payload });
    state.syncs = [
      { deviceId: id, status: "SYNCED" },
      { deviceId: "other", status: "SYNCED" },
    ];
    expect(
      (
        await app.inject({
          method: "PATCH",
          url: `/api/devices/${id}`,
          headers,
          payload: { ip: "192.0.2.11" },
        })
      ).statusCode,
    ).toBe(200);
    expect(state.syncs).toEqual([
      { deviceId: id, status: "PENDING" },
      { deviceId: "other", status: "SYNCED" },
    ]);
    await app.close();
  });

  it("pagina y filtra dispositivos por q", async () => {
    const { app, headers } = await setup();
    state.rows.push(
      {
        id: "d1",
        name: "Entrada Norte",
        location: "Lobby",
        ip: "10.0.0.1",
        port: 80,
        protocol: "HTTP",
        enabled: true,
        lastSeenAt: null,
        lastSyncAt: null,
        lastError: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      {
        id: "d2",
        name: "Entrada Sur",
        location: "Patio",
        ip: "10.0.0.2",
        port: 80,
        protocol: "HTTP",
        enabled: true,
        lastSeenAt: null,
        lastSyncAt: null,
        lastError: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      {
        id: "d3",
        name: "Garage",
        location: "Sotano",
        ip: "10.0.0.3",
        port: 80,
        protocol: "HTTP",
        enabled: true,
        lastSeenAt: null,
        lastSyncAt: null,
        lastError: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    );
    const response = await app.inject({
      method: "GET",
      url: "/api/devices?page=1&pageSize=2&q=Entrada",
      headers,
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().devices).toHaveLength(2);
    expect(response.json().meta).toEqual({ page: 1, pageSize: 2, total: 2 });
    await app.close();
  });

  it("rechaza parámetros de paginación inválidos en dispositivos", async () => {
    const { app, headers } = await setup();
    for (const url of ["/api/devices?page=0", "/api/devices?pageSize=999"]) {
      expect((await app.inject({ method: "GET", url, headers })).statusCode).toBe(400);
    }
    await app.close();
  });
});
