import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "../api";
import { EventTable, QueryState } from "../components/Shared";
export function EventsPage() {
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [deviceId, setDevice] = useState("");
  const [personId, setPerson] = useState("");
  const [result, setResult] = useState("");
  const [page, setPage] = useState(1);
  const params = new URLSearchParams({ page: String(page), pageSize: "50" });
  if (from) params.set("from", new Date(from).toISOString());
  if (to) params.set("to", new Date(to).toISOString());
  if (deviceId) params.set("deviceId", deviceId);
  if (personId) params.set("personId", personId);
  if (result) params.set("result", result);
  const events = useQuery({
    queryKey: ["events", params.toString()],
    queryFn: () => api.events(params),
  });
  const devices = useQuery({
    queryKey: ["devices", "events"],
    queryFn: () => api.devices(new URLSearchParams({ page: "1", pageSize: "100" })),
  });
  const persons = useQuery({
    queryKey: ["persons", "events"],
    queryFn: () => api.persons(new URLSearchParams({ page: "1", pageSize: "100" })),
  });
  return (
    <>
      <header className="page-head">
        <div>
          <h1>Actividad</h1>
          <p>Eventos registrados por las terminales</p>
        </div>
      </header>
      <section>
        <p>Los eventos están sin clasificar hasta verificar el firmware.</p>
        <QueryState
          loading={devices.isLoading || persons.isLoading}
          error={devices.error || persons.error}
          onRetry={() => {
            void devices.refetch();
            void persons.refetch();
          }}
        />
        <div className="form-grid filters">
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
          <label>
            Terminal
            <select
              value={deviceId}
              onChange={(e) => {
                setDevice(e.target.value);
                setPage(1);
              }}
            >
              <option value="">Todas</option>
              {devices.data?.devices.map((d) => (
                <option value={d.id} key={d.id}>
                  {d.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Persona
            <select
              value={personId}
              onChange={(e) => {
                setPerson(e.target.value);
                setPage(1);
              }}
            >
              <option value="">Todas</option>
              {persons.data?.persons.map((p) => (
                <option value={p.id} key={p.id}>
                  {p.firstName} {p.lastName}
                </option>
              ))}
            </select>
          </label>
          <label>
            Resultado
            <select
              value={result}
              onChange={(e) => {
                setResult(e.target.value);
                setPage(1);
              }}
            >
              <option value="">Todos</option>
              <option value="UNKNOWN">Sin clasificar</option>
            </select>
          </label>
        </div>
        <QueryState
          loading={events.isLoading}
          error={events.error}
          onRetry={() => void events.refetch()}
        />
        {events.data && (
          <>
            <EventTable events={events.data.events} />
            <div className="pagination">
              <button className="secondary" disabled={page <= 1} onClick={() => setPage(page - 1)}>
                Anterior
              </button>
              <span>
                Página {page} · {events.data.total} eventos
              </span>
              <button
                className="secondary"
                disabled={page * events.data.pageSize >= events.data.total}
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
