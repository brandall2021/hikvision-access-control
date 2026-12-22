import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { isValidCardNo } from "../lib/card.js";
import {
  addCard,
  createPerson,
  deactivatePerson,
  getPerson,
  listPersons,
  removeCard,
  updatePerson,
} from "../services/personService.js";
import { recordAudit } from "../services/auditService.js";

const personBody = z
  .object({
    firstName: z.string().trim().min(1),
    lastName: z.string().trim().min(1),
    document: z.string().trim().nullable().optional(),
    notes: z.string().nullable().optional(),
    active: z.boolean().optional(),
  })
  .strict();
const cardBody = z
  .object({
    cardNo: z.string().refine(isValidCardNo),
    type: z.string().trim().min(1).optional(),
  })
  .strict();
const idParams = z.object({ id: z.string().uuid() });
const cardParams = idParams.extend({ cardId: z.string().uuid() });
const listQuery = z
  .object({
    q: z.string().trim().min(1).max(200).optional(),
    page: z.coerce.number().int().min(1).max(100000).default(1),
    pageSize: z.coerce.number().int().min(1).max(100).default(50),
  })
  .strict();
const code = (error: unknown) => (error as { code?: string })?.code;

export async function personRoutes(app: FastifyInstance) {
  app.setErrorHandler((error, _request, reply) => {
    const candidate = (error as { statusCode?: unknown })?.statusCode;
    const status =
      typeof candidate === "number" && candidate >= 400 && candidate < 500 ? candidate : 500;
    return reply
      .code(status)
      .send({ error: status === 500 ? "Internal server error" : "Invalid request" });
  });
  app.get("/api/persons", { preHandler: app.requireAuth }, async (request, reply) => {
    const parsed = listQuery.safeParse(request.query);
    if (!parsed.success) return reply.code(400).send({ error: "Invalid query" });
    return listPersons(parsed.data);
  });
  app.get("/api/persons/:id", { preHandler: app.requireAuth }, async (request, reply) => {
    const params = idParams.safeParse(request.params);
    if (!params.success) return reply.code(400).send({ error: "Invalid id" });
    const person = await getPerson(params.data.id);
    return person ? { person } : reply.code(404).send({ error: "Person not found" });
  });
  app.post(
    "/api/persons",
    { preHandler: app.requireRole("ADMIN", "OPERATOR") },
    async (request, reply) => {
      const body = personBody.safeParse(request.body);
      if (!body.success) return reply.code(400).send({ error: "Invalid request" });
      const person = await createPerson(body.data);
      await recordAudit({
        actorId: request.currentUser?.id ?? null,
        action: "person.create",
        entity: "Person",
        entityId: person.id,
        detail: {
          firstName: person.firstName,
          lastName: person.lastName,
          document: person.document,
          active: person.active,
        },
      });
      return reply.code(201).send({ person });
    },
  );
  app.put(
    "/api/persons/:id",
    { preHandler: app.requireRole("ADMIN", "OPERATOR") },
    async (request, reply) => {
      const params = idParams.safeParse(request.params);
      const body = personBody.partial().safeParse(request.body);
      if (!params.success || !body.success || !Object.keys(body.data).length)
        return reply.code(400).send({ error: "Invalid request" });
      try {
        const person = await updatePerson(params.data.id, body.data);
        await recordAudit({
          actorId: request.currentUser?.id ?? null,
          action: "person.update",
          entity: "Person",
          entityId: person.id,
          detail: body.data as Record<string, unknown>,
        });
        return { person };
      } catch (error) {
        if (code(error) === "P2025") return reply.code(404).send({ error: "Person not found" });
        throw error;
      }
    },
  );
  app.delete(
    "/api/persons/:id",
    { preHandler: app.requireRole("ADMIN", "OPERATOR") },
    async (request, reply) => {
      const params = idParams.safeParse(request.params);
      if (!params.success) return reply.code(400).send({ error: "Invalid id" });
      try {
        await deactivatePerson(params.data.id);
        await recordAudit({
          actorId: request.currentUser?.id ?? null,
          action: "person.deactivate",
          entity: "Person",
          entityId: params.data.id,
          detail: {},
        });
        return { ok: true };
      } catch (error) {
        if (code(error) === "P2025") return reply.code(404).send({ error: "Person not found" });
        throw error;
      }
    },
  );
  app.post(
    "/api/persons/:id/cards",
    { preHandler: app.requireRole("ADMIN", "OPERATOR") },
    async (request, reply) => {
      const params = idParams.safeParse(request.params);
      const body = cardBody.safeParse(request.body);
      if (!params.success || !body.success)
        return reply.code(400).send({ error: "Invalid request" });
      try {
        const card = await addCard(params.data.id, body.data.cardNo, body.data.type);
        if (!card) return reply.code(404).send({ error: "Person not found" });
        await recordAudit({
          actorId: request.currentUser?.id ?? null,
          action: "person.card.add",
          entity: "Card",
          entityId: card.id,
          detail: { personId: params.data.id, cardNo: card.cardNo, type: card.type },
        });
        return reply.code(201).send({ card });
      } catch (error) {
        if (code(error) === "P2002")
          return reply.code(409).send({ error: "Card number already exists" });
        if (code(error) === "P2003") return reply.code(404).send({ error: "Person not found" });
        throw error;
      }
    },
  );
  app.delete(
    "/api/persons/:id/cards/:cardId",
    { preHandler: app.requireRole("ADMIN", "OPERATOR") },
    async (request, reply) => {
      const params = cardParams.safeParse(request.params);
      if (!params.success) return reply.code(400).send({ error: "Invalid id" });
      try {
        await removeCard(params.data.id, params.data.cardId);
        await recordAudit({
          actorId: request.currentUser?.id ?? null,
          action: "person.card.remove",
          entity: "Card",
          entityId: params.data.cardId,
          detail: { personId: params.data.id },
        });
        return { ok: true };
      } catch (error) {
        if (code(error) === "P2025") return reply.code(404).send({ error: "Card not found" });
        throw error;
      }
    },
  );
}
