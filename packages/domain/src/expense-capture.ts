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

export interface ExpenseReviewLine {
  description: string;
  category: ExpenseCategory;
  grossCents: number;
}
export interface ExpenseSuggestion {
  supplierName: string | null;
  documentKind: "supplier_invoice" | "expense_receipt" | null;
  baseCents: number | null;
  taxCents: number | null;
  grossCents: number | null;
  lines: Array<Omit<ExpenseReviewLine, "grossCents"> & { grossCents: number | null }>;
}

/** HOG-FIN-012. Reviewed line amounts must reconcile with the original total. */
export function expenseReviewTotal(lines: readonly ExpenseReviewLine[]): number {
  if (lines.length < 1 || lines.length > 100) throw new RangeError("Introduce entre 1 y 100 conceptos");
  let total = 0;
  for (const line of lines) {
    if (!line.description.trim() || line.description.length > 240 || !EXPENSE_CATEGORIES.includes(line.category)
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
