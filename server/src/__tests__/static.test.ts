import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

let root: string;
let outside: string;
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "hikvision-static-test-"));
  outside = await mkdtemp(join(tmpdir(), "hikvision-outside-test-"));
  await mkdir(join(root, "assets"));
  await mkdir(join(root, "api"));
  await writeFile(join(root, "index.html"), "<!doctype html><title>Application fixture</title>");
  await writeFile(join(root, "assets", "app.js"), "console.log('fixture');");
  await writeFile(join(root, ".env"), "PRIVATE_FIXTURE");
  await writeFile(join(root, "api", "leak"), "PRIVATE_FIXTURE");
  await writeFile(join(outside, "secret.txt"), "PRIVATE_FIXTURE");
  await symlink(outside, join(root, "external"), "junction");
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});
afterAll(async () => {
  await rm(root, { recursive: true, force: true });
  await rm(outside, { recursive: true, force: true });
});

async function appFor(mode: string) {
  vi.stubEnv("NODE_ENV", mode);
  vi.resetModules();
  const { buildApp } = await import("../app.js");
  return buildApp({ staticRoot: root });
}

describe("production web serving", () => {
  it("serves the built entry point, assets, and deep SPA routes", async () => {
    const app = await appFor("production");
    for (const url of ["/", "/persons/123"]) {
      const response = await app.inject({ method: "GET", url });
      expect(response.statusCode).toBe(200);
      expect(response.headers["content-type"]).toContain("text/html");
      expect(response.body).toContain("Application fixture");
    }
    const asset = await app.inject({ method: "GET", url: "/assets/app.js" });
    expect(asset.statusCode).toBe(200);
    expect(asset.body).toContain("fixture");
    await app.close();
  });

  it("keeps API requests in the API, and does not expose sensitive paths", async () => {
    const app = await appFor("production");
    const health = await app.inject({ method: "GET", url: "/api/health" });
    expect(health.statusCode).toBe(200);
    expect(health.json()).toEqual({ ok: true });
    for (const url of [
      "/api",
      "/api/no-such-route",
      "/api/leak",
      "/API/leak",
      "/api./leak",
      "/api%20/leak",
      "/api%2fleak",
      "/.env",
      "/../server/src/env.ts",
      "/%2e%2e/server/src/env.ts",
      "/external/secret.txt",
      "/assets/missing.js",
    ]) {
      const response = await app.inject({ method: "GET", url });
      expect(response.statusCode, url).toBe(404);
      expect(response.body).not.toContain("Application fixture");
      expect(response.body).not.toContain("PRIVATE_FIXTURE");
    }
    await app.close();
  });

  it.each(["development", "test"])("does not serve static files in %s", async (mode) => {
    const app = await appFor(mode);
    for (const url of ["/", "/persons/123", "/assets/app.js"]) {
      const response = await app.inject({ method: "GET", url });
      expect(response.statusCode, url).toBe(404);
    }
    await app.close();
  });
});
