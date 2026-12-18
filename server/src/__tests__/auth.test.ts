import { describe, it, expect, beforeEach, vi } from "vitest";
import { hashPassword } from "../lib/password.js";

// In-memory mock for prisma. No real DB.
type UserRow = {
  id: string;
  name: string;
  username: string;
  passwordHash: string;
  role: "ADMIN" | "OPERATOR" | "VIEWER";
  active: boolean;
  createdAt: Date;
  updatedAt: Date;
};

const store = { users: [] as UserRow[] };
let idSeq = 0;
const uuid = () => {
  idSeq += 1;
  return `00000000-0000-4000-8000-${String(idSeq).padStart(12, "0")}`;
};

function resetStore() {
  store.users = [];
  idSeq = 0;
}

vi.mock("../db.js", () => {
  const prisma = {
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
      findMany: async ({ orderBy }: any = {}) => {
        const rows = [...store.users];
        if (orderBy?.createdAt === "asc") rows.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
        return rows;
      },
      create: async ({ data }: any) => {
        const now = new Date();
        const row: UserRow = {
          id: uuid(),
          createdAt: now,
          updatedAt: now,
          active: data.active ?? true,
          ...data,
        };
        store.users.push(row);
        return row;
      },
      update: async ({ where, data }: any) => {
        const idx = store.users.findIndex((u) => u.id === where.id);
        if (idx < 0) throw new Error("not found");
        store.users[idx] = { ...store.users[idx], ...data, updatedAt: new Date() };
        return store.users[idx];
      },
      delete: async ({ where }: any) => {
        const idx = store.users.findIndex((u) => u.id === where.id);
        if (idx < 0) throw Object.assign(new Error("not found"), { code: "P2025" });
        return store.users.splice(idx, 1)[0];
      },
      count: async () => store.users.length,
    },
  };
  return { prisma };
});

// Set env before importing app/env-dependent modules.
process.env.DATABASE_URL = process.env.DATABASE_URL || "postgresql://u:p@localhost:5432/db?schema=public";
process.env.APP_SECRET = process.env.APP_SECRET || "test-app-secret-123456";
process.env.JWT_SECRET = process.env.JWT_SECRET || "test-jwt-secret-123456";
process.env.PORT = process.env.PORT || "3001";
process.env.POLL_INTERVAL_MS = process.env.POLL_INTERVAL_MS || "60000";
process.env.ADMIN_INITIAL_PASSWORD = "admin123";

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
});
