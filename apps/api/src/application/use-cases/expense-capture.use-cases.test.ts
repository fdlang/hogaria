import { describe, expect, it, vi } from "vitest";
import type { ExpenseSuggestion } from "@reformapro/domain";
import { Email } from "@reformapro/domain/value-objects";
import { ForbiddenError, ValidationError } from "@reformapro/domain/errors";
import type { User } from "@reformapro/domain/entities";
import type { IProjectRepository, IUserRepository } from "@reformapro/domain/repositories";
import { MemoryExpenseCaptureStore } from "../../infrastructure/database/postgresExpenseCaptureStore.js";
import { ExpenseCaptureUseCases } from "./expense-capture.use-cases.js";
import type { ProjectFile } from "./file.use-cases.js";

const admin = { id: 1, email: Email.of("admin@test.invalid"), nombre: "Admin", rol: "admin", activo: true, createdAt: new Date() } as User;
const client = { ...admin, id: 2, rol: "cliente", email: Email.of("client@test.invalid") } as User;
const project = { id: 7, archivedAt: null } as never;
const fingerprint = "a".repeat(64);

function setup(actor: User = admin, file: ProjectFile = {
  id: 9, projectId: 7, uploadedBy: 1, nombre: "ticket.jpg", tipo: "image/jpeg", tamaño: 100,
  storageKey: "projects/7/ticket.jpg", sensitive: true, classification: "reservado" as const,
  contentSha256: fingerprint, uploadedAt: new Date(),
}, analysis?: ConstructorParameters<typeof ExpenseCaptureUseCases>[5], planCategories?: ConstructorParameters<typeof ExpenseCaptureUseCases>[6]) {
  const users = { findById: vi.fn(async () => actor) } as unknown as IUserRepository;
  const projects = { findById: vi.fn(async (id: number) => id === 7 ? project : null) } as unknown as IProjectRepository;
  const files = { findById: vi.fn(async (id: number) => id === 9 ? file : null) };
  const store = new MemoryExpenseCaptureStore();
  let sequence = 1;
  const useCases = new ExpenseCaptureUseCases(users, projects, files, store, () => `00000000-0000-4000-8000-${String(sequence++).padStart(12, "0")}`, analysis, planCategories);
  return { useCases, store, files };
}

describe("ExpenseCaptureUseCases", () => {
  it("only exposes classification history to administrators and pages by revision", async () => {
    const id = "00000000-0000-4000-8000-000000000001";
    const denied = setup(client);
    const deniedLookup = vi.spyOn(denied.store, "find");
    await expect(denied.useCases.classificationHistory(client.id, 7, id, undefined)).rejects.toBeInstanceOf(ForbiddenError);
    expect(deniedLookup).not.toHaveBeenCalled();
    const { useCases, store } = setup();
    const capture = await useCases.create(admin.id, { projectId: 7, fileId: 9 });
    const find = vi.spyOn(store, "find").mockImplementation(async projectId => projectId === 7 ? { ...capture, status: "approved" } : null);
    const entries = Array.from({ length: 21 }, (_, index) => ({ revision: 21 - index, actorId: 1, changedAt: "2026-12-26T11:00:00Z", reason: "Revisado", lines: [] }));
    const history = vi.spyOn(store, "classificationHistory").mockResolvedValue(entries);
    await expect(useCases.classificationHistory(admin.id, 7, id, undefined)).resolves.toMatchObject({
      items: expect.arrayContaining([expect.objectContaining({ revision: 21, actorName: "Admin" })]), nextBefore: 2, originalLines: null,
    });
    expect(history).toHaveBeenCalledWith(7, id, null, 21);
    await expect(useCases.classificationHistory(admin.id, 8, id, "2")).rejects.toThrow("Justificante confirmado");
    expect(history).toHaveBeenCalledTimes(1);
    await useCases.classificationHistory(admin.id, 7, id, "2");
    expect(history).toHaveBeenLastCalledWith(7, id, 2, 21);
    expect(find).toHaveBeenCalledWith(7, id);
  });
  it("reuses approved plan categories in reviewed expense lines for administrators", async () => {
    const approvedCostPlanCategories = vi.fn(async () => ["Gestión de residuos"]);
    const source = { approvedCostPlanCategories };
    const { useCases } = setup(admin, undefined, undefined, source);
    await expect(setup(client, undefined, undefined, source).useCases.categories(client.id)).rejects.toBeInstanceOf(ForbiddenError);
    expect(approvedCostPlanCategories).not.toHaveBeenCalled();
    await expect(useCases.categories(admin.id)).resolves.toContain("Gestión de residuos");
    const capture = await useCases.create(admin.id, { projectId: 7, fileId: 9 });
    await useCases.saveReview(admin.id, 7, capture.id, {
      expectedRevision: 1, supplierName: "Proveedor", documentKind: "expense_receipt", baseCents: 100, taxCents: 21,
      lines: [{ description: "Saco", category: "gestión  de RESIDUOS", grossCents: 121 }],
    });
    await expect(useCases.list(admin.id, { projectId: 7 })).resolves.toMatchObject({
      items: [{ reviewLines: [{ category: "Gestión de residuos" }] }],
    });
  });
  it("reuses categories saved in a review and normalizes case and spacing", async () => {
    const { useCases } = setup();
    const capture = await useCases.create(admin.id, { projectId: 7, fileId: 9 });
    await useCases.saveReview(admin.id, 7, capture.id, {
      expectedRevision: 1, supplierName: "Proveedor", documentKind: "expense_receipt", baseCents: 100, taxCents: 21,
      lines: [
        { description: "Guantes", category: "  Protección  laboral ", grossCents: 60 },
        { description: "Gafas", category: "protección laboral", grossCents: 61 },
      ],
    });
    const names = await useCases.categories(admin.id);
    expect(names.filter(name => /protección/i.test(name))).toEqual(["Protección laboral"]);
    await expect(useCases.list(admin.id, { projectId: 7 })).resolves.toMatchObject({
      items: [{ reviewLines: [{ category: "Protección laboral" }, { category: "Protección laboral" }] }],
    });
    await expect(setup(client).useCases.categories(client.id)).rejects.toBeInstanceOf(ForbiddenError);
  });
  it("returns an explicit private analysis as an unpersisted suggestion", async () => {
    const proposal: ExpenseSuggestion = { supplierName: "Proveedor", documentKind: "expense_receipt", baseCents: null, taxCents: null, grossCents: 121,
      lines: [{ description: "Broca", category: "tools", grossCents: 121 }] };
    const analyze = vi.fn(async () => proposal);
    const bytes = new Uint8Array([1, 2]);
    const storage = { get: vi.fn(async () => bytes) };
    const check = vi.fn(async () => true);
    const { useCases, store } = setup(admin, undefined, { analyzer: { analyze }, storage, gate: { check } });
    const capture = await useCases.create(admin.id, { projectId: 7, fileId: 9 });
    await expect(useCases.suggest(admin.id, 7, capture.id, { expectedRevision: 1 })).rejects.toBeInstanceOf(ValidationError);
    await expect(useCases.suggest(admin.id, 7, capture.id, { expectedRevision: 99, confirm: true })).rejects.toThrow("ha cambiado");
    expect(storage.get).not.toHaveBeenCalled();
    await expect(useCases.suggest(admin.id, 7, capture.id, { expectedRevision: 1, confirm: true })).resolves.toEqual(proposal);
    expect(analyze).toHaveBeenCalledWith(bytes, "image/jpeg");
    await expect(store.find(7, capture.id)).resolves.toMatchObject({ status: "pending_analysis", revision: 1, reviewLines: [], obligationId: null });
    check.mockResolvedValueOnce(false);
    await expect(useCases.suggest(admin.id, 7, capture.id, { expectedRevision: 1, confirm: true })).rejects.toMatchObject({ code: "RATE_LIMIT" });
    expect(analyze).toHaveBeenCalledTimes(1);
  });
  it("saves categorized review lines only when the amounts reconcile and the revision matches", async () => {
    const { useCases } = setup();
    const capture = await useCases.create(admin.id, { projectId: 7, fileId: 9 });
    const input = {
      expectedRevision: 1, supplierName: "Proveedor", documentKind: "expense_receipt", baseCents: 1000, taxCents: 210,
      lines: [{ description: "Broca", category: "tools", grossCents: 1210 }],
    };
    await expect(useCases.saveReview(admin.id, 7, capture.id, { ...input, taxCents: 0 })).rejects.toBeInstanceOf(ValidationError);
    await expect(useCases.saveReview(admin.id, 7, capture.id, { ...input, lines: [{ ...input.lines[0]!, taxCents: 211 }] })).rejects.toBeInstanceOf(ValidationError);
    const detailed = { ...input, lines: [{ ...input.lines[0]!, taxCents: 210 }] };
    await useCases.saveReview(admin.id, 7, capture.id, detailed);
    await expect(useCases.list(admin.id, { projectId: 7 })).resolves.toMatchObject({
      items: [{ status: "review_required", grossCents: 1210, reviewLines: detailed.lines, obligationId: null }],
    });
    await expect(useCases.saveReview(admin.id, 7, capture.id, input)).rejects.toThrow("ha cambiado");
  });
  it("creates one private pending capture and is idempotent by file content", async () => {
    const { useCases } = setup();
    const first = await useCases.create(admin.id, { projectId: 7, fileId: 9 });
    const repeated = await useCases.create(admin.id, { projectId: 7, fileId: 9 });
    expect(first).toMatchObject({ projectId: 7, fileId: 9, status: "pending_analysis", contentSha256: fingerprint });
    expect(repeated.id).toBe(first.id);
    await expect(useCases.list(admin.id, { projectId: "7" })).resolves.toMatchObject({ total: 1, items: [expect.objectContaining({ id: first.id })] });
  });

  it("rejects non-admin access and non-private or legacy files", async () => {
    await expect(setup(client).useCases.create(client.id, { projectId: 7, fileId: 9 })).rejects.toBeInstanceOf(ForbiddenError);
    const untrusted = setup(admin, {
      id: 9, projectId: 7, uploadedBy: 1, nombre: "ticket.jpg", tipo: "image/jpeg", tamaño: 100,
      storageKey: "projects/7/ticket.jpg", sensitive: false, classification: "publico" as const, uploadedAt: new Date(),
    });
    await expect(untrusted.useCases.create(admin.id, { projectId: 7, fileId: 9 })).rejects.toBeInstanceOf(ValidationError);
    const legacy = setup(admin, {
      id: 9, projectId: 7, uploadedBy: 1, nombre: "ticket.jpg", tipo: "image/jpeg", tamaño: 100,
      storageKey: "projects/7/ticket.jpg", sensitive: true, classification: "reservado" as const, uploadedAt: new Date(),
    });
    await expect(legacy.useCases.create(admin.id, { projectId: 7, fileId: 9 })).rejects.toBeInstanceOf(ValidationError);
  });
});
