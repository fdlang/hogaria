import { ApiClient } from "@/shared/lib/api-client";
import { ApiContractError, isRecord } from "@/shared/lib/contracts";
import { parseProject } from "@/features/projects/api/projects.api";
import { EXPENSE_CATEGORIES, type ExpenseReviewLine, type ExpenseSuggestion, type TreasuryTransfer, type TreasuryTransferInput,
  type TreasuryBalanceCheck, type TreasuryBalanceCheckInput, type HistoricalImportDetails, type HistoricalImportReview } from "@reformapro/domain";

type TreasuryBalanceCheckDTO = TreasuryBalanceCheck & { differenceCents: number };

interface ExpenseClassificationHistory {
  items: Array<{ revision: number; reason: string; actorId: number; actorName: string | null; changedAt: string; lines: ExpenseReviewLine[] }>;
  nextBefore: number | null;
  originalLines: ExpenseReviewLine[] | null;
}

export type PartyKind = "client" | "supplier" | "professional" | "other";
export type ObligationStatus = "draft" | "posted" | "voided";
export type MovementStatus = "draft" | "confirmed" | "reversed";
export type CostPlanKind = "budget" | "commitment";
export type CostPlanStatus = "draft" | "approved" | "cancelled";
export type CostPlanVersionStatus = "draft" | "approved" | "superseded" | "cancelled";
export type CostPlanMeasurementUnit = "m²" | "ml" | "ud" | "h" | "global";
export type FinancialAttachmentKind = "offer" | "purchase_order" | "supplier_invoice" | "expense_receipt";
export type FinancialAttachmentTargetType = "cost_plan_entry" | "obligation";
export type ExpenseCaptureStatus = "pending_analysis" | "processing" | "review_required" | "approved" | "rejected" | "failed";

export interface FinancialPartyDTO { id: string; kind: PartyKind; userId: number | null; historicalProjectId?: number; name: string; archivedAt: string | null; revision: number; }
export interface FinancialObligationDTO {
  historicalOriginId?: string;
  dueOn?: string | null; dueDateRevision?: number;
  id: string; projectId: number; partyId: string; partyName: string; direction: "receivable" | "payable";
  sourceType: string; sourceId: string; baseCents: number; taxCents: number; grossCents: number;
  allocatedCents: number; status: ObligationStatus; revision: number; createdAt: string;
}
export interface CashMovementDTO {
  id: string; partyId: string; partyName: string; direction: "inflow" | "outflow"; occurredOn: string;
  amountCents: number; allocatedCents: number; method: string; reference: string | null;
  status: MovementStatus; revision: number; createdAt: string;
  cashBoxRevision?: number; cashBoxAssigned?: boolean;
  bankAssignmentRevision?: number; bankAccountId?: string | null;
}
export type HistoricalCashMatch = Pick<CashMovementDTO, "id" | "partyId" | "partyName" | "occurredOn" | "reference">;
export interface CashBoxDTO {
  openingOn: string; openingCents: number; receiptsCents: number; paymentsCents: number; unassignedCount: number; balanceCents: number;
}
export interface BankAccountDTO {
  id: string; name: string; openingOn: string; openingCents: number;
  receiptsCents: number; paymentsCents: number; balanceCents: number;
}
export interface ProjectFinancialSummaryDTO {
  contractedRevenueCents: number; receivableCents: number; customerCreditCents: number;
  costBudgetCents: number | null; committedCostCents: number; incurredCostCents: number; payableCents: number;
  supplierPrepaymentCents: number; projectedMarginCents: number | null; currentCashPositionCents: number;
}
export interface ContractCoverageDocumentDTO {
  sourceType: "estimate" | "change_order"; sourceId: string; label: string; direction: "receivable" | "payable";
  baseCents: number; taxCents: number; grossCents: number; occurredAt: string; status: "missing" | "registered";
}
export interface ContractCoverageDTO {
  projectId: number; projectRevision: number; status: "complete" | "incomplete" | "blocked";
  missingCount: number; registeredCount: number; blockingReason: string | null; documents: ContractCoverageDocumentDTO[];
}
export interface FinancePage<T> { items: T[]; total: number; page: number; limit: number; pages: number; }
interface CompanyCashTotalsDTO { confirmedReceiptsCents: number; confirmedPaymentsCents: number; netCashCents: number; }
export interface CostComparisonRow {
  category: string | null; budgetCents: number | null; committedCents: number; actualCents: number; deviationCents: number | null;
}
export interface NewFinancialPartyInput { kind: PartyKind; userId?: number; name: string; }
export interface NewFinancialObligationInput { projectId: number; partyId: string; direction: "receivable" | "payable"; sourceType: string; sourceId: string; baseCents: number; taxCents: number; }
export type CashMethod = "transfer" | "cash" | "card" | "direct_debit" | "other";
export interface NewCashMovementInput { partyId: string; direction: "inflow" | "outflow"; occurredOn: string; amountCents: number; method: CashMethod; reference?: string; idempotencyKey: string; }
export interface NewCashAllocationInput { movementId: string; obligationId: string; amountCents: number; idempotencyKey: string; }
export type DocumentPaymentInput = Omit<NewCashMovementInput, "partyId" | "direction"> & { projectId: number };
export interface CashAllocationDTO { id: string; cashMovementId: string; obligationId: string; amountCents: number; reversalOf: string | null; reason: string | null; createdAt: string; }
export interface CashAllocationHistoryDTO extends CashAllocationDTO { projectId: number; projectName?: string | null; obligationSourceId: string; reversed: boolean; reversalReason: string | null; }
export interface FinancialMutationDTO { id: string; status: string; revision: number; }
export interface CostPlanEntryDTO {
  id: string; idempotencyKey: string; projectId: number; partyId: string | null; partyName: string | null;
  planVersionId: string | null; planVersionNumber: number | null; planVersionStatus: CostPlanVersionStatus | null;
  planVersionRevision: number | null; kind: CostPlanKind; category: string; description: string;
  quantityMilli: number; measurementUnit: CostPlanMeasurementUnit; unitPriceCents: number; amountCents: number;
  vatRateBasisPoints: number | null; plannedStartOn: string | null; plannedEndOn: string | null;
  currency: "EUR"; status: CostPlanStatus; approvedAt: string | null;
  cancelledAt: string | null; cancellationReason: string | null; revision: number; createdAt: string; updatedAt: string;
}
export interface FinancialAttachmentDTO {
  id: string; projectId: number; fileId: number; kind: FinancialAttachmentKind; targetType: FinancialAttachmentTargetType;
  targetId: string; revision: number; fileName: string; mimeType: string; size: number; createdAt: string;
}
export interface NewFinancialAttachmentInput {
  projectId: number; fileId: number; kind: FinancialAttachmentKind; targetType: FinancialAttachmentTargetType; targetId: string;
}
export interface ExpenseCaptureDTO {
  reviewLines: ExpenseReviewLine[];
  classificationRevision?: number; canReclassify?: boolean;
  id: string; projectId: number; fileId: number; fileName: string; mimeType: string; status: ExpenseCaptureStatus;
  category: string | null; documentKind: "supplier_invoice" | "expense_receipt" | null; supplierName: string | null;
  documentNumber: string | null; issuedOn: string | null; baseCents: number | null; taxCents: number | null;
  grossCents: number | null; confidenceBasisPoints: number | null; obligationId: string | null;
  revision: number; createdAt: string; updatedAt: string;
}
export interface NewCostPlanEntryInput {
  projectId: number; kind: CostPlanKind; partyId?: string; category: string; description: string;
  quantityMilli: number; measurementUnit: CostPlanMeasurementUnit; unitPriceCents: number; vatRate: number;
  plannedStartOn?: string; plannedEndOn?: string; idempotencyKey: string;
}
export type EditCostPlanEntryInput = Omit<NewCostPlanEntryInput, "kind" | "idempotencyKey" | "vatRate"> & {
  expectedRevision: number; vatRate: number | null;
};

type Query = Record<string, string | number | boolean | null | undefined>;
const PARTY_KINDS = ["client", "supplier", "professional", "other"] as const;
const OBLIGATION_STATUSES = ["draft", "posted", "voided"] as const;
const MOVEMENT_STATUSES = ["draft", "confirmed", "reversed"] as const;
const COST_PLAN_KINDS = ["budget", "commitment"] as const;
const COST_PLAN_STATUSES = ["draft", "approved", "cancelled"] as const;
const COST_PLAN_VERSION_STATUSES = ["draft", "approved", "superseded", "cancelled"] as const;

function params(query: Query): string {
  const result = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) if (value !== undefined && value !== null && value !== "") result.set(key, String(value));
  return result.toString();
}
function integer(value: unknown): value is number { return typeof value === "number" && Number.isSafeInteger(value); }
function nullableString(value: unknown): value is string | null { return value === null || typeof value === "string"; }
function page<T>(value: unknown, item: (row: unknown) => row is T, resource: string): FinancePage<T> {
  if (!isRecord(value) || !Array.isArray(value.items) || !value.items.every(item) || !integer(value.total) || !integer(value.page) || !integer(value.limit) || !integer(value.pages)) throw new ApiContractError(resource);
  return value as unknown as FinancePage<T>;
}
function party(value: unknown): value is FinancialPartyDTO {
  return isRecord(value) && typeof value.id === "string" && PARTY_KINDS.includes(value.kind as PartyKind) &&
    (value.historicalProjectId === undefined || integer(value.historicalProjectId)) &&
    (value.userId === null || integer(value.userId)) && typeof value.name === "string" && nullableString(value.archivedAt) && integer(value.revision);
}
function obligation(value: unknown): value is FinancialObligationDTO {
  return isRecord(value) && typeof value.id === "string" && integer(value.projectId) && typeof value.partyId === "string" && typeof value.partyName === "string" &&
    ["receivable", "payable"].includes(String(value.direction)) && typeof value.sourceType === "string" && typeof value.sourceId === "string" &&
    integer(value.baseCents) && integer(value.taxCents) && integer(value.grossCents) && integer(value.allocatedCents) &&
    (value.dueOn === undefined || value.dueOn === null || (typeof value.dueOn === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value.dueOn))) &&
    (value.dueDateRevision === undefined || (integer(value.dueDateRevision) && value.dueDateRevision >= 0)) &&
    (value.historicalOriginId === undefined || typeof value.historicalOriginId === "string") &&
    OBLIGATION_STATUSES.includes(value.status as ObligationStatus) && integer(value.revision) && typeof value.createdAt === "string";
}
function movement(value: unknown): value is CashMovementDTO {
  return isRecord(value) && typeof value.id === "string" && typeof value.partyId === "string" && typeof value.partyName === "string" &&
    ["inflow", "outflow"].includes(String(value.direction)) && typeof value.occurredOn === "string" && integer(value.amountCents) && integer(value.allocatedCents) &&
    typeof value.method === "string" && nullableString(value.reference) && MOVEMENT_STATUSES.includes(value.status as MovementStatus) && integer(value.revision) && typeof value.createdAt === "string" &&
    (value.cashBoxRevision === undefined || (integer(value.cashBoxRevision) && value.cashBoxRevision >= 0)) &&
    (value.cashBoxAssigned === undefined || typeof value.cashBoxAssigned === "boolean") &&
    (value.bankAssignmentRevision === undefined || (integer(value.bankAssignmentRevision) && value.bankAssignmentRevision >= 0)) &&
    (value.bankAccountId === undefined || nullableString(value.bankAccountId));
}
function bankAccount(value: unknown): value is BankAccountDTO {
  return isRecord(value) && typeof value.id === "string" && typeof value.name === "string" &&
    typeof value.openingOn === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value.openingOn) &&
    integer(value.openingCents) && integer(value.receiptsCents) && value.receiptsCents >= 0 &&
    integer(value.paymentsCents) && value.paymentsCents >= 0 && integer(value.balanceCents) &&
    value.balanceCents === value.openingCents + (value.receiptsCents - value.paymentsCents);
}
function treasuryTransfer(value: unknown): value is TreasuryTransfer {
  return isRecord(value) && typeof value.id === "string" && nullableString(value.sourceBankId) &&
    nullableString(value.destinationBankId) && value.sourceBankId !== value.destinationBankId &&
    typeof value.occurredOn === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value.occurredOn) &&
    integer(value.amountCents) && value.amountCents > 0 && nullableString(value.reference) &&
    integer(value.createdBy) && (value.reversal === null || (isRecord(value.reversal) &&
      typeof value.reversal.reason === "string" && typeof value.reversal.reversedAt === "string" && integer(value.reversal.reversedBy)));
}
function treasuryBalanceCheck(value: unknown): value is TreasuryBalanceCheckDTO {
  return isRecord(value) && typeof value.id === "string" && nullableString(value.bankAccountId) &&
    integer(value.recordedCents) && integer(value.verifiedCents) && integer(value.differenceCents) &&
    value.differenceCents === value.verifiedCents - value.recordedCents && nullableString(value.note) &&
    integer(value.checkedBy) && typeof value.checkedAt === "string" && Number.isFinite(Date.parse(value.checkedAt));
}
function nullableInteger(value: unknown): value is number | null { return value === null || integer(value); }
function costPlanEntry(value: unknown): value is CostPlanEntryDTO {
  return isRecord(value) && typeof value.id === "string" && typeof value.idempotencyKey === "string" && integer(value.projectId) &&
    nullableString(value.partyId) && nullableString(value.partyName) && nullableString(value.planVersionId) && nullableInteger(value.planVersionNumber) &&
    (value.planVersionStatus === null || COST_PLAN_VERSION_STATUSES.includes(value.planVersionStatus as CostPlanVersionStatus)) &&
    nullableInteger(value.planVersionRevision) && COST_PLAN_KINDS.includes(value.kind as CostPlanKind) && typeof value.category === "string" &&
    typeof value.description === "string" && integer(value.quantityMilli) && ["m²", "ml", "ud", "h", "global"].includes(String(value.measurementUnit)) &&
    integer(value.unitPriceCents) && integer(value.amountCents) && nullableInteger(value.vatRateBasisPoints) &&
    nullableString(value.plannedStartOn) && nullableString(value.plannedEndOn) && value.currency === "EUR" &&
    COST_PLAN_STATUSES.includes(value.status as CostPlanStatus) && nullableString(value.approvedAt) && nullableString(value.cancelledAt) &&
    nullableString(value.cancellationReason) && integer(value.revision) && typeof value.createdAt === "string" && typeof value.updatedAt === "string";
}
function financialAttachment(value: unknown): value is FinancialAttachmentDTO {
  return isRecord(value) && typeof value.id === "string" && integer(value.projectId) && integer(value.fileId) &&
    ["offer", "purchase_order", "supplier_invoice", "expense_receipt"].includes(String(value.kind)) &&
    ["cost_plan_entry", "obligation"].includes(String(value.targetType)) && typeof value.targetId === "string" &&
    integer(value.revision) && typeof value.fileName === "string" && typeof value.mimeType === "string" && integer(value.size) && typeof value.createdAt === "string";
}
function expenseReviewLines(value: unknown): value is ExpenseReviewLine[] {
  return Array.isArray(value) && value.every(line => isRecord(line) && typeof line.description === "string" &&
    typeof line.category === "string" && line.category.length > 0 && line.category.length <= 80 && integer(line.grossCents) &&
    (line.taxCents === undefined || (integer(line.taxCents) && Number(line.taxCents) >= 0 && Number(line.taxCents) <= Number(line.grossCents))));
}

function expenseCapture(value: unknown): value is ExpenseCaptureDTO {
  return isRecord(value) && typeof value.id === "string" && integer(value.projectId) && integer(value.fileId) &&
    typeof value.fileName === "string" && typeof value.mimeType === "string" &&
    ["pending_analysis", "processing", "review_required", "approved", "rejected", "failed"].includes(String(value.status)) &&
    nullableString(value.category) && nullableString(value.documentKind) && nullableString(value.supplierName) &&
    nullableString(value.documentNumber) && nullableString(value.issuedOn) && nullableInteger(value.baseCents) &&
    nullableInteger(value.taxCents) && nullableInteger(value.grossCents) && nullableInteger(value.confidenceBasisPoints) &&
    nullableString(value.obligationId) && integer(value.revision) && typeof value.createdAt === "string" && typeof value.updatedAt === "string" &&
    (value.classificationRevision === undefined || (integer(value.classificationRevision) && value.classificationRevision >= 0)) &&
    (value.canReclassify === undefined || typeof value.canReclassify === "boolean") &&
    expenseReviewLines(value.reviewLines);
}
function summary(value: unknown): ProjectFinancialSummaryDTO {
  const fields = ["contractedRevenueCents", "receivableCents", "customerCreditCents", "committedCostCents", "incurredCostCents", "payableCents", "supplierPrepaymentCents", "currentCashPositionCents"];
  if (!isRecord(value) || !fields.every(field => integer(value[field])) || (value.costBudgetCents !== null && !integer(value.costBudgetCents)) || (value.projectedMarginCents !== null && !integer(value.projectedMarginCents))) throw new ApiContractError("el resumen económico");
  return value as unknown as ProjectFinancialSummaryDTO;
}
function contractCoverage(value: unknown): ContractCoverageDTO {
  const document = (item: unknown): item is ContractCoverageDocumentDTO => isRecord(item) &&
    ["estimate", "change_order"].includes(String(item.sourceType)) && typeof item.sourceId === "string" && typeof item.label === "string" &&
    ["receivable", "payable"].includes(String(item.direction)) && integer(item.baseCents) && integer(item.taxCents) && integer(item.grossCents) && typeof item.occurredAt === "string" &&
    ["missing", "registered"].includes(String(item.status));
  if (!isRecord(value) || !integer(value.projectId) || !integer(value.projectRevision) ||
    !["complete", "incomplete", "blocked"].includes(String(value.status)) || !integer(value.missingCount) || !integer(value.registeredCount) ||
    !nullableString(value.blockingReason) || !Array.isArray(value.documents) || !value.documents.every(document)) throw new ApiContractError("la cobertura contractual");
  return value as unknown as ContractCoverageDTO;
}
function mutation(value: unknown, resource: string): FinancialMutationDTO {
  if (!isRecord(value) || typeof value.id !== "string" || typeof value.status !== "string" || !integer(value.revision)) throw new ApiContractError(resource);
  return { id: value.id, status: value.status, revision: value.revision };
}
function allocation(value: unknown): CashAllocationDTO {
  if (!isRecord(value) || typeof value.id !== "string" || typeof value.cashMovementId !== "string" || typeof value.obligationId !== "string" ||
    !integer(value.amountCents) || !nullableString(value.reversalOf) || !nullableString(value.reason) || typeof value.createdAt !== "string") throw new ApiContractError("la conciliación financiera");
  return value as unknown as CashAllocationDTO;
}
function allocationHistory(value: unknown): value is CashAllocationHistoryDTO {
  try {
    allocation(value);
    return isRecord(value) && integer(value.projectId) && typeof value.obligationSourceId === "string" && typeof value.reversed === "boolean" && nullableString(value.reversalReason) &&
      (value.projectName === undefined || nullableString(value.projectName));
  } catch { return false; }
}

export class FinanceApi {
  constructor(private readonly http: ApiClient) {}
  async costComparison(projectId: number, signal?: AbortSignal): Promise<CostComparisonRow[]> {
    const result = await this.http.get<unknown>(`/finance/projects/${projectId}/cost-comparison`, signal);
    if (!isRecord(result) || result.projectId !== projectId || !Array.isArray(result.rows) ||
      !result.rows.every(row => isRecord(row) && nullableString(row.category) &&
        nullableInteger(row.budgetCents) && integer(row.committedCents) && integer(row.actualCents) && nullableInteger(row.deviationCents))) {
      throw new ApiContractError("la comparativa de costes");
    }
    return result.rows as CostComparisonRow[];
  }
  async expenseCategories(signal?: AbortSignal): Promise<string[]> {
    const result = await this.http.get<unknown>("/finance/expense-categories", signal);
    if (!Array.isArray(result) || !result.every(item => typeof item === "string")) throw new ApiContractError("las categorías de gasto");
    return result;
  }
  async expenseAnalysisAvailable(signal?: AbortSignal): Promise<boolean> {
    const result = await this.http.get("/finance/expense-captures/analysis-availability", signal);
    if (!isRecord(result) || typeof result.enabled !== "boolean") throw new ApiContractError("la disponibilidad de lectura");
    return result.enabled;
  }
  async suggestExpense(projectId: number, id: string, expectedRevision: number): Promise<ExpenseSuggestion> {
    const result = await this.http.request<unknown>(`/finance/projects/${projectId}/expense-captures/${encodeURIComponent(id)}/suggestion`, {
      method: "POST", body: { expectedRevision, confirm: true }, timeoutMs: 55_000,
    });
    if (!isRecord(result) || !nullableString(result.supplierName) ||
      ![null, "supplier_invoice", "expense_receipt"].includes(result.documentKind as ExpenseSuggestion["documentKind"]) ||
      ![result.baseCents, result.taxCents, result.grossCents].every(nullableInteger) ||
      !Array.isArray(result.lines) || result.lines.length > 100 || !result.lines.every(line => isRecord(line) &&
        typeof line.description === "string" && EXPENSE_CATEGORIES.some(category => category === line.category) && nullableInteger(line.grossCents))) {
      throw new ApiContractError("la propuesta de desglose");
    }
    return result as unknown as ExpenseSuggestion;
  }
  async parties(query: Query, signal?: AbortSignal): Promise<FinancePage<FinancialPartyDTO>> { return page(await this.http.get(`/finance/parties?${params(query)}`, signal), party, "las contrapartes"); }
  async obligations(query: Query, signal?: AbortSignal): Promise<FinancePage<FinancialObligationDTO>> { return page(await this.http.get(`/finance/obligations?${params(query)}`, signal), obligation, "las obligaciones financieras"); }
  async recordDueDate(item: FinancialObligationDTO, dueOn: string | null): Promise<void> {
    await this.http.post(`/finance/obligations/${encodeURIComponent(item.id)}/due-date`, {
      projectId: item.projectId, expectedRevision: item.dueDateRevision ?? 0, dueOn,
    });
  }
  async movements(query: Query, signal?: AbortSignal): Promise<FinancePage<CashMovementDTO>> { return page(await this.http.get(`/finance/movements?${params(query)}`, signal), movement, "los movimientos de caja"); }
  async companyCashTotals(signal?: AbortSignal): Promise<CompanyCashTotalsDTO> {
    const result = await this.http.get("/finance/movements/totals", signal);
    if (!isRecord(result)) throw new ApiContractError("los totales de caja");
    const { confirmedReceiptsCents, confirmedPaymentsCents, netCashCents } = result;
    if (!integer(confirmedReceiptsCents) || confirmedReceiptsCents < 0 || !integer(confirmedPaymentsCents) ||
      confirmedPaymentsCents < 0 || !integer(netCashCents) || netCashCents !== confirmedReceiptsCents - confirmedPaymentsCents) {
      throw new ApiContractError("los totales de caja");
    }
    return { confirmedReceiptsCents, confirmedPaymentsCents, netCashCents };
  }
  async cashBox(signal?: AbortSignal): Promise<CashBoxDTO | null> {
    const result = await this.http.get("/finance/cash-box", signal);
    if (isRecord(result) && result.box === null) return null;
    if (!isRecord(result) || !isRecord(result.box)) throw new ApiContractError("la caja de efectivo");
    const { openingOn, openingCents, receiptsCents, paymentsCents, unassignedCount, balanceCents } = result.box;
    if (typeof openingOn !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(openingOn) ||
      !integer(openingCents) || openingCents < 0 || !integer(receiptsCents) || receiptsCents < 0 ||
      !integer(paymentsCents) || paymentsCents < 0 || !integer(unassignedCount) || unassignedCount < 0 || !integer(balanceCents)) {
      throw new ApiContractError("la caja de efectivo");
    }
    return { openingOn, openingCents, receiptsCents, paymentsCents, unassignedCount, balanceCents };
  }
  async openCashBox(openingOn: string, openingCents: number): Promise<void> {
    await this.http.post("/finance/cash-box/open", { openingOn, openingCents });
  }
  async assignCashBoxMovement(item: CashMovementDTO, assigned: boolean): Promise<void> {
    await this.http.post(`/finance/movements/${encodeURIComponent(item.id)}/cash-box`, { assigned, expectedRevision: item.cashBoxRevision ?? 0 });
  }
  async bankAccounts(signal?: AbortSignal): Promise<BankAccountDTO[]> {
    const result = await this.http.get("/finance/bank-accounts", signal);
    if (!Array.isArray(result) || !result.every(bankAccount)) throw new ApiContractError("las cuentas bancarias");
    return result;
  }
  async treasuryTransfers(pageNumber: number, signal?: AbortSignal): Promise<FinancePage<TreasuryTransfer>> {
    return page(await this.http.get(`/finance/treasury-transfers?${params({ page: pageNumber, limit: 10 })}`, signal), treasuryTransfer, "los traspasos internos");
  }
  async treasuryBalanceChecks(pageNumber: number, signal?: AbortSignal): Promise<FinancePage<TreasuryBalanceCheckDTO>> {
    return page(await this.http.get(`/finance/treasury-balance-checks?${params({ page: pageNumber, limit: 10 })}`, signal), treasuryBalanceCheck, "las comprobaciones de saldo");
  }
  async recordTreasuryBalanceCheck(input: TreasuryBalanceCheckInput): Promise<void> {
    await this.http.post("/finance/treasury-balance-checks", input);
  }
  async recordTreasuryTransfer(input: TreasuryTransferInput): Promise<void> {
    await this.http.post("/finance/treasury-transfers", { ...input, confirmed: true });
  }
  async reverseTreasuryTransfer(id: string, reason: string): Promise<void> {
    await this.http.post(`/finance/treasury-transfers/${encodeURIComponent(id)}/reverse`, { reason });
  }
  async openBankAccount(account: Pick<BankAccountDTO, "id" | "name" | "openingOn" | "openingCents">): Promise<void> {
    await this.http.post("/finance/bank-accounts", account);
  }
  async assignBankMovement(item: CashMovementDTO, accountId: string | null): Promise<void> {
    await this.http.post(`/finance/movements/${encodeURIComponent(item.id)}/bank-account`, {
      accountId, expectedRevision: item.bankAssignmentRevision ?? 0,
    });
  }
  async projectSummary(projectId: number, signal?: AbortSignal): Promise<ProjectFinancialSummaryDTO> { return summary(await this.http.get(`/finance/projects/${projectId}/summary`, signal)); }
  async contractCoverage(projectId: number, signal?: AbortSignal): Promise<ContractCoverageDTO> { return contractCoverage(await this.http.get(`/finance/projects/${projectId}/contract-coverage`, signal)); }
  async regularizeContract(projectId: number, expectedProjectRevision: number): Promise<ContractCoverageDTO> {
    return contractCoverage(await this.http.post(`/finance/projects/${projectId}/contract-regularization`, { confirm: true, expectedProjectRevision }));
  }
  async costPlanEntries(query: Query, signal?: AbortSignal): Promise<FinancePage<CostPlanEntryDTO>> {
    return page(await this.http.get(`/finance/cost-plan-entries?${params(query)}`, signal), costPlanEntry, "el plan de costes");
  }
  async financialAttachments(projectId: number, signal?: AbortSignal): Promise<FinancialAttachmentDTO[]> {
    const result = await this.http.get(`/finance/attachments?projectId=${projectId}`, signal);
    if (!Array.isArray(result) || !result.every(financialAttachment)) throw new ApiContractError("los archivos financieros");
    return result;
  }
  async expenseCaptures(projectId: number, signal?: AbortSignal, pageNumber = 1): Promise<FinancePage<ExpenseCaptureDTO>> {
    return page(await this.http.get(`/finance/expense-captures?${params({ projectId, page: pageNumber, limit: 20 })}`, signal), expenseCapture, "la bandeja de justificantes");
  }
  async saveExpenseReview(projectId: number, id: string, input: {
    expectedRevision: number; supplierName: string; documentKind: string; baseCents: number; taxCents: number; lines: ExpenseReviewLine[];
  }): Promise<void> {
    await this.http.post(`/finance/projects/${projectId}/expense-captures/${encodeURIComponent(id)}/review`, input);
  }
  async reclassifyExpense(item: ExpenseCaptureDTO, reason: string, lines: ExpenseReviewLine[]): Promise<void> {
    await this.http.post(`/finance/projects/${item.projectId}/expense-captures/${encodeURIComponent(item.id)}/reclassify`, {
      expectedRevision: item.classificationRevision ?? 0, reason, lines,
    });
  }
  async expenseClassificationHistory(projectId: number, id: string, before: number | null, signal?: AbortSignal): Promise<ExpenseClassificationHistory> {
    const result = await this.http.get<unknown>(`/finance/projects/${projectId}/expense-captures/${encodeURIComponent(id)}/classification-history${before === null ? "" : `?before=${before}`}`, signal);
    if (!isRecord(result) || !Array.isArray(result.items) ||
      !(result.nextBefore === null || (integer(result.nextBefore) && result.nextBefore > 0)) ||
      !(result.originalLines === null || expenseReviewLines(result.originalLines)) ||
      !result.items.every(item => isRecord(item) && integer(item.revision) && item.revision > 0 && integer(item.actorId) && item.actorId > 0 &&
        nullableString(item.actorName) && typeof item.reason === "string" && typeof item.changedAt === "string" &&
        Number.isFinite(Date.parse(item.changedAt)) && expenseReviewLines(item.lines))) {
      throw new ApiContractError("el historial de clasificación");
    }
    return result as unknown as ExpenseClassificationHistory;
  }
  async confirmExpense(projectId: number, id: string, input: { expectedRevision: number; partyId: string; reference: string }): Promise<string> {
    const result = await this.http.post(`/finance/projects/${projectId}/expense-captures/${encodeURIComponent(id)}/confirm`, { ...input, confirm: true });
    if (!isRecord(result) || typeof result.obligationId !== "string") throw new ApiContractError("el gasto confirmado");
    return result.obligationId;
  }
  async createExpenseCapture(projectId: number, fileId: number): Promise<ExpenseCaptureDTO> {
    const result = await this.http.post("/finance/expense-captures", { projectId, fileId });
    if (!expenseCapture({ ...(result as Record<string, unknown>), fileName: isRecord(result) && typeof result.fileName === "string" ? result.fileName : `Archivo ${fileId}`, mimeType: isRecord(result) && typeof result.mimeType === "string" ? result.mimeType : "application/octet-stream" })) throw new ApiContractError("el justificante pendiente");
    return { ...(result as ExpenseCaptureDTO), fileName: isRecord(result) && typeof result.fileName === "string" ? result.fileName : `Archivo ${fileId}`, mimeType: isRecord(result) && typeof result.mimeType === "string" ? result.mimeType : "application/octet-stream" };
  }
  async addFinancialAttachment(input: NewFinancialAttachmentInput): Promise<FinancialAttachmentDTO> {
    const result = await this.http.post("/finance/attachments", input);
    if (!financialAttachment(result)) throw new ApiContractError("el archivo financiero vinculado");
    return result;
  }
  async removeFinancialAttachment(id: string, expectedRevision: number, reason: string): Promise<void> {
    await this.http.post(`/finance/attachments/${id}/remove`, { expectedRevision, reason });
  }
  async createCostPlanEntry(input: NewCostPlanEntryInput): Promise<CostPlanEntryDTO> {
    const result = await this.http.post("/finance/cost-plan-entries", input);
    const normalized = isRecord(result) ? { ...result, partyName: typeof result.partyName === "string" ? result.partyName : null } : result;
    if (!costPlanEntry(normalized)) throw new ApiContractError("la previsión de costes creada");
    return normalized;
  }
  async updateDraftCostPlanEntry(id: string, input: EditCostPlanEntryInput): Promise<void> {
    await this.http.patch(`/finance/cost-plan-entries/${encodeURIComponent(id)}`, input);
  }
  async approveCostPlanVersion(id: string, expectedRevision: number): Promise<FinancialMutationDTO> {
    return mutation(await this.http.post(`/finance/cost-plan-versions/${id}/approve`, { expectedRevision }), "la versión del presupuesto aprobada");
  }
  async cancelCostPlanVersion(id: string, expectedRevision: number, reason: string): Promise<FinancialMutationDTO> {
    return mutation(await this.http.post(`/finance/cost-plan-versions/${id}/cancel`, { expectedRevision, reason }), "la versión del presupuesto cancelada");
  }
  async approveCostPlanEntry(id: string, expectedRevision: number): Promise<FinancialMutationDTO> {
    return mutation(await this.http.post(`/finance/cost-plan-entries/${id}/approve`, { expectedRevision }), "el compromiso aprobado");
  }
  async cancelCostPlanEntry(id: string, expectedRevision: number, reason: string): Promise<FinancialMutationDTO> {
    return mutation(await this.http.post(`/finance/cost-plan-entries/${id}/cancel`, { expectedRevision, reason }), "la previsión cancelada");
  }
  async discardCostPlanEntry(id: string, expectedRevision: number): Promise<void> {
    return this.http.delete(`/finance/cost-plan-entries/${id}?expectedRevision=${expectedRevision}`);
  }
  async createParty(input: NewFinancialPartyInput): Promise<FinancialPartyDTO> {
    const result = await this.http.post("/finance/parties", input);
    if (!party(result)) throw new ApiContractError("la contraparte creada");
    return result;
  }
  async updateParty(id: string, input: { name: string; kind: PartyKind; expectedRevision: number }): Promise<FinancialPartyDTO> {
    const result = await this.http.patch(`/finance/parties/${encodeURIComponent(id)}`, input);
    if (!party(result)) throw new ApiContractError("la contraparte actualizada");
    return result;
  }
  async createObligation(input: NewFinancialObligationInput): Promise<FinancialMutationDTO> {
    return mutation(await this.http.post("/finance/obligations", input), "el documento financiero creado");
  }
  private historicalReview(value: unknown): HistoricalImportReview {
    if (!isRecord(value) || typeof value.originId !== "string" || !integer(value.projectId) || !integer(value.row) ||
      !["pending", "created", "linked"].includes(String(value.status)) || !nullableString(value.obligationId) || !isRecord(value.details) ||
      (value.draftMovement !== undefined && (!isRecord(value.draftMovement) || typeof value.draftMovement.occurredOn !== "string" ||
        typeof value.draftMovement.method !== "string" || typeof value.draftMovement.partyName !== "string"))) {
      throw new ApiContractError("la revisión del apunte histórico");
    }
    return value as unknown as HistoricalImportReview;
  }
  async historicalImports(projectId: number, signal?: AbortSignal): Promise<HistoricalImportReview[]> {
    const result = await this.http.get(`/finance/historical-import?projectId=${projectId}`, signal);
    if (!Array.isArray(result)) throw new ApiContractError("los apuntes históricos");
    return result.map(item => this.historicalReview(item));
  }
  async historicalCashMatches(projectId: number, originId: string, signal?: AbortSignal): Promise<HistoricalCashMatch[]> {
    const result = await this.http.get(`/finance/historical-import/cash-matches?${params({ projectId, originId })}`, signal);
    if (!Array.isArray(result) || !result.every(item => item && typeof item.id === "string" && typeof item.partyId === "string" &&
      typeof item.partyName === "string" && typeof item.occurredOn === "string" &&
      (item.reference === null || typeof item.reference === "string"))) throw new ApiContractError("las coincidencias de Caja real");
    return result;
  }
  async historicalCashCandidates(projectId: number, originId: string, partyId: string, occurredOn: string, signal?: AbortSignal): Promise<Array<Pick<CashMovementDTO, "id" | "reference" | "status" | "allocatedCents" | "amountCents">>> {
    const result = await this.http.get(`/finance/historical-import/cash-candidates?${params({ projectId, originId, partyId, occurredOn })}`, signal);
    if (!Array.isArray(result) || !result.every(item => isRecord(item) && typeof item.id === "string" && nullableString(item.reference) &&
      MOVEMENT_STATUSES.includes(item.status as MovementStatus) && integer(item.allocatedCents) && integer(item.amountCents))) {
      throw new ApiContractError("los posibles duplicados de Caja real");
    }
    return result;
  }
  async createHistoricalImportProject(source: string) {
    return parseProject(await this.http.post("/finance/historical-import/project", { source }));
  }
  async importHistoricalProjectSheet(projectId: number, source: string, kind: "scope" | "parts", csv: string) {
    return parseProject(await this.http.post("/finance/historical-import/project/sheet", { projectId, source, kind, csv, confirm: true }));
  }
  async stageHistoricalImports(projectId: number, rows: { originId: string; row: number; details: HistoricalImportDetails }[]) {
    const result = await this.http.post("/finance/historical-import", { projectId, rows });
    if (!Array.isArray(result)) throw new ApiContractError("el lote histórico");
    return result.map(item => this.historicalReview(item));
  }
  async reviewHistoricalImport(input: { projectId: number; originId: string } &
    ({ action: "confirm_imported_movement"; confirmEvidence: true } |
    ({ partyId: string } & ({ action: "link"; obligationId: string; reviewNote: string } |
      { action: "link_movement"; movementId: string; reviewNote: string } |
      { action: "prepare_movement" | "register_movement"; occurredOn: string; method: string; confirmEvidence: true; reviewNote: string } |
      { action: "create"; sourceType: string; reference: string; category: string; reviewNote?: string; taxCents?: number })))) {
    return this.historicalReview(await this.http.post("/finance/historical-import/review", input));
  }
  async createHistoricalClient(projectId: number, originId: string, name: string) {
    const result = await this.http.post("/finance/historical-import/client", { projectId, originId, name });
    if (!party(result)) throw new ApiContractError("la contraparte histórica");
    return result;
  }
  async postObligation(id: string, expectedRevision: number): Promise<FinancialMutationDTO> {
    return mutation(await this.http.post(`/finance/obligations/${id}/post`, { expectedRevision }), "el documento contabilizado");
  }
  async discardObligation(id: string, expectedRevision: number): Promise<void> {
    return this.http.delete(`/finance/obligations/${id}?expectedRevision=${expectedRevision}`);
  }
  async createMovement(input: NewCashMovementInput): Promise<FinancialMutationDTO> {
    return mutation(await this.http.post("/finance/movements", input), "el movimiento de caja creado");
  }
  async confirmMovement(id: string, expectedRevision: number): Promise<FinancialMutationDTO> {
    return mutation(await this.http.post(`/finance/movements/${id}/confirm`, { expectedRevision }), "el movimiento confirmado");
  }
  async discardMovement(id: string, expectedRevision: number): Promise<void> {
    return this.http.delete(`/finance/movements/${id}?expectedRevision=${expectedRevision}`);
  }
  async allocate(input: NewCashAllocationInput): Promise<CashAllocationDTO> {
    return allocation(await this.http.post("/finance/allocations", input));
  }
  async postAndAllocate(input: NewCashAllocationInput & { expectedRevision: number }): Promise<CashAllocationDTO> {
    return allocation(await this.http.post("/finance/allocations/post-document", input));
  }
  async party(id: string, signal?: AbortSignal): Promise<FinancialPartyDTO> {
    const result = await this.http.get(`/finance/parties/${encodeURIComponent(id)}`, signal);
    if (!party(result)) throw new ApiContractError("la contraparte financiera");
    return result;
  }
  async recordDocumentPayment(id: string, input: DocumentPaymentInput): Promise<CashAllocationDTO> {
    return allocation(await this.http.post(`/finance/obligations/${id}/payments`, input));
  }
  async allocations(movementId: string, pageNumber = 1, signal?: AbortSignal): Promise<FinancePage<CashAllocationHistoryDTO>> {
    return page(await this.http.get(`/finance/allocations?${params({ movementId, page: pageNumber, limit: 20 })}`, signal), allocationHistory, "el histórico de conciliaciones");
  }
  async reverseAllocation(id: string, reason: string): Promise<CashAllocationDTO> {
    return allocation(await this.http.post(`/finance/allocations/${id}/reverse`, { reason }));
  }
  async voidObligation(id: string, expectedRevision: number, reason: string): Promise<FinancialMutationDTO> {
    return mutation(await this.http.post(`/finance/obligations/${id}/void`, { expectedRevision, reason }), "el documento anulado");
  }
  async reverseMovement(id: string, expectedRevision: number, reason: string): Promise<FinancialMutationDTO> {
    return mutation(await this.http.post(`/finance/movements/${id}/reverse`, { expectedRevision, reason }), "el movimiento revertido");
  }
}
