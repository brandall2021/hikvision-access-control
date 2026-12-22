// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { AuthProvider, useAuth } from "./auth";
import { App } from "./App";
import { write } from "./api";

const marker = "hikvision.logout-unconfirmed";
const intent = "hikvision.logout-attempt";
const outcome = "hikvision.logout-outcome";
const localEvent = "hikvision:logout-state";
const oldUser = { id: "old", name: "Anterior", username: "old", role: "ADMIN", active: true };
const newUser = { id: "new", name: "Nueva", username: "new", role: "ADMIN", active: true };
const response = (data: unknown, status = 200) =>
  ({ ok: status < 400, status, json: async () => data }) as Response;

// Models an origin-wide, FIFO exclusive Web Locks manager.
function installLocks() {
  const queues = new Map<string, Promise<unknown>>();
  const request = vi.fn(
    (name: string, _options: LockOptions, callback: LockGrantedCallback<unknown>) => {
      const next = (queues.get(name) ?? Promise.resolve()).then(() =>
        callback({ name, mode: "exclusive" } as Lock),
      );
      queues.set(
        name,
        next.catch(() => undefined),
      );
      return next;
    },
  );
  Object.defineProperty(navigator, "locks", { configurable: true, value: { request } });
}
beforeEach(() => {
  const values = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, String(value));
    },
    removeItem: (key: string) => {
      values.delete(key);
    },
    clear: () => values.clear(),
  });
  installLocks();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  delete (navigator as unknown as { locks?: unknown }).locks;
});
function client() {
  return new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
}
function Harness() {
  const { user, login, logout } = useAuth();
  return (
    <>
      <p>{user?.name || "Sin sesión"}</p>
      <button onClick={() => void logout()}>Salir</button>
      <button onClick={() => void login("new", "password").catch(() => undefined)}>Ingresar</button>
    </>
  );
}
function tab() {
  const queryClient = client();
  const view = render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <AuthProvider>
          <Harness />
        </AuthProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { ...view, queryClient, ui: within(view.container) };
}
function application(queryClient = client()) {
  const view = render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={["/"]}>
        <App />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { ...view, queryClient };
}

async function sharedTabs() {
  let cookie: typeof oldUser | null = oldUser;
  vi.stubGlobal("fetch", async (url: string) => {
    if (url === "/api/auth/me")
      return cookie ? response({ user: cookie }) : response({ error: "Unauthorized" }, 401);
    if (url === "/api/auth/login") {
      cookie = newUser;
      return response({ user: cookie });
    }
    if (url === "/api/auth/logout") {
      cookie = null;
      return response({ ok: true });
    }
    throw new Error(`Unexpected ${url}`);
  });
  const a = tab();
  const b = tab();
  await a.ui.findByText("Anterior");
  await b.ui.findByText("Anterior");
  return { a, b };
}

async function delayLogoutEvents(
  b: ReturnType<typeof tab>,
  afterConfirmationIn?: ReturnType<typeof tab>,
) {
  let attempt: string | null = null;
  // The providers share a jsdom window. B's document-local notifications must
  // never reach the other tabs ahead of their queued storage events.
  const localOnly = (event: Event) => event.stopImmediatePropagation();
  function startLogout() {
    window.addEventListener(localEvent, localOnly, true);
    b.ui.getByText("Salir").click();
    attempt = window.localStorage.getItem(marker);
  }
  try {
    // Keep both clicks in one act; a nested flush can trigger a /me refetch
    // whose 401 signs everyone out independently of the storage events.
    await act(async () => {
      if (!afterConfirmationIn) return startLogout();
      // The last step of confirm() publishes its decision synchronously. Pause
      // A here, after its listeners ran but before login records the ID. B can
      // write its intent now; its HTTP request must wait for A's lock.
      window.addEventListener(localEvent, startLogout, { once: true });
      afterConfirmationIn.ui.getByText("Ingresar").click();
    });
  } finally {
    window.removeEventListener(localEvent, startLogout);
    window.removeEventListener(localEvent, localOnly, true);
  }
  expect(attempt).toBeTruthy();
  expect(window.localStorage.getItem(intent)).toBe(attempt);
  expect(window.localStorage.getItem(outcome)).toBe(`ok:${attempt}`);
  expect(window.localStorage.getItem(marker)).toBeNull();
  return () =>
    act(async () => {
      window.dispatchEvent(new StorageEvent("storage", { key: marker, oldValue: attempt }));
      window.dispatchEvent(
        new StorageEvent("storage", { key: outcome, newValue: `ok:${attempt}` }),
      );
      window.dispatchEvent(new StorageEvent("storage", { key: marker, newValue: attempt }));
      window.dispatchEvent(new StorageEvent("storage", { key: intent, newValue: attempt }));
    });
}

describe("autenticación compartida entre pestañas", () => {
  it("borra la sesión y los datos si otra pestaña sale justo después de confirmar el login", async () => {
    const { a, b } = await sharedTabs();
    const c = tab();
    await c.ui.findByText("Anterior");
    for (const view of [a, b, c]) view.queryClient.setQueryData(["persons"], ["privado"]);
    const deliverInReverse = await delayLogoutEvents(b, a);
    await deliverInReverse();
    for (const view of [a, b, c]) {
      expect.soft(view.queryClient.getQueryData(["persons"])).toBeUndefined();
      expect.soft(view.queryClient.getQueryData(["me"])).toEqual({ user: null });
      expect.soft(view.ui.queryByText("Sin sesión")).toBeInTheDocument();
    }
  });
  it("conserva la sesión y los datos si los eventos de un logout ya completado llegan tras el nuevo login", async () => {
    const { a, b } = await sharedTabs();
    a.queryClient.setQueryData(["persons"], ["anterior"]);
    const deliverInReverse = await delayLogoutEvents(b);
    fireEvent.click(a.ui.getByText("Ingresar"));
    await a.ui.findByText("Nueva");
    expect(a.queryClient.getQueryData(["persons"])).toBeUndefined();
    a.queryClient.setQueryData(["persons"], ["privado"]);
    await deliverInReverse();
    expect(a.queryClient.getQueryData(["persons"])).toEqual(["privado"]);
    expect(a.queryClient.getQueryData(["me"])).toEqual({ user: newUser });
    expect(a.ui.getByText("Nueva")).toBeInTheDocument();
  });
  it("bloquea /me al recargar con un logout aún en cola", async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const calls: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      calls.push(url);
      if (url === "/api/auth/login") await held;
      return response({ user: oldUser });
    });
    const a = tab();
    const b = tab();
    await a.ui.findByText("Anterior");
    await b.ui.findByText("Anterior");
    fireEvent.click(a.ui.getByText("Ingresar"));
    await waitFor(() => expect(calls).toContain("/api/auth/login"));
    fireEvent.click(b.ui.getByText("Salir"));
    b.unmount();
    calls.length = 0;
    const fresh = application();
    expect(window.localStorage.getItem(marker)).toBeTruthy();
    expect(within(fresh.container).getByRole("alert")).toHaveTextContent(
      /no se confirmó.*puede seguir activa/i,
    );
    expect(calls).toEqual([]);
    await act(async () => {
      release();
    });
  });
  it("exige reintentar el login en cola en otra pestaña si falla el logout", async () => {
    let fail!: () => void;
    const held = new Promise<void>((resolve) => {
      fail = resolve;
    });
    const calls: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      if (url === "/api/auth/me") return response({ user: oldUser });
      calls.push(url);
      if (url === "/api/auth/logout") {
        await held;
        throw new Error("Offline");
      }
      return response({ user: newUser, devices: [], total: 0 });
    });
    const a = tab();
    await a.ui.findByText("Anterior");
    fireEvent.click(a.ui.getByText("Salir"));
    await waitFor(() => expect(calls).toEqual(["/api/auth/logout"]));
    application();
    fireEvent.change(screen.getByLabelText("Usuario"), { target: { value: "new" } });
    fireEvent.change(screen.getByLabelText("Contraseña"), { target: { value: "password" } });
    const submit = screen.getByRole("button", { name: "Entrar" });
    fireEvent.click(submit);
    await act(async () => {
      fail();
    });
    expect(calls).toEqual(["/api/auth/logout"]);
    expect(window.localStorage.getItem(marker)).toBeTruthy();
    expect(screen.getByRole("alert")).toHaveTextContent(/no se confirmó.*vuelva a pulsar/i);
    fireEvent.click(submit);
    expect(await screen.findByRole("heading", { name: "Resumen" })).toBeInTheDocument();
    expect(window.localStorage.getItem(marker)).toBeNull();
  });
  it("ignora eventos de logout fuera de orden después del nuevo login", async () => {
    let cookieUser = oldUser;
    vi.stubGlobal("fetch", async (url: string) => {
      if (url === "/api/auth/logout") throw new Error("Offline");
      if (url === "/api/auth/login") cookieUser = newUser;
      return response({ user: cookieUser });
    });
    const a = tab();
    const b = tab();
    await a.ui.findByText("Anterior");
    await b.ui.findByText("Anterior");
    await act(async () => {
      fireEvent.click(a.ui.getByText("Salir"));
    });
    const attempt = window.localStorage.getItem(marker);
    expect(attempt).toBeTruthy();
    fireEvent.click(b.ui.getByText("Ingresar"));
    await b.ui.findByText("Nueva");
    expect(window.localStorage.getItem(marker)).toBeNull();
    b.queryClient.setQueryData(["persons"], ["privado"]);
    await act(async () => {
      window.dispatchEvent(new StorageEvent("storage", { key: marker, oldValue: attempt }));
      window.dispatchEvent(new StorageEvent("storage", { key: marker, newValue: attempt }));
    });
    expect(b.queryClient.getQueryData(["persons"])).toEqual(["privado"]);
    expect(b.ui.getByText("Nueva")).toBeInTheDocument();
  });
  it("no envía credenciales con almacenamiento de solo lectura", async () => {
    const calls: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      calls.push(url);
      return response({}, 401);
    });
    application();
    await screen.findByLabelText("Usuario");
    vi.spyOn(window.localStorage, "setItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    fireEvent.change(screen.getByLabelText("Usuario"), { target: { value: "new" } });
    fireEvent.change(screen.getByLabelText("Contraseña"), { target: { value: "password" } });
    await act(async () => {
      fireEvent.click(screen.getByText("Entrar"));
    });
    expect(calls).not.toContain("/api/auth/login");
    expect(screen.getByRole("alert")).toHaveTextContent(/almacenamiento/i);
  });
  it("no restaura /me si el almacenamiento ya es de solo lectura al arrancar", async () => {
    const fetchMock = vi.fn(async () => response({ user: oldUser }));
    vi.stubGlobal("fetch", fetchMock);
    vi.spyOn(window.localStorage, "setItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    application();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent(/almacenamiento/i);
  });
  it("no deja un marcador antiguo si se intercalan dos escrituras de logout", async () => {
    vi.stubGlobal("fetch", async (url: string) =>
      response(url === "/api/auth/me" ? { user: oldUser } : { ok: true }),
    );
    const a = tab();
    const b = tab();
    await a.ui.findByText("Anterior");
    await b.ui.findByText("Anterior");
    const write = window.localStorage.setItem.bind(window.localStorage);
    let interleaved = false;
    vi.spyOn(window.localStorage, "setItem").mockImplementation((key, value) => {
      if (key === marker && !interleaved) {
        interleaved = true;
        fireEvent.click(b.ui.getByText("Salir"));
      }
      write(key, value);
    });
    await act(async () => {
      fireEvent.click(a.ui.getByText("Salir"));
    });
    expect(interleaved).toBe(true);
    expect(window.localStorage.getItem(marker)).toBeNull();
    expect(b.ui.getByText("Sin sesión")).toBeInTheDocument();
  });
  it("serializa logout y login de dos proveedores y conserva la nueva cookie", async () => {
    let cookie = "old";
    let resolveLogout!: () => void;
    const waitLogout = new Promise<void>((resolve) => {
      resolveLogout = resolve;
    });
    const calls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (url === "/api/auth/me") return response({ user: cookie === "new" ? newUser : oldUser });
        if (url === "/api/auth/logout") {
          calls.push("logout start");
          await waitLogout;
          cookie = "";
          calls.push("logout end");
          return response({ ok: true });
        }
        if (url === "/api/auth/login") {
          calls.push("login");
          cookie = "new";
          return response({ user: newUser });
        }
        throw new Error(`Unexpected ${url}`);
      }),
    );
    const a = tab();
    const b = tab();
    await a.ui.findByText("Anterior");
    await b.ui.findByText("Anterior");
    fireEvent.click(a.ui.getByRole("button", { name: "Salir" }));
    await waitFor(() => expect(calls).toEqual(["logout start"]));
    fireEvent.click(b.ui.getByRole("button", { name: "Ingresar" }));
    await act(async () => {
      await Promise.resolve();
    });
    expect(calls).toEqual(["logout start"]);
    await act(async () => {
      resolveLogout();
    });
    expect(await b.ui.findByText("Nueva")).toBeInTheDocument();
    expect(calls).toEqual(["logout start", "logout end", "login"]);
    expect(cookie).toBe("new");
  });
  it("no borra el marcador de un logout iniciado durante un login anterior", async () => {
    let completeLogin!: () => void;
    let failLogout!: (error: Error) => void;
    const loginDelay = new Promise<void>((resolve) => {
      completeLogin = resolve;
    });
    const logoutDelay = new Promise<Response>((_, reject) => {
      failLogout = reject;
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (url === "/api/auth/me") return response({ user: oldUser });
        if (url === "/api/auth/login") {
          await loginDelay;
          return response({ user: newUser });
        }
        if (url === "/api/auth/logout") return logoutDelay;
        throw new Error(`Unexpected ${url}`);
      }),
    );
    const a = tab();
    const b = tab();
    await a.ui.findByText("Anterior");
    await b.ui.findByText("Anterior");
    fireEvent.click(a.ui.getByRole("button", { name: "Ingresar" }));
    await act(async () => {
      await Promise.resolve();
    });
    fireEvent.click(b.ui.getByRole("button", { name: "Salir" }));
    await act(async () => {
      completeLogin();
    });
    await act(async () => {
      failLogout(new Error("Offline"));
    });
    await waitFor(() => expect(window.localStorage.getItem(marker)).toBeTruthy());
    expect(a.ui.queryByText("Nueva")).not.toBeInTheDocument();
  });
  it("no borra el marcador de otro logout que está esperando el bloqueo", async () => {
    let completeFirst!: () => void;
    const first = new Promise<void>((resolve) => {
      completeFirst = resolve;
    });
    let count = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (url === "/api/auth/me") return response({ user: oldUser });
        if (url === "/api/auth/logout") {
          count++;
          if (count === 1) {
            await first;
            return response({ ok: true });
          }
          throw new Error("Offline");
        }
        throw new Error(`Unexpected ${url}`);
      }),
    );
    const a = tab();
    const b = tab();
    await a.ui.findByText("Anterior");
    await b.ui.findByText("Anterior");
    fireEvent.click(a.ui.getByRole("button", { name: "Salir" }));
    await waitFor(() => expect(count).toBe(1));
    fireEvent.click(b.ui.getByRole("button", { name: "Salir" }));
    await act(async () => {
      completeFirst();
    });
    await waitFor(() => expect(count).toBe(2));
    expect(window.localStorage.getItem(marker)).toBeTruthy();
  });
  it("no pierde un logout intercalado entre la lectura y limpieza del marcador", async () => {
    let logoutCalls = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (url === "/api/auth/me") return response({ user: oldUser });
        if (url === "/api/auth/login") return response({ user: newUser });
        if (url === "/api/auth/logout") {
          logoutCalls++;
          throw new Error("Offline");
        }
        throw new Error(`Unexpected ${url}`);
      }),
    );
    const a = tab();
    const b = tab();
    await a.ui.findByText("Anterior");
    await b.ui.findByText("Anterior");
    const remove = window.localStorage.removeItem.bind(window.localStorage);
    let interleaved = false;
    vi.spyOn(window.localStorage, "removeItem").mockImplementation((key) => {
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
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (url === "/api/auth/me") return response({ user: oldUser });
        if (url === "/api/auth/logout") return response({ ok: true });
        throw new Error(`Unexpected ${url}`);
      }),
    );
    const a = tab();
    const b = tab();
    await a.ui.findByText("Anterior");
    await b.ui.findByText("Anterior");
    fireEvent.click(a.ui.getByRole("button", { name: "Salir" }));
    expect(await b.ui.findByText("Sin sesión")).toBeInTheDocument();
    await waitFor(() => expect(window.localStorage.getItem(marker)).toBeNull());
    await act(async () => {
      await b.queryClient.invalidateQueries({ queryKey: ["me"] });
    });
    expect(b.ui.getByText("Sin sesión")).toBeInTheDocument();
  });
  it("procesa el evento de otra pestaña aunque el marcador ya haya sido retirado", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) =>
        url === "/api/auth/me" ? response({ user: oldUser }) : response({ ok: true }),
      ),
    );
    const a = tab();
    await a.ui.findByText("Anterior");
    await act(async () => {
      window.dispatchEvent(
        new StorageEvent("storage", { key: marker, oldValue: null, newValue: "logout-started" }),
      );
      window.dispatchEvent(
        new StorageEvent("storage", { key: marker, oldValue: "logout-started", newValue: null }),
      );
    });
    expect(await a.ui.findByText("Sin sesión")).toBeInTheDocument();
  });
  it("no restaura datos cacheados mientras existe el marcador aunque el evento no haya llegado", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => response({ user: oldUser })),
    );
    const a = tab();
    await a.ui.findByText("Anterior");
    window.localStorage.setItem(marker, "external-logout");
    await act(async () => {
      a.queryClient.setQueryData(["me"], { user: newUser });
    });
    expect(await a.ui.findByText("Sin sesión")).toBeInTheDocument();
  });
  it("conserva el bloqueo tras logout fallido, refetch y recarga; login explícito lo limpia", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (url === "/api/auth/me") return response({ user: oldUser });
        if (url === "/api/auth/logout") throw new Error("Offline");
        if (url === "/api/auth/login") return response({ user: newUser });
        if (url === "/api/devices") return response({ devices: [] });
        if (url === "/api/events/summary") return response({ total: 0 });
        throw new Error(`Unexpected ${url}`);
      }),
    );
    const first = application();
    await screen.findByRole("heading", { name: "Resumen" });
    fireEvent.click(screen.getByRole("button", { name: "Cerrar sesión" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      /no se confirmó.*sesión.*puede seguir activa/i,
    );
    expect(window.localStorage.getItem(marker)).toBeTruthy();
    await act(async () => {
      await first.queryClient.invalidateQueries({ queryKey: ["me"] });
      window.dispatchEvent(new Event("focus"));
      window.dispatchEvent(new Event("online"));
    });
    expect(screen.getByRole("heading", { name: "Iniciar sesión" })).toBeInTheDocument();
    first.unmount();
    application();
    expect(await screen.findByRole("heading", { name: "Iniciar sesión" })).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent(
      /no se confirmó.*sesión.*puede seguir activa/i,
    );
    fireEvent.change(screen.getByLabelText("Usuario"), { target: { value: "new" } });
    fireEvent.change(screen.getByLabelText("Contraseña"), { target: { value: "password" } });
    fireEvent.click(screen.getByRole("button", { name: "Entrar" }));
    expect(await screen.findByRole("heading", { name: "Resumen" })).toBeInTheDocument();
    expect(window.localStorage.getItem(marker)).toBeNull();
  });
  it("muestra aviso y no envía credenciales sin Web Locks, permitiendo solo carga de sesión", async () => {
    delete (navigator as unknown as { locks?: unknown }).locks;
    const fetchMock = vi.fn(async (url: string) =>
      url === "/api/auth/me"
        ? response({ error: "Unauthorized" }, 401)
        : response({ user: newUser }),
    );
    vi.stubGlobal("fetch", fetchMock);
    application();
    await screen.findByRole("heading", { name: "Iniciar sesión" });
    expect(await screen.findByText(/bloqueos.*navegador|navegador.*bloqueos/i)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Usuario"), { target: { value: "new" } });
    fireEvent.change(screen.getByLabelText("Contraseña"), { target: { value: "password" } });
    fireEvent.click(screen.getByRole("button", { name: "Entrar" }));
    await act(async () => {
      await Promise.resolve();
    });
    expect(fetchMock.mock.calls.some(([url]) => url === "/api/auth/login")).toBe(false);
    expect(screen.queryByRole("heading", { name: "Resumen" })).not.toBeInTheDocument();
  });
  it("carga la sesión en modo degradado sin Web Locks y cierra solo localmente sin enviar logout", async () => {
    delete (navigator as unknown as { locks?: unknown }).locks;
    const fetchMock = vi.fn(async (url: string) =>
      url === "/api/auth/me" ? response({ user: oldUser }) : response({ ok: true }),
    );
    vi.stubGlobal("fetch", fetchMock);
    application();
    expect(await screen.findByRole("heading", { name: "Resumen" })).toBeInTheDocument();
    expect(screen.getByText(/bloqueos.*navegador|navegador.*bloqueos/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Cerrar sesión" }));
    expect(await screen.findByRole("heading", { name: "Iniciar sesión" })).toBeInTheDocument();
    expect(screen.getByText(/no se confirmó.*puede seguir activa/i)).toBeInTheDocument();
    expect(fetchMock.mock.calls.some(([url]) => url === "/api/auth/logout")).toBe(false);
  });
  it("impide modificar personas sin Web Locks aun con sesión ADMIN cargada", async () => {
    delete (navigator as unknown as { locks?: unknown }).locks;
    const fetchMock = vi.fn(async (url: string) =>
      url === "/api/auth/me" ? response({ user: oldUser }) : response({ ok: true }),
    );
    vi.stubGlobal("fetch", fetchMock);
    application();
    expect(await screen.findByRole("heading", { name: "Resumen" })).toBeInTheDocument();
    await expect(write("/api/persons", "POST", { firstName: "Ana" })).rejects.toThrow(
      /solo lectura/i,
    );
    expect(fetchMock.mock.calls.some(([url]) => url === "/api/persons")).toBe(false);
  });
  it("impide modificar personas cuando el navegador rechaza Web Locks", async () => {
    Object.defineProperty(navigator, "locks", {
      configurable: true,
      value: { request: () => Promise.reject(new Error("SecurityError")) },
    });
    const fetchMock = vi.fn(async (url: string) =>
      url === "/api/auth/me" ? response({ user: oldUser }) : response({ ok: true }),
    );
    vi.stubGlobal("fetch", fetchMock);
    application();
    expect(await screen.findByRole("heading", { name: "Resumen" })).toBeInTheDocument();
    await expect(write("/api/persons", "POST", { firstName: "Ana" })).rejects.toThrow(
      /solo lectura/i,
    );
    expect(fetchMock.mock.calls.some(([url]) => url === "/api/persons")).toBe(false);
  });
  it("no envía credenciales si el bloqueo es rechazado y explica el problema", async () => {
    Object.defineProperty(navigator, "locks", {
      configurable: true,
      value: { request: () => Promise.reject(new Error("SecurityError")) },
    });
    const fetchMock = vi.fn(async (url: string) =>
      url === "/api/auth/me"
        ? response({ error: "Unauthorized" }, 401)
        : response({ user: newUser }),
    );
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
    vi.spyOn(window.localStorage, "setItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    fireEvent.click(screen.getByRole("button", { name: "Cerrar sesión" }));
    expect(await screen.findByRole("heading", { name: "Iniciar sesión" })).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent(/almacenamiento.*navegador/i);
    expect(screen.getByRole("alert")).toHaveTextContent(/sesión anterior puede seguir activa/i);
    expect(screen.getByRole("button", { name: "Entrar" })).toBeDisabled();
    expect(fetchMock.mock.calls.some(([url]) => url === "/api/auth/logout")).toBe(false);
    vi.restoreAllMocks();
  });
});
