import type { FastifyInstance } from "fastify";
import { z } from "zod";
import {
  createSchedule,
  DEFAULT_SCHEDULE_NAME,
  deleteSchedule,
  getSchedule,
  listSchedules,
  updateSchedule,
} from "../services/accessService.js";
import { recordAudit } from "../services/auditService.js";

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const windowSchema = z
  .object({
    dayOfWeek: z.number().int().min(0).max(6),
    startTime: time,
    endTime: time,
  })
  .strict()
  .refine((value) => value.startTime < value.endTime);
const scheduleBody = z
  .object({
    name: z.string().trim().min(1).max(200),
    description: z.string().nullable().optional(),
    windows: z.array(windowSchema).min(1),
  })
  .strict();
const idParams = z.object({ id: z.string().uuid() });
const code = (error: unknown) => (error as { code?: string })?.code;

export async function scheduleRoutes(app: FastifyInstance) {
  app.setErrorHandler((error, _request, reply) => {
    const candidate = (error as { statusCode?: unknown })?.statusCode;
    const status =
      typeof candidate === "number" && candidate >= 400 && candidate < 500 ? candidate : 500;
    return reply
      .code(status)
      .send({ error: status === 500 ? "Internal server error" : "Invalid request" });
  });
  app.get("/api/schedules", { preHandler: app.requireAuth }, async () => ({
    schedules: await listSchedules(),
  }));
  app.get("/api/schedules/:id", { preHandler: app.requireAuth }, async (request, reply) => {
    const params = idParams.safeParse(request.params);
    if (!params.success) return reply.code(400).send({ error: "Invalid id" });
    const schedule = await getSchedule(params.data.id);
    return schedule ? { schedule } : reply.code(404).send({ error: "Schedule not found" });
  });
  app.post(
    "/api/schedules",
    { preHandler: app.requireRole("ADMIN", "OPERATOR") },
    async (request, reply) => {
      const body = scheduleBody.safeParse(request.body);
      if (!body.success || body.data.name === DEFAULT_SCHEDULE_NAME)
        return reply.code(400).send({ error: "Invalid request" });
      try {
        const schedule = await createSchedule(body.data);
        await recordAudit({
          actorId: request.currentUser?.id ?? null,
          action: "schedule.create",
          entity: "AccessSchedule",
          entityId: schedule.id,
          detail: { name: schedule.name },
        });
        return reply.code(201).send({ schedule });
      } catch (error) {
        if (code(error) === "P2002")
          return reply.code(409).send({ error: "Schedule name already exists" });
        throw error;
      }
    },
  );
  app.put(
    "/api/schedules/:id",
    { preHandler: app.requireRole("ADMIN", "OPERATOR") },
    async (request, reply) => {
      const params = idParams.safeParse(request.params);
      const body = scheduleBody.partial().safeParse(request.body);
      if (
        !params.success ||
        !body.success ||
        !Object.keys(body.data).length ||
        body.data.name === DEFAULT_SCHEDULE_NAME
      )
        return reply.code(400).send({ error: "Invalid request" });
      const existing = await getSchedule(params.data.id);
      if (!existing) return reply.code(404).send({ error: "Schedule not found" });
      if (existing.name === DEFAULT_SCHEDULE_NAME)
        return reply.code(409).send({ error: "Default schedule cannot be changed" });
      try {
        const schedule = await updateSchedule(params.data.id, body.data);
        await recordAudit({
          actorId: request.currentUser?.id ?? null,
          action: "schedule.update",
          entity: "AccessSchedule",
          entityId: schedule.id,
          detail: { name: schedule.name },
        });
        return { schedule };
      } catch (error) {
        if (code(error) === "P2002")
          return reply.code(409).send({ error: "Schedule name already exists" });
        if (code(error) === "P2025") return reply.code(404).send({ error: "Schedule not found" });
        throw error;
      }
    },
  );
  app.delete(
    "/api/schedules/:id",
    { preHandler: app.requireRole("ADMIN", "OPERATOR") },
    async (request, reply) => {
      const params = idParams.safeParse(request.params);
      if (!params.success) return reply.code(400).send({ error: "Invalid id" });
      const existing = await getSchedule(params.data.id);
      if (!existing) return reply.code(404).send({ error: "Schedule not found" });
      if (existing.name === DEFAULT_SCHEDULE_NAME)
        return reply.code(409).send({ error: "Default schedule cannot be deleted" });
      try {
        await deleteSchedule(params.data.id);
        await recordAudit({
          actorId: request.currentUser?.id ?? null,
          action: "schedule.delete",
          entity: "AccessSchedule",
          entityId: params.data.id,
          detail: { name: existing.name },
        });
        return { ok: true };
      } catch (error) {
        if (code(error) === "P2003") return reply.code(409).send({ error: "Schedule is in use" });
        if (code(error) === "P2025") return reply.code(404).send({ error: "Schedule not found" });
        throw error;
      }
    },
  );
}
