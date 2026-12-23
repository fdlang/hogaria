import { describe, expect, it, vi } from "vitest";
import { catalogController } from "./catalogController.js";
import { auditController } from "./otherControllers.js";

describe("v2 offset pagination boundaries", () => {
  it("translates catalogue pages and identifies the response base", async () => {
    const search = vi.fn(async (actorId: number, query: Record<string, unknown>) => ({ items: [], total: 0, page: query.page, limit: query.limit, pages: 1 }));
    const controller = catalogController({ catalog: { search } as never });
    const response = await controller.list({ actorId: 7, body: {}, headers: {}, ip: "127.0.0.1", query: { pagination: "2", page: "2", limit: "20" } });
    expect(search).toHaveBeenCalledWith(7, expect.objectContaining({ page: 1, limit: 20 }));
    expect(response.body).toMatchObject({ page: 2, pageBase: 1 });
  });

  it("translates audit pages and identifies the response base", async () => {
    const execute = vi.fn(async (query: Record<string, unknown>) => ({ items: [], total: 0, page: query.page, limit: query.limit, pages: 0 }));
    const controller = auditController({ query: { execute } as never });
    const response = await controller.query({ actorId: 7, body: {}, headers: {}, ip: "127.0.0.1", query: { pagination: "2", page: "3", limit: "50" } });
    expect(execute).toHaveBeenCalledWith(expect.objectContaining({ actorId: 7, page: 2, limit: 50 }));
    expect(response.body).toMatchObject({ page: 3, pageBase: 1 });
  });
});
