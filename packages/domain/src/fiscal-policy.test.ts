import { describe, expect, it } from "vitest";
import { ValidationError } from "./errors/index.js";
import { fiscalDateInMadrid, fiscalPolicyAt } from "./fiscal-policy.js";

describe("fecha fiscal de Hogaria", () => {
  it("usa el día civil de Madrid alrededor de medianoche UTC", () => {
    expect(fiscalDateInMadrid(new Date("2026-12-31T23:30:00.000Z"))).toBe("2027-01-01");
    expect(fiscalPolicyAt(new Date("2026-12-31T23:30:00.000Z")).externalValidation).toBe("gestor");
  });

  it("rechaza fechas inválidas", () => {
    expect(() => fiscalDateInMadrid(new Date(Number.NaN))).toThrow(ValidationError);
  });
});
