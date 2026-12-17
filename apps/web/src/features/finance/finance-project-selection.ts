import type { ProjectDTO } from "@/features/projects/api/projects.api";

export function resolveFinanceProject(
  projectId: number | null,
  detailedProject: ProjectDTO | null,
  pageItems: ProjectDTO[],
): ProjectDTO | null {
  if (projectId === null) return null;
  if (detailedProject?.id === projectId) return detailedProject;
  return pageItems.find(item => item.id === projectId) ?? null;
}

export function financeProjectOptions(selected: ProjectDTO | null, pageItems: ProjectDTO[]): ProjectDTO[] {
  if (!selected || pageItems.some(item => item.id === selected.id)) return pageItems;
  return [selected, ...pageItems];
}
