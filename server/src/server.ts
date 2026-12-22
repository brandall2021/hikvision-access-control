import { buildApp } from "./app.js";
import { env } from "./env.js";
import { seedAdminIfNone } from "./services/userService.js";
import { startEventPolling } from "./jobs/pollEvents.js";
import { prisma } from "./db.js";

export async function startServer() {
  await seedAdminIfNone();
  const app = await buildApp();
  // Assigned once after listen(), but referenced earlier by the onClose hook.
  // eslint-disable-next-line prefer-const
  let stopPolling: (() => Promise<void>) | undefined;
  app.addHook("onClose", async () => {
    await stopPolling?.();
    await prisma.$disconnect();
  });
  await app.listen({ port: env.PORT, host: "0.0.0.0" });
  stopPolling = startEventPolling();
  return app;
}
