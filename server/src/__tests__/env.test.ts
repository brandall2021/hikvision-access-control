import { afterEach, describe, expect, it, vi } from "vitest";
import { env } from "../env.js";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("configuración de mejoras generales", () => {
  it("acepta los valores por defecto nuevos", () => {
    expect(env.DEVICE_KEY_VERSION).toBe(1);
    expect(env.EVENT_RETENTION_DAYS).toBe(90);
    expect(env.DEVICE_EVENT_TIMEZONE_OFFSET_MINUTES).toBe(0);
    expect(env.TRUST_PROXY).toBe(false);
    expect(env.EVENT_CLASSIFICATION_MAP).toBeUndefined();
  });

  it("interpreta valores explícitos de proxy, mapa, versión y zona horaria", async () => {
    vi.stubEnv("TRUST_PROXY", "true");
    vi.stubEnv("EVENT_CLASSIFICATION_MAP", '{"1":"GRANTED"}');
    vi.stubEnv("DEVICE_KEY_VERSION", "7");
    vi.stubEnv("EVENT_RETENTION_DAYS", "30");
    vi.stubEnv("DEVICE_EVENT_TIMEZONE_OFFSET_MINUTES", "-180");
    vi.resetModules();
    const configured = (await import("../env.js")).env;
    expect(configured.TRUST_PROXY).toBe(true);
    expect(configured.EVENT_CLASSIFICATION_MAP).toBe('{"1":"GRANTED"}');
    expect(configured.DEVICE_KEY_VERSION).toBe(7);
    expect(configured.EVENT_RETENTION_DAYS).toBe(30);
    expect(configured.DEVICE_EVENT_TIMEZONE_OFFSET_MINUTES).toBe(-180);
  });
});
