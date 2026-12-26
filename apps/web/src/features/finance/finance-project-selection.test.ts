import { describe, expect, it } from "vitest";
import type { ProjectDTO } from "@/features/projects/api/projects.api";
import { financeLocation, financeLocationState, financeProjectOptions, resolveFinanceProject } from "./finance-project-selection";

const project = (id: number, nombre = `Obra ${id}`) => ({ id, nombre } as ProjectDTO);

describe("finance project selection", () => {
  it("keeps the explicit selection when search or pagination excludes it", () => {
    const selected = project(7, "Obra seleccionada");
    const page = [project(11), project(12)];

    expect(resolveFinanceProject(7, selected, page)).toBe(selected);
    expect(financeProjectOptions(selected, page).map(item => item.id)).toEqual([7, 11, 12]);
  });

  it("does not duplicate a selected project that is present on the current page", () => {
    const selected = project(7);
    const page = [project(7, "Resultado actualizado"), project(8)];

    expect(financeProjectOptions(selected, page).map(item => item.id)).toEqual([7, 8]);
    expect(resolveFinanceProject(7, null, page)).toBe(page[0]);
  });

  it("keeps the selected project and section in a shareable location", () => {
    expect(financeLocationState("/admin/finance?project=7&tab=cost-plan")).toEqual({ projectId: 7, tab: "cost-plan" });
    expect(financeLocation(7, "cost-plan")).toBe("#/admin/finance?project=7&tab=cost-plan");
    expect(financeLocation(null, "summary")).toBe("#/admin/finance");
  });

  it("rejects invalid project and tab parameters", () => {
    expect(financeLocationState("/admin/finance?project=-2&tab=unknown")).toEqual({ projectId: null, tab: "summary" });
  });

  it("only keeps an exact document filter in the documents section", () => {
    const id = "00000000-0000-4000-8000-0000000000ab";
    expect(financeLocationState(financeLocation(7, "obligations", id.toUpperCase()))).toEqual({ projectId: 7, tab: "obligations", obligationId: id });
    expect(financeLocationState(financeLocation(7, "obligations", "bad"))).toEqual({ projectId: 7, tab: "obligations" });
    expect(financeLocation(7, "movements", id)).not.toContain("document");
  });
});
