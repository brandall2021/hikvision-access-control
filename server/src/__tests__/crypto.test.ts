import { createCipheriv, createHash, randomBytes } from "node:crypto";
import { describe, it, expect } from "vitest";
import { encryptSecret, decryptSecret } from "../lib/crypto.js";
import { env } from "../env.js";

// Reproduce el formato v1 para demostrar que decryptSecret sigue leyendo credenciales históricas.
function legacyEncrypt(plain: string, secret: string = env.APP_SECRET): string {
  const key = createHash("sha256").update(secret, "utf8").digest();
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return [
    iv.toString("base64"),
    ciphertext.toString("base64"),
    cipher.getAuthTag().toString("base64"),
  ].join(":");
}

describe("secret crypto", () => {
  it("round-trips", () => {
    const enc = encryptSecret("device-pass", "test-secret-1234567890");
    expect(enc).not.toContain("device-pass");
    expect(decryptSecret(enc, "test-secret-1234567890")).toBe("device-pass");
  });

  it("cifra con v2 y lee ambos formatos", () => {
    const enc = encryptSecret("secreto");
    expect(enc.startsWith("v2:")).toBe(true);
    expect(enc).not.toContain("secreto");
    const parts = enc.split(":");
    expect(parts).toHaveLength(5);
    expect(parts[0]).toBe("v2");
    expect(parts.slice(1).every((part) => /^[0-9a-f]+$/.test(part))).toBe(true);
    expect(decryptSecret(enc)).toBe("secreto");
    expect(decryptSecret(legacyEncrypt("viejo"))).toBe("viejo");
  });
});
