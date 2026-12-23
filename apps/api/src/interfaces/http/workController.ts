import { ValidationError } from "@reformapro/domain";
import type { WorkTrackingUseCases } from "../../application/use-cases/work-tracking.use-cases.js";
import type { HttpRequest, HttpResponse } from "./authController.js";
import { parseOffsetPagination } from "./pagination.js";
type Request = HttpRequest & {
  actorId?: number;
  params: Record<string, string>;
  query: Record<string, string>;
};
export function workController(work: WorkTrackingUseCases) {
  const body = (r: Request): Record<string, unknown> => {
    if (!r.body || typeof r.body !== "object" || Array.isArray(r.body))
      throw new ValidationError("Objeto JSON obligatorio");
    return r.body as Record<string, unknown>;
  };
  const wrap =
    (run: (r: Request) => Promise<unknown>) =>
    async (r: Request): Promise<HttpResponse> => ({
      status: 200,
      headers: { "Cache-Control": "no-store" },
      body: await run(r),
    });
  return {
    current: wrap((r) => work.current(r.actorId!)),
    audit: wrap(async (r) => {
      const pagination = parseOffsetPagination(r.query, { defaultLimit: 50, maxLimit: 50 });
      const result = await work.auditLog(r.actorId!, pagination.index);
      return pagination.version === 2
        ? { ...result, page: pagination.page, limit: 50, pages: Math.max(1, Math.ceil(result.total / 50)), pageBase: 1 }
        : result;
    }),
    list: wrap(async (r) => {
      const input: Record<string, unknown> = { ...r.query };
      const pagination = parseOffsetPagination(r.query, { defaultLimit: 50, maxLimit: 50 });
      delete input.pagination;
      input.page = pagination.index;
      for (const key of ["projectId", "professionalId"])
        if (key in input) input[key] = Number(input[key]);
      const result = await work.list(r.actorId!, input);
      return pagination.version === 2
        ? { ...result, page: pagination.page, limit: result.pageSize, pages: Math.max(1, Math.ceil(result.total / result.pageSize)), pageBase: 1 }
        : result;
    }),
    start: wrap((r) => work.start(r.actorId!, body(r))),
    part: wrap((r) => work.part(r.actorId!, body(r))),
    action: wrap((r) => work.action(r.actorId!, r.params.id!, body(r))),
    history: wrap((r) => work.history(r.actorId!, r.params.id!)),
    rates: wrap((r) => work.rates(r.actorId!, Number(r.params.id))),
    configure: wrap((r) =>
      work.configure(r.actorId!, Number(r.params.id), body(r)),
    ),
    summary: wrap((r) => work.summary(r.actorId!, Number(r.params.id))),
    budget: wrap((r) => work.budget(r.actorId!, Number(r.params.id), body(r))),
  };
}
