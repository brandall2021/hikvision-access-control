import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { prisma } from "../db.js";
import {
  listPendingSyncs,
  syncDevice,
  syncPersonToAllAssignedDevices,
} from "../services/syncService.js";
import { recordAudit } from "../services/auditService.js";

const paramsSchema = z.object({ id: z.string().uuid() });

export async function syncRoutes(app: FastifyInstance) {
  app.setErrorHandler((error, _request, reply) => {
    const candidate = (error as { statusCode?: unknown })?.statusCode;
    const status =
      typeof candidate === "number" && candidate >= 400 && candidate < 500 ? candidate : 500;
    return reply
      .code(status)
      .send({ error: status === 500 ? "Internal server error" : "Invalid request" });
  });
  app.get("/api/sync/pending", { preHandler: app.requireAuth }, async () => ({
    syncs: await listPendingSyncs(),
  }));
  app.post(
    "/api/persons/:id/sync",
    { preHandler: app.requireRole("ADMIN", "OPERATOR") },
    async (request, reply) => {
      const parsed = paramsSchema.safeParse(request.params);
      if (!parsed.success) return reply.code(400).send({ error: "Invalid id" });
      if (
        !(await prisma.person.findUnique({ where: { id: parsed.data.id }, select: { id: true } }))
      )
        return reply.code(404).send({ error: "Person not found" });
      await recordAudit({
        actorId: request.currentUser?.id ?? null,
        action: "sync.person.requested",
        entity: "Person",
        entityId: parsed.data.id,
        detail: {},
      });
      const results = await syncPersonToAllAssignedDevices(parsed.data.id);
      await recordAudit({
        actorId: request.currentUser?.id ?? null,
        action: "sync.person.result",
        entity: "Person",
        entityId: parsed.data.id,
        detail: { results: results.map((r) => ({ deviceId: r.deviceId, status: r.status })) },
      });
      return { results };
    },
  );
  app.post(
    "/api/devices/:id/sync",
    { preHandler: app.requireRole("ADMIN", "OPERATOR") },
    async (request, reply) => {
      const parsed = paramsSchema.safeParse(request.params);
      if (!parsed.success) return reply.code(400).send({ error: "Invalid id" });
      if (
        !(await prisma.device.findUnique({ where: { id: parsed.data.id }, select: { id: true } }))
      )
        return reply.code(404).send({ error: "Device not found" });
      await recordAudit({
        actorId: request.currentUser?.id ?? null,
        action: "sync.device.requested",
        entity: "Device",
        entityId: parsed.data.id,
        detail: {},
      });
      const results = await syncDevice(parsed.data.id);
      await recordAudit({
        actorId: request.currentUser?.id ?? null,
        action: "sync.device.result",
        entity: "Device",
        entityId: parsed.data.id,
        detail: { results: results.map((r) => ({ personId: r.personId, status: r.status })) },
      });
      return { results };
    },
  );
}
