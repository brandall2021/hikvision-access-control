import { useState, type FormEvent } from "react";
import { Navigate } from "react-router-dom";
import { useAuth } from "../auth";
export function LoginPage() {
  const { user, login } = useAuth(); const [username, setUsername] = useState(""); const [password, setPassword] = useState(""); const [error, setError] = useState(""); const [busy, setBusy] = useState(false);
  if (user) return <Navigate to="/" replace />;
  async function submit(e: FormEvent) { e.preventDefault(); setBusy(true); setError(""); try { await login(username, password); } catch { setError("No se pudo iniciar sesión. Compruebe sus credenciales."); } finally { setBusy(false); } }
  return <main className="login"><div className="login-panel"><div className="brand"><span className="brand-mark">H</span><strong>Control de acceso</strong></div><h1>Iniciar sesión</h1><p>Consola interna de operaciones</p><form onSubmit={submit}><label>Usuario<input autoComplete="username" required value={username} onChange={e => setUsername(e.target.value)} /></label><label>Contraseña<input type="password" autoComplete="current-password" required value={password} onChange={e => setPassword(e.target.value)} /></label>{error && <p role="alert">{error}</p>}<button disabled={busy}>Entrar</button></form></div></main>;
}
