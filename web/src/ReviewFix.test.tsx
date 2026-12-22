// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { App } from "./App";
import { installBrowserAuth, removeBrowserAuth } from "./test/browserAuth";

beforeEach(installBrowserAuth);
afterEach(() => {
  cleanup();
  removeBrowserAuth();
});

const user = { id: "user-1", name: "Ana", username: "ana", role: "ADMIN", active: true };
const device = {
  id: "device-1",
  name: "Entrada",
  location: null,
  ip: "192.168.1.10",
  port: 80,
  protocol: "HTTP",
  enabled: true,
  lastSeenAt: null,
  lastSyncAt: null,
  lastError: null,
  createdAt: "",
  updatedAt: "",
};
const schedule = {
  id: "schedule-1",
  name: "Laboral",
  windows: [{ dayOfWeek: 1, startTime: "08:00", endTime: "17:00" }],
};
const rule = {
  id: "rule-1",
  personId: "person-1",
  deviceId: device.id,
  scheduleId: schedule.id,
  enabled: true,
  device: { id: device.id, name: device.name, location: null },
  schedule,
};
const person = {
  id: "person-1",
  firstName: "Ana",
  lastName: "Ríos",
  document: null as string | null,
  employeeNo: "EMP123",
  active: true,
  notes: null,
  cards: [] as { id: string; cardNo: string; active: boolean }[],
  accessRules: [rule],
};
type Override = (
  url: string,
  init: RequestInit,
) => Promise<Response | undefined> | Response | undefined;
const response = (data: unknown, status = 200) =>
  ({ ok: status >= 200 && status < 300, status, json: async () => data }) as Response;
function setup(
  path: string,
  override?: Override,
  options?: { role?: "VIEWER" | "ADMIN"; personActive?: boolean },
) {
  const state = {
    person: structuredClone({ ...person, active: options?.personActive ?? true }),
    persons: [structuredClone(person)],
    syncs: [
      {
        personId: person.id,
        deviceId: device.id,
        status: "PENDING",
        lastSyncAt: null,
        lastError: null,
      },
    ],
  };
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit = {}) => {
      const handled = await override?.(url, init);
      if (handled) return handled;
      if (url === "/api/auth/me")
        return response({ user: { ...user, role: options?.role ?? "ADMIN" } });
      if (url === "/api/auth/login") return response({ user });
      if (url.startsWith("/api/devices"))
        return response({ devices: [device], meta: { page: 1, pageSize: 50, total: 1 } });
      if (url === "/api/persons")
        return response({
          persons: state.persons,
          meta: { page: 1, pageSize: 50, total: state.persons.length },
        });
      if (url.startsWith("/api/persons?"))
        return response({
          persons: state.persons,
          meta: { page: 1, pageSize: 50, total: state.persons.length },
        });
      if (url === "/api/persons/person-1") return response({ person: state.person });
      if (url === "/api/schedules") return response({ schedules: [schedule] });
      if (url === "/api/sync/pending") return response({ syncs: state.syncs });
      if (url === "/api/events/summary")
        return response({ total: 0, counts: { UNKNOWN: 0, GRANTED: 0, DENIED: 0, ALARM: 0 } });
      if (url.startsWith("/api/events?"))
        return response({ events: [], total: 0, page: 1, pageSize: 50 });
      if (url.startsWith("/api/users"))
        return response({ users: [user], meta: { page: 1, pageSize: 50, total: 1 } });
      throw new Error(`Unexpected request: ${url} ${init.method}`);
    }),
  );
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <App />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { client, state };
}
function fill(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

describe("regresiones de revisión", () => {
  it("cierra sesión cuando una consulta protegida recibe 401 y permite volver a entrar", async () => {
    let expired = false;
    setup("/", (url) =>
      url.startsWith("/api/devices") && expired
        ? response({ error: "Unauthorized" }, 401)
        : undefined,
    );
    await screen.findByRole("heading", { name: "Resumen" });
    expired = true;
    fireEvent.click(screen.getByRole("link", { name: "Dispositivos" }));
    await screen.findByRole("heading", { name: "Iniciar sesión" });
    expired = false;
    fill("Usuario", "ana");
    fill("Contraseña", "secreto");
    fireEvent.click(screen.getByRole("button", { name: "Entrar" }));
    expect(await screen.findByRole("heading", { name: "Resumen" })).toBeInTheDocument();
  });
  it("descarta el usuario almacenado cuando /me vuelve a responder 401", async () => {
    let expired = false;
    const { client } = setup("/", (url) =>
      url === "/api/auth/me" && expired ? response({ error: "Unauthorized" }, 401) : undefined,
    );
    await screen.findByRole("heading", { name: "Resumen" });
    expired = true;
    await client.invalidateQueries({ queryKey: ["me"] });
    expect(await screen.findByRole("heading", { name: "Iniciar sesión" })).toBeInTheDocument();
  });
  it.each(["401", "network"])(
    "cierra localmente incluso si logout falla (%s) y permite reingresar",
    async (failure) => {
      setup("/", (url) => {
        if (url === "/api/auth/logout") {
          if (failure === "network") throw new Error("Offline");
          return response({ error: "Unauthorized" }, 401);
        }
      });
      await screen.findByRole("heading", { name: "Resumen" });
      fireEvent.click(screen.getByRole("button", { name: "Cerrar sesión" }));
      await screen.findByRole("heading", { name: "Iniciar sesión" });
      expect(await screen.findByRole("alert")).toHaveTextContent(
        /no se confirmó.*sesión.*puede seguir activa/i,
      );
      expect(
        screen.queryByRole("navigation", { name: "Navegación principal" }),
      ).not.toBeInTheDocument();
      fill("Usuario", "ana");
      fill("Contraseña", "secreto");
      fireEvent.click(screen.getByRole("button", { name: "Entrar" }));
      expect(await screen.findByRole("heading", { name: "Resumen" })).toBeInTheDocument();
    },
  );
  it("espera la respuesta tardía de logout antes de enviar un nuevo login", async () => {
    let finishLogout!: (result: Response) => void;
    const pending = new Promise<Response>((resolve) => {
      finishLogout = resolve;
    });
    const order: string[] = [];
    setup("/", (url) => {
      if (url === "/api/auth/logout") {
        order.push("logout solicitado");
        return pending.then((result) => {
          order.push("logout resuelto");
          return result;
        });
      }
      if (url === "/api/auth/login") {
        order.push("login solicitado");
        return response({ user });
      }
    });
    await screen.findByRole("heading", { name: "Resumen" });
    fireEvent.click(screen.getByRole("button", { name: "Cerrar sesión" }));
    await screen.findByRole("heading", { name: "Iniciar sesión" });
    fill("Usuario", "ana");
    fill("Contraseña", "secreto");
    fireEvent.click(screen.getByRole("button", { name: "Entrar" }));
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.getByRole("heading", { name: "Iniciar sesión" })).toBeInTheDocument();
    expect(order).toEqual(["logout solicitado"]);
    await act(async () => {
      finishLogout(response({ ok: true }));
    });
    expect(await screen.findByRole("heading", { name: "Resumen" })).toBeInTheDocument();
    expect(order).toEqual(["logout solicitado", "logout resuelto", "login solicitado"]);
  });
  it("no oculta el fallo si se intenta ingresar mientras logout está pendiente", async () => {
    let failLogout!: (error: Error) => void;
    const pending = new Promise<Response>((_, reject) => {
      failLogout = reject;
    });
    let loginCalls = 0;
    setup("/", (url) => {
      if (url === "/api/auth/logout") return pending;
      if (url === "/api/auth/login") {
        loginCalls++;
        return response({ user });
      }
    });
    await screen.findByRole("heading", { name: "Resumen" });
    fireEvent.click(screen.getByRole("button", { name: "Cerrar sesión" }));
    await screen.findByRole("heading", { name: "Iniciar sesión" });
    fill("Usuario", "ana");
    fill("Contraseña", "secreto");
    fireEvent.click(screen.getByRole("button", { name: "Entrar" }));
    await act(async () => {
      failLogout(new Error("Offline"));
    });
    expect(await screen.findByRole("alert")).toHaveTextContent(
      /no se confirmó.*sesión.*puede seguir activa/i,
    );
    expect(loginCalls).toBe(0);
    fireEvent.click(screen.getByRole("button", { name: "Entrar" }));
    expect(await screen.findByRole("heading", { name: "Resumen" })).toBeInTheDocument();
    expect(loginCalls).toBe(1);
  });
  it("prioriza error entre terminales y no inventa estado si no hay registros", async () => {
    const { state } = setup("/persons");
    state.persons.push({
      ...structuredClone(person),
      id: "person-2",
      firstName: "Luis",
      lastName: "Paz",
    });
    state.syncs.push({
      personId: person.id,
      deviceId: "device-2",
      status: "ERROR",
      lastSyncAt: null,
      lastError: null,
    });
    const row = await screen.findByRole("row", { name: /Ana Ríos/ });
    expect(within(row).getByText("Error de sincronización")).toBeInTheDocument();
    expect(
      within(screen.getByRole("row", { name: /Luis Paz/ })).getByText("Sin estado confirmado"),
    ).toBeInTheDocument();
  });
  it("mantiene visible la revocación pendiente tras retirar una asignación", async () => {
    let removed = false;
    const { state } = setup("/persons/person-1", (url, init) => {
      if (url === "/api/persons/person-1/access-rules/rule-1" && init.method === "DELETE") {
        removed = true;
        return response({ rule: { ...rule, enabled: false } });
      }
      if (url === "/api/persons/person-1" && removed)
        return response({
          person: { ...state.person, accessRules: [{ ...rule, enabled: false }] },
        });
    });
    fireEvent.click(await screen.findByRole("button", { name: "Quitar asignación" }));
    const row = await screen.findByRole("row", { name: /Entrada.*Asignación retirada/ });
    expect(within(row).getByText("Pendiente")).toBeInTheDocument();
    expect(
      within(row).queryByRole("button", { name: "Quitar asignación" }),
    ).not.toBeInTheDocument();
  });
  it("muestra errores de sincronización en asignaciones retiradas", async () => {
    const { state } = setup("/persons/person-1");
    state.person.accessRules[0].enabled = false;
    state.syncs[0].status = "ERROR";
    const row = await screen.findByRole("row", { name: /Entrada.*Asignación retirada/ });
    expect(within(row).getByText("Error de sincronización")).toBeInTheDocument();
  });
  it("señala que una persona inactiva no tiene acceso efectivo configurado", async () => {
    setup("/persons/person-1", undefined, { personActive: false });
    expect(
      await screen.findByText(/persona inactiva.*sin acceso efectivo configurado/i),
    ).toBeInTheDocument();
  });
  it("bloquea acceso directo de visor a usuarios", async () => {
    setup("/users", undefined, { role: "VIEWER" });
    expect(await screen.findByRole("heading", { name: "Resumen" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Usuarios" })).not.toBeInTheDocument();
  });
  it("redirige ante 401 aunque el cuerpo de la respuesta no sea JSON", async () => {
    setup("/", (url) =>
      url === "/api/auth/me"
        ? ({
            ...response(null, 401),
            json: async () => {
              throw new SyntaxError("not JSON");
            },
          } as Response)
        : undefined,
    );
    expect(await screen.findByRole("heading", { name: "Iniciar sesión" })).toBeInTheDocument();
  });
  it("muestra el error de credenciales sin abandonar la pantalla de ingreso", async () => {
    setup("/login", (url) =>
      url === "/api/auth/me" || url === "/api/auth/login"
        ? response({ error: "Unauthorized" }, 401)
        : undefined,
    );
    await screen.findByRole("heading", { name: "Iniciar sesión" });
    fill("Usuario", "ana");
    fill("Contraseña", "incorrecta");
    fireEvent.click(screen.getByRole("button", { name: "Entrar" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/compruebe sus credenciales/i);
    expect(screen.getByRole("heading", { name: "Iniciar sesión" })).toBeInTheDocument();
  });
  it("muestra un error útil sin borrar los datos al fallar la creación", async () => {
    setup("/persons", (url, init) =>
      url === "/api/persons" && init.method === "POST"
        ? response({ error: "Invalid request" }, 400)
        : undefined,
    );
    await screen.findByRole("heading", { name: "Crear persona" });
    fill("Nombre", "María");
    fill("Apellido", "Paz");
    fireEvent.click(screen.getByRole("button", { name: "Guardar persona" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/revise.*inténtelo/i);
    expect(screen.getByLabelText("Nombre")).toHaveValue("María");
    expect(screen.queryByRole("link", { name: "María Paz" })).not.toBeInTheDocument();
  });
  it("ante 401 en una mutación protegida vuelve al ingreso", async () => {
    setup("/persons", (url, init) =>
      url === "/api/persons" && init.method === "POST"
        ? response({ error: "Unauthorized" }, 401)
        : undefined,
    );
    await screen.findByRole("heading", { name: "Crear persona" });
    fill("Nombre", "María");
    fill("Apellido", "Paz");
    fireEvent.click(screen.getByRole("button", { name: "Guardar persona" }));
    expect(await screen.findByRole("heading", { name: "Iniciar sesión" })).toBeInTheDocument();
  });
  it("crea una persona con el contrato de API y la muestra tras recargar", async () => {
    const { state } = setup("/persons", (url, init) => {
      if (url === "/api/persons" && init.method === "POST") {
        expect(init.credentials).toBe("include");
        expect(JSON.parse(String(init.body))).toEqual({
          firstName: "María",
          lastName: "Paz",
          document: "123",
        });
        state.persons.push({
          ...structuredClone(person),
          id: "person-2",
          firstName: "María",
          lastName: "Paz",
          document: "123",
        });
        return response({ person: state.persons[1] }, 201);
      }
    });
    await screen.findByRole("heading", { name: "Crear persona" });
    fill("Nombre", "María");
    fill("Apellido", "Paz");
    fill("Documento", "123");
    fireEvent.click(screen.getByRole("button", { name: "Guardar persona" }));
    expect(await screen.findByRole("link", { name: "María Paz" })).toBeInTheDocument();
  });
  it("agrega una tarjeta usando el contrato y la muestra en la persona", async () => {
    const { state } = setup("/persons/person-1", (url, init) => {
      if (url === "/api/persons/person-1/cards" && init.method === "POST") {
        expect(JSON.parse(String(init.body))).toEqual({ cardNo: "12345" });
        const card = { id: "card-1", cardNo: "12345", active: true };
        state.person.cards.push(card);
        return response({ card }, 201);
      }
    });
    await screen.findByRole("heading", { name: "Tarjetas configuradas" });
    fill("Número de tarjeta", "12345");
    fireEvent.click(screen.getByRole("button", { name: "Agregar tarjeta" }));
    expect(await screen.findByText("12345")).toBeInTheDocument();
  });
  it("agrega asignaciones usando los identificadores seleccionados", async () => {
    const { state } = setup("/persons/person-1", (url, init) => {
      if (url === "/api/persons/person-1/access-rules" && init.method === "POST") {
        expect(JSON.parse(String(init.body))).toEqual({
          deviceId: "device-1",
          scheduleId: "schedule-1",
        });
        state.person.accessRules.push(structuredClone(rule));
        return response({ rule });
      }
    });
    state.person.accessRules = [];
    await screen.findByRole("heading", { name: "Acceso configurado" });
    await screen.findByRole("option", { name: /Laboral/ });
    fill("Terminal", "device-1");
    fill("Horario", "schedule-1");
    fireEvent.click(screen.getByRole("button", { name: "Guardar asignación" }));
    expect(
      await screen.findByRole("row", { name: /Entrada.*Laboral.*Pendiente/ }),
    ).toBeInTheDocument();
  });
  it("crea dispositivo enviando credenciales sin volver a mostrarlas", async () => {
    let created = false;
    setup("/devices", (url, init) => {
      const path = url.split("?")[0];
      if (path === "/api/devices" && init.method === "POST") {
        expect(JSON.parse(String(init.body))).toEqual({
          name: "Salida",
          location: null,
          ip: "192.168.1.11",
          port: 80,
          protocol: "HTTP",
          enabled: true,
          username: "admin-secreto",
          password: "clave-secreta",
        });
        created = true;
        return response(
          { device: { ...device, id: "device-2", name: "Salida", ip: "192.168.1.11" } },
          201,
        );
      }
      if (path === "/api/devices" && created)
        return response({
          devices: [device, { ...device, id: "device-2", name: "Salida" }],
          meta: { page: 1, pageSize: 50, total: 2 },
        });
    });
    await screen.findByRole("heading", { name: "Agregar dispositivo" });
    fill("Nombre", "Salida");
    fill("Dirección IP", "192.168.1.11");
    fill("Usuario del dispositivo", "admin-secreto");
    fill("Contraseña del dispositivo", "clave-secreta");
    fireEvent.click(screen.getByRole("button", { name: "Guardar dispositivo" }));
    expect(await screen.findByRole("heading", { name: "Salida" })).toBeInTheDocument();
    expect(screen.getByLabelText("Usuario del dispositivo")).toHaveValue("");
    expect(screen.getByLabelText("Contraseña del dispositivo")).toHaveValue("");
  });
  it("crea usuario con rol y contraseña mediante la API", async () => {
    let created = false;
    setup("/users", (url, init) => {
      const path = url.split("?")[0];
      if (path === "/api/users" && init.method === "POST") {
        expect(JSON.parse(String(init.body))).toEqual({
          name: "Bea",
          username: "bea",
          password: "secreto",
          role: "OPERATOR",
        });
        created = true;
        return response(
          { user: { ...user, id: "user-2", name: "Bea", username: "bea", role: "OPERATOR" } },
          201,
        );
      }
      if (path === "/api/users" && created)
        return response({
          users: [user, { ...user, id: "user-2", name: "Bea", username: "bea", role: "OPERATOR" }],
          meta: { page: 1, pageSize: 50, total: 2 },
        });
    });
    await screen.findByRole("heading", { name: "Crear usuario" });
    fill("Nombre", "Bea");
    fill("Usuario", "bea");
    fill("Contraseña", "secreto");
    const form = screen.getByRole("button", { name: "Crear usuario" }).closest("form")!;
    fireEvent.change(within(form).getByLabelText("Rol"), { target: { value: "OPERATOR" } });
    fireEvent.click(screen.getByRole("button", { name: "Crear usuario" }));
    expect(await screen.findByText("Bea")).toBeInTheDocument();
  });
  it("actualiza rol, estado y contraseña de usuario sin mostrar la contraseña", async () => {
    const other = { ...user, id: "user-2", name: "Bea", username: "bea", role: "VIEWER" };
    setup("/users", (url, init) => {
      const path = url.split("?")[0];
      if (url === "/api/users/user-2" && init.method === "PATCH") {
        expect(JSON.parse(String(init.body))).toEqual({
          role: "OPERATOR",
          active: false,
          password: "nuevaclave",
        });
        return response({ user: { ...other, role: "OPERATOR", active: false } });
      }
      if (path === "/api/users")
        return response({ users: [user, other], meta: { page: 1, pageSize: 50, total: 2 } });
    });
    const name = await screen.findByText("Bea");
    const form = name.closest("form")!;
    fireEvent.change(within(form).getByLabelText("Rol"), { target: { value: "OPERATOR" } });
    fireEvent.click(within(form).getByLabelText("Activo"));
    fireEvent.change(within(form).getByLabelText("Nueva contraseña"), {
      target: { value: "nuevaclave" },
    });
    fireEvent.click(within(form).getByRole("button", { name: "Guardar" }));
    await waitFor(() => expect(within(form).getByLabelText("Nueva contraseña")).toHaveValue(""));
    expect(within(form).getByLabelText("Rol")).toHaveValue("OPERATOR");
    expect(within(form).getByLabelText("Activo")).not.toBeChecked();
  });
  it("actualiza dispositivo sin reenviar credenciales vacías", async () => {
    let changed = false;
    setup("/devices", (url, init) => {
      const path = url.split("?")[0];
      if (url === "/api/devices/device-1" && init.method === "PATCH") {
        expect(JSON.parse(String(init.body))).toEqual({
          name: "Entrada norte",
          location: null,
          ip: "192.168.1.10",
          port: 80,
          protocol: "HTTP",
          enabled: true,
        });
        changed = true;
        return response({ device: { ...device, name: "Entrada norte" } });
      }
      if (path === "/api/devices" && changed)
        return response({
          devices: [{ ...device, name: "Entrada norte" }],
          meta: { page: 1, pageSize: 50, total: 1 },
        });
    });
    fireEvent.click(await screen.findByRole("button", { name: "Editar" }));
    fill("Nombre", "Entrada norte");
    fireEvent.click(screen.getByRole("button", { name: "Guardar dispositivo" }));
    expect(await screen.findByRole("heading", { name: "Entrada norte" })).toBeInTheDocument();
  });
});
