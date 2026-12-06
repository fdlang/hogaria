import { describe, expect, it } from "vitest";
import { BUSINESS_RULES, BUSINESS_RULES_REVIEWED_AT } from "./index.js";
import { existsSync } from "node:fs";
import { resolve } from "node:path";

describe("business rule governance catalog", () => {
  const isIsoDate = (value: string) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const parsed = new Date(`${value}T00:00:00.000Z`);
    return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
  };

  it("keeps identifiers unique and every rule traceable", () => {
    expect(new Set(BUSINESS_RULES.map(rule => rule.id)).size).toBe(BUSINESS_RULES.length);
    for (const rule of BUSINESS_RULES) {
      expect(rule.description.trim()).not.toBe("");
      expect(rule.implementation.length).toBeGreaterThan(0);
      expect(rule.tests.length).toBeGreaterThan(0);
      expect(rule.metrics.length).toBeGreaterThan(0);
      expect(new Set(rule.metrics.map(metric => metric.id)).size).toBe(rule.metrics.length);
      expect(isIsoDate(rule.validFrom), `${rule.id}: validFrom`).toBe(true);
      expect(isIsoDate(rule.reviewedAt), `${rule.id}: reviewedAt`).toBe(true);
      expect(isIsoDate(rule.nextReview), `${rule.id}: nextReview`).toBe(true);
      if (rule.validUntil) expect(isIsoDate(rule.validUntil), `${rule.id}: validUntil`).toBe(true);
      expect(Date.parse(rule.reviewedAt)).toBeGreaterThanOrEqual(Date.parse(rule.validFrom));
      expect(Date.parse(rule.nextReview)).toBeGreaterThanOrEqual(Date.parse(rule.validFrom));
      expect(Date.parse(rule.nextReview)).toBeGreaterThanOrEqual(Date.parse(rule.reviewedAt));
      expect(Date.parse(rule.nextReview)).toBeGreaterThanOrEqual(Date.parse(BUSINESS_RULES_REVIEWED_AT));
      if (rule.validUntil) {
        expect(Date.parse(rule.validUntil)).toBeGreaterThanOrEqual(Date.parse(rule.validFrom));
        expect(Date.parse(rule.nextReview)).toBeLessThanOrEqual(Date.parse(rule.validUntil));
      }
      if (rule.origin === "legal_fiscal") expect(rule.externalValidation).toBeDefined();
      if (rule.validationStatus === "pending") expect(rule.externalValidation).toBeDefined();
      if (rule.validationStatus === "validated") {
        expect(rule.externalValidation).toBeDefined();
        expect(rule.validatedAt && isIsoDate(rule.validatedAt)).toBe(true);
      }
      if (rule.status === "draft") expect(rule.blockedReason?.trim()).toBeTruthy();
      if (rule.status === "obsolete") {
        expect(rule.validUntil).not.toBeNull();
        expect(rule.obsoleteReason?.trim()).toBeTruthy();
        expect(rule.supersededBy).toBeDefined();
      }
      for (const path of [...rule.implementation, ...rule.tests]) {
        expect(existsSync(resolve(process.cwd(), "../..", path)), `${rule.id}: ${path}`).toBe(true);
      }
    }
  });
});
