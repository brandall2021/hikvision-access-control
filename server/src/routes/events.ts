import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { eventSummary, listEvents } from "../services/eventService.js";

const date = z
  .string()
  .datetime({ offset: true })
  .transform((value) => new Date(value));
const query = z
  .object({
    from: date.optional(),
    to: date.optional(),
    deviceId: z.string().uuid().optional(),
    personId: z.string().uuid().optional(),
    result: z.enum(["GRANTED", "DENIED", "ALARM", "UNKNOWN"]).optional(),
    q: z.string().trim().min(1).max(200).optional(),
    page: z.coerce.number().int().min(1).max(100000).default(1),
    pageSize: z.coerce.number().int().min(1).max(100).default(50),
  })
  .strict()
  .refine((value) => !value.from || !value.to || value.from <= value.to);

export async function eventRoutes(app: FastifyInstance) {
  app.setErrorHandler((error, _request, reply) => {
    const candidate = (error as { statusCode?: unknown }).statusCode;
    const status =
      typeof candidate === "number" && candidate >= 400 && candidate < 500 ? candidate : 500;
    return reply
      .code(status)
      .send({ error: status === 500 ? "Internal server error" : "Invalid request" });
  });
  const preHandler = app.requireRole("VIEWER", "OPERATOR", "ADMIN");
  app.get("/api/events/summary", { preHandler }, async () => eventSummary());
  app.get("/api/events", { preHandler }, async (request, reply) => {
    const parsed = query.safeParse(request.query);
    if (!parsed.success) return reply.code(400).send({ error: "Invalid query" });
    return listEvents(parsed.data);
  });
}
