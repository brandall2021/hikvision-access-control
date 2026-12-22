import { createHash, randomBytes } from "node:crypto";
import { isIP } from "node:net";
import type { HikvisionClientOptions } from "./types.js";
import { parseDeviceJson } from "./jsonNumbers.js";

export type HikvisionErrorCode = "TIMEOUT" | "NETWORK" | "HTTP" | "AUTH" | "RESPONSE";

export class HikvisionError extends Error {
  constructor(
    public readonly code: HikvisionErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "HikvisionError";
  }
}

const MAX_RESPONSE_BYTES = 1024 * 1024;

function cancelResponse(response: Response) {
  if (response.body) void response.body.cancel().catch(() => {});
}

async function readBounded(response: Response): Promise<string> {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const buffer = Buffer.allocUnsafe(MAX_RESPONSE_BYTES);
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value.byteLength > MAX_RESPONSE_BYTES - size) {
        void reader.cancel().catch(() => {});
        throw new HikvisionError("RESPONSE", "Device response exceeds size limit");
      }
      buffer.set(value, size);
      size += value.byteLength;
    }
    return buffer.toString("utf8", 0, size);
  } finally {
    reader.releaseLock();
  }
}

function digestFields(header: string): Record<string, string> {
  const digest = header.match(/(?:^|,)\s*Digest\s+(.+)/i);
  if (!digest) throw new HikvisionError("AUTH", "Unsupported authentication challenge");
  const fields: Record<string, string> = {};
  const re = /(\w+)\s*=\s*(?:"((?:\\.|[^"\\])*)"|([^,\s]+))/g;
  for (const match of digest[1].matchAll(re)) {
    fields[match[1].toLowerCase()] = (match[2] ?? match[3]).replace(/\\(.)/g, "$1");
  }
  return fields;
}

function quote(value: string): string {
  return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

function authorization(
  challenge: string,
  method: string,
  uri: string,
  username: string,
  password: string,
): string {
  const fields = digestFields(challenge);
  const algorithm = (fields.algorithm ?? "MD5").toUpperCase();
  if (!fields.realm || !fields.nonce || !["MD5", "SHA-256"].includes(algorithm)) {
    throw new HikvisionError("AUTH", "Unsupported authentication challenge");
  }
  const qop = fields.qop
    ?.split(",")
    .map((value) => value.trim().toLowerCase())
    .find((value) => value === "auth");
  if (fields.qop && !qop) throw new HikvisionError("AUTH", "Unsupported authentication challenge");
  const hash = (value: string) =>
    createHash(algorithm === "MD5" ? "md5" : "sha256")
      .update(value)
      .digest("hex");
  const cnonce = randomBytes(16).toString("hex");
  const nc = "00000001";
  const ha1 = hash(`${username}:${fields.realm}:${password}`);
  const ha2 = hash(`${method}:${uri}`);
  const response = hash(
    qop ? `${ha1}:${fields.nonce}:${nc}:${cnonce}:${qop}:${ha2}` : `${ha1}:${fields.nonce}:${ha2}`,
  );
  const parts = [
    `username=${quote(username)}`,
    `realm=${quote(fields.realm)}`,
    `nonce=${quote(fields.nonce)}`,
    `uri=${quote(uri)}`,
    `response=${quote(response)}`,
    `algorithm=${algorithm}`,
  ];
  if (fields.opaque !== undefined) parts.push(`opaque=${quote(fields.opaque)}`);
  if (qop) parts.push(`qop=${qop}`, `nc=${nc}`, `cnonce=${quote(cnonce)}`);
  return `Digest ${parts.join(", ")}`;
}

export class HikvisionClient {
  private readonly base: string;

  constructor(private readonly options: HikvisionClientOptions) {
    const host = isIP(options.host) === 6 ? `[${options.host}]` : options.host;
    const url = new URL(`${options.protocol ?? "http"}://${host}:${options.port}`);
    if (
      url.username ||
      url.password ||
      url.pathname !== "/" ||
      url.search ||
      url.hash ||
      !Number.isInteger(options.port) ||
      options.port < 1 ||
      options.port > 65535
    ) {
      throw new HikvisionError("NETWORK", "Invalid device address");
    }
    this.base = url.origin;
  }

  get(path: string) {
    return this.request("GET", path);
  }
  post(path: string, body: unknown) {
    return this.request("POST", path, body);
  }
  put(path: string, body: unknown) {
    return this.request("PUT", path, body);
  }
  delete(path: string) {
    return this.request("DELETE", path);
  }

  private async request(method: string, path: string, body?: unknown): Promise<unknown> {
    if (
      !path.startsWith("/ISAPI/") ||
      path.includes("#") ||
      path.includes("\\") ||
      /[\r\n]/.test(path)
    ) {
      throw new HikvisionError("NETWORK", "Invalid ISAPI path");
    }
    const target = new URL(path, this.base);
    if (target.origin !== this.base || !target.pathname.startsWith("/ISAPI/")) {
      throw new HikvisionError("NETWORK", "Invalid ISAPI path");
    }
    const uri = target.pathname + target.search;
    const headers: Record<string, string> = {};
    let payload: string | undefined;
    if (body !== undefined) {
      payload = typeof body === "string" ? body : JSON.stringify(body);
      headers["Content-Type"] = typeof body === "string" ? "application/xml" : "application/json";
    }
    const signal = AbortSignal.timeout(this.options.timeoutMs ?? 5000);
    try {
      const send = () =>
        fetch(target.href, {
          method,
          headers: { ...headers },
          body: payload,
          signal,
          redirect: "manual",
        });
      let response = await send();
      if (response.status === 401) {
        const challenge = response.headers.get("www-authenticate") ?? "";
        cancelResponse(response);
        headers.Authorization = authorization(
          challenge,
          method,
          uri,
          this.options.username,
          this.options.password,
        );
        response = await send();
      }
      if (!response.ok) {
        cancelResponse(response);
        throw new HikvisionError(
          response.status === 401 ? "AUTH" : "HTTP",
          `Device request failed (HTTP ${response.status})`,
        );
      }
      const text = await readBounded(response);
      try {
        return parseDeviceJson(text);
      } catch {
        return text;
      }
    } catch (error) {
      if (error instanceof HikvisionError) throw error;
      if (
        signal.aborted ||
        (error instanceof Error && ["AbortError", "TimeoutError"].includes(error.name))
      ) {
        throw new HikvisionError("TIMEOUT", "Device request timed out");
      }
      throw new HikvisionError("NETWORK", "Device request failed");
    }
  }
}
