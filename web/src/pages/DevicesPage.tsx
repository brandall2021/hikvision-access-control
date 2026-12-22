import { useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, write, type Device } from "../api";
import { useAuth } from "../auth";
import { dateTime, QueryState } from "../components/Shared";
import { SyncBlocked } from "../components/SyncBadge";

const PAGE_SIZE = 50;

export function DevicesPage() {
  const { user } = useAuth();
  const client = useQueryClient();
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [editing, setEditing] = useState<Device | null>(null);
  const [testResult, setTestResult] = useState<{
    id: string;
    name: string;
    ok: boolean;
    error?: string;
  } | null>(null);
  const params = new URLSearchParams({ page: String(page), pageSize: String(PAGE_SIZE) });
  if (search.trim()) params.set("q", search.trim());
  const devices = useQuery({
    queryKey: ["devices", params.toString()],
    queryFn: () => api.devices(params),
  });
  const save = useMutation({
    mutationFn: ({ id, data }: { id?: string; data: object }) =>
      write(id ? `/api/devices/${id}` : "/api/devices", id ? "PATCH" : "POST", data),
    onSuccess: () => {
      setEditing(null);
      void client.invalidateQueries({ queryKey: ["devices"] });
    },
  });
  const test = useMutation({
    mutationFn: async (device: Device) => {
      const result = await write<{ ok: boolean; error?: string }>(
        `/api/devices/${device.id}/test-connection`,
        "POST",
      );
      return { id: device.id, name: device.name, ...result };
    },
    onSuccess: (result) => {
      setTestResult(result);
      void client.invalidateQueries({ queryKey: ["devices"] });
    },
  });

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const f = new FormData(form);
    const username = String(f.get("username") || "");
    const password = String(f.get("password") || "");
    const data = {
      name: f.get("name"),
      location: f.get("location") || null,
      ip: f.get("ip"),
      port: Number(f.get("port")),
      protocol: f.get("protocol"),
      enabled: f.get("enabled") === "on",
      ...(username ? { username } : {}),
      ...(password ? { password } : {}),
    };
    save.mutate({ id: editing?.id, data }, { onSuccess: () => form.reset() });
  }

  const meta = devices.data?.meta;
  const canNext = Boolean(meta && page * meta.pageSize < meta.total);

  return (
    <>
      <header className="page-head">
        <div>
          <h1>Dispositivos</h1>
          <p>Configuración y conexión de terminales</p>
        </div>
      </header>
      <section>
        <label className="search">
          Buscar dispositivo
          <input
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
            placeholder="Nombre, ubicación o IP"
          />
        </label>
        <QueryState
          loading={devices.isLoading}
          error={devices.error}
          onRetry={() => void devices.refetch()}
        />
        {devices.data &&
          (devices.data.devices.length ? (
            <>
              <div className="device-list">
                {devices.data.devices.map((d) => (
                  <article className="device-row" key={d.id}>
                    <div>
                      <h2>{d.name}</h2>
                      <p>
                        {d.location || "Sin ubicación"} ·{" "}
                        <span className="mono">
                          {d.ip}:{d.port}
                        </span>
                      </p>
                      <small>
                        Última conexión: {dateTime(d.lastSeenAt)}
                        <br />
                        Última sincronización: {dateTime(d.lastSyncAt)}
                        {d.lastError && (
                          <>
                            <br />
                            Error: {d.lastError}
                          </>
                        )}
                      </small>
                    </div>
                    <div className="device-actions">
                      {user?.role === "ADMIN" && (
                        <button className="secondary" onClick={() => setEditing(d)}>
                          Editar
                        </button>
                      )}
                      {user?.role !== "VIEWER" && (
                        <button
                          className="secondary"
                          disabled={test.isPending && test.variables?.id === d.id}
                          onClick={() => {
                            setTestResult(null);
                            test.mutate(d);
                          }}
                        >
                          Probar conexión
                        </button>
                      )}
                      <SyncBlocked />
                    </div>
                  </article>
                ))}
              </div>
              <div className="pagination">
                <button
                  className="secondary"
                  disabled={page <= 1}
                  onClick={() => setPage((p) => p - 1)}
                >
                  Anterior
                </button>
                <span>
                  Página {page} · {meta?.total ?? 0} dispositivos
                </span>
                <button
                  className="secondary"
                  disabled={!canNext}
                  onClick={() => setPage((p) => p + 1)}
                >
                  Siguiente
                </button>
              </div>
            </>
          ) : (
            <p className="empty">
              {search.trim()
                ? "No hay dispositivos que coincidan."
                : "No hay dispositivos configurados."}
            </p>
          ))}
        {testResult && (
          <p role="status">
            {testResult.ok
              ? `Conexión correcta con ${testResult.name}.`
              : `No se pudo conectar con ${testResult.name}: ${testResult.error || "error de conexión"}`}
          </p>
        )}
        {test.isError && <p role="alert">No se pudo probar la conexión.</p>}
      </section>
      {user?.role === "ADMIN" && (
        <section>
          <h2>{editing ? `Editar ${editing.name}` : "Agregar dispositivo"}</h2>
          <p>
            Las credenciales guardadas no se muestran.{" "}
            {editing ? "Deje los campos vacíos para conservarlas." : ""}
          </p>
          <form key={editing?.id || "new"} className="form-grid" onSubmit={submit}>
            <label>
              Nombre
              <input name="name" defaultValue={editing?.name} required />
            </label>
            <label>
              Ubicación
              <input name="location" defaultValue={editing?.location || ""} />
            </label>
            <label>
              Dirección IP
              <input name="ip" defaultValue={editing?.ip} required />
            </label>
            <label>
              Puerto
              <input
                name="port"
                type="number"
                min="1"
                max="65535"
                defaultValue={editing?.port || 80}
                required
              />
            </label>
            <label>
              Protocolo
              <select name="protocol" defaultValue={editing?.protocol || "HTTP"}>
                <option>HTTP</option>
                <option>HTTPS</option>
              </select>
            </label>
            <label>
              Usuario del dispositivo
              <input
                name="username"
                type="password"
                autoComplete="new-password"
                placeholder={editing ? "Configurado" : ""}
                required={!editing}
              />
            </label>
            <label>
              Contraseña del dispositivo
              <input
                name="password"
                type="password"
                autoComplete="new-password"
                placeholder={editing ? "Configurada" : ""}
                required={!editing}
              />
            </label>
            <label className="check">
              <input name="enabled" type="checkbox" defaultChecked={editing?.enabled ?? true} />{" "}
              Habilitado
            </label>
            <button disabled={save.isPending}>Guardar dispositivo</button>
            {editing && (
              <button type="button" className="secondary" onClick={() => setEditing(null)}>
                Cancelar edición
              </button>
            )}
          </form>
          {save.isError && <p role="alert">No se pudo guardar el dispositivo. Revise los datos.</p>}
        </section>
      )}
    </>
  );
}
