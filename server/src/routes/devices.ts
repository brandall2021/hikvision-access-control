import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { createDevice, deleteDevice, findDevice, listDevices, testConnection, updateDevice } from "../services/deviceService.js";

const body = z.object({
  name: z.string().trim().min(1),
  location: z.string().trim().nullable().optional(),
  ip: z.union([z.ipv4(), z.ipv6()]),
  port: z.number().int().min(1).max(65535).optional(),
  protocol: z.enum(["HTTP", "HTTPS"]).optional(),
  username: z.string().min(1),
  password: z.string().min(1),
  enabled: z.boolean().optional(),
}).strict();
const idParams = z.object({ id: z.string().uuid() });
const isNotFound = (error: unknown) => (error as { code?: string })?.code === "P2025";

export async function deviceRoutes(app: FastifyInstance) {
  app.setErrorHandler((error, _request, reply) => {
    const candidate = (error as { statusCode?: unknown })?.statusCode;
    const status = typeof candidate === "number" && candidate >= 400 && candidate < 500 ? candidate : 500;
    return reply.code(status).send({ error: status === 500 ? "Internal server error" : "Invalid request" });
  });
  app.get("/api/devices", { preHandler: app.requireAuth }, async () => ({ devices: await listDevices() }));
  app.get("/api/devices/:id", { preHandler: app.requireAuth }, async (request, reply) => {
    const params = idParams.safeParse(request.params);
    if (!params.success) return reply.code(400).send({ error: "Invalid id" });
    const device = await findDevice(params.data.id);
    return device ? { device } : reply.code(404).send({ error: "Device not found" });
  });
  app.post("/api/devices", { preHandler: app.requireRole("ADMIN") }, async (request, reply) => {
    const parsed = body.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "Invalid request" });
    return reply.code(201).send({ device: await createDevice(parsed.data) });
  });
  app.patch("/api/devices/:id", { preHandler: app.requireRole("ADMIN") }, async (request, reply) => {
    const params = idParams.safeParse(request.params);
    if (!params.success) return reply.code(400).send({ error: "Invalid id" });
    const parsed = body.partial().safeParse(request.body);
    if (!parsed.success || !Object.keys(parsed.data).length) return reply.code(400).send({ error: "Invalid request" });
    try {
      return { device: await updateDevice(params.data.id, parsed.data) };
    } catch (error) {
      if (isNotFound(error)) return reply.code(404).send({ error: "Device not found" });
      throw error;
    }
  });
  app.delete("/api/devices/:id", { preHandler: app.requireRole("ADMIN") }, async (request, reply) => {
    const params = idParams.safeParse(request.params);
    if (!params.success) return reply.code(400).send({ error: "Invalid id" });
    try {
      await deleteDevice(params.data.id);
      return { ok: true };
    } catch (error) {
      if (isNotFound(error)) return reply.code(404).send({ error: "Device not found" });
      throw error;
    }
  });
  app.post("/api/devices/:id/test-connection", { preHandler: app.requireRole("ADMIN", "OPERATOR") }, async (request, reply) => {
    const params = idParams.safeParse(request.params);
    if (!params.success) return reply.code(400).send({ error: "Invalid id" });
    try {
      const result = await testConnection(params.data.id);
      return result ?? reply.code(404).send({ error: "Device not found" });
    } catch (error) {
      if (isNotFound(error)) return reply.code(404).send({ error: "Device not found" });
      throw error;
    }
  });
}
