import type { EstimateStatus, OpportunityStatus, Project } from "./entities/index.js";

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
  fechaInicio: Date;
  fechaFinPrevista: Date;
  profesionalesAsignados: readonly { userId: number }[];
  fichasProfesionalesAsignadas?: Project["fichasProfesionalesAsignadas"];
  hitos: readonly { id: string }[];
}

export function canStartProject(input: ProjectReadinessInput): {
  ready: boolean;
  missing: ProjectReadinessRequirement[];
} {
  const missing: ProjectReadinessRequirement[] = [];
  if (input.fechaFinPrevista.getTime() <= input.fechaInicio.getTime()) missing.push("end_after_start");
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

/** Regla de negocio. El cierre congela el alcance contractual de la obra.
 * Vigente desde 2026-12-26. Revisar 2027-03-26. */
export function canChangeProjectScope(project: { estado: string; archivedAt?: Date | string | null }): boolean {
  return project.estado !== "finalizado" && !project.archivedAt;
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
