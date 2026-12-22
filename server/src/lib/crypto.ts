import { createCipheriv, createDecipheriv, createHash, randomBytes, scryptSync } from "node:crypto";
import { env } from "../env.js";

const V2_PREFIX = "v2";
const V2_KEY_BYTES = 32;
const V2_SALT_BYTES = 16;
const V2_IV_BYTES = 12;

function legacyDeriveKey(secret: string): Buffer {
  return createHash("sha256").update(secret, "utf8").digest();
}

function decryptLegacy(payload: string, secret: string): string {
  const [ivB64, ciphertextB64, tagB64] = payload.split(":");
  if (!ivB64 || !ciphertextB64 || !tagB64) {
    throw new Error("invalid encrypted payload");
  }

  const decipher = createDecipheriv(
    "aes-256-gcm",
    legacyDeriveKey(secret),
    Buffer.from(ivB64, "base64"),
  );
  decipher.setAuthTag(Buffer.from(tagB64, "base64"));

  const plaintext = Buffer.concat([
    decipher.update(Buffer.from(ciphertextB64, "base64")),
    decipher.final(),
  ]);
  return plaintext.toString("utf8");
}

function decryptV2(payload: string, secret: string): string {
  const [, saltHex, ivHex, tagHex, ciphertextHex] = payload.split(":");
  if (!saltHex || !ivHex || !tagHex || !ciphertextHex) {
    throw new Error("invalid encrypted payload");
  }

  const key = scryptSync(secret, Buffer.from(saltHex, "hex"), V2_KEY_BYTES);
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(ivHex, "hex"));
  decipher.setAuthTag(Buffer.from(tagHex, "hex"));

  const plaintext = Buffer.concat([
    decipher.update(Buffer.from(ciphertextHex, "hex")),
    decipher.final(),
  ]);
  return plaintext.toString("utf8");
}

// El segundo argumento se mantiene opcional: los llamadores históricos pasan APP_SECRET
// explícitamente y las nuevas llamadas usan el valor configurado por entorno.
export function encryptSecret(plain: string, secret: string = env.APP_SECRET): string {
  const salt = randomBytes(V2_SALT_BYTES);
  const key = scryptSync(secret, salt, V2_KEY_BYTES);
  const iv = randomBytes(V2_IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();

  return [
    V2_PREFIX,
    salt.toString("hex"),
    iv.toString("hex"),
    tag.toString("hex"),
    ciphertext.toString("hex"),
  ].join(":");
}

export function decryptSecret(payload: string, secret: string = env.APP_SECRET): string {
  if (payload.startsWith(`${V2_PREFIX}:`)) {
    return decryptV2(payload, secret);
  }
  return decryptLegacy(payload, secret);
}
