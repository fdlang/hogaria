export const EXPENSE_CAPTURE_STATUSES = [
  "pending_analysis",
  "processing",
  "review_required",
  "approved",
  "rejected",
  "failed",
] as const;

export type ExpenseCaptureStatus = typeof EXPENSE_CAPTURE_STATUSES[number];

export const EXPENSE_CATEGORIES = [
  "materials",
  "tools",
  "fuel",
  "professional_services",
  "transport",
  "other",
] as const;

export type ExpenseCategory = typeof EXPENSE_CATEGORIES[number];
export const EXPENSE_CATEGORY_LABELS: Record<ExpenseCategory, string> = {
  materials: "Materiales", tools: "Herramientas", fuel: "Combustible",
  professional_services: "Profesionales", transport: "Transporte", other: "Otros",
};
export const MAX_EXPENSE_CATEGORY_LENGTH = 80;

/** HOG-FIN-012. Reviewed expenses may introduce reusable categories. Business
 * origin: administrative classification. Effective 2026-12-26, review 2027-03-23. */
export function normalizeExpenseCategory(value: unknown): string | null {
  if (typeof value !== "string" || /[\p{C}]/u.test(value)) return null;
  const name = value.normalize("NFC").trim().replace(/\s+/g, " ");
  return name.length > 0 && name.length <= MAX_EXPENSE_CATEGORY_LENGTH ? name : null;
}

export const expenseCategoryKey = (name: string) => name.toLocaleLowerCase("es");

/** HOG-FIN-013. Business origin: reuse internal classifications between reviewed
 * expenses and approved costs. Effective 2026-12-26; review 2027-03-23. */
export function expenseCategoryDirectory(reviewed: readonly string[], planned: readonly string[]) {
  const names = new Map<string, string>(EXPENSE_CATEGORIES.map(value => [value, value]));
  for (const value of EXPENSE_CATEGORIES) names.set(expenseCategoryKey(EXPENSE_CATEGORY_LABELS[value]), value);
  for (const source of [reviewed, planned]) {
    for (const raw of [...source].sort((a, b) => a.localeCompare(b, "es"))) {
      const name = normalizeExpenseCategory(raw);
      if (name && !names.has(expenseCategoryKey(name))) names.set(expenseCategoryKey(name), name);
    }
  }
  return names;
}

export interface ExpenseReviewLine {
  description: string;
  category: string;
  grossCents: number;
  taxCents?: number;
}
export interface ExpenseSuggestion {
  supplierName: string | null;
  documentKind: "supplier_invoice" | "expense_receipt" | null;
  baseCents: number | null;
  taxCents: number | null;
  grossCents: number | null;
  lines: Array<Omit<ExpenseReviewLine, "grossCents" | "category" | "taxCents"> & { grossCents: number | null; category: ExpenseCategory }>;
}

/** HOG-FIN-015. Internal cost attribution from reviewed amounts. Business
 * origin, effective 2026-12-26, review 2027-03-26. */
export function reconcileExpenseReview(lines: readonly ExpenseReviewLine[], baseCents: number, taxCents: number): number {
  const gross = expenseReviewTotal(lines);
  if (!Number.isSafeInteger(baseCents) || baseCents < 0 || !Number.isSafeInteger(taxCents) || taxCents < 0 ||
      baseCents + taxCents !== gross) throw new RangeError("Los conceptos deben sumar la base más el IVA del documento");
  if (lines.some(line => line.taxCents !== undefined)) {
    let lineTax = 0;
    for (const [index, line] of lines.entries()) {
      if (line.taxCents === undefined || !Number.isSafeInteger(line.taxCents) || line.taxCents < 0 || line.taxCents > line.grossCents) {
        throw new RangeError(`Concepto ${index + 1}: indica un IVA entre cero y su importe con IVA`);
      }
      lineTax += line.taxCents;
    }
    if (lineTax !== taxCents) throw new RangeError("El IVA de los conceptos debe sumar el IVA del documento");
  }
  return gross;
}

export function expenseNetCosts(baseCents: number, taxCents: number, lines: readonly ExpenseReviewLine[]) {
  const categories = new Map<string, string>();
  for (const line of lines) {
    const category = normalizeExpenseCategory(line?.category);
    if (category) categories.set(expenseCategoryKey(category), category);
  }
  const fallback = [{ category: categories.size === 1 && lines.every(line => normalizeExpenseCategory(line?.category))
    ? [...categories.values()][0]! : null, cents: baseCents }];
  if (!lines.length || !lines.every(line => line?.taxCents !== undefined)) return fallback;
  try { reconcileExpenseReview(lines, baseCents, taxCents); }
  catch { return fallback; }
  return lines.map(line => ({ category: line.category, cents: line.grossCents - line.taxCents! }));
}

/** HOG-FIN-018. Business origin: complete a confirmed expense classification
 * using its original amounts. Effective 2026-12-26; review 2027-03-26. */
export function validateExpenseReclassification(lines: readonly ExpenseReviewLine[], baseCents: number, taxCents: number) {
  if (lines.some(line => line.taxCents === undefined)) throw new RangeError("Introduce el IVA de cada concepto, incluido cero cuando corresponda");
  reconcileExpenseReview(lines, baseCents, taxCents);
}

/** HOG-FIN-012. Reviewed line amounts must reconcile with the original total. */
export function expenseReviewTotal(lines: readonly ExpenseReviewLine[]): number {
  if (lines.length < 1 || lines.length > 100) throw new RangeError("Introduce entre 1 y 100 conceptos");
  let total = 0;
  for (const line of lines) {
    if (!line.description.trim() || line.description.length > 240 || !normalizeExpenseCategory(line.category)
      || !Number.isSafeInteger(line.grossCents) || line.grossCents <= 0) throw new RangeError("Concepto de gasto inválido");
    total += line.grossCents;
    if (!Number.isSafeInteger(total)) throw new RangeError("Total de gasto fuera de rango");
  }
  return total;
}

export interface ExpenseCapture {
  id: string;
  projectId: number;
  fileId: number;
  contentSha256: string;
  status: ExpenseCaptureStatus;
  category: ExpenseCategory | null;
  documentKind: "supplier_invoice" | "expense_receipt" | null;
  supplierName: string | null;
  documentNumber: string | null;
  issuedOn: string | null;
  baseCents: number | null;
  taxCents: number | null;
  grossCents: number | null;
  confidenceBasisPoints: number | null;
  obligationId: string | null;
  revision: number;
  createdBy: number;
  reviewedBy: number | null;
  reviewedAt: string | null;
  rejectionReason: string | null;
  reviewLines: ExpenseReviewLine[];
  createdAt: string;
  updatedAt: string;
}

const transitions: Readonly<Record<ExpenseCaptureStatus, readonly ExpenseCaptureStatus[]>> = {
  pending_analysis: ["processing", "review_required", "rejected"],
  processing: ["review_required", "failed"],
  review_required: ["approved", "rejected", "pending_analysis"],
  approved: [],
  rejected: [],
  failed: ["pending_analysis", "rejected"],
};

/**
 * Business rule HOG-FIN-012: automated extraction only prepares a proposal;
 * an administrator must review it before it can create an accounting record.
 * Origin: security and accounting control. Assumption: OCR/AI output is
 * probabilistic and cannot be treated as source-of-truth. Valid from
 * 2026-12-23. Next review: 2027-03-23 (accounting adviser validation pending).
 */
export const canTransitionExpenseCapture = (from: ExpenseCaptureStatus, to: ExpenseCaptureStatus): boolean =>
  from === to || transitions[from].includes(to);

export function isExpenseCaptureHash(value: string): boolean {
  return /^[a-f0-9]{64}$/.test(value);
}
