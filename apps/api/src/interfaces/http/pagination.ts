import { ValidationError } from "@reformapro/domain/errors";

export function wantsPagination(query?: Record<string, string | undefined>): boolean {
  return query?.page !== undefined || query?.limit !== undefined;
}

export function parsePagination(query: Record<string, string | undefined>): { page: number; limit: number } {
  const page = query.page === undefined ? 1 : Number(query.page);
  const limit = query.limit === undefined ? 20 : Number(query.limit);
  if (!Number.isSafeInteger(page) || page < 1) throw new ValidationError("Página no válida", "page");
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new ValidationError("Tamaño de página no válido", "limit");
  return { page, limit };
}

export interface OffsetPagination {
  page: number;
  index: number;
  limit: number;
  version: 1 | 2;
}

export function parseOffsetPagination(
  query: Record<string, string | undefined>,
  options: { defaultLimit?: number; maxLimit?: number } = {},
): OffsetPagination {
  const version = query.pagination === undefined ? 1 : Number(query.pagination);
  if (version !== 1 && version !== 2) throw new ValidationError("Versión de paginación no válida", "pagination");
  const page = query.page === undefined ? (version === 2 ? 1 : 0) : Number(query.page);
  const limit = query.limit === undefined ? (options.defaultLimit ?? 20) : Number(query.limit);
  if (!Number.isSafeInteger(page) || page < (version === 2 ? 1 : 0)) throw new ValidationError("Página no válida", "page");
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > (options.maxLimit ?? 100)) throw new ValidationError("Tamaño de página no válido", "limit");
  const index = version === 2 ? page - 1 : page;
  if (!Number.isSafeInteger(index * limit)) throw new ValidationError("Página no válida", "page");
  return { page, index, limit, version };
}

export function offsetPageResponse<T extends { page: number }>(result: T, pagination: OffsetPagination): T & { pageBase?: 1 } {
  if (pagination.version === 1) return result;
  return { ...result, page: result.page + 1, pageBase: 1 };
}
