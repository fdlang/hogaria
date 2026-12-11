import { useState } from "react";
import { Button, Input } from "@/shared/ui";
import type { UsersApi } from "@/features/users/api/users.api";

const NEUTRAL_MESSAGE = "Si existe una cuenta activa con ese email, recibirás un enlace para crear una nueva contraseña.";

export function ForgotPasswordPage({ api }: { api: UsersApi }) {
  const [email, setEmail] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState(false);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setError("");
    if (!email.trim()) { setError("Introduce tu email."); return; }
    try {
      setSending(true);
      await api.requestPasswordReset(email.trim());
      setDone(true);
    } catch (cause) {
      const requestError = cause as { status?: number; message?: string } | null;
      setError(requestError?.status === 429 ? "Has solicitado demasiados enlaces. Espera antes de volver a intentarlo." : requestError?.message ?? "No se pudo procesar la solicitud. Inténtalo de nuevo.");
    } finally { setSending(false); }
  };

  return <section className="login-page">
    <div className="login-card" style={{ maxWidth: 420, margin: "0 auto", padding: 40, background: "#fffaf4", border: "1px solid #d8c4ad", borderRadius: 12 }}>
      <img src="/brand/hogaria-wordmark-480.png" alt="Hogaria Reformas Integrales" width="480" height="104" style={{ display: "block", width: 190, height: "auto", margin: "0 auto 28px" }} />
      <h1>Recuperar acceso</h1>
      {done ? <>
        <p role="status">{NEUTRAL_MESSAGE}</p>
        <p style={{ color: "#71685e", fontSize: 13 }}>El enlace es personal, de un solo uso y caduca automáticamente.</p>
        <Button onClick={() => { window.location.hash = "#/login"; }}>Volver al inicio de sesión</Button>
      </> : <form onSubmit={submit} noValidate>
        <p style={{ color: "#71685e" }}>Indica el email de tu cuenta y te enviaremos un enlace seguro.</p>
        {error && <p id="reset-error" role="alert" style={{ color: "#a43c32" }}>{error}</p>}
        <Input label="Email" type="email" autoComplete="email" required value={email} onChange={event => { setEmail(event.target.value); setError(""); }} aria-describedby={error ? "reset-error" : undefined} disabled={sending} />
        <Button type="submit" loading={sending} style={{ width: "100%" }}>Enviar enlace</Button>
        <Button type="button" variant="ghost" onClick={() => { window.location.hash = "#/login"; }} style={{ width: "100%", marginTop: 10 }} small>Volver al inicio de sesión</Button>
      </form>}
      <p style={{ marginTop: 20, fontSize: 12, textAlign: "center" }}><a href="#/privacidad">Información sobre privacidad</a></p>
    </div>
  </section>;
}
