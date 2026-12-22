/**
 * Auth store — single source of truth for session state.
 * Plain pub/sub; swap for Zustand/Redux/Jotai without touching consumers.
 */

import { ApiClient } from "@/shared/lib/api-client";
import { ApiContractError, isRecord } from "@/shared/lib/contracts";

export interface AuthUser {
  id: number;
  email: string;
  nombre: string;
  rol: "admin" | "cliente" | "profesional";
  profesion?: string | null;
  activo: boolean;
}

const authUser = (value: unknown, resource: string): AuthUser => {
  if (!isRecord(value) || !Number.isSafeInteger(value.id) || typeof value.email !== "string" ||
      typeof value.nombre !== "string" || !["admin", "cliente", "profesional"].includes(String(value.rol)) ||
      typeof value.activo !== "boolean" || !(value.profesion === undefined || value.profesion === null || typeof value.profesion === "string"))
    throw new ApiContractError(resource);
  return value as unknown as AuthUser;
};

const loginResponse = (value: unknown): { user: AuthUser; token: string; expiresAt: number } => {
  if (!isRecord(value) || typeof value.token !== "string" ||
      typeof value.expiresAt !== "number" || !Number.isFinite(value.expiresAt) || value.expiresAt <= Date.now())
    throw new ApiContractError("el inicio de sesión");
  return { user: authUser(value.user, "el inicio de sesión"), token: value.token, expiresAt: value.expiresAt };
};

export interface AuthState {
  status: "idle" | "authenticating" | "authenticated" | "unauthenticated" | "restoring";
  user: AuthUser | null;
  error: string | null;
  expiresAt: number | null;
  expiringSoon: boolean;
  sessionEndReason: "expired" | null;
}

type Listener = (state: AuthState) => void;

export class AuthStore {
  private state: AuthState = { status: "idle", user: null, error: null, expiresAt: null, expiringSoon: false, sessionEndReason: null };
  private listeners = new Set<Listener>();
  private expiryTimer: ReturnType<typeof setTimeout> | null = null;
  private expiryWarningTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly api: ApiClient,
    private readonly storage: Storage = sessionStorage,
    private readonly onSessionExpired?: () => void,
  ) {
    // Inject ourselves into the client so it can notify us on 401
    // (the constructor option onUnauthorized is wired to AuthStore.signOut from app/bootstrap.ts)
  }

  getState(): AuthState { return this.state; }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private setState(patch: Partial<AuthState>): void {
    this.state = { ...this.state, ...patch };
    this.listeners.forEach(l => l(this.state));
  }

  async signIn(email: string, password: string): Promise<AuthUser | null> {
    this.setState({ status: "authenticating", error: null });
    try {
      const { user, token, expiresAt } = loginResponse(await this.api.post<unknown>("/auth/login", { email, password }));
      this.api.setToken(token);
      this.storage.setItem("rp_token", token);
      this.storage.setItem("rp_expires_at", String(expiresAt));
      this.scheduleExpiry(expiresAt);
      this.setState({ status: "authenticated", user, error: null, expiresAt, expiringSoon: expiresAt - Date.now() <= 120_000, sessionEndReason: null });
      return user;
    } catch (e) {
      const authError = e as { status?: number; message?: string };
      const msg = authError.status === 401
        ? "El email o la contraseña no son correctos."
        : authError.message ?? "No se ha podido iniciar sesión. Inténtalo de nuevo.";
      this.clearSession();
      this.setState({ status: "unauthenticated", user: null, error: msg, expiresAt: null, expiringSoon: false, sessionEndReason: null });
      return null;
    }
  }

  async restore(): Promise<void> {
    const token = this.storage.getItem("rp_token");
    if (!token) { this.setState({ status: "unauthenticated", expiresAt: null, expiringSoon: false, sessionEndReason: null }); return; }
    const storedExpiry = Number(this.storage.getItem("rp_expires_at"));
    if (Number.isFinite(storedExpiry) && storedExpiry > 0 && storedExpiry <= Date.now()) {
      this.expireSession();
      return;
    }
    this.setState({ status: "restoring" });
    this.api.setToken(token);
    try {
      const user = authUser(await this.api.get<unknown>("/auth/me"), "la sesión restaurada");
      if (Number.isFinite(storedExpiry) && storedExpiry > 0) this.scheduleExpiry(storedExpiry);
      this.setState({ status: "authenticated", user, error: null, expiresAt: Number.isFinite(storedExpiry) && storedExpiry > 0 ? storedExpiry : null, expiringSoon: Number.isFinite(storedExpiry) && storedExpiry > 0 && storedExpiry - Date.now() <= 120_000, sessionEndReason: null });
    } catch {
      if (this.state.status === "unauthenticated" && this.state.error) return;
      this.clearSession();
      this.setState({ status: "unauthenticated", user: null, expiresAt: null, expiringSoon: false, sessionEndReason: null });
    }
  }

  async signOut(): Promise<void> {
    try {
      if (this.storage.getItem("rp_token")) await this.api.post("/auth/logout", {});
    } catch {
      // Local cleanup is still required when the network is unavailable.
    }
    this.clearSession();
    this.setState({ status: "unauthenticated", user: null, error: null, expiresAt: null, expiringSoon: false, sessionEndReason: null });
  }

  expireSession(): void {
    if (this.state.sessionEndReason !== "expired") {
      try { this.onSessionExpired?.(); } catch { /* Session cleanup must not depend on route persistence. */ }
    }
    this.clearSession();
    this.setState({ status: "unauthenticated", user: null, error: "Tu sesión ha caducado. Inicia sesión de nuevo para continuar.", expiresAt: null, expiringSoon: false, sessionEndReason: "expired" });
  }

  private scheduleExpiry(expiresAt: number): void {
    if (this.expiryTimer) clearTimeout(this.expiryTimer);
    if (this.expiryWarningTimer) clearTimeout(this.expiryWarningTimer);
    const remaining = expiresAt - Date.now();
    if (remaining <= 0) { this.expireSession(); return; }
    const warningDelay = remaining - 120_000;
    if (warningDelay <= 0) this.setState({ expiringSoon: true });
    else this.expiryWarningTimer = setTimeout(() => this.setState({ expiringSoon: true }), warningDelay);
    this.expiryTimer = setTimeout(() => this.expireSession(), Math.min(remaining, 2_147_483_647));
  }

  private clearSession(): void {
    if (this.expiryTimer) clearTimeout(this.expiryTimer);
    if (this.expiryWarningTimer) clearTimeout(this.expiryWarningTimer);
    this.expiryTimer = null;
    this.expiryWarningTimer = null;
    this.storage.removeItem("rp_token");
    this.storage.removeItem("rp_expires_at");
    this.storage.removeItem("hogaria_sales_draft");
    this.api.setToken(null);
  }
}
