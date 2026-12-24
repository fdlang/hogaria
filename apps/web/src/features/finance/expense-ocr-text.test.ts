import { describe, expect, it } from "vitest";
import { extractExpenseSuggestion } from "./expense-ocr-text";

describe("local receipt OCR", () => {
  it("extracts labelled totals and reconciles category proposals", () => {
    const result = extractExpenseSuggestion("FACTURA F-1\nProveedor: Ferretería\nBroca 5,00\nGasóleo 7,10\nBase imponible: 10,00\nIVA 21% 2,10\nTOTAL A PAGAR 12,10 €");
    expect(result).toEqual({ supplierName: "Ferretería", documentKind: "supplier_invoice", baseCents: 1000, taxCents: 210, grossCents: 1210,
      lines: [{ description: "Broca", category: "tools", grossCents: 500 }, { description: "Gasóleo", category: "fuel", grossCents: 710 }] });
  });
  it("leaves unconfirmed tax and line amounts blank", () => {
    const result = extractExpenseSuggestion("TICKET\nPintura 10,00\nTotal 12,10\nTarjeta 12,10");
    expect(result).toMatchObject({ baseCents: null, taxCents: null, grossCents: 1210, lines: [{ category: "materials", grossCents: null }] });
  });
  it("handles grouping and ambiguous totals", () => {
    expect(extractExpenseSuggestion("TOTAL: 1.234,56 EUR").grossCents).toBe(123456);
    expect(extractExpenseSuggestion("TOTAL 9,00\nTOTAL 12,00").grossCents).toBeNull();
  });
});
