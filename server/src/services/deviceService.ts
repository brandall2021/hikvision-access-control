import type { Device } from "@prisma/client";
import { prisma } from "../db.js";
import { env } from "../env.js";
import { decryptSecret, encryptSecret } from "../lib/crypto.js";
import { HikvisionClient, HikvisionError } from "../integrations/hikvision/client.js";
import { getDeviceInfo } from "../integrations/hikvision/hikvisionApi.js";

type DeviceInput = {
  name: string;
  location?: string | null;
  ip: string;
  port?: number;
  protocol?: "HTTP" | "HTTPS";
  username: string;
  password: string;
  enabled?: boolean;
};

export function clientForDevice(device: Device) {
  return new HikvisionClient({
    host: device.ip,
    port: device.port,
    protocol: device.protocol === "HTTPS" ? "https" : "http",
    username: device.username,
    password: decryptSecret(device.passwordEncrypted, env.APP_SECRET),
  });
}

function toDeviceDto(device: Device) {
  return {
    id: device.id,
    name: device.name,
    location: device.location,
    ip: device.ip,
    port: device.port,
    protocol: device.protocol,
    enabled: device.enabled,
    lastSeenAt: device.lastSeenAt,
    lastSyncAt: device.lastSyncAt,
    lastError: device.lastError,
    createdAt: device.createdAt,
    updatedAt: device.updatedAt,
  };
}

export type DeviceQuery = { q?: string; page: number; pageSize: number };

export async function listDevices(query: DeviceQuery) {
  const where = query.q
    ? {
        OR: [
          { name: { contains: query.q, mode: "insensitive" as const } },
          { location: { contains: query.q, mode: "insensitive" as const } },
          { ip: { contains: query.q, mode: "insensitive" as const } },
        ],
      }
    : undefined;
  const [rows, total] = await Promise.all([
    prisma.device.findMany({
      where,
      orderBy: { createdAt: "asc" },
      skip: (query.page - 1) * query.pageSize,
      take: query.pageSize,
    }),
    prisma.device.count({ where }),
  ]);
  return {
    devices: rows.map(toDeviceDto),
    meta: { page: query.page, pageSize: query.pageSize, total },
  };
}

export async function findDevice(id: string) {
  const device = await prisma.device.findUnique({ where: { id } });
  return device ? toDeviceDto(device) : null;
}

export async function createDevice(input: DeviceInput) {
  const { password, ...data } = input;
  return toDeviceDto(
    await prisma.device.create({
      data: { ...data, passwordEncrypted: encryptSecret(password, env.APP_SECRET) },
    }),
  );
}

export async function updateDevice(id: string, input: Partial<DeviceInput>) {
  const { password, ...data } = input;
  return toDeviceDto(
    await prisma.$transaction(async (tx) => {
      const device = await tx.device.update({
        where: { id },
        data: {
          ...data,
          ...(password !== undefined
            ? { passwordEncrypted: encryptSecret(password, env.APP_SECRET) }
            : {}),
        },
      });
      if (
        input.ip !== undefined ||
        input.port !== undefined ||
        input.protocol !== undefined ||
        input.username !== undefined ||
        input.password !== undefined ||
        input.enabled !== undefined
      ) {
        await tx.personDeviceSync.updateMany({
          where: { deviceId: id },
          data: { status: "PENDING" },
        });
      }
      return device;
    }),
  );
}

export async function deleteDevice(id: string) {
  await prisma.device.delete({ where: { id } });
}

export async function testConnection(id: string) {
  const device = await prisma.device.findUnique({ where: { id } });
  if (!device) return null;
  let result: { ok: true; model?: string; deviceName?: string } | { ok: false; error: string };
  try {
    const client = clientForDevice(device);
    result = { ok: true, ...(await getDeviceInfo(client)) };
  } catch (error) {
    const messages = {
      TIMEOUT: "Device request timed out",
      NETWORK: "Device request failed",
      HTTP: "Device returned an HTTP error",
      AUTH: "Device authentication failed",
      RESPONSE: "Invalid device information",
    } as const;
    result = {
      ok: false,
      error: error instanceof HikvisionError ? messages[error.code] : "Device connection failed",
    };
  }
  await prisma.device.update({
    where: { id },
    data: result.ok ? { lastSeenAt: new Date(), lastError: null } : { lastError: result.error },
  });
  return result;
}
