import { afterEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { HikvisionClient, HikvisionError } from "../integrations/hikvision/client.js";
import { getDeviceInfo } from "../integrations/hikvision/hikvisionApi.js";
import { OverflowJsonNumber } from "../integrations/hikvision/jsonNumbers.js";

const config = {
  host: "192.0.2.10",
  port: 8080,
  username: "admin",
  password: "local-secret",
  protocol: "http" as const,
};
const md5 = (value: string) => createHash("md5").update(value).digest("hex");

afterEach(() => vi.unstubAllGlobals());

describe("Hikvision client", () => {
  it("preserves overflow number tokens without changing numeric-looking strings", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            '{"text":"quote \\"1e400\\" and slash \\\\","values":[1e400,-2E+400,1e3],"source":"1e400"}',
          ),
      ),
    );
    const result = (await new HikvisionClient(config).get("/ISAPI/x")) as any;
    expect(result.text).toBe('quote "1e400" and slash \\');
    expect(result.source).toBe("1e400");
    expect(result.values[0]).toBeInstanceOf(OverflowJsonNumber);
    expect(result.values[0].source).toBe("1e400");
    expect(result.values[1].source).toBe("-2E+400");
    expect(result.values[2]).toBe(1000);
  });

  it("performs a valid Digest handshake for the requested URI without sending a password", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response("", {
          status: 401,
          headers: {
            "www-authenticate": 'Digest realm="local", nonce="abc", qop="auth", algorithm=MD5',
          },
        }),
      )
      .mockResolvedValueOnce(
        new Response('{"DeviceInfo":{"model":"K1","deviceName":"Door"}}', { status: 200 }),
      );
    vi.stubGlobal("fetch", fetchMock);
    const client = new HikvisionClient(config);
    expect(await getDeviceInfo(client)).toEqual({ model: "K1", deviceName: "Door" });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[0][0]).toBe("http://192.0.2.10:8080/ISAPI/System/deviceInfo");
    expect(fetchMock.mock.calls[0][1].headers.Authorization).toBeUndefined();
    const auth: string = fetchMock.mock.calls[1][1].headers.Authorization;
    expect(auth).not.toContain(config.password);
    const field = (name: string) => auth.match(new RegExp(`${name}="([^"]+)"`))?.[1];
    const cnonce = field("cnonce");
    const ha1 = md5("admin:local:local-secret");
    const ha2 = md5("GET:/ISAPI/System/deviceInfo");
    expect(field("response")).toBe(md5(`${ha1}:abc:00000001:${cnonce}:auth:${ha2}`));
  });

  it("supports all methods, preserves body and returns XML as text", async () => {
    const fetchMock = vi
      .fn()
      .mockImplementation(
        async () =>
          new Response("<DeviceInfo><model>K1</model><deviceName>Gate</deviceName></DeviceInfo>"),
      );
    vi.stubGlobal("fetch", fetchMock);
    const client = new HikvisionClient(config);
    expect(await getDeviceInfo(client)).toEqual({ model: "K1", deviceName: "Gate" });
    await client.post("/ISAPI/x", { a: 1 });
    await client.put("/ISAPI/x", "<x/>");
    await client.delete("/ISAPI/x");
    expect(fetchMock.mock.calls.map((c) => c[1].method)).toEqual(["GET", "POST", "PUT", "DELETE"]);
    expect(fetchMock.mock.calls[1][1].body).toBe('{"a":1}');
    expect(fetchMock.mock.calls[2][1].body).toBe("<x/>");
  });

  it("surfaces timeout and HTTP failures as safe typed errors", async () => {
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(Object.assign(new Error("local-secret"), { name: "TimeoutError" }))
      .mockResolvedValueOnce(new Response("local-secret", { status: 500 }));
    vi.stubGlobal("fetch", fetchMock);
    const client = new HikvisionClient(config);
    await expect(client.get("/ISAPI/x")).rejects.toMatchObject({
      name: "HikvisionError",
      code: "TIMEOUT",
    });
    await expect(client.get("/ISAPI/x")).rejects.toMatchObject({
      name: "HikvisionError",
      code: "HTTP",
      message: "Device request failed (HTTP 500)",
    });
  });

  it("rejects unsupported authentication and redirects instead of following them", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response("", {
          status: 401,
          headers: { "www-authenticate": 'Digest realm="local", nonce="n", qop="auth-int"' },
        }),
      )
      .mockResolvedValueOnce(
        new Response("", { status: 302, headers: { location: "http://example.invalid/" } }),
      );
    vi.stubGlobal("fetch", fetchMock);
    const client = new HikvisionClient(config);
    await expect(client.get("/ISAPI/x")).rejects.toMatchObject({ code: "AUTH" });
    await expect(client.get("/ISAPI/x")).rejects.toMatchObject({ code: "HTTP" });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1][1].redirect).toBe("manual");
  });

  it("bounds the whole request with an abort signal", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        (_url: string, options: RequestInit) =>
          new Promise((_resolve, reject) => {
            options.signal!.addEventListener("abort", () => reject(options.signal!.reason));
          }),
      ),
    );
    const client = new HikvisionClient({ ...config, timeoutMs: 10 });
    await expect(client.get("/ISAPI/x")).rejects.toMatchObject({ code: "TIMEOUT" });
  });

  it("rejects paths that escape the ISAPI tree", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const client = new HikvisionClient(config);
    await expect(client.get("/ISAPI/../other")).rejects.toBeInstanceOf(HikvisionError);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects malformed device information", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("<unexpected/>")),
    );
    await expect(getDeviceInfo(new HikvisionClient(config))).rejects.toMatchObject({
      code: "RESPONSE",
    });
  });

  it("rejects an oversized streamed response and cancels its unread body", async () => {
    const cancel = vi.fn();
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array(1024 * 1024 + 1));
        controller.enqueue(new Uint8Array(1));
        controller.close();
      },
      cancel,
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(stream)),
    );
    await expect(new HikvisionClient(config).get("/ISAPI/x")).rejects.toMatchObject({
      code: "RESPONSE",
    });
    expect(cancel).toHaveBeenCalledOnce();
  });

  it("accepts exactly 1 MiB and rejects excess bytes across multiple chunks", async () => {
    const makeResponse = (extra: boolean) =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new Uint8Array(1024 * 512).fill(65));
            controller.enqueue(new Uint8Array(1024 * 512).fill(65));
            if (extra) controller.enqueue(new Uint8Array([65]));
            controller.close();
          },
        }),
        { headers: { "content-length": "1" } },
      );
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValueOnce(makeResponse(false)).mockResolvedValueOnce(makeResponse(true)),
    );
    const client = new HikvisionClient(config);
    expect(((await client.get("/ISAPI/x")) as string).length).toBe(1024 * 1024);
    await expect(client.get("/ISAPI/x")).rejects.toMatchObject({ code: "RESPONSE" });
  });

  it("cancels response bodies on HTTP errors and unsupported Digest challenges", async () => {
    const cancellations = [vi.fn(), vi.fn()];
    const response = (status: number, cancel: () => void) =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new Uint8Array([1]));
          },
          cancel,
        }),
        { status },
      );
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(response(500, cancellations[0]))
        .mockResolvedValueOnce(response(401, cancellations[1])),
    );
    const client = new HikvisionClient(config);
    await expect(client.get("/ISAPI/x")).rejects.toMatchObject({ code: "HTTP" });
    await expect(client.get("/ISAPI/x")).rejects.toMatchObject({ code: "AUTH" });
    expect(cancellations[0]).toHaveBeenCalledOnce();
    expect(cancellations[1]).toHaveBeenCalledOnce();
  });
});
