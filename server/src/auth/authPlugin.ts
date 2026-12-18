import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import fastifyPlugin from "fastify-plugin";
import fastifyJwt from "@fastify/jwt";
import fastifyCookie from "@fastify/cookie";
import { env } from "../env.js";
import { findSafeById, type Role, type SafeUser } from "../services/userService.js";

declare module "@fastify/jwt" {
  interface FastifyJWT {
    payload: { id: string; sub: string; username: string; role: Role };
    user: { id: string; sub: string; username: string; role: Role };
  }
}

declare module "fastify" {
  interface FastifyRequest {
    currentUser?: SafeUser;
  }
  interface FastifyInstance {
    requireAuth: (request: FastifyRequest, reply: FastifyReply) => Promise<void>;
    requireRole: (...roles: Role[]) => (request: FastifyRequest, reply: FastifyReply) => Promise<void>;
  }
}

async function authPluginImpl(app: FastifyInstance) {
  app.register(fastifyCookie);
  app.register(fastifyJwt, {
    secret: env.JWT_SECRET,
    verify: { requiredClaims: ["exp", "id"] },
    cookie: {
      cookieName: "session",
      signed: false,
    },
  });

  app.decorate("requireAuth", async (request: FastifyRequest, reply: FastifyReply) => {
    try {
      await request.jwtVerify();
    } catch {
      return reply.code(401).send({ error: "Unauthorized" });
    }
    const user = await findSafeById(request.user.id);
    if (!user || !user.active) {
      return reply.code(401).send({ error: "Unauthorized" });
    }
    request.currentUser = user;
  });

  app.decorate("requireRole", (...roles: Role[]) => {
    return async (request: FastifyRequest, reply: FastifyReply) => {
      // requireAuth must run first to populate currentUser
      if (!request.currentUser) {
        try {
          await request.jwtVerify();
        } catch {
          return reply.code(401).send({ error: "Unauthorized" });
        }
        const user = await findSafeById(request.user.id);
        if (!user || !user.active) {
          return reply.code(401).send({ error: "Unauthorized" });
        }
        request.currentUser = user;
      }
      if (!roles.includes(request.currentUser.role)) {
        return reply.code(403).send({ error: "Forbidden" });
      }
    };
  });
}

export const authPlugin = fastifyPlugin(authPluginImpl);
