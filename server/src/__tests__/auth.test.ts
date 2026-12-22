import { describe, it, expect, beforeEach, vi } from "vitest";
import { hashPassword } from "../lib/password.js";
import { bumpTokenVersion } from "../services/userService.js";

// In-memory mock for prisma. No real DB.
type UserRow = {
  id: string;
  name: string;
  username: string;
  passwordHash: string;
  role: "ADMIN" | "OPERATOR" | "VIEWER";
  active: boolean;
  tokenVersion: number;
  createdAt: Date;
  updatedAt: Date;
};

const store = { users: [] as UserRow[] };
const failures: { create?: unknown; update?: unknown; delete?: unknown } = {};
const updateCalls: Array<{ where: any; data: any }> = [];
let idSeq = 0;
const uuid = () => {
  idSeq += 1;
  return `00000000-0000-4000-8000-${String(idSeq).padStart(12, "0")}`;
};

function prismaError(code: string) {
  return Object.assign(new Error(code), { code });
}

function resetStore() {
  store.users = [];
  idSeq = 0;
  delete failures.create;
  delete failures.update;
  delete failures.delete;
  updateCalls.length = 0;
}

vi.mock("../db.js", () => {
  const prisma = {
    person: { findMany: async () => [], count: async () => 0 },
    user: {
      findUnique: async ({ where }: any) => {
        if (where.id) return store.users.find((u) => u.id === where.id) ?? null;
        if (where.username) return store.users.find((u) => u.username === where.username) ?? null;
        return null;
      },
      findFirst: async ({ where }: any = {}) => {
        if (!where) return store.users[0] ?? null;
        return (
          store.users.find((u) => {
            if (where.role && u.role !== where.role) return false;
            if (where.active !== undefined && u.active !== where.active) return false;
            if (where.username && u.username !== where.username) return false;
            return true;
          }) ?? null
        );
      },
      findMany: async ({ orderBy, where, skip, take }: any = {}) => {
        let rows = [...store.users];
        if (where?.OR) {
          rows = rows.filter((u) =>
            where.OR.some((clause: any) =>
              Object.entries(clause).some(([k, v]: any) =>
                String((u as any)[k] ?? "")
                  .toLowerCase()
                  .includes(String(v?.contains ?? "").toLowerCase()),
              ),
            ),
          );
        }
        if (orderBy?.createdAt === "asc")
          rows.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
        if (typeof skip === "number") rows = rows.slice(skip);
        if (typeof take === "number") rows = rows.slice(0, take);
        return rows;
      },
      create: async ({ data }: any) => {
        if (failures.create) throw failures.create;
        const now = new Date();
        const row: UserRow = {
          id: uuid(),
          createdAt: now,
          updatedAt: now,
          active: data.active ?? true,
          ...data,
          tokenVersion: data.tokenVersion ?? 0,
        };
        store.users.push(row);
        return row;
      },
      update: async ({ where, data }: any) => {
        updateCalls.push({ where: { ...where }, data: { ...data } });
        if (failures.update) throw failures.update;
        const idx = store.users.findIndex((u) => u.id === where.id);
        if (idx < 0) throw prismaError("P2025");
        const patch = { ...data };
        if (
          patch.tokenVersion &&
          typeof patch.tokenVersion === "object" &&
          typeof patch.tokenVersion.increment === "number"
        ) {
          patch.tokenVersion = (store.users[idx].tokenVersion ?? 0) + patch.tokenVersion.increment;
        }
        store.users[idx] = { ...store.users[idx], ...patch, updatedAt: new Date() };
        return store.users[idx];
      },
      delete: async ({ where }: any) => {
        if (failures.delete) throw failures.delete;
        const idx = store.users.findIndex((u) => u.id === where.id);
        if (idx < 0) throw prismaError("P2025");
        return store.users.splice(idx, 1)[0];
      },
      count: async ({ where }: any = {}) => {
        let rows = [...store.users];
        if (where?.OR) {
          rows = rows.filter((u) =>
            where.OR.some((clause: any) =>
              Object.entries(clause).some(([k, v]: any) =>
                String((u as any)[k] ?? "")
                  .toLowerCase()
                  .includes(String(v?.contains ?? "").toLowerCase()),
              ),
            ),
          );
        }
        return rows.length;
      },
    },
  };
  return { prisma };
});

async function getBuildApp() {
  const mod = await import("../app.js");
  return mod.buildApp;
}

async function seedAdmin(): Promise<UserRow> {
  const user: UserRow = {
    id: uuid(),
    name: "Admin",
    username: "admin",
    passwordHash: await hashPassword("admin123"),
    role: "ADMIN",
    active: true,
    tokenVersion: 0,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
  store.users.push(user);
  return user;
}

async function seedViewer(): Promise<UserRow> {
  const user: UserRow = {
    id: uuid(),
    name: "Viewer",
    username: "viewer",
    passwordHash: await hashPassword("viewer123"),
    role: "VIEWER",
    active: true,
    tokenVersion: 0,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
  store.users.push(user);
  return user;
}

function cookieFrom(res: { headers: Record<string, any> }) {
  const raw = res.headers["set-cookie"];
  const first = Array.isArray(raw) ? raw[0] : raw;
  return String(first).split(";")[0];
}

type App = Awaited<ReturnType<Awaited<ReturnType<typeof getBuildApp>>>>;

async function login(app: App, username: string, password: string) {
  return app.inject({
    method: "POST",
    url: "/api/auth/login",
    payload: { username, password },
  });
}

describe("auth", () => {
  beforeEach(() => {
    resetStore();
    vi.clearAllMocks();
  });

  it("login with seeded admin returns 200 and sets cookie and GET /api/auth/me returns user without passwordHash", async () => {
    await seedAdmin();
    const buildApp = await getBuildApp();
    const app = await buildApp();
    const loginRes = await login(app, "admin", "admin123");
    expect(loginRes.statusCode).toBe(200);
    expect(loginRes.headers["set-cookie"]).toBeTruthy();
    const body = loginRes.json();
    expect(body.user.username).toBe("admin");
    expect(body.user.role).toBe("ADMIN");
    expect(body.user).not.toHaveProperty("passwordHash");
    expect(body.user).not.toHaveProperty("tokenVersion");

    const me = await app.inject({
      method: "GET",
      url: "/api/auth/me",
      headers: { cookie: cookieFrom(loginRes) },
    });
    expect(me.statusCode).toBe(200);
    const meBody = me.json();
    expect(meBody.user.username).toBe("admin");
    expect(meBody.user).not.toHaveProperty("passwordHash");
    await app.close();
  });

  it("rechaza un JWT emitido antes de subir tokenVersion", async () => {
    const admin = await seedAdmin();
    const buildApp = await getBuildApp();
    const app = await buildApp();
    const loginRes = await login(app, "admin", "admin123");
    expect(loginRes.statusCode).toBe(200);
    const tokenVersionBefore = store.users.find((u) => u.id === admin.id)?.tokenVersion ?? 0;

    await bumpTokenVersion(admin.id);

    const res = await app.inject({
      method: "GET",
      url: "/api/auth/me",
      headers: { cookie: cookieFrom(loginRes) },
    });
    expect(res.statusCode).toBe(401);
    expect(res.json()).toEqual({ error: "Unauthorized" });
    expect(store.users.find((u) => u.id === admin.id)?.tokenVersion).toBe(tokenVersionBefore + 1);
    await app.close();
  });

  it("invalidates existing sessions when password, role or active changes", async () => {
    await seedAdmin();
    const buildApp = await getBuildApp();
    const app = await buildApp();
    const adminLogin = await login(app, "admin", "admin123");
    const adminHeaders = { cookie: cookieFrom(adminLogin) };
    const created = await app.inject({
      method: "POST",
      url: "/api/users",
      headers: adminHeaders,
      payload: { name: "Operator", username: "operator", password: "secret123", role: "OPERATOR" },
    });
    expect(created.statusCode).toBe(201);
    const operatorId = created.json().user.id;

    const session = async () => cookieFrom(await login(app, "operator", "secret123"));
    const me = async (cookie: string) =>
      app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie } });
    const patch = (payload: Record<string, unknown>) =>
      app.inject({
        method: "PATCH",
        url: `/api/users/${operatorId}`,
        headers: adminHeaders,
        payload,
      });

    let cookie = await session();
    expect((await me(cookie)).statusCode).toBe(200);

    // Un cambio inocuo no debe desloguear al usuario.
    expect((await patch({ name: "Renamed" })).statusCode).toBe(200);
    expect((await me(cookie)).statusCode).toBe(200);

    expect((await patch({ password: "newsecret123" })).statusCode).toBe(200);
    expect((await me(cookie)).statusCode).toBe(401);

    const loginWithNewPassword = await login(app, "operator", "newsecret123");
    expect(loginWithNewPassword.statusCode).toBe(200);
    cookie = cookieFrom(loginWithNewPassword);
    expect((await me(cookie)).statusCode).toBe(200);

    expect((await patch({ role: "VIEWER" })).statusCode).toBe(200);
    expect((await me(cookie)).statusCode).toBe(401);

    expect((await patch({ active: false })).statusCode).toBe(200);
    expect((await login(app, "operator", "newsecret123")).statusCode).toBe(401);
    await app.close();
  });

  it("actualiza tokenVersion en la misma escritura de updateUser", async () => {
    await seedAdmin();
    const buildApp = await getBuildApp();
    const app = await buildApp();
    const adminHeaders = { cookie: cookieFrom(await login(app, "admin", "admin123")) };
    const created = await app.inject({
      method: "POST",
      url: "/api/users",
      headers: adminHeaders,
      payload: { name: "Operator", username: "operator", password: "secret123", role: "OPERATOR" },
    });
    expect(created.statusCode).toBe(201);
    const id: string = created.json().user.id;
    const patch = (payload: Record<string, unknown>) =>
      app.inject({ method: "PATCH", url: `/api/users/${id}`, headers: adminHeaders, payload });

    updateCalls.length = 0;
    expect((await patch({ name: "Renamed" })).statusCode).toBe(200);
    expect(updateCalls).toHaveLength(1);
    expect(updateCalls[0].where).toEqual({ id });
    expect(updateCalls[0].data).not.toHaveProperty("tokenVersion");

    for (const payload of [{ password: "newsecret123" }, { role: "VIEWER" }, { active: false }]) {
      updateCalls.length = 0;
      expect((await patch(payload)).statusCode).toBe(200);
      expect(updateCalls).toHaveLength(1);
      expect(updateCalls[0].where).toEqual({ id });
      expect(updateCalls[0].data.tokenVersion).toEqual({ increment: 1 });
    }
    await app.close();
  });

  it("wrong password returns 401", async () => {
    await seedAdmin();
    const buildApp = await getBuildApp();
    const app = await buildApp();
    const res = await login(app, "admin", "wrong");
    expect(res.statusCode).toBe(401);
    await app.close();
  });

  it("viewer calling POST /api/users gets 403", async () => {
    await seedAdmin();
    await seedViewer();
    const buildApp = await getBuildApp();
    const app = await buildApp();
    const loginRes = await login(app, "viewer", "viewer123");
    expect(loginRes.statusCode).toBe(200);
    const res = await app.inject({
      method: "POST",
      url: "/api/users",
      headers: { cookie: cookieFrom(loginRes) },
      payload: { name: "X", username: "x", password: "password123", role: "VIEWER" },
    });
    expect(res.statusCode).toBe(403);
    await app.close();
  });

  it("unauthenticated GET /api/persons gets 401", async () => {
    const buildApp = await getBuildApp();
    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: "/api/persons" });
    expect(res.statusCode).toBe(401);
    await app.close();
  });

  it("authenticated GET /api/persons returns persons", async () => {
    await seedAdmin();
    const buildApp = await getBuildApp();
    const app = await buildApp();
    const loginRes = await login(app, "admin", "admin123");
    expect(loginRes.statusCode).toBe(200);
    const res = await app.inject({
      method: "GET",
      url: "/api/persons",
      headers: { cookie: cookieFrom(loginRes) },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ persons: [], meta: { page: 1, pageSize: 50, total: 0 } });
    await app.close();
  });

  it("admin can create, list, update and delete users; passwordHash is never returned", async () => {
    await seedAdmin();
    const buildApp = await getBuildApp();
    const app = await buildApp();
    const loginRes = await login(app, "admin", "admin123");
    const headers = { cookie: cookieFrom(loginRes) };

    const created = await app.inject({
      method: "POST",
      url: "/api/users",
      headers,
      payload: { name: "Operator", username: "operator", password: "secret123", role: "OPERATOR" },
    });
    expect(created.statusCode).toBe(201);
    expect(created.json().user).not.toHaveProperty("passwordHash");
    expect(created.json().user.role).toBe("OPERATOR");
    const id = created.json().user.id;

    const listed = await app.inject({ method: "GET", url: "/api/users", headers });
    expect(listed.statusCode).toBe(200);
    expect(listed.json().users).toHaveLength(2);
    for (const u of listed.json().users) expect(u).not.toHaveProperty("passwordHash");

    const updated = await app.inject({
      method: "PATCH",
      url: `/api/users/${id}`,
      headers,
      payload: { role: "VIEWER", active: false, password: "newsecret123" },
    });
    expect(updated.statusCode).toBe(200);
    expect(updated.json().user.role).toBe("VIEWER");
    expect(updated.json().user.active).toBe(false);
    expect(updated.json().user).not.toHaveProperty("passwordHash");

    const deleted = await app.inject({
      method: "DELETE",
      url: `/api/users/${id}`,
      headers,
    });
    expect(deleted.statusCode).toBe(200);
    expect(deleted.json()).toEqual({ ok: true });
    await app.close();
  });

  it("blocks deleting or deactivating/demoting self", async () => {
    const admin = await seedAdmin();
    const buildApp = await getBuildApp();
    const app = await buildApp();
    const loginRes = await login(app, "admin", "admin123");
    const headers = { cookie: cookieFrom(loginRes) };

    const del = await app.inject({
      method: "DELETE",
      url: `/api/users/${admin.id}`,
      headers,
    });
    expect(del.statusCode).toBe(400);

    const deactivate = await app.inject({
      method: "PATCH",
      url: `/api/users/${admin.id}`,
      headers,
      payload: { active: false },
    });
    expect(deactivate.statusCode).toBe(400);

    const demote = await app.inject({
      method: "PATCH",
      url: `/api/users/${admin.id}`,
      headers,
      payload: { role: "VIEWER" },
    });
    expect(demote.statusCode).toBe(400);
    await app.close();
  });

  it("logout clears the session cookie", async () => {
    await seedAdmin();
    const buildApp = await getBuildApp();
    const app = await buildApp();
    const loginRes = await login(app, "admin", "admin123");
    const meBefore = await app.inject({
      method: "GET",
      url: "/api/auth/me",
      headers: { cookie: cookieFrom(loginRes) },
    });
    expect(meBefore.statusCode).toBe(200);

    const logout = await app.inject({
      method: "POST",
      url: "/api/auth/logout",
      headers: { cookie: cookieFrom(loginRes) },
    });
    expect(logout.statusCode).toBe(200);
    expect(String(logout.headers["set-cookie"])).toContain("session=;");
    await app.close();
  });

  it("clears the cookie on unauthenticated and expired-session logout", async () => {
    const admin = await seedAdmin();
    const buildApp = await getBuildApp();
    const app = await buildApp();
    const token = app.jwt.sign({
      id: admin.id,
      sub: admin.id,
      username: admin.username,
      role: admin.role,
      exp: Math.floor(Date.now() / 1000) - 60,
    });
    for (const headers of [{}, { cookie: `session=${token}` }]) {
      const logout = await app.inject({ method: "POST", url: "/api/auth/logout", headers });
      expect(logout.statusCode).toBe(200);
      expect(logout.json()).toEqual({ ok: true });
      const cookie = String(logout.headers["set-cookie"]);
      expect(cookie).toContain("session=;");
      expect(cookie).toContain("Path=/");
      expect(cookie).toContain("Max-Age=0");
      expect(cookie).toContain("HttpOnly");
      expect(cookie).toContain("SameSite=Lax");
      expect(cookie).not.toContain("Secure");
    }
    await app.close();
  });

  it("maps Prisma P2002 to 409 on user create and update", async () => {
    const admin = await seedAdmin();
    const buildApp = await getBuildApp();
    const app = await buildApp();
    const loginRes = await login(app, "admin", "admin123");
    const headers = { cookie: cookieFrom(loginRes) };

    failures.create = prismaError("P2002");
    const create = await app.inject({
      method: "POST",
      url: "/api/users",
      headers,
      payload: { name: "Duplicate", username: "admin", password: "secret123", role: "VIEWER" },
    });
    expect(create.statusCode).toBe(409);

    delete failures.create;
    failures.update = prismaError("P2002");
    const update = await app.inject({
      method: "PATCH",
      url: `/api/users/${admin.id}`,
      headers,
      payload: { name: "Renamed" },
    });
    expect(update.statusCode).toBe(409);
    await app.close();
  });

  it("maps Prisma P2025 to 404 on user update and delete", async () => {
    await seedAdmin();
    const missingId = "00000000-0000-4000-8000-999999999999";
    const buildApp = await getBuildApp();
    const app = await buildApp();
    const loginRes = await login(app, "admin", "admin123");
    const headers = { cookie: cookieFrom(loginRes) };

    failures.update = prismaError("P2025");
    const update = await app.inject({
      method: "PATCH",
      url: `/api/users/${missingId}`,
      headers,
      payload: { name: "Missing" },
    });
    expect(update.statusCode).toBe(404);

    delete failures.update;
    failures.delete = prismaError("P2025");
    const del = await app.inject({
      method: "DELETE",
      url: `/api/users/${missingId}`,
      headers,
    });
    expect(del.statusCode).toBe(404);
    await app.close();
  });

  it("does not map generic errors to 404", async () => {
    const admin = await seedAdmin();
    failures.update = new Error("not found");
    const buildApp = await getBuildApp();
    const app = await buildApp();
    const loginRes = await login(app, "admin", "admin123");
    const res = await app.inject({
      method: "PATCH",
      url: `/api/users/${admin.id}`,
      headers: { cookie: cookieFrom(loginRes) },
      payload: { name: "Renamed" },
    });
    expect(res.statusCode).toBe(500);
    await app.close();
  });

  it("signs an expiring JWT and sets a matching cookie Max-Age", async () => {
    const admin = await seedAdmin();
    const buildApp = await getBuildApp();
    const app = await buildApp();
    const res = await login(app, "admin", "admin123");
    const cookieHeader = String(res.headers["set-cookie"]);
    expect(cookieHeader).toContain("HttpOnly");
    expect(cookieHeader).toContain("SameSite=Lax");
    expect(cookieHeader).toContain("Max-Age=28800");
    expect(cookieHeader).not.toContain("Secure");

    const token = cookieFrom(res).slice("session=".length);
    const payload = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8"));
    expect(payload.id).toBe(admin.id);
    expect(payload.sub).toBe(admin.id);
    expect(payload.exp - payload.iat).toBe(28800);
    await app.close();
  });

  it("rejects expired and legacy non-expiring session tokens", async () => {
    const admin = await seedAdmin();
    const buildApp = await getBuildApp();
    const app = await buildApp();
    const claims = { id: admin.id, sub: admin.id, username: admin.username, role: admin.role };
    const expired = app.jwt.sign({ ...claims, exp: Math.floor(Date.now() / 1000) - 60 });
    const noExpiry = app.jwt.sign(claims);
    for (const token of [expired, noExpiry]) {
      const response = await app.inject({
        method: "GET",
        url: "/api/auth/me",
        headers: { cookie: `session=${token}` },
      });
      expect(response.statusCode).toBe(401);
    }
    await app.close();
  });

  it("GET /api/users pagina y filtra por q", async () => {
    await seedAdmin();
    const extra = ["Ana", "Alberto", "Bea"];
    for (const name of extra) {
      store.users.push({
        id: uuid(),
        name,
        username: name.toLowerCase(),
        passwordHash: await hashPassword("viewer123"),
        role: "VIEWER",
        active: true,
        tokenVersion: 0,
        createdAt: new Date(),
        updatedAt: new Date(),
      });
    }
    const buildApp = await getBuildApp();
    const app = await buildApp();
    const adminHeaders = { cookie: cookieFrom(await login(app, "admin", "admin123")) };
    const res = await app.inject({
      method: "GET",
      url: "/api/users?page=1&pageSize=2&q=a",
      headers: adminHeaders,
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.users).toHaveLength(2);
    expect(body.meta).toEqual({ page: 1, pageSize: 2, total: 4 });
    expect(body.users.every((u: any) => /a/i.test(u.name) || /a/i.test(u.username))).toBe(true);
    await app.close();
  });

  it("GET /api/users rechaza paginación inválida", async () => {
    await seedAdmin();
    const buildApp = await getBuildApp();
    const app = await buildApp();
    const adminHeaders = { cookie: cookieFrom(await login(app, "admin", "admin123")) };
    for (const url of ["/api/users?page=0", "/api/users?pageSize=101"]) {
      expect((await app.inject({ method: "GET", url, headers: adminHeaders })).statusCode).toBe(
        400,
      );
    }
    await app.close();
  });

  it("sets Secure on the session cookie in production", async () => {
    await seedAdmin();
    const previousNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    vi.resetModules();
    try {
      const { buildApp: buildProductionApp } = await import("../app.js");
      const app = await buildProductionApp();
      const res = await login(app, "admin", "admin123");
      expect(res.statusCode).toBe(200);
      expect(String(res.headers["set-cookie"])).toContain("Secure");
      const logout = await app.inject({ method: "POST", url: "/api/auth/logout" });
      expect(logout.statusCode).toBe(200);
      const cookie = String(logout.headers["set-cookie"]);
      expect(cookie).toContain("Secure");
      expect(cookie).toContain("SameSite=Lax");
      expect(cookie).toContain("HttpOnly");
      expect(cookie).toContain("Path=/");
      expect(cookie).toContain("Max-Age=0");
      await app.close();
    } finally {
      if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = previousNodeEnv;
      vi.resetModules();
    }
  });
});
