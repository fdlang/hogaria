import type { EstimateStatus, OpportunityStatus, Project } from "./entities/index.js";
import { ValidationError } from "./errors/index.js";
import { Money, Percentage } from "./value-objects/index.js";

export function historicalProjectKey(name: string): string {
  return name.trim().replace(/\s+/gu, " ").normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

/** Negocio. Un CSV puede identificar una obra sin aportar contrato, cliente ni fechas.
 * Vigente desde 2026-12-27. Revisar 2027-03-27. */
export function createHistoricalProject(source: unknown, now: Date): Project & { historicalImportKey: string } {
  const nombre = typeof source === "string" ? source.trim().replace(/\s+/gu, " ") : "";
  const historicalImportKey = historicalProjectKey(nombre);
  if (!historicalImportKey || nombre.length > 200 || /\p{Cc}/u.test(nombre) || !/[\p{L}\p{N}]/u.test(nombre))
    throw new ValidationError("El nombre de la obra del CSV no es válido", "source");
  return {
    id: 0, nombre, historicalImportKey, descripcion: "", direccion: "", tipo: "Obra histórica",
    clienteId: null, estimateId: null, fechaInicio: null, fechaFinPrevista: null,
    estado: "planificacion", progreso: Percentage.zero(), presupuesto: Money.of(0),
    profesionalesAsignados: [], hitos: [], createdAt: now,
  };
}

export type OpportunityTransitionReason = "manual" | "signed_conversion";

const OPPORTUNITY_TRANSITIONS: Readonly<Record<OpportunityStatus, readonly OpportunityStatus[]>> = {
  nueva: ["contactada", "en_estudio", "descartada"],
  contactada: ["visita_agendada", "en_estudio", "descartada"],
  visita_agendada: ["en_estudio", "descartada"],
  en_estudio: ["descartada"],
  ganada: [],
  descartada: [],
};

export function canTransitionOpportunity(
  from: OpportunityStatus,
  to: OpportunityStatus,
  reason: OpportunityTransitionReason = "manual",
): boolean {
  if (from === to) return true;
  if (to === "ganada") return from === "en_estudio" && reason === "signed_conversion";
  return OPPORTUNITY_TRANSITIONS[from].includes(to);
}

export function isOpenOpportunity(status: OpportunityStatus): boolean {
  return status !== "ganada" && status !== "descartada";
}

export type ProjectReadinessRequirement =
  | "end_after_start"
  | "assigned_professional"
  | "milestone";

export interface ProjectReadinessInput {
  fechaInicio: Date | null;
  fechaFinPrevista: Date | null;
  profesionalesAsignados: readonly { userId: number }[];
  fichasProfesionalesAsignadas?: Project["fichasProfesionalesAsignadas"];
  hitos: readonly { id: string }[];
}

export function canStartProject(input: ProjectReadinessInput): {
  ready: boolean;
  missing: ProjectReadinessRequirement[];
} {
  const missing: ProjectReadinessRequirement[] = [];
  if (!input.fechaInicio || !input.fechaFinPrevista || input.fechaFinPrevista <= input.fechaInicio) missing.push("end_after_start");
  if (input.profesionalesAsignados.length === 0 && !input.fichasProfesionalesAsignadas?.length) missing.push("assigned_professional");
  if (input.hitos.length === 0) missing.push("milestone");
  return { ready: missing.length === 0, missing };
}

export function projectStateViolation(
  state: "planificacion" | "en_curso" | "pausado" | "finalizado",
  progress: number,
): "finalized_progress" | null {
  return state === "finalizado" && progress !== 100 ? "finalized_progress" : null;
}

/** Negocio. El cierre congela el alcance y las obras importadas carecen de contrato.
 * Actualizada el 2026-12-27. Revisar 2027-03-27. */
export function canChangeProjectScope(project: { estado: string; archivedAt?: Date | string | null; historicalImportKey?: string }): boolean {
  return project.estado !== "finalizado" && !project.archivedAt && !project.historicalImportKey;
}

export function canPermanentlyDeleteEstimate(status: EstimateStatus, publishedVersions: number): boolean {
  return ["borrador", "en_revision"].includes(status) && publishedVersions === 0;
}

export function canAdministrativelyCancelEstimate(status: EstimateStatus, publishedVersions = 0): boolean {
  return ["enviado", "rechazado", "caducado"].includes(status) || (status === "en_revision" && publishedVersions > 0);
}

export function canArchiveProject(project: Pick<Project, "archivedAt">): boolean {
  return !project.archivedAt;
}
