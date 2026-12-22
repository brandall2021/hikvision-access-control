import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { verifyPassword } from "../lib/password.js";

const state = vi.hoisted(() => ({
  users: [] as Array<{ role: string; username: string; passwordHash: string }>,
  listen: vi.fn(),
}));

vi.mock("../db.js", () => ({
  prisma: {
    user: {
      findFirst: async () => state.users.find((user) => user.role === "ADMIN") ?? null,
      create: async ({ data }: any) => {
        const user = { ...data, id: "1", createdAt: new Date(), updatedAt: new Date() };
        state.users.push(user);
        return user;
      },
    },
    $disconnect: async () => {},
  },
}));
vi.mock("../app.js", () => ({
  buildApp: async () => ({ addHook: () => {}, listen: state.listen }),
}));

beforeEach(() => {
  state.users = [];
  state.listen.mockClear();
  vi.stubEnv("ADMIN_INITIAL_PASSWORD", undefined);
  vi.resetModules();
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.resetModules();
});

describe("initial administrator", () => {
  it("fails startup before listening and creates no default admin in production", async () => {
    vi.stubEnv("NODE_ENV", "production");
    const { startServer } = await import("../server.js");
    await expect(startServer()).rejects.toThrow(/ADMIN_INITIAL_PASSWORD/);
    expect(state.users).toHaveLength(0);
    expect(state.listen).not.toHaveBeenCalled();
  });

  it("starts seeding with the explicitly configured production password", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("ADMIN_INITIAL_PASSWORD", "production-secret-123");
    const { seedAdminIfNone } = await import("../services/userService.js");
    await seedAdminIfNone();
    expect(state.users).toHaveLength(1);
    expect(await verifyPassword("production-secret-123", state.users[0].passwordHash)).toBe(true);
    expect(await verifyPassword("admin123", state.users[0].passwordHash)).toBe(false);
  });

  it("does not require a password when an admin already exists in production", async () => {
    vi.stubEnv("NODE_ENV", "production");
    state.users.push({ role: "ADMIN", username: "existing", passwordHash: "existing" });
    const { seedAdminIfNone } = await import("../services/userService.js");
    await seedAdminIfNone();
    expect(state.users).toHaveLength(1);
    expect(state.users[0].username).toBe("existing");
  });

  it.each(["development", "test"])(
    "warns and uses the development fallback in %s",
    async (mode) => {
      vi.stubEnv("NODE_ENV", mode);
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      const { seedAdminIfNone } = await import("../services/userService.js");
      await seedAdminIfNone();
      expect(state.users).toHaveLength(1);
      expect(await verifyPassword("admin123", state.users[0].passwordHash)).toBe(true);
      expect(warn).toHaveBeenCalled();
    },
  );

  it("does not use the fallback in another environment", async () => {
    vi.stubEnv("NODE_ENV", "staging");
    const { seedAdminIfNone } = await import("../services/userService.js");
    await expect(seedAdminIfNone()).rejects.toThrow(/ADMIN_INITIAL_PASSWORD/);
    expect(state.users).toHaveLength(0);
  });
});
