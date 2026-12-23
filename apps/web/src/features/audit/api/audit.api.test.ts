import { describe, expect, it, vi } from "vitest";
import type { ApiClient } from "@/shared/lib/api-client";
import { AuditApi } from "./audit.api";

describe("AuditApi pagination", () => {
  it("uses the v2 one-based network contract and preserves the existing view index", async () => {
    const get = vi.fn(async () => ({ items: [], total: 0, page: 3, limit: 50, pages: 3, pageBase: 1 }));
    const api = new AuditApi({ get } as unknown as ApiClient);
    await expect(api.query({ page: 2, limit: 50 })).resolves.toMatchObject({ page: 2 });
    expect(get).toHaveBeenCalledWith("/audit?pagination=2&page=3&limit=50");
  });
});
