import type { ExpenseCapture, ExpenseCaptureStatus } from "@reformapro/domain";

export type NewExpenseCapture = Pick<ExpenseCapture, "id" | "projectId" | "fileId" | "contentSha256" | "status" | "createdBy">;
export type ExpenseCaptureListItem = ExpenseCapture & { fileName: string; mimeType: string };
export interface ExpenseCapturePage { items: ExpenseCaptureListItem[]; total: number; page: number; limit: number; pages: number; }
export interface ExpenseCapturePageQuery { projectId: number; page: number; limit: number; status?: ExpenseCaptureStatus; }

export interface ExpenseCaptureStore {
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
