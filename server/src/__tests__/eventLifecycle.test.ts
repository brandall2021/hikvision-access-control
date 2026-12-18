import { expect, it, vi } from "vitest";
const state = vi.hoisted(() => {
  let listening = false;
  const closeHook = vi.fn();
  const app = {
    listen: vi.fn(async () => { listening = true; }),
    addHook: vi.fn((_name: string, hook: () => Promise<void>) => {
      if (listening) throw new Error("Hook registered after listen");
      closeHook.mockImplementation(hook);
    }),
    close: vi.fn(async () => { await closeHook(); }),
  };
  return { app, closeHook, stop: vi.fn(async () => {}), disconnect: vi.fn(async () => {}) };
});
vi.mock("../app.js", () => ({ buildApp: vi.fn(async () => state.app) }));
vi.mock("../services/userService.js", () => ({ seedAdminIfNone: vi.fn(async () => {}) }));
vi.mock("../jobs/pollEvents.js", () => ({ startEventPolling: vi.fn(() => state.stop) }));
vi.mock("../db.js", () => ({ prisma: { $disconnect: state.disconnect } }));

it("registers the shutdown hook before listening and stops polling on close", async () => {
  const { startServer } = await import("../server.js");
  await startServer();
  await state.app.close();
  expect(state.stop).toHaveBeenCalledOnce();
  expect(state.disconnect).toHaveBeenCalledOnce();
});
