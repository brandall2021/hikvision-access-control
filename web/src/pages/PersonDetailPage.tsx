import { useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useParams } from "react-router-dom";
import { api, write, type Schedule } from "../api";
import { useAuth } from "../auth";
import { EventTable, QueryState } from "../components/Shared";
import { SyncBadge, SyncBlocked } from "../components/SyncBadge";
const days = ["Dom", "Lun", "Mar", "Mié", "Jue", "Vie", "Sáb"];
const windows = (schedule: Schedule) =>
  schedule.windows.map((w) => `${days[w.dayOfWeek]} ${w.startTime}–${w.endTime}`).join(", ");
export function PersonDetailPage() {
  const id = useParams().id!;
  const { user } = useAuth();
  const canEdit = user?.role !== "VIEWER";
  const client = useQueryClient();
  const [scheduleError, setScheduleError] = useState("");
  const person = useQuery({ queryKey: ["person", id], queryFn: () => api.person(id) });
  const devices = useQuery({
    queryKey: ["devices", "detail"],
    queryFn: () => api.devices(new URLSearchParams({ page: "1", pageSize: "100" })),
  });
  const schedules = useQuery({ queryKey: ["schedules"], queryFn: api.schedules });
  const pending = useQuery({ queryKey: ["pending"], queryFn: api.pending });
  const events = useQuery({
    queryKey: ["person-events", id],
    queryFn: () => api.events(new URLSearchParams({ personId: id, pageSize: "10" })),
  });
  const action = useMutation({
    mutationFn: ({ path, method, data }: { path: string; method: string; data?: object }) =>
      write(path, method, data),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ["person", id] });
      void client.invalidateQueries({ queryKey: ["pending"] });
    },
  });
  const base = `/api/persons/${id}`;
  function edit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    action.mutate({
      path: base,
      method: "PUT",
      data: {
        firstName: f.get("firstName"),
        lastName: f.get("lastName"),
        document: f.get("document") || null,
        active: f.get("active") === "on",
      },
    });
  }
  function addCard(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const f = new FormData(form);
    action.mutate(
      { path: `${base}/cards`, method: "POST", data: { cardNo: f.get("cardNo") } },
      { onSuccess: () => form.reset() },
    );
  }
  function addRule(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    action.mutate({
      path: `${base}/access-rules`,
      method: "POST",
      data: { deviceId: f.get("deviceId"), scheduleId: f.get("scheduleId") },
    });
  }
  function addSchedule(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const f = new FormData(form);
    const selected = f.getAll("day");
    if (!selected.length) {
      setScheduleError("Seleccione al menos un día para el horario.");
      return;
    }
    setScheduleError("");
    action.mutate(
      {
        path: "/api/schedules",
        method: "POST",
        data: {
          name: f.get("name"),
          windows: selected.map((day) => ({
            dayOfWeek: Number(day),
            startTime: f.get("startTime"),
            endTime: f.get("endTime"),
          })),
        },
      },
      {
        onSuccess: () => {
          form.reset();
          void client.invalidateQueries({ queryKey: ["schedules"] });
        },
      },
    );
  }
  const p = person.data?.person;
  return (
    <>
      <Link to="/persons">Volver a personas</Link>
      <QueryState
        loading={person.isLoading}
        error={person.error}
        onRetry={() => void person.refetch()}
      />
      {p && (
        <>
          <header className="page-head">
            <div>
              <h1>
                {p.firstName} {p.lastName}
              </h1>
              <p className="mono">{p.employeeNo}</p>
            </div>
            <SyncBlocked />
          </header>
          {action.isError && (
            <p role="alert">No se pudo guardar el cambio. Revise los datos e inténtelo de nuevo.</p>
          )}
          <section>
            <h2>Datos de la persona</h2>
            {canEdit ? (
              <form className="form-grid" key={p.id} onSubmit={edit}>
                <label>
                  Nombre
                  <input name="firstName" defaultValue={p.firstName} required />
                </label>
                <label>
                  Apellido
                  <input name="lastName" defaultValue={p.lastName} required />
                </label>
                <label>
                  Documento
                  <input name="document" defaultValue={p.document || ""} />
                </label>
                <label className="check">
                  <input type="checkbox" name="active" defaultChecked={p.active} /> Activa
                </label>
                <button disabled={action.isPending}>Guardar datos</button>
              </form>
            ) : (
              <p>
                {p.document || "Sin documento"} · {p.active ? "Activa" : "Inactiva"}
              </p>
            )}
          </section>
          <section>
            <h2>Tarjetas configuradas</h2>
            {p.cards.filter((c) => c.active).length ? (
              <ul className="record-list">
                {p.cards
                  .filter((c) => c.active)
                  .map((c) => (
                    <li key={c.id}>
                      <span className="mono">{c.cardNo}</span>
                      {canEdit && (
                        <button
                          className="secondary"
                          onClick={() =>
                            action.mutate({ path: `${base}/cards/${c.id}`, method: "DELETE" })
                          }
                        >
                          Quitar de configuración
                        </button>
                      )}
                    </li>
                  ))}
              </ul>
            ) : (
              <p className="empty">Sin tarjetas configuradas.</p>
            )}
            {canEdit && (
              <form className="inline-form" onSubmit={addCard}>
                <label>
                  Número de tarjeta
                  <input name="cardNo" required />
                </label>
                <button disabled={action.isPending}>Agregar tarjeta</button>
              </form>
            )}
          </section>
          <section>
            <h2>Acceso configurado</h2>
            <p>
              Estas asignaciones expresan la configuración deseada; no confirman acceso en las
              puertas.
            </p>
            {!p.active && (
              <p>
                Persona inactiva: sin acceso efectivo configurado. La revocación física no está
                confirmada.
              </p>
            )}
            <QueryState
              loading={pending.isLoading}
              error={pending.error}
              onRetry={() => void pending.refetch()}
            />
            {p.accessRules.length ? (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Terminal</th>
                      <th>Horario</th>
                      <th>Días y horas</th>
                      <th>Estado de asignación</th>
                      <th>Sincronización</th>
                      {canEdit && <th>Acción</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {p.accessRules.map((r) => (
                      <tr key={r.id}>
                        <td>{r.device.name}</td>
                        <td>{r.schedule.name}</td>
                        <td>{windows(r.schedule)}</td>
                        <td>
                          {r.enabled
                            ? p.active
                              ? "Configurada"
                              : "Sin efecto: persona inactiva"
                            : "Asignación retirada; revocación no confirmada"}
                        </td>
                        <td>
                          <SyncBadge
                            status={
                              pending.data?.syncs.find(
                                (s) => s.personId === id && s.deviceId === r.deviceId,
                              )?.status
                            }
                          />
                        </td>
                        {canEdit && (
                          <td>
                            {r.enabled && (
                              <button
                                className="secondary"
                                onClick={() =>
                                  action.mutate({
                                    path: `${base}/access-rules/${r.id}`,
                                    method: "DELETE",
                                  })
                                }
                              >
                                Quitar asignación
                              </button>
                            )}
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="empty">Sin asignaciones configuradas.</p>
            )}
            {canEdit && (
              <>
                <QueryState
                  loading={devices.isLoading || schedules.isLoading}
                  error={devices.error || schedules.error}
                  onRetry={() => {
                    void devices.refetch();
                    void schedules.refetch();
                  }}
                />
                {devices.data && schedules.data && (
                  <form className="inline-form" onSubmit={addRule}>
                    <label>
                      Terminal
                      <select name="deviceId" required defaultValue="">
                        <option value="" disabled>
                          Seleccionar
                        </option>
                        {devices.data.devices.map((d) => (
                          <option key={d.id} value={d.id}>
                            {d.name}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label>
                      Horario
                      <select name="scheduleId" required defaultValue="">
                        <option value="" disabled>
                          Seleccionar
                        </option>
                        {schedules.data.schedules.map((s) => (
                          <option key={s.id} value={s.id}>
                            {s.name}: {windows(s)}
                          </option>
                        ))}
                      </select>
                    </label>
                    <button disabled={action.isPending}>Guardar asignación</button>
                  </form>
                )}
                <details>
                  <summary>Crear horario</summary>
                  <form className="form-grid" onSubmit={addSchedule}>
                    <label>
                      Nombre del horario
                      <input name="name" required />
                    </label>
                    <label>
                      Desde
                      <input name="startTime" type="time" required />
                    </label>
                    <label>
                      Hasta
                      <input name="endTime" type="time" required />
                    </label>
                    <fieldset>
                      <legend>Días (seleccione al menos uno)</legend>
                      {days.map((day, i) => (
                        <label className="check" key={day}>
                          <input type="checkbox" name="day" value={i} />
                          {day}
                        </label>
                      ))}
                    </fieldset>
                    <button disabled={action.isPending}>Crear horario</button>
                    {scheduleError && <p role="alert">{scheduleError}</p>}
                  </form>
                </details>
              </>
            )}
          </section>
          <section>
            <h2>Actividad reciente</h2>
            <QueryState
              loading={events.isLoading}
              error={events.error}
              onRetry={() => void events.refetch()}
            />
            {events.data && <EventTable events={events.data.events} />}
          </section>
        </>
      )}
    </>
  );
}
