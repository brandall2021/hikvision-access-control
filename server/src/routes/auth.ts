import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { authenticate } from "../services/userService.js";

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
    const user = await authenticate(parsed.data.username, parsed.data.password);
    if (!user) {
      return reply.code(401).send({ error: "Invalid credentials" });
    }
    const token = app.jwt.sign({
      sub: user.id,
      username: user.username,
      role: user.role,
    });
    reply.setCookie("session", token, {
      httpOnly: true,
      sameSite: "lax",
      path: "/",
      secure: false,
    });
    return reply.send({ user });
  });

  app.post(
    "/api/auth/logout",
    { preHandler: app.requireAuth },
    async (_request, reply) => {
      reply.clearCookie("session", { path: "/" });
      return reply.send({ ok: true });
    },
  );

  app.get("/api/auth/me", { preHandler: app.requireAuth }, async (request) => {
    return { user: request.currentUser };
  });
}
