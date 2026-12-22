import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Navigate, Outlet } from "react-router-dom";
import { api, ApiError, onUnauthorized, sessionChanged, type User } from "./api";

const markerKey = "hikvision.logout-unconfirmed";
const intentKey = "hikvision.logout-attempt";
const outcomeKey = "hikvision.logout-outcome";
const authLock = "hikvision.auth-session";
const localEvent = "hikvision:logout-state";
const locksMessage =
  "Este navegador no permite bloqueos entre pestañas. Use un navegador compatible con Web Locks y HTTPS.";
const storageMessage =
  "No se puede usar el almacenamiento del navegador. La sesión anterior puede seguir activa. Habilítelo para gestionar la sesión de forma segura.";

type Auth = {
  user: User | null;
  logoutWarning: boolean;
  authUnavailable: string;
  login: (username: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
};
export class LogoutNotConfirmedError extends Error {}
export class AuthUnavailableError extends Error {}
const AuthContext = createContext<Auth | null>(null);

// Intent is written outside the lock and never deleted. Only the lock holder
// records an outcome. This also covers a new intent racing removeItem().
function logoutState() {
  const id = window.localStorage.getItem(intentKey);
  const outcome = window.localStorage.getItem(outcomeKey);
  const marker = window.localStorage.getItem(markerKey);
  const pending = id && outcome !== `ok:${id}` ? id : marker;
  return { id, pending, failed: !!pending && outcome === `failed:${pending}` };
}
function publish() {
  window.dispatchEvent(new Event(localEvent));
}
function checkStorage() {
  const probe = "hikvision.auth-storage-check";
  window.localStorage.setItem(probe, "1");
  window.localStorage.removeItem(probe);
}
function startLogout(id: string) {
  window.localStorage.setItem(intentKey, id);
  window.localStorage.setItem(markerKey, id);
  // Another tab can publish a newer intent between these two writes.
  const latest = window.localStorage.getItem(intentKey);
  if (latest && latest !== id && window.localStorage.getItem(markerKey) === id) {
    if (window.localStorage.getItem(outcomeKey) === `ok:${latest}`)
      window.localStorage.removeItem(markerKey);
    else window.localStorage.setItem(markerKey, latest);
  }
  publish();
}
function confirm(attempt: string | null) {
  if (logoutState().pending !== attempt) return null;
  if (attempt) window.localStorage.setItem(outcomeKey, `ok:${attempt}`);
  if (window.localStorage.getItem(markerKey) === attempt) window.localStorage.removeItem(markerKey);
  const current = logoutState();
  if (current.pending && !window.localStorage.getItem(markerKey)) {
    window.localStorage.setItem(markerKey, current.pending);
  }
  // Return the snapshot we checked. Even while we hold the lock, another
  // tab can write a new logout intent before login records the confirmed ID.
  const confirmed = current.pending ? null : current;
  publish();
  return confirmed;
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
  let rendered: ReturnType<typeof logoutState> | undefined;
  try {
    rendered = logoutState();
  } catch {
    /* fail closed below */
  }
  const markerPresent = !!rendered?.pending;
  const seen = useRef(rendered?.id);
  const loggedIn = useRef(false);
  const [blocked, setBlocked] = useState(markerPresent || !rendered);
  const [, refresh] = useState(0);
  const [storageError, setStorageError] = useState(!rendered);
  const [storageChecked, setStorageChecked] = useState(false);
  useEffect(() => {
    try {
      checkStorage();
    } catch {
      setStorageError(true);
    }
    setStorageChecked(true);
  }, []);
  const [lockError, setLockError] = useState(false);
  const storageUnavailable = storageError || !rendered;
  const locksUnavailable = lockError || !navigator.locks?.request;
  const authUnavailable = storageUnavailable
    ? storageMessage
    : locksUnavailable
      ? locksMessage
      : "";
  const query = useQuery({
    queryKey: ["me"],
    queryFn: async () => {
      const before = logoutState();
      if (before.pending) return { user: null };
      const result = await api.me();
      const after = logoutState();
      return after.pending || before.id !== after.id ? { user: null } : result;
    },
    retry: false,
    enabled: storageChecked && !blocked && !markerPresent && !storageUnavailable,
  });

  const clearSession = useCallback(() => {
    setBlocked(true);
    void client.cancelQueries();
    client.removeQueries({ predicate: (item) => item.queryKey[0] !== "me" });
    client.setQueryData(["me"], { user: null });
  }, [client]);
  useEffect(() => onUnauthorized(clearSession), [clearSession]);
  useEffect(() => {
    function changed(legacyStart = false) {
      try {
        const current = logoutState();
        // A completed logout can arrive after its marker was removed. Only
        // invalidate sessions older than that intent, never a subsequent login.
        if (
          current.pending ||
          current.id !== seen.current ||
          (legacyStart && !current.id && !loggedIn.current)
        ) {
          seen.current = current.id;
          sessionChanged();
          clearSession();
        }
        refresh((n) => n + 1);
      } catch {
        clearSession();
        setStorageError(true);
      }
    }
    function onStorage(event: StorageEvent) {
      if (
        event.key === markerKey ||
        event.key === intentKey ||
        event.key === outcomeKey ||
        event.key === null
      )
        changed(event.key === markerKey && event.newValue !== null);
    }
    function onLocal() {
      changed();
    }
    window.addEventListener("storage", onStorage);
    window.addEventListener(localEvent, onLocal);
    return () => {
      window.removeEventListener("storage", onStorage);
      window.removeEventListener(localEvent, onLocal);
    };
  }, [client, clearSession]);

  if (!storageChecked || (!blocked && !markerPresent && !storageUnavailable && query.isLoading))
    return <p className="state">Cargando sesión…</p>;
  if (
    !blocked &&
    !markerPresent &&
    !storageUnavailable &&
    query.error &&
    !(query.error instanceof ApiError && query.error.status === 401)
  )
    return (
      <p role="alert" className="state">
        No se pudo cargar la sesión. Compruebe la conexión y vuelva a intentar.{" "}
        <button onClick={() => query.refetch()}>Reintentar</button>
      </p>
    );
  const user =
    blocked ||
    markerPresent ||
    storageUnavailable ||
    (query.error instanceof ApiError && query.error.status === 401)
      ? null
      : (query.data?.user ?? null);

  async function login(username: string, password: string) {
    if (authUnavailable) throw new AuthUnavailableError(authUnavailable);
    if (logoutPending.current && !(await logoutPending.current))
      throw new LogoutNotConfirmedError();
    try {
      await locked(async () => {
        let markerBefore: string | null;
        try {
          const current = logoutState();
          markerBefore = current.pending;
          if (
            markerBefore &&
            (!current.failed || !rendered?.failed || rendered.pending !== markerBefore)
          ) {
            // A still-pending intent under the lock may belong to a closed tab.
            // Require a fresh submission after showing this unconfirmed outcome.
            if (!current.failed) window.localStorage.setItem(outcomeKey, `failed:${markerBefore}`);
            publish();
            throw new LogoutNotConfirmedError();
          }
          checkStorage();
        } catch (error) {
          if (error instanceof LogoutNotConfirmedError) throw error;
          clearSession();
          setStorageError(true);
          throw new AuthUnavailableError(storageMessage);
        }
        const result = await api.login(username, password);
        try {
          // A newer logout can start while this request holds the lock.
          const confirmed = confirm(markerBefore);
          if (!confirmed) {
            clearSession();
            throw new LogoutNotConfirmedError();
          }
          seen.current = confirmed.id;
          loggedIn.current = true;
        } catch (error) {
          if (error instanceof LogoutNotConfirmedError) throw error;
          clearSession();
          setStorageError(true);
          throw new AuthUnavailableError(storageMessage);
        }
        sessionChanged();
        client.setQueryData(["me"], result);
        setBlocked(false);
      });
    } catch (error) {
      if (error instanceof AuthUnavailableError && error.message === locksMessage) {
        clearSession();
        setLockError(true);
      }
      throw error;
    }
  }
  async function logout() {
    if (logoutPending.current) {
      await logoutPending.current;
      return;
    }
    sessionChanged();
    clearSession();
    const logoutMarker = crypto.randomUUID();
    try {
      startLogout(logoutMarker);
    } catch {
      setStorageError(true);
      return;
    }
    if (locksUnavailable) {
      // Sin Web Locks no se puede serializar el cierre entre pestañas: se limpia
      // la sesión local y se deja constancia del cierre no confirmado en el servidor.
      try {
        window.localStorage.setItem(outcomeKey, `failed:${logoutMarker}`);
      } catch {
        setStorageError(true);
      }
      publish();
      return;
    }
    const pending = locked(async () => {
      try {
        if (logoutState().pending !== logoutMarker) return false;
        try {
          await api.logout();
        } catch {
          if (logoutState().pending === logoutMarker) {
            window.localStorage.setItem(outcomeKey, `failed:${logoutMarker}`);
            publish();
          }
          return false;
        }
        return confirm(logoutMarker) !== null;
      } catch {
        setStorageError(true);
        return false;
      }
    })
      .catch((error) => {
        if (error instanceof AuthUnavailableError) setLockError(true);
        return false;
      })
      .finally(() => {
        if (logoutPending.current === pending) logoutPending.current = null;
      });
    logoutPending.current = pending;
    await pending;
  }
  return (
    <AuthContext.Provider
      value={{ user, logoutWarning: markerPresent, authUnavailable, login, logout }}
    >
      {children}
    </AuthContext.Provider>
  );
}
export function useAuth() {
  const auth = useContext(AuthContext);
  if (!auth) throw new Error("Missing AuthProvider");
  return auth;
}
export function RequireAuth() {
  return useAuth().user ? <Outlet /> : <Navigate to="/login" replace />;
}
export function RequireRole({ role }: { role: User["role"] }) {
  return useAuth().user?.role === role ? <Outlet /> : <Navigate to="/" replace />;
}
