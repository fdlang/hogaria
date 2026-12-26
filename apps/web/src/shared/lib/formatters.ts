/**
 * Locale-aware presentation helpers.
 */

const euro = new Intl.NumberFormat("es-ES", {
  style: "currency",
  currency: "EUR",
  useGrouping: false,
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

const groupThousands = (digits: string) =>
  digits.replace(/\B(?=(\d{3})+(?!\d))/g, ".");

export function formatMoney(amount: number | null | undefined): string {
  if (amount == null || !Number.isFinite(amount)) return "—";
  return euro
    .formatToParts(amount)
    .map(part => part.type === "integer" ? groupThousands(part.value) : part.value)
    .join("");
}

export function formatDate(iso: string | Date | null | undefined): string {
  if (!iso) return "—";
  const date = typeof iso === "string" ? new Date(iso) : iso;
  if (Number.isNaN(date.getTime())) return "—";
  const civilDate = typeof iso === "string" && /^\d{4}-\d{2}-\d{2}$/.test(iso);
  return date.toLocaleDateString("es-ES", { day: "2-digit", month: "2-digit", year: "numeric", ...(civilDate ? { timeZone: "UTC" } : {}) });
}

export function formatDateTime(iso: string | Date | null | undefined): string {
  if (!iso) return "—";
  const date = typeof iso === "string" ? new Date(iso) : iso;
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleString("es-ES");
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 ** 3)).toFixed(1)} GB`;
}
