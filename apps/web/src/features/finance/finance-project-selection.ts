import type { ProjectDTO } from "@/features/projects/api/projects.api";

export const FINANCE_TABS = ["summary", "forecast", "cost-plan", "obligations", "movements", "parties"] as const;
export type FinanceTab = typeof FINANCE_TABS[number];

export function financeLocationState(currentPath: string): { projectId: number | null; tab: FinanceTab; obligationId?: string; movementId?: string } {
  const query = currentPath.split("?")[1]?.split("#")[0] ?? "";
  const params = new URLSearchParams(query);
  const projectParam = params.get("project");
  const rawProjectId = projectParam === null ? Number.NaN : Number(projectParam);
  const rawTab = params.get("tab");
  const obligationId = params.get("document");
  const movementId = params.get("movement");
  return {
    projectId: Number.isSafeInteger(rawProjectId) && rawProjectId > 0 ? rawProjectId : null,
    tab: FINANCE_TABS.includes(rawTab as FinanceTab) ? rawTab as FinanceTab : "summary",
    ...(rawTab === "obligations" && obligationId && /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(obligationId)
      ? { obligationId: obligationId.toLowerCase() } : {}),
    ...(rawTab === "movements" && movementId && /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(movementId)
      ? { movementId: movementId.toLowerCase() } : {}),
  };
}

export function financeLocation(projectId: number | null, tab: FinanceTab, resourceId?: string): string {
  const params = new URLSearchParams();
  if (projectId !== null) params.set("project", String(projectId));
  if (tab !== "summary") params.set("tab", tab);
  if (tab === "obligations" && resourceId) params.set("document", resourceId);
  if (tab === "movements" && resourceId) params.set("movement", resourceId);
  const query = params.toString();
  return `#/admin/finance${query ? `?${query}` : ""}`;
}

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
