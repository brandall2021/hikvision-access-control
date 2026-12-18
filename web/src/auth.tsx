import { createContext, useContext, useEffect } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Navigate, Outlet } from "react-router-dom";
import { api, ApiError, onUnauthorized, sessionChanged, type User } from "./api";

type Auth = { user: User | null; login: (username: string, password: string) => Promise<void>; logout: () => Promise<void> };
const AuthContext = createContext<Auth | null>(null);
export function AuthProvider({ children }: { children: React.ReactNode }) {
  const client = useQueryClient();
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
  return <AuthContext.Provider value={{ user, login: async (username, password) => { const result = await api.login(username, password); sessionChanged(); client.setQueryData(["me"], result); }, logout: async () => { sessionChanged(); clearSession(); try { await api.logout(); } catch { /* Local logout must work offline or after expiry. */ } } }}>{children}</AuthContext.Provider>;
}
export function useAuth() { const auth = useContext(AuthContext); if (!auth) throw new Error("Missing AuthProvider"); return auth; }
export function RequireAuth() { return useAuth().user ? <Outlet /> : <Navigate to="/login" replace />; }
export function RequireRole({ role }: { role: User["role"] }) { return useAuth().user?.role === role ? <Outlet /> : <Navigate to="/" replace />; }
