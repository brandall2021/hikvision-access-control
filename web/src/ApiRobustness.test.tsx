// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, request } from "./api";

afterEach(() => vi.unstubAllGlobals());

const response = (status: number, json: () => Promise<unknown>) =>
  ({ status, ok: status >= 200 && status < 300, json }) as Response;

describe("cliente HTTP defensivo", () => {
  it("lanza ApiError ante 500 con cuerpo vacío", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        status: 500,
        ok: false,
        json: async () => {
          throw new SyntaxError("x");
        },
      }),
    );
    await expect(request("/api/persons")).rejects.toMatchObject({
      status: 500,
      message: "Error de solicitud",
    });
  });

  it("lanza ApiError ante 500 cuando json devuelve null", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response(500, async () => null)));
    await expect(request("/api/persons")).rejects.toBeInstanceOf(ApiError);
    await expect(request("/api/persons")).rejects.toMatchObject({
      status: 500,
      message: "Error de solicitud",
    });
  });

  it("descarta respuestas correctas cuyo cuerpo no es un objeto", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response(200, async () => "texto sin forma")));
    await expect(request("/api/persons")).resolves.toEqual({});
  });

  it("lanza ApiError con el mensaje del cuerpo cuando la respuesta es JSON", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(response(400, async () => ({ error: "Credenciales inválidas" }))),
    );
    await expect(request("/api/auth/login")).rejects.toBeInstanceOf(ApiError);
    await expect(request("/api/auth/login")).rejects.toMatchObject({
      status: 400,
      message: "Credenciales inválidas",
    });
  });

  it("devuelve un objeto vacío en una respuesta correcta sin cuerpo JSON", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        status: 204,
        ok: true,
        json: async () => {
          throw new SyntaxError("x");
        },
      }),
    );
    await expect(request("/api/auth/logout")).resolves.toEqual({});
  });

  it("sigue devolviendo el JSON de las respuestas correctas", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response(200, async () => ({ persons: [] }))));
    await expect(request("/api/persons")).resolves.toEqual({ persons: [] });
  });
});
