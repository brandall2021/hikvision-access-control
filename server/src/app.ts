import Fastify from "fastify";
import { authPlugin } from "./auth/authPlugin.js";
import { authRoutes } from "./routes/auth.js";
import { userRoutes } from "./routes/users.js";

export async function buildApp() {
  const app = Fastify({ logger: false });

  await app.register(authPlugin);

  app.get("/api/health", async () => {
    return { ok: true as const };
  });

  await app.register(authRoutes);
  await app.register(userRoutes);

  return app;
}
