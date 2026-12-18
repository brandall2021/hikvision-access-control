import { HikvisionError, type HikvisionClient } from "./client.js";
import type { DeviceInfo } from "./types.js";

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
