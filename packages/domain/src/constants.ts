import type { Profesion } from "./entities/index.js";

// HOG-SEC-008. Límite técnico para cargas privadas por JSON con Base64.
// Vigente desde 2026-10-13. Revisar el 2027-01-13.
export const PRIVATE_UPLOAD_MAX_BYTES = 3 * 1024 * 1024;
export const PRIVATE_UPLOAD_LIMIT_LABEL = `3 MiB (${formatUploadBytes(PRIVATE_UPLOAD_MAX_BYTES)})`;
// HOG-SEC-008. El justificante original se envía directamente a Blob.
// Vigente desde 2026-12-26. Revisar el 2027-01-13.
export const EXPENSE_UPLOAD_MAX_BYTES = 5_000_000;
export const EXPENSE_UPLOAD_LIMIT_LABEL = `5 MB (${formatUploadBytes(EXPENSE_UPLOAD_MAX_BYTES)})`;
export const EXPENSE_UPLOAD_MIME_TYPES = ["image/jpeg", "image/png", "image/webp", "application/pdf"] as const;

export function formatUploadBytes(bytes: number): string {
  return `${new Intl.NumberFormat("es-ES").format(bytes)} bytes`;
}

export function privateUploadSizeError(bytes: number, limit: "standard" | "expense" = "standard"): string | null {
  if (!Number.isSafeInteger(bytes) || bytes < 1) return "El archivo está vacío o su tamaño no es válido.";
  const maximum = limit === "expense" ? EXPENSE_UPLOAD_MAX_BYTES : PRIVATE_UPLOAD_MAX_BYTES;
  if (bytes <= maximum) return null;
  return `El archivo pesa ${formatUploadBytes(bytes)}. El límite es de ${limit === "expense" ? EXPENSE_UPLOAD_LIMIT_LABEL : PRIVATE_UPLOAD_LIMIT_LABEL}.`;
}

export const PROJECT_TIPOS = ["Reforma integral", "Baño", "Cocina", "Pintura", "Electricidad", "Fontanería"] as const;
export const PROFESIONES: Record<Profesion, { value: Profesion; label: string; desc: string; color: string; icon: string }> = { albanil: { value: "albanil", label: "Albañil", desc: "Obra y albañilería", color: "#b45309", icon: "🧱" }, electricista: { value: "electricista", label: "Electricista", desc: "Instalaciones eléctricas", color: "#ca8a04", icon: "⚡" }, fontanero: { value: "fontanero", label: "Fontanero", desc: "Fontanería", color: "#0284c7", icon: "🔧" }, pintor: { value: "pintor", label: "Pintor", desc: "Pintura", color: "#9333ea", icon: "🎨" }, carpintero: { value: "carpintero", label: "Carpintero", desc: "Carpintería", color: "#92400e", icon: "🪚" }, reformista: { value: "reformista", label: "Reformista", desc: "Reformas integrales", color: "#15803d", icon: "🏠" } };
export const PROFESIONES_LIST = Object.values(PROFESIONES);
export type ProjectEstadoKey = "planificacion" | "en_curso" | "pausado" | "finalizado";
export const PROJECT_ESTADOS: Record<ProjectEstadoKey, { label: string; color: string; icon: string }> = { planificacion: { label: "Planificación", color: "#64748b", icon: "📋" }, en_curso: { label: "En curso", color: "#2563eb", icon: "🔨" }, pausado: { label: "Pausado", color: "#d97706", icon: "⏸" }, finalizado: { label: "Finalizado", color: "#16a34a", icon: "✓" } };
export const USER_ROLES = { admin: { label: "Administrador", color: "#7c3aed", icon: "⚙️" }, cliente: { label: "Cliente", color: "#2563eb", icon: "👤" }, profesional: { label: "Profesional", color: "#15803d", icon: "🛠" } };
