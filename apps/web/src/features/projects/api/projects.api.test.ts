import { describe, expect, it } from "vitest";
import { ApiContractError } from "@/shared/lib/contracts";
import { parseProject, parseProjectPage } from "./projects.api";

const project = {
  id: 7,
  estimateId: 91,
  clienteId: 12,
  revision: 2,
  nombre: "Reforma",
  descripcion: "Baño",
  direccion: "Madrid",
  tipo: "Reforma integral",
  estado: "en_curso",
  progreso: 35,
  presupuesto: 12_500,
  financialSummary: null,
  fechaInicio: "2026-12-01T00:00:00.000Z",
  fechaFinPrevista: "2027-02-01T00:00:00.000Z",
  hitos: [{ id: "h1", nombre: "Inicio", completado: true, fecha: "2026-12-01T00:00:00.000Z" }],
};

describe("contrato HTTP de obras", () => {
  it("acepta la vista de cliente sin asignaciones profesionales", () => {
    expect(parseProject(project)).toMatchObject({ id: 7, estimateId: 91, estado: "en_curso" });
  });

  it("rechaza estados y estructuras inesperadas", () => {
    expect(() => parseProject({ ...project, estado: "desconocido" })).toThrow(ApiContractError);
    expect(() => parseProject({ ...project, estimateId: "91" })).toThrow(ApiContractError);
    expect(() => parseProjectPage({ items: [{ ...project, progreso: "35" }], total: 1, page: 1, limit: 20, pages: 1 })).toThrow(ApiContractError);
  });

  it("valida la envoltura paginada", () => {
    expect(parseProjectPage({ items: [project], total: 1, page: 1, limit: 20, pages: 1 }).items).toHaveLength(1);
  });
});
