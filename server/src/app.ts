import Fastify from "fastify";
import { authPlugin } from "./auth/authPlugin.js";
import { authRoutes } from "./routes/auth.js";
import { userRoutes } from "./routes/users.js";
import { deviceRoutes } from "./routes/devices.js";

export async function buildApp() {
  const app = Fastify({ logger: false });

  await app.register(authPlugin);

  app.get("/api/health", async () => {
    return { ok: true as const };
  });

  await app.register(authRoutes);
  await app.register(userRoutes);
  await app.register(deviceRoutes);

  // Temporary placeholder: replace this route when Task 4 implements persons.
  app.get("/api/persons", { preHandler: app.requireAuth }, async (_request, reply) => {
    return reply.code(501).send({ error: "Not implemented" });
  });

  return app;
}
