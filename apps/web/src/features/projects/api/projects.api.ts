/**
 * Projects feature — API class only.
 * Hooks live in ./hooks/useProjects.ts.
 */

import { ApiClient } from "@/shared/lib/api-client";

export interface ProjectDTO {
  revision?: number;
  id: number; nombre: string; descripcion: string;
  direccion: string; tipo: string;
  estado: "planificacion" | "en_curso" | "pausado" | "finalizado";
  progreso: number; presupuesto?: number;
  financialSummary?: {
    baseAmount: number; vatAmount: number; totalAmount: number;
    vatBreakdown: Array<{ rate: number; baseAmount: number; vatAmount: number; totalAmount: number }>;
  } | null;
  fechaInicio: string; fechaFinPrevista: string;
  profesionalesAsignados?: Array<{ userId: number; profesion: string }>;
  hitos: Array<{ id: string | number; nombre: string; completado: boolean; fecha: string }>;
  archivedAt?: string | null; archiveReason?: string | null;
}
export interface ProjectPage { items: ProjectDTO[]; total: number; page: number; limit: number; pages: number }

export class ProjectsApi {
  constructor(private readonly http: ApiClient) {}
  async list(): Promise<ProjectDTO[]> {
    const first = await this.page({ page: 1, limit: 100 });
    if (first.pages > 5) throw new Error("Hay demasiadas obras para este selector. Acota la búsqueda.");
    const remaining = await Promise.all(Array.from({ length: Math.max(0, first.pages - 1) }, (_, index) => this.page({ page: index + 2, limit: 100 })));
    return [first, ...remaining].flatMap(result => result.items);
  }
  page(query: { page: number; limit?: number; search?: string; status?: ProjectDTO["estado"] | "archivado" | "all" }): Promise<ProjectPage> { const params = new URLSearchParams({ page: String(query.page), limit: String(query.limit ?? 20) }); if (query.search) params.set("search", query.search); if (query.status) params.set("status", query.status); return this.http.get(`/projects?${params}`); }
  get(id: number):                     Promise<ProjectDTO>     { return this.http.get(`/projects/${id}`); }
  update(id: number, changes: Partial<ProjectDTO>): Promise<ProjectDTO> { return this.http.patch(`/projects/${id}`, changes); }
  changes(id: number) { return this.http.get<import("@/features/sales/api/sales.api").ChangeOrderDTO[]>(`/projects/${id}/change-orders`); }
  createChange(id: number, borrador: import("@/features/sales/api/sales.api").EstimateDraftDTO) { return this.http.post(`/projects/${id}/change-orders`, { borrador }); }
  editChange(projectId: number, id: number, borrador: import("@/features/sales/api/sales.api").EstimateDraftDTO, revision: number) { return this.http.patch(`/projects/${projectId}/change-orders/${id}`, { borrador, revision }); }
  decideChange(projectId: number, id: number, estado: string, revision: number, password?: string) { return this.http.post(`/projects/${projectId}/change-orders/${id}/transition`, { estado, revision, password }); }
  assign(projectId: number, userId: number): Promise<ProjectDTO> { return this.http.post(`/projects/${projectId}/professionals`, { userId }); }
  unassign(projectId: number, userId: number):                    Promise<ProjectDTO> { return this.http.delete(`/projects/${projectId}/professionals/${userId}`); }
  archive(projectId: number, reason: string, revision: number): Promise<ProjectDTO> { return this.http.post(`/projects/${projectId}/archive`, { reason, revision }); }
}
