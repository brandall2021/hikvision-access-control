import { HikvisionError, type HikvisionClient } from "./client.js";
import type { DeviceInfo } from "./types.js";
import type { AccessIntent, CardIntent, UserIntent } from "./mapper.js";
import { randomUUID } from "node:crypto";

// Fail closed: neither safe ownership checks nor user/card/schedule operations
// are verified for DS-K1T321MFWX. Never guess write semantics on a live terminal.
function unverified(): never {
  throw new HikvisionError("RESPONSE", "Device access operations are not verified");
}
export async function upsertUser(_client: HikvisionClient, _user: UserIntent): Promise<void> {
  unverified();
}
export async function upsertCard(_client: HikvisionClient, _card: CardIntent): Promise<void> {
  unverified();
}
export async function revokeCard(
  _client: HikvisionClient,
  _employeeNo: string,
  _cardNo: string,
): Promise<void> {
  unverified();
}
export async function applyAccess(_client: HikvisionClient, _access: AccessIntent): Promise<void> {
  unverified();
}
export async function unlinkAccess(_client: HikvisionClient, _employeeNo: string): Promise<void> {
  unverified();
}

// Provisional read-only search: endpoint, status semantics, timezone and event
// codes must be verified against the target terminal and its firmware.
export async function fetchAcsEvents(
  client: HikvisionClient,
  options: {
    startTime: Date;
    endTime: Date;
    maxResults: number;
    maxPages?: number;
    searchId?: string;
    startPosition?: number;
  },
): Promise<{ events: unknown[]; nextPosition: number | null }> {
  const {
    startTime,
    endTime,
    maxResults,
    maxPages = 2,
    searchId = randomUUID(),
    startPosition = 0,
  } = options;
  if (
    !Number.isInteger(maxResults) ||
    maxResults < 1 ||
    maxResults > 100 ||
    !Number.isInteger(maxPages) ||
    maxPages < 1 ||
    maxPages > 2 ||
    !Number.isSafeInteger(startPosition) ||
    startPosition < 0 ||
    startPosition > 2147483447 ||
    !searchId ||
    !Number.isFinite(startTime.getTime()) ||
    !Number.isFinite(endTime.getTime()) ||
    startTime > endTime
  ) {
    throw new HikvisionError("RESPONSE", "Invalid event search");
  }
  const events: unknown[] = [];
  let position = startPosition;
  for (let page = 0; page < maxPages; page++) {
    const response = await client.post("/ISAPI/AccessControl/AcsEvent?format=json", {
      AcsEventCond: {
        searchID: searchId,
        searchResultPosition: position,
        maxResults,
        major: 0,
        minor: 0,
        startTime: startTime.toISOString(),
        endTime: endTime.toISOString(),
      },
    });
    const root =
      response && typeof response === "object" ? (response as Record<string, unknown>) : {};
    const body =
      root.AcsEvent && typeof root.AcsEvent === "object"
        ? (root.AcsEvent as Record<string, unknown>)
        : {};
    const status = body.responseStatusStrg;
    const list = body.InfoList ?? (status === "NO MATCH" ? [] : undefined);
    if (
      !["OK", "MORE", "NO MATCH"].includes(String(status)) ||
      !Array.isArray(list) ||
      !Number.isInteger(body.numOfMatches) ||
      body.numOfMatches !== list.length ||
      list.length > maxResults ||
      (body.totalMatches !== undefined &&
        (!Number.isInteger(body.totalMatches) ||
          (body.totalMatches as number) < position + list.length ||
          (status !== "MORE" && body.totalMatches !== position + list.length))) ||
      (status === "MORE" && list.length === 0) ||
      (status === "NO MATCH" && list.length !== 0)
    ) {
      throw new HikvisionError("RESPONSE", "Invalid event search response");
    }
    events.push(...list);
    position += list.length;
    if (status !== "MORE") return { events, nextPosition: null };
  }
  return { events, nextPosition: position };
}

// Endpoint and response shapes require verification against the target firmware.
export async function getDeviceInfo(client: HikvisionClient): Promise<DeviceInfo> {
  const value = await client.get("/ISAPI/System/deviceInfo");
  let model: unknown;
  let deviceName: unknown;
  if (typeof value === "string") {
    const read = (name: string) => {
      const result = value.match(
        new RegExp(`<${name}(?:\\s[^>]*)?>([^<]*)</${name}\\s*>`, "i"),
      )?.[1];
      return result?.replace(
        /&(?:amp|lt|gt|quot|apos);/g,
        (entity) =>
          ({ "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&apos;": "'" })[entity] ??
          entity,
      );
    };
    model = read("model");
    deviceName = read("deviceName");
  } else if (value && typeof value === "object") {
    const root = value as Record<string, unknown>;
    const info =
      root.DeviceInfo && typeof root.DeviceInfo === "object"
        ? (root.DeviceInfo as Record<string, unknown>)
        : root;
    model = info.model;
    deviceName = info.deviceName;
  }
  const result: DeviceInfo = {};
  if (typeof model === "string" && model.trim()) result.model = model.trim();
  if (typeof deviceName === "string" && deviceName.trim()) result.deviceName = deviceName.trim();
  if (!result.model && !result.deviceName)
    throw new HikvisionError("RESPONSE", "Invalid device information");
  return result;
}
