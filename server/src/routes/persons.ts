import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { isValidCardNo } from "../lib/card.js";
import { addCard, createPerson, deactivatePerson, getPerson, listPersons, removeCard, updatePerson } from "../services/personService.js";

const personBody = z.object({
  firstName: z.string().trim().min(1),
  lastName: z.string().trim().min(1),
  document: z.string().trim().nullable().optional(),
  notes: z.string().nullable().optional(),
  active: z.boolean().optional(),
}).strict();
const cardBody = z.object({
  cardNo: z.string().refine(isValidCardNo),
  type: z.string().trim().min(1).optional(),
}).strict();
const idParams = z.object({ id: z.string().uuid() });
const cardParams = idParams.extend({ cardId: z.string().uuid() });
const code = (error: unknown) => (error as { code?: string })?.code;

export async function personRoutes(app: FastifyInstance) {
  app.setErrorHandler((error, _request, reply) => {
    const candidate = (error as { statusCode?: unknown })?.statusCode;
    const status = typeof candidate === "number" && candidate >= 400 && candidate < 500 ? candidate : 500;
    return reply.code(status).send({ error: status === 500 ? "Internal server error" : "Invalid request" });
  });
  app.get("/api/persons", { preHandler: app.requireAuth }, async () => ({ persons: await listPersons() }));
  app.get("/api/persons/:id", { preHandler: app.requireAuth }, async (request, reply) => {
    const params = idParams.safeParse(request.params);
    if (!params.success) return reply.code(400).send({ error: "Invalid id" });
    const person = await getPerson(params.data.id);
    return person ? { person } : reply.code(404).send({ error: "Person not found" });
  });
  app.post("/api/persons", { preHandler: app.requireRole("ADMIN", "OPERATOR") }, async (request, reply) => {
    const body = personBody.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: "Invalid request" });
    return reply.code(201).send({ person: await createPerson(body.data) });
  });
  app.put("/api/persons/:id", { preHandler: app.requireRole("ADMIN", "OPERATOR") }, async (request, reply) => {
    const params = idParams.safeParse(request.params);
    const body = personBody.partial().safeParse(request.body);
    if (!params.success || !body.success || !Object.keys(body.data).length) return reply.code(400).send({ error: "Invalid request" });
    try {
      return { person: await updatePerson(params.data.id, body.data) };
    } catch (error) {
      if (code(error) === "P2025") return reply.code(404).send({ error: "Person not found" });
      throw error;
    }
  });
  app.delete("/api/persons/:id", { preHandler: app.requireRole("ADMIN", "OPERATOR") }, async (request, reply) => {
    const params = idParams.safeParse(request.params);
    if (!params.success) return reply.code(400).send({ error: "Invalid id" });
    try {
      await deactivatePerson(params.data.id);
      return { ok: true };
    } catch (error) {
      if (code(error) === "P2025") return reply.code(404).send({ error: "Person not found" });
      throw error;
    }
  });
  app.post("/api/persons/:id/cards", { preHandler: app.requireRole("ADMIN", "OPERATOR") }, async (request, reply) => {
    const params = idParams.safeParse(request.params);
    const body = cardBody.safeParse(request.body);
    if (!params.success || !body.success) return reply.code(400).send({ error: "Invalid request" });
    try {
      const card = await addCard(params.data.id, body.data.cardNo, body.data.type);
      return card ? reply.code(201).send({ card }) : reply.code(404).send({ error: "Person not found" });
    } catch (error) {
      if (code(error) === "P2002") return reply.code(409).send({ error: "Card number already exists" });
      if (code(error) === "P2003") return reply.code(404).send({ error: "Person not found" });
      throw error;
    }
  });
  app.delete("/api/persons/:id/cards/:cardId", { preHandler: app.requireRole("ADMIN", "OPERATOR") }, async (request, reply) => {
    const params = cardParams.safeParse(request.params);
    if (!params.success) return reply.code(400).send({ error: "Invalid id" });
    try {
      await removeCard(params.data.id, params.data.cardId);
      return { ok: true };
    } catch (error) {
      if (code(error) === "P2025") return reply.code(404).send({ error: "Card not found" });
      throw error;
    }
  });
}
