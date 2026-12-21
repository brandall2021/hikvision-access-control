import { NavLink, Outlet } from "react-router-dom";
import { useAuth } from "../auth";
import { useState } from "react";
export function Layout() {
  const { user, logout } = useAuth();
  const [error, setError] = useState("");
  return <div className="shell">
    <aside className="sidebar"><div className="brand"><span className="brand-mark">H</span><div><strong>Control de acceso</strong><small>Consola de operaciones</small></div></div>
      <nav aria-label="Navegación principal"><NavLink to="/" end>Resumen</NavLink><NavLink to="/persons">Personas</NavLink><NavLink to="/devices">Dispositivos</NavLink><NavLink to="/events">Actividad</NavLink>{user?.role === "ADMIN" && <><NavLink to="/audit">Auditoría</NavLink><NavLink to="/users">Usuarios</NavLink></>}</nav>
      <div className="account"><strong>{user?.name || user?.username}</strong><small>{user?.role}</small><button className="link-button" onClick={() => void logout().catch(() => setError("No se pudo cerrar la sesión."))}>Cerrar sesión</button>{error && <p role="alert">{error}</p>}</div>
    </aside>
    <div className="workspace"><div className="warning" role="status"><strong>Sincronización bloqueada.</strong> Los cambios se guardan, pero no se aplican a las puertas.</div><main><Outlet /></main></div>
  </div>;
}
