import { describe, expect, it, vi } from "vitest";
import { Email } from "@reformapro/domain/value-objects";
import { InMemoryUserRepository, InMemoryProjectRepository, InMemoryOpportunityRepository } from "../../infrastructure/database/inMemoryRepositories.js";
import { InMemoryActivationTokenRepository } from "../../infrastructure/database/activationTokenRepositories.js";
import { InMemoryEventEmitter } from "../../infrastructure/events/inMemoryEventEmitter.js";
import { CreateUserUseCase, UpdateUserUseCase, DeleteUserUseCase } from "./user.use-cases.js";
import { AccountActivationUseCases } from "./account-activation.use-cases.js";
import { compensateFailedUpload, DeleteFileUseCase, DownloadFileUseCase, ListFilesUseCase, UploadFileUseCase, validateUploadedFile } from "./file.use-cases.js";
import { OpportunityUseCases } from "./sales.use-cases.js";
import { EstimateUseCases } from "./sales.use-cases.js";
import { InMemoryEstimateRepository } from "../../infrastructure/database/inMemoryRepositories.js";
import { projectController, toProjectDTO } from "../../interfaces/http/projectController.js";
import { toFileDTO } from "../../interfaces/http/otherControllers.js";
import { PDFDocument, PDFName, PDFString } from "pdf-lib";

const hasher = { hash: async (s: string) => `hash:${s}`, verify: async () => true };
const ctx = { ip: "test", userAgent: "test" };
async function setup() {
  const users = new InMemoryUserRepository(hasher);
  const admin = await users.save({ id: 0, email: Email.of("admin@test.es"), nombre: "Admin", rol: "admin", activo: true, createdAt: new Date() });
  const client = await users.save({ id: 0, email: Email.of("client@test.es"), nombre: "Client", rol: "cliente", activo: false, createdAt: new Date() });
  const events = new InMemoryEventEmitter();
  return { users, admin, client, events, update: new UpdateUserUseCase(users) };
}

describe("Security and integrity regressions", () => {
  it("uses the original file bytes rather than the encoded body for the upload limit", async () => {
    const image = (size: number) => {
      const bytes = Buffer.alloc(size);
      bytes.set([0xff, 0xd8, 0xff]);
      return bytes.toString("base64");
    };
    for (const size of [2_900_000, 3_145_728]) {
      const payload = image(size);
      expect(payload.length).toBeGreaterThan(3_145_728);
      await expect(validateUploadedFile(payload, "ticket.jpg", "image/jpeg", size)).resolves.toHaveProperty("byteLength", size);
    }
    const oversized = image(3_145_729);
    await expect(validateUploadedFile(oversized, "ticket.jpg", "image/jpeg", 3_145_729)).rejects.toThrow("3.145.729 bytes");
    await expect(validateUploadedFile(oversized, "ticket.jpg", "image/jpeg", 2_900_000)).rejects.toThrow("3.145.729 bytes");
  });
  it("retries upload compensation and reports a double failure", async () => {
    const storage = { delete: vi.fn(async () => { throw new Error("storage unavailable"); }) };
    const pending = new Set<string>();
    const queue = { stage: vi.fn(async (key:string) => { pending.add(key); }), find:vi.fn(), remove:vi.fn(async (key:string) => { pending.delete(key); }), fail:vi.fn() };
    await queue.stage("orphan");
    await expect(compensateFailedUpload(storage as never, "orphan", new Error("metadata unavailable"), queue))
      .rejects.toThrow("completar la limpieza");
    expect(storage.delete).toHaveBeenCalledTimes(3);
    expect(pending).toEqual(new Set(["orphan"]));
  });
  it("creates every administrator inactive and sends a one-time activation invitation", async () => {
    const { users, admin, events } = await setup();
    const tokens = new InMemoryActivationTokenRepository(users);
    const sendActivation = vi.fn(async () => undefined);
    const activation = new AccountActivationUseCases(
      users,
      tokens,
      { isConfigured: () => true, sendActivation },
      "https://hogaria.test",
    );
    const create = new CreateUserUseCase(users, hasher, () => "unused-temporary-password", events, activation);

    const result = await create.execute({
      actorId: admin.id,
      email: "new-admin@hogaria.test",
      nombre: "Nueva administradora",
      rol: "admin",
      ctx,
    });

    expect(result.user.activo).toBe(false);
    expect(result.invitationSent).toBe(true);
    expect(sendActivation).toHaveBeenCalledOnce();
  });
  it("rejects professions outside the domain catalogue on create and update", async () => {
    const { users, admin, client, events, update } = await setup();
    const activation = new AccountActivationUseCases(
      users,
      new InMemoryActivationTokenRepository(users),
      { isConfigured: () => true, sendActivation: async () => undefined },
      "https://hogaria.test",
    );
    const create = new CreateUserUseCase(users, hasher, () => "temporary", events, activation);

    await expect(create.execute({
      actorId: admin.id,
      email: "invalid-profession@hogaria.test",
      nombre: "Profesional",
      rol: "profesional",
      profesion: "administrador" as never,
      ctx,
    })).rejects.toThrow(/profesi/i);
    await expect(update.execute({
      actorId: admin.id,
      userId: client.id,
      changes: { profesion: "administrador" as never },
      ctx,
    })).rejects.toThrow(/profesi/i);
  });
  it("never exposes the admin draft endpoint to a client", async () => {
    const { users, client, events } = await setup();
    const service = new EstimateUseCases(users, new InMemoryOpportunityRepository(), new InMemoryEstimateRepository(), new InMemoryProjectRepository(), events, {} as never);
    await expect(service.adminDraft(client.id, 1)).rejects.toThrow();
  });
  it("requires a personal recovery link instead of an administrator-assigned password", async () => {
    const { users, admin, client, update } = await setup();
    await expect(update.execute({ actorId: admin.id, userId: client.id, changes: { nombre: "Changed", newPassword: "SecurePassword123" } as never, ctx })).rejects.toThrow("no permitido");
    expect((await users.findById(client.id))?.nombre).toBe("Client");
  });
  it("prevents self deactivation and removing the last active admin", async () => {
    const { users, admin, update } = await setup();
    await expect(update.execute({ actorId: admin.id, userId: admin.id, changes: { activo: false }, ctx })).rejects.toThrow();
    await expect(users.update(admin.id, { activo: false })).rejects.toThrow("administrador activo");
    expect((await users.findById(admin.id))?.activo).toBe(true);
  });
  it("rejects role injection through the update endpoint", async () => {
    const { admin, client, update } = await setup();
    await expect(update.execute({ actorId: admin.id, userId: client.id, changes: { rol: "admin" } as never, ctx })).rejects.toThrow("no permitido");
  });
  it("revokes outstanding invitations even when the account was already inactive", async () => {
    const { users, admin, client, events } = await setup();
    const tokens = new InMemoryActivationTokenRepository(users);
    await tokens.stage({ userId: client.id, tokenHash: "token", expiresAt: new Date(Date.now() + 60000), usedAt: null });
    await new DeleteUserUseCase(users, events).execute({ actorId: admin.id, userId: client.id, ctx });
    await expect(tokens.complete("token", "hash:new")).rejects.toThrow();
    expect((await users.findById(client.id))?.activo).toBe(false);
  });
  it("preserves omitted opportunity fields and rejects reassignment", async () => {
    const { users, admin, client, events } = await setup();
    const repository = new InMemoryOpportunityRepository();
    const service = new OpportunityUseCases(users, repository, events);
    const fechaVisita = new Date("2026-10-01");
    const item = await service.create(admin.id, { clienteId: client.id, nombre: "Obra", direccion: "Madrid", tipo: "Reforma", fechaVisita }, ctx);
    const updated = await service.update(admin.id, item.id, { nombre: "Updated", clienteId: undefined, fechaVisita: undefined } as never, item.updatedAt);
    expect(updated.clienteId).toBe(client.id);
    expect(updated.fechaVisita).toEqual(fechaVisita);
    await expect(service.update(admin.id, item.id, { clienteId: admin.id }, updated.updatedAt)).rejects.toThrow();
  });
  it("checks project access before deleting an owned upload", async () => {
    const { users, client } = await setup();
    const removeBlob = vi.fn(), removeFile = vi.fn(), markDeleting = vi.fn();
    const files = { findById: async () => ({ id: 1, projectId: 999, uploadedBy: client.id, sensitive: false, storageKey: "file" }), markDeleting, delete: removeFile };
    const service = new DeleteFileUseCase(users, new InMemoryProjectRepository(), files as never, { delete: removeBlob } as never);
    await expect(service.execute({ actorId: client.id, fileId: 1 })).rejects.toThrow();
    expect(removeBlob).not.toHaveBeenCalled();
    expect(markDeleting).not.toHaveBeenCalled();
    expect(removeFile).not.toHaveBeenCalled();
  });
  it("requires the one-time link to activate an inactive account", async () => {
    const { admin, client, update } = await setup();
    await expect(update.execute({ actorId: admin.id, userId: client.id, changes: { activo: true }, ctx })).rejects.toThrow("enlace");
  });
  it("keeps file metadata when storage deletion fails so deletion can be retried", async () => {
    const { users, admin } = await setup();
    const projects = new InMemoryProjectRepository();
    const project = await projects.save({ id: 0, estimateId: 1, nombre: "Obra", descripcion: "", clienteId: 2, direccion: "Madrid", tipo: "Reforma", estado: "en_curso", progreso: { value: 0 }, presupuesto: { amount: 0 }, fechaInicio: new Date(), fechaFinPrevista: new Date(), profesionalesAsignados: [], hitos: [], createdAt: new Date() } as never);
    const removeFile = vi.fn(async () => undefined);
    const markDeleting = vi.fn(async () => undefined);
    const files = {
      findById: async () => ({ id: 1, projectId: project.id, uploadedBy: admin.id, sensitive: false, storageKey: "file" }),
      markDeleting,
      delete: removeFile,
    };
    const service = new DeleteFileUseCase(users, projects, files as never, { delete: async () => { throw new Error("blob unavailable"); } } as never);

    await expect(service.execute({ actorId: admin.id, fileId: 1 })).rejects.toThrow("blob unavailable");
    expect(markDeleting).toHaveBeenCalledWith(1);
    expect(removeFile).not.toHaveBeenCalled();
  });
  it("never deletes a blob that already belongs to the financial history", async () => {
    const { users, admin } = await setup();
    const projects = new InMemoryProjectRepository();
    const project = await projects.save({ id: 0, estimateId: 1, nombre: "Obra", descripcion: "", clienteId: 2, direccion: "Madrid", tipo: "Reforma", estado: "en_curso", progreso: { value: 0 }, presupuesto: { amount: 0 }, fechaInicio: new Date(), fechaFinPrevista: new Date(), profesionalesAsignados: [], hitos: [], createdAt: new Date() } as never);
    const removeBlob = vi.fn(), markDeleting = vi.fn(), removeMetadata = vi.fn();
    const files = {
      findById: async () => ({ id: 1, projectId: project.id, uploadedBy: admin.id, sensitive: true, storageKey: "financial-file" }),
      isFinanciallyLinked: vi.fn(async () => true), markDeleting, delete: removeMetadata,
    };
    const deletion = new DeleteFileUseCase(users, projects, files as never, { delete: removeBlob } as never);
    await expect(deletion.execute({ actorId: admin.id, fileId: 1 })).rejects.toThrow("histórico económico");
    expect(removeBlob).not.toHaveBeenCalled(); expect(markDeleting).not.toHaveBeenCalled(); expect(removeMetadata).not.toHaveBeenCalled();
  });
  it("preserves every document after its project is archived", async () => {
    const { users, admin } = await setup();
    const projects = new InMemoryProjectRepository();
    const project = await projects.save({ id: 0, estimateId: 1, nombre: "Obra archivada", descripcion: "", clienteId: 2, direccion: "Madrid", tipo: "Reforma", estado: "pausado", progreso: { value: 20 }, presupuesto: { amount: 100 }, fechaInicio: new Date(), fechaFinPrevista: new Date(), profesionalesAsignados: [], hitos: [], archivedAt: new Date(), archiveReason: "Cierre administrativo", createdAt: new Date() } as never);
    const markDeleting = vi.fn(), removeMetadata = vi.fn(), removeBlob = vi.fn();
    const files = {
      findById: async () => ({ id: 1, projectId: project.id, uploadedBy: admin.id, sensitive: false, storageKey: "file" }),
      markDeleting,
      delete: removeMetadata,
    };
    const deletion = new DeleteFileUseCase(users, projects, files as never, { delete: removeBlob } as never);

    await expect(deletion.execute({ actorId: admin.id, fileId: 1 })).rejects.toThrow("archivada");
    expect(markDeleting).not.toHaveBeenCalled();
    expect(removeBlob).not.toHaveBeenCalled();
    expect(removeMetadata).not.toHaveBeenCalled();
  });
  it("keeps a failed metadata deletion hidden and retryable after removing the blob", async () => {
    const { users, admin } = await setup();
    const projects = new InMemoryProjectRepository();
    const project = await projects.save({ id: 0, estimateId: 1, nombre: "Obra", descripcion: "", clienteId: 2, direccion: "Madrid", tipo: "Reforma", estado: "en_curso", progreso: { value: 0 }, presupuesto: { amount: 0 }, fechaInicio: new Date(), fechaFinPrevista: new Date(), profesionalesAsignados: [], hitos: [], createdAt: new Date() } as never);
    const file = { id: 1, projectId: project.id, uploadedBy: admin.id, nombre: "plano.pdf", tipo: "application/pdf", tamaño: 10, sensitive: false, storageKey: "file", uploadedAt: new Date(), deleting: false };
    const files = {
      findById: async () => file,
      findByProject: async () => [file],
      markDeleting: async () => { file.deleting = true; },
      delete: async () => { throw new Error("metadata unavailable"); },
    };
    const storage = { delete: vi.fn(async () => undefined), get: vi.fn(async () => new Uint8Array()) };
    const deletion = new DeleteFileUseCase(users, projects, files as never, storage as never);

    await expect(deletion.execute({ actorId: admin.id, fileId: file.id })).rejects.toThrow("metadata unavailable");
    expect(await new ListFilesUseCase(users, projects, files as never).execute({ actorId: admin.id, projectId: project.id })).toEqual([]);
    await expect(new DownloadFileUseCase(users, projects, files as never, storage as never).execute({ actorId: admin.id, fileId: file.id })).rejects.toThrow("Archivo");
    expect(storage.get).not.toHaveBeenCalled();
  });
  it("rejects active-content office documents before writing to storage", async () => {
    const { users, admin, events } = await setup();
    const projects = new InMemoryProjectRepository();
    const project = await projects.save({ id: 0, estimateId: 1, nombre: "Obra", descripcion: "", clienteId: 2, direccion: "Madrid", tipo: "Reforma", estado: "en_curso", progreso: { value: 0 }, presupuesto: { amount: 0 }, fechaInicio: new Date(), fechaFinPrevista: new Date(), profesionalesAsignados: [], hitos: [], createdAt: new Date() } as never);
    const storage = { put: vi.fn(), delete: vi.fn() };
    const cleanup = { stage: vi.fn(), find: vi.fn(), remove: vi.fn(), fail: vi.fn() };
    const service = new UploadFileUseCase(users, projects, { save: vi.fn() } as never, storage as never, events, cleanup as never);
    await expect(service.execute({ actorId: admin.id, projectId: project.id, nombre: "documento.docx", tipo: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", tamaño: 4, sensitive: false, classification: "publico", contenidoBase64: "UEsDBA==", ctx })).rejects.toThrow("no permitido");
    expect(storage.put).not.toHaveBeenCalled();
  });
  it("rejects PDFs containing active-content actions", async () => {
    const { users, admin, events } = await setup();
    const projects = new InMemoryProjectRepository();
    const project = await projects.save({ id: 0, estimateId: 1, nombre: "Obra", descripcion: "", clienteId: 2, direccion: "Madrid", tipo: "Reforma", estado: "en_curso", progreso: { value: 0 }, presupuesto: { amount: 0 }, fechaInicio: new Date(), fechaFinPrevista: new Date(), profesionalesAsignados: [], hitos: [], createdAt: new Date() } as never);
    const storage = { put: vi.fn(), delete: vi.fn() };
    const cleanup = { stage: vi.fn(), find: vi.fn(), remove: vi.fn(), fail: vi.fn() };
    const service = new UploadFileUseCase(users, projects, { save: vi.fn() } as never, storage as never, events, cleanup as never);
    const document = await PDFDocument.create();
    document.addPage();
    const action = document.context.obj({ S: "JavaScript", JS: PDFString.of("app.alert(1)") });
    document.catalog.set(PDFName.of("OpenAction"), document.context.register(action));
    const bytes = await document.save({ useObjectStreams: true });
    const payload = Buffer.from(bytes).toString("base64");
    await expect(service.execute({ actorId: admin.id, projectId: project.id, nombre: "activo.pdf", tipo: "application/pdf", tamaño: bytes.byteLength, sensitive: false, classification: "publico", contenidoBase64: payload, ctx })).rejects.toThrow("contenido activo");
    expect(storage.put).not.toHaveBeenCalled();
  });
  it("registra la limpieza antes de una carga Blob con resultado ambiguo", async () => {
    const { users, admin, events } = await setup();
    const projects = new InMemoryProjectRepository();
    const project = await projects.save({ id: 0, estimateId: 1, nombre: "Obra", descripcion: "", clienteId: 2, direccion: "Madrid", tipo: "Reforma", estado: "en_curso", progreso: { value: 0 }, presupuesto: { amount: 0 }, fechaInicio: new Date(), fechaFinPrevista: new Date(), profesionalesAsignados: [], hitos: [], createdAt: new Date() } as never);
    const calls: string[] = [];
    const storage = { put: vi.fn(async () => { calls.push("put"); throw new Error("resultado desconocido"); }), delete: vi.fn() };
    const pending = new Set<string>();
    const cleanup = {
      stage: vi.fn(async (key: string) => { calls.push("stage"); pending.add(key); }),
      find: vi.fn(), remove: vi.fn(), fail: vi.fn(async () => { calls.push("fail"); }),
    };
    const service = new UploadFileUseCase(users, projects, { save: vi.fn() } as never, storage as never, events, cleanup as never);
    const document = await PDFDocument.create();
    document.addPage();
    const bytes = await document.save({ useObjectStreams: true });
    await expect(service.execute({ actorId: admin.id, projectId: project.id, nombre: "safe.pdf", tipo: "application/pdf", tamaño: bytes.byteLength, sensitive: false, classification: "publico", contenidoBase64: Buffer.from(bytes).toString("base64"), ctx })).rejects.toThrow("resultado desconocido");
    expect(calls).toEqual(["stage", "put", "fail"]);
    expect(pending.size).toBe(1);
  });
  it("removes commercial fields from every professional project response", async () => {
    const project = {
      id: 7, revision: 3, estimateId: 91, nombre: "Obra", descripcion: "Ejecución", clienteId: 12,
      direccion: "Madrid", tipo: "Reforma", estado: "en_curso", progreso: { value: 30 },
      presupuesto: { amount: 48500 }, fechaInicio: new Date("2026-01-01"), fechaFinPrevista: new Date("2026-03-01"),
      profesionalesAsignados: [{ userId: 4, profesion: "reformista" }], hitos: [{ id: "estimate:91:1:a", nombre: "Partida", completado: false, fecha: new Date("2026-02-01"), kind: "contractual", source: { type: "estimate", id: 91, version: 1, lineId: "a" }, weightCents: 4_850_000 }], createdAt: new Date("2026-01-01"),
    } as never;
    const dto = toProjectDTO(project, "professional");
    expect(dto).not.toHaveProperty("presupuesto");
    expect(dto).not.toHaveProperty("financialSummary");
    expect(dto).not.toHaveProperty("estimateId");
    expect(dto).not.toHaveProperty("clienteId");
    expect(dto.hitos[0]).toEqual({ id: "estimate:91:1:a", nombre: "Partida", completado: false, fecha: "2026-02-01T00:00:00.000Z", kind: "contractual" });
    expect(dto.hitos[0]).not.toHaveProperty("source");
    expect(dto.hitos[0]).not.toHaveProperty("weightCents");
    expect(dto).toMatchObject({ id: 7, nombre: "Obra", direccion: "Madrid", progreso: 30 });
  });
  it("uses the restricted project DTO at the authenticated HTTP boundary", async () => {
    const { users } = await setup();
    const professional = await users.save({ id: 0, email: Email.of("dto-worker@test.es"), nombre: "Worker", rol: "profesional", profesion: "reformista", activo: true, createdAt: new Date() });
    const project = {
      id: 7, revision: 1, estimateId: 91, nombre: "Obra", descripcion: "", clienteId: 12, direccion: "Madrid", tipo: "Reforma",
      estado: "en_curso", progreso: { value: 30 }, presupuesto: { amount: 48500 }, fechaInicio: new Date(), fechaFinPrevista: new Date(),
      profesionalesAsignados: [{ userId: professional.id, profesion: "reformista" }], hitos: [], createdAt: new Date(),
    } as never;
    const controller = projectController({ users, list: { execute: vi.fn(async () => [project]) } } as never);
    const response = await controller.list({ actorId: professional.id } as never);
    expect(response.status).toBe(200);
    expect((response.body as Array<Record<string, unknown>>)[0]).not.toHaveProperty("presupuesto");
    expect((response.body as Array<Record<string, unknown>>)[0]).not.toHaveProperty("estimateId");
    expect((response.body as Array<Record<string, unknown>>)[0]).not.toHaveProperty("clienteId");
  });
  it("resolves the project-list audience once instead of once per project", async () => {
    const { users } = await setup();
    const admin = await users.save({ id: 0, email: Email.of("project-list-admin@test.es"), nombre: "Admin", rol: "admin", activo: true, createdAt: new Date() });
    const project = {
      id: 7, revision: 1, estimateId: 91, nombre: "Obra", descripcion: "", clienteId: 12, direccion: "Madrid", tipo: "Reforma",
      estado: "en_curso", progreso: { value: 30 }, presupuesto: { amount: 48500 }, fechaInicio: new Date(), fechaFinPrevista: new Date(),
      profesionalesAsignados: [], hitos: [], createdAt: new Date(),
    } as never;
    const findById = vi.spyOn(users, "findById");
    const controller = projectController({ users, list: { execute: vi.fn(async () => [project, { ...project, id: 8 }]) } } as never);
    const response = await controller.list({ actorId: admin.id, query: {} } as never);
    expect(response.status).toBe(200);
    expect(findById).toHaveBeenCalledTimes(1);
  });
  it("never exposes professional assignments in a client project response", async () => {
    const { users } = await setup();
    const client = await users.save({ id: 0, email: Email.of("project-owner@test.es"), nombre: "Owner", rol: "cliente", activo: true, createdAt: new Date() });
    const project = {
      id: 8, revision: 1, estimateId: 92, nombre: "Obra cliente", descripcion: "", clienteId: client.id,
      direccion: "Madrid", tipo: "Reforma", estado: "en_curso", progreso: { value: 30 }, presupuesto: { amount: 48500 },
      fiscalSnapshots: [{ baseAmount: 48500, vatAmount: 10185, totalAmount: 58685, vatBreakdown: [{ rate: 21, baseAmount: 48500, vatAmount: 10185, totalAmount: 58685 }], source: { type: "estimate", id: 92, version: 1 }, capturedAt: new Date() }],
      fechaInicio: new Date(), fechaFinPrevista: new Date(),
      profesionalesAsignados: [{ userId: 41, profesion: "carpintero" }], hitos: [], createdAt: new Date(),
    } as never;
    const controller = projectController({ users, list: { executePage: vi.fn(async () => ({ items: [project], total: 1, page: 1, limit: 20, pages: 1 })) } } as never);
    const response = await controller.list({ actorId: client.id, query: { page: "1", limit: "20" } } as never);
    expect(response.status).toBe(200);
    const item = (response.body as { items: Array<Record<string, unknown>> }).items[0];
    expect(item).not.toHaveProperty("profesionalesAsignados");
    expect(item).toMatchObject({ presupuesto: 48500, clienteId: client.id, financialSummary: { baseAmount: 48500, vatAmount: 10185, totalAmount: 58685 } });
  });
  it("never exposes invoices, contracts or reserved files to an assigned professional", async () => {
    const { users } = await setup();
    const professional = await users.save({ id: 0, email: Email.of("worker@test.es"), nombre: "Worker", rol: "profesional", profesion: "reformista", activo: true, createdAt: new Date() });
    const projects = new InMemoryProjectRepository();
    const project = await projects.save({
      id: 0, estimateId: 1, nombre: "Obra", descripcion: "", clienteId: 2, direccion: "Madrid", tipo: "Reforma",
      estado: "en_curso", progreso: { value: 0 }, presupuesto: { amount: 10000 }, fechaInicio: new Date(),
      fechaFinPrevista: new Date(), profesionalesAsignados: [{ userId: professional.id, profesion: "reformista" }], hitos: [], createdAt: new Date(),
    } as never);
    const base = { projectId: project.id, uploadedBy: 1, nombre: "documento.pdf", tipo: "application/pdf", tamaño: 10, sensitive: false, uploadedAt: new Date() };
    const stored = [
      { ...base, id: 1, storageKey: "public", classification: "publico" },
      { ...base, id: 2, storageKey: "technical", classification: "tecnico" },
      { ...base, id: 3, storageKey: "contract", classification: "contrato", sensitive: true },
      { ...base, id: 4, storageKey: "invoice", classification: "factura", sensitive: true },
      { ...base, id: 5, storageKey: "reserved", classification: "reservado", sensitive: true },
      { ...base, id: 6, storageKey: "legacy-unclassified" },
    ];
    const files = {
      findByProject: vi.fn(async () => stored),
      findById: vi.fn(async (id: number) => stored.find(file => file.id === id) ?? null),
    } as never;
    const listed = await new ListFilesUseCase(users, projects, files).execute({ actorId: professional.id, projectId: project.id });
    expect(listed.map(file => file.id)).toEqual([1, 2]);
    const storage = { get: vi.fn(async () => new Uint8Array([1])) } as never;
    const download = new DownloadFileUseCase(users, projects, files, storage);
    await expect(download.execute({ actorId: professional.id, fileId: 2 })).resolves.toBeDefined();
    for (const fileId of [3, 4, 5, 6]) await expect(download.execute({ actorId: professional.id, fileId })).rejects.toThrow();
    expect(storage.get).toHaveBeenCalledTimes(1);
  });
  it("does not expose private storage keys in file metadata", () => {
    const dto = toFileDTO({ id: 1, projectId: 2, uploadedBy: 3, nombre: "plano.pdf", tipo: "application/pdf", tamaño: 10, storageKey: "private/internal/key", sensitive: false, classification: "tecnico", uploadedAt: new Date("2026-01-01") });
    expect(dto).not.toHaveProperty("storageKey");
  });
});
