import Fastify from "fastify";
import send from "@fastify/send";
import { realpath } from "node:fs/promises";
import { isAbsolute, relative, sep } from "node:path";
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
import { quarantineRoutes } from "./routes/quarantine.js";
import { auditRoutes } from "./routes/audit.js";
import { notificationRoutes } from "./routes/notifications.js";
import { loadClassificationMap } from "./integrations/hikvision/mapper.js";

export async function buildApp(options: { staticRoot?: string } = {}) {
  const app = Fastify({ logger: false, trustProxy: env.TRUST_PROXY });
  loadClassificationMap();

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
  await app.register(quarantineRoutes);
  await app.register(auditRoutes);
  await app.register(notificationRoutes);

  if (env.NODE_ENV === "production") {
    const root = options.staticRoot ?? fileURLToPath(new URL("../../web/dist/", import.meta.url));
    app.setNotFoundHandler(async (request, reply) => {
      const encodedPath = request.url.split("?")[0];
      let path: string;
      try {
        path = decodeURIComponent(encodedPath);
      } catch {
        return reply.code(404).send({ error: "Not Found" });
      }
      const segments = path.split("/").filter(Boolean);
      if (
        !["GET", "HEAD"].includes(request.method) ||
        /%2f|%5c/i.test(encodedPath) ||
        path.includes("\\") ||
        path.includes("//") ||
        segments[0]?.toLowerCase() === "api" ||
        segments.some((segment) => segment.startsWith(".") || /[. ]$|:/.test(segment))
      ) {
        return reply.code(404).send({ error: "Not Found" });
      }
      const sendOptions = {
        root,
        dotfiles: "ignore" as const,
        index: false as const,
        onFile: async (file: string) => {
          const [realRoot, realFile] = await Promise.all([realpath(root), realpath(file)]);
          const fromRoot = relative(realRoot, realFile);
          if (fromRoot === ".." || fromRoot.startsWith(`..${sep}`) || isAbsolute(fromRoot)) {
            throw new Error("File outside static root");
          }
        },
      };
      try {
        let result = await send(
          request.raw,
          path === "/" ? "/index.html" : encodedPath,
          sendOptions,
        );
        if (
          result.statusCode === 404 &&
          request.method === "GET" &&
          segments.every((segment) => !segment.includes("."))
        ) {
          result.stream.destroy();
          result = await send(request.raw, "/index.html", sendOptions);
        }
        return reply.code(result.statusCode).headers(result.headers).send(result.stream);
      } catch {
        return reply.code(404).send({ error: "Not Found" });
      }
    });
  }

  return app;
}
