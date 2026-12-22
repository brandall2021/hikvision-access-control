import type { Event } from "../api";
export function QueryState({
  loading,
  error,
  onRetry,
}: {
  loading: boolean;
  error: unknown;
  onRetry?: () => void;
}) {
  if (loading) return <p className="state">Cargando…</p>;
  if (error)
    return (
      <p className="state" role="alert">
        No se pudieron cargar los datos. Vuelva a intentar.
        {onRetry ? (
          <>
            {" "}
            <button type="button" className="secondary" onClick={onRetry}>
              Reintentar
            </button>
          </>
        ) : null}
      </p>
    );
  return null;
}
export const dateTime = (value: string | null | undefined) =>
  value ? new Date(value).toLocaleString("es") : "Sin datos";
export function EventTable({ events }: { events: Event[] }) {
  if (!events.length) return <p className="empty">No hay eventos para mostrar.</p>;
  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            <th>Fecha y hora</th>
            <th>Terminal</th>
            <th>Persona</th>
            <th>Tarjeta</th>
            <th>Resultado</th>
          </tr>
        </thead>
        <tbody>
          {events.map((event) => (
            <tr key={event.id}>
              <td className="mono">{dateTime(event.eventTime)}</td>
              <td>{event.device.name}</td>
              <td>
                {event.person
                  ? `${event.person.firstName} ${event.person.lastName}`
                  : "Sin identificar"}
              </td>
              <td className="mono">{event.cardNo || "—"}</td>
              <td>
                <span className="badge">Sin clasificar</span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
