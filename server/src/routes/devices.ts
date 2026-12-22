import type { FastifyInstance } from "fastify";
import { z } from "zod";
import {
  createDevice,
  deleteDevice,
  findDevice,
  listDevices,
  testConnection,
  updateDevice,
} from "../services/deviceService.js";
import { recordAudit } from "../services/auditService.js";

const body = z
  .object({
    name: z.string().trim().min(1),
    location: z.string().trim().nullable().optional(),
    ip: z.union([z.ipv4(), z.ipv6()]),
    port: z.number().int().min(1).max(65535).optional(),
    protocol: z.enum(["HTTP", "HTTPS"]).optional(),
    username: z.string().min(1),
    password: z.string().min(1),
    enabled: z.boolean().optional(),
  })
  .strict();
const idParams = z.object({ id: z.string().uuid() });
const listQuery = z
  .object({
    q: z.string().trim().min(1).max(200).optional(),
    page: z.coerce.number().int().min(1).max(100000).default(1),
    pageSize: z.coerce.number().int().min(1).max(100).default(50),
  })
  .strict();
const isNotFound = (error: unknown) => (error as { code?: string })?.code === "P2025";

export async function deviceRoutes(app: FastifyInstance) {
  app.setErrorHandler((error, _request, reply) => {
    const candidate = (error as { statusCode?: unknown })?.statusCode;
    const status =
      typeof candidate === "number" && candidate >= 400 && candidate < 500 ? candidate : 500;
    return reply
      .code(status)
      .send({ error: status === 500 ? "Internal server error" : "Invalid request" });
  });
  app.get("/api/devices", { preHandler: app.requireAuth }, async (request, reply) => {
    const parsed = listQuery.safeParse(request.query);
    if (!parsed.success) return reply.code(400).send({ error: "Invalid query" });
    return listDevices(parsed.data);
  });
  app.get("/api/devices/:id", { preHandler: app.requireAuth }, async (request, reply) => {
    const params = idParams.safeParse(request.params);
    if (!params.success) return reply.code(400).send({ error: "Invalid id" });
    const device = await findDevice(params.data.id);
    return device ? { device } : reply.code(404).send({ error: "Device not found" });
  });
  app.post("/api/devices", { preHandler: app.requireRole("ADMIN") }, async (request, reply) => {
    const parsed = body.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "Invalid request" });
    const device = await createDevice(parsed.data);
    await recordAudit({
      actorId: request.currentUser?.id ?? null,
      action: "device.create",
      entity: "Device",
      entityId: device.id,
      detail: {
        name: device.name,
        ip: device.ip,
        port: device.port,
        protocol: device.protocol,
        enabled: device.enabled,
      },
    });
    return reply.code(201).send({ device });
  });
  app.patch(
    "/api/devices/:id",
    { preHandler: app.requireRole("ADMIN") },
    async (request, reply) => {
      const params = idParams.safeParse(request.params);
      if (!params.success) return reply.code(400).send({ error: "Invalid id" });
      const parsed = body.partial().safeParse(request.body);
      if (!parsed.success || !Object.keys(parsed.data).length)
        return reply.code(400).send({ error: "Invalid request" });
      try {
        const device = await updateDevice(params.data.id, parsed.data);
        const detail: Record<string, unknown> = {};
        for (const [key, value] of Object.entries(parsed.data)) {
          if (key === "password") detail.passwordChanged = true;
          else detail[key] = value as unknown;
        }
        await recordAudit({
          actorId: request.currentUser?.id ?? null,
          action: "device.update",
          entity: "Device",
          entityId: device.id,
          detail,
        });
        return { device };
      } catch (error) {
        if (isNotFound(error)) return reply.code(404).send({ error: "Device not found" });
        throw error;
      }
    },
  );
  app.delete(
    "/api/devices/:id",
    { preHandler: app.requireRole("ADMIN") },
    async (request, reply) => {
      const params = idParams.safeParse(request.params);
      if (!params.success) return reply.code(400).send({ error: "Invalid id" });
      try {
        await deleteDevice(params.data.id);
        await recordAudit({
          actorId: request.currentUser?.id ?? null,
          action: "device.delete",
          entity: "Device",
          entityId: params.data.id,
          detail: {},
        });
        return { ok: true };
      } catch (error) {
        if (isNotFound(error)) return reply.code(404).send({ error: "Device not found" });
        throw error;
      }
    },
  );
  app.post(
    "/api/devices/:id/test-connection",
    { preHandler: app.requireRole("ADMIN", "OPERATOR") },
    async (request, reply) => {
      const params = idParams.safeParse(request.params);
      if (!params.success) return reply.code(400).send({ error: "Invalid id" });
      try {
        const result = await testConnection(params.data.id);
        if (!result) return reply.code(404).send({ error: "Device not found" });
        await recordAudit({
          actorId: request.currentUser?.id ?? null,
          action: "device.test_connection",
          entity: "Device",
          entityId: params.data.id,
          detail: { ok: result.ok, ...(result.ok ? {} : { error: result.error }) },
        });
        return result;
      } catch (error) {
        if (isNotFound(error)) return reply.code(404).send({ error: "Device not found" });
        throw error;
      }
    },
  );
}
