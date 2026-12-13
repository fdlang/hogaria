import { describe, expect, it, vi } from "vitest";
import { ForbiddenError, ValidationError } from "@reformapro/domain/errors";
import { projectFinanceController } from "./projectFinanceController.js";

const request = (body: unknown = {}, params: Record<string, string> = {}, query: Record<string, string> = {}) => ({ actorId: 1, body, params, query, headers: {}, ip: "127.0.0.1" });

describe("projectFinanceController", () => {
  it("creates financial resources without exposing cacheable responses", async () => {
    const createParty = vi.fn(async () => ({ id: "party-1" }));
    const response = await projectFinanceController({ createParty } as never).createParty(request({ kind: "supplier", name: "Proveedor" }));
    expect(response).toEqual({ status: 201, headers: { "Cache-Control": "no-store" }, body: { id: "party-1" } });
    expect(createParty).toHaveBeenCalledWith(1, { kind: "supplier", name: "Proveedor" });
  });

  it("maps authorization and input errors without leaking internals", async () => {
    const forbidden = projectFinanceController({ summary: vi.fn(async () => { throw new ForbiddenError(); }) } as never);
    expect(await forbidden.summary(request({}, { id: "7" }))).toMatchObject({ status: 403, body: { code: "FORBIDDEN" } });
    const invalid = projectFinanceController({} as never);
    expect(await invalid.summary(request({}, { id: "not-a-number" }))).toMatchObject({ status: 422, body: { code: "VALIDATION_ERROR" } });
  });

  it("requires a JSON object and forwards lifecycle concurrency fields", async () => {
    const postObligation = vi.fn(async () => ({ status: "posted" }));
    const controller = projectFinanceController({ postObligation } as never);
    expect(await controller.postObligation(request([], { id: "obligation-id" }))).toMatchObject({ status: 422 });
    await controller.postObligation(request({ expectedRevision: 3 }, { id: "obligation-id" }));
    expect(postObligation).toHaveBeenCalledWith(1, "obligation-id", 3);
  });

  it("forwards bounded list filters and parses the reconciliation flag", async () => {
    const listMovements = vi.fn(async () => ({ items: [], total: 0, page: 2, limit: 10, pages: 1 }));
    const controller = projectFinanceController({ listMovements } as never);
    const response = await controller.listMovements(request({}, {}, { page: "2", limit: "10", unallocatedOnly: "true" }));
    expect(response.status).toBe(200);
    expect(listMovements).toHaveBeenCalledWith(1, { page: "2", limit: "10", unallocatedOnly: true });
    expect(await controller.listMovements(request({}, {}, { unallocatedOnly: "yes" }))).toMatchObject({ status: 422 });
  });

  it("forwards the movement filter for reconciliation history", async () => {
    const listAllocations = vi.fn(async () => ({ items: [], total: 0, page: 1, limit: 20, pages: 1 }));
    const controller = projectFinanceController({ listAllocations } as never);
    expect(await controller.listAllocations(request({}, {}, { movementId: "m1", page: "1" }))).toMatchObject({ status: 200 });
    expect(listAllocations).toHaveBeenCalledWith(1, { movementId: "m1", page: "1" });
  });

  it("deletes drafts only with an explicit revision", async () => {
    const discardObligation = vi.fn(async () => undefined);
    const discardMovement = vi.fn(async () => undefined);
    const controller = projectFinanceController({ discardObligation, discardMovement } as never);
    expect(await controller.discardObligation(request({}, { id: "o1" }, { expectedRevision: "3" }))).toMatchObject({ status: 204 });
    expect(discardObligation).toHaveBeenCalledWith(1, "o1", 3);
    expect(await controller.discardObligation(request({}, { id: "o1" }, {}))).toMatchObject({ status: 422 });
    expect(await controller.discardMovement(request({}, { id: "m1" }, { expectedRevision: "2" }))).toMatchObject({ status: 204 });
    expect(discardMovement).toHaveBeenCalledWith(1, "m1", 2);
  });

  it("forwards cost planning lifecycle commands with revisions and reasons", async () => {
    const approveCostPlanEntry = vi.fn(async () => ({ status: "approved" }));
    const cancelCostPlanEntry = vi.fn(async () => ({ status: "cancelled" }));
    const discardCostPlanEntry = vi.fn(async () => undefined);
    const controller = projectFinanceController({ approveCostPlanEntry, cancelCostPlanEntry, discardCostPlanEntry } as never);
    await controller.approveCostPlanEntry(request({ expectedRevision: 1 }, { id: "c1" }));
    expect(approveCostPlanEntry).toHaveBeenCalledWith(1, "c1", 1);
    await controller.cancelCostPlanEntry(request({ expectedRevision: 2, reason: "Oferta retirada" }, { id: "c1" }));
    expect(cancelCostPlanEntry).toHaveBeenCalledWith(1, "c1", 2, "Oferta retirada");
    expect(await controller.discardCostPlanEntry(request({}, { id: "c1" }, { expectedRevision: "1" }))).toMatchObject({ status: 204 });
  });

  it("exposes whole-budget lifecycle through explicit version operations", async () => {
    const approveCostPlanVersion = vi.fn(async () => ({ status: "approved" }));
    const cancelCostPlanVersion = vi.fn(async () => ({ status: "cancelled" }));
    const controller = projectFinanceController({ approveCostPlanVersion, cancelCostPlanVersion } as never);
    await controller.approveCostPlanVersion(request({ expectedRevision: 4 }, { id: "v1" }));
    expect(approveCostPlanVersion).toHaveBeenCalledWith(1, "v1", 4);
    await controller.cancelCostPlanVersion(request({ expectedRevision: 5, reason: "Revisión sustituida" }, { id: "v1" }));
    expect(cancelCostPlanVersion).toHaveBeenCalledWith(1, "v1", 5, "Revisión sustituida");
  });

  it("keeps contract diagnosis read-only and requires an explicit regularization command", async () => {
    const contractCoverage = vi.fn(async () => ({ status: "incomplete" }));
    const regularizeContract = vi.fn(async () => ({ status: "complete" }));
    const controller = projectFinanceController({ contractCoverage, regularizeContract } as never);
    expect(await controller.contractCoverage(request({}, { id: "7" }))).toMatchObject({ status: 200, body: { status: "incomplete" } });
    expect(contractCoverage).toHaveBeenCalledWith(1, 7);
    await controller.regularizeContract(request({ confirm: true, expectedProjectRevision: 3 }, { id: "7" }));
    expect(regularizeContract).toHaveBeenCalledWith(1, 7, { confirm: true, expectedProjectRevision: 3 });
  });
});
