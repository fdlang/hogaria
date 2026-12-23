import { describe, expect, it, vi } from "vitest";
import { resolveRequestId } from "./request-id.js";

describe("resolveRequestId", () => {
  it("preserves a bounded correlation id supplied by the gateway", () => {
    expect(resolveRequestId("cdg1:request_2026-12-22", vi.fn())).toBe("cdg1:request_2026-12-22");
  });

  it.each([undefined, "short", "contains spaces", "x".repeat(129), ["duplicated"]])(
    "replaces an unsafe correlation id: %o",
    value => expect(resolveRequestId(value, () => "generated-request-id")).toBe("generated-request-id"),
  );
});
