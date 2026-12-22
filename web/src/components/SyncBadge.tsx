import { useId } from "react";
export function SyncBadge({ status }: { status?: string }) {
  return (
    <span className="badge">
      {status === "ERROR"
        ? "Error de sincronización"
        : status === "PENDING"
          ? "Pendiente"
          : "Sin estado confirmado"}
    </span>
  );
}
export function SyncBlocked() {
  const id = useId();
  return (
    <div className="sync-action">
      <button type="button" disabled aria-describedby={id}>
        Sincronizar
      </button>
      <small id={id}>
        Sincronización bloqueada: la escritura en terminales aún no está habilitada.
      </small>
    </div>
  );
}
