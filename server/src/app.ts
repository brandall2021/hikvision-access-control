import Fastify from "fastify";
import { authPlugin } from "./auth/authPlugin.js";
import { authRoutes } from "./routes/auth.js";
import { userRoutes } from "./routes/users.js";
import { deviceRoutes } from "./routes/devices.js";
import { personRoutes } from "./routes/persons.js";
import { scheduleRoutes } from "./routes/schedules.js";
import { accessRoutes } from "./routes/access.js";
import { syncRoutes } from "./routes/sync.js";
import { eventRoutes } from "./routes/events.js";

export async function buildApp() {
  const app = Fastify({ logger: false });

  await app.register(authPlugin);

  app.get("/api/health", async () => {
    return { ok: true as const };
  });

  await app.register(authRoutes);
  await app.register(userRoutes);
  await app.register(deviceRoutes);
  await app.register(personRoutes);
  await app.register(scheduleRoutes);
  await app.register(accessRoutes);
  await app.register(syncRoutes);
  await app.register(eventRoutes);

  return app;
}
