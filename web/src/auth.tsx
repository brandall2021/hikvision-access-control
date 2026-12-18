import { createContext, useContext, useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Navigate, Outlet } from "react-router-dom";
import { api, ApiError, onUnauthorized, sessionChanged, type User } from "./api";

type Auth = { user: User | null; logoutWarning: boolean; login: (username: string, password: string) => Promise<void>; logout: () => Promise<void> };
export class LogoutNotConfirmedError extends Error {}
const AuthContext = createContext<Auth | null>(null);
export function AuthProvider({ children }: { children: React.ReactNode }) {
  const client = useQueryClient();
  const logoutPending = useRef<Promise<boolean> | null>(null);
  const [logoutWarning, setLogoutWarning] = useState(false);
  const query = useQuery({ queryKey: ["me"], queryFn: api.me, retry: false });
  function clearSession() {
    void client.cancelQueries();
    client.removeQueries({ predicate: item => item.queryKey[0] !== "me" });
    client.setQueryData(["me"], { user: null });
  }
  useEffect(() => onUnauthorized(clearSession), [client]);
  if (query.isLoading) return <p className="state">Cargando sesión…</p>;
  if (query.error && !(query.error instanceof ApiError && query.error.status === 401)) return <p role="alert" className="state">No se pudo cargar la sesión. Compruebe la conexión y vuelva a intentar. <button onClick={() => query.refetch()}>Reintentar</button></p>;
  const user = query.error instanceof ApiError && query.error.status === 401 ? null : query.data?.user ?? null;
  async function login(username: string, password: string) {
    if (logoutPending.current && !await logoutPending.current) throw new LogoutNotConfirmedError();
    const result = await api.login(username, password);
    sessionChanged();
    setLogoutWarning(false);
    client.setQueryData(["me"], result);
  }
  async function logout() {
    if (logoutPending.current) { await logoutPending.current; return; }
    sessionChanged();
    setLogoutWarning(false);
    const pending = api.logout().then(() => true, () => { setLogoutWarning(true); return false; }).finally(() => {
      if (logoutPending.current === pending) logoutPending.current = null;
    });
    logoutPending.current = pending;
    clearSession();
    await pending;
  }
  return <AuthContext.Provider value={{ user, logoutWarning, login, logout }}>{children}</AuthContext.Provider>;
}
export function useAuth() { const auth = useContext(AuthContext); if (!auth) throw new Error("Missing AuthProvider"); return auth; }
export function RequireAuth() { return useAuth().user ? <Outlet /> : <Navigate to="/login" replace />; }
export function RequireRole({ role }: { role: User["role"] }) { return useAuth().user?.role === role ? <Outlet /> : <Navigate to="/" replace />; }
