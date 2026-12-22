import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import fastifyPlugin from "fastify-plugin";
import fastifyJwt from "@fastify/jwt";
import fastifyCookie from "@fastify/cookie";
import { env } from "../env.js";
import { findAuthUserById, toSafeUser, type Role, type SafeUser } from "../services/userService.js";

declare module "@fastify/jwt" {
  interface FastifyJWT {
    payload: { id: string; sub: string; username: string; role: Role; ver?: number };
    user: { id: string; sub: string; username: string; role: Role; ver?: number };
  }
}

declare module "fastify" {
  interface FastifyRequest {
    currentUser?: SafeUser;
  }
  interface FastifyInstance {
    requireAuth: (request: FastifyRequest, reply: FastifyReply) => Promise<void>;
    requireRole: (
      ...roles: Role[]
    ) => (request: FastifyRequest, reply: FastifyReply) => Promise<void>;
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

  async function authenticateRequest(request: FastifyRequest): Promise<SafeUser | null> {
    try {
      await request.jwtVerify();
    } catch {
      return null;
    }
    const user = await findAuthUserById(request.user.id);
    if (!user || !user.active) return null;
    // Tokens emitidos antes de esta versión no traen `ver`: se tratan como versión 0
    // y quedan invalidados en cuanto el usuario sube su tokenVersion.
    if ((request.user.ver ?? 0) !== (user.tokenVersion ?? 0)) return null;
    return toSafeUser(user);
  }

  app.decorate("requireAuth", async (request: FastifyRequest, reply: FastifyReply) => {
    const user = await authenticateRequest(request);
    if (!user) {
      return reply.code(401).send({ error: "Unauthorized" });
    }
    request.currentUser = user;
  });

  app.decorate("requireRole", (...roles: Role[]) => {
    return async (request: FastifyRequest, reply: FastifyReply) => {
      // requireAuth must run first to populate currentUser
      if (!request.currentUser) {
        const user = await authenticateRequest(request);
        if (!user) {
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
