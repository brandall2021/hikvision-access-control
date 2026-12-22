// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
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

function open(path: string, role: "ADMIN" | "VIEWER") {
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
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      let data: unknown;
      if (url === "/api/auth/me")
        data = { user: { id: "user-1", username: "ana", name: "Ana", role, active: true } };
      else if (url.startsWith("/api/devices"))
        data = { devices: [device], meta: { page: 1, pageSize: 50, total: 1 } };
      else if (url.startsWith("/api/persons?"))
        data = { persons: [], meta: { page: 1, pageSize: 50, total: 0 } };
      else if (url === "/api/persons/person-1")
        data = {
          person: {
            id: "person-1",
            firstName: "Ana",
            lastName: "Ríos",
            document: null,
            employeeNo: "EMP123",
            active: true,
            notes: null,
            cards: [],
            accessRules: [
              {
                id: "rule-1",
                deviceId: device.id,
                scheduleId: "schedule-1",
                enabled: true,
                device: { id: device.id, name: device.name, location: null },
                schedule: {
                  id: "schedule-1",
                  name: "Mañana",
                  windows: [{ dayOfWeek: 1, startTime: "08:00", endTime: "12:00" }],
                },
              },
            ],
          },
        };
      else if (url === "/api/schedules")
        data = {
          schedules: [
            {
              id: "schedule-1",
              name: "Mañana",
              windows: [{ dayOfWeek: 1, startTime: "08:00", endTime: "12:00" }],
            },
          ],
        };
      else if (url === "/api/events/summary")
        data = { total: 1, counts: { UNKNOWN: 1, GRANTED: 0, DENIED: 0, ALARM: 0 } };
      else if (url.startsWith("/api/events"))
        data = {
          events: [
            {
              id: "event-1",
              deviceId: device.id,
              personId: null,
              cardNo: null,
              eventTime: "2025-01-01T12:00:00.000Z",
              eventType: "1",
              eventCode: "2",
              door: null,
              verifyMode: null,
              result: "UNKNOWN",
              createdAt: "",
              device: { id: device.id, name: device.name, location: null },
              person: null,
            },
          ],
          total: 1,
          page: 1,
          pageSize: 50,
        };
      else if (url.startsWith("/api/audit"))
        data = {
          items: [
            {
              id: "audit-1",
              actorUserId: "user-1",
              actorUser: { id: "user-1", username: "ana", name: "Ana" },
              action: "user.update",
              entity: "User",
              entityId: "user-2",
              detail: { name: "Ana" },
              createdAt: "2026-01-01T12:00:00.000Z",
            },
          ],
          meta: { page: 1, pageSize: 50, total: 1 },
        };
      else if (url === "/api/sync/pending")
        data = {
          syncs: [
            {
              personId: "person-1",
              deviceId: device.id,
              status: "PENDING",
              lastSyncAt: null,
              lastError: null,
            },
          ],
        };
      else throw new Error(`Unexpected request ${url}`);
      return { ok: true, json: async () => data } as Response;
    }),
  );
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <App />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("consola de acceso", () => {
  it("advierte de forma persistente que los cambios no se aplican a las puertas", async () => {
    open("/", "VIEWER");
    expect(await screen.findByText(/no se aplican a las puertas/i)).toBeInTheDocument();
  });
  it("deshabilita la sincronización de dispositivos y explica el bloqueo", async () => {
    open("/devices", "ADMIN");
    const button = await screen.findByRole("button", { name: /sincronizar/i });
    expect(button).toBeDisabled();
    expect(screen.getAllByText(/sincronización bloqueada/i).length).toBeGreaterThan(0);
  });
  it("oculta usuarios a un visor pero permite verlo a un administrador", async () => {
    open("/", "VIEWER");
    await screen.findByText(/no se aplican a las puertas/i);
    expect(screen.queryByRole("link", { name: "Usuarios" })).not.toBeInTheDocument();
    cleanup();
    open("/", "ADMIN");
    expect(await screen.findByRole("link", { name: "Usuarios" })).toBeInTheDocument();
  });
  it("muestra la auditoría al administrador y protege la ruta", async () => {
    open("/audit", "ADMIN");
    expect(await screen.findByRole("heading", { name: "Auditoría" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Auditoría" })).toBeInTheDocument();
    expect(await screen.findByText("user.update")).toBeInTheDocument();
    cleanup();
    open("/audit", "VIEWER");
    expect(await screen.findByRole("heading", { name: "Resumen" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Auditoría" })).not.toBeInTheDocument();
  });
  it("muestra eventos desconocidos sin clasificarlos como permitidos o denegados", async () => {
    open("/events", "VIEWER");
    const row = await screen.findByRole("row", { name: /Entrada.*Sin clasificar/ });
    expect(within(row).getByText("Sin clasificar")).toBeInTheDocument();
    expect(screen.queryByText(/denegado|permitido|alarma/i)).not.toBeInTheDocument();
  });
  it("separa el acceso configurado de la sincronización pendiente en la persona", async () => {
    open("/persons/person-1", "ADMIN");
    expect(await screen.findByRole("heading", { name: /Ana Ríos/ })).toBeInTheDocument();
    expect(screen.getByText(/no confirman acceso en las puertas/i)).toBeInTheDocument();
    const row = await screen.findByRole("row", { name: /Entrada.*Mañana.*Pendiente/ });
    expect(within(row).getByText(/Lun 08:00–12:00/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /sincronizar/i })).toBeDisabled();
  });
  it("explica que se debe elegir al menos un día al crear un horario", async () => {
    open("/persons/person-1", "ADMIN");
    fireEvent.click(await screen.findByText("Crear horario", { selector: "summary" }));
    fireEvent.change(screen.getByLabelText("Nombre del horario"), { target: { value: "Laboral" } });
    fireEvent.change(screen.getByLabelText("Desde"), { target: { value: "08:00" } });
    fireEvent.change(screen.getByLabelText("Hasta"), { target: { value: "17:00" } });
    fireEvent.click(screen.getByRole("button", { name: "Crear horario" }));
    expect(
      await screen.findByText(/seleccione al menos un día para el horario/i),
    ).toBeInTheDocument();
  });
});
