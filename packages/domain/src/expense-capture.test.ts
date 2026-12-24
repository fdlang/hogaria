import { describe, expect, it } from "vitest";
import { canTransitionExpenseCapture, isExpenseCaptureHash } from "./expense-capture.js";

describe("expense capture", () => {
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
