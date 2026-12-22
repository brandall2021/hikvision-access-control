import { useQuery } from "@tanstack/react-query";
import { api } from "../api";
import { dateTime, QueryState } from "../components/Shared";
export function DashboardPage() {
  const devices = useQuery({
    queryKey: ["devices", "dashboard"],
    queryFn: () => api.devices(new URLSearchParams({ page: "1", pageSize: "100" })),
  });
  const summary = useQuery({ queryKey: ["summary"], queryFn: api.summary });
  return (
    <>
      <header className="page-head">
        <div>
          <h1>Resumen</h1>
          <p>Estado de terminales y actividad reciente</p>
        </div>
      </header>
      <section>
        <div className="section-head">
          <h2>Terminales</h2>
          <span>{devices.data?.meta.total ?? "—"} registrados</span>
        </div>
        <QueryState
          loading={devices.isLoading}
          error={devices.error}
          onRetry={() => void devices.refetch()}
        />
        {devices.data && (
          <div className="terminal-strip">
            {devices.data.devices.length ? (
              devices.data.devices.map((d) => (
                <article className="terminal" key={d.id}>
                  <strong>{d.name}</strong>
                  <span>{d.enabled ? "Habilitado" : "Deshabilitado"}</span>
                  <small>Última conexión: {dateTime(d.lastSeenAt)}</small>
                  <small>Última sincronización: {dateTime(d.lastSyncAt)}</small>
                  {d.lastError && <small className="error">Error: {d.lastError}</small>}
                </article>
              ))
            ) : (
              <p className="empty">No hay terminales configurados.</p>
            )}
          </div>
        )}
      </section>
      <section>
        <h2>Actividad de las últimas 24 horas</h2>
        <QueryState
          loading={summary.isLoading}
          error={summary.error}
          onRetry={() => void summary.refetch()}
        />
        {summary.data && (
          <div className="summary">
            <strong>{summary.data.total}</strong>
            <span>eventos sin clasificar</span>
          </div>
        )}
        <p>La clasificación de eventos está pendiente de verificación del firmware.</p>
      </section>
    </>
  );
}
