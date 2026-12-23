import { describe, expect, it, vi } from "vitest";
import { ConflictError, ValidationError } from "@reformapro/domain/errors";
import { toHttpError } from "./errorMiddleware.js";
import { requestContext } from "../../request-context.js";

describe("toHttpError", () => {
  it("preserves actionable validation fields and conflict semantics", () => {
    expect(toHttpError(new ValidationError("El importe supera el saldo disponible", "amountCents"))).toEqual({
      status: 422,
      body: { code: "VALIDATION_ERROR", message: "El importe supera el saldo disponible", field: "amountCents" },
    });
    expect(toHttpError(new ConflictError("La conciliación ha cambiado"))).toEqual({
      status: 409,
      body: { code: "CONFLICT", message: "La conciliación ha cambiado" },
    });
  });

  it("does not expose unknown error details", () => {
    const report = vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect(toHttpError(new Error("database password leaked"))).toEqual({
      status: 500,
      body: { code: "INTERNAL", message: "Error interno" },
    });
    expect(report).toHaveBeenCalledWith(expect.not.stringContaining("database password leaked"));
    report.mockRestore();
  });

  it("correlates an unknown error without logging its details", () => {
    const report = vi.spyOn(console, "error").mockImplementation(() => undefined);
    requestContext.run({ actorId: 7, ip: "127.0.0.1", userAgent: "test", requestId: "request-safe-123" }, () => {
      toHttpError(new Error("private database details"));
    });
    expect(report).toHaveBeenCalledWith(expect.stringContaining('"requestId":"request-safe-123"'));
    expect(report).toHaveBeenCalledWith(expect.not.stringContaining("private database details"));
    report.mockRestore();
  });
});
