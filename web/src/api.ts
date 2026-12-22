export type Role = "ADMIN" | "OPERATOR" | "VIEWER";
export type User = { id: string; name?: string; username: string; role: Role; active?: boolean };
export type Device = {
  id: string;
  name: string;
  location: string | null;
  ip: string;
  port: number;
  protocol: "HTTP" | "HTTPS";
  enabled: boolean;
  lastSeenAt: string | null;
  lastSyncAt: string | null;
  lastError: string | null;
};
export type Window = { dayOfWeek: number; startTime: string; endTime: string };
export type Schedule = { id: string; name: string; windows: Window[] };
export type Rule = {
  id: string;
  deviceId: string;
  scheduleId: string;
  enabled: boolean;
  device: Pick<Device, "id" | "name" | "location">;
  schedule: Schedule;
};
export type Person = {
  id: string;
  firstName: string;
  lastName: string;
  document: string | null;
  employeeNo: string;
  active: boolean;
  notes: string | null;
  cards: { id: string; cardNo: string; active: boolean }[];
  accessRules: Rule[];
};
export type Event = {
  id: string;
  eventTime: string;
  device: { name: string };
  person: { firstName: string; lastName: string } | null;
  cardNo: string | null;
};
export type EventPage = { events: Event[]; total: number; page: number; pageSize: number };
export type Sync = {
  personId: string;
  deviceId: string;
  status: "PENDING" | "ERROR";
  lastSyncAt: string | null;
  lastError: string | null;
};
export type PageMeta = { page: number; pageSize: number; total: number };
export type PersonPage = { persons: Person[]; meta: PageMeta };
export type DevicePage = { devices: Device[]; meta: PageMeta };
export type UserPage = { users: User[]; meta: PageMeta };
export type AuditActor = { id: string; username: string; name: string } | null;
export type AuditItem = {
  id: string;
  actorUserId: string | null;
  actorUser: AuditActor;
  action: string;
  entity: string;
  entityId: string | null;
  detail: unknown;
  createdAt: string;
};
export type AuditPage = { items: AuditItem[]; meta: PageMeta };
export type Notification = {
  id: string;
  type: string;
  title: string;
  body: string;
  entityType: string | null;
  entityId: string | null;
  read: boolean;
  createdAt: string;
};
export type NotificationPage = { items: Notification[]; meta: PageMeta; unreadCount: number };

export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
  ) {
    super(message);
  }
}
let sessionGeneration = 0;
export const authLock = "hikvision.auth-session";
const unauthorizedListeners = new Set<() => void>();
export function sessionChanged() {
  sessionGeneration++;
}
export function onUnauthorized(listener: () => void) {
  unauthorizedListeners.add(listener);
  return () => {
    unauthorizedListeners.delete(listener);
  };
}
export async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const generation = sessionGeneration;
  const send = () =>
    fetch(path, {
      ...init,
      credentials: "include",
      headers: { ...(init.body ? { "Content-Type": "application/json" } : {}), ...init.headers },
    });
  const method = (init.method ?? "GET").toUpperCase();
  const protectedWrite =
    method !== "GET" &&
    method !== "HEAD" &&
    path !== "/api/auth/login" &&
    path !== "/api/auth/logout";
  let response: Response;
  if (protectedWrite) {
    if (!navigator.locks?.request)
      throw new ApiError("Modo solo lectura: Web Locks no disponible", 0);
    let entered = false;
    try {
      response = await navigator.locks.request(authLock, { mode: "exclusive" }, () => {
        entered = true;
        if (sessionGeneration !== generation) throw new ApiError("La sesión cambió", 0);
        return send();
      });
    } catch (error) {
      if (!entered) throw new ApiError("Modo solo lectura: Web Locks no disponible", 0);
      throw error;
    }
  } else {
    response = await send();
  }
  if (response.status === 401 && path !== "/api/auth/login" && generation === sessionGeneration) {
    sessionChanged();
    unauthorizedListeners.forEach((listener) => listener());
  }
  let data: Record<string, unknown> = {};
  try {
    const parsed: unknown = await response.json();
    if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
      data = parsed as Record<string, unknown>;
    }
  } catch {
    /* cuerpo vacío, no JSON o no objeto */
  }
  if (!response.ok) {
    throw new ApiError(
      typeof data.error === "string" ? data.error : "Error de solicitud",
      response.status,
    );
  }
  return data as unknown as T;
}
export const write = <T>(path: string, method: string, data?: unknown) =>
  request<T>(path, { method, ...(data === undefined ? {} : { body: JSON.stringify(data) }) });
export const api = {
  me: () => request<{ user: User }>("/api/auth/me"),
  login: (username: string, password: string) =>
    write<{ user: User }>("/api/auth/login", "POST", { username, password }),
  logout: () => write("/api/auth/logout", "POST"),
  devices: (params: URLSearchParams = new URLSearchParams()) =>
    request<DevicePage>(`/api/devices?${params}`),
  persons: (params: URLSearchParams = new URLSearchParams()) =>
    request<PersonPage>(`/api/persons?${params}`),
  person: (id: string) => request<{ person: Person }>(`/api/persons/${id}`),
  schedules: () => request<{ schedules: Schedule[] }>("/api/schedules"),
  pending: () => request<{ syncs: Sync[] }>("/api/sync/pending"),
  events: (params: URLSearchParams) => request<EventPage>(`/api/events?${params}`),
  summary: () => request<{ total: number }>("/api/events/summary"),
  users: (params: URLSearchParams = new URLSearchParams()) =>
    request<UserPage>(`/api/users?${params}`),
  audit: (params: URLSearchParams) => request<AuditPage>(`/api/audit?${params}`),
  notifications: (params: URLSearchParams) =>
    request<NotificationPage>(`/api/notifications?${params}`),
  notificationRead: (id: string) => write<{ ok: boolean }>(`/api/notifications/${id}/read`, "POST"),
  notificationReadAll: () =>
    write<{ ok: boolean; updated: number }>("/api/notifications/read-all", "POST"),
};
