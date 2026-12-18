// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { AuthProvider, useAuth } from "./auth";
import { App } from "./App";

const marker = "hikvision.logout-unconfirmed";
const oldUser = { id: "old", name: "Anterior", username: "old", role: "ADMIN", active: true };
const newUser = { id: "new", name: "Nueva", username: "new", role: "ADMIN", active: true };
const response = (data: unknown, status = 200) => ({ ok: status < 400, status, json: async () => data } as Response);

// Models an origin-wide, FIFO exclusive Web Locks manager.
function installLocks() {
  const queues = new Map<string, Promise<unknown>>();
  const request = vi.fn((name: string, _options: LockOptions, callback: LockGrantedCallback<unknown>) => {
    const next = (queues.get(name) ?? Promise.resolve()).then(() => callback({ name, mode: "exclusive" } as Lock));
    queues.set(name, next.catch(() => undefined));
    return next;
  });
  Object.defineProperty(navigator, "locks", { configurable: true, value: { request } });
}
beforeEach(() => {
  const values = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, String(value)); },
    removeItem: (key: string) => { values.delete(key); },
    clear: () => values.clear(),
  });
  installLocks();
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); delete (navigator as unknown as { locks?: unknown }).locks; });
function client() { return new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } }); }
function Harness() {
  const { user, login, logout } = useAuth();
  return <><p>{user?.name || "Sin sesión"}</p><button onClick={() => void logout()}>Salir</button><button onClick={() => void login("new", "password").catch(() => undefined)}>Ingresar</button></>;
}
function tab() {
  const queryClient = client();
  const view = render(<QueryClientProvider client={queryClient}><MemoryRouter><AuthProvider><Harness /></AuthProvider></MemoryRouter></QueryClientProvider>);
  return { ...view, queryClient, ui: within(view.container) };
}
function application(queryClient = client()) {
  const view = render(<QueryClientProvider client={queryClient}><MemoryRouter initialEntries={["/"]}><App /></MemoryRouter></QueryClientProvider>);
  return { ...view, queryClient };
}

describe("autenticación compartida entre pestañas", () => {
  it("serializa logout y login de dos proveedores y conserva la nueva cookie", async () => {
    let cookie = "old";
    let resolveLogout!: () => void;
    const waitLogout = new Promise<void>(resolve => { resolveLogout = resolve; });
    const calls: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      if (url === "/api/auth/me") return response({ user: cookie === "new" ? newUser : oldUser });
      if (url === "/api/auth/logout") { calls.push("logout start"); await waitLogout; cookie = ""; calls.push("logout end"); return response({ ok: true }); }
      if (url === "/api/auth/login") { calls.push("login"); cookie = "new"; return response({ user: newUser }); }
      throw new Error(`Unexpected ${url}`);
    }));
    const a = tab(); const b = tab();
    await a.ui.findByText("Anterior"); await b.ui.findByText("Anterior");
    fireEvent.click(a.ui.getByRole("button", { name: "Salir" }));
    await waitFor(() => expect(calls).toEqual(["logout start"]));
    fireEvent.click(b.ui.getByRole("button", { name: "Ingresar" }));
    await act(async () => { await Promise.resolve(); });
    expect(calls).toEqual(["logout start"]);
    await act(async () => { resolveLogout(); });
    expect(await b.ui.findByText("Nueva")).toBeInTheDocument();
    expect(calls).toEqual(["logout start", "logout end", "login"]);
    expect(cookie).toBe("new");
  });
  it("no borra el marcador de un logout iniciado durante un login anterior", async () => {
    let completeLogin!: () => void;
    let failLogout!: (error: Error) => void;
    const loginDelay = new Promise<void>(resolve => { completeLogin = resolve; });
    const logoutDelay = new Promise<Response>((_, reject) => { failLogout = reject; });
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      if (url === "/api/auth/me") return response({ user: oldUser });
      if (url === "/api/auth/login") { await loginDelay; return response({ user: newUser }); }
      if (url === "/api/auth/logout") return logoutDelay;
      throw new Error(`Unexpected ${url}`);
    }));
    const a = tab(); const b = tab();
    await a.ui.findByText("Anterior"); await b.ui.findByText("Anterior");
    fireEvent.click(a.ui.getByRole("button", { name: "Ingresar" }));
    await act(async () => { await Promise.resolve(); });
    fireEvent.click(b.ui.getByRole("button", { name: "Salir" }));
    await act(async () => { completeLogin(); });
    await act(async () => { failLogout(new Error("Offline")); });
    await waitFor(() => expect(window.localStorage.getItem(marker)).toBeTruthy());
    expect(a.ui.queryByText("Nueva")).not.toBeInTheDocument();
  });
  it("no borra el marcador de otro logout que está esperando el bloqueo", async () => {
    let completeFirst!: () => void;
    const first = new Promise<void>(resolve => { completeFirst = resolve; });
    let count = 0;
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      if (url === "/api/auth/me") return response({ user: oldUser });
      if (url === "/api/auth/logout") {
        count++;
        if (count === 1) { await first; return response({ ok: true }); }
        throw new Error("Offline");
      }
      throw new Error(`Unexpected ${url}`);
    }));
    const a = tab(); const b = tab();
    await a.ui.findByText("Anterior"); await b.ui.findByText("Anterior");
    fireEvent.click(a.ui.getByRole("button", { name: "Salir" }));
    await waitFor(() => expect(count).toBe(1));
    fireEvent.click(b.ui.getByRole("button", { name: "Salir" }));
    await act(async () => { completeFirst(); });
    await waitFor(() => expect(count).toBe(2));
    expect(window.localStorage.getItem(marker)).toBeTruthy();
  });
  it("no pierde un logout intercalado entre la lectura y limpieza del marcador", async () => {
    let logoutCalls = 0;
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      if (url === "/api/auth/me") return response({ user: oldUser });
      if (url === "/api/auth/login") return response({ user: newUser });
      if (url === "/api/auth/logout") { logoutCalls++; throw new Error("Offline"); }
      throw new Error(`Unexpected ${url}`);
    }));
    const a = tab(); const b = tab();
    await a.ui.findByText("Anterior"); await b.ui.findByText("Anterior");
    const remove = window.localStorage.removeItem.bind(window.localStorage);
    let interleaved = false;
    vi.spyOn(window.localStorage, "removeItem").mockImplementation(key => {
      if (!interleaved && key === marker) {
        interleaved = true;
        fireEvent.click(b.ui.getByRole("button", { name: "Salir" }));
      }
      remove(key);
    });
    fireEvent.click(a.ui.getByRole("button", { name: "Ingresar" }));
    await waitFor(() => expect(logoutCalls).toBe(1));
    expect(window.localStorage.getItem(marker)).toBeTruthy();
    vi.restoreAllMocks();
  });
  it("propaga el logout a otra instancia y conserva el cierre después del éxito", async () => {
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      if (url === "/api/auth/me") return response({ user: oldUser });
      if (url === "/api/auth/logout") return response({ ok: true });
      throw new Error(`Unexpected ${url}`);
    }));
    const a = tab(); const b = tab();
    await a.ui.findByText("Anterior"); await b.ui.findByText("Anterior");
    fireEvent.click(a.ui.getByRole("button", { name: "Salir" }));
    expect(await b.ui.findByText("Sin sesión")).toBeInTheDocument();
    await waitFor(() => expect(window.localStorage.getItem(marker)).toBeNull());
    await act(async () => { await b.queryClient.invalidateQueries({ queryKey: ["me"] }); });
    expect(b.ui.getByText("Sin sesión")).toBeInTheDocument();
  });
  it("procesa el evento de otra pestaña aunque el marcador ya haya sido retirado", async () => {
    vi.stubGlobal("fetch", vi.fn(async (url: string) => url === "/api/auth/me" ? response({ user: oldUser }) : response({ ok: true })));
    const a = tab();
    await a.ui.findByText("Anterior");
    await act(async () => {
      window.dispatchEvent(new StorageEvent("storage", { key: marker, oldValue: null, newValue: "logout-started" }));
      window.dispatchEvent(new StorageEvent("storage", { key: marker, oldValue: "logout-started", newValue: null }));
    });
    expect(await a.ui.findByText("Sin sesión")).toBeInTheDocument();
  });
  it("no restaura datos cacheados mientras existe el marcador aunque el evento no haya llegado", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => response({ user: oldUser })));
    const a = tab();
    await a.ui.findByText("Anterior");
    window.localStorage.setItem(marker, "external-logout");
    await act(async () => { a.queryClient.setQueryData(["me"], { user: newUser }); });
    expect(await a.ui.findByText("Sin sesión")).toBeInTheDocument();
  });
  it("conserva el bloqueo tras logout fallido, refetch y recarga; login explícito lo limpia", async () => {
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      if (url === "/api/auth/me") return response({ user: oldUser });
      if (url === "/api/auth/logout") throw new Error("Offline");
      if (url === "/api/auth/login") return response({ user: newUser });
      if (url === "/api/devices") return response({ devices: [] });
      if (url === "/api/events/summary") return response({ total: 0 });
      throw new Error(`Unexpected ${url}`);
    }));
    const first = application();
    await screen.findByRole("heading", { name: "Resumen" });
    fireEvent.click(screen.getByRole("button", { name: "Cerrar sesión" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/no se confirmó.*sesión.*puede seguir activa/i);
    expect(window.localStorage.getItem(marker)).toBeTruthy();
    await act(async () => { await first.queryClient.invalidateQueries({ queryKey: ["me"] }); window.dispatchEvent(new Event("focus")); window.dispatchEvent(new Event("online")); });
    expect(screen.getByRole("heading", { name: "Iniciar sesión" })).toBeInTheDocument();
    first.unmount();
    application();
    expect(await screen.findByRole("heading", { name: "Iniciar sesión" })).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent(/no se confirmó.*sesión.*puede seguir activa/i);
    fireEvent.change(screen.getByLabelText("Usuario"), { target: { value: "new" } });
    fireEvent.change(screen.getByLabelText("Contraseña"), { target: { value: "password" } });
    fireEvent.click(screen.getByRole("button", { name: "Entrar" }));
    expect(await screen.findByRole("heading", { name: "Resumen" })).toBeInTheDocument();
    expect(window.localStorage.getItem(marker)).toBeNull();
  });
  it("impide iniciar sesión sin Web Locks e informa cómo proceder", async () => {
    delete (navigator as unknown as { locks?: unknown }).locks;
    const fetchMock = vi.fn(async (url: string) => url === "/api/auth/me" ? response({ error: "Unauthorized" }, 401) : response({ user: newUser }));
    vi.stubGlobal("fetch", fetchMock);
    application();
    await screen.findByRole("heading", { name: "Iniciar sesión" });
    expect(await screen.findByText(/bloqueos.*navegador|navegador.*bloqueos/i)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Usuario"), { target: { value: "new" } });
    fireEvent.change(screen.getByLabelText("Contraseña"), { target: { value: "password" } });
    fireEvent.click(screen.getByRole("button", { name: "Entrar" }));
    await act(async () => { await Promise.resolve(); });
    expect(fetchMock.mock.calls.some(([url]) => url === "/api/auth/login")).toBe(false);
    expect(screen.queryByRole("heading", { name: "Resumen" })).not.toBeInTheDocument();
  });
  it("no envía credenciales si el bloqueo es rechazado y explica el problema", async () => {
    Object.defineProperty(navigator, "locks", { configurable: true, value: { request: () => Promise.reject(new Error("SecurityError")) } });
    const fetchMock = vi.fn(async (url: string) => url === "/api/auth/me" ? response({ error: "Unauthorized" }, 401) : response({ user: newUser }));
    vi.stubGlobal("fetch", fetchMock);
    application();
    await screen.findByRole("heading", { name: "Iniciar sesión" });
    fireEvent.change(screen.getByLabelText("Usuario"), { target: { value: "new" } });
    fireEvent.change(screen.getByLabelText("Contraseña"), { target: { value: "password" } });
    fireEvent.click(screen.getByRole("button", { name: "Entrar" }));
    expect(await screen.findByText(/bloqueos.*navegador|navegador.*bloqueos/i)).toBeInTheDocument();
    expect(fetchMock.mock.calls.some(([url]) => url === "/api/auth/login")).toBe(false);
  });
  it("bloquea la interfaz y avisa si no puede guardar el marcador de salida", async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url === "/api/auth/me") return response({ user: oldUser });
      if (url === "/api/devices") return response({ devices: [] });
      if (url === "/api/events/summary") return response({ total: 0 });
      throw new Error(`Unexpected ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);
    application();
    await screen.findByRole("heading", { name: "Resumen" });
    vi.spyOn(window.localStorage, "setItem").mockImplementation(() => { throw new Error("blocked"); });
    fireEvent.click(screen.getByRole("button", { name: "Cerrar sesión" }));
    expect(await screen.findByRole("heading", { name: "Iniciar sesión" })).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent(/almacenamiento.*navegador/i);
    expect(screen.getByRole("alert")).toHaveTextContent(/sesión anterior puede seguir activa/i);
    expect(screen.getByRole("button", { name: "Entrar" })).toBeDisabled();
    expect(fetchMock.mock.calls.some(([url]) => url === "/api/auth/logout")).toBe(false);
    vi.restoreAllMocks();
  });
});
