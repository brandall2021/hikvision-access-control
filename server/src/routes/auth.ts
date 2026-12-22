import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { env } from "../env.js";
import { authenticate, findAuthUserById } from "../services/userService.js";
import { recordAudit } from "../services/auditService.js";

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
      await recordAudit({
        actorId: null,
        action: "auth.login.failed",
        entity: "User",
        detail: { username: parsed.data.username },
      });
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
    await recordAudit({
      actorId: user.id,
      action: "auth.login",
      entity: "User",
      entityId: user.id,
      detail: { username: user.username },
    });
    return reply.send({ user });
  });

  app.post("/api/auth/logout", async (request, reply) => {
    let actorId: string | null = null;
    try {
      await request.jwtVerify();
      const user = await findAuthUserById(request.user.id);
      if (user && user.active && (request.user.ver ?? 0) === (user.tokenVersion ?? 0)) {
        actorId = user.id;
      }
    } catch {
      // Logout is idempotent: even an expired or missing session should clear the cookie.
    }
    reply.clearCookie("session", sessionCookieOptions);
    await recordAudit({
      actorId,
      action: "auth.logout",
      entity: "User",
      entityId: actorId,
      detail: {},
    });
    return reply.send({ ok: true });
  });

  app.get("/api/auth/me", { preHandler: app.requireAuth }, async (request) => {
    return { user: request.currentUser };
  });
}
