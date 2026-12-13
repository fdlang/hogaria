import type { EstimateDraft, EstimateLine, ProjectMilestone, ProjectMilestoneSource } from "./entities/index.js";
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
    vatRate: line.iva,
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

export function scopeDeductionViolation(
  milestones: readonly ProjectMilestone[],
  draft: EstimateDraft,
): string | null {
  const adjustment = draft.scopeAdjustment;
  if (adjustment?.type !== "deduction") return null;
  if (draft.partidas.length !== 1) return "Una reducción de alcance debe contener exactamente una partida";
  const target = milestones.find(item => item.id === adjustment.targetMilestoneId);
  if (!target || target.kind !== "contractual") return "La partida original ya no está disponible";
  if (target.completado) return "No se puede retirar una partida ya terminada";
  if (target.excludedAt) return "La partida ya fue retirada del alcance";
  if (!target.weightCents || target.weightCents < 1) return "La partida no tiene un importe contractual retirable";
  const line = draft.partidas[0]!;
  const lineCents = Math.round(calculateEstimateLineTotals(line).totalSinIva * 100);
  if (lineCents < 1 || lineCents > target.weightCents || line.iva !== target.vatRate)
    return "El importe supera el alcance pendiente o el IVA no coincide con la partida contractual";
  return null;
}

export function applyApprovedScopeDeduction(
  milestones: readonly ProjectMilestone[],
  draft: EstimateDraft,
  changeOrderId: number,
  approvedAt: Date,
): ProjectMilestone[] {
  const adjustment = draft.scopeAdjustment;
  if (adjustment?.type !== "deduction") return [...milestones];
  const deductionCents = Math.round(calculateEstimateLineTotals(draft.partidas[0]!).totalSinIva * 100);
  return milestones.map(item => {
    if (item.id !== adjustment.targetMilestoneId) return item;
    const remainingCents = Math.max(0, (item.weightCents ?? 0) - deductionCents);
    return remainingCents === 0
      ? { ...item, weightCents: 0, excludedAt: new Date(approvedAt), excludedByChangeOrderId: changeOrderId }
      : { ...item, weightCents: remainingCents };
  });
}

/**
 * Earned-value progress: a contractual line contributes only when completed.
 * Manual planning milestones never change contractual progress.
 */
export function calculateContractProgress(milestones: readonly ProjectMilestone[], legacyFloor = 0): number | null {
  const contractual = milestones.filter((item) => item.kind === "contractual" && !item.excludedAt);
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
