import type { ExpenseCapture, ExpenseCaptureStatus, ExpenseSuggestion } from "@reformapro/domain";

export interface ExpenseAnalyzer {
  analyze(bytes: Uint8Array, mime: string): Promise<ExpenseSuggestion>;
}

export class ExpenseAnalysisError extends Error {
  constructor(readonly reason: "credentials" | "access" | "quota" | "rate" | "input" | "model" | "timeout" | "incomplete" | "unavailable") {
    super(`Expense analysis: ${reason}`);
  }
}

export type NewExpenseCapture = Pick<ExpenseCapture, "id" | "projectId" | "fileId" | "contentSha256" | "status" | "createdBy">;
export type ExpenseCaptureListItem = ExpenseCapture & { fileName: string; mimeType: string; classificationRevision?: number; canReclassify?: boolean };
export interface ExpenseReclassification {
  projectId: number; id: string; revision: number; actorId: number; reason: string; lines: ExpenseCapture["reviewLines"];
}
export interface ExpenseClassificationEvent {
  revision: number; reason: string; actorId: number; changedAt: string;
  lines: ExpenseCapture["reviewLines"];
}
export interface ExpenseCapturePage { items: ExpenseCaptureListItem[]; total: number; page: number; limit: number; pages: number; }
export interface ExpenseCapturePageQuery { projectId: number; page: number; limit: number; status?: ExpenseCaptureStatus; }

export interface ExpenseCaptureStore {
  reclassify(input: ExpenseReclassification): Promise<void>;
  classificationHistory(projectId: number, id: string, before: number | null, limit: number): Promise<ExpenseClassificationEvent[]>;
  categories(): Promise<string[]>;
  find(projectId: number, id: string): Promise<ExpenseCapture | null>;
  confirm(input: ConfirmExpense): Promise<string>;
  hasFile(fileId: number): Promise<boolean>;
  saveReview(projectId: number, id: string, revision: number, actorId: number, review: ExpenseReview): Promise<void>;
  findActiveByHash(projectId: number, contentSha256: string): Promise<ExpenseCapture | null>;
  list(query: ExpenseCapturePageQuery): Promise<ExpenseCapturePage>;
  add(value: NewExpenseCapture): Promise<ExpenseCapture>;
}
export interface ConfirmExpense {
  projectId: number;
  id: string;
  revision: number;
  actorId: number;
  partyId: string;
  reference: string;
  obligationId: string;
  attachmentId: string;
  at: string;
}
export type ExpenseReview = Pick<ExpenseCapture, "reviewLines" | "documentKind" | "supplierName" | "baseCents" | "taxCents" | "grossCents">;
