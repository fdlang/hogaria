import { describe, expect, it } from "vitest";
import { canTransitionExpenseCapture, expenseCategoryDirectory, isExpenseCaptureHash } from "./expense-capture.js";

describe("expense capture", () => {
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
