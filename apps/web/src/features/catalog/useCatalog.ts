import { useCallback, useEffect, useRef, useState } from "react";
import type { CatalogPageDTO, SalesApi } from "@/features/sales/api/sales.api";

export function useCatalog(api: SalesApi, query: { page: number; search: string; category: string; includeInactive: boolean; includeArchived: boolean }) {
  const [result, setResult] = useState<CatalogPageDTO>({ items: [], total: 0, page: query.page, limit: 20, pages: 1 });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const request = useRef(0);
  const reload = useCallback(async () => {
    const id = ++request.current;
    setLoading(true);
    setError("");
    try {
      const next = await api.catalogPage(query);
      if (id === request.current) setResult(next);
    } catch {
      if (id === request.current) setError("No se pudo cargar el catálogo. Inténtalo de nuevo.");
    } finally {
      if (id === request.current) setLoading(false);
    }
  }, [api, query.page, query.search, query.category, query.includeInactive, query.includeArchived]);
  useEffect(() => {
    void reload();
    return () => { ++request.current; };
  }, [reload]);
  return { ...result, loading, error, reload };
}
