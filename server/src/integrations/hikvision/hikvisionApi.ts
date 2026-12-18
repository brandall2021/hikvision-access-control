import { HikvisionError, type HikvisionClient } from "./client.js";
import type { DeviceInfo } from "./types.js";
import type { AccessIntent, CardIntent, UserIntent } from "./mapper.js";

// Fail closed: neither safe ownership checks nor user/card/schedule operations
// are verified for DS-K1T321MFWX. Never guess write semantics on a live terminal.
function unverified(): never {
  throw new HikvisionError("RESPONSE", "Device access operations are not verified");
}
export async function upsertUser(_client: HikvisionClient, _user: UserIntent): Promise<void> { unverified(); }
export async function upsertCard(_client: HikvisionClient, _card: CardIntent): Promise<void> { unverified(); }
export async function revokeCard(_client: HikvisionClient, _employeeNo: string, _cardNo: string): Promise<void> { unverified(); }
export async function applyAccess(_client: HikvisionClient, _access: AccessIntent): Promise<void> { unverified(); }
export async function unlinkAccess(_client: HikvisionClient, _employeeNo: string): Promise<void> { unverified(); }

// Endpoint and response shapes require verification against the target firmware.
export async function getDeviceInfo(client: HikvisionClient): Promise<DeviceInfo> {
  const value = await client.get("/ISAPI/System/deviceInfo");
  let model: unknown;
  let deviceName: unknown;
  if (typeof value === "string") {
    const read = (name: string) => {
      const result = value.match(new RegExp(`<${name}(?:\\s[^>]*)?>([^<]*)</${name}\\s*>`, "i"))?.[1];
      return result?.replace(/&(?:amp|lt|gt|quot|apos);/g, (entity) =>
        ({ "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&apos;": "'" })[entity] ?? entity);
    };
    model = read("model");
    deviceName = read("deviceName");
  } else if (value && typeof value === "object") {
    const root = value as Record<string, unknown>;
    const info = root.DeviceInfo && typeof root.DeviceInfo === "object" ? root.DeviceInfo as Record<string, unknown> : root;
    model = info.model;
    deviceName = info.deviceName;
  }
  const result: DeviceInfo = {};
  if (typeof model === "string" && model.trim()) result.model = model.trim();
  if (typeof deviceName === "string" && deviceName.trim()) result.deviceName = deviceName.trim();
  if (!result.model && !result.deviceName) throw new HikvisionError("RESPONSE", "Invalid device information");
  return result;
}
