import { describe, expect, it } from "vitest";
import { applyApprovedScopeDeduction, calculateContractProgress, createContractMilestones, mergeContractMilestones, reconcileContractMilestones, scopeDeductionViolation } from "./project-progress.js";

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

  it("hydrates amounts and tax on legacy contractual milestones without changing their completion", () => {
    const generated = createContractMilestones([line("a", "Pintura", 125)], { type: "estimate", id: 8, version: 1 }, new Date());
    const legacy = { id: generated[0]!.id, nombre: "Pintura", completado: false, fecha: new Date(), kind: "contractual" as const };
    const merged = mergeContractMilestones([legacy], generated);
    expect(merged).toHaveLength(1);
    expect(merged[0]).toMatchObject({ completado: false, weightCents: 12_500, vatRate: 21, source: generated[0]!.source });
    expect(mergeContractMilestones(merged, generated)[0]).toBe(merged[0]);
  });

  it("reconstructs scope amounts without applying approved deductions twice", () => {
    const original = createContractMilestones([line("a", "Pintura", 200)], { type: "estimate", id: 8, version: 1 }, new Date("2026-12-20"));
    const deduction = { titulo: "Una pared menos", validezDias: 30, condicionesPago: "Cliente", garantia: "", notasCliente: "", notasInternas: "", partidas: [line("d", "Reducción", 50)], scopeAdjustment: { type: "deduction" as const, targetMilestoneId: original[0]!.id } };
    const expected = applyApprovedScopeDeduction(original, deduction, 4, new Date("2026-12-13"));
    const once = reconcileContractMilestones([{ ...expected[0]!, completado: false }], expected);
    const twice = reconcileContractMilestones(once, expected);
    expect(twice[0]).toMatchObject({ weightCents: 15_000, completado: false });
  });

  it("preserves the audited progress floor when a legacy project is regularized", () => {
    const milestones = createContractMilestones([line("a", "Pintura", 100)], { type: "estimate", id: 2, version: 1 }, new Date());
    expect(calculateContractProgress(milestones, 60)).toBe(60);
    milestones[0]!.completado = true;
    expect(calculateContractProgress(milestones, 60)).toBe(100);
  });

  it("removes an approved deduction from the progress denominator without marking it completed", () => {
    const milestones = createContractMilestones(
      [line("a", "Pintura retirada", 100), line("b", "Pintura vigente", 300)],
      { type: "estimate", id: 3, version: 1 },
      new Date(),
    );
    milestones[0]!.excludedAt = new Date();
    milestones[0]!.excludedByChangeOrderId = 9;
    milestones[1]!.completado = true;
    expect(calculateContractProgress(milestones)).toBe(100);
    expect(milestones[0]!.completado).toBe(false);
  });

  it("accepts a full deduction matching an unfinished contractual line", () => {
    const milestones = createContractMilestones([line("a", "Pintura", 100)], { type: "estimate", id: 3, version: 1 }, new Date());
    const draft = { titulo: "Retirada", validezDias: 30, condicionesPago: "Aceptación", garantia: "", notasCliente: "", notasInternas: "", partidas: [line("deduction", "Retirada de Pintura", 100)], scopeAdjustment: { type: "deduction" as const, targetMilestoneId: milestones[0]!.id } };
    expect(scopeDeductionViolation(milestones, draft)).toBeNull();
    const adjusted = applyApprovedScopeDeduction(milestones, draft, 7, new Date("2026-12-13"));
    expect(adjusted[0]).toMatchObject({ completado: false, excludedByChangeOrderId: 7 });
    expect(scopeDeductionViolation(adjusted, draft)).toContain("retirada");
  });

  it("reduces a pending contractual milestone without removing its remaining scope", () => {
    const milestones = createContractMilestones([line("paint", "Pintura", 200)], { type: "estimate", id: 8, version: 1 }, new Date("2026-12-20"));
    const draft = { titulo: "Una pared menos", validezDias: 30, condicionesPago: "Solicitado por el cliente", garantia: "", notasCliente: "", notasInternas: "", partidas: [line("deduction", "Reducción parcial de pintura", 50)], scopeAdjustment: { type: "deduction" as const, targetMilestoneId: milestones[0]!.id } };
    expect(scopeDeductionViolation(milestones, draft)).toBeNull();
    const updated = applyApprovedScopeDeduction(milestones, draft, 4, new Date("2026-12-13"));
    expect(updated[0]).toMatchObject({ weightCents: 15_000, completado: false });
    expect(updated[0]?.excludedAt).toBeUndefined();
    expect(scopeDeductionViolation(updated, { ...draft, partidas: [line("excess", "Exceso", 151)] })).toContain("supera");
  });
});
