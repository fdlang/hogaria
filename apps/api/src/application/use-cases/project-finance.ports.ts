import type {
  CashAllocation,
  CashBoxOpening,
  BankAccount,
  BankAccountTotals,
  CashMovement,
  CostPlanEntry,
  CostPlanVersion,
  FinancialObligation,
  FinancialAttachment,
  FinancialParty,
  ProjectFinancialSummaryInput,
  TreasuryTransfer,
  TreasuryBalanceCheck,
  TreasuryTransferInput,
  HistoricalImportReview,
} from "@reformapro/domain";

export type NewFinancialParty = Omit<FinancialParty, "revision" | "archivedAt" | "createdAt" | "updatedAt">;
export type NewFinancialObligation = Omit<FinancialObligation, "revision" | "postedAt" | "voidedAt" | "voidReason" | "createdAt" | "updatedAt">;
export type NewCashMovement = Omit<CashMovement, "revision" | "confirmedAt" | "reversedAt" | "reversalReason" | "createdAt" | "updatedAt">;
export type NewCashAllocation = Omit<CashAllocation, "createdAt">;
export type NewCostPlanEntry = Omit<CostPlanEntry, "planVersionNumber" | "planVersionStatus" | "planVersionRevision" | "revision" | "approvedAt" | "cancelledAt" | "cancellationReason" | "createdAt" | "updatedAt">;
export type CostPlanEntryDetails = Pick<CostPlanEntry, "partyId" | "category" | "description" | "quantityMilli" |
  "measurementUnit" | "unitPriceCents" | "amountCents" | "vatRateBasisPoints" | "plannedStartOn" | "plannedEndOn">;
export type NewCostPlanVersion = Omit<CostPlanVersion, "versionNumber" | "status" | "approvedAt" | "supersededAt" | "cancelledAt" | "cancellationReason" | "revision" | "createdAt" | "updatedAt">;
export type NewFinancialAttachment = Omit<FinancialAttachment, "revision" | "removedAt" | "removalReason" | "removedBy" | "createdAt">;
export interface FinancePage<T> { items: T[]; total: number; page: number; limit: number; pages: number; }
export interface FinancialPartyPageQuery { page: number; limit: number; search: string; kind?: FinancialParty["kind"]; status?: "active" | "archived" | "all"; }
export interface FinancialObligationPageQuery { page: number; limit: number; search: string; projectId?: number; obligationId?: string; partyId?: string; direction?: FinancialObligation["direction"]; status?: FinancialObligation["status"]; pendingOnly?: boolean; }
export interface CashMovementPageQuery { page: number; limit: number; search: string; partyId?: string; movementId?: string; amountCents?: number; occurredOn?: string; direction?: CashMovement["direction"]; status?: CashMovement["status"]; unallocatedOnly?: boolean; }
export interface CostPlanEntryPageQuery { page: number; limit: number; search: string; projectId: number; kind?: CostPlanEntry["kind"]; status?: CostPlanEntry["status"]; versionStatus?: CostPlanVersion["status"]; }
export type FinancialObligationListItem = FinancialObligation & { partyName: string; allocatedCents: number; dueOn: string | null; dueDateRevision: number; historicalOriginId?: string | undefined };
export type CashMovementListItem = CashMovement & {
  partyName: string; allocatedCents: number; cashBoxRevision: number; cashBoxAssigned: boolean;
  bankAssignmentRevision: number; bankAccountId: string | null;
};
export type CashAllocationListItem = CashAllocation & { projectId: number; obligationSourceId: string; reversed: boolean; reversalReason: string | null };
export type HistoricalCashMatch = Pick<CashMovementListItem, "id" | "partyId" | "partyName" | "occurredOn" | "reference">;
export type CostPlanEntryListItem = CostPlanEntry & { partyName: string | null };
export type FinancialAttachmentListItem = FinancialAttachment & { fileName: string; mimeType: string; size: number };

export interface ProjectFinanceRepository {
  historicalImportRows(projectId: number): Promise<HistoricalImportReview[]>;
  historicalImportRow(projectId: number, originId: string): Promise<HistoricalImportReview | null>;
  historicalCashMatches(projectId: number, direction: CashMovement["direction"], amountCents: number, date: string | null, allocationLimit: number): Promise<HistoricalCashMatch[]>;
  lockHistoricalImport(id: string): Promise<HistoricalImportReview | null>;
  lockHistoricalImportProject(projectId: number): Promise<void>;
  hasHistoricalExpenseCandidate(projectId: number, partyId: string, originId: string, grossCents: number, details: HistoricalImportReview["details"]): Promise<boolean>;
  hasHistoricalCashCandidate(partyId: string, direction: CashMovement["direction"], occurredOn: string, amountCents: number): Promise<boolean>;
  lockHistoricalImportParty(id: string): Promise<FinancialParty | null>;
  addHistoricalClient(input: { id: string; projectId: number; name: string; nameKey: string }): Promise<FinancialParty>;
  hasHistoricalImportDocument(id: string): Promise<boolean>;
  linkHistoricalMovement(id: string, movementId: string, actorId: number, note: string): Promise<HistoricalImportReview>;
  stageHistoricalImports(rows: readonly HistoricalImportReview[], actorId: number): Promise<HistoricalImportReview[]>;
  finishHistoricalImport(id: string, status: "created" | "linked", obligationId: string, actorId: number, note: string | null, category?: string): Promise<HistoricalImportReview>;
  recordDueDate(input: { id: string; projectId: number; revision: number; dueOn: string | null; actorId: number }): Promise<void>;
  approvedCostPlanCategories(): Promise<string[]>;
  costComparison(projectId: number): Promise<import("@reformapro/domain").CostComparisonAmount[]>;
  party(id: string): Promise<FinancialParty | null>;
  partyByUser(userId: number): Promise<FinancialParty | null>;
  listParties(query: FinancialPartyPageQuery): Promise<FinancePage<FinancialParty>>;
  addParty(party: NewFinancialParty): Promise<FinancialParty>;
  updateParty(id: string, revision: number, changes: Pick<FinancialParty, "name" | "kind">): Promise<FinancialParty>;
  draftCostPlanVersion(projectId: number): Promise<CostPlanVersion | null>;
  costPlanVersion(id: string): Promise<CostPlanVersion | null>;
  addCostPlanVersion(version: NewCostPlanVersion): Promise<CostPlanVersion>;
  activateCostPlanVersion(versionId: string, expectedRevision: number, at: string): Promise<CostPlanVersion>;
  cancelCostPlanVersion(versionId: string, expectedRevision: number, at: string, reason: string): Promise<CostPlanVersion>;
  costPlanEntry(id: string): Promise<CostPlanEntry | null>;
  costPlanEntryByIdempotencyKey(key: string, createdBy: number): Promise<CostPlanEntry | null>;
  listCostPlanEntries(query: CostPlanEntryPageQuery): Promise<FinancePage<CostPlanEntryListItem>>;
  addCostPlanEntry(entry: NewCostPlanEntry): Promise<CostPlanEntry>;
  updateDraftCostPlanEntry(entry: CostPlanEntry, expectedRevision: number, details: CostPlanEntryDetails): Promise<void>;
  transitionCostPlanEntry(id: string, revision: number, status: "approved" | "cancelled", at: string, reason?: string): Promise<CostPlanEntry>;
  deleteDraftCostPlanEntry(id: string, revision: number): Promise<void>;
  listFinancialAttachments(projectId: number): Promise<FinancialAttachmentListItem[]>;
  addFinancialAttachment(attachment: NewFinancialAttachment): Promise<FinancialAttachment>;
  removeFinancialAttachment(id: string, revision: number, removedBy: number, removedAt: string, reason: string): Promise<FinancialAttachment>;
  obligation(id: string): Promise<FinancialObligation | null>;
  obligationBySource(partyId: string, sourceType: FinancialObligation["sourceType"], sourceId: string): Promise<FinancialObligation | null>;
  hasManualOpeningBalance(projectId: number, partyId: string): Promise<boolean>;
  listObligations(query: FinancialObligationPageQuery): Promise<FinancePage<FinancialObligationListItem>>;
  addObligation(obligation: NewFinancialObligation): Promise<FinancialObligation>;
  transitionObligation(id: string, revision: number, status: "posted" | "voided", at: string, reason?: string): Promise<FinancialObligation>;
  deleteDraftObligation(id: string, revision: number): Promise<void>;
  movement(id: string): Promise<CashMovement | null>;
  movementByIdempotencyKey(key: string): Promise<CashMovement | null>;
  listMovements(query: CashMovementPageQuery): Promise<FinancePage<CashMovementListItem>>;
  companyCashTotalsInput(): Promise<{ confirmedReceiptsCents: number; confirmedPaymentsCents: number }>;
  cashBoxInput(): Promise<(CashBoxOpening & { receiptsCents: number; paymentsCents: number; unassignedCount: number }) | null>;
  cashBoxOpening(): Promise<CashBoxOpening | null>;
  openCashBox(opening: CashBoxOpening, actorId: number): Promise<void>;
  lockCashBoxMovement(id: string): Promise<void>;
  cashBoxAssignment(id: string): Promise<{ revision: number; assigned: boolean }>;
  addCashBoxAssignment(id: string, revision: number, assigned: boolean, actorId: number): Promise<void>;
  bankAccounts(): Promise<BankAccountTotals[]>;
  bankAccount(id: string): Promise<BankAccount | null>;
  addBankAccount(account: BankAccount, actorId: number): Promise<void>;
  bankAssignment(id: string): Promise<{ revision: number; accountId: string | null }>;
  addBankAssignment(id: string, revision: number, accountId: string | null, actorId: number): Promise<void>;
  listTreasuryTransfers(page: number, limit: number): Promise<FinancePage<TreasuryTransfer>>;
  treasuryTransfer(id: string): Promise<TreasuryTransfer | null>;
  addTreasuryTransfer(input: TreasuryTransferInput, actorId: number): Promise<void>;
  reverseTreasuryTransfer(id: string, reason: string, actorId: number): Promise<void>;
  listTreasuryBalanceChecks(page: number, limit: number): Promise<FinancePage<TreasuryBalanceCheck>>;
  treasuryBalanceCheck(id: string): Promise<TreasuryBalanceCheck | null>;
  addTreasuryBalanceCheck(check: TreasuryBalanceCheck): Promise<TreasuryBalanceCheck>;
  addMovement(movement: NewCashMovement): Promise<CashMovement>;
  transitionMovement(id: string, revision: number, status: "confirmed" | "reversed", at: string, reason?: string): Promise<CashMovement>;
  deleteDraftMovement(id: string, revision: number): Promise<void>;
  allocation(id: string): Promise<CashAllocation | null>;
  allocationByIdempotencyKey(key: string): Promise<CashAllocation | null>;
  lockAllocationBalances(movementId: string, obligationId: string): Promise<void>;
  reversalFor(allocationId: string): Promise<CashAllocation | null>;
  listAllocations(movementId: string, page: number, limit: number): Promise<FinancePage<CashAllocationListItem>>;
  addAllocation(allocation: NewCashAllocation): Promise<CashAllocation>;
  allocatedToMovement(id: string): Promise<number>;
  allocatedToObligation(id: string): Promise<number>;
  summaryInput(projectId: number): Promise<ProjectFinancialSummaryInput>;
}

export interface ProjectFinanceStore extends ProjectFinanceRepository {
  transaction<T>(operation: (repository: ProjectFinanceRepository) => Promise<T>): Promise<T>;
}
