// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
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

function response(data: unknown, status = 200) {
  return { ok: status < 400, status, json: async () => data } as Response;
}

function renderApp() {
  const notifications = [
    {
      id: "n-1",
      type: "SYNC_ERROR",
      title: "Fallo de sincronización",
      body: "Primero",
      entityType: null,
      entityId: null,
      read: false,
      createdAt: "2026-12-21T10:00:00.000Z",
    },
    {
      id: "n-2",
      type: "QUARANTINE",
      title: "Evento en cuarentena",
      body: "Segundo",
      entityType: "QuarantineBucket",
      entityId: "device-1:2026-12-21T10",
      read: false,
      createdAt: "2026-12-21T09:00:00.000Z",
    },
  ];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      if (url === "/api/auth/me")
        return response({
          user: { id: "user-1", username: "ana", name: "Ana", role: "ADMIN", active: true },
        });
      if (url.startsWith("/api/devices"))
        return response({
          devices: [
            {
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
            },
          ],
          meta: { page: 1, pageSize: 50, total: 1 },
        });
      if (url === "/api/events/summary")
        return response({ total: 0, counts: { UNKNOWN: 0, GRANTED: 0, DENIED: 0, ALARM: 0 } });
      if (url.startsWith("/api/notifications?")) {
        return response({
          items: notifications,
          meta: { page: 1, pageSize: 10, total: notifications.length },
          unreadCount: notifications.filter((item) => !item.read).length,
        });
      }
      if (url === "/api/notifications/n-1/read" && init?.method === "POST") {
        notifications[0].read = true;
        return response({ ok: true });
      }
      if (url === "/api/notifications/read-all" && init?.method === "POST") {
        notifications.forEach((item) => {
          item.read = true;
        });
        return response({ ok: true, updated: notifications.length });
      }
      return response({ ok: true });
    }),
  );
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={["/"]}>
        <App />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("notificaciones in-app", () => {
  it("muestra el badge, el panel y actualiza el contador al marcar leídas", async () => {
    renderApp();
    const button = await screen.findByRole("button", { name: /notificaciones/i });
    expect(await screen.findByText("2")).toBeInTheDocument();
    fireEvent.click(button);
    expect(await screen.findByText("Fallo de sincronización")).toBeInTheDocument();
    expect(screen.getByText("Evento en cuarentena")).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole("button", { name: "Marcar leído" })[0]);
    await waitFor(() =>
      expect(screen.getByRole("button", { name: /notificaciones/i })).toHaveTextContent("1"),
    );
  });

  it("permite marcar todas como leídas", async () => {
    renderApp();
    fireEvent.click(await screen.findByRole("button", { name: /notificaciones/i }));
    fireEvent.click(screen.getByRole("button", { name: "Marcar todas como leídas" }));
    await waitFor(() => expect(screen.queryByText("Marcar leído")).not.toBeInTheDocument());
    await waitFor(() =>
      expect(screen.getByRole("button", { name: /notificaciones/i })).not.toHaveTextContent(
        /[1-9]/,
      ),
    );
  });
});
