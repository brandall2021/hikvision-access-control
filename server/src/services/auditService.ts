import { Prisma } from "@prisma/client";
import { prisma } from "../db.js";

const SENSITIVE_KEYS = new Set([
  "password",
  "passwordhash",
  "passwordencrypted",
  "token",
  "secret",
  "app_secret",
  "jwt_secret",
]);

function sanitizeValue(value: unknown, seen: WeakSet<object>): unknown {
  if (typeof value === "string") return value.length > 1000 ? value.slice(0, 1000) : value;
  if (value === null || typeof value === "number" || typeof value === "boolean") return value;
  if (typeof value === "bigint") return value.toString();
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "function" || typeof value === "symbol" || typeof value === "undefined")
    return undefined;
  if (Array.isArray(value)) {
    if (seen.has(value)) return "[redacted]";
    seen.add(value);
    return value.map((item) => sanitizeValue(item, seen)).filter((item) => item !== undefined);
  }
  if (typeof value === "object") {
    if (seen.has(value)) return "[redacted]";
    seen.add(value);
    const out: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEYS.has(key.toLowerCase())) {
        out[key] = "[redacted]";
        continue;
      }
      const sanitized = sanitizeValue(child, seen);
      if (sanitized !== undefined) out[key] = sanitized;
    }
    return out;
  }
  return undefined;
}

export function sanitizeDetail(detail: Record<string, unknown> | undefined): Prisma.InputJsonValue {
  if (!detail) return {};
  const sanitized = sanitizeValue(detail, new WeakSet());
  if (!sanitized || typeof sanitized !== "object" || Array.isArray(sanitized)) return {};
  return sanitized as Prisma.InputJsonObject;
}

export async function recordAudit(input: {
  actorId: string | null;
  action: string;
  entity: string;
  entityId?: string | null;
  detail?: Record<string, unknown>;
}): Promise<void> {
  try {
    const create = (prisma as any).auditLog?.create;
    if (typeof create !== "function") return;
    await create({
      data: {
        actorUserId: input.actorId,
        action: input.action,
        entity: input.entity,
        entityId: input.entityId ?? null,
        detail: sanitizeDetail(input.detail),
      },
    });
  } catch {
    // La auditoría no debe romper la operación principal; el error se absorbe aquí
    // porque el logger de Fastify está deshabilitado en esta app y no hay sink seguro.
  }
}
