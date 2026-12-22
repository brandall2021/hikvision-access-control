import type { FastifyInstance } from "fastify";
import { z } from "zod";
import {
  listNotifications,
  markAllNotificationsRead,
  markNotificationRead,
} from "../services/notificationService.js";

const query = z
  .object({
    page: z.coerce.number().int().min(1).max(100000).default(1),
    pageSize: z.coerce.number().int().min(1).max(100).default(20),
  })
  .strict();

const params = z.object({ id: z.string().uuid() });

export async function notificationRoutes(app: FastifyInstance) {
  app.setErrorHandler((error, _request, reply) => {
    const candidate = (error as { statusCode?: unknown }).statusCode;
    const status =
      typeof candidate === "number" && candidate >= 400 && candidate < 500 ? candidate : 500;
    return reply
      .code(status)
      .send({ error: status === 500 ? "Internal server error" : "Invalid request" });
  });

  app.get("/api/notifications", { preHandler: app.requireAuth }, async (request, reply) => {
    const parsed = query.safeParse(request.query);
    if (!parsed.success) return reply.code(400).send({ error: "Invalid query" });
    const userId = request.currentUser?.id;
    if (!userId) return reply.code(401).send({ error: "Unauthorized" });
    return listNotifications(userId, parsed.data.page, parsed.data.pageSize);
  });

  app.post(
    "/api/notifications/:id/read",
    { preHandler: app.requireAuth },
    async (request, reply) => {
      const parsed = params.safeParse(request.params);
      if (!parsed.success) return reply.code(400).send({ error: "Invalid id" });
      const userId = request.currentUser?.id;
      if (!userId) return reply.code(401).send({ error: "Unauthorized" });
      const updated = await markNotificationRead(userId, parsed.data.id);
      if (!updated) return reply.code(404).send({ error: "Notification not found" });
      return { ok: true as const };
    },
  );

  app.post(
    "/api/notifications/read-all",
    { preHandler: app.requireAuth },
    async (request, reply) => {
      const userId = request.currentUser?.id;
      if (!userId) return reply.code(401).send({ error: "Unauthorized" });
      const updated = await markAllNotificationsRead(userId);
      return { ok: true as const, updated };
    },
  );
}
