import { useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, write, type User } from "../api";
import { useAuth } from "../auth";
import { QueryState } from "../components/Shared";

const PAGE_SIZE = 50;

export function UsersPage() {
  const { user: current } = useAuth();
  const client = useQueryClient();
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [ownUserFeedback, setOwnUserFeedback] = useState("");
  const params = new URLSearchParams({ page: String(page), pageSize: String(PAGE_SIZE) });
  if (search.trim()) params.set("q", search.trim());
  const users = useQuery({
    queryKey: ["users", params.toString()],
    queryFn: () => api.users(params),
  });
  const change = useMutation({
    mutationFn: ({ id, data }: { id?: string; data: object }) =>
      write(id ? `/api/users/${id}` : "/api/users", id ? "PATCH" : "POST", data),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ["users"] });
    },
  });

  function create(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const f = new FormData(form);
    change.mutate(
      {
        data: {
          name: f.get("name"),
          username: f.get("username"),
          password: f.get("password"),
          role: f.get("role"),
        },
      },
      { onSuccess: () => form.reset() },
    );
  }

  function update(e: FormEvent<HTMLFormElement>, user: User) {
    e.preventDefault();
    setOwnUserFeedback("");
    const form = e.currentTarget;
    const f = new FormData(form);
    const password = String(f.get("password") || "");
    if (user.id === current?.id && !password) {
      setOwnUserFeedback("Para guardar su propia cuenta, ingrese una nueva contraseña.");
      return;
    }
    change.mutate(
      {
        id: user.id,
        data: {
          ...(user.id !== current?.id
            ? { role: f.get("role"), active: f.get("active") === "on" }
            : {}),
          ...(password ? { password } : {}),
        },
      },
      {
        onSuccess: () => {
          const input = form.elements.namedItem("password") as HTMLInputElement;
          input.value = "";
        },
      },
    );
  }

  const meta = users.data?.meta;
  const canNext = Boolean(meta && page * meta.pageSize < meta.total);

  return (
    <>
      <header className="page-head">
        <div>
          <h1>Usuarios</h1>
          <p>Roles y acceso a la consola</p>
        </div>
      </header>
      <section>
        <label className="search">
          Buscar usuario
          <input
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
            placeholder="Nombre o usuario"
          />
        </label>
        <QueryState
          loading={users.isLoading}
          error={users.error}
          onRetry={() => void users.refetch()}
        />
        {change.isError && <p role="alert">No se pudo guardar el usuario. Revise los datos.</p>}
        {ownUserFeedback && <p role="status">{ownUserFeedback}</p>}
        {users.data &&
          (users.data.users.length ? (
            <>
              {users.data.users.map((u) => (
                <form className="user-row" onSubmit={(e) => update(e, u)} key={u.id}>
                  <div>
                    <strong>{u.name}</strong>
                    <small className="sub">{u.username}</small>
                  </div>
                  <label>
                    Rol
                    <select name="role" defaultValue={u.role} disabled={u.id === current?.id}>
                      <option value="ADMIN">Administrador</option>
                      <option value="OPERATOR">Operador</option>
                      <option value="VIEWER">Visor</option>
                    </select>
                  </label>
                  <label className="check">
                    <input
                      type="checkbox"
                      name="active"
                      defaultChecked={u.active}
                      disabled={u.id === current?.id}
                    />{" "}
                    Activo
                  </label>
                  <label>
                    Nueva contraseña
                    <input
                      type="password"
                      name="password"
                      minLength={6}
                      autoComplete="new-password"
                    />
                  </label>
                  <button disabled={change.isPending}>Guardar</button>
                </form>
              ))}
              <div className="pagination">
                <button
                  className="secondary"
                  disabled={page <= 1}
                  onClick={() => setPage((p) => p - 1)}
                >
                  Anterior
                </button>
                <span>
                  Página {page} · {meta?.total ?? 0} usuarios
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
            <p className="empty">No hay usuarios que coincidan.</p>
          ))}
      </section>
      <section>
        <h2>Crear usuario</h2>
        <form className="form-grid" onSubmit={create}>
          <label>
            Nombre
            <input name="name" required />
          </label>
          <label>
            Usuario
            <input name="username" required />
          </label>
          <label>
            Contraseña
            <input
              name="password"
              type="password"
              minLength={6}
              required
              autoComplete="new-password"
            />
          </label>
          <label>
            Rol
            <select name="role" defaultValue="VIEWER">
              <option value="ADMIN">Administrador</option>
              <option value="OPERATOR">Operador</option>
              <option value="VIEWER">Visor</option>
            </select>
          </label>
          <button disabled={change.isPending}>Crear usuario</button>
        </form>
      </section>
    </>
  );
}
