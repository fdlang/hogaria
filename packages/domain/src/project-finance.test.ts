import { describe, expect, it } from "vitest";
import {
  calculateCashAllocation,
  calculateCompanyCashTotals,
  calculateCashBoxBalance,
  calculateBankBalance,
  treasuryTransferIssue,
  treasuryBalanceCheckIssue,
  treasuryBalanceDifference,
  canAssignToBankAccount,
  canAssignToCashBox,
  canRecordDocumentPayment,
  calculateProjectCashForecast,
  calculateProjectFinancialSummary,
  compareProjectCosts,
  cashDueStatus,
  projectCostAlert,
  reconcileHistoricalFinancialSummary,
  canTransitionCashMovement,
  canDiscardCashMovement,
  canTransitionFinancialDocument,
  canDiscardFinancialDocument,
  isFinancialObligationClassificationValid,
  isCashDirectionValidForParty,
  isCostPlanClassificationValid,
  canDiscardCostPlanEntry,
  canTransitionCostPlanEntry,
  calculateCostPlanLine,
  isCostPlanDateRangeValid,
  isFinancialAttachmentTargetValid,
} from "./project-finance.js";

describe("project financial governance", () => {
  it("requires a note for a discrepancy and disallows negative counted cash", () => {
    const check = { bankAccountId: null, recordedCents: 500, verifiedCents: 500, note: null };
    expect(treasuryBalanceCheckIssue(check)).toBeNull();
    expect(treasuryBalanceCheckIssue({ ...check, verifiedCents: 495 })).toBe("missing_note");
    expect(treasuryBalanceCheckIssue({ ...check, verifiedCents: -1 })).toBe("negative_cash");
    expect(treasuryBalanceCheckIssue({ ...check, bankAccountId: "bank", verifiedCents: -1, note: "Descubierto" })).toBeNull();
    expect(treasuryBalanceCheckIssue({ ...check, recordedCents: -Number.MAX_SAFE_INTEGER })).toBe("invalid_balance");
    expect(treasuryBalanceDifference(500, 495)).toBe(-5);
  });
  it("only accepts positive transfers between distinct opened accounts for an elapsed date", () => {
    const data = { id: "t", sourceBankId: "bank", destinationBankId: null, occurredOn: "2026-12-10", amountCents: 500, reference: null };
    const issue = (change = {}) => treasuryTransferIssue({ ...data, ...change }, "2026-12-09", "2026-12-10", "2026-12-11");
    expect(issue()).toBeNull();
    expect(issue({ sourceBankId: null })).toBe("same_account");
    expect(issue({ amountCents: 0 })).toBe("invalid_amount");
    expect(issue({ occurredOn: "2026-12-09" })).toBe("before_opening");
    expect(issue({ occurredOn: "2026-12-12" })).toBe("future_date");
  });
  it("uses a signed bank opening balance and excludes physical cash, drafts and earlier movements", () => {
    const opening = "2026-12-10";
    const movement = { status: "confirmed", method: "card", occurredOn: opening } as const;
    expect(canAssignToBankAccount(movement, opening)).toBe(true);
    expect(canAssignToBankAccount({ ...movement, method: "cash" }, opening)).toBe(false);
    expect(canAssignToBankAccount({ ...movement, status: "draft" }, opening)).toBe(false);
    expect(canAssignToBankAccount(movement, "2026-12-11")).toBe(false);
    expect(calculateBankBalance(-2_000, 10_000, 500)).toBe(7_500);
  });
  it("uses the opening count and accepts only confirmed cash movements from the opening date", () => {
    const opening = "2026-12-10";
    const movement = { status: "confirmed", method: "cash", occurredOn: opening } as const;
    expect(canAssignToCashBox(movement, opening)).toBe(true);
    expect(canAssignToCashBox({ ...movement, occurredOn: "2026-12-09" }, opening)).toBe(false);
    expect(canAssignToCashBox({ ...movement, status: "reversed" }, opening)).toBe(false);
    expect(canAssignToCashBox({ ...movement, method: "transfer" }, opening)).toBe(false);
    expect(calculateCashBoxBalance(10000, 2500, 3525)).toBe(8975);
    expect(calculateCashBoxBalance(0, 0, 1)).toBe(-1);
  });
  it("calculates company cash in cents, including a negative net balance", () => {
    expect(calculateCompanyCashTotals(1_000, 1_001)).toEqual({
      confirmedReceiptsCents: 1_000, confirmedPaymentsCents: 1_001, netCashCents: -1,
    });
    expect(calculateCompanyCashTotals(0, 0).netCashCents).toBe(0);
    expect(() => calculateCompanyCashTotals(10.5, 1)).toThrow(RangeError);
  });
  it("offers a recorded payment only for a posted payable with a positive balance", () => {
    const document = { direction: "payable", status: "posted", grossCents: 500 } as const;
    expect(canRecordDocumentPayment(document, 0)).toBe(true);
    expect(canRecordDocumentPayment(document, 499)).toBe(true);
    expect(canRecordDocumentPayment(document, 500)).toBe(false);
    expect(canRecordDocumentPayment(document, -1)).toBe(false);
    expect(canRecordDocumentPayment({ ...document, direction: "receivable" }, 0)).toBe(false);
    expect(canRecordDocumentPayment({ ...document, status: "draft" }, 0)).toBe(false);
  });
  it("distinguishes calendar days without inferring an absent due date", () => {
    expect(cashDueStatus(null, "2027-01-16")).toBe("undated");
    expect(cashDueStatus("2027-01-15", "2027-01-16")).toBe("overdue");
    expect(cashDueStatus("2027-01-16", "2027-01-16")).toBe("today");
    expect(cashDueStatus("2027-01-17", "2027-01-16")).toBe("scheduled");
  });
  it.each([
    ["Materiales", 100, 101, "over_budget"],
    ["Materiales", 100, 100, null],
    ["Materiales", 100, 99, null],
    ["Materiales", 0, 1, "over_budget"],
    ["Materiales", null, 1, "unbudgeted"],
    ["Materiales", null, 0, null],
    [null, null, 1, "unclassified"],
  ] as const)("classifies actual cost alerts for %s with budget %s and actual %s", (category, budgetCents, actualCents, expected) => {
    expect(projectCostAlert({ category, budgetCents, actualCents }, true)).toBe(expected);
  });
  it("does not flag a missing category budget when the whole project has no approved plan", () => {
    expect(projectCostAlert({ category: "Materiales", budgetCents: null, actualCents: 100 }, false)).toBeNull();
    expect(projectCostAlert({ category: null, budgetCents: null, actualCents: 100 }, false)).toBe("unclassified");
  });
  it("preserves zero budgets, unattributed costs and separate commitments", () => {
    expect(compareProjectCosts([
      { category: "Materiales", source: "budget", cents: 100 },
      { category: "materials", source: "actual", cents: 120 },
      { category: "MATERIALES", source: "commitment", cents: 80 },
      { category: "Pintura  decorativa", source: "budget", cents: 0 },
      { category: "pintura decorativa", source: "actual", cents: 10 },
      { category: null, source: "actual", cents: 30 },
    ])).toEqual([
      { category: "Materiales", budgetCents: 100, committedCents: 80, actualCents: 120, deviationCents: 20 },
      { category: "Pintura decorativa", budgetCents: 0, committedCents: 0, actualCents: 10, deviationCents: 10 },
      { category: null, budgetCents: null, committedCents: 0, actualCents: 30, deviationCents: null },
    ]);
  });
  it("maps private financial evidence only to its compatible record", () => {
    expect(isFinancialAttachmentTargetValid("offer", "cost_plan_entry")).toBe(true);
    expect(isFinancialAttachmentTargetValid("purchase_order", "obligation")).toBe(false);
    expect(isFinancialAttachmentTargetValid("supplier_invoice", "obligation")).toBe(true);
    expect(isFinancialAttachmentTargetValid("expense_receipt", "cost_plan_entry")).toBe(false);
  });

  it("keeps revenue sources with clients and cost sources with non-client parties", () => {
    expect(isFinancialObligationClassificationValid("receivable", "estimate", "client")).toBe(true);
    expect(isFinancialObligationClassificationValid("receivable", "supplier_invoice", "client")).toBe(false);
    expect(isFinancialObligationClassificationValid("payable", "supplier_invoice", "supplier")).toBe(true);
    expect(isFinancialObligationClassificationValid("payable", "work_entry", "professional")).toBe(true);
    expect(isFinancialObligationClassificationValid("payable", "expense_receipt", "client")).toBe(false);
    expect(isFinancialObligationClassificationValid("payable", "change_order", "client")).toBe(true);
    expect(isCashDirectionValidForParty("inflow", "client")).toBe(true);
    expect(isCashDirectionValidForParty("outflow", "client")).toBe(true);
    expect(isCashDirectionValidForParty("outflow", "supplier")).toBe(true);
    expect(isCashDirectionValidForParty("inflow", "professional")).toBe(false);
  });

  it("keeps posted documents and confirmed movements immutable except for reversal", () => {
    expect(canDiscardFinancialDocument("draft")).toBe(true);
    expect(canDiscardFinancialDocument("posted")).toBe(false);
    expect(canDiscardFinancialDocument("voided")).toBe(false);
    expect(canTransitionFinancialDocument("draft", "posted")).toBe(true);
    expect(canTransitionFinancialDocument("posted", "draft")).toBe(false);
    expect(canTransitionFinancialDocument("posted", "voided")).toBe(true);
    expect(canTransitionFinancialDocument("voided", "posted")).toBe(false);

    expect(canTransitionCashMovement("draft", "confirmed")).toBe(true);
    expect(canDiscardCashMovement("draft")).toBe(true);
    expect(canDiscardCashMovement("confirmed")).toBe(false);
    expect(canDiscardCashMovement("reversed")).toBe(false);
    expect(canTransitionCashMovement("confirmed", "draft")).toBe(false);
    expect(canTransitionCashMovement("confirmed", "reversed")).toBe(true);
    expect(canTransitionCashMovement("reversed", "confirmed")).toBe(false);
  });

  it("separates project budgets from supplier commitments", () => {
    expect(isCostPlanClassificationValid("budget", null)).toBe(true);
    expect(isCostPlanClassificationValid("budget", "party-1")).toBe(false);
    expect(isCostPlanClassificationValid("commitment", "party-1")).toBe(true);
    expect(isCostPlanClassificationValid("commitment", null)).toBe(false);
    expect(canDiscardCostPlanEntry("draft")).toBe(true);
    expect(canTransitionCostPlanEntry("draft", "approved")).toBe(true);
    expect(canTransitionCostPlanEntry("approved", "cancelled")).toBe(true);
    expect(canTransitionCostPlanEntry("cancelled", "approved")).toBe(false);
  });

  it("calculates cost-plan quantities and VAT with integer half-up rounding", () => {
    expect(calculateCostPlanLine(1_500, 1_001, 2_100)).toEqual({ amountCents: 1_502, taxCents: 315, grossCents: 1_817 });
    expect(() => calculateCostPlanLine(0, 1_000, 2_100)).toThrow("Cantidad de coste inválida");
    expect(() => calculateCostPlanLine(1_000, 1_000, 10_001)).toThrow("IVA de coste inválido");
  });

  it("keeps optional cost-plan dates ordered and date-only", () => {
    expect(isCostPlanDateRangeValid(null, null)).toBe(true);
    expect(isCostPlanDateRangeValid("2027-01-10", "2027-01-31")).toBe(true);
    expect(isCostPlanDateRangeValid("2027-02-01", "2027-01-31")).toBe(false);
    expect(isCostPlanDateRangeValid("01/02/2027", null)).toBe(false);
  });

  it("requires explicit allocations and never distributes a payment proportionally", () => {
    expect(calculateCashAllocation({
      movementAmountCents: 10_000,
      previouslyAllocatedCents: 1_000,
      allocations: [
        { documentId: "invoice-a", amountCents: 4_000, outstandingCents: 7_000 },
        { documentId: "invoice-b", amountCents: 2_500, outstandingCents: 2_500 },
      ],
    })).toEqual({
      newlyAllocatedCents: 6_500,
      totalAllocatedCents: 7_500,
      unallocatedCents: 2_500,
    });
  });

  it("rejects duplicate, excessive and fractional-cent allocations", () => {
    expect(() => calculateCashAllocation({
      movementAmountCents: 10_000,
      previouslyAllocatedCents: 0,
      allocations: [
        { documentId: "invoice-a", amountCents: 4_000, outstandingCents: 7_000 },
        { documentId: "invoice-a", amountCents: 2_000, outstandingCents: 7_000 },
      ],
    })).toThrow(RangeError);

    expect(() => calculateCashAllocation({
      movementAmountCents: 5_000,
      previouslyAllocatedCents: 0,
      allocations: [{ documentId: "invoice-a", amountCents: 5_001, outstandingCents: 7_000 }],
    })).toThrow(RangeError);

    expect(() => calculateCashAllocation({
      movementAmountCents: 5_000,
      previouslyAllocatedCents: 0,
      allocations: [{ documentId: "invoice-a", amountCents: 1.5, outstandingCents: 7_000 }],
    })).toThrow(RangeError);
  });

  it("separates contractual, cost and cash balances without hiding advances", () => {
    expect(calculateProjectFinancialSummary({
      initialContractNetCents: 1_000_000,
      approvedChangeOrdersNetCents: 100_000,
      approvedChangeOrderReductionsNetCents: 0,
      customerObligationsGrossCents: 1_331_000,
      customerReceiptsCents: 1_200_000,
      customerCreditsGrossCents: 0,
      customerRefundsCents: 0,
      approvedCostBudgetNetCents: 700_000,
      committedCostNetCents: 620_000,
      incurredCostNetCents: 650_000,
      supplierObligationsGrossCents: 786_500,
      supplierPaymentsCents: 680_000,
    })).toEqual({
      contractedRevenueCents: 1_100_000,
      receivableCents: 131_000,
      customerCreditCents: 0,
      costBudgetCents: 700_000,
      committedCostCents: 620_000,
      incurredCostCents: 650_000,
      payableCents: 106_500,
      supplierPrepaymentCents: 0,
      projectedMarginCents: 400_000,
      currentCashPositionCents: 520_000,
    });
  });

  it("keeps expected flows outside current cash and calculates the projected position", () => {
    expect(calculateProjectCashForecast({
      currentCashPositionCents: 520_000,
      receivableCents: 131_000,
      payableCents: 106_500,
    })).toEqual({
      currentCashPositionCents: 520_000,
      expectedInflowsCents: 131_000,
      expectedOutflowsCents: 106_500,
      projectedCashPositionCents: 544_500,
    });
  });

  it("subtracts approved scope reductions and exposes an overpayment as customer credit", () => {
    expect(calculateProjectFinancialSummary({
      initialContractNetCents: 500_000,
      approvedChangeOrdersNetCents: 50_000,
      approvedChangeOrderReductionsNetCents: 100_000,
      customerObligationsGrossCents: 665_500,
      customerReceiptsCents: 600_000,
      customerCreditsGrossCents: 121_000,
      customerRefundsCents: 0,
      approvedCostBudgetNetCents: null,
      committedCostNetCents: 0,
      incurredCostNetCents: 0,
      supplierObligationsGrossCents: 0,
      supplierPaymentsCents: 0,
    })).toMatchObject({
      contractedRevenueCents: 450_000,
      receivableCents: 0,
      customerCreditCents: 55_500,
      currentCashPositionCents: 600_000,
    });
  });

  it("keeps historical financial reads available without changing credits or cash", () => {
    const historicalInput = {
      initialContractNetCents: 0,
      approvedChangeOrdersNetCents: 0,
      approvedChangeOrderReductionsNetCents: 50_000,
      customerObligationsGrossCents: 0,
      customerReceiptsCents: 60_500,
      customerCreditsGrossCents: 60_500,
      customerRefundsCents: 0,
      approvedCostBudgetNetCents: null,
      committedCostNetCents: 0,
      incurredCostNetCents: 0,
      supplierObligationsGrossCents: 0,
      supplierPaymentsCents: 0,
    };

    const reconciled = reconcileHistoricalFinancialSummary(historicalInput);

    expect(reconciled).toEqual({
      input: { ...historicalInput, approvedChangeOrderReductionsNetCents: 0 },
      uncoveredReductionNetCents: 50_000,
    });
    expect(calculateProjectFinancialSummary(reconciled.input)).toMatchObject({
      contractedRevenueCents: 0,
      customerCreditCents: 121_000,
      currentCashPositionCents: 60_500,
    });
  });

  it("rejects scope reductions greater than the contracted revenue", () => {
    expect(() => calculateProjectFinancialSummary({
      initialContractNetCents: 50_000,
      approvedChangeOrdersNetCents: 0,
      approvedChangeOrderReductionsNetCents: 50_001,
      customerObligationsGrossCents: 0,
      customerReceiptsCents: 0,
      customerCreditsGrossCents: 0,
      customerRefundsCents: 0,
      approvedCostBudgetNetCents: null,
      committedCostNetCents: 0,
      incurredCostNetCents: 0,
      supplierObligationsGrossCents: 0,
      supplierPaymentsCents: 0,
    })).toThrow("cannot exceed contracted revenue");
  });

  it("rejects negative, unsafe or non-integer monetary inputs", () => {
    const valid = {
      initialContractNetCents: 1,
      approvedChangeOrdersNetCents: 0,
      approvedChangeOrderReductionsNetCents: 0,
      customerObligationsGrossCents: 1,
      customerReceiptsCents: 0,
      customerCreditsGrossCents: 0,
      customerRefundsCents: 0,
      approvedCostBudgetNetCents: null,
      committedCostNetCents: 0,
      incurredCostNetCents: 0,
      supplierObligationsGrossCents: 0,
      supplierPaymentsCents: 0,
    };
    expect(calculateProjectFinancialSummary(valid).projectedMarginCents).toBeNull();
    expect(() => calculateProjectFinancialSummary({ ...valid, incurredCostNetCents: -1 })).toThrow(RangeError);
    expect(() => calculateProjectFinancialSummary({ ...valid, incurredCostNetCents: 1.2 })).toThrow(RangeError);
    expect(() => calculateProjectFinancialSummary({ ...valid, incurredCostNetCents: Number.MAX_SAFE_INTEGER + 1 })).toThrow(RangeError);
    expect(() => calculateProjectFinancialSummary({
      ...valid,
      initialContractNetCents: Number.MAX_SAFE_INTEGER,
      approvedChangeOrdersNetCents: 1,
    })).toThrow(RangeError);
  });
});
