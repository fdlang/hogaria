import { EXPENSE_CATEGORY_LABELS, type ExpenseCategory } from "./expense-capture.js";

export type FinancialDocumentStatus = "draft" | "posted" | "voided";
export type CashMovementStatus = "draft" | "confirmed" | "reversed";
export type FinancialPartyKind = "client" | "supplier" | "professional" | "other";
export const EXTERNAL_FINANCIAL_PARTY_KINDS = ["supplier", "professional", "other"] as const satisfies readonly FinancialPartyKind[];
export type FinancialDirection = "receivable" | "payable";
export type CashDirection = "inflow" | "outflow";
/** Regla de negocio. Caja real refleja operaciones ya realizadas en la fecha civil de Madrid.
 * Vigente desde 2026-12-26. Revisar 2027-03-26. */
export function isCashDateRealized(occurredOn: string, now: Date): boolean {
  const today = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Madrid" }).format(now);
  return occurredOn <= today;
}
export type FinancialSourceType =
  | "estimate"
  | "change_order"
  | "supplier_invoice"
  | "expense_receipt"
  | "work_entry"
  | "service_receivable"
  | "opening_balance";
export type CashMethod = "transfer" | "cash" | "card" | "direct_debit" | "other";
export type CostPlanEntryKind = "budget" | "commitment";
export type CostPlanEntryStatus = "draft" | "approved" | "cancelled";
export type CostPlanVersionStatus = "draft" | "approved" | "superseded" | "cancelled";
export const COST_PLAN_MEASUREMENT_UNITS = ["m²", "ml", "ud", "h", "global"] as const;
export type CostPlanMeasurementUnit = typeof COST_PLAN_MEASUREMENT_UNITS[number];
export const FINANCIAL_ATTACHMENT_KINDS = ["offer", "purchase_order", "supplier_invoice", "expense_receipt"] as const;
export type FinancialAttachmentKind = typeof FINANCIAL_ATTACHMENT_KINDS[number];
export type FinancialAttachmentTargetType = "cost_plan_entry" | "obligation";

export interface CostComparisonAmount {
  category: string | null;
  source: "budget" | "commitment" | "actual";
  cents: number;
}

/** HOG-FIN-016. Business origin: flag actionable exceptions in the approved
 * cost plan. Effective 2026-12-26; review 2027-03-26. */
export function projectCostAlert(row: { category: string | null; budgetCents: number | null; actualCents: number }, hasApprovedBudget: boolean) {
  if (row.actualCents <= 0) return null;
  if (row.category === null) return "unclassified";
  if (row.budgetCents === null) return hasApprovedBudget ? "unbudgeted" : null;
  return row.actualCents > row.budgetCents ? "over_budget" : null;
}

/** HOG-FIN-017. Business origin: track explicitly documented cash dates.
 * Effective 2026-12-26; review 2027-03-26. */
export function cashDueStatus(dueOn: string | null, today: string) {
  if (dueOn === null) return "undated";
  if (dueOn < today) return "overdue";
  return dueOn === today ? "today" : "scheduled";
}

/** HOG-FIN-014. Business origin: compare approved plans and incurred costs
 * on a net basis. Effective 2026-12-26; review 2027-03-26. */
export function compareProjectCosts(amounts: readonly CostComparisonAmount[]) {
  const categories = new Map<string | null, {
    category: string | null; budgetCents: number | null; committedCents: number; actualCents: number;
  }>();
  for (const amount of amounts) {
    const raw = amount.category?.normalize("NFC").trim().replace(/\s+/g, " ") || null;
    const category = raw && Object.hasOwn(EXPENSE_CATEGORY_LABELS, raw.toLowerCase())
      ? EXPENSE_CATEGORY_LABELS[raw.toLowerCase() as ExpenseCategory] : raw;
    const key = category?.normalize("NFC").toLocaleLowerCase("es") ?? null;
    const row = categories.get(key) ?? { category, budgetCents: null, committedCents: 0, actualCents: 0 };
    assertCents(amount.cents, "coste");
    if (amount.source === "budget") row.budgetCents = (row.budgetCents ?? 0) + amount.cents;
    if (amount.source === "commitment") row.committedCents += amount.cents;
    if (amount.source === "actual") row.actualCents += amount.cents;
    for (const total of [row.budgetCents ?? 0, row.committedCents, row.actualCents]) assertCents(total, "total de categoría");
    categories.set(key, row);
  }
  return [...categories.values()].map(row => ({
    ...row, deviationCents: row.budgetCents === null ? null : row.actualCents - row.budgetCents,
  })).sort((a, b) => a.category === null ? 1 : b.category === null ? -1 : a.category.localeCompare(b.category, "es"));
}

export function isFinancialObligationClassificationValid(
  direction: FinancialDirection,
  sourceType: FinancialSourceType,
  partyKind: FinancialPartyKind,
): boolean {
  if (direction === "receivable") {
    return partyKind === "client" && ["estimate", "change_order", "opening_balance", "service_receivable"].includes(sourceType);
  }
  if (partyKind === "client") return sourceType === "change_order";
  return ["supplier_invoice", "expense_receipt", "work_entry", "opening_balance"].includes(sourceType);
}

/** Negocio, a validar por gestor. Un servicio con referencia documental puede imputarse
 * al cliente de la obra o a su cliente histórico sin cuenta. Vigente 2026-12-27. Revisar 2027-03-27. */
export function canCreateProjectReceivable(project: { id: number; clienteId: number | null }, party: FinancialParty, sourceType: FinancialSourceType): boolean {
  if (party.kind !== "client") return false;
  if (party.historicalProjectId !== undefined) {
    return sourceType === "service_receivable" && project.clienteId === null && party.historicalProjectId === project.id;
  }
  return project.clienteId !== null && party.userId === project.clienteId;
}

export function isCashDirectionValidForParty(direction: CashDirection, partyKind: FinancialPartyKind): boolean {
  return partyKind === "client" ? ["inflow", "outflow"].includes(direction) : direction === "outflow";
}

export interface FinancialParty {
  id: string;
  kind: FinancialPartyKind;
  userId: number | null;
  historicalProjectId?: number;
  name: string;
  revision: number;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

/** HOG-FIN-026. Regla de negocio: corregir la identidad operativa conservando
 * las relaciones financieras. Vigente desde 2026-12-26. Revisar 2027-03-26. */
export function canEditFinancialPartyKind(party: Pick<FinancialParty, "kind" | "userId">): boolean {
  return party.userId === null && party.kind !== "client";
}

export function isFinancialPartyUserLinkValid(kind: FinancialPartyKind, userId: number | null): boolean {
  if (kind === "professional") return true;
  return (kind === "client") === (userId !== null);
}

/** Negocio. Un cobro histórico admite un cliente operativo de su propia obra.
 * Las obras con cliente contractual conservan la vinculación a su cuenta.
 * Vigente desde 2026-12-27. Revisar 2027-03-27. */
export function isHistoricalCashPartyEligible(
  direction: CashDirection,
  party: Pick<FinancialParty, "kind" | "userId" | "historicalProjectId">,
  projectId: number,
  clientId: number | null,
): boolean {
  if (direction === "outflow") return party.kind !== "client";
  if (party.kind !== "client") return false;
  return clientId !== null ? party.userId === clientId : party.historicalProjectId === projectId;
}

export interface FinancialObligation {
  id: string;
  projectId: number;
  partyId: string;
  direction: FinancialDirection;
  sourceType: FinancialSourceType;
  sourceId: string;
  currency: "EUR";
  baseCents: number;
  taxCents: number;
  grossCents: number;
  status: FinancialDocumentStatus;
  postedAt: string | null;
  voidedAt: string | null;
  voidReason: string | null;
  revision: number;
  createdBy: number;
  createdAt: string;
  updatedAt: string;
}

export interface CashMovement {
  id: string;
  partyId: string;
  direction: CashDirection;
  occurredOn: string;
  amountCents: number;
  currency: "EUR";
  method: CashMethod;
  reference: string | null;
  status: CashMovementStatus;
  confirmedAt: string | null;
  reversedAt: string | null;
  reversalReason: string | null;
  idempotencyKey: string;
  revision: number;
  createdBy: number;
  createdAt: string;
  updatedAt: string;
}

export function calculateCompanyCashTotals(confirmedReceiptsCents: number, confirmedPaymentsCents: number) {
  assertCents(confirmedReceiptsCents, "confirmedReceiptsCents");
  assertCents(confirmedPaymentsCents, "confirmedPaymentsCents");
  return {
    confirmedReceiptsCents,
    confirmedPaymentsCents,
    netCashCents: confirmedReceiptsCents - confirmedPaymentsCents,
  };
}

export interface CashBoxOpening { openingOn: string; openingCents: number; }
export interface BankAccount extends CashBoxOpening { id: string; name: string; }
export interface BankAccountTotals extends BankAccount { receiptsCents: number; paymentsCents: number; }

export interface TreasuryBalanceCheckInput {
  id: string;
  bankAccountId: string | null;
  recordedCents: number;
  verifiedCents: number;
  note: string | null;
}

export interface TreasuryBalanceCheck extends TreasuryBalanceCheckInput {
  checkedBy: number;
  checkedAt: string;
}

export function treasuryBalanceDifference(recordedCents: number, verifiedCents: number): number {
  assertSafeCalculation(recordedCents, "recordedCents");
  assertSafeCalculation(verifiedCents, "verifiedCents");
  const difference = verifiedCents - recordedCents;
  assertSafeCalculation(difference, "differenceCents");
  return difference;
}

export function treasuryBalanceCheckIssue(input: Pick<TreasuryBalanceCheckInput, "bankAccountId" | "recordedCents" | "verifiedCents" | "note">) {
  if (input.bankAccountId === null && input.verifiedCents < 0) return "negative_cash";
  if (!Number.isSafeInteger(input.recordedCents) || !Number.isSafeInteger(input.verifiedCents) ||
      !Number.isSafeInteger(input.verifiedCents - input.recordedCents)) return "invalid_balance";
  if (treasuryBalanceDifference(input.recordedCents, input.verifiedCents) !== 0 && !input.note?.trim()) return "missing_note";
  return null;
}

export interface TreasuryTransferInput {
  id: string;
  sourceBankId: string | null;
  destinationBankId: string | null;
  occurredOn: string;
  amountCents: number;
  reference: string | null;
}

export interface TreasuryTransfer extends TreasuryTransferInput {
  createdBy: number;
  reversal: { reason: string; reversedAt: string; reversedBy: number } | null;
}

export function treasuryTransferIssue(input: TreasuryTransferInput, sourceOpening: string, destinationOpening: string, today: string) {
  if (input.sourceBankId === input.destinationBankId) return "same_account";
  if (!Number.isSafeInteger(input.amountCents) || input.amountCents <= 0) return "invalid_amount";
  if (input.occurredOn > today) return "future_date";
  if (input.occurredOn < sourceOpening || input.occurredOn < destinationOpening) return "before_opening";
  return null;
}

export function canAssignToBankAccount(movement: { status: CashMovementStatus; method: string; occurredOn: string }, openingOn: string): boolean {
  return movement.status === "confirmed" && ["transfer", "card", "direct_debit", "other"].includes(movement.method) &&
    movement.occurredOn >= openingOn;
}

export function calculateBankBalance(openingCents: number, receiptsCents: number, paymentsCents: number): number {
  assertSafeCalculation(openingCents, "openingCents");
  assertCents(receiptsCents, "receiptsCents");
  assertCents(paymentsCents, "paymentsCents");
  const balance = openingCents + (receiptsCents - paymentsCents);
  assertSafeCalculation(balance, "bankBalanceCents");
  return balance;
}

export function canAssignToCashBox(movement: Pick<CashMovement, "status" | "method" | "occurredOn">, openingOn: string): boolean {
  return movement.status === "confirmed" && movement.method === "cash" && movement.occurredOn >= openingOn;
}

export function calculateCashBoxBalance(openingCents: number, receiptsCents: number, paymentsCents: number): number {
  assertCents(openingCents, "openingCents");
  return calculateBankBalance(openingCents, receiptsCents, paymentsCents);
}

export interface CashAllocation {
  id: string;
  idempotencyKey: string;
  cashMovementId: string;
  obligationId: string;
  amountCents: number;
  reversalOf: string | null;
  reason: string | null;
  createdBy: number;
  createdAt: string;
}

export interface CostPlanEntry {
  id: string;
  idempotencyKey: string;
  projectId: number;
  partyId: string | null;
  planVersionId: string | null;
  planVersionNumber: number | null;
  planVersionStatus: CostPlanVersionStatus | null;
  planVersionRevision: number | null;
  kind: CostPlanEntryKind;
  category: string;
  description: string;
  quantityMilli: number;
  measurementUnit: CostPlanMeasurementUnit;
  unitPriceCents: number;
  amountCents: number;
  vatRateBasisPoints: number | null;
  plannedStartOn: string | null;
  plannedEndOn: string | null;
  currency: "EUR";
  status: CostPlanEntryStatus;
  approvedAt: string | null;
  cancelledAt: string | null;
  cancellationReason: string | null;
  revision: number;
  createdBy: number;
  createdAt: string;
  updatedAt: string;
}

export interface CostPlanVersion {
  id: string;
  projectId: number;
  versionNumber: number;
  status: CostPlanVersionStatus;
  approvedAt: string | null;
  supersededAt: string | null;
  cancelledAt: string | null;
  cancellationReason: string | null;
  revision: number;
  createdBy: number;
  createdAt: string;
  updatedAt: string;
}

export interface FinancialAttachment {
  id: string;
  projectId: number;
  fileId: number;
  kind: FinancialAttachmentKind;
  targetType: FinancialAttachmentTargetType;
  targetId: string;
  revision: number;
  removedAt: string | null;
  removalReason: string | null;
  removedBy: number | null;
  createdBy: number;
  createdAt: string;
}

export function isFinancialAttachmentTargetValid(kind: FinancialAttachmentKind, targetType: FinancialAttachmentTargetType): boolean {
  return (["offer", "purchase_order"] as FinancialAttachmentKind[]).includes(kind)
    ? targetType === "cost_plan_entry"
    : targetType === "obligation";
}

export function isCostPlanClassificationValid(kind: CostPlanEntryKind, partyId: string | null): boolean {
  return kind === "budget" ? partyId === null : partyId !== null;
}

export function calculateCostPlanLine(quantityMilli: number, unitPriceCents: number, vatRateBasisPoints: number) {
  if (!Number.isSafeInteger(quantityMilli) || quantityMilli < 1 || quantityMilli > 10_000_000) throw new RangeError("Cantidad de coste inválida");
  if (!Number.isSafeInteger(unitPriceCents) || unitPriceCents < 1 || unitPriceCents > 900_000_000) throw new RangeError("Precio unitario de coste inválido");
  if (!Number.isSafeInteger(vatRateBasisPoints) || vatRateBasisPoints < 0 || vatRateBasisPoints > 10_000) throw new RangeError("IVA de coste inválido");
  const amount = (BigInt(quantityMilli) * BigInt(unitPriceCents) + 500n) / 1000n;
  const tax = (amount * BigInt(vatRateBasisPoints) + 5000n) / 10_000n;
  const gross = amount + tax;
  if (gross > BigInt(Number.MAX_SAFE_INTEGER)) throw new RangeError("Importe de coste fuera del rango seguro");
  return { amountCents: Number(amount), taxCents: Number(tax), grossCents: Number(gross) };
}

export function isCostPlanDateRangeValid(startOn: string | null, endOn: string | null): boolean {
  const valid = (value: string | null) => {
    if (value === null) return true;
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
    if (!match) return false;
    const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
    return date.toISOString().slice(0, 10) === value;
  };
  return valid(startOn) && valid(endOn) && (!startOn || !endOn || startOn <= endOn);
}

export const canDiscardCostPlanEntry = (status: CostPlanEntryStatus): boolean => status === "draft";
export function canEditCostPlanEntry(entry: Pick<CostPlanEntry, "status" | "planVersionId" | "planVersionStatus">): boolean {
  return entry.status === "draft" && (!entry.planVersionId || entry.planVersionStatus === "draft");
}
export const canTransitionCostPlanEntry = (from: CostPlanEntryStatus, to: "approved" | "cancelled"): boolean =>
  (from === "draft" && to === "approved") || (from === "approved" && to === "cancelled") || from === to;

const financialDocumentTransitions: Readonly<
  Record<FinancialDocumentStatus, readonly FinancialDocumentStatus[]>
> = {
  draft: ["posted"],
  posted: ["voided"],
  voided: [],
};

const cashMovementTransitions: Readonly<
  Record<CashMovementStatus, readonly CashMovementStatus[]>
> = {
  draft: ["confirmed"],
  confirmed: ["reversed"],
  reversed: [],
};

export const canTransitionFinancialDocument = (
  from: FinancialDocumentStatus,
  to: FinancialDocumentStatus,
): boolean => from === to || financialDocumentTransitions[from].includes(to);

export const canDiscardFinancialDocument = (status: FinancialDocumentStatus): boolean => status === "draft";

export const canTransitionCashMovement = (
  from: CashMovementStatus,
  to: CashMovementStatus,
): boolean => from === to || cashMovementTransitions[from].includes(to);

export const canDiscardCashMovement = (status: CashMovementStatus): boolean => status === "draft";

function assertCents(value: number, field: string): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`${field} debe expresarse en céntimos enteros no negativos`);
  }
}

function assertSafeCalculation(value: number, field: string): void {
  if (!Number.isSafeInteger(value)) {
    throw new RangeError(`${field} supera el rango monetario permitido`);
  }
}

export function canRecordDocumentPayment(document: Pick<FinancialObligation, "direction" | "status" | "grossCents">, allocatedCents: number): boolean {
  return document.direction === "payable" && document.status === "posted" && allocatedCents >= 0 && allocatedCents < document.grossCents;
}

export interface CashAllocationDraft {
  documentId: string;
  amountCents: number;
  outstandingCents: number;
}

export interface CashAllocationInput {
  movementAmountCents: number;
  previouslyAllocatedCents: number;
  allocations: readonly CashAllocationDraft[];
}

export interface CashAllocationResult {
  newlyAllocatedCents: number;
  totalAllocatedCents: number;
  unallocatedCents: number;
}

export function calculateCashAllocation(input: CashAllocationInput): CashAllocationResult {
  assertCents(input.movementAmountCents, "movementAmountCents");
  assertCents(input.previouslyAllocatedCents, "previouslyAllocatedCents");
  if (input.previouslyAllocatedCents > input.movementAmountCents) {
    throw new RangeError("La conciliación previa supera el movimiento");
  }

  const documentIds = new Set<string>();
  let newlyAllocatedCents = 0;
  for (const allocation of input.allocations) {
    const documentId = allocation.documentId.trim();
    if (!documentId || documentIds.has(documentId)) {
      throw new RangeError("Cada documento solo puede aparecer una vez por conciliación");
    }
    documentIds.add(documentId);
    assertCents(allocation.amountCents, "amountCents");
    assertCents(allocation.outstandingCents, "outstandingCents");
    if (allocation.amountCents === 0 || allocation.amountCents > allocation.outstandingCents) {
      throw new RangeError("La asignación debe ser positiva y no superar el saldo del documento");
    }
    newlyAllocatedCents += allocation.amountCents;
    if (!Number.isSafeInteger(newlyAllocatedCents)) {
      throw new RangeError("La suma conciliada supera el rango monetario permitido");
    }
  }

  const totalAllocatedCents = input.previouslyAllocatedCents + newlyAllocatedCents;
  if (!Number.isSafeInteger(totalAllocatedCents) || totalAllocatedCents > input.movementAmountCents) {
    throw new RangeError("La conciliación supera el importe del movimiento");
  }
  return {
    newlyAllocatedCents,
    totalAllocatedCents,
    unallocatedCents: input.movementAmountCents - totalAllocatedCents,
  };
}

export interface ProjectFinancialSummaryInput {
  initialContractNetCents: number;
  approvedChangeOrdersNetCents: number;
  approvedChangeOrderReductionsNetCents: number;
  customerObligationsGrossCents: number;
  customerReceiptsCents: number;
  customerCreditsGrossCents: number;
  customerRefundsCents: number;
  approvedCostBudgetNetCents: number | null;
  committedCostNetCents: number;
  incurredCostNetCents: number;
  supplierObligationsGrossCents: number;
  supplierPaymentsCents: number;
}

export interface ProjectFinancialSummary {
  contractedRevenueCents: number;
  receivableCents: number;
  customerCreditCents: number;
  costBudgetCents: number | null;
  committedCostCents: number;
  incurredCostCents: number;
  payableCents: number;
  supplierPrepaymentCents: number;
  projectedMarginCents: number | null;
  currentCashPositionCents: number;
}

export interface HistoricalFinancialSummaryReconciliation {
  input: ProjectFinancialSummaryInput;
  uncoveredReductionNetCents: number;
}

export interface ProjectCashForecastInput {
  currentCashPositionCents: number;
  receivableCents: number;
  payableCents: number;
}

export interface ProjectCashForecast {
  currentCashPositionCents: number;
  expectedInflowsCents: number;
  expectedOutflowsCents: number;
  projectedCashPositionCents: number;
}

/**
 * Business rule: cash already reconciled remains separate from outstanding
 * receivables and payables. Origin: business/accounting control. Assumption:
 * posted documents are expected future flows, never current cash. Valid from
 * 2026-12-13. Next review: 2027-03-13 (accounting adviser validation pending).
 */
export function calculateProjectCashForecast(input: ProjectCashForecastInput): ProjectCashForecast {
  assertSafeCalculation(input.currentCashPositionCents, "currentCashPositionCents");
  assertCents(input.receivableCents, "receivableCents");
  assertCents(input.payableCents, "payableCents");
  const projectedCashPositionCents = input.currentCashPositionCents + input.receivableCents - input.payableCents;
  assertSafeCalculation(projectedCashPositionCents, "projectedCashPositionCents");
  return {
    currentCashPositionCents: input.currentCashPositionCents,
    expectedInflowsCents: input.receivableCents,
    expectedOutflowsCents: input.payableCents,
    projectedCashPositionCents,
  };
}

/**
 * Business rule HOG-FIN-010: a historical contract gap must remain visible and
 * regularizable without making the economic read model unavailable. Only the
 * reduction used by derived totals is capped to registered contractual revenue;
 * credits, receipts, refunds, costs and cash are never changed. Origin: technical
 * compatibility and security. Assumption: signed historical documents remain the
 * source of truth for the pending explicit regularization. Valid from 2026-12-13.
 * Next review: 2027-01-13.
 */
export function reconcileHistoricalFinancialSummary(
  input: ProjectFinancialSummaryInput,
): HistoricalFinancialSummaryReconciliation {
  assertCents(input.initialContractNetCents, "initialContractNetCents");
  assertCents(input.approvedChangeOrdersNetCents, "approvedChangeOrdersNetCents");
  assertCents(input.approvedChangeOrderReductionsNetCents, "approvedChangeOrderReductionsNetCents");
  const registeredRevenueCents = input.initialContractNetCents + input.approvedChangeOrdersNetCents;
  assertSafeCalculation(registeredRevenueCents, "registeredRevenueCents");
  const uncoveredReductionNetCents = Math.max(
    0,
    input.approvedChangeOrderReductionsNetCents - registeredRevenueCents,
  );
  if (uncoveredReductionNetCents === 0) return { input, uncoveredReductionNetCents };
  return {
    input: { ...input, approvedChangeOrderReductionsNetCents: registeredRevenueCents },
    uncoveredReductionNetCents,
  };
}

export function calculateProjectFinancialSummary(
  input: ProjectFinancialSummaryInput,
): ProjectFinancialSummary {
  for (const [field, value] of Object.entries(input)) if (value !== null) assertCents(value, field);

  const maximumReducibleRevenueCents = input.initialContractNetCents + input.approvedChangeOrdersNetCents;
  if (input.approvedChangeOrderReductionsNetCents > maximumReducibleRevenueCents) {
    throw new RangeError("approvedChangeOrderReductionsNetCents cannot exceed contracted revenue");
  }
  const contractedRevenueCents = input.initialContractNetCents + input.approvedChangeOrdersNetCents - input.approvedChangeOrderReductionsNetCents;
  const customerBalanceCents = input.customerObligationsGrossCents - input.customerCreditsGrossCents - input.customerReceiptsCents + input.customerRefundsCents;
  const supplierBalanceCents = input.supplierObligationsGrossCents - input.supplierPaymentsCents;
  const projectedMarginCents = input.approvedCostBudgetNetCents === null ? null : contractedRevenueCents - input.approvedCostBudgetNetCents;
  const currentCashPositionCents = input.customerReceiptsCents - input.customerRefundsCents - input.supplierPaymentsCents;
  assertSafeCalculation(contractedRevenueCents, "contractedRevenueCents");
  assertSafeCalculation(customerBalanceCents, "customerBalanceCents");
  assertSafeCalculation(supplierBalanceCents, "supplierBalanceCents");
  if (projectedMarginCents !== null) assertSafeCalculation(projectedMarginCents, "projectedMarginCents");
  assertSafeCalculation(currentCashPositionCents, "currentCashPositionCents");

  return {
    contractedRevenueCents,
    receivableCents: Math.max(0, customerBalanceCents),
    customerCreditCents: Math.max(0, -customerBalanceCents),
    costBudgetCents: input.approvedCostBudgetNetCents,
    committedCostCents: input.committedCostNetCents,
    incurredCostCents: input.incurredCostNetCents,
    payableCents: Math.max(0, supplierBalanceCents),
    supplierPrepaymentCents: Math.max(0, -supplierBalanceCents),
    projectedMarginCents,
    currentCashPositionCents,
  };
}
