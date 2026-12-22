import { useMemo, useState } from "react";
import { NavLink, Outlet } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "../auth";
import { api, type Notification } from "../api";
import { dateTime } from "./Shared";

function NotificationBell() {
  const client = useQueryClient();
  const [open, setOpen] = useState(false);
  const query = useQuery({
    queryKey: ["notifications"],
    queryFn: () => api.notifications(new URLSearchParams({ page: "1", pageSize: "10" })),
  });
  const items = useMemo(
    () => (Array.isArray(query.data?.items) ? query.data.items : []),
    [query.data],
  );
  const unreadCount = query.data?.unreadCount ?? items.filter((item) => !item.read).length;
  const patchCache = (readAll = false, id?: string) => {
    client.setQueryData(["notifications"], (current: unknown) => {
      const page = current as
        | { items?: Notification[]; meta?: { page: number; pageSize: number; total: number } }
        | undefined;
      if (!page?.items) return current;
      const nextItems = readAll
        ? page.items.map((item) => ({ ...item, read: true }))
        : page.items.map((item) => (item.id === id ? { ...item, read: true } : item));
      return {
        ...page,
        items: nextItems,
        unreadCount: nextItems.filter((item) => !item.read).length,
      };
    });
  };
  const readOne = useMutation({
    mutationFn: (id: string) => api.notificationRead(id),
    onSuccess: (_data, id) => {
      patchCache(false, id);
      void client.invalidateQueries({ queryKey: ["notifications"] });
    },
  });
  const readAll = useMutation({
    mutationFn: () => api.notificationReadAll(),
    onSuccess: () => {
      patchCache(true);
      void client.invalidateQueries({ queryKey: ["notifications"] });
    },
  });
  return (
    <div className="notifications">
      <button
        type="button"
        className="notification-toggle"
        aria-label={`Notificaciones${unreadCount ? `, ${unreadCount} sin leer` : ""}`}
        aria-expanded={open}
        aria-controls="notification-panel"
        onClick={() => setOpen((value) => !value)}
      >
        <span aria-hidden="true">🔔</span>
        {unreadCount ? <span className="badge">{unreadCount}</span> : null}
      </button>
      {open ? (
        <div
          id="notification-panel"
          className="notification-panel"
          role="region"
          aria-label="Notificaciones"
        >
          <div className="notification-panel-head">
            <strong>Notificaciones</strong>
            <button
              type="button"
              className="secondary"
              onClick={() => readAll.mutate()}
              disabled={!items.some((item) => !item.read)}
            >
              Marcar todas como leídas
            </button>
          </div>
          {query.isLoading ? (
            <p className="state">Cargando notificaciones…</p>
          ) : query.isError ? (
            <p className="state" role="alert">
              No se pudieron cargar las notificaciones.
            </p>
          ) : items.length ? (
            <ul className="notification-list">
              {items.map((item) => (
                <li key={item.id} className={`notification-item${item.read ? " is-read" : ""}`}>
                  <div>
                    <div className="notification-title-row">
                      <strong>{item.title}</strong>
                      {!item.read ? (
                        <span className="badge">Nueva</span>
                      ) : (
                        <span className="notification-read">Leída</span>
                      )}
                    </div>
                    <p>{item.body}</p>
                    <small>{dateTime(item.createdAt)}</small>
                  </div>
                  {!item.read ? (
                    <button
                      type="button"
                      className="secondary"
                      onClick={() => readOne.mutate(item.id)}
                      disabled={readOne.isPending}
                    >
                      Marcar leído
                    </button>
                  ) : null}
                </li>
              ))}
            </ul>
          ) : (
            <p className="empty">No hay notificaciones.</p>
          )}
        </div>
      ) : null}
    </div>
  );
}

export function Layout() {
  const { user, logout, authUnavailable } = useAuth();
  const [error, setError] = useState("");
  return (
    <div className="shell">
      <aside className="sidebar">
        <div className="brand">
          <span className="brand-mark">H</span>
          <div>
            <strong>Control de acceso</strong>
            <small>Consola de operaciones</small>
          </div>
        </div>
        <nav aria-label="Navegación principal">
          <NavLink to="/" end>
            Resumen
          </NavLink>
          <NavLink to="/persons">Personas</NavLink>
          <NavLink to="/devices">Dispositivos</NavLink>
          <NavLink to="/events">Actividad</NavLink>
          {user?.role === "ADMIN" && (
            <>
              <NavLink to="/audit">Auditoría</NavLink>
              <NavLink to="/users">Usuarios</NavLink>
            </>
          )}
        </nav>
        <NotificationBell />
        <div className="account">
          <strong>{user?.name || user?.username}</strong>
          <small>{user?.role}</small>
          <button
            className="link-button"
            onClick={() => void logout().catch(() => setError("No se pudo cerrar la sesión."))}
          >
            Cerrar sesión
          </button>
          {error && <p role="alert">{error}</p>}
        </div>
      </aside>
      <div className="workspace">
        <div className="warning" role="status">
          <strong>Sincronización bloqueada.</strong> Los cambios se guardan, pero no se aplican a
          las puertas.
        </div>
        {authUnavailable && (
          <p className="warning" role="alert">
            {authUnavailable}
          </p>
        )}
        <main>
          <Outlet />
        </main>
      </div>
    </div>
  );
}
