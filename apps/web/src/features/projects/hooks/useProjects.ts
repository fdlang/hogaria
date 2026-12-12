/**
 * Projects hooks — refactored onto the shared useResource primitives.
 * Optimistic updates for the mutation hooks.
 */

import { useCallback, useEffect } from "react";
import { ProjectsApi, ProjectDTO } from "../api/projects.api";
import { useResource, withOptimistic } from "@/shared/hooks/useResource";

export function useProjects(api: ProjectsApi) {
  const resource = useResource<ProjectDTO[]>(signal => api.list(signal), [api]);
  useEffect(() => {
    const refresh = () => { void resource.refresh(); };
    const refreshWhenVisible = () => {
      if (document.visibilityState === "visible") refresh();
    };
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refreshWhenVisible);
    return () => {
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refreshWhenVisible);
    };
  }, [resource.refresh]);
  return resource;
}

export function useProjectPage(api: ProjectsApi, page: number, search: string, status: ProjectDTO["estado"] | "archivado" | "all") {
  return useResource(signal => api.page({ page, search, status }, signal), [api, page, search, status]);
}

export function useProject(api: ProjectsApi, id: number | null) {
  return useResource<ProjectDTO | null>(
    signal => id == null ? Promise.resolve(null) : api.get(id, signal),
    [api, id],
  );
}

// Specialised optimistic helpers used by detail views
export function useProgressUpdater(api: ProjectsApi, resource: ReturnType<typeof useProject>) {
  return useCallback(async (progreso: number) => {
    const current = resource.data;
    if (!current) return;
    await withOptimistic(
      current,
      { ...current, progreso },
      v => resource.setData(v),
      () => api.update(current.id, { progreso, revision: current.revision ?? 0 }),
    );
  }, [api, resource]);
}

export function useMilestoneToggler(api: ProjectsApi, resource: ReturnType<typeof useProject>) {
  return useCallback(async (milestoneId: string | number) => {
    const current = resource.data;
    if (!current) return;
    const nextHitos = current.hitos.map(h => h.id === milestoneId ? { ...h, completado: !h.completado } : h);
    await withOptimistic(
      current,
      { ...current, hitos: nextHitos },
      v => resource.setData(v),
      () => api.update(current.id, { hitos: nextHitos, revision: current.revision ?? 0 }),
    );
  }, [api, resource]);
}
