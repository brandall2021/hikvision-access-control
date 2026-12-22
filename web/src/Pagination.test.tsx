// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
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

const response = (data: unknown, status = 200) =>
  ({ ok: status < 400, status, json: async () => data }) as Response;

function renderPath(path: string, role: "ADMIN" | "VIEWER" = "ADMIN") {
  const people = Array.from({ length: 55 }, (_, i) => ({
    id: `p${i + 1}`,
    firstName: "Ana",
    lastName: `Persona${i + 1}`,
    document: String(i + 1),
    employeeNo: `E${i + 1}`,
    active: true,
    notes: null,
    cards: [],
    accessRules: [],
  }));
  const devices = Array.from({ length: 55 }, (_, i) => ({
    id: `d${i + 1}`,
    name: `Entrada ${i + 1}`,
    location: null,
    ip: `10.0.0.${i + 1}`,
    port: 80,
    protocol: "HTTP" as const,
    enabled: true,
    lastSeenAt: null,
    lastSyncAt: null,
    lastError: null,
  }));
  const users = Array.from({ length: 55 }, (_, i) => ({
    id: `u${i + 1}`,
    name: `Usuario ${i + 1}`,
    username: `user${i + 1}`,
    role: "VIEWER" as const,
    active: true,
  }));
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      const u = new URL(url, "http://localhost");
      if (u.pathname === "/api/auth/me")
        return response({
          user: { id: "u1", name: "Admin", username: "admin", role, active: true },
        });
      if (u.pathname === "/api/persons") {
        const page = Number(u.searchParams.get("page") || "1");
        const pageSize = Number(u.searchParams.get("pageSize") || "50");
        const q = (u.searchParams.get("q") || "").toLowerCase();
        const filtered = people.filter((p) =>
          `${p.firstName} ${p.lastName} ${p.document} ${p.employeeNo}`.toLowerCase().includes(q),
        );
        const start = (page - 1) * pageSize;
        return response({
          persons: filtered.slice(start, start + pageSize),
          meta: { page, pageSize, total: filtered.length },
        });
      }
      if (u.pathname === "/api/devices") {
        const page = Number(u.searchParams.get("page") || "1");
        const pageSize = Number(u.searchParams.get("pageSize") || "50");
        const q = (u.searchParams.get("q") || "").toLowerCase();
        const filtered = devices.filter((d) =>
          `${d.name} ${d.location ?? ""} ${d.ip}`.toLowerCase().includes(q),
        );
        const start = (page - 1) * pageSize;
        return response({
          devices: filtered.slice(start, start + pageSize),
          meta: { page, pageSize, total: filtered.length },
        });
      }
      if (u.pathname === "/api/users") {
        const page = Number(u.searchParams.get("page") || "1");
        const pageSize = Number(u.searchParams.get("pageSize") || "50");
        const q = (u.searchParams.get("q") || "").toLowerCase();
        const filtered = users.filter((x) => `${x.name} ${x.username}`.toLowerCase().includes(q));
        const start = (page - 1) * pageSize;
        return response({
          users: filtered.slice(start, start + pageSize),
          meta: { page, pageSize, total: filtered.length },
        });
      }
      if (u.pathname === "/api/sync/pending") return response({ syncs: [] });
      if (u.pathname === "/api/events/summary")
        return response({ total: 0, counts: { UNKNOWN: 0, GRANTED: 0, DENIED: 0, ALARM: 0 } });
      if (u.pathname.startsWith("/api/events"))
        return response({ events: [], total: 0, page: 1, pageSize: 50 });
      if (u.pathname.startsWith("/api/notifications"))
        return response({ items: [], meta: { page: 1, pageSize: 10, total: 0 }, unreadCount: 0 });
      return response({});
    }),
  );
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <App />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("paginación y vacío", () => {
  it("pagina personas y muestra controles anterior/siguiente y vacío", async () => {
    renderPath("/persons");
    expect(await screen.findByText("Ana Persona1")).toBeInTheDocument();
    const next = screen.getByRole("button", { name: "Siguiente" });
    const prev = screen.getByRole("button", { name: "Anterior" });
    expect(prev).toBeDisabled();
    expect(next).not.toBeDisabled();
    fireEvent.click(next);
    expect(await screen.findByText("Ana Persona51")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Anterior" })).not.toBeDisabled();
    fireEvent.change(screen.getByLabelText("Buscar persona"), { target: { value: "no-existe" } });
    expect(await screen.findByText("No hay personas que coincidan.")).toBeInTheDocument();
  });

  it("pagina dispositivos con controles anterior/siguiente y vacío", async () => {
    renderPath("/devices");
    expect(await screen.findByText("Entrada 1")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Anterior" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Siguiente" }));
    expect(await screen.findByText("Entrada 51")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Buscar dispositivo"), { target: { value: "zzz" } });
    expect(await screen.findByText("No hay dispositivos que coincidan.")).toBeInTheDocument();
  });

  it("pagina usuarios con controles y vacío", async () => {
    renderPath("/users");
    expect(await screen.findByText("Usuario 1")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Anterior" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Siguiente" }));
    expect(await screen.findByText("Usuario 51")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Buscar usuario"), { target: { value: "nadie" } });
    expect(await screen.findByText("No hay usuarios que coincidan.")).toBeInTheDocument();
  });
});
