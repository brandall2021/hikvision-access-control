import Fastify from "fastify";

export async function buildApp() {
  const app = Fastify({ logger: false });

  app.get("/api/health", async () => {
    return { ok: true as const };
  });

  return app;
}