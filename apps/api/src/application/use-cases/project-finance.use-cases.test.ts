import { describe, expect, it, vi } from "vitest";
import { DocumentHash, Email, Money, Percentage } from "@reformapro/domain/value-objects";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "@reformapro/domain/errors";
import type { Project, User } from "@reformapro/domain/entities";
import type { IProjectRepository, IUserRepository } from "@reformapro/domain/repositories";
import type { ProjectFinanceStore } from "./project-finance.ports.js";
import { ProjectFinanceUseCases } from "./project-finance.use-cases.js";
import { MemoryProjectFinanceStore } from "../../infrastructure/database/postgresProjectFinanceStore.js";
import { InMemoryProjectRepository } from "../../infrastructure/database/inMemoryRepositories.js";

const now = "2026-12-11T12:00:00.000Z";
const admin = { id: 1, email: Email.of("admin@test.invalid"), nombre: "Admin", rol: "admin", activo: true, createdAt: new Date(now) } as User;
const client = { ...admin, id: 2, email: Email.of("client@test.invalid"), rol: "cliente" } as User;
const project = { id: 7, clienteId: 2, archivedAt: null } as unknown as Project;
const party = { id: "00000000-0000-4000-8000-000000000001", kind: "client", userId: 2, name: "Cliente", revision: 1, archivedAt: null, createdAt: now, updatedAt: now } as const;

function setup(actor: User = admin, files?: { findById(id: number): Promise<unknown> }) {
  const users = { findById: vi.fn(async (id: number) => id === actor.id ? actor : id === client.id ? client : null) } as unknown as IUserRepository;
  const projects = { findById: vi.fn(async (id: number) => id === project.id ? project : null) } as unknown as IProjectRepository;
  const store = {
    party: vi.fn(async () => party), partyByUser: vi.fn(async () => null), listParties: vi.fn(), addParty: vi.fn(),
    draftCostPlanVersion: vi.fn(async () => null), costPlanVersion: vi.fn(), addCostPlanVersion: vi.fn(async value => ({ ...value, versionNumber: 1, status: "draft", approvedAt: null, supersededAt: null, cancelledAt: null, cancellationReason: null, revision: 1, createdAt: now, updatedAt: now })),
    activateCostPlanVersion: vi.fn(), cancelCostPlanVersion: vi.fn(), costPlanEntry: vi.fn(), costPlanEntryByIdempotencyKey: vi.fn(async () => null), listCostPlanEntries: vi.fn(), addCostPlanEntry: vi.fn(), transitionCostPlanEntry: vi.fn(), deleteDraftCostPlanEntry: vi.fn(),
    listFinancialAttachments: vi.fn(async () => []), addFinancialAttachment: vi.fn(), removeFinancialAttachment: vi.fn(),
    obligation: vi.fn(), obligationBySource: vi.fn(async () => null), listObligations: vi.fn(), addObligation: vi.fn(), transitionObligation: vi.fn(), deleteDraftObligation: vi.fn(),
    movement: vi.fn(), movementByIdempotencyKey: vi.fn(async () => null), listMovements: vi.fn(), addMovement: vi.fn(), transitionMovement: vi.fn(), deleteDraftMovement: vi.fn(),
    allocation: vi.fn(), allocationByIdempotencyKey: vi.fn(async () => null), lockAllocationBalances: vi.fn(async () => undefined), reversalFor: vi.fn(async () => null), listAllocations: vi.fn(), addAllocation: vi.fn(),
    allocatedToMovement: vi.fn(async () => 0), allocatedToObligation: vi.fn(async () => 0),
    summaryInput: vi.fn(),
    costComparison: vi.fn(async () => [{ category: "tools", source: "actual", cents: 100 }]),
    recordDueDate: vi.fn(async () => undefined), hasHistoricalImportDocument: vi.fn(async () => false),
    transaction: vi.fn(async (operation) => operation(store)),
  } as unknown as ProjectFinanceStore;
  let sequence = 10;
  const service = new ProjectFinanceUseCases(users, projects, store, () => `00000000-0000-4000-8000-${String(sequence++).padStart(12, "0")}`, () => new Date(now), undefined, undefined, undefined, files as never);
  return { service, store, projects };
}

describe("ProjectFinanceUseCases", () => {
  it("creates a scoped customer without a login for an imported receipt", async () => {
    const projects = new InMemoryProjectRepository();
    const store = new MemoryProjectFinanceStore();
    const users = { findById: async (id: number) => id === admin.id ? admin : client } as IUserRepository;
    const service = new ProjectFinanceUseCases(users, projects, store, () => crypto.randomUUID(), () => new Date(now));
    const project = await service.createHistoricalImportProject(admin.id, "Torrelodones");
    const other = await service.createHistoricalImportProject(admin.id, "Otra obra");
    const originId = "sample:movimientos:16";
    await service.stageHistoricalImports(admin.id, { projectId: project.id, rows: [{
      originId, row: 16, details: { reference: "", date: null, project: "Torrelodones", party: "Cliente (Torrelodones)",
        category: "Cobro", description: "Peritaje", income: 60000, expense: 0, tax: null, salesTax: null, reportedNet: null,
        notes: "", contract: "", code: "", issuer: "", issue: "" },
    }] });
    const input = { projectId: project.id, originId, name: "Cliente (Torrelodones)" };
    await expect(service.createHistoricalClient(client.id, input)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(service.createHistoricalClient(admin.id, { ...input, projectId: other.id })).rejects.toBeInstanceOf(NotFoundError);
    const payer = await service.createHistoricalClient(admin.id, input);
    expect(payer).toMatchObject({ name: input.name, kind: "client", userId: null, historicalProjectId: project.id });
    await expect(service.createHistoricalClient(admin.id, { ...input, name: input.name.toUpperCase() })).resolves.toEqual(payer);
    const unrelated = await service.createParty(admin.id, { kind: "client", userId: client.id, name: "Otro cliente" });
    const draft = { projectId: project.id, originId, action: "prepare_movement", occurredOn: "2026-12-01",
      method: "transfer", confirmEvidence: true, reviewNote: "Extracto cotejado" };
    await expect(service.reviewHistoricalImport(admin.id, { ...draft, partyId: unrelated.id })).rejects.toBeInstanceOf(ValidationError);
    const receipt = await service.reviewHistoricalImport(admin.id, { ...draft, action: "register_movement", partyId: payer.id });
    expect(receipt.movementStatus).toBe("confirmed");
    const serviceDocument = { partyId: payer.id, direction: "receivable", sourceType: "service_receivable",
      sourceId: "PERITAJE-1", baseCents: 90_000, taxCents: 0 };
    await expect(service.createObligation(admin.id, { ...serviceDocument, projectId: other.id })).rejects.toBeInstanceOf(ValidationError);
    await expect(service.createObligation(admin.id, { ...serviceDocument, projectId: project.id, sourceType: "opening_balance" })).rejects.toBeInstanceOf(ValidationError);
    const document = await service.createObligation(admin.id, { ...serviceDocument, projectId: project.id });
    const allocation = { movementId: receipt.movementId, obligationId: document.id, amountCents: 60_000,
      expectedRevision: document.revision, idempotencyKey: "peritaje-receipt" };
    await expect(service.allocate(admin.id, { ...allocation, amountCents: 60_001 }, true)).rejects.toBeInstanceOf(ValidationError);
    const insert = vi.spyOn(store, "addAllocation").mockRejectedValueOnce(new ConflictError("Conflicto al conciliar"));
    await expect(service.allocate(admin.id, allocation, true)).rejects.toBeInstanceOf(ConflictError);
    await expect(store.obligation(document.id)).resolves.toMatchObject({ status: "draft" });
    insert.mockRestore();
    const saved = await service.allocate(admin.id, allocation, true);
    await expect(service.allocate(admin.id, allocation, true)).resolves.toEqual(saved);
    await expect(store.obligation(document.id)).resolves.toMatchObject({ status: "posted", grossCents: 90_000 });
    await expect(store.allocatedToObligation(document.id)).resolves.toBe(60_000);
    await expect(store.companyCashTotalsInput()).resolves.toEqual({ confirmedReceiptsCents: 60_000, confirmedPaymentsCents: 0 });
  });

  it("adds a historical scope to the same project and preserves its financial records", async () => {
    const projects = new InMemoryProjectRepository();
    const store = new MemoryProjectFinanceStore();
    const users = { findById: async (id: number) => id === admin.id ? admin : client } as IUserRepository;
    const service = new ProjectFinanceUseCases(users, projects, store, () => crypto.randomUUID());
    const project = await service.createHistoricalImportProject(admin.id, "Reforma Norte");
    const csv = [
      "fila_excel;A;B;C;D;E;F;G;H;I;J;K;L;M",
      "3;Obra;Trabajo contratado;Presupuesto (€);;;;;;;;;Estado;Notas",
      "4;Reforma Norte;Cocina;1000;;;;;;;;;En curso;",
    ].join("\n");
    const input = { projectId: project.id, source: "Reforma Norte", kind: "scope", csv, confirm: true };
    await expect(service.importHistoricalProjectSheet(client.id, input)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(service.importHistoricalProjectSheet(admin.id, { ...input, source: "Otra obra" })).rejects.toBeInstanceOf(ConflictError);
    const saved = await service.importHistoricalProjectSheet(admin.id, input);
    expect(saved).toMatchObject({ id: project.id, estimateId: null, estado: project.estado,
      historicalAccounting: { scope: { scope: "Cocina", budgetCents: 100000 } } });
    await expect(service.importHistoricalProjectSheet(admin.id, input)).resolves.toEqual(saved);
    await expect(service.importHistoricalProjectSheet(admin.id, { ...input, csv: csv.replace(";1000;", ";2000;") })).rejects.toBeInstanceOf(ConflictError);
    await expect(store.companyCashTotalsInput()).resolves.toEqual({ confirmedReceiptsCents: 0, confirmedPaymentsCents: 0 });
  });

  it("creates a single historical project for a named CSV group and keeps its transactions pending", async () => {
    const projects = new InMemoryProjectRepository();
    const store = new MemoryProjectFinanceStore();
    const users = { findById: async (id: number) => id === admin.id ? admin : client } as IUserRepository;
    const service = new ProjectFinanceUseCases(users, projects, store, () => crypto.randomUUID());
    await expect(service.createHistoricalImportProject(client.id, "Leganés")).rejects.toBeInstanceOf(ForbiddenError);
    await expect(service.createHistoricalImportProject(admin.id, " ")).rejects.toBeInstanceOf(ValidationError);
    const [created, repeated] = await Promise.all([
      service.createHistoricalImportProject(admin.id, " Leganés "),
      service.createHistoricalImportProject(admin.id, "LEGANES"),
    ]);
    expect(created).toMatchObject({ nombre: "Leganés", estimateId: null, clienteId: null, fechaInicio: null, fechaFinPrevista: null });
    expect(repeated.id).toBe(created.id);
    expect(await projects.findAll()).toHaveLength(1);
    expect(await projects.findByClient(client.id)).toEqual([]);
    await expect(service.stageHistoricalImports(admin.id, { projectId: created.id, rows: [{
      originId: "sample:movimientos:16", row: 16,
      details: { reference: "", date: "2026-12-01", project: "Leganés", party: "Proveedor", category: "Material",
        description: "Compra", income: 0, expense: 1210, tax: 210, salesTax: null, reportedNet: 1000,
        notes: "", contract: "", code: "", issuer: "", issue: "" },
    }] })).resolves.toMatchObject([{ projectId: created.id, status: "pending" }]);
    await expect(store.companyCashTotalsInput()).resolves.toEqual({ confirmedReceiptsCents: 0, confirmedPaymentsCents: 0 });
  });

  it("replays a historical batch without duplicates and preserves reviewed categories without affecting cash", async () => {
    const store = new MemoryProjectFinanceStore();
    const users = { findById: async (id: number) => id === admin.id ? admin : client } as IUserRepository;
    const projects = { findById: async (id: number) => id === project.id ? project : null } as unknown as IProjectRepository;
    const service = new ProjectFinanceUseCases(users, projects, store, () => crypto.randomUUID());
    const supplier = await service.createParty(admin.id, { kind: "supplier", name: "Proveedor" });
    const details = { reference: "AM", date: "2026-12-01", project: "Obra original", party: "Proveedor",
      category: "Material", description: "Compra", income: 0, expense: 1210, tax: 210, salesTax: null,
      reportedNet: 1000, notes: "Nota original", contract: "Baño", code: "", issuer: "", issue: "" };
    const first = { originId: "sample:movimientos:8", row: 8, details };
    const second = { originId: "sample:movimientos:9", row: 9, details: { ...details, tax: null, issue: "IVA pendiente" } };
    const batch = { projectId: project.id, rows: [first, second] };
    await expect(service.stageHistoricalImports(client.id, batch)).rejects.toBeInstanceOf(ForbiddenError);
    await service.stageHistoricalImports(admin.id, batch);
    const decision = { projectId: project.id, partyId: supplier.id, originId: first.originId, action: "create",
      sourceType: "supplier_invoice", reference: "FACTURA-8", category: "Materiales" };
    await expect(service.reviewHistoricalImport(admin.id, decision)).rejects.toBeInstanceOf(ConflictError);
    const created = await service.reviewHistoricalImport(admin.id, { ...decision, reviewNote: "Referencias cotejadas con el soporte" });
    expect(created).toMatchObject({ status: "created", reviewedCategory: "Materiales", details });
    await expect(service.reviewHistoricalImport(admin.id, { ...decision, reference: "Distinta" })).resolves.toEqual(created);
    await expect(service.stageHistoricalImports(admin.id, batch)).resolves.toMatchObject([{ status: "created" }, { status: "pending" }]);
    await expect(service.stageHistoricalImports(admin.id, { ...batch, rows: [{ ...first, details: { ...details, expense: 1300 } }] }))
      .rejects.toBeInstanceOf(ConflictError);
    await expect(service.reviewHistoricalImport(admin.id, { ...decision, originId: second.originId, reference: "FACTURA-9", taxCents: 210 }))
      .rejects.toBeInstanceOf(ConflictError);
    await expect(service.reviewHistoricalImport(admin.id, { ...decision, originId: second.originId, action: "link",
      obligationId: created.obligationId, reviewNote: "Documento cotejado" })).rejects.toBeInstanceOf(ConflictError);
    expect(await store.listObligations({ page: 1, limit: 20, search: "" })).toMatchObject({ total: 1 });
    expect(await store.companyCashTotalsInput()).toEqual({ confirmedReceiptsCents: 0, confirmedPaymentsCents: 0 });
    await service.postObligation(admin.id, created.obligationId!, 1);
    await expect(store.costComparison(project.id)).resolves.toContainEqual({ category: "Materiales", source: "actual", cents: 1000 });
    const payer = await service.createParty(admin.id, { kind: "client", userId: client.id, name: "Cliente" });
    const receipt = { originId: "sample:movimientos:10", row: 10, details: { ...details, party: "Cliente", income: 5000, expense: 0, tax: null } };
    await service.stageHistoricalImports(admin.id, { projectId: project.id, rows: [receipt] });
    const movement = await store.addMovement({ id: crypto.randomUUID(), partyId: payer.id, direction: "inflow", occurredOn: receipt.details.date,
      amountCents: 5000, currency: "EUR", method: "transfer", reference: "COBRO-10", status: "confirmed", idempotencyKey: "cobro-historico-prueba", createdBy: admin.id });
    const link = { projectId: project.id, originId: receipt.originId, action: "link_movement", partyId: payer.id, movementId: movement.id, reviewNote: "Cotejado con extracto" };
    await expect(service.listHistoricalCashMatches(client.id, project.id, receipt.originId)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(service.listHistoricalCashMatches(admin.id, project.id, receipt.originId)).resolves.toEqual([]);
    await expect(service.reviewHistoricalImport(admin.id, link)).rejects.toThrow("conciliación completa");
    const receivable = await store.addObligation({ id: crypto.randomUUID(), projectId: project.id, partyId: payer.id, direction: "receivable",
      sourceType: "opening_balance", sourceId: "APERTURA-10", currency: "EUR", baseCents: 5000, taxCents: 0, grossCents: 5000, status: "posted", createdBy: admin.id });
    const allocation = await store.addAllocation({ id: crypto.randomUUID(), cashMovementId: movement.id, obligationId: receivable.id, amountCents: 5000,
      idempotencyKey: "conciliacion-historica-prueba", reversalOf: null, reason: null, createdBy: admin.id });
    await expect(service.listHistoricalCashMatches(admin.id, project.id, receipt.originId)).resolves.toEqual([{
      id: movement.id, partyId: payer.id, partyName: payer.name, occurredOn: receipt.details.date, reference: "COBRO-10",
    }]);
    await expect(service.reviewHistoricalImport(admin.id, link)).resolves.toMatchObject({ status: "linked", movementId: movement.id });
    await expect(service.listHistoricalCashMatches(admin.id, project.id, receipt.originId)).resolves.toEqual([]);
    await expect(store.companyCashTotalsInput()).resolves.toEqual({ confirmedReceiptsCents: 5000, confirmedPaymentsCents: 0 });
    await service.reverseAllocation(admin.id, allocation.id, "Revisión posterior");
    await expect(service.listHistoricalImports(admin.id, project.id)).resolves.toContainEqual(expect.objectContaining({
      originId: receipt.originId, movementNeedsReview: true,
    }));

    const payment = { ...first, row: 11, originId: "sample:movimientos:11" };
    await service.stageHistoricalImports(admin.id, { projectId: project.id, rows: [payment] });
    await expect(service.reviewHistoricalImport(admin.id, { ...decision, originId: payment.originId, reference: "FACTURA-11" }))
      .rejects.toBeInstanceOf(ConflictError);
    const prepare = { projectId: project.id, originId: payment.originId, action: "prepare_movement", partyId: supplier.id,
      occurredOn: payment.details.date, method: "cash", reviewNote: "Pago comprobado" };
    await expect(service.reviewHistoricalImport(admin.id, prepare)).rejects.toBeInstanceOf(ValidationError);
    const pending = await service.reviewHistoricalImport(admin.id, { ...prepare, confirmEvidence: true });
    expect(pending).toMatchObject({ status: "linked", movementStatus: "draft" });
    await expect(service.reviewHistoricalImport(admin.id, { ...prepare, confirmEvidence: true })).resolves.toMatchObject({ movementId: pending.movementId });
    await expect(store.companyCashTotalsInput()).resolves.toEqual({ confirmedReceiptsCents: 5000, confirmedPaymentsCents: 0 });
    const confirmImported = { projectId: project.id, originId: payment.originId, action: "confirm_imported_movement" };
    await expect(service.reviewHistoricalImport(admin.id, confirmImported)).rejects.toBeInstanceOf(ValidationError);
    await expect(service.reviewHistoricalImport(admin.id, { ...confirmImported, confirmEvidence: true }))
      .resolves.toMatchObject({ movementId: pending.movementId, movementStatus: "confirmed" });
    await expect(store.companyCashTotalsInput()).resolves.toEqual({ confirmedReceiptsCents: 5000, confirmedPaymentsCents: 1210 });

    const direct = { ...payment, row: 12, originId: "sample:movimientos:12", details: { ...payment.details, expense: 1240 } };
    await service.stageHistoricalImports(admin.id, { projectId: project.id, rows: [direct] });
    const register = { ...prepare, action: "register_movement", originId: direct.originId, confirmEvidence: true };
    const registered = await service.reviewHistoricalImport(admin.id, register);
    expect(registered).toMatchObject({ status: "linked", movementStatus: "confirmed" });
    await expect(service.reviewHistoricalImport(admin.id, register)).resolves.toMatchObject({ movementId: registered.movementId, movementStatus: "confirmed" });
    await expect(service.reviewHistoricalImport(admin.id, { ...register, method: "card" })).rejects.toBeInstanceOf(ConflictError);
    await expect(store.companyCashTotalsInput()).resolves.toEqual({ confirmedReceiptsCents: 5000, confirmedPaymentsCents: 2450 });
  });
  it("edits active parties as administrator while preserving links and checking the revision", async () => {
    const store = new MemoryProjectFinanceStore();
    const users = { findById: async (id: number) => id === admin.id ? admin : client } as IUserRepository;
    const projects = { findById: async () => project } as unknown as IProjectRepository;
    let sequence = 10;
    const newId = () => `00000000-0000-4000-8000-${String(sequence++).padStart(12, "0")}`;
    const service = new ProjectFinanceUseCases(users, projects, store, newId);
    const external = await service.createParty(admin.id, { kind: "other", name: "Nombre anterior" });
    const linked = await service.createParty(admin.id, { kind: "client", userId: client.id, name: "Cliente" });
    const edit = { expectedRevision: external.revision, name: " Profesional corregido ", kind: "professional" };

    await expect(service.updateParty(client.id, external.id, edit)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(service.updateParty(admin.id, external.id, { ...edit, kind: "client" })).rejects.toBeInstanceOf(ValidationError);
    await expect(service.updateParty(admin.id, linked.id, edit)).rejects.toBeInstanceOf(ValidationError);
    await expect(service.updateParty(admin.id, external.id, edit))
      .resolves.toMatchObject({ id: external.id, name: "Profesional corregido", kind: "professional", userId: null, revision: 2 });
    await expect(service.updateParty(admin.id, external.id, edit)).rejects.toBeInstanceOf(ConflictError);
    await expect(service.updateParty(admin.id, linked.id, { expectedRevision: linked.revision, name: "Cliente corregido" }))
      .resolves.toMatchObject({ id: linked.id, name: "Cliente corregido", kind: "client", userId: client.id, revision: 2 });
    await expect(service.createParty(admin.id, { kind: "professional", name: "Profesional externo" }))
      .resolves.toMatchObject({ kind: "professional", userId: null });
    await expect(service.createParty(admin.id, { kind: "client", name: "Cliente sin cuenta" })).rejects.toBeInstanceOf(ValidationError);
  });

  it("only edits active project drafts and rejects edits after another update or approval", async () => {
    const store = new MemoryProjectFinanceStore();
    const users = { findById: async (id: number) => id === admin.id ? admin : client } as IUserRepository;
    const projects = { findById: async () => project } as unknown as IProjectRepository;
    let sequence = 50;
    const service = new ProjectFinanceUseCases(users, projects, store, () => `00000000-0000-4000-8000-${String(sequence++).padStart(12, "0")}`, () => new Date(now));
    const draft = await service.createCostPlanEntry(admin.id, { projectId: project.id, kind: "budget", category: "Materiales",
      description: "Original", amountCents: 50000, idempotencyKey: "editable-draft" });
    const edit = { projectId: project.id, expectedRevision: draft.revision, category: "Materiales", description: "Corregido",
      quantityMilli: 2000, measurementUnit: "ud", unitPriceCents: 15000, vatRate: null };
    await expect(service.updateDraftCostPlanEntry(client.id, draft.id, edit)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(service.updateDraftCostPlanEntry(admin.id, draft.id, { ...edit, projectId: project.id + 1 })).rejects.toBeInstanceOf(NotFoundError);
    await service.updateDraftCostPlanEntry(admin.id, draft.id, edit);
    await expect(store.costPlanEntry(draft.id)).resolves.toMatchObject({ description: "Corregido", amountCents: 30000, vatRateBasisPoints: null, revision: 2 });
    await expect(service.updateDraftCostPlanEntry(admin.id, draft.id, edit)).rejects.toBeInstanceOf(ConflictError);
    await expect(store.activateCostPlanVersion(draft.planVersionId!, draft.planVersionRevision!, now)).rejects.toBeInstanceOf(ConflictError);
    await store.activateCostPlanVersion(draft.planVersionId!, draft.planVersionRevision! + 1, now);
    await expect(service.updateDraftCostPlanEntry(admin.id, draft.id, { ...edit, expectedRevision: 3 })).rejects.toBeInstanceOf(ConflictError);
  });
  it("preserves a verified balance snapshot, rejects a stale balance, and leaves treasury untouched", async () => {
    const store = new MemoryProjectFinanceStore();
    const id = "00000000-0000-4000-8000-000000000033";
    const users = { findById: async (id: number) => id === admin.id ? admin : client } as IUserRepository;
    const service = new ProjectFinanceUseCases(users, {} as IProjectRepository, store, () => id, () => new Date(now));
    const check = { id, bankAccountId: null, recordedCents: 5000, verifiedCents: 4950, note: "Pendiente revisar ticket" };
    await expect(service.recordTreasuryBalanceCheck(client.id, check)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(service.listTreasuryBalanceChecks(client.id, {})).rejects.toBeInstanceOf(ForbiddenError);
    await expect(service.recordTreasuryBalanceCheck(admin.id, check)).rejects.toBeInstanceOf(NotFoundError);
    await store.openCashBox({ openingOn: "2026-12-10", openingCents: 5000 }, admin.id);
    await expect(service.recordTreasuryBalanceCheck(admin.id, { ...check, note: null })).rejects.toBeInstanceOf(ValidationError);
    await expect(service.recordTreasuryBalanceCheck(admin.id, { ...check, recordedCents: 5001 })).rejects.toBeInstanceOf(ConflictError);
    await service.recordTreasuryBalanceCheck(admin.id, check);
    await service.recordTreasuryBalanceCheck(admin.id, check);
    await expect(service.recordTreasuryBalanceCheck(admin.id, { ...check, note: "Otra nota" })).rejects.toBeInstanceOf(ConflictError);
    await expect(service.cashBox(admin.id)).resolves.toMatchObject({ balanceCents: 5000 });
    await expect(service.listTreasuryBalanceChecks(admin.id, {})).resolves.toMatchObject({
      total: 1, items: [{ ...check, differenceCents: -50, checkedBy: admin.id, checkedAt: now }],
    });
  });
  it("registers one internal transfer across both accounts and reverses it without changing company cash", async () => {
    const store = new MemoryProjectFinanceStore();
    const bankId = "00000000-0000-4000-8000-000000000034";
    const id = "00000000-0000-4000-8000-000000000035";
    const users = { findById: async (id: number) => id === admin.id ? admin : client } as IUserRepository;
    const service = new ProjectFinanceUseCases(users, {} as IProjectRepository, store, () => id, () => new Date(now));
    const input = { id, sourceBankId: bankId, destinationBankId: null, occurredOn: "2026-12-11", amountCents: 5000, confirmed: true };
    await store.openCashBox({ openingOn: "2026-12-10", openingCents: 1000 }, admin.id);
    await store.addBankAccount({ id: bankId, name: "Banco", openingOn: "2026-12-11", openingCents: 21000 }, admin.id);
    await expect(service.recordTreasuryTransfer(client.id, input)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(service.listTreasuryTransfers(client.id, {})).rejects.toBeInstanceOf(ForbiddenError);
    await expect(service.recordTreasuryTransfer(admin.id, { ...input, confirmed: false })).rejects.toBeInstanceOf(ValidationError);
    await expect(service.recordTreasuryTransfer(admin.id, { ...input, destinationBankId: bankId })).rejects.toBeInstanceOf(ValidationError);
    await expect(service.recordTreasuryTransfer(admin.id, { ...input, occurredOn: "2026-12-10" })).rejects.toBeInstanceOf(ValidationError);
    await service.recordTreasuryTransfer(admin.id, input);
    await service.recordTreasuryTransfer(admin.id, input);
    await expect(service.recordTreasuryTransfer(admin.id, { ...input, amountCents: 5001 })).rejects.toBeInstanceOf(ConflictError);
    await expect(service.listTreasuryTransfers(admin.id, {})).resolves.toMatchObject({ total: 1 });
    await expect(service.listBankAccounts(admin.id)).resolves.toMatchObject([{ balanceCents: 16000, paymentsCents: 5000 }]);
    await expect(service.cashBox(admin.id)).resolves.toMatchObject({ balanceCents: 6000, receiptsCents: 5000 });
    await expect(service.companyCashTotals(admin.id)).resolves.toEqual({ confirmedReceiptsCents: 0, confirmedPaymentsCents: 0, netCashCents: 0 });
    const reversal = { reason: "Registro duplicado" };
    await expect(service.reverseTreasuryTransfer(client.id, id, reversal)).rejects.toBeInstanceOf(ForbiddenError);
    await service.reverseTreasuryTransfer(admin.id, id, reversal);
    await service.reverseTreasuryTransfer(admin.id, id, reversal);
    await expect(service.listTreasuryTransfers(admin.id, {})).resolves.toMatchObject({ items: [{ id, reversal }] });
    await expect(service.listBankAccounts(admin.id)).resolves.toMatchObject([{ balanceCents: 21000 }]);
    await expect(service.cashBox(admin.id)).resolves.toMatchObject({ balanceCents: 1000 });
  });
  it("assigns a confirmed bank movement to one account and rejects stale revisions", async () => {
    const store = new MemoryProjectFinanceStore();
    const id = "00000000-0000-4000-8000-000000000033";
    const first = { id: "00000000-0000-4000-8000-000000000034", name: "Banco principal", openingOn: "2026-12-10", openingCents: -2000 };
    const second = { ...first, id: "00000000-0000-4000-8000-000000000035", name: "Banco secundario" };
    await store.addMovement({ id, partyId: party.id, direction: "inflow", status: "draft", method: "transfer", reference: null,
      currency: "EUR", occurredOn: "2026-12-11", amountCents: 5000, idempotencyKey: "test-bank-account", createdBy: admin.id });
    const users = { findById: async (id: number) => id === admin.id ? admin : client } as IUserRepository;
    const service = new ProjectFinanceUseCases(users, {} as IProjectRepository, store, () => id, () => new Date(now));
    const initial = { expectedRevision: 0, accountId: first.id };
    await expect(service.openBankAccount(client.id, first)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(service.listBankAccounts(client.id)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(service.assignBankMovement(client.id, id, initial)).rejects.toBeInstanceOf(ForbiddenError);
    await service.openBankAccount(admin.id, first);
    await service.openBankAccount(admin.id, first);
    await service.openBankAccount(admin.id, second);
    await expect(service.openBankAccount(admin.id, { ...second, name: first.name })).rejects.toBeInstanceOf(ConflictError);
    await expect(service.assignBankMovement(admin.id, id, initial)).rejects.toBeInstanceOf(ConflictError);
    await store.transitionMovement(id, 1, "confirmed", now);
    await service.assignBankMovement(admin.id, id, initial);
    await service.assignBankMovement(admin.id, id, initial);
    await expect(service.assignBankMovement(admin.id, id, { ...initial, accountId: second.id })).rejects.toBeInstanceOf(ConflictError);
    await service.assignBankMovement(admin.id, id, { expectedRevision: 1, accountId: second.id });
    await expect(service.listBankAccounts(admin.id)).resolves.toMatchObject([
      { id: first.id, receiptsCents: 0, balanceCents: -2000 },
      { id: second.id, receiptsCents: 5000, balanceCents: 3000 },
    ]);
    await service.assignBankMovement(admin.id, id, { expectedRevision: 2, accountId: null });
    await expect(store.bankAssignment(id)).resolves.toEqual({ revision: 3, accountId: null });
  });
  it("restricts cash-box mutations to administrators and makes opening and assignment retries safe", async () => {
    const store = new MemoryProjectFinanceStore();
    const id = "00000000-0000-4000-8000-000000000033";
    await store.addMovement({ id, partyId: party.id, direction: "outflow", status: "draft", method: "cash", reference: null,
      currency: "EUR", occurredOn: "2026-12-11", amountCents: 1500, idempotencyKey: "test-cash-box", createdBy: admin.id });
    const users = { findById: async (id: number) => id === admin.id ? admin : client } as IUserRepository;
    const service = new ProjectFinanceUseCases(users, {} as IProjectRepository, store, () => id, () => new Date(now));
    const opening = { openingOn: "2026-12-11", openingCents: 5000 };
    const assign = { expectedRevision: 0, assigned: true };
    await expect(service.cashBox(client.id)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(service.openCashBox(client.id, opening)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(service.assignCashBoxMovement(client.id, id, assign)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(service.openCashBox(admin.id, { ...opening, openingOn: "2026-12-12" })).rejects.toBeInstanceOf(ValidationError);
    await expect(service.cashBox(admin.id)).resolves.toBeNull();
    await service.openCashBox(admin.id, opening);
    await service.openCashBox(admin.id, opening);
    await expect(service.openCashBox(admin.id, { ...opening, openingCents: 6000 })).rejects.toBeInstanceOf(ConflictError);
    await expect(service.assignCashBoxMovement(admin.id, id, assign)).rejects.toBeInstanceOf(ConflictError);
    await store.transitionMovement(id, 1, "confirmed", now);
    await expect(service.cashBox(admin.id)).resolves.toMatchObject({ balanceCents: 5000, unassignedCount: 1 });
    await service.assignCashBoxMovement(admin.id, id, assign);
    await service.assignCashBoxMovement(admin.id, id, assign);
    await expect(service.cashBox(admin.id)).resolves.toMatchObject({ balanceCents: 3500, paymentsCents: 1500, unassignedCount: 0 });
    await expect(service.assignCashBoxMovement(admin.id, id, { ...assign, assigned: false })).rejects.toBeInstanceOf(ConflictError);
    await service.assignCashBoxMovement(admin.id, id, { expectedRevision: 1, assigned: false });
    await expect(service.cashBox(admin.id)).resolves.toMatchObject({ balanceCents: 5000, unassignedCount: 1 });
  });
  it("records partial and final payments together with their allocations, and rolls back an excess payment", async () => {
    const store = new MemoryProjectFinanceStore();
    const supplier = await store.addParty({ id: party.id, kind: "supplier", userId: null, name: "Proveedor" });
    const obligationId = "00000000-0000-4000-8000-000000000002";
    await store.addObligation({
      id: obligationId, projectId: project.id, partyId: supplier.id, direction: "payable", sourceType: "expense_receipt",
      sourceId: "T-1", currency: "EUR", baseCents: 2_913, taxCents: 612, grossCents: 3_525, status: "posted", createdBy: admin.id,
    });
    const users = { findById: async (id: number) => id === admin.id ? admin : client } as IUserRepository;
    const projects = { findById: async () => project } as unknown as IProjectRepository;
    let sequence = 10;
    const service = new ProjectFinanceUseCases(users, projects, store, () => `00000000-0000-4000-8000-${String(sequence++).padStart(12, "0")}`, () => new Date(now));
    const payment = { projectId: project.id, occurredOn: "2026-12-11", amountCents: 1_000, method: "card", idempotencyKey: "00000000-0000-4000-8000-000000000003" };
    const remainder = { ...payment, amountCents: 2_525, idempotencyKey: "00000000-0000-4000-8000-000000000004" };
    await expect(service.recordDocumentPayment(client.id, obligationId, payment)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(service.recordDocumentPayment(admin.id, obligationId, { ...payment, occurredOn: "2026-12-12" })).rejects.toBeInstanceOf(ValidationError);
    await expect(service.recordDocumentPayment(admin.id, obligationId, { ...payment, projectId: project.id + 1 })).rejects.toBeInstanceOf(NotFoundError);
    const allocation = await service.recordDocumentPayment(admin.id, obligationId, payment);
    await expect(store.movement(allocation.cashMovementId)).resolves.toMatchObject({
      status: "confirmed", direction: "outflow", partyId: supplier.id, amountCents: 1_000, method: "card",
    });
    await expect(service.recordDocumentPayment(admin.id, obligationId, { ...payment, amountCents: 500 })).rejects.toBeInstanceOf(ConflictError);
    await expect(service.recordDocumentPayment(admin.id, obligationId, { ...remainder, amountCents: 2_526 })).rejects.toBeInstanceOf(ConflictError);
    await expect(store.allocatedToObligation(obligationId)).resolves.toBe(1_000);
    await expect(store.listMovements({ page: 1, limit: 20, search: "" })).resolves.toMatchObject({ total: 1 });
    await expect(service.recordDocumentPayment(admin.id, obligationId, remainder)).resolves.toMatchObject({ amountCents: 2_525 });
    await expect(service.recordDocumentPayment(admin.id, obligationId, payment)).resolves.toEqual(allocation);
    await expect(store.allocatedToObligation(obligationId)).resolves.toBe(3_525);
    await expect(store.listMovements({ page: 1, limit: 20, search: "" })).resolves.toMatchObject({ total: 2 });
  });

  it("only lets an active administrator register an explicit date on an active project", async () => {
    const id = "00000000-0000-4000-8000-000000000002";
    const deadline = { projectId: project.id, expectedRevision: 0, dueOn: "2027-01-15" };
    const { service, store, projects } = setup();
    for (const actor of [client, { ...admin, rol: "profesional" } as User, { ...admin, activo: false }]) {
      const denied = setup(actor);
      await expect(denied.service.recordDueDate(actor.id, id, deadline)).rejects.toBeInstanceOf(ForbiddenError);
      expect(denied.store.recordDueDate).not.toHaveBeenCalled();
    }
    await expect(service.recordDueDate(admin.id, id, { ...deadline, dueOn: "2027-02-29" })).rejects.toBeInstanceOf(ValidationError);
    await expect(service.recordDueDate(admin.id, id, deadline)).resolves.toBeUndefined();
    vi.mocked(projects.findById).mockResolvedValueOnce({ ...project, archivedAt: new Date() } as Project);
    await expect(service.recordDueDate(admin.id, id, deadline)).rejects.toBeInstanceOf(ConflictError);
    expect(store.recordDueDate).toHaveBeenCalledExactlyOnceWith({ id, projectId: project.id, revision: 0, dueOn: deadline.dueOn, actorId: admin.id });
  });
  it("exposes only aggregated costs of the requested project to an active administrator", async () => {
    const { service, store } = setup();
    await expect(service.costComparison(admin.id, project.id + 1)).rejects.toBeInstanceOf(NotFoundError);
    await expect(service.costComparison(admin.id, project.id)).resolves.toEqual({
      projectId: project.id,
      rows: [{ category: "Herramientas", budgetCents: null, committedCents: 0, actualCents: 100, deviationCents: null }],
    });
    expect(store.costComparison).toHaveBeenCalledExactlyOnceWith(project.id);
  });

  it.each([client, { ...admin, rol: "profesional" } as User, { ...admin, activo: false }])("denies cost comparison without consulting any project for $rol (active: $activo)", async actor => {
    const { service, store, projects } = setup(actor);
    await expect(service.costComparison(actor.id, project.id)).rejects.toBeInstanceOf(ForbiddenError);
    expect(projects.findById).not.toHaveBeenCalled();
    expect(store.costComparison).not.toHaveBeenCalled();
  });
  it("keeps the summary available while a historical initial contract is still missing", async () => {
    const { service, store } = setup();
    store.summaryInput = vi.fn(async () => ({
      initialContractNetCents: 0, approvedChangeOrdersNetCents: 0, approvedChangeOrderReductionsNetCents: 5_000,
      customerObligationsGrossCents: 0, customerReceiptsCents: 0, customerCreditsGrossCents: 6_050, customerRefundsCents: 0,
      approvedCostBudgetNetCents: null, committedCostNetCents: 0, incurredCostNetCents: 0,
      supplierObligationsGrossCents: 0, supplierPaymentsCents: 0,
    }));
    await expect(service.summary(admin.id, project.id)).resolves.toMatchObject({
      contractedRevenueCents: 0,
      customerCreditCents: 6_050,
      currentCashPositionCents: 0,
    });
  });

  it("previews and idempotently reconstructs a historical signed contract without creating cash", async () => {
    const signedAt = new Date("2026-10-02T10:00:00.000Z");
    const contractProject = { ...project, revision: 3, estimateId: 9, nombre: "Obra histórica", presupuesto: Money.of(100), progreso: Percentage.zero(),
      fiscalSnapshots: [], hitos: [], profesionalesAsignados: [], fechaInicio: signedAt, fechaFinPrevista: signedAt, createdAt: signedAt } as Project;
    const draft = { titulo: "Contrato", validezDias: 30, condicionesPago: "50/50", garantia: "", notasCliente: "", notasInternas: "", partidas: [{
      id: "line-1", categoria: "Pintura", descripcion: "Pintura", cantidad: 1, unidad: "ud", precioVentaUnitario: 100,
      costeUnitario: 40, descuento: 0, iva: 21,
    }] };
    const estimate = { id: 9, oportunidadId: 4, clienteId: client.id, numero: "HOG-9", titulo: "Contrato", estado: "aceptado", versionActual: 1,
      borrador: draft, motivoRechazo: null, createdAt: signedAt, updatedAt: signedAt } as const;
    const version = { id: 1, estimateId: 9, version: 1, snapshot: draft, enviadoAt: signedAt, firmadoAt: signedAt,
      firma: { hash: "sha256-a1", token: "token", fechaFirma: signedAt.toISOString() }, createdAt: signedAt };
    const users = { findById: vi.fn(async (id: number) => id === admin.id ? admin : id === client.id ? client : null) } as unknown as IUserRepository;
    const projects = { findById: vi.fn(async (id: number) => id === contractProject.id ? contractProject : null) } as unknown as IProjectRepository;
    const estimates = { findById: vi.fn(async () => estimate), findVersions: vi.fn(async () => [version]) } as never;
    const changes = { findByProject: vi.fn(async () => []) } as never;
    const signature = { hashDocument: vi.fn(async () => DocumentHash.of("sha256-a1")), verifySignatureToken: vi.fn(async () => true) } as never;
    const store = new MemoryProjectFinanceStore();
    let sequence = 100;
    const service = new ProjectFinanceUseCases(users, projects, store, () => `00000000-0000-4000-8000-${String(sequence++).padStart(12, "0")}`, () => new Date(now), estimates, changes, signature);

    await expect(service.contractCoverage(admin.id, contractProject.id)).resolves.toMatchObject({ status: "incomplete", missingCount: 1, registeredCount: 0 });
    expect((await store.listObligations({ page: 1, limit: 20, search: "", projectId: contractProject.id })).total).toBe(0);
    await expect(service.regularizeContract(admin.id, contractProject.id, { confirm: false, expectedProjectRevision: 3 })).rejects.toBeInstanceOf(ValidationError);
    await expect(service.regularizeContract(admin.id, contractProject.id, { confirm: true, expectedProjectRevision: 3 }))
      .resolves.toMatchObject({ status: "complete", missingCount: 0, registeredCount: 1 });
    await expect(service.regularizeContract(admin.id, contractProject.id, { confirm: true, expectedProjectRevision: 3 }))
      .resolves.toMatchObject({ status: "complete", missingCount: 0, registeredCount: 1 });
    const obligations = await store.listObligations({ page: 1, limit: 20, search: "", projectId: contractProject.id });
    expect(obligations.items).toHaveLength(1);
    expect(obligations.items[0]).toMatchObject({ sourceType: "estimate", sourceId: "9:1", baseCents: 10_000, taxCents: 2_100, grossCents: 12_100, status: "posted", postedAt: signedAt.toISOString() });
    expect((await store.listMovements({ page: 1, limit: 20, search: "" })).total).toBe(0);
    contractProject.fiscalSnapshots = [{ baseAmount: 100, vatAmount: 21, totalAmount: 121, vatBreakdown: [], capturedAt: signedAt }] as never;
    await expect(service.contractCoverage(admin.id, contractProject.id)).resolves.toMatchObject({ status: "blocked", blockingReason: expect.stringContaining("formato antiguo") });
    contractProject.fiscalSnapshots = [];
    signature.verifySignatureToken.mockResolvedValueOnce(false);
    await expect(service.contractCoverage(admin.id, contractProject.id)).rejects.toBeInstanceOf(ConflictError);
    await store.addObligation({
      id: "00000000-0000-4000-8000-000000000221", projectId: contractProject.id, partyId: obligations.items[0]!.partyId,
      sourceType: "opening_balance", sourceId: "Saldo inicial", direction: "receivable", currency: "EUR",
      baseCents: 10000, taxCents: 0, grossCents: 10000, status: "draft", createdBy: admin.id,
    });
    const listing = vi.spyOn(store, "listObligations").mockRejectedValue(new Error("La comprobación no debe usar el listado paginado"));
    await expect(service.contractCoverage(admin.id, contractProject.id))
      .resolves.toMatchObject({ status: "blocked", blockingReason: expect.stringContaining("saldo inicial") });
    expect(listing).not.toHaveBeenCalled();
  });

  it("keeps every financial operation exclusive to active administrators", async () => {
    const { service, store } = setup(client);
    await expect(service.createParty(client.id, { kind: "supplier", name: "Proveedor" })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(service.summary(client.id, project.id)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(service.listParties(client.id, {})).rejects.toBeInstanceOf(ForbiddenError);
    await expect(service.listObligations(client.id, {})).rejects.toBeInstanceOf(ForbiddenError);
    await expect(service.listMovements(client.id, {})).rejects.toBeInstanceOf(ForbiddenError);
    await expect(service.companyCashTotals(client.id)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(service.listCostPlanEntries(client.id, { projectId: 7 })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(service.createCostPlanEntry(client.id, {})).rejects.toBeInstanceOf(ForbiddenError);
    await expect(service.listFinancialAttachments(client.id, 7)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(service.approveCostPlanVersion(client.id, "00000000-0000-4000-8000-000000000031", 1)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(service.cancelCostPlanEntry(client.id, "00000000-0000-4000-8000-000000000032", 1, "No procede")).rejects.toBeInstanceOf(ForbiddenError);
    await expect(service.discardCostPlanEntry(client.id, "00000000-0000-4000-8000-000000000032", 1)).rejects.toBeInstanceOf(ForbiddenError);
    expect(store.addParty).not.toHaveBeenCalled();
    expect(store.listParties).not.toHaveBeenCalled();
  });

  it("links only reserved private files to compatible records in the same project", async () => {
    const reservedFile = { id: 8, projectId: 7, uploadedBy: admin.id, nombre: "oferta.pdf", tipo: "application/pdf", tamaño: 100,
      storageKey: "projects/7/oferta.pdf", sensitive: true, classification: "reservado", uploadedAt: new Date(now) };
    const files = { findById: vi.fn(async () => reservedFile) };
    const { service, store } = setup(admin, files);
    const targetId = "00000000-0000-4000-8000-000000000090";
    store.costPlanEntry = vi.fn(async () => ({ id: targetId, projectId: 7, kind: "commitment" } as never));
    store.addFinancialAttachment = vi.fn(async value => ({ ...value, revision: 1, removedAt: null, removalReason: null, removedBy: null, createdAt: now }));
    await expect(service.addFinancialAttachment(admin.id, { projectId: 7, fileId: 8, kind: "offer", targetType: "cost_plan_entry", targetId }))
      .resolves.toMatchObject({ fileId: 8, kind: "offer", targetId });

    files.findById.mockResolvedValueOnce({ ...reservedFile, sensitive: false, classification: "publico" });
    await expect(service.addFinancialAttachment(admin.id, { projectId: 7, fileId: 8, kind: "offer", targetType: "cost_plan_entry", targetId }))
      .rejects.toBeInstanceOf(ValidationError);
    await expect(service.addFinancialAttachment(admin.id, { projectId: 7, fileId: 8, kind: "supplier_invoice", targetType: "cost_plan_entry", targetId }))
      .rejects.toBeInstanceOf(ValidationError);
  });

  it("removes a financial link only with revision and an auditable reason", async () => {
    const { service, store } = setup();
    store.removeFinancialAttachment = vi.fn(async (id, revision, removedBy, removedAt, reason) => ({ id, revision: revision + 1, removedBy, removedAt, removalReason: reason } as never));
    await expect(service.removeFinancialAttachment(admin.id, "00000000-0000-4000-8000-000000000091", { expectedRevision: 1, reason: "Archivo vinculado por error" }))
      .resolves.toMatchObject({ revision: 2, removalReason: "Archivo vinculado por error" });
    await expect(service.removeFinancialAttachment(admin.id, "00000000-0000-4000-8000-000000000091", { expectedRevision: 1, reason: "mal" }))
      .rejects.toBeInstanceOf(ValidationError);
  });

  it("links client and professional parties only to users with the matching role", async () => {
    const { service, store } = setup();
    store.addParty = vi.fn(async value => ({ ...value, revision: 1, archivedAt: null, createdAt: now, updatedAt: now }));
    await expect(service.createParty(admin.id, { kind: "client", userId: client.id, name: "Cliente" })).resolves.toMatchObject({ kind: "client", userId: client.id });
    await expect(service.createParty(admin.id, { kind: "professional", userId: client.id, name: "Cliente" })).rejects.toBeInstanceOf(ValidationError);
  });

  it("creates a traceable obligation in integer cents and is idempotent by source", async () => {
    const { service, store } = setup();
    store.addObligation = vi.fn(async value => ({ ...value, revision: 1, postedAt: null, voidedAt: null, voidReason: null, createdAt: now, updatedAt: now }));
    const input = { projectId: 7, partyId: party.id, direction: "receivable", sourceType: "opening_balance", sourceId: "saldo-inicial-1", baseCents: 10_000, taxCents: 2_100 };
    const created = await service.createObligation(admin.id, input);
    expect(created).toMatchObject({ grossCents: 12_100, currency: "EUR", status: "draft", createdBy: admin.id });
    expect(store.obligationBySource).toHaveBeenCalledWith(party.id, "opening_balance", "saldo-inicial-1");

    store.obligationBySource = vi.fn(async () => created);
    await expect(service.createObligation(admin.id, input)).resolves.toEqual(created);
    await expect(service.createObligation(admin.id, { ...input, taxCents: 1_000 })).rejects.toBeInstanceOf(ConflictError);
  });

  it("confirms, conciliates and reverses through explicit transitions", async () => {
    const { service, store } = setup();
    const obligation = {
      id: "00000000-0000-4000-8000-000000000020", projectId: 7, partyId: party.id,
      direction: "receivable", sourceType: "estimate", sourceId: "9:2", currency: "EUR",
      baseCents: 10_000, taxCents: 2_100, grossCents: 12_100, status: "posted",
      postedAt: now, voidedAt: null, voidReason: null, revision: 2, createdBy: 1, createdAt: now, updatedAt: now,
    } as const;
    const movement = {
      id: "00000000-0000-4000-8000-000000000021", partyId: party.id, direction: "inflow",
      occurredOn: "2026-12-11", amountCents: 10_000, currency: "EUR", method: "transfer",
      reference: null, status: "confirmed", confirmedAt: now, reversedAt: null, reversalReason: null,
      idempotencyKey: "bank-1", revision: 2, createdBy: 1, createdAt: now, updatedAt: now,
    } as const;
    store.obligation = vi.fn(async () => obligation);
    store.movement = vi.fn(async () => movement);
    await expect(service.postObligation(admin.id, obligation.id, 1)).resolves.toEqual(obligation);
    await expect(service.confirmMovement(admin.id, movement.id, 1)).resolves.toEqual(movement);
    expect(store.transitionObligation).not.toHaveBeenCalled();
    expect(store.transitionMovement).not.toHaveBeenCalled();
    store.addAllocation = vi.fn(async value => ({ ...value, createdAt: now }));
    const allocation = await service.allocate(admin.id, { movementId: movement.id, obligationId: obligation.id, amountCents: 6_000, idempotencyKey: "allocation-1" });
    expect(allocation).toMatchObject({ amountCents: 6_000, reversalOf: null, reason: null });

    store.allocation = vi.fn(async () => allocation);
    store.addAllocation = vi.fn(async value => ({ ...value, createdAt: now }));
    const reversal = await service.reverseAllocation(admin.id, allocation.id, "Asignación incorrecta");
    expect(reversal).toMatchObject({ reversalOf: allocation.id, amountCents: allocation.amountCents, reason: "Asignación incorrecta" });
    store.reversalFor = vi.fn(async () => reversal);
    await expect(service.reverseAllocation(admin.id, allocation.id, "Asignación incorrecta")).resolves.toEqual(reversal);
    await expect(service.reverseAllocation(admin.id, allocation.id, "Motivo diferente")).rejects.toBeInstanceOf(ConflictError);
  });

  it("rejects imprecise amounts and mismatched cash directions before persistence", async () => {
    const { service, store } = setup();
    await expect(service.createObligation(admin.id, {
      projectId: 7, partyId: party.id, direction: "receivable", sourceType: "opening_balance",
      sourceId: "9:2", baseCents: 10.5, taxCents: 2,
    })).rejects.toBeInstanceOf(ValidationError);

    store.obligation = vi.fn(async () => ({ partyId: party.id, direction: "payable", status: "posted", grossCents: 10_000 }));
    store.movement = vi.fn(async () => ({ partyId: party.id, direction: "inflow", status: "confirmed", amountCents: 10_000 }));
    await expect(service.allocate(admin.id, {
      movementId: "00000000-0000-4000-8000-000000000021",
      obligationId: "00000000-0000-4000-8000-000000000020",
      amountCents: 1_000,
      idempotencyKey: "allocation-invalid-direction",
    })).rejects.toBeInstanceOf(ValidationError);
    expect(store.addAllocation).not.toHaveBeenCalled();
  });

  it("returns actionable errors when a reconciliation exceeds an available balance", async () => {
    const { service, store } = setup();
    const obligation = {
      id: "00000000-0000-4000-8000-000000000020", projectId: 7, partyId: party.id,
      direction: "receivable", grossCents: 12_100, status: "posted",
    } as const;
    const movement = {
      id: "00000000-0000-4000-8000-000000000021", partyId: party.id,
      direction: "inflow", amountCents: 10_000, status: "confirmed",
    } as const;
    store.obligation = vi.fn(async () => obligation);
    store.movement = vi.fn(async () => movement);
    store.allocatedToMovement = vi.fn(async () => 8_000);
    store.allocatedToObligation = vi.fn(async () => 11_000);

    await expect(service.allocate(admin.id, {
      movementId: movement.id, obligationId: obligation.id, amountCents: 2_001,
      idempotencyKey: "allocation-over-movement",
    })).rejects.toMatchObject({ name: "ValidationError", field: "amountCents" });

    store.allocatedToMovement = vi.fn(async () => 0);
    await expect(service.allocate(admin.id, {
      movementId: movement.id, obligationId: obligation.id, amountCents: 1_101,
      idempotencyKey: "allocation-over-obligation",
    })).rejects.toMatchObject({ name: "ValidationError", field: "amountCents" });
    expect(store.addAllocation).not.toHaveBeenCalled();
  });

  it("reports inconsistent historical reconciliation balances as a conflict", async () => {
    const { service, store } = setup();
    store.obligation = vi.fn(async () => ({
      id: "00000000-0000-4000-8000-000000000020", partyId: party.id,
      direction: "receivable", grossCents: 10_000, status: "posted",
    }));
    store.movement = vi.fn(async () => ({
      id: "00000000-0000-4000-8000-000000000021", partyId: party.id,
      direction: "inflow", amountCents: 10_000, status: "confirmed",
    }));
    store.allocatedToMovement = vi.fn(async () => 10_001);

    await expect(service.allocate(admin.id, {
      movementId: "00000000-0000-4000-8000-000000000021",
      obligationId: "00000000-0000-4000-8000-000000000020",
      amountCents: 1, idempotencyKey: "allocation-inconsistent-history",
    })).rejects.toBeInstanceOf(ConflictError);
    expect(store.addAllocation).not.toHaveBeenCalled();
  });

  it("rejects cost sources recorded as customer receivables", async () => {
    const { service, store } = setup();
    await expect(service.createObligation(admin.id, {
      projectId: 7, partyId: party.id, direction: "receivable", sourceType: "supplier_invoice",
      sourceId: "invoice-1", baseCents: 1_000, taxCents: 210,
    })).rejects.toBeInstanceOf(ValidationError);
    expect(store.addObligation).not.toHaveBeenCalled();
  });

  it("reserves estimate and change-order receivables for the automated commercial workflow", async () => {
    const { service, store } = setup();
    for (const sourceType of ["estimate", "change_order"] as const) {
      await expect(service.createObligation(admin.id, {
        projectId: 7, partyId: party.id, direction: "receivable", sourceType,
        sourceId: "contract-1", baseCents: 1_000, taxCents: 210,
      })).rejects.toBeInstanceOf(ValidationError);
    }
    expect(store.addObligation).not.toHaveBeenCalled();
  });

  it("rejects a customer receivable when the financial party belongs to another project's client", async () => {
    const { service, store } = setup();
    store.party = vi.fn(async () => ({ ...party, userId: 99 }));
    await expect(service.createObligation(admin.id, {
      projectId: 7, partyId: party.id, direction: "receivable", sourceType: "opening_balance",
      sourceId: "saldo-ajeno", baseCents: 1_000, taxCents: 210,
    })).rejects.toBeInstanceOf(ValidationError);
    expect(store.addObligation).not.toHaveBeenCalled();
  });

  it("allows client refunds and still rejects inflows from suppliers", async () => {
    const { service, store } = setup();
    store.addMovement = vi.fn(async value => ({ ...value, confirmedAt: null, reversedAt: null, reversalReason: null, revision: 1, createdAt: now, updatedAt: now }));
    await expect(service.createMovement(admin.id, {
      partyId: party.id, direction: "outflow", occurredOn: "2026-12-11", amountCents: 1_000,
      method: "transfer", idempotencyKey: "valid-client-refund",
    })).resolves.toMatchObject({ partyId: party.id, direction: "outflow", amountCents: 1_000 });
    await expect(service.createMovement(admin.id, {
      partyId: party.id, direction: "outflow", occurredOn: "2026-12-12", amountCents: 1_000,
      method: "transfer", idempotencyKey: "future-client-refund",
    })).rejects.toMatchObject({ field: "occurredOn" });
    store.party = vi.fn(async () => ({ ...party, kind: "supplier", userId: null }));
    await expect(service.createMovement(admin.id, {
      partyId: party.id, direction: "inflow", occurredOn: "2026-12-12", amountCents: 1_000,
      method: "transfer", idempotencyKey: "invalid-supplier-inflow",
    })).rejects.toBeInstanceOf(ValidationError);
  });

  it("normalizes bounded administrative list filters", async () => {
    const { service, store } = setup();
    store.listObligations = vi.fn(async query => ({ items: [], total: 0, page: query.page, limit: query.limit, pages: 1 }));
    await expect(service.listObligations(admin.id, { page: "2", limit: "10", projectId: "7", status: "posted", search: " factura " }))
      .resolves.toMatchObject({ page: 2, limit: 10 });
    expect(store.listObligations).toHaveBeenCalledWith({ page: 2, limit: 10, projectId: 7, status: "posted", search: "factura" });
    await expect(service.listObligations(admin.id, { page: 0 })).rejects.toBeInstanceOf(ValidationError);
    await expect(service.listObligations(admin.id, { limit: 51 })).rejects.toBeInstanceOf(ValidationError);
    await expect(service.listMovements(admin.id, { unallocatedOnly: "true" })).rejects.toBeInstanceOf(ValidationError);
    store.listCostPlanEntries = vi.fn(async query => ({ items: [], total: 0, page: query.page, limit: query.limit, pages: 1 }));
    await service.listCostPlanEntries(admin.id, { projectId: "7", kind: "budget", status: "approved", versionStatus: "approved" });
    expect(store.listCostPlanEntries).toHaveBeenCalledWith({ page: 1, limit: 20, search: "", projectId: 7, kind: "budget", status: "approved", versionStatus: "approved" });
    await expect(service.listCostPlanEntries(admin.id, { projectId: "7", versionStatus: "unknown" })).rejects.toBeInstanceOf(ValidationError);
  });

  it("discards only draft obligations with optimistic concurrency", async () => {
    const { service, store } = setup();
    store.obligation = vi.fn(async () => ({ id: "00000000-0000-4000-8000-000000000020", status: "draft", revision: 3 }));
    await expect(service.discardObligation(admin.id, "00000000-0000-4000-8000-000000000020", 3)).resolves.toBeUndefined();
    expect(store.deleteDraftObligation).toHaveBeenCalledWith("00000000-0000-4000-8000-000000000020", 3);
    store.obligation = vi.fn(async () => ({ id: "00000000-0000-4000-8000-000000000020", status: "posted", revision: 4 }));
    await expect(service.discardObligation(admin.id, "00000000-0000-4000-8000-000000000020", 4)).rejects.toBeInstanceOf(ConflictError);
  });

  it("discards only draft cash movements with optimistic concurrency", async () => {
    const { service, store } = setup();
    const id = "00000000-0000-4000-8000-000000000021";
    store.movement = vi.fn(async () => ({ id, status: "draft", revision: 3 }));
    await expect(service.discardMovement(admin.id, id, 3)).resolves.toBeUndefined();
    expect(store.deleteDraftMovement).toHaveBeenCalledWith(id, 3);
    store.movement = vi.fn(async () => ({ id, status: "confirmed", revision: 4 }));
    await expect(service.discardMovement(admin.id, id, 4)).rejects.toBeInstanceOf(ConflictError);
  });

  it("makes reconciliation retries idempotent by key and allows later top-ups", async () => {
    const { service, store } = setup();
    const movement = { id: "00000000-0000-4000-8000-000000000021", partyId: party.id, direction: "inflow", status: "confirmed", amountCents: 10_000 } as const;
    const obligation = { id: "00000000-0000-4000-8000-000000000020", partyId: party.id, direction: "receivable", status: "posted", grossCents: 12_100 } as const;
    const existing = { id: "00000000-0000-4000-8000-000000000022", idempotencyKey: "allocation-retry", cashMovementId: movement.id, obligationId: obligation.id, amountCents: 6_000, reversalOf: null, reason: null, createdBy: admin.id, createdAt: now } as const;
    store.movement = vi.fn(async () => movement);
    store.obligation = vi.fn(async () => obligation);
    store.allocationByIdempotencyKey = vi.fn(async key => key === existing.idempotencyKey ? existing : null);
    store.addAllocation = vi.fn(async value => ({ ...value, createdAt: now }));
    await expect(service.allocate(admin.id, { movementId: movement.id, obligationId: obligation.id, amountCents: 6_000, idempotencyKey: existing.idempotencyKey })).resolves.toEqual(existing);
    await expect(service.allocate(admin.id, { movementId: movement.id, obligationId: obligation.id, amountCents: 5_000, idempotencyKey: existing.idempotencyKey })).rejects.toBeInstanceOf(ConflictError);
    await expect(service.allocate(admin.id, { movementId: movement.id, obligationId: obligation.id, amountCents: 4_000, idempotencyKey: "allocation-top-up" })).resolves.toMatchObject({ amountCents: 4_000 });
    expect(store.addAllocation).toHaveBeenCalledTimes(1);
  });

  it("returns the committed allocation when a concurrent retry uses the same idempotency key", async () => {
    const { service, store } = setup();
    const movement = { id: "00000000-0000-4000-8000-000000000021", partyId: party.id, direction: "inflow", status: "confirmed", amountCents: 10_000 } as const;
    const obligation = { id: "00000000-0000-4000-8000-000000000020", partyId: party.id, direction: "receivable", status: "posted", grossCents: 12_100 } as const;
    const concurrent = { id: "00000000-0000-4000-8000-000000000022", idempotencyKey: "allocation-concurrent", cashMovementId: movement.id, obligationId: obligation.id, amountCents: 6_000, reversalOf: null, reason: null, createdBy: admin.id, createdAt: now } as const;
    store.movement = vi.fn(async () => movement);
    store.obligation = vi.fn(async () => obligation);
    store.allocationByIdempotencyKey = vi.fn()
      .mockImplementation(async () => vi.mocked(store.lockAllocationBalances).mock.calls.length > 0 ? concurrent : null);

    await expect(service.allocate(admin.id, {
      movementId: movement.id, obligationId: obligation.id, amountCents: concurrent.amountCents,
      idempotencyKey: concurrent.idempotencyKey,
    })).resolves.toEqual(concurrent);
    expect(store.addAllocation).not.toHaveBeenCalled();
    expect(store.lockAllocationBalances).toHaveBeenCalledWith(movement.id, obligation.id);
  });

  it("lists reconciliation history only for an existing movement", async () => {
    const { service, store } = setup();
    const id = "00000000-0000-4000-8000-000000000021";
    store.movement = vi.fn(async () => ({ id }));
    store.listAllocations = vi.fn(async (_movementId, requestedPage, requestedLimit) => ({ items: [], total: 0, page: requestedPage, limit: requestedLimit, pages: 1 }));
    await expect(service.listAllocations(admin.id, { movementId: id, page: "2", limit: "10" })).resolves.toMatchObject({ page: 2, limit: 10 });
    expect(store.listAllocations).toHaveBeenCalledWith(id, 2, 10);
    store.movement = vi.fn(async () => null);
    await expect(service.listAllocations(admin.id, { movementId: id })).rejects.toThrow("Movimiento financiero");
  });

  it("creates budgets without a party and commitments with an active cost party", async () => {
    const { service, store } = setup();
    store.addCostPlanEntry = vi.fn(async value => ({ ...value, planVersionNumber: value.planVersionId ? 1 : null, planVersionStatus: value.planVersionId ? "draft" : null, revision: 1, approvedAt: null, cancelledAt: null, cancellationReason: null, createdAt: now, updatedAt: now }));
    await expect(service.createCostPlanEntry(admin.id, { projectId: 7, kind: "budget", category: "Carpintería", description: "Presupuesto objetivo", amountCents: 50_000, idempotencyKey: "cost-plan-test-1" })).resolves.toMatchObject({ kind: "budget", partyId: null, planVersionNumber: 1, status: "draft" });
    const supplier = { ...party, id: "00000000-0000-4000-8000-000000000030", kind: "supplier", userId: null } as const;
    store.party = vi.fn(async () => supplier);
    await expect(service.createCostPlanEntry(admin.id, { projectId: 7, kind: "commitment", partyId: supplier.id, category: "Carpintería", description: "Oferta aceptada", amountCents: 42_000, idempotencyKey: "cost-plan-test-2" })).resolves.toMatchObject({ kind: "commitment", partyId: supplier.id });
    await expect(service.createCostPlanEntry(admin.id, { projectId: 7, kind: "budget", partyId: supplier.id, category: "Error", description: "No válido", amountCents: 1_000, idempotencyKey: "cost-plan-test-3" })).rejects.toBeInstanceOf(ValidationError);
  });

  it("calculates detailed cost lines and validates their fiscal rate and schedule", async () => {
    const { service, store } = setup();
    store.addCostPlanEntry = vi.fn(async value => ({
      ...value, planVersionNumber: 1, planVersionStatus: "draft", planVersionRevision: 1,
      revision: 1, approvedAt: null, cancelledAt: null, cancellationReason: null, createdAt: now, updatedAt: now,
    }));

    await expect(service.createCostPlanEntry(admin.id, {
      projectId: 7, kind: "budget", category: "Albañilería", description: "Tabique",
      quantityMilli: 1500, measurementUnit: "m²", unitPriceCents: 1001, vatRate: 21,
      plannedStartOn: "2027-01-10", plannedEndOn: "2027-01-12", idempotencyKey: "cost-plan-detailed-1",
    })).resolves.toMatchObject({
      quantityMilli: 1500, measurementUnit: "m²", unitPriceCents: 1001, amountCents: 1502,
      vatRateBasisPoints: 2100, plannedStartOn: "2027-01-10", plannedEndOn: "2027-01-12",
    });

    await expect(service.createCostPlanEntry(admin.id, {
      projectId: 7, kind: "budget", category: "Albañilería", description: "Tabique",
      quantityMilli: 1500, measurementUnit: "m²", unitPriceCents: 1001, vatRate: 17,
      idempotencyKey: "cost-plan-detailed-2",
    })).rejects.toBeInstanceOf(ValidationError);
    await expect(service.createCostPlanEntry(admin.id, {
      projectId: 7, kind: "budget", category: "Albañilería", description: "Tabique",
      quantityMilli: 1500, measurementUnit: "m²", unitPriceCents: 1001, vatRate: 21,
      plannedStartOn: "2027-01-12", plannedEndOn: "2027-01-10", idempotencyKey: "cost-plan-detailed-3",
    })).rejects.toBeInstanceOf(ValidationError);
  });

  it("returns the original cost entry for an identical retry and rejects key reuse with different data", async () => {
    const { service, store } = setup();
    const existing = {
      id: "00000000-0000-4000-8000-000000000033", idempotencyKey: "cost-plan-retry-1", projectId: 7,
      partyId: null, kind: "budget", category: "General", description: "Objetivo", amountCents: 25_000,
      createdBy: admin.id, status: "draft",
    };
    store.costPlanEntryByIdempotencyKey = vi.fn(async () => existing as never);

    await expect(service.createCostPlanEntry(admin.id, {
      projectId: 7, kind: "budget", category: "General", description: "Objetivo", amountCents: 25_000,
      idempotencyKey: "cost-plan-retry-1",
    })).resolves.toBe(existing);
    expect(store.costPlanEntryByIdempotencyKey).toHaveBeenCalledWith("cost-plan-retry-1", admin.id);
    expect(store.addCostPlanEntry).not.toHaveBeenCalled();

    await expect(service.createCostPlanEntry(admin.id, {
      projectId: 7, kind: "budget", category: "General", description: "Otro importe", amountCents: 30_000,
      idempotencyKey: "cost-plan-retry-1",
    })).rejects.toBeInstanceOf(ConflictError);

    store.costPlanEntryByIdempotencyKey = vi.fn(async () => null);
    store.addCostPlanEntry = vi.fn(async () => existing as never);
    await expect(service.createCostPlanEntry(admin.id, {
      projectId: 7, kind: "budget", category: "General", description: "Intención concurrente distinta", amountCents: 30_000,
      idempotencyKey: "cost-plan-retry-1",
    })).rejects.toBeInstanceOf(ConflictError);
  });

  it("approves, cancels and discards cost plan entries through explicit states", async () => {
    const { service, store } = setup();
    const id = "00000000-0000-4000-8000-000000000031";
    const draft = { id, projectId: 7, kind: "commitment", status: "draft", revision: 1 } as const;
    store.costPlanEntry = vi.fn(async () => draft);
    store.transitionCostPlanEntry = vi.fn(async (_id, _revision, status, at, reason) => ({ ...draft, status, revision: 2, approvedAt: at, cancelledAt: status === "cancelled" ? at : null, cancellationReason: reason ?? null }));
    await expect(service.approveCostPlanEntry(admin.id, id, 1)).resolves.toMatchObject({ status: "approved" });
    await expect(service.discardCostPlanEntry(admin.id, id, 1)).resolves.toBeUndefined();
    expect(store.deleteDraftCostPlanEntry).toHaveBeenCalledWith(id, 1);
    store.costPlanEntry = vi.fn(async () => ({ ...draft, status: "approved", revision: 2, approvedAt: now }));
    await expect(service.cancelCostPlanEntry(admin.id, id, 2, "Proveedor sustituido")).resolves.toMatchObject({ status: "cancelled", cancellationReason: "Proveedor sustituido" });
    await expect(service.discardCostPlanEntry(admin.id, id, 2)).rejects.toBeInstanceOf(ConflictError);
  });

  it("activates a complete budget version with the reviewed version revision", async () => {
    const { service, store } = setup();
    const id = "00000000-0000-4000-8000-000000000031";
    const versionId = "00000000-0000-4000-8000-000000000032";
    const draftEntry = { id, kind: "budget", planVersionId: versionId, status: "draft", revision: 1 } as const;
    const draftVersion = { id: versionId, projectId: 7, versionNumber: 2, status: "draft", revision: 4 } as const;
    const approved = { ...draftVersion, status: "approved", revision: 5 } as const;
    store.costPlanEntry = vi.fn(async () => draftEntry as never);
    store.costPlanVersion = vi.fn(async () => draftVersion as never);
    store.activateCostPlanVersion = vi.fn(async () => approved as never);
    await expect(service.approveCostPlanEntry(admin.id, id, 1)).rejects.toBeInstanceOf(ConflictError);
    await expect(service.approveCostPlanVersion(admin.id, versionId, 4)).resolves.toEqual(approved);
    expect(store.activateCostPlanVersion).toHaveBeenCalledWith(versionId, 4, now);
    expect(store.transitionCostPlanEntry).not.toHaveBeenCalled();
  });

  it("does not approve new costs after the project is archived", async () => {
    const { service, store, projects } = setup();
    vi.mocked(projects.findById).mockResolvedValue({ ...project, archivedAt: "2026-12-12T12:00:00.000Z" } as never);
    const commitment = { id: "00000000-0000-4000-8000-000000000033", projectId: 7, kind: "commitment", status: "draft", revision: 1 };
    const version = { id: "00000000-0000-4000-8000-000000000034", projectId: 7, status: "draft", revision: 2 };
    store.costPlanEntry = vi.fn(async () => commitment as never); store.costPlanVersion = vi.fn(async () => version as never);
    await expect(service.approveCostPlanEntry(admin.id, commitment.id, 1)).rejects.toBeInstanceOf(ConflictError);
    await expect(service.approveCostPlanVersion(admin.id, version.id, 2)).rejects.toBeInstanceOf(ConflictError);
    expect(store.transitionCostPlanEntry).not.toHaveBeenCalled(); expect(store.activateCostPlanVersion).not.toHaveBeenCalled();
  });
});
