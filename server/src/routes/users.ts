import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { createUser, deleteUser, listUsers, updateUser } from "../services/userService.js";
import { recordAudit } from "../services/auditService.js";

const RoleSchema = z.enum(["ADMIN", "OPERATOR", "VIEWER"]);

const CreateUserBody = z.object({
  name: z.string().min(1),
  username: z.string().min(1),
  password: z.string().min(6),
  role: RoleSchema,
  active: z.boolean().optional(),
});

const UpdateUserBody = z.object({
  name: z.string().min(1).optional(),
  username: z.string().min(1).optional(),
  password: z.string().min(6).optional(),
  role: RoleSchema.optional(),
  active: z.boolean().optional(),
});

const IdParams = z.object({ id: z.string().uuid() });
const listQuery = z.object({
  q: z.string().trim().min(1).max(200).optional(),
  page: z.coerce.number().int().min(1).max(100000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(50),
}).strict();

function isUniqueViolation(err: unknown) {
  return (err as any)?.code === "P2002";
}

function isNotFound(err: unknown) {
  return (err as any)?.code === "P2025";
}

export async function userRoutes(app: FastifyInstance) {
  app.setErrorHandler((error, _request, reply) => {
    const candidate = (error as { statusCode?: unknown }).statusCode;
    const status = typeof candidate === "number" && candidate >= 400 && candidate < 500 ? candidate : 500;
    return reply.code(status).send({ error: status === 500 ? "Internal server error" : "Invalid request" });
  });

  app.get(
    "/api/users",
    { preHandler: app.requireRole("ADMIN") },
    async (request, reply) => {
      const parsed = listQuery.safeParse(request.query);
      if (!parsed.success) return reply.code(400).send({ error: "Invalid request" });
      return listUsers(parsed.data);
    },
  );

  app.post(
    "/api/users",
    { preHandler: app.requireRole("ADMIN") },
    async (request, reply) => {
      const parsed = CreateUserBody.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: "Invalid request", details: parsed.error.flatten() });
      }
      try {
        const user = await createUser(parsed.data);
        await recordAudit({ actorId: request.currentUser?.id ?? null, action: "user.create", entity: "User", entityId: user.id, detail: { username: user.username, role: user.role, active: user.active } });
        return reply.code(201).send({ user });
      } catch (err) {
        if (isUniqueViolation(err)) {
          return reply.code(409).send({ error: "Username already exists" });
        }
        throw err;
      }
    },
  );

  app.patch(
    "/api/users/:id",
    { preHandler: app.requireRole("ADMIN") },
    async (request, reply) => {
      const params = IdParams.safeParse(request.params);
      if (!params.success) return reply.code(400).send({ error: "Invalid id" });
      const parsed = UpdateUserBody.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: "Invalid request", details: parsed.error.flatten() });
      }
      if (Object.keys(parsed.data).length === 0) {
        return reply.code(400).send({ error: "No fields to update" });
      }
      // Prevent an admin from locking themselves out of user management.
      if (request.currentUser?.id === params.data.id) {
        if (parsed.data.active === false) {
          return reply.code(400).send({ error: "Cannot deactivate your own account" });
        }
        if (parsed.data.role && parsed.data.role !== "ADMIN") {
          return reply.code(400).send({ error: "Cannot change your own role" });
        }
      }
      try {
        const user = await updateUser(params.data.id, parsed.data);
        const detail: Record<string, unknown> = {};
        if (parsed.data.name !== undefined) detail.name = parsed.data.name;
        if (parsed.data.username !== undefined) detail.username = parsed.data.username;
        if (parsed.data.role !== undefined) detail.role = parsed.data.role;
        if (parsed.data.active !== undefined) detail.active = parsed.data.active;
        if (parsed.data.password !== undefined) detail.passwordChanged = true;
        await recordAudit({ actorId: request.currentUser?.id ?? null, action: "user.update", entity: "User", entityId: user.id, detail });
        return reply.send({ user });
      } catch (err) {
        if (isUniqueViolation(err)) {
          return reply.code(409).send({ error: "Username already exists" });
        }
        if (isNotFound(err)) {
          return reply.code(404).send({ error: "User not found" });
        }
        throw err;
      }
    },
  );

  app.delete(
    "/api/users/:id",
    { preHandler: app.requireRole("ADMIN") },
    async (request, reply) => {
      const params = IdParams.safeParse(request.params);
      if (!params.success) return reply.code(400).send({ error: "Invalid id" });
      if (request.currentUser?.id === params.data.id) {
        return reply.code(400).send({ error: "Cannot delete your own account" });
      }
      try {
        await deleteUser(params.data.id);
        await recordAudit({ actorId: request.currentUser?.id ?? null, action: "user.delete", entity: "User", entityId: params.data.id, detail: {} });
        return reply.send({ ok: true });
      } catch (err) {
        if (isNotFound(err)) {
          return reply.code(404).send({ error: "User not found" });
        }
        throw err;
      }
    },
  );
}
