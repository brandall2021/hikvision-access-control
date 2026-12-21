import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { env } from "../env.js";
import { authenticate } from "../services/userService.js";

const sessionTtlSeconds = 8 * 60 * 60;
const sessionCookieSecure = env.NODE_ENV === "production";
const sessionCookieOptions = {
  httpOnly: true,
  sameSite: "lax" as const,
  path: "/",
  secure: sessionCookieSecure,
};

const LoginBody = z.object({
  username: z.string().min(1),
  password: z.string().min(1),
});

export async function authRoutes(app: FastifyInstance) {
  app.post("/api/auth/login", async (request, reply) => {
    const parsed = LoginBody.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "Invalid request" });
    }
    const authenticated = await authenticate(parsed.data.username, parsed.data.password);
    if (!authenticated) {
      return reply.code(401).send({ error: "Invalid credentials" });
    }
    const { tokenVersion, ...user } = authenticated;
    const token = app.jwt.sign(
      {
        id: user.id,
        sub: user.id,
        username: user.username,
        role: user.role,
        ver: tokenVersion,
      },
      { expiresIn: sessionTtlSeconds },
    );
    reply.setCookie("session", token, {
      ...sessionCookieOptions,
      maxAge: sessionTtlSeconds,
    });
    return reply.send({ user });
  });

  app.post(
    "/api/auth/logout",
    async (_request, reply) => {
      reply.clearCookie("session", sessionCookieOptions);
      return reply.send({ ok: true });
    },
  );

  app.get("/api/auth/me", { preHandler: app.requireAuth }, async (request) => {
    return { user: request.currentUser };
  });
}
