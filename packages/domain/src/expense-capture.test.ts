import { describe, expect, it } from "vitest";
import { canTransitionExpenseCapture, expenseCategoryDirectory, expenseNetCosts, isExpenseCaptureHash, reconcileExpenseReview } from "./expense-capture.js";

describe("expense capture", () => {
  it("allocates documented net costs and preserves the historical fallback", () => {
    const lines = [
      { description: "Broca", category: "tools", grossCents: 121, taxCents: 21 },
      { description: "Mortero", category: "materials", grossCents: 50, taxCents: 0 },
    ];
    expect(reconcileExpenseReview(lines, 150, 21)).toBe(171);
    expect(expenseNetCosts(150, 21, lines)).toEqual([{ category: "tools", cents: 100 }, { category: "materials", cents: 50 }]);
    const historic = lines.map(({ taxCents, ...line }) => line);
    expect(expenseNetCosts(150, 21, historic)).toEqual([{ category: null, cents: 150 }]);
    expect(() => reconcileExpenseReview([lines[0]!, historic[1]!], 150, 21)).toThrow("Concepto 2");
    expect(() => reconcileExpenseReview(lines, 149, 22)).toThrow("IVA de los conceptos");
    expect(() => reconcileExpenseReview([{ ...lines[0]!, taxCents: 122 }], 100, 21)).toThrow("Concepto 1");
    expect(expenseNetCosts(149, 22, lines)).toEqual([{ category: null, cents: 149 }]);
  });
  it("reuses equivalent expense categories and filters incompatible plan names", () => {
    const names = expenseCategoryDirectory(["Aislamiento"], [" Materiales ", "  AISLAMIENTO ", "Gestión   de residuos", "a".repeat(81)]);
    expect(names.get("materiales")).toBe("materials");
    expect(names.get("aislamiento")).toBe("Aislamiento");
    expect(names.get("gestión de residuos")).toBe("Gestión de residuos");
    expect(names.has("a".repeat(81))).toBe(false);
  });
  it("requires human review before approval", () => {
    expect(canTransitionExpenseCapture("pending_analysis", "approved")).toBe(false);
    expect(canTransitionExpenseCapture("processing", "approved")).toBe(false);
    expect(canTransitionExpenseCapture("review_required", "approved")).toBe(true);
    expect(canTransitionExpenseCapture("approved", "pending_analysis")).toBe(false);
  });

  it("accepts only canonical SHA-256 fingerprints", () => {
    expect(isExpenseCaptureHash("a".repeat(64))).toBe(true);
    expect(isExpenseCaptureHash("A".repeat(64))).toBe(false);
    expect(isExpenseCaptureHash("a".repeat(63))).toBe(false);
  });
});
