import { describe, expect, it } from "vitest";
import { readHistoricalProjectParts, readHistoricalProjectScope } from "./historical-project-accounting.js";

const scope = [
  "fila_excel;A;B;C;D;E;F;G;H;I;J;K;L;M",
  "3;Obra;Trabajo contratado;Presupuesto (€);;;;;;;;;Estado;Notas",
  '4;Reforma Norte;"Cocina; baño";1000.005;;;;;;;;;En curso;IVA pendiente de comprobar',
].join("\n");

const parts = [
  "fila_excel;A;B;C;D;E;F;G",
  "1;Obra Reforma Norte · presupuesto por partida;;;;;;",
  "3;;TOTAL;;100;21;121;120.015",
  "4;Contrato;Partida;Sector;Base imponible original (€);IVA 21% original (€);Total original IVA incl. (€);Total final IVA incl. (€)",
  "5;KIT-001 Cocina;Montaje;Carpintería;100;21;121;120.015",
].join("\n");

describe("historical project accounting", () => {
  it("keeps the scope, original status and exact cent rounding", () => {
    expect(readHistoricalProjectScope(scope, " reforma norte ")).toEqual({
      sourceRow: 4, scope: "Cocina; baño", budgetCents: 100001, status: "En curso", notes: "IVA pendiente de comprobar",
    });
  });

  it("keeps original and final prices for the selected work", () => {
    expect(readHistoricalProjectParts(parts, "Reforma Norte")).toEqual([{
      sourceRow: 5, contract: "KIT-001 Cocina", description: "Montaje", category: "Carpintería",
      originalBaseCents: 10000, originalTaxCents: 2100, originalTotalCents: 12100, finalTotalCents: 12002,
    }]);
    expect(() => readHistoricalProjectParts(parts, "Reforma Sur")).toThrow("otra obra");
    expect(() => readHistoricalProjectParts(`${parts}\n${parts.split("\n").at(-1)}`, "Reforma Norte")).toThrow("repetido");
  });
});
