import { useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { api, write } from "../api";
import { useAuth } from "../auth";
import { QueryState } from "../components/Shared";
import { SyncBadge } from "../components/SyncBadge";

const PAGE_SIZE = 50;

export function PersonsPage() {
  const { user } = useAuth();
  const client = useQueryClient();
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const params = new URLSearchParams({ page: String(page), pageSize: String(PAGE_SIZE) });
  if (search.trim()) params.set("q", search.trim());
  const persons = useQuery({
    queryKey: ["persons", params.toString()],
    queryFn: () => api.persons(params),
  });
  const sync = useQuery({ queryKey: ["pending"], queryFn: api.pending });
  const create = useMutation({
    mutationFn: (data: object) => write("/api/persons", "POST", data),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ["persons"] });
    },
  });

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const f = new FormData(form);
    create.mutate(
      {
        firstName: f.get("firstName"),
        lastName: f.get("lastName"),
        document: f.get("document") || null,
      },
      { onSuccess: () => form.reset() },
    );
  }

  const rows = persons.data?.persons ?? [];
  const filtered = rows.filter((p) =>
    `${p.firstName} ${p.lastName} ${p.document ?? ""} ${p.employeeNo}`
      .toLowerCase()
      .includes(search.toLowerCase()),
  );
  const meta = persons.data?.meta;
  const canNext = Boolean(meta && page * meta.pageSize < meta.total);

  return (
    <>
      <header className="page-head">
        <div>
          <h1>Personas</h1>
          <p>Identidades y acceso configurado</p>
        </div>
      </header>
      <section>
        <label className="search">
          Buscar persona
          <input
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
            placeholder="Nombre, documento o identificador"
          />
        </label>
        <QueryState
          loading={persons.isLoading || sync.isLoading}
          error={persons.error || sync.error}
          onRetry={() => {
            void persons.refetch();
            void sync.refetch();
          }}
        />
        {persons.data &&
          (filtered.length ? (
            <>
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Persona</th>
                      <th>Documento</th>
                      <th>Estado</th>
                      <th>Sincronización</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filtered.map((p) => {
                      const matches = sync.data?.syncs.filter((s) => s.personId === p.id) ?? [];
                      const status = matches.some((s) => s.status === "ERROR")
                        ? "ERROR"
                        : matches.some((s) => s.status === "PENDING")
                          ? "PENDING"
                          : undefined;
                      return (
                        <tr key={p.id}>
                          <td>
                            <Link to={`/persons/${p.id}`}>
                              {p.firstName} {p.lastName}
                            </Link>
                            <small className="sub mono">{p.employeeNo}</small>
                          </td>
                          <td>{p.document || "—"}</td>
                          <td>{p.active ? "Activa" : "Inactiva"}</td>
                          <td>
                            <SyncBadge status={status} />
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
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
                  Página {page} · {meta?.total ?? 0} personas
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
            <p className="empty">No hay personas que coincidan.</p>
          ))}
      </section>
      {user?.role !== "VIEWER" && (
        <section>
          <h2>Crear persona</h2>
          <form className="form-grid" onSubmit={submit}>
            <label>
              Nombre
              <input name="firstName" required />
            </label>
            <label>
              Apellido
              <input name="lastName" required />
            </label>
            <label>
              Documento
              <input name="document" />
            </label>
            <button disabled={create.isPending}>Guardar persona</button>
          </form>
          {create.isError && (
            <p role="alert">
              No se pudo guardar la persona. Revise los datos e inténtelo de nuevo.
            </p>
          )}
        </section>
      )}
    </>
  );
}
