import { createContext, useContext, useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Navigate, Outlet } from "react-router-dom";
import { api, ApiError, onUnauthorized, sessionChanged, type User } from "./api";

const markerKey = "hikvision.logout-unconfirmed";
const authLock = "hikvision.auth-session";
const localEvent = "hikvision:logout-state";
const locksMessage = "Este navegador no permite bloqueos entre pestañas. Use un navegador compatible con Web Locks y HTTPS.";
const storageMessage = "No se puede usar el almacenamiento del navegador. La sesión anterior puede seguir activa. Habilítelo para gestionar la sesión de forma segura.";

type Auth = { user: User | null; logoutWarning: boolean; authUnavailable: string; login: (username: string, password: string) => Promise<void>; logout: () => Promise<void> };
export class LogoutNotConfirmedError extends Error {}
export class AuthUnavailableError extends Error {}
const AuthContext = createContext<Auth | null>(null);

function marker() {
  return window.localStorage.getItem(markerKey) !== null;
}
function updateMarker(value: string | null) {
  if (value === null) window.localStorage.removeItem(markerKey);
  else window.localStorage.setItem(markerKey, value);
  window.dispatchEvent(new Event(localEvent));
}
async function locked<T>(operation: () => Promise<T>): Promise<T> {
  if (!navigator.locks?.request) throw new AuthUnavailableError(locksMessage);
  let entered = false;
  try {
    return await navigator.locks.request(authLock, { mode: "exclusive" }, () => {
      entered = true;
      return operation();
    });
  } catch (error) {
    if (!entered) throw new AuthUnavailableError(locksMessage);
    throw error;
  }
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const client = useQueryClient();
  const logoutPending = useRef<Promise<boolean> | null>(null);
  const [initial] = useState(() => {
    try { return { blocked: marker(), storageError: false }; }
    catch { return { blocked: true, storageError: true }; }
  });
  const [blocked, setBlocked] = useState(initial.blocked);
  const [logoutWarning, setLogoutWarning] = useState(initial.blocked && !initial.storageError);
  const [storageError, setStorageError] = useState(initial.storageError);
  const [lockError, setLockError] = useState(false);
  let markerPresent = true;
  let storageUnreadable = false;
  try { markerPresent = marker(); } catch { storageUnreadable = true; }
  const authUnavailable = storageError || storageUnreadable ? storageMessage : lockError || !navigator.locks?.request ? locksMessage : "";
  const query = useQuery({
    queryKey: ["me"],
    queryFn: async () => {
      if (marker()) return { user: null };
      const result = await api.me();
      return marker() ? { user: null } : result;
    },
    retry: false,
    enabled: !blocked && !markerPresent && !authUnavailable,
  });

  function clearSession() {
    setBlocked(true);
    void client.cancelQueries();
    client.removeQueries({ predicate: item => item.queryKey[0] !== "me" });
    client.setQueryData(["me"], { user: null });
  }
  useEffect(() => onUnauthorized(clearSession), [client]);
  useEffect(() => {
    function changed(forceSignout = false) {
      try {
        const marked = marker();
        if (marked || forceSignout) {
          sessionChanged();
          clearSession();
        }
        setLogoutWarning(marked);
      } catch {
        clearSession();
        setStorageError(true);
      }
    }
    function onStorage(event: StorageEvent) {
      if (event.key === markerKey || event.key === null) changed(event.key === markerKey && event.newValue !== null);
    }
    function onLocal() { changed(); }
    window.addEventListener("storage", onStorage);
    window.addEventListener(localEvent, onLocal);
    return () => { window.removeEventListener("storage", onStorage); window.removeEventListener(localEvent, onLocal); };
  }, [client]);

  if (!blocked && !markerPresent && !authUnavailable && query.isLoading) return <p className="state">Cargando sesión…</p>;
  if (!blocked && !markerPresent && !authUnavailable && query.error && !(query.error instanceof ApiError && query.error.status === 401)) return <p role="alert" className="state">No se pudo cargar la sesión. Compruebe la conexión y vuelva a intentar. <button onClick={() => query.refetch()}>Reintentar</button></p>;
  const user = blocked || markerPresent || authUnavailable || (query.error instanceof ApiError && query.error.status === 401) ? null : query.data?.user ?? null;

  async function login(username: string, password: string) {
    if (authUnavailable) throw new AuthUnavailableError(authUnavailable);
    if (logoutPending.current && !await logoutPending.current) throw new LogoutNotConfirmedError();
    try { await locked(async () => {
      let markerBefore: string | null;
      try { markerBefore = window.localStorage.getItem(markerKey); }
      catch { clearSession(); setStorageError(true); throw new AuthUnavailableError(storageMessage); }
      const result = await api.login(username, password);
      try {
        // A newer logout can start while this request holds the lock.
        if (window.localStorage.getItem(markerKey) !== markerBefore) {
          clearSession();
          throw new LogoutNotConfirmedError();
        }
        updateMarker(null);
      }
      catch (error) {
        if (error instanceof LogoutNotConfirmedError) throw error;
        clearSession(); setStorageError(true); throw new AuthUnavailableError(storageMessage);
      }
      sessionChanged();
      setLogoutWarning(false);
      client.setQueryData(["me"], result);
      setBlocked(false);
    }); } catch (error) {
      if (error instanceof AuthUnavailableError && error.message === locksMessage) { clearSession(); setLockError(true); }
      throw error;
    }
  }
  async function logout() {
    if (logoutPending.current) { await logoutPending.current; return; }
    sessionChanged();
    clearSession();
    if (authUnavailable) return;
    const logoutMarker = `${Date.now()}-${Math.random()}`;
    const pending = locked(async () => {
      try {
        // Marker writes and cookie-changing requests share the same origin lock.
        updateMarker(logoutMarker);
      } catch {
        setStorageError(true);
        return false;
      }
      try {
        await api.logout();
        if (window.localStorage.getItem(markerKey) === logoutMarker) updateMarker(null);
        return true;
      } catch {
        setLogoutWarning(true);
        return false;
      }
    }).catch((error) => {
      if (error instanceof AuthUnavailableError) setLockError(true);
      try { updateMarker(logoutMarker); } catch { setStorageError(true); }
      setLogoutWarning(true);
      return false;
    }).finally(() => {
      if (logoutPending.current === pending) logoutPending.current = null;
    });
    logoutPending.current = pending;
    await pending;
  }
  return <AuthContext.Provider value={{ user, logoutWarning: logoutWarning || (markerPresent && !authUnavailable), authUnavailable, login, logout }}>{children}</AuthContext.Provider>;
}
export function useAuth() { const auth = useContext(AuthContext); if (!auth) throw new Error("Missing AuthProvider"); return auth; }
export function RequireAuth() { return useAuth().user ? <Outlet /> : <Navigate to="/login" replace />; }
export function RequireRole({ role }: { role: User["role"] }) { return useAuth().user?.role === role ? <Outlet /> : <Navigate to="/" replace />; }
