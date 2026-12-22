import { useState, type FormEvent } from "react";
import { Navigate } from "react-router-dom";
import { AuthUnavailableError, LogoutNotConfirmedError, useAuth } from "../auth";
export function LoginPage() {
  const { user, login, logoutWarning, authUnavailable } = useAuth();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  if (user) return <Navigate to="/" replace />;
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      await login(username, password);
    } catch (error) {
      if (!(error instanceof LogoutNotConfirmedError) && !(error instanceof AuthUnavailableError))
        setError("No se pudo iniciar sesión. Compruebe sus credenciales.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <main className="login">
      <div className="login-panel">
        <div className="brand">
          <span className="brand-mark">H</span>
          <strong>Control de acceso</strong>
        </div>
        <h1>Iniciar sesión</h1>
        <p>Consola interna de operaciones</p>
        {authUnavailable && <p role="alert">{authUnavailable}</p>}
        {logoutWarning && (
          <p role="alert">
            No se confirmó el cierre de sesión en el servidor. La sesión anterior puede seguir
            activa hasta que expire o vuelva a iniciar sesión.
            {!authUnavailable &&
              " Si su intento de acceso quedó pendiente, vuelva a pulsar Entrar para continuar."}
          </p>
        )}
        <form onSubmit={submit}>
          <label>
            Usuario
            <input
              autoComplete="username"
              required
              value={username}
              onChange={(e) => setUsername(e.target.value)}
            />
          </label>
          <label>
            Contraseña
            <input
              type="password"
              autoComplete="current-password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </label>
          {error && <p role="alert">{error}</p>}
          <button disabled={busy || !!authUnavailable}>Entrar</button>
        </form>
      </div>
    </main>
  );
}
