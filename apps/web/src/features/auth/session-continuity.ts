export const SESSION_RETURN_PATH_KEY = "rp_return_to";

const privateRoute = /^#\/(admin|cliente|profesional)(?:[/?]|$)/;

export function rememberSessionReturnPath(storage: Storage, path: string): void {
  try {
    if (privateRoute.test(path)) storage.setItem(SESSION_RETURN_PATH_KEY, path);
  } catch { /* Route restoration is best-effort; authentication must continue. */ }
}

export function consumeSessionReturnPath(storage: Storage, role: "admin" | "cliente" | "profesional"): string | null {
  try {
    const path = storage.getItem(SESSION_RETURN_PATH_KEY);
    storage.removeItem(SESSION_RETURN_PATH_KEY);
    return path && new RegExp(`^#/${role}(?:[/?]|$)`).test(path) ? path : null;
  } catch {
    return null;
  }
}
