import { describe, expect, it } from "vitest";
import type { ProjectDTO } from "@/features/projects/api/projects.api";
import { financeProjectOptions, resolveFinanceProject } from "./finance-project-selection";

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
});
