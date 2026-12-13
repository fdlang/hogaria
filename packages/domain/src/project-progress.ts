import type { EstimateLine, ProjectMilestone, ProjectMilestoneSource } from "./entities/index.js";
import { calculateEstimateLineTotals } from "./financial.js";

export type ContractMilestoneSource = Omit<ProjectMilestoneSource, "lineId">;

const milestoneId = (source: ContractMilestoneSource, lineId: string) =>
  `${source.type}:${source.id}:${source.version ?? 0}:${lineId}`;

export function createContractMilestones(
  lines: readonly EstimateLine[],
  source: ContractMilestoneSource,
  targetDate: Date,
): ProjectMilestone[] {
  return lines.map((line) => ({
    id: milestoneId(source, line.id),
    nombre: line.descripcion.trim(),
    completado: false,
    fecha: new Date(targetDate),
    kind: "contractual",
    source: { ...source, lineId: line.id },
    weightCents: Math.max(0, Math.round(calculateEstimateLineTotals(line).totalSinIva * 100)),
  }));
}

export function mergeContractMilestones(
  current: readonly ProjectMilestone[],
  incoming: readonly ProjectMilestone[],
): ProjectMilestone[] {
  const known = new Set(current.map((item) => item.id));
  return [...current, ...incoming.filter((item) => !known.has(item.id))];
}

export function hasContractMilestones(milestones: readonly ProjectMilestone[]): boolean {
  return milestones.some((item) => item.kind === "contractual");
}

/**
 * Earned-value progress: a contractual line contributes only when completed.
 * Manual planning milestones never change contractual progress.
 */
export function calculateContractProgress(milestones: readonly ProjectMilestone[], legacyFloor = 0): number | null {
  const contractual = milestones.filter((item) => item.kind === "contractual");
  if (contractual.length === 0) return null;
  const total = contractual.reduce((sum, item) => sum + Math.max(0, item.weightCents ?? 0), 0);
  if (total === 0) {
    const completed = contractual.filter((item) => item.completado).length;
    return Math.max(legacyFloor, Math.round(completed * 100 / contractual.length));
  }
  const completed = contractual.reduce(
    (sum, item) => sum + (item.completado ? Math.max(0, item.weightCents ?? 0) : 0),
    0,
  );
  return Math.max(legacyFloor, Math.round(completed * 100 / total));
}
