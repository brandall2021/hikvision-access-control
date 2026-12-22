import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "../api";
import { QueryState, dateTime } from "../components/Shared";

export function AuditPage() {
  const [entity, setEntity] = useState("");
  const [entityId, setEntityId] = useState("");
  const [actorUserId, setActorUserId] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [q, setQ] = useState("");
  const [page, setPage] = useState(1);
  const params = new URLSearchParams({ page: String(page), pageSize: "50" });
  if (entity) params.set("entity", entity);
  if (entityId) params.set("entityId", entityId);
  if (actorUserId) params.set("actorUserId", actorUserId);
  if (from) params.set("from", new Date(from).toISOString());
  if (to) params.set("to", new Date(to).toISOString());
  if (q) params.set("q", q);
  const audit = useQuery({
    queryKey: ["audit", params.toString()],
    queryFn: () => api.audit(params),
  });
  return (
    <>
      <header className="page-head">
        <div>
          <h1>Auditoría</h1>
          <p>Registro de operaciones sensibles</p>
        </div>
      </header>
      <section>
        <div className="form-grid filters">
          <label>
            Entidad
            <input
              value={entity}
              onChange={(e) => {
                setEntity(e.target.value);
                setPage(1);
              }}
            />
          </label>
          <label>
            ID entidad
            <input
              value={entityId}
              onChange={(e) => {
                setEntityId(e.target.value);
                setPage(1);
              }}
            />
          </label>
          <label>
            ID actor
            <input
              value={actorUserId}
              onChange={(e) => {
                setActorUserId(e.target.value);
                setPage(1);
              }}
            />
          </label>
          <label>
            Buscar
            <input
              value={q}
              onChange={(e) => {
                setQ(e.target.value);
                setPage(1);
              }}
            />
          </label>
          <label>
            Desde
            <input
              type="datetime-local"
              value={from}
              onChange={(e) => {
                setFrom(e.target.value);
                setPage(1);
              }}
            />
          </label>
          <label>
            Hasta
            <input
              type="datetime-local"
              value={to}
              onChange={(e) => {
                setTo(e.target.value);
                setPage(1);
              }}
            />
          </label>
        </div>
        <QueryState loading={audit.isLoading} error={audit.error} />
        {audit.data && (
          <>
            {audit.data.items.length ? (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Fecha</th>
                      <th>Actor</th>
                      <th>Acción</th>
                      <th>Entidad</th>
                      <th>Detalle</th>
                    </tr>
                  </thead>
                  <tbody>
                    {audit.data.items.map((item) => (
                      <tr key={item.id}>
                        <td className="mono">{dateTime(item.createdAt)}</td>
                        <td>{item.actorUser?.name || item.actorUser?.username || "Sistema"}</td>
                        <td className="mono">{item.action}</td>
                        <td>
                          {item.entity}
                          {item.entityId ? (
                            <small className="sub mono">{item.entityId}</small>
                          ) : null}
                        </td>
                        <td>
                          <pre className="mono">{JSON.stringify(item.detail ?? {}, null, 2)}</pre>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="empty">No hay registros de auditoría.</p>
            )}
            <div className="pagination">
              <button className="secondary" disabled={page <= 1} onClick={() => setPage(page - 1)}>
                Anterior
              </button>
              <span>
                Página {page} · {audit.data.meta.total} registros
              </span>
              <button
                className="secondary"
                disabled={page * audit.data.meta.pageSize >= audit.data.meta.total}
                onClick={() => setPage(page + 1)}
              >
                Siguiente
              </button>
            </div>
          </>
        )}
      </section>
    </>
  );
}
