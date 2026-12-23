import { describe, expect, it } from "vitest";
import { decimalToMilli, eurosToCents, taxCentsFor } from "./finance-form";

describe("financial form amounts", () => {
  it("converts decimal euros without floating-point drift", () => {
    expect(eurosToCents("1.234,56")).toBeNull();
    expect(eurosToCents("1234,56")).toBe(123456);
    expect(eurosToCents("10.5")).toBe(1050);
    expect(eurosToCents("10.555")).toBeNull();
  });
  it("calculates tax in integer cents", () => {
    expect(taxCentsFor(10001, 21)).toBe(2100);
    expect(taxCentsFor(10001.5, 21)).toBeNull();
  });
  it("converts quantities to exact thousandths", () => {
    expect(decimalToMilli("12,345")).toBe(12_345);
    expect(decimalToMilli("0.001")).toBe(1);
    expect(decimalToMilli("1.2345")).toBeNull();
  });
});
