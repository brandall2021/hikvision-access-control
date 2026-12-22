import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { listAccessRules, removeAccessRule, upsertAccessRule } from "../services/accessService.js";
import { recordAudit } from "../services/auditService.js";

const personParams = z.object({ id: z.string().uuid() });
const ruleParams = personParams.extend({ ruleId: z.string().uuid() });
const bodySchema = z
  .object({
    deviceId: z.string().uuid(),
    scheduleId: z.string().uuid(),
    enabled: z.boolean().optional(),
  })
  .strict();

export async function accessRoutes(app: FastifyInstance) {
  app.setErrorHandler((error, _request, reply) => {
    const candidate = (error as { statusCode?: unknown })?.statusCode;
    const status =
      typeof candidate === "number" && candidate >= 400 && candidate < 500 ? candidate : 500;
    return reply
      .code(status)
      .send({ error: status === 500 ? "Internal server error" : "Invalid request" });
  });
  app.get(
    "/api/persons/:id/access-rules",
    { preHandler: app.requireAuth },
    async (request, reply) => {
      const params = personParams.safeParse(request.params);
      if (!params.success) return reply.code(400).send({ error: "Invalid id" });
      const rules = await listAccessRules(params.data.id);
      return rules ? { rules } : reply.code(404).send({ error: "Person not found" });
    },
  );
  app.post(
    "/api/persons/:id/access-rules",
    { preHandler: app.requireRole("ADMIN", "OPERATOR") },
    async (request, reply) => {
      const params = personParams.safeParse(request.params);
      const body = bodySchema.safeParse(request.body);
      if (!params.success || !body.success)
        return reply.code(400).send({ error: "Invalid request" });
      try {
        const rule = await upsertAccessRule({ personId: params.data.id, ...body.data });
        if (!rule) return reply.code(404).send({ error: "Person, device or schedule not found" });
        await recordAudit({
          actorId: request.currentUser?.id ?? null,
          action: "access_rule.upsert",
          entity: "AccessRule",
          entityId: rule.id,
          detail: {
            personId: params.data.id,
            deviceId: body.data.deviceId,
            scheduleId: body.data.scheduleId,
            enabled: rule.enabled,
          },
        });
        return { rule };
      } catch (error) {
        if ((error as { code?: string }).code === "P2003")
          return reply.code(404).send({ error: "Person, device or schedule not found" });
        if ((error as { code?: string }).code === "P2002")
          return reply.code(409).send({ error: "Concurrent access rule change; retry" });
        throw error;
      }
    },
  );
  app.delete(
    "/api/persons/:id/access-rules/:ruleId",
    { preHandler: app.requireRole("ADMIN", "OPERATOR") },
    async (request, reply) => {
      const params = ruleParams.safeParse(request.params);
      if (!params.success) return reply.code(400).send({ error: "Invalid id" });
      try {
        const rule = await removeAccessRule(params.data.id, params.data.ruleId);
        if (!rule) return reply.code(404).send({ error: "Rule not found" });
        await recordAudit({
          actorId: request.currentUser?.id ?? null,
          action: "access_rule.revoke",
          entity: "AccessRule",
          entityId: rule.id,
          detail: { personId: params.data.id, deviceId: rule.deviceId },
        });
        return { rule };
      } catch (error) {
        if ((error as { code?: string }).code === "P2025")
          return reply.code(404).send({ error: "Rule not found" });
        throw error;
      }
    },
  );
}
