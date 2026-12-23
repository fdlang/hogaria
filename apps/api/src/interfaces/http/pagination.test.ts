import { describe, expect, it } from "vitest";
import { offsetPageResponse, parseOffsetPagination, parsePagination, wantsPagination } from "./pagination.js";

describe("HTTP pagination", () => {
  it("uses bounded defaults", () => expect(parsePagination({ page: "2" })).toEqual({ page: 2, limit: 20 }));
  it.each([{ page: "0" }, { page: "1.5" }, { limit: "0" }, { limit: "101" }, { limit: "x" }])("rejects invalid values: %o", query => {
    expect(() => parsePagination(query)).toThrow();
  });
  it("keeps legacy list calls distinguishable", () => {
    expect(wantsPagination({})).toBe(false);
    expect(wantsPagination({ page: "1" })).toBe(true);
  });
  it("keeps zero-based legacy pages while exposing one-based v2 pages", () => {
    expect(parseOffsetPagination({ page: "2", limit: "20" })).toEqual({ page: 2, index: 2, limit: 20, version: 1 });
    const pagination = parseOffsetPagination({ pagination: "2", page: "2", limit: "20" });
    expect(pagination).toEqual({ page: 2, index: 1, limit: 20, version: 2 });
    expect(offsetPageResponse({ items: [], page: 1 }, pagination)).toEqual({ items: [], page: 2, pageBase: 1 });
  });
  it.each([{ pagination: "3" }, { pagination: "2", page: "0" }, { pagination: "2", limit: "101" }])("rejects invalid offset pagination: %o", query => {
    expect(() => parseOffsetPagination(query)).toThrow();
  });
});
