import { describe, expect, it, vi } from "vitest";
import { ApiContractError } from "@/shared/lib/contracts";
import { FinanceApi } from "./finance.api";

describe("FinanceApi", () => {
  it("rejects cost comparison data from a different project and forwards cancellation", async () => {
    const rows = [{ category: "Materiales", budgetCents: 0, committedCents: 200, actualCents: 150, deviationCents: 150 }];
    const get = vi.fn(async () => ({ projectId: 7, rows }));
    const api = new FinanceApi({ get } as never);
    const signal = new AbortController().signal;
    await expect(api.costComparison(7, signal)).resolves.toEqual(rows);
    expect(get).toHaveBeenCalledWith("/finance/projects/7/cost-comparison", signal);
    await expect(api.costComparison(8)).rejects.toBeInstanceOf(ApiContractError);
  });
  it("forwards cancellation signals to list requests", async () => {
    const get = vi.fn(async () => ({ items: [], total: 0, page: 1, limit: 20, pages: 1 }));
    const signal = new AbortController().signal;
    await new FinanceApi({ get } as never).parties({ page: 1 }, signal);
    expect(get).toHaveBeenCalledWith("/finance/parties?page=1", signal);
  });

  it("serializes filters and validates financial pages", async () => {
    const get = vi.fn(async () => ({ items: [{ id: "p1", kind: "supplier", userId: null, name: "Proveedor", archivedAt: null, revision: 1 }], total: 1, page: 1, limit: 20, pages: 1 }));
    const result = await new FinanceApi({ get } as never).parties({ page: 1, search: "piedra", status: "active" });
    expect(get).toHaveBeenCalledWith("/finance/parties?page=1&search=piedra&status=active", undefined);
    expect(result.items[0]?.name).toBe("Proveedor");
  });

  it("rejects malformed financial responses", async () => {
    const api = new FinanceApi({ get: vi.fn(async () => ({ items: [{ id: "broken" }], total: 1, page: 1, limit: 20, pages: 1 })) } as never);
    await expect(api.movements({ page: 1 })).rejects.toBeInstanceOf(ApiContractError);
    await expect(api.projectSummary(7)).rejects.toBeInstanceOf(ApiContractError);
  });

  it("previews and confirms historical contract regularization with an explicit project revision", async () => {
    const coverage = { projectId: 7, projectRevision: 3, status: "incomplete", missingCount: 1, registeredCount: 0, blockingReason: null,
      documents: [{ sourceType: "estimate", sourceId: "9:1", label: "Presupuesto HOG-9", direction: "receivable", baseCents: 10_000, taxCents: 2_100, grossCents: 12_100, occurredAt: "2026-10-02T10:00:00.000Z", status: "missing" }] };
    const get = vi.fn(async () => coverage);
    const post = vi.fn(async () => ({ ...coverage, status: "complete", missingCount: 0, registeredCount: 1, documents: coverage.documents.map(item => ({ ...item, status: "registered" })) }));
    const api = new FinanceApi({ get, post } as never);
    await expect(api.contractCoverage(7)).resolves.toMatchObject({ status: "incomplete", missingCount: 1 });
    expect(get).toHaveBeenCalledWith("/finance/projects/7/contract-coverage", undefined);
    await expect(api.regularizeContract(7, 3)).resolves.toMatchObject({ status: "complete", registeredCount: 1 });
    expect(post).toHaveBeenCalledWith("/finance/projects/7/contract-regularization", { confirm: true, expectedProjectRevision: 3 });
  });

  it("keeps creation and posting as separate commands", async () => {
    const post = vi.fn(async (path: string) => path.endsWith("/post") ? { id: "o1", status: "posted", revision: 2 } : { id: "o1", status: "draft", revision: 1 });
    const api = new FinanceApi({ post } as never);
    await expect(api.createObligation({ projectId: 7, partyId: "p1", direction: "payable", sourceType: "supplier_invoice", sourceId: "F-1", baseCents: 1000, taxCents: 210 })).resolves.toMatchObject({ status: "draft", revision: 1 });
    await expect(api.postObligation("o1", 1)).resolves.toMatchObject({ status: "posted", revision: 2 });
    expect(post).toHaveBeenLastCalledWith("/finance/obligations/o1/post", { expectedRevision: 1 });
  });

  it("sends the revision when discarding a draft", async () => {
    const remove = vi.fn(async () => undefined);
    await new FinanceApi({ delete: remove } as never).discardObligation("o1", 4);
    expect(remove).toHaveBeenCalledWith("/finance/obligations/o1?expectedRevision=4");
  });

  it("creates, confirms and discards cash movements through separate commands", async () => {
    const post = vi.fn(async (path: string) => path.endsWith("/confirm") ? { id: "m1", status: "confirmed", revision: 2 } : { id: "m1", status: "draft", revision: 1 });
    const remove = vi.fn(async () => undefined);
    const api = new FinanceApi({ post, delete: remove } as never);
    const input = { partyId: "p1", direction: "outflow" as const, occurredOn: "2026-12-12", amountCents: 2_500, method: "transfer" as const, reference: "F-1", idempotencyKey: "cash-test-1" };
    await expect(api.createMovement(input)).resolves.toMatchObject({ status: "draft", revision: 1 });
    expect(post).toHaveBeenCalledWith("/finance/movements", input);
    await expect(api.confirmMovement("m1", 1)).resolves.toMatchObject({ status: "confirmed", revision: 2 });
    await api.discardMovement("m1", 1);
    expect(remove).toHaveBeenCalledWith("/finance/movements/m1?expectedRevision=1");
  });

  it("validates reconciliation responses", async () => {
    const valid = { id: "a1", cashMovementId: "m1", obligationId: "o1", amountCents: 500, reversalOf: null, reason: null, createdAt: "2026-12-12T10:00:00.000Z" };
    const input = { movementId: "m1", obligationId: "o1", amountCents: 500, idempotencyKey: "allocation-test-1" };
    await expect(new FinanceApi({ post: vi.fn(async () => valid) } as never).allocate(input)).resolves.toEqual(valid);
    await expect(new FinanceApi({ post: vi.fn(async () => ({ id: "broken" })) } as never).allocate(input)).rejects.toBeInstanceOf(ApiContractError);
  });

  it("loads and reverses reconciliation history with a stated reason", async () => {
    const row = { id: "a1", cashMovementId: "m1", obligationId: "o1", amountCents: 500, reversalOf: null, reason: null, createdAt: "2026-12-12T10:00:00.000Z", projectId: 7, obligationSourceId: "F-1", reversed: false, reversalReason: null };
    const get = vi.fn(async () => ({ items: [row], total: 1, page: 1, limit: 20, pages: 1 }));
    const post = vi.fn(async () => ({ ...row, id: "a2", reversalOf: "a1", reason: "Asignación incorrecta" }));
    const api = new FinanceApi({ get, post } as never);
    await expect(api.allocations("m1")).resolves.toMatchObject({ total: 1, items: [{ obligationSourceId: "F-1" }] });
    expect(get).toHaveBeenCalledWith("/finance/allocations?movementId=m1&page=1&limit=20", undefined);
    await expect(api.reverseAllocation("a1", "Asignación incorrecta")).resolves.toMatchObject({ reversalOf: "a1" });
    expect(post).toHaveBeenCalledWith("/finance/allocations/a1/reverse", { reason: "Asignación incorrecta" });
  });

  it("sends revision and reason for immutable record corrections", async () => {
    const post = vi.fn(async (path: string) => ({ id: path.includes("obligations") ? "o1" : "m1", status: path.includes("obligations") ? "voided" : "reversed", revision: 3 }));
    const api = new FinanceApi({ post } as never);
    await api.voidObligation("o1", 2, "Documento duplicado");
    expect(post).toHaveBeenCalledWith("/finance/obligations/o1/void", { expectedRevision: 2, reason: "Documento duplicado" });
    await api.reverseMovement("m1", 2, "Movimiento duplicado");
    expect(post).toHaveBeenCalledWith("/finance/movements/m1/reverse", { expectedRevision: 2, reason: "Movimiento duplicado" });
  });

  it("validates cost plan pages and forwards cancellation signals", async () => {
    const row = { id: "c1", idempotencyKey: "cost-1", projectId: 7, partyId: null, partyName: null, planVersionId: "v1", planVersionNumber: 1, planVersionStatus: "draft", planVersionRevision: 2, kind: "budget", category: "Carpintería", description: "Armarios", quantityMilli: 2500, measurementUnit: "ml", unitPriceCents: 10_000, amountCents: 25_000, vatRateBasisPoints: 2100, plannedStartOn: "2027-01-10", plannedEndOn: "2027-01-12", currency: "EUR", status: "draft", approvedAt: null, cancelledAt: null, cancellationReason: null, revision: 1, createdAt: "2026-12-12T10:00:00.000Z", updatedAt: "2026-12-12T10:00:00.000Z" };
    const get = vi.fn(async () => ({ items: [row], total: 1, page: 1, limit: 20, pages: 1 }));
    const signal = new AbortController().signal;
    const result = await new FinanceApi({ get } as never).costPlanEntries({ projectId: 7, kind: "budget" }, signal);
    expect(result.items[0]).toMatchObject({ description: "Armarios", planVersionRevision: 2 });
    expect(get).toHaveBeenCalledWith("/finance/cost-plan-entries?projectId=7&kind=budget", signal);
    await expect(new FinanceApi({ get: vi.fn(async () => ({ items: [{ id: "broken" }], total: 1, page: 1, limit: 20, pages: 1 })) } as never).costPlanEntries({ projectId: 7 })).rejects.toBeInstanceOf(ApiContractError);
  });

  it("creates and transitions cost planning records with explicit revisions", async () => {
    const base = { id: "c1", idempotencyKey: "cost-1", projectId: 7, partyId: null, planVersionId: "v1", planVersionNumber: 1, planVersionStatus: "draft", planVersionRevision: 2, kind: "budget", category: "Carpintería", description: "Armarios", quantityMilli: 2500, measurementUnit: "ml", unitPriceCents: 10_000, amountCents: 25_000, vatRateBasisPoints: 2100, plannedStartOn: null, plannedEndOn: null, currency: "EUR", status: "draft", approvedAt: null, cancelledAt: null, cancellationReason: null, revision: 1, createdAt: "2026-12-12T10:00:00.000Z", updatedAt: "2026-12-12T10:00:00.000Z" };
    const post = vi.fn(async (path: string) => path === "/finance/cost-plan-entries" ? base : { id: path.includes("versions") ? "v1" : "c1", status: path.endsWith("approve") ? "approved" : "cancelled", revision: 3 });
    const remove = vi.fn(async () => undefined); const api = new FinanceApi({ post, delete: remove } as never);
    const input = { projectId: 7, kind: "budget" as const, category: "Carpintería", description: "Armarios", quantityMilli: 2500, measurementUnit: "ml" as const, unitPriceCents: 10_000, vatRate: 21, plannedStartOn: null, plannedEndOn: null, idempotencyKey: "cost-1" };
    await expect(api.createCostPlanEntry(input)).resolves.toMatchObject({ id: "c1", partyName: null });
    await api.approveCostPlanVersion("v1", 2); expect(post).toHaveBeenCalledWith("/finance/cost-plan-versions/v1/approve", { expectedRevision: 2 });
    await api.cancelCostPlanEntry("c1", 2, "Oferta retirada"); expect(post).toHaveBeenCalledWith("/finance/cost-plan-entries/c1/cancel", { expectedRevision: 2, reason: "Oferta retirada" });
    await api.discardCostPlanEntry("c1", 1); expect(remove).toHaveBeenCalledWith("/finance/cost-plan-entries/c1?expectedRevision=1");
  });

  it("validates private financial attachment links", async () => {
    const row = { id: "a1", projectId: 7, fileId: 9, kind: "offer", targetType: "cost_plan_entry", targetId: "c1", revision: 1,
      fileName: "oferta.pdf", mimeType: "application/pdf", size: 1200, createdAt: "2026-12-23T10:00:00.000Z" };
    const get = vi.fn(async () => [row]); const post = vi.fn(async () => row);
    const api = new FinanceApi({ get, post } as never);
    await expect(api.financialAttachments(7)).resolves.toEqual([row]);
    expect(get).toHaveBeenCalledWith("/finance/attachments?projectId=7", undefined);
    await expect(api.addFinancialAttachment({ projectId: 7, fileId: 9, kind: "offer", targetType: "cost_plan_entry", targetId: "c1" })).resolves.toEqual(row);
    await api.removeFinancialAttachment("a1", 1, "Vínculo incorrecto");
    expect(post).toHaveBeenCalledWith("/finance/attachments/a1/remove", { expectedRevision: 1, reason: "Vínculo incorrecto" });
    await expect(new FinanceApi({ get: vi.fn(async () => [{ id: "broken" }]) } as never).financialAttachments(7)).rejects.toBeInstanceOf(ApiContractError);
  });

  it("keeps uploaded expense evidence pending until human review", async () => {
    const row = { id: "e1", projectId: 7, fileId: 12, fileName: "ticket.jpg", mimeType: "image/jpeg", status: "pending_analysis",
      category: null, documentKind: null, supplierName: null, documentNumber: null, issuedOn: null, baseCents: null, taxCents: null,
      grossCents: null, confidenceBasisPoints: null, obligationId: null, revision: 1, reviewLines: [],
      createdAt: "2026-12-23T10:00:00.000Z", updatedAt: "2026-12-23T10:00:00.000Z" };
    const get = vi.fn(async () => ({ items: [row], total: 1, page: 1, limit: 20, pages: 1 }));
    const post = vi.fn(async () => row);
    const api = new FinanceApi({ get, post } as never);
    await expect(api.expenseCaptures(7)).resolves.toMatchObject({ total: 1, items: [{ status: "pending_analysis" }] });
    expect(get).toHaveBeenCalledWith("/finance/expense-captures?projectId=7&page=1&limit=20", undefined);
    await expect(api.createExpenseCapture(7, 12)).resolves.toMatchObject({ fileId: 12, status: "pending_analysis" });
    expect(post).toHaveBeenCalledWith("/finance/expense-captures", { projectId: 7, fileId: 12 });
  });
});
