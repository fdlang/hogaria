import { describe, expect, it } from "vitest";
import { calculateContractProgress, createContractMilestones, mergeContractMilestones } from "./project-progress.js";

const line = (id: string, descripcion: string, precioVentaUnitario: number) => ({
  id, categoria: "Obra", descripcion, cantidad: 1, unidad: "ud",
  precioVentaUnitario, costeUnitario: null, descuento: 0, iva: 21,
});

describe("contractual project progress", () => {
  it("creates stable milestones and weights progress by net contract value", () => {
    const milestones = createContractMilestones(
      [line("a", "Demolición", 100), line("b", "Instalación", 300)],
      { type: "estimate", id: 8, version: 2 },
      new Date("2026-12-31"),
    );
    milestones[0]!.completado = true;
    expect(milestones.map(item => item.id)).toEqual(["estimate:8:2:a", "estimate:8:2:b"]);
    expect(calculateContractProgress(milestones)).toBe(25);
  });

  it("ignores manual milestones and merges approved scope idempotently", () => {
    const base = [{ id: "manual", nombre: "Visita", completado: true, fecha: new Date(), kind: "manual" as const }];
    const extra = createContractMilestones([line("a", "Pintura", 0)], { type: "change_order", id: 4 }, new Date());
    const once = mergeContractMilestones(base, extra);
    expect(mergeContractMilestones(once, extra)).toHaveLength(2);
    expect(calculateContractProgress(once)).toBe(0);
    once[1]!.completado = true;
    expect(calculateContractProgress(once)).toBe(100);
  });

  it("preserves the audited progress floor when a legacy project is regularized", () => {
    const milestones = createContractMilestones([line("a", "Pintura", 100)], { type: "estimate", id: 2, version: 1 }, new Date());
    expect(calculateContractProgress(milestones, 60)).toBe(60);
    milestones[0]!.completado = true;
    expect(calculateContractProgress(milestones, 60)).toBe(100);
  });
});
