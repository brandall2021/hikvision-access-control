import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { prisma } from "../db.js";
import { listPendingSyncs, syncDevice, syncPersonToAllAssignedDevices } from "../services/syncService.js";

const paramsSchema = z.object({ id: z.string().uuid() });

export async function syncRoutes(app: FastifyInstance) {
  app.setErrorHandler((error, _request, reply) => {
    const candidate = (error as { statusCode?: unknown })?.statusCode;
    const status = typeof candidate === "number" && candidate >= 400 && candidate < 500 ? candidate : 500;
    return reply.code(status).send({ error: status === 500 ? "Internal server error" : "Invalid request" });
  });
  app.get("/api/sync/pending", { preHandler: app.requireAuth }, async () => ({ syncs: await listPendingSyncs() }));
  app.post("/api/persons/:id/sync", { preHandler: app.requireRole("ADMIN", "OPERATOR") }, async (request, reply) => {
    const parsed = paramsSchema.safeParse(request.params);
    if (!parsed.success) return reply.code(400).send({ error: "Invalid id" });
    if (!await prisma.person.findUnique({ where: { id: parsed.data.id }, select: { id: true } })) return reply.code(404).send({ error: "Person not found" });
    return { results: await syncPersonToAllAssignedDevices(parsed.data.id) };
  });
  app.post("/api/devices/:id/sync", { preHandler: app.requireRole("ADMIN", "OPERATOR") }, async (request, reply) => {
    const parsed = paramsSchema.safeParse(request.params);
    if (!parsed.success) return reply.code(400).send({ error: "Invalid id" });
    if (!await prisma.device.findUnique({ where: { id: parsed.data.id }, select: { id: true } })) return reply.code(404).send({ error: "Device not found" });
    return { results: await syncDevice(parsed.data.id) };
  });
}
