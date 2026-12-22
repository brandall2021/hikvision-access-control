import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { deleteQuarantine, listQuarantine } from "../services/eventService.js";

const query = z
  .object({
    deviceId: z.string().uuid().optional(),
    q: z.string().trim().min(1).max(200).optional(),
    page: z.coerce.number().int().min(1).max(100000).default(1),
    pageSize: z.coerce.number().int().min(1).max(100).default(50),
  })
  .strict();

const params = z.object({ id: z.string().uuid() });

export async function quarantineRoutes(app: FastifyInstance) {
  app.setErrorHandler((error, _request, reply) => {
    const candidate = (error as { statusCode?: unknown }).statusCode;
    const status =
      typeof candidate === "number" && candidate >= 400 && candidate < 500 ? candidate : 500;
    return reply
      .code(status)
      .send({ error: status === 500 ? "Internal server error" : "Invalid request" });
  });

  const preHandler = app.requireRole("ADMIN");

  app.get("/api/events/quarantine", { preHandler }, async (request, reply) => {
    const parsed = query.safeParse(request.query);
    if (!parsed.success) return reply.code(400).send({ error: "Invalid query" });
    return listQuarantine(parsed.data);
  });

  app.delete("/api/events/quarantine/:id", { preHandler }, async (request, reply) => {
    const parsed = params.safeParse(request.params);
    if (!parsed.success) return reply.code(400).send({ error: "Invalid id" });
    try {
      return await deleteQuarantine(parsed.data.id);
    } catch (error) {
      if ((error as { code?: unknown })?.code === "P2025")
        return reply.code(404).send({ error: "Quarantine record not found" });
      throw error;
    }
  });
}
