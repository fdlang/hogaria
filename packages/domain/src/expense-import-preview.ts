// Business, 2026-12-27. Historical ledger entries require evidence before being
// recorded as cash. Review 2027-03-27 with administration and the accountant.
export interface ExpenseImportRow {
  originId?: string;
  row: number;
  reference: string;
  date: string | null;
  project: string;
  party: string;
  category: string;
  description: string;
  income: number;
  expense: number;
  tax: number | null;
  salesTax: number | null;
  reportedNet: number | null;
  notes: string;
  contract: string;
  code: string;
  issuer: string;
}

export type HistoricalImportDetails = Omit<ExpenseImportRow, "row" | "originId"> & { issue: string };
export interface HistoricalImportReview {
  originId: string;
  projectId: number;
  row: number;
  details: HistoricalImportDetails;
  status: "pending" | "created" | "linked";
  obligationId: string | null;
  movementId?: string | null;
  movementStatus?: "draft" | "confirmed" | "reversed" | null;
  draftMovement?: { occurredOn: string; method: string; partyName: string };
  movementNeedsReview?: boolean;
  reviewNote?: string | null;
  reviewedCategory?: string | null;
}

// Negocio. Identidad de exportación y coincidencias revisadas antes de escribir.
// Vigente desde 2026-12-27. Revisar 2027-03-27 con administración.
export function historicalImportOriginIsValid(id: string, row: number): boolean {
  return /^[\w.-]{1,80}:movimientos:[1-9]\d*$/.test(id) && Number(id.split(":").at(-1)) === row;
}
// Negocio. Vigente desde 2026-12-27. Revisar 2027-03-27.
export function historicalCashMatchAmount(row: Pick<ExpenseImportRow, "income" | "expense">): number | null {
  if (row.income > 0 && row.expense === 0) return row.income;
  if (row.expense < 0 && row.income === 0) return -row.expense;
  return null;
}

/** Negocio, a validar por gestor. Solo se registra un cobro o pago positivo cotejado.
 * Los ajustes negativos requieren clasificación. Vigente 2026-12-27. Revisar 2027-03-27. */
export function historicalCashDraft(row: Pick<ExpenseImportRow, "income" | "expense">) {
  if (row.income > 0 && row.expense === 0) return { direction: "inflow" as const, amountCents: row.income };
  if (row.expense > 0 && row.income === 0) return { direction: "outflow" as const, amountCents: row.expense };
  return null;
}

/** Negocio, a validar por gestor. La referencia del soporte puede ser un solo carácter.
 * El administrador también confirma que ha comprobado el movimiento y su soporte.
 * Vigente desde 2026-12-28. Revisar 2027-03-28. */
export const HISTORICAL_CASH_SUPPORT_MIN_LENGTH = 1;

export function expenseImportIssues(row: ExpenseImportRow): string[] {
  const issues: string[] = [];
  if (!row.date) issues.push("Fecha por confirmar");
  if (!row.party) issues.push("Contraparte por identificar");
  if (!row.project) issues.push("Obra por identificar");
  if (row.expense < 0 || row.income < 0) issues.push("Revisar devolución, cobro o ajuste");
  if (row.expense > 0 && row.tax === null) issues.push("IVA por cotejar con el documento");
  if (row.expense !== 0 && row.income !== 0) issues.push("Ingreso y gasto en la misma fila");
  return issues;
}

// Business, 2026-12-27. Matching produces candidates only. Amount and supplier
// alone cannot establish identity. Review 2027-03-27 with administration.
export function possibleExpenseMatch(row: ExpenseImportRow, capture: {
  supplierName: string | null; grossCents: number | null; taxCents: number | null; issuedOn: string | null;
}): boolean {
  const normalize = (name: string) => name.trim().normalize("NFD").replace(/\p{M}/gu, "").replace(/\s+/g, " ").toLowerCase();
  return row.expense > 0 && row.income === 0 && Boolean(row.party && capture.supplierName) &&
    normalize(row.party) === normalize(capture.supplierName ?? "") && row.expense === capture.grossCents &&
    (row.tax === null || capture.taxCents === null || row.tax === capture.taxCents) &&
    (!row.date || !capture.issuedOn || row.date === capture.issuedOn);
}

// Business, 2026-12-27. Only a positive expense with a coherent documented
// breakdown can seed an expense draft. Review 2027-03-27 with administration.
export function historicalExpenseDraftAmounts(row: ExpenseImportRow, reviewedTax = row.tax) {
  if (!row.date || !row.project || !row.party || row.income !== 0 || row.expense <= 0 ||
      reviewedTax === null || !Number.isSafeInteger(reviewedTax) || reviewedTax < 0 || reviewedTax >= row.expense) return null;
  return { baseCents: row.expense - reviewedTax, taxCents: reviewedTax };
}
