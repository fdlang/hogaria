/**
 * Audit feature — paginated log browser for admins.
 * Supports action filter, userId filter, date range.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { ApiClient } from "@/shared/lib/api-client";
import { RequestSequence } from "@/shared/hooks/request-sequence";

export interface AuditEntryDTO {
  id: string; action: string; userId: number; userName: string;
  details: Record<string, unknown>;
  timestamp: string; ip: string; userAgent: string;
}

export interface AuditPage {
  items: AuditEntryDTO[]; total: number; page: number; limit: number; pages: number;
}

export interface AuditQuery {
  page?: number; limit?: number;
  action?: string | null; userId?: number | null;
  from?: string | null; to?: string | null;
}

export class AuditApi {
  constructor(private readonly http: ApiClient) {}
  query(q: AuditQuery = {}): Promise<AuditPage> {
    const params = new URLSearchParams({ pagination: "2" });
    params.set("page", String((q.page ?? 0) + 1));
    if (q.limit  != null) params.set("limit",  String(q.limit));
    if (q.action)         params.set("action", q.action);
    if (q.userId != null) params.set("userId", String(q.userId));
    if (q.from)           params.set("from",   q.from);
    if (q.to)             params.set("to",     q.to);
    return this.http.get<AuditPage>(`/audit?${params.toString()}`).then(result => ({ ...result, page: result.page - 1 }));
  }
}

export function useAuditLog(api: AuditApi, initialQuery: AuditQuery = {}) {
  const [query, setQuery]     = useState<AuditQuery>({ page: 0, limit: 50, ...initialQuery });
  const [page, setPage]       = useState<AuditPage | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError]     = useState<string | null>(null);
  const requests = useRef(new RequestSequence());

  const fetchPage = useCallback(async (q: AuditQuery) => {
    const request = requests.current.begin();
    setLoading(true); setError(null);
    try { const result = await api.query(q); if (requests.current.isCurrent(request)) setPage(result); }
    catch (e) { if (requests.current.isCurrent(request)) setError((e as { message?: string }).message ?? "Error"); }
    finally   { if (requests.current.isCurrent(request)) setLoading(false); }
  }, [api]);

  useEffect(() => { fetchPage(query); return () => requests.current.invalidate(); }, [query, fetchPage]);

  const setFilter = useCallback((patch: Partial<AuditQuery>) => {
    setQuery(q => ({ ...q, ...patch, page: 0 })); // reset to first page on filter change
  }, []);

  const nextPage = useCallback(() => setQuery(q => ({ ...q, page: (q.page ?? 0) + 1 })), []);
  const prevPage = useCallback(() => setQuery(q => ({ ...q, page: Math.max(0, (q.page ?? 0) - 1) })), []);

  const refresh = useCallback(() => fetchPage(query), [fetchPage, query]);
  return { page, loading, error, query, setFilter, nextPage, prevPage, refresh };
}
