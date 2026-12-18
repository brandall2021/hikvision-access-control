import Fastify from "fastify";
import fastifyStatic from "@fastify/static";
import { fileURLToPath } from "node:url";
import { env } from "./env.js";
import { authPlugin } from "./auth/authPlugin.js";
import { authRoutes } from "./routes/auth.js";
import { userRoutes } from "./routes/users.js";
import { deviceRoutes } from "./routes/devices.js";
import { personRoutes } from "./routes/persons.js";
import { scheduleRoutes } from "./routes/schedules.js";
import { accessRoutes } from "./routes/access.js";
import { syncRoutes } from "./routes/sync.js";
import { eventRoutes } from "./routes/events.js";

export async function buildApp(options: { staticRoot?: string } = {}) {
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

  if (env.NODE_ENV === "production") {
    await app.register(fastifyStatic, {
      root: options.staticRoot ?? fileURLToPath(new URL("../../web/dist/", import.meta.url)),
      dotfiles: "ignore",
      allowedPath: (pathName) => {
        const segments = pathName.split(/[\\/]/).filter(Boolean);
        return segments[0] !== "api" && segments.every((segment) => !segment.startsWith("."));
      },
    });
    app.setNotFoundHandler((request, reply) => {
      let path: string;
      try {
        path = decodeURIComponent(request.url.split("?")[0]);
      } catch {
        return reply.code(404).send({ error: "Not Found" });
      }
      const segments = path.split(/[\\/]/).filter(Boolean);
      if (
        request.method !== "GET" ||
        segments[0] === "api" ||
        segments.some((segment) => segment.includes("."))
      ) {
        return reply.code(404).send({ error: "Not Found" });
      }
      return reply.sendFile("index.html");
    });
  }

  return app;
}
