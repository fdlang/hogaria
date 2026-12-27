/**
 * Projects feature — API class only.
 * Hooks live in ./hooks/useProjects.ts.
 */

import { ApiClient } from "@/shared/lib/api-client";
import { ApiContractError, isRecord } from "@/shared/lib/contracts";
import type { HistoricalProjectAccountingData } from "@reformapro/domain";

export interface ProjectDTO {
  revision?: number;
  id: number; estimateId?: number; clienteId?: number; nombre: string; descripcion: string;
  direccion: string; tipo: string; historical?: boolean;
  historicalAccounting?: HistoricalProjectAccountingData;
  estado: "planificacion" | "en_curso" | "pausado" | "finalizado";
  progreso: number; presupuesto?: number;
  financialSummary?: {
    baseAmount: number; vatAmount: number; totalAmount: number;
    vatBreakdown: Array<{ rate: number; baseAmount: number; vatAmount: number; totalAmount: number }>;
  } | null;
  fechaInicio: string; fechaFinPrevista: string;
  profesionalesAsignados?: Array<{ userId: number; profesion: string }>;
  fichasProfesionalesAsignadas?: Array<{ profileId: number; nombre: string; profesion: string }>;
  hitos: Array<{ id: string | number; nombre: string; completado: boolean; fecha: string; kind?: "manual" | "contractual"; excluded?: boolean; scopeAmount?: number; vatRate?: number }>;
  archivedAt?: string | null; archiveReason?: string | null;
}
export interface ProjectPage { items: ProjectDTO[]; total: number; page: number; limit: number; pages: number }

const projectStates: ProjectDTO["estado"][] = ["planificacion", "en_curso", "pausado", "finalizado"];
const finiteNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const historicalAccounting = (value: unknown) => value === undefined || (isRecord(value) &&
  (value.scope === undefined || (isRecord(value.scope) && Number.isSafeInteger(value.scope.sourceRow) &&
    typeof value.scope.scope === "string" && typeof value.scope.status === "string" && typeof value.scope.notes === "string" &&
    Number.isSafeInteger(value.scope.budgetCents))) &&
  (value.parts === undefined || (Array.isArray(value.parts) && value.parts.every(part => isRecord(part) &&
    Number.isSafeInteger(part.sourceRow) && typeof part.contract === "string" && typeof part.description === "string" &&
    typeof part.category === "string" && [part.originalBaseCents, part.originalTaxCents, part.originalTotalCents, part.finalTotalCents].every(Number.isSafeInteger)))));
const nullableString = (value: unknown) => value === undefined || value === null || typeof value === "string";

const isFinancialSummary = (value: unknown) => value === undefined || value === null || (
  isRecord(value) && finiteNumber(value.baseAmount) && finiteNumber(value.vatAmount) && finiteNumber(value.totalAmount) &&
  Array.isArray(value.vatBreakdown) && value.vatBreakdown.every(line => isRecord(line) && finiteNumber(line.rate) &&
    finiteNumber(line.baseAmount) && finiteNumber(line.vatAmount) && finiteNumber(line.totalAmount))
);

const isProject = (value: unknown): value is ProjectDTO => isRecord(value) &&
  Number.isSafeInteger(value.id) && (value.revision === undefined || Number.isSafeInteger(value.revision)) &&
  (value.estimateId === undefined || Number.isSafeInteger(value.estimateId)) &&
  (value.clienteId === undefined || Number.isSafeInteger(value.clienteId)) &&
  (value.historical === undefined || typeof value.historical === "boolean") &&
  historicalAccounting(value.historicalAccounting) &&
  typeof value.nombre === "string" && typeof value.descripcion === "string" && typeof value.direccion === "string" &&
  typeof value.tipo === "string" && projectStates.includes(value.estado as ProjectDTO["estado"]) &&
  finiteNumber(value.progreso) && (value.presupuesto === undefined || finiteNumber(value.presupuesto)) &&
  typeof value.fechaInicio === "string" && typeof value.fechaFinPrevista === "string" &&
  Array.isArray(value.hitos) && value.hitos.every(hito => isRecord(hito) &&
    (typeof hito.id === "string" || Number.isSafeInteger(hito.id)) && typeof hito.nombre === "string" &&
    typeof hito.completado === "boolean" && typeof hito.fecha === "string" &&
    (hito.kind === undefined || hito.kind === "manual" || hito.kind === "contractual") &&
    (hito.excluded === undefined || typeof hito.excluded === "boolean") &&
    (hito.scopeAmount === undefined || finiteNumber(hito.scopeAmount)) &&
    (hito.vatRate === undefined || finiteNumber(hito.vatRate))) &&
  (value.profesionalesAsignados === undefined || (Array.isArray(value.profesionalesAsignados) &&
    value.profesionalesAsignados.every(item => isRecord(item) && Number.isSafeInteger(item.userId) && typeof item.profesion === "string"))) &&
  (value.fichasProfesionalesAsignadas === undefined || (Array.isArray(value.fichasProfesionalesAsignadas) &&
    value.fichasProfesionalesAsignadas.every(item => isRecord(item) && Number.isSafeInteger(item.profileId) && typeof item.nombre === "string" && typeof item.profesion === "string"))) &&
  isFinancialSummary(value.financialSummary) && nullableString(value.archivedAt) && nullableString(value.archiveReason);

export const parseProject = (value: unknown): ProjectDTO => {
  if (!isProject(value)) throw new ApiContractError("la obra");
  return value;
};

export const parseProjectPage = (value: unknown): ProjectPage => {
  if (!isRecord(value) || !Array.isArray(value.items) || value.items.some(item => !isProject(item)) ||
    !Number.isSafeInteger(value.total) || !Number.isSafeInteger(value.page) || !Number.isSafeInteger(value.limit) ||
    !Number.isSafeInteger(value.pages)) throw new ApiContractError("las obras paginadas");
  return value as unknown as ProjectPage;
};

export class ProjectsApi {
  constructor(private readonly http: ApiClient) {}
  async list(signal?: AbortSignal): Promise<ProjectDTO[]> {
    const first = await this.page({ page: 1, limit: 100 }, signal);
    const items = [...first.items];
    for (let page = 2; page <= first.pages; page++) {
      items.push(...(await this.page({ page, limit: 100 }, signal)).items);
    }
    return items;
  }
  page(query: { page: number; limit?: number; search?: string; status?: ProjectDTO["estado"] | "archivado" | "all" }, signal?: AbortSignal): Promise<ProjectPage> { const params = new URLSearchParams({ page: String(query.page), limit: String(query.limit ?? 20) }); if (query.search) params.set("search", query.search); if (query.status) params.set("status", query.status); return this.http.get<unknown>(`/projects?${params}`, signal).then(parseProjectPage); }
  get(id: number, signal?: AbortSignal): Promise<ProjectDTO> { return this.http.get<unknown>(`/projects/${id}`, signal).then(parseProject); }
  update(id: number, changes: Partial<ProjectDTO>): Promise<ProjectDTO> { return this.http.patch<unknown>(`/projects/${id}`, changes).then(parseProject); }
  changes(id: number) { return this.http.get<import("@/features/sales/api/sales.api").ChangeOrderDTO[]>(`/projects/${id}/change-orders`); }
  createChange(id: number, borrador: import("@/features/sales/api/sales.api").EstimateDraftDTO) { return this.http.post(`/projects/${id}/change-orders`, { borrador }); }
  editChange(projectId: number, id: number, borrador: import("@/features/sales/api/sales.api").EstimateDraftDTO, revision: number) { return this.http.patch(`/projects/${projectId}/change-orders/${id}`, { borrador, revision }); }
  decideChange(projectId: number, id: number, estado: string, revision: number, password?: string) { return this.http.post(`/projects/${projectId}/change-orders/${id}/transition`, { estado, revision, password }); }
  assign(projectId: number, userId: number): Promise<ProjectDTO> { return this.http.post<unknown>(`/projects/${projectId}/professionals`, { userId }).then(parseProject); }
  assignProfile(projectId: number, profileId: number): Promise<ProjectDTO> { return this.http.post<unknown>(`/projects/${projectId}/professional-profiles/${profileId}`, {}).then(parseProject); }
  unassignProfile(projectId: number, profileId: number): Promise<ProjectDTO> { return this.http.delete<unknown>(`/projects/${projectId}/professional-profiles/${profileId}`).then(parseProject); }
  unassign(projectId: number, userId: number): Promise<ProjectDTO> { return this.http.delete<unknown>(`/projects/${projectId}/professionals/${userId}`).then(parseProject); }
  archive(projectId: number, reason: string, revision: number): Promise<ProjectDTO> { return this.http.post<unknown>(`/projects/${projectId}/archive`, { reason, revision }).then(parseProject); }
  synchronizeMilestones(projectId: number, revision: number): Promise<ProjectDTO> { return this.http.post<unknown>(`/projects/${projectId}/milestones/synchronize`, { revision }).then(parseProject); }
}
