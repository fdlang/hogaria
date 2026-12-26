import { describe, expect, it } from "vitest";
import { expenseNetCosts, reconcileExpenseReview } from "@reformapro/domain";
import { extractExpenseSuggestion } from "./expense-ocr-text";

describe("local receipt OCR", () => {
  it("reconciles all six product lines when the original amounts are readable", () => {
    const result = extractExpenseSuggestion(`OBRAMAT ALCORCÓN
VENTA
FONTANERIA - CALEFACCION
MANGUITO 90-110MM EXTENS BCO 230-570MM
8474407448239
12.75
LATIGUILLO 50CM 3/8"-1/2"H DN-8 NYLON
8424902409143
2.10
LLAVE CORTE ESCU CORTA 1/2"-3/8" M 2UDS
8428519088760 2 x 4.65 9.30
ALARGADERA MARSELLA 1/2" H-M R-R LATON
8435196717951 3 x 0.70 2.10
PINTURA - DROGUERIA
P SPRAY MT400ML BCO
8427744157579
6.95
HERRAMIENTAS
GUANTE USO GENERAL TACTIL PL/ FOAM T9
8423752241545
2.05
TOTAL 9 ART. (EUR) 35.25
IVA INCLUIDO
EFECTIVO 50.00
CAMBIO 14.75
21.00% : 6.12 BI: 29.13
Factura simplificada`);
    expect(result).toMatchObject({ grossCents: 3525, baseCents: 2913, taxCents: 612 });
    expect(result.lines.map(line => [line.category, line.grossCents])).toEqual([
      ["materials", 1275], ["materials", 210], ["materials", 930], ["materials", 210],
      ["materials", 695], ["tools", 205],
    ]);
    // Tax on individual products is supplied here for testing category attribution.
    // The receipt only provides tax for the whole purchase.
    const taxPerLine = [222, 36, 161, 36, 121, 36];
    const reviewed = result.lines.map((line, index) => ({
      ...line, grossCents: line.grossCents!, taxCents: taxPerLine[index]!,
    }));
    expect(reconcileExpenseReview(reviewed, 2913, 612)).toBe(3525);
    const costs = expenseNetCosts(2913, 612, reviewed);
    expect(costs.filter(line => line.category === "materials").reduce((sum, line) => sum + line.cents, 0)).toBe(2744);
    expect(costs.filter(line => line.category === "tools")).toEqual([{ category: "tools", cents: 169 }]);
    expect(expenseNetCosts(2913, 612, result.lines.map(line => ({ ...line, grossCents: line.grossCents! })))).toEqual([
      { category: null, cents: 2913 },
    ]);
  });
  it("keeps legible amounts from the damaged receipt and leaves doubtful amounts blank", () => {
    const result = extractExpenseSuggestion(`r do —— —
o OBRAMAT ALCORCÓN —
EUR
f MANGUITO 90-110MM EXTENS BCI 230-570MM
| 8474407448239 12.75
LATIGUILLO 50CM 3/8"-1/2"H DN-8 NYLON
8424902409143 Ze |
LLAVE CORTE ESCU CORTA 1/2"-3/8" M 2uDS T
I 8428519088760 2 x 4.65 9230 ¡E
ALARGADERA MARSELLA 1/2" H-M R-R LATON Fo E
8435196717951 3 x 0.70 210
PINTURA - DROGUERTA —
GUANTE USO GENERAL TACTIL PL/ FOAM T9 Fo
8423752241')45 2.05 Fo
TOTAL 9 ART, (EL) 5.7 |
IVA INCLUIDO |
EFECTIVO 50.00 |
CAMBIO 14.75
21,00% 6, 12B[ 29,13
Factura simplificada emitida por 50009833`);
    expect(result).toMatchObject({
      supplierName: "OBRAMAT", documentKind: "expense_receipt", grossCents: 3525, baseCents: 2913, taxCents: 612,
      lines: [
        { description: expect.stringMatching(/^MANGUITO/), category: "materials", grossCents: 1275 },
        { description: expect.stringMatching(/^LATIGUILLO/), category: "materials", grossCents: null },
        { description: expect.stringMatching(/^LLAVE CORTE/), category: "materials", grossCents: null },
        { description: expect.stringMatching(/^ALARGADERA/), category: "materials", grossCents: 210 },
        { description: expect.stringMatching(/^GUANTE/), category: "tools", grossCents: 205 },
      ],
    });
  });
  it("extracts a balanced Obramat breakdown from a second reading of the same photo", () => {
    const text = `OBRAMAT
MANGUITO
8474407448239 12.75
LATIGUILLO
8424902409143 2.10
LLAVE CORTE
8428519088760 2 X 4:65 9.30
ALARGADERA
8435196717951 3 x 0.70 2.10
SPRAY
8427744157579 6,95
GUANTE
842375224145 2,05
JOTAL 9 ART, (ELA) EA`;
    expect(extractExpenseSuggestion(text).lines.every(line => line.grossCents === null)).toBe(true);
    expect(extractExpenseSuggestion(text, 3525).lines.map(line => line.grossCents)).toEqual([
      1275, 210, 930, 210, 695, 205,
    ]);
    expect(extractExpenseSuggestion(text.replace("2 X 4:65", "2Xx 4.65"), 3525).lines[2]?.grossCents).toBe(930);
    expect(extractExpenseSuggestion(text, 3524).lines.every(line => line.grossCents === null)).toBe(true);
    expect(extractExpenseSuggestion(text.replace("4:65", "4:60"), 3525).lines[2]?.grossCents).toBeNull();
  });
  it("ignores an impossible partial subtotal and does not infer a missing amount from the total", () => {
    const receipt = (total: string) => extractExpenseSuggestion(`OBRAMAT
MANGUITO
8474407448239 12.75
LATIGUILLO
8424902409143 Ze
TOTAL 2 ART. (EUR) ${total}`);
    expect(receipt("12.75").lines.map(line => line.grossCents)).toEqual([null, null]);
    expect(receipt("15.00").lines.map(line => line.grossCents)).toEqual([1275, null]);
  });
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
