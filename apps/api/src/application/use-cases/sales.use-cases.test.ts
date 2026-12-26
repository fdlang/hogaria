import { describe, expect, it } from "vitest";
import { PNG } from "pngjs";
import { Email } from "@reformapro/domain/value-objects";
import { ConflictError, ForbiddenError, NotFoundError } from "@reformapro/domain/errors";
import { InMemoryUserRepository, InMemoryProjectRepository, InMemoryOpportunityRepository, InMemoryEstimateRepository, InMemoryChangeOrderRepository } from "../../infrastructure/database/inMemoryRepositories.js";
import { InMemoryEventEmitter } from "../../infrastructure/events/inMemoryEventEmitter.js";
import { ChangeOrderUseCases, EstimateUseCases, OpportunityUseCases } from "./sales.use-cases.js";
import { AssignProjectProfessionalUseCase, ListProjectsUseCase } from "./project.use-cases.js";
import { PermissionPolicy } from "@reformapro/domain/services";
import { Money, Percentage } from "@reformapro/domain/value-objects";
import { aggregateFiscalSnapshots, createFiscalSnapshot } from "@reformapro/domain";
import { MemoryProjectFinanceStore } from "../../infrastructure/database/postgresProjectFinanceStore.js";

const hasher = { hash: async () => "hash", verify: async (_plain: string, hash: string) => hash === "hash" };
const cryptoPort = { hashDocument: async () => ({ value: "sha256:test" }), generateSignatureToken: async () => "token", verifySignatureToken: async () => true };
const draft = {
  titulo: "Reforma de vivienda", validezDias: 30, condicionesPago: "50% al inicio", garantia: "", notasCliente: "", notasInternas: "Margen reservado",
  partidas: [{ id: "linea-1", categoria: "Obra", descripcion: "Revestimiento", cantidad: 2, unidad: "m²", precioVentaUnitario: 100, costeUnitario: 45, descuento: 0, iva: 21, notaInterna: "Proveedor preferente" }],
};

async function setup() {
  const users = new InMemoryUserRepository(hasher);
  const clientA = await users.save({ id: 0, email: Email.of("a@hogaria.test"), nombre: "Cliente A", rol: "cliente", activo: true, createdAt: new Date() }, "hash");
  const clientB = await users.save({ id: 0, email: Email.of("b@hogaria.test"), nombre: "Cliente B", rol: "cliente", activo: true, createdAt: new Date() }, "hash");
  const opportunities = new InMemoryOpportunityRepository();
  const estimates = new InMemoryEstimateRepository();
  const projects = new InMemoryProjectRepository();
  const finance = new MemoryProjectFinanceStore();
  const estimateUseCases = new EstimateUseCases(users, opportunities, estimates, projects, new InMemoryEventEmitter(), cryptoPort, undefined, undefined, finance);
  const opportunityA = await opportunities.save({ clienteId: clientA.id, nombre: "A", email: null, telefono: null, direccion: "Calle A", tipo: "Reforma", descripcion: "", estado: "en_estudio", fechaVisita: null, notasInternas: "" });
  const opportunityB = await opportunities.save({ clienteId: clientB.id, nombre: "B", email: null, telefono: null, direccion: "Calle B", tipo: "Reforma", descripcion: "", estado: "en_estudio", fechaVisita: null, notasInternas: "" });
  const estimateA = await estimates.save({ oportunidadId: opportunityA.id, clienteId: clientA.id, numero: "HOG-A", titulo: draft.titulo, estado: "enviado", versionActual: 1, borrador: draft });
  const estimateB = await estimates.save({ oportunidadId: opportunityB.id, clienteId: clientB.id, numero: "HOG-B", titulo: draft.titulo, estado: "enviado", versionActual: 1, borrador: draft });
  for (const estimate of [estimateA, estimateB]) await estimates.saveVersion({ estimateId: estimate.id, version: 1, snapshot: { ...draft, notasInternas: "", partidas: draft.partidas.map(({ costeUnitario: _, notaInterna: __, ...line }) => ({ ...line, costeUnitario: null })) }, enviadoAt: new Date(), firmadoAt: null, firma: null });
  return { users, clientA, clientB, opportunityA, opportunityB, estimateA, estimateB, estimates, estimateUseCases, opportunities, projects, finance };
}

function signaturePng(withStroke: boolean) {
  const image = new PNG({ width: 100, height: 40 });
  if (withStroke) image.data[3] = 255;
  return `data:image/png;base64,${PNG.sync.write(image).toString("base64")}`;
}

describe("EstimateUseCases — client privacy and authorization", () => {
  it("rejects a transparent signature image", async () => {
    const { clientA, estimateA, estimateUseCases } = await setup();
    await expect(estimateUseCases.sign(clientA.id, estimateA.id, {
      version: 1, password: "hash", canvasSignature: signaturePng(false), consentimiento: "Acepto",
    }, { ip: "127.0.0.1", userAgent: "vitest" })).rejects.toThrow("trazo visible");
  });

  it("allows a sent change to be rejected but never approved after finalization", async () => {
    const { users, clientA } = await setup();
    const admin = await users.save({ id: 0, nombre: "Admin", email: Email.of("admin@test.es"), rol: "admin", activo: true, createdAt: new Date() }, "hash");
    const projects = new InMemoryProjectRepository();
    const changes = new InMemoryChangeOrderRepository(projects);
    const project = await projects.save({
      id: 0, estimateId: 100, nombre: "Obra", descripcion: "", clienteId: clientA.id, direccion: "Madrid",
      tipo: "Reforma", estado: "finalizado", progreso: Percentage.of(100), presupuesto: Money.of(100),
      fechaInicio: new Date("2026-10-01"), fechaFinPrevista: new Date("2026-10-10"), profesionalesAsignados: [], hitos: [], createdAt: new Date(),
    });
    const order = await changes.save({ projectId: project.id, numero: "OC-100", estado: "enviado", payload: draft, aprobadoAt: null, revision: 1 });
    const service = new ChangeOrderUseCases(users, projects, changes);
    await expect(service.create(admin.id, project.id, draft)).rejects.toThrow("obra está cerrada");
    await expect(service.transition(clientA.id, project.id, order.id, "aprobado", "valid", order.revision)).rejects.toThrow("obra está cerrada");
    await expect(service.transition(clientA.id, project.id, order.id, "rechazado", "valid", order.revision)).resolves.toMatchObject({ estado: "rechazado" });
    await expect(projects.findById(project.id)).resolves.toMatchObject({ estado: "finalizado", progreso: Percentage.of(100) });
  });
  it("duplicates a proposal as an independent admin-only draft", async () => {
    const { users, clientA, estimateA, estimates, estimateUseCases } = await setup();
    const admin = await users.save({ id: 0, email: Email.of("duplicate-admin@hogaria.test"), nombre: "Admin", rol: "admin", activo: true, createdAt: new Date() }, "hash");

    const copy = await estimateUseCases.duplicate(admin.id, estimateA.id, { ip: "test", userAgent: "vitest" });

    expect(copy).toMatchObject({ estado: "borrador", versionActual: 1, oportunidadId: estimateA.oportunidadId, clienteId: estimateA.clienteId });
    expect(copy.id).not.toBe(estimateA.id);
    expect(copy.numero).not.toBe(estimateA.numero);
    expect(copy.borrador.titulo).toBe(`Copia de ${draft.titulo}`);
    expect(copy.borrador.partidas[0]?.id).not.toBe(draft.partidas[0]?.id);
    expect(await estimates.findVersions(copy.id)).toEqual([]);
    await expect(estimateUseCases.duplicate(clientA.id, estimateA.id, { ip: "test", userAgent: "vitest" })).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("persists an empty working draft and prevents stale autosaves", async () => {
    const { users, opportunityA, estimateUseCases } = await setup();
    const admin = await users.save({ id: 0, email: Email.of("autosave-admin@hogaria.test"), nombre: "Admin", rol: "admin", activo: true, createdAt: new Date() }, "hash");
    const shell = await estimateUseCases.createShell(admin.id, opportunityA.id, { ...draft, partidas: [] }, { ip: "test", userAgent: "test" });

    expect(shell.estado).toBe("borrador");
    expect(shell.borrador.partidas).toEqual([]);
    const saved = await estimateUseCases.update(admin.id, shell.id, { ...draft, titulo: "Primera edición" }, shell.updatedAt);
    expect(saved.borrador.titulo).toBe("Primera edición");
    await expect(estimateUseCases.update(admin.id, shell.id, { ...draft, titulo: "Edición obsoleta" }, shell.updatedAt)).rejects.toBeInstanceOf(ConflictError);
  });

  it("lets only administration delete an unpublished draft", async () => {
    const { users, clientA, opportunityA, estimates, estimateUseCases } = await setup();
    const admin = await users.save({ id: 0, email: Email.of("delete-draft@hogaria.test"), nombre: "Admin", rol: "admin", activo: true, createdAt: new Date() }, "hash");
    const pending = await estimates.save({ oportunidadId: opportunityA.id, clienteId: clientA.id, numero: "HOG-DELETE", titulo: draft.titulo, estado: "borrador", versionActual: 1, borrador: draft, motivoRechazo: null, motivoAnulacion: null });

    await expect(estimateUseCases.deleteDraft(clientA.id, pending.id, pending.updatedAt, { ip: "test", userAgent: "vitest" })).rejects.toBeInstanceOf(ForbiddenError);
    await estimateUseCases.deleteDraft(admin.id, pending.id, pending.updatedAt, { ip: "test", userAgent: "vitest" });

    expect(await estimates.findById(pending.id)).toBeNull();
    await expect(estimateUseCases.deleteDraft(admin.id, pending.id, pending.updatedAt, { ip: "test", userAgent: "vitest" })).rejects.toBeInstanceOf(NotFoundError);
  });

  it("annuls a published proposal without deleting its immutable version", async () => {
    const { users, clientA, estimateA, estimates, estimateUseCases } = await setup();
    const admin = await users.save({ id: 0, email: Email.of("cancel-estimate@hogaria.test"), nombre: "Admin", rol: "admin", activo: true, createdAt: new Date() }, "hash");
    await expect(estimateUseCases.cancel(clientA.id, estimateA.id, "Cambio administrativo justificado", estimateA.updatedAt, { ip: "test", userAgent: "vitest" })).rejects.toBeInstanceOf(ForbiddenError);

    const cancelled = await estimateUseCases.cancel(admin.id, estimateA.id, "El alcance comercial ha quedado sin efecto", estimateA.updatedAt, { ip: "test", userAgent: "vitest" });

    expect(cancelled).toMatchObject({ estado: "anulado", motivoAnulacion: "El alcance comercial ha quedado sin efecto" });
    expect(await estimates.findVersions(estimateA.id)).toHaveLength(1);
    expect((await estimateUseCases.publicGet(clientA.id, estimateA.id)).motivoAnulacion).toContain("alcance comercial");
    await expect(estimateUseCases.createRevision(admin.id, estimateA.id)).rejects.toBeInstanceOf(ConflictError);
  });

  it("lets an administrator preview a draft without exposing internal fields to the client", async () => {
    const { users, clientA, opportunityA, estimates, estimateUseCases } = await setup();
    const admin = await users.save({ id: 0, email: Email.of("preview-admin@hogaria.test"), nombre: "Admin", rol: "admin", activo: true, createdAt: new Date() }, "hash");
    const pending = await estimates.save({ oportunidadId: opportunityA.id, clienteId: clientA.id, numero: "HOG-DRAFT", titulo: draft.titulo, estado: "borrador", versionActual: 1, borrador: { ...draft, partidas: [{ ...draft.partidas[0], pendingConfirmation: true }] } });

    const preview = await estimateUseCases.publicGet(admin.id, pending.id);

    expect(preview.clienteNombre).toBe("Cliente A");
    expect(preview.propuesta?.titulo).toBe(draft.titulo);
    expect(preview.propuesta?.totalConIva).toBe(242);
    expect(preview.propuesta?.partidas[0]?.pendingConfirmation).toBe(true);
    expect(JSON.stringify(preview)).not.toContain("costeUnitario");
    expect(JSON.stringify(preview)).not.toContain("notaInterna");
    expect(JSON.stringify(preview)).not.toContain("Margen reservado");
    await expect(estimateUseCases.publicGet(clientA.id, pending.id)).rejects.toBeInstanceOf(NotFoundError);
  });

  it("hides the complete proposal while a new revision remains internal", async () => {
    const {clientA,clientB,estimateA,estimates,estimateUseCases} = await setup();
    await estimates.update(estimateA.id,{estado:"en_revision",versionActual:2,titulo:"Secret draft",borrador:{...draft,titulo:"Secret draft"}});

    expect((await estimateUseCases.publicList(clientA.id)).some(item => item.id===estimateA.id)).toBe(false);
    await expect(estimateUseCases.publicGet(clientA.id,estimateA.id)).rejects.toBeInstanceOf(NotFoundError);
    await expect(estimateUseCases.history(clientA.id,estimateA.id)).rejects.toBeInstanceOf(NotFoundError);
    await expect(estimateUseCases.history(clientB.id,estimateA.id)).rejects.toThrow();
  });
  it("requires the owning client's decision and applies changes only once", async () => {
    const {users,clientA,clientB} = await setup();
    const admin = await users.save({id:0,nombre:"Admin",email:Email.of("admin@test.es"),rol:"admin",activo:true,createdAt:new Date()},"hash");
    const projects = new InMemoryProjectRepository();
    const initialSnapshot = createFiscalSnapshot([{ cantidad: 1, precioVentaUnitario: 100, descuento: 0, iva: 21 }], { type: "estimate", id: 1, version: 1 }, new Date("2026-09-20T09:00:00.000Z"));
    const project = await projects.save({id:0,estimateId:1,clienteId:clientA.id,nombre:"Obra",descripcion:"",direccion:"Madrid",tipo:"Reforma",estado:"planificacion",progreso:Percentage.zero(),presupuesto:Money.of(100),fiscalSnapshots:[initialSnapshot],fechaInicio:new Date(),fechaFinPrevista:new Date(),profesionalesAsignados:[],hitos:[],createdAt:new Date()});
    const repository = new InMemoryChangeOrderRepository(projects);
    const finance = new MemoryProjectFinanceStore();
    const service = new ChangeOrderUseCases(users,projects,repository,undefined,undefined,finance);
    const change = await service.create(admin.id,project.id,draft);
    const sent = await service.transition(admin.id,project.id,change.id,"enviado",undefined,change.revision);
    await expect(service.edit(admin.id,project.id,change.id,draft,change.revision)).rejects.toThrow();
    await expect(service.transition(clientB.id,project.id,change.id,"aprobado","valid",sent.revision)).rejects.toThrow();
    await expect(service.transition(admin.id,project.id,change.id,"aprobado","valid",sent.revision)).rejects.toThrow();
    await expect(service.transition(clientA.id,project.id,change.id,"aprobado",undefined,sent.revision)).rejects.toThrow();
    const result = await service.transition(clientA.id,project.id,change.id,"aprobado","valid",sent.revision);
    expect(JSON.stringify(result)).not.toContain("costeUnitario");
    const updatedProject = await projects.findById(project.id);
    expect(updatedProject?.presupuesto.amount).toBe(300);
    expect(updatedProject?.fiscalSnapshots).toHaveLength(2);
    expect(updatedProject?.hitos).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: "contractual", nombre: draft.partidas[0]?.descripcion, completado: false }),
    ]));
    expect(aggregateFiscalSnapshots(updatedProject?.fiscalSnapshots ?? [])).toMatchObject({ baseAmount: 300, vatAmount: 63, totalAmount: 363 });
    await expect(finance.listObligations({ page: 1, limit: 10, search: "", projectId: project.id, direction: "receivable", status: "posted" })).resolves.toMatchObject({
      total: 1,
      items: [{ sourceType: "change_order", sourceId: String(change.id), baseCents: 20_000, taxCents: 4_200, grossCents: 24_200 }],
    });
    await expect(service.transition(clientA.id,project.id,change.id,"aprobado","valid",result.revision)).rejects.toThrow();
  });
  it("approves a full scope deduction without rewriting or completing the original line", async () => {
    const { users, clientA } = await setup();
    const admin = await users.save({ id: 0, nombre: "Admin", email: Email.of("deduction-admin@test.es"), rol: "admin", activo: true, createdAt: new Date() }, "hash");
    const projects = new InMemoryProjectRepository();
    const originalSnapshot = createFiscalSnapshot(draft.partidas, { type: "estimate", id: 1, version: 1 }, new Date());
    const milestone = { id: "estimate:1:1:linea-1", nombre: "Revestimiento", completado: false, fecha: new Date(), kind: "contractual" as const, source: { type: "estimate" as const, id: 1, version: 1, lineId: "linea-1" }, weightCents: 20_000, vatRate: 21 };
    const project = await projects.save({ id: 0, estimateId: 1, clienteId: clientA.id, nombre: "Obra", descripcion: "", direccion: "Madrid", tipo: "Reforma", estado: "planificacion", progreso: Percentage.zero(), presupuesto: Money.of(200), fiscalSnapshots: [originalSnapshot], fechaInicio: new Date(), fechaFinPrevista: new Date(), profesionalesAsignados: [], hitos: [milestone], createdAt: new Date() });
    const repository = new InMemoryChangeOrderRepository(projects);
    const finance = new MemoryProjectFinanceStore();
    const service = new ChangeOrderUseCases(users, projects, repository, undefined, undefined, finance);
    const deduction = { ...draft, titulo: "Retirada de revestimiento", condicionesPago: "Retirada solicitada por el cliente", scopeAdjustment: { type: "deduction" as const, targetMilestoneId: milestone.id }, partidas: [{ ...draft.partidas[0]!, id: "deduction-line", costeUnitario: null }] };
    const change = await service.create(admin.id, project.id, deduction);
    const sent = await service.transition(admin.id, project.id, change.id, "enviado", undefined, change.revision);
    await service.transition(clientA.id, project.id, change.id, "aprobado", "valid", sent.revision);

    const updated = await projects.findById(project.id);
    expect(updated?.presupuesto.amount).toBe(0);
    expect(updated?.hitos[0]).toMatchObject({ completado: false, excludedByChangeOrderId: change.id });
    expect(aggregateFiscalSnapshots(updated?.fiscalSnapshots ?? [])).toMatchObject({ baseAmount: 0, vatAmount: 0, totalAmount: 0 });
    await expect(finance.listObligations({ page: 1, limit: 10, search: "", projectId: project.id, direction: "payable", status: "posted" })).resolves.toMatchObject({
      total: 1,
      items: [{ sourceType: "change_order", sourceId: String(change.id), baseCents: 20_000, grossCents: 24_200 }],
    });
  });
  it("rejects a stale concurrent edit of a change-order draft", async () => {
    const {users,clientA} = await setup();
    const admin = await users.save({id:0,nombre:"Admin",email:Email.of("admin-lock@test.es"),rol:"admin",activo:true,createdAt:new Date()},"hash");
    const projects = new InMemoryProjectRepository();
    const project = await projects.save({id:0,estimateId:1,clienteId:clientA.id,nombre:"Obra",descripcion:"",direccion:"Madrid",tipo:"Reforma",estado:"planificacion",progreso:Percentage.zero(),presupuesto:Money.of(100),fechaInicio:new Date(),fechaFinPrevista:new Date(),profesionalesAsignados:[],hitos:[],createdAt:new Date()});
    const repository = new InMemoryChangeOrderRepository(projects);
    const service = new ChangeOrderUseCases(users,projects,repository);
    const change = await service.create(admin.id,project.id,draft);
    await service.edit(admin.id,project.id,change.id,{...draft,titulo:"Primera edición"},change.revision);
    await expect(service.edit(admin.id,project.id,change.id,{...draft,titulo:"Edición obsoleta"},change.revision)).rejects.toThrow("cambiado");
  });
  it("only returns the authenticated client's proposals", async () => {
    const { clientA, estimateA, estimateB, estimateUseCases } = await setup();
    const results = await estimateUseCases.publicList(clientA.id);
    expect(results).toHaveLength(1);
    expect(results[0]?.id).toBe(estimateA.id);
    expect(results[0]?.clienteNombre).toBe("Cliente A");
    expect(results[0]?.id).not.toBe(estimateB.id);
  });

  it("never exposes proposals to a professional account", async () => {
    const { users, estimateA, estimateUseCases } = await setup();
    const professional = await users.save({ id: 0, email: Email.of("estimate-worker@hogaria.test"), nombre: "Profesional", rol: "profesional", profesion: "reformista", activo: true, createdAt: new Date() }, "hash");

    await expect(estimateUseCases.publicList(professional.id)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(estimateUseCases.publicGet(professional.id, estimateA.id)).rejects.toBeInstanceOf(NotFoundError);
    await expect(estimateUseCases.history(professional.id, estimateA.id)).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("shows a converted project to its client and only to assigned professionals", async () => {
    const { users, clientA, clientB, estimateA, estimates, estimateUseCases, projects, finance } = await setup();
    const admin = await users.save({ id: 0, email: Email.of("project-admin@hogaria.test"), nombre: "Admin", rol: "admin", activo: true, createdAt: new Date() }, "hash");
    const assigned = await users.save({ id: 0, email: Email.of("assigned@hogaria.test"), nombre: "Asignado", rol: "profesional", profesion: "reformista", activo: true, createdAt: new Date() }, "hash");
    const unassigned = await users.save({ id: 0, email: Email.of("unassigned@hogaria.test"), nombre: "No asignado", rol: "profesional", profesion: "pintor", activo: true, createdAt: new Date() }, "hash");
    const signedAt = new Date("2026-09-20T10:00:00.000Z");
    await estimates.signVersion(estimateA.id, 1, { token: "valid", fechaFirma: signedAt.toISOString(), hash: "sha256:test" }, signedAt);
    await estimates.update(estimateA.id, { estado: "firmado" });

    const project = await estimateUseCases.accept(admin.id, estimateA.id, { ip: "test", userAgent: "test" });
    await new AssignProjectProfessionalUseCase(users, projects).execute({ actorId: admin.id, projectId: project.id, userId: assigned.id });
    const assignedProject = await projects.findById(project.id);
    await projects.save({ ...assignedProject!, id: 0, estimateId: 999, nombre: "Obra archivada", archivedAt: new Date(), archiveReason: "Cierre" });
    const list = new ListProjectsUseCase(users, projects);

    expect((await list.execute({ actorId: clientA.id })).map(item => item.id)).toEqual([project.id]);
    expect(await list.execute({ actorId: clientB.id })).toEqual([]);
    expect((await list.execute({ actorId: assigned.id })).map(item => item.id)).toEqual([project.id]);
    expect(await list.execute({ actorId: unassigned.id })).toEqual([]);
    const page = { page: 1, limit: 20, search: "", status: "all" as const };
    expect((await list.executePage({ actorId: clientA.id, ...page })).items.map(item => item.id)).toEqual([project.id]);
    expect((await list.executePage({ actorId: clientB.id, ...page })).items).toEqual([]);
    expect((await list.executePage({ actorId: assigned.id, ...page })).items.map(item => item.id)).toEqual([project.id]);
    expect((await list.executePage({ actorId: unassigned.id, ...page })).items).toEqual([]);
    expect((await estimates.findById(estimateA.id))?.estado).toBe("aceptado");
    await expect(finance.listObligations({ page: 1, limit: 10, search: "", projectId: project.id, direction: "receivable", status: "posted" })).resolves.toMatchObject({
      total: 1,
      items: [{ sourceType: "estimate", sourceId: `${estimateA.id}:1`, baseCents: 20_000, taxCents: 4_200, grossCents: 24_200 }],
    });
  });

  it("hides another client's proposal behind a not-found response", async () => {
    const { clientA, estimateB, estimateUseCases } = await setup();
    await expect(estimateUseCases.get(clientA.id, estimateB.id)).rejects.toBeInstanceOf(NotFoundError);
  });

  it("rejects a published signature whose server seal cannot be verified", async () => {
    const { users, clientA, estimateA, estimates, opportunities } = await setup();
    const signedAt = new Date("2026-09-20T10:00:00.000Z");
    await estimates.signVersion(estimateA.id, 1, { token: "tampered", fechaFirma: signedAt.toISOString(), hash: "sha256:test" }, signedAt);
    const invalidCrypto = { ...cryptoPort, verifySignatureToken: async () => false };
    const service = new EstimateUseCases(users, opportunities, estimates, new InMemoryProjectRepository(), new InMemoryEventEmitter(), invalidCrypto);
    await expect(service.publicGet(clientA.id, estimateA.id)).rejects.toThrow("integridad");
    await expect(service.publicList(clientA.id)).resolves.toEqual(expect.arrayContaining([
      expect.objectContaining({ id: estimateA.id, integrityUnavailable: true, propuesta: null }),
    ]));
    await expect(service.publicList(clientA.id)).resolves.toEqual(expect.arrayContaining([
      expect.objectContaining({ id: estimateA.id, integrityUnavailable: true, propuesta: null }),
    ]));
  });

  it("recomputes the signed snapshot hash before returning a signed proposal", async () => {
    const { users, clientA, estimateA, estimates, opportunities } = await setup();
    const signedAt = new Date("2026-09-20T10:00:00.000Z");
    await estimates.signVersion(estimateA.id, 1, { token: "valid", fechaFirma: signedAt.toISOString(), hash: "sha256:original" }, signedAt);
    const integrityCrypto = {
      ...cryptoPort,
      hashDocument: async () => ({ value: "sha256:tampered" }),
      verifySignatureToken: async () => true,
    };
    const service = new EstimateUseCases(users, opportunities, estimates, new InMemoryProjectRepository(), new InMemoryEventEmitter(), integrityCrypto);

    await expect(service.publicGet(clientA.id, estimateA.id)).rejects.toThrow("integridad");
  });

  it("verifies signature integrity again before converting a proposal into a project", async () => {
    const { users, estimateA, estimates, opportunities } = await setup();
    const admin = await users.save({ id: 0, email: Email.of("convert@hogaria.test"), nombre: "Admin", rol: "admin", activo: true, createdAt: new Date() }, "hash");
    const signedAt = new Date("2026-09-20T10:00:00.000Z");
    await estimates.signVersion(estimateA.id, 1, { token: "valid", fechaFirma: signedAt.toISOString(), hash: "sha256:original" }, signedAt);
    await estimates.update(estimateA.id, { estado: "firmado" });
    const service = new EstimateUseCases(users, opportunities, estimates, new InMemoryProjectRepository(), new InMemoryEventEmitter(), { ...cryptoPort, hashDocument: async () => ({ value: "sha256:tampered" }) });

    await expect(service.accept(admin.id, estimateA.id, { ip: "test", userAgent: "test" })).rejects.toThrow("integridad");
  });

  it.each(["descartada", "ganada"] as const)("does not convert a signed proposal after its opportunity is %s", async (estado) => {
    const { users, estimateA, opportunityA, estimates, opportunities } = await setup();
    const admin = await users.save({ id: 0, email: Email.of("discarded-conversion@hogaria.test"), nombre: "Admin", rol: "admin", activo: true, createdAt: new Date() }, "hash");
    const signedAt = new Date("2026-09-20T10:00:00.000Z");
    await estimates.signVersion(estimateA.id, 1, { token: "valid", fechaFirma: signedAt.toISOString(), hash: "sha256:test" }, signedAt);
    await estimates.update(estimateA.id, { estado: "firmado" });
    await opportunities.update(opportunityA.id, { estado });
    const service = new EstimateUseCases(users, opportunities, estimates, new InMemoryProjectRepository(), new InMemoryEventEmitter(), cryptoPort);

    await expect(service.accept(admin.id, estimateA.id, { ip: "test", userAgent: "test" })).rejects.toThrow("abierta");
  });

  it("converts a legacy signed proposal whose active opportunity predates automatic study state", async () => {
    const { users, estimateA, opportunityA, estimates, opportunities } = await setup();
    const admin = await users.save({ id: 0, email: Email.of("legacy-conversion@hogaria.test"), nombre: "Admin", rol: "admin", activo: true, createdAt: new Date() }, "hash");
    const signedAt = new Date("2026-09-20T10:00:00.000Z");
    await estimates.signVersion(estimateA.id, 1, { token: "valid", fechaFirma: signedAt.toISOString(), hash: "sha256:test" }, signedAt);
    await estimates.update(estimateA.id, { estado: "firmado" });
    await opportunities.update(opportunityA.id, { estado: "contactada" });
    const service = new EstimateUseCases(users, opportunities, estimates, new InMemoryProjectRepository(), new InMemoryEventEmitter(), cryptoPort);

    const project = await service.accept(admin.id, estimateA.id, { ip: "test", userAgent: "test" });

    expect(project.estimateId).toBe(estimateA.id);
    expect(project.presupuesto.amount).toBe(200);
    expect(project.fiscalSnapshots).toHaveLength(1);
    expect(project.fiscalSnapshots?.[0]).toMatchObject({
      baseAmount: 200,
      vatAmount: 42,
      totalAmount: 242,
      source: { type: "estimate", id: estimateA.id, version: 1 },
    });
    expect(project.hitos).toEqual([
      expect.objectContaining({ kind: "contractual", nombre: draft.partidas[0]?.descripcion, weightCents: 20_000 }),
    ]);
    expect((await opportunities.findById(opportunityA.id))?.estado).toBe("ganada");
  });

  it.each(["borrador", "en_revision"] as const)("never lists an internal draft (%s) in the client portal", async (estado) => {
    const { clientA, estimates, estimateUseCases } = await setup();
    const internalDraft = await estimates.save({ oportunidadId: 1, clienteId: clientA.id, numero: "HOG-DRAFT", titulo: "Borrador interno", estado, versionActual: 1, borrador: draft, motivoRechazo: null });

    const results = await estimateUseCases.publicList(clientA.id);

    expect(results.map(item => item.numero)).not.toContain("HOG-DRAFT");
    expect(results.map(item => item.titulo)).not.toContain("Borrador interno");
    await expect(estimateUseCases.publicGet(clientA.id, internalDraft.id)).rejects.toBeInstanceOf(NotFoundError);
  });

  it("never exposes internal draft costs or notes in the public proposal", async () => {
    const { clientA, estimateUseCases } = await setup();
    const [proposal] = await estimateUseCases.publicList(clientA.id);
    expect(proposal).not.toHaveProperty("borrador");
    expect(proposal?.propuesta).not.toHaveProperty("notasInternas");
    expect(proposal?.propuesta?.partidas[0]).not.toHaveProperty("costeUnitario");
    expect(proposal?.propuesta?.partidas[0]).not.toHaveProperty("notaInterna");
  });

  it("prevents one client from reading or signing another client's proposal", async () => {
    const { clientA, estimateB, estimateUseCases } = await setup();
    await expect(estimateUseCases.get(clientA.id, estimateB.id)).rejects.toBeInstanceOf(NotFoundError);
    await expect(estimateUseCases.sign(clientA.id, estimateB.id, { password: "any", canvasSignature: "data:image/png;base64,x", consentimiento: "Acepto" }, { ip: "127.0.0.1", userAgent: "vitest" })).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("persists a change request while returning only the public proposal shape", async () => {
    const { clientA, estimateA, estimateUseCases } = await setup();
    await estimateUseCases.reject(clientA.id, estimateA.id, "Necesito revisar la distribución del baño", { ip: "127.0.0.1", userAgent: "vitest" });
    const proposal = await estimateUseCases.publicGet(clientA.id, estimateA.id);
    expect(proposal.estado).toBe("rechazado");
    expect(proposal.motivoRechazo).toContain("distribución");
    expect(JSON.stringify(proposal)).not.toContain("Margen reservado");
    expect(JSON.stringify(proposal)).not.toContain("Proveedor preferente");
  });

  it("does not permit a client to sign an expired proposal", async () => {
    const { clientA, estimateA, estimates, estimateUseCases } = await setup();
    // The repository setup has a current version; replace it with a one-day validity proposal sent two days ago.
    await estimates.saveVersion({ estimateId: estimateA.id, version: 2, snapshot: { ...draft, validezDias: 1 }, enviadoAt: new Date(Date.now() - 2 * 86_400_000), firmadoAt: null, firma: null });
    await estimates.update(estimateA.id, { versionActual: 2 });
    await expect(estimateUseCases.sign(clientA.id, estimateA.id, { version: 2, password: "hash", canvasSignature: signaturePng(true), consentimiento: "Acepto" }, { ip: "127.0.0.1", userAgent: "vitest" })).rejects.toThrow("validez");
    expect((await estimateUseCases.publicGet(clientA.id, estimateA.id)).estado).toBe("caducado");
  });

  it("rate limits repeated identity checks when signing", async () => {
    const { users, clientA, estimateA, estimates, opportunities, projects } = await setup();
    const gate = { check: async () => false };
    const service = new EstimateUseCases(users, opportunities, estimates, projects, new InMemoryEventEmitter(), cryptoPort, undefined, gate);

    await expect(service.sign(clientA.id, estimateA.id, {
      version: 1,
      password: "hash",
      canvasSignature: signaturePng(true),
      consentimiento: "Acepto",
    }, { ip: "127.0.0.1", userAgent: "vitest" })).rejects.toThrow("Demasiados intentos");
  });

  it.each(["descartada", "ganada"] as const)("does not permit signing after the opportunity is %s", async (estado) => {
    const { clientA, estimateA, opportunityA, opportunities, estimateUseCases } = await setup();
    await opportunities.update(opportunityA.id, { estado });

    await expect(estimateUseCases.sign(clientA.id, estimateA.id, {
      version: 1,
      password: "hash",
      canvasSignature: signaturePng(true),
      consentimiento: "Acepto",
    }, { ip: "127.0.0.1", userAgent: "vitest" })).rejects.toThrow("abierta");
  });

  it("allows a client to read only their own project", async () => {
    const { clientA, clientB } = await setup();
    const project = { id: 1, estimateId: 1, nombre: "Obra", descripcion: "", clienteId: clientA.id, direccion: "Calle A", tipo: "Reforma", estado: "planificacion" as const, progreso: { value: 0 }, presupuesto: { amount: 0 }, fechaInicio: new Date(), fechaFinPrevista: new Date(), profesionalesAsignados: [], hitos: [], createdAt: new Date() };
    expect(PermissionPolicy.can(clientA, "project.read", { project: project as never })).toBe(true);
    expect(PermissionPolicy.can(clientB, "project.read", { project: project as never })).toBe(false);
  });

  it("only exposes sent change orders without internal pricing to the project client", async () => {
    const { users, clientA, clientB } = await setup();
    const projects = new InMemoryProjectRepository();
    const changes = new InMemoryChangeOrderRepository();
    const project = await projects.save({
      id: 0, estimateId: 100, nombre: "Obra A", descripcion: "", clienteId: clientA.id,
      direccion: "Calle A", tipo: "Reforma", estado: "planificacion", progreso: Percentage.zero(),
      presupuesto: Money.of(0), fechaInicio: new Date(), fechaFinPrevista: new Date(),
      profesionalesAsignados: [], hitos: [], createdAt: new Date(),
    });
    await changes.save({ projectId: project.id, numero: "OC-001", estado: "borrador", payload: draft, aprobadoAt: null, revision: 0 });
    await changes.save({ projectId: project.id, numero: "OC-002", estado: "enviado", payload: draft, aprobadoAt: null, revision: 0 });
    const useCases = new ChangeOrderUseCases(users, projects, changes);

    const ownOrders = await useCases.list(clientA.id, project.id);
    expect(ownOrders).toHaveLength(1);
    expect(ownOrders[0]).toMatchObject({ numero: "OC-002", estado: "enviado" });
    expect(JSON.stringify(ownOrders)).not.toContain("Margen reservado");
    expect(JSON.stringify(ownOrders)).not.toContain("Proveedor preferente");
    expect(JSON.stringify(ownOrders)).not.toContain("costeUnitario");
    await expect(useCases.list(clientB.id, project.id)).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe("OpportunityUseCases — governed pipeline", () => {
  it.each(["ganada", "descartada"] as const)("does not create an opportunity directly as %s", async (estado) => {
    const users = new InMemoryUserRepository(hasher);
    const admin = await users.save({ id: 0, email: Email.of(`create-${estado}@hogaria.test`), nombre: "Admin", rol: "admin", activo: true, createdAt: new Date() }, "hash");
    const service = new OpportunityUseCases(users, new InMemoryOpportunityRepository(), new InMemoryEventEmitter());
    await expect(service.create(admin.id, { clienteId: null, nombre: "Obra", direccion: "Madrid", tipo: "Integral", estado }, { ip: "test", userAgent: "test" })).rejects.toThrow();
  });

  it("rejects an invalid visit date when creating an opportunity", async () => {
    const users = new InMemoryUserRepository(hasher);
    const admin = await users.save({ id: 0, email: Email.of("invalid-date@hogaria.test"), nombre: "Admin", rol: "admin", activo: true, createdAt: new Date() }, "hash");
    const service = new OpportunityUseCases(users, new InMemoryOpportunityRepository(), new InMemoryEventEmitter());
    await expect(service.create(admin.id, { clienteId: null, nombre: "Obra", direccion: "Madrid", tipo: "Integral", fechaVisita: new Date("invalid") }, { ip: "test", userAgent: "test" })).rejects.toThrow("Fecha");
  });
  it("applies the same contact validation when updating an opportunity", async () => {
    const users = new InMemoryUserRepository(hasher);
    const admin = await users.save({ id: 0, email: Email.of("contact-update@hogaria.test"), nombre: "Admin", rol: "admin", activo: true, createdAt: new Date() }, "hash");
    const opportunities = new InMemoryOpportunityRepository();
    const service = new OpportunityUseCases(users, opportunities, new InMemoryEventEmitter());
    const opportunity = await service.create(admin.id, { clienteId: null, nombre: "Obra", direccion: "Madrid", tipo: "Integral" }, { ip: "test", userAgent: "test" });

    await expect(service.update(admin.id, opportunity.id, { email: "invalid" }, opportunity.updatedAt)).rejects.toThrow();
    await expect(service.update(admin.id, opportunity.id, { telefono: "123" }, opportunity.updatedAt)).rejects.toThrow("Teléfono");
    await service.update(admin.id, opportunity.id, { email: "  cliente@hogaria.test ", telefono: " +34 614 786 341 " }, opportunity.updatedAt);
    expect(await opportunities.findById(opportunity.id)).toMatchObject({ email: "cliente@hogaria.test", telefono: "+34 614 786 341" });
  });
  it("accepts only forward commercial transitions and keeps terminal states closed", async () => {
    const users = new InMemoryUserRepository(hasher);
    const admin = await users.save({ id: 0, email: Email.of("pipeline@hogaria.test"), nombre: "Admin", rol: "admin", activo: true, createdAt: new Date() }, "hash");
    const opportunities = new InMemoryOpportunityRepository();
    const service = new OpportunityUseCases(users, opportunities, new InMemoryEventEmitter());
    const opportunity = await service.create(admin.id, { clienteId: null, nombre: "Reforma", email: null, telefono: null, direccion: "Madrid", tipo: "Integral", descripcion: "", estado: "nueva", fechaVisita: null, notasInternas: "" }, { ip: "test", userAgent: "test" });

    await expect(service.update(admin.id, opportunity.id, { estado: "ganada" }, opportunity.updatedAt)).rejects.toThrow("Transición");
    const contacted = await service.update(admin.id, opportunity.id, { estado: "contactada" }, opportunity.updatedAt);
    const inStudy = await service.update(admin.id, opportunity.id, { estado: "en_estudio" }, contacted.updatedAt);
    await expect(service.update(admin.id, opportunity.id, { estado: "ganada" }, inStudy.updatedAt)).rejects.toThrow("conversión");
  });

  it("rejects a stale edit instead of overwriting a concurrent change", async () => {
    const users = new InMemoryUserRepository(hasher);
    const admin = await users.save({ id: 0, email: Email.of("concurrency@hogaria.test"), nombre: "Admin", rol: "admin", activo: true, createdAt: new Date() }, "hash");
    const opportunities = new InMemoryOpportunityRepository();
    const service = new OpportunityUseCases(users, opportunities, new InMemoryEventEmitter());
    const original = await service.create(admin.id, { clienteId: null, nombre: "Obra", direccion: "Madrid", tipo: "Integral" }, { ip: "test", userAgent: "test" });

    await opportunities.update(original.id, { nombre: "Edición concurrente" }, original.updatedAt);

    await expect(service.update(admin.id, original.id, { direccion: "Barcelona" }, original.updatedAt)).rejects.toBeInstanceOf(ConflictError);
    expect(await opportunities.findById(original.id)).toMatchObject({ nombre: "Edición concurrente", direccion: "Madrid" });
  });

  it("paginates and filters opportunities on the server", async () => {
    const users = new InMemoryUserRepository(hasher);
    const admin = await users.save({ id: 0, email: Email.of("pagination@hogaria.test"), nombre: "Admin", rol: "admin", activo: true, createdAt: new Date() }, "hash");
    const opportunities = new InMemoryOpportunityRepository();
    const service = new OpportunityUseCases(users, opportunities, new InMemoryEventEmitter());
    for (let index = 0; index < 25; index += 1) {
      await opportunities.save({ clienteId: null, nombre: `Obra ${index}`, email: null, telefono: null, direccion: index % 2 ? "Madrid" : "Toledo", tipo: "Integral", descripcion: "", estado: index < 15 ? "nueva" : "contactada", fechaVisita: null, notasInternas: "" });
    }

    const result = await service.listPage(admin.id, { page: 2, limit: 5, search: "madrid", status: "nueva" });

    expect(result).toMatchObject({ total: 7, page: 2, limit: 5, pages: 2 });
    expect(result.items).toHaveLength(2);
    expect(result.items.every(item => item.estado === "nueva" && item.direccion === "Madrid")).toBe(true);
  });

  it("does not create proposals for a terminal opportunity", async () => {
    const users = new InMemoryUserRepository(hasher);
    const admin = await users.save({ id: 0, email: Email.of("terminal-admin@hogaria.test"), nombre: "Admin", rol: "admin", activo: true, createdAt: new Date() }, "hash");
    const client = await users.save({ id: 0, email: Email.of("terminal-client@hogaria.test"), nombre: "Cliente", rol: "cliente", activo: true, createdAt: new Date() }, "hash");
    const opportunities = new InMemoryOpportunityRepository();
    const opportunity = await opportunities.save({ clienteId: client.id, nombre: "Cerrada", email: null, telefono: null, direccion: "Madrid", tipo: "Integral", descripcion: "", estado: "descartada", fechaVisita: null, notasInternas: "" });
    const service = new EstimateUseCases(users, opportunities, new InMemoryEstimateRepository(), new InMemoryProjectRepository(), new InMemoryEventEmitter(), cryptoPort);
    await expect(service.create(admin.id, opportunity.id, draft, { ip: "test", userAgent: "test" })).rejects.toThrow("cerrada");
  });

  it("moves a new opportunity into study atomically when its proposal is created", async () => {
    const users = new InMemoryUserRepository(hasher);
    const admin = await users.save({ id: 0, email: Email.of("study-admin@hogaria.test"), nombre: "Admin", rol: "admin", activo: true, createdAt: new Date() }, "hash");
    const client = await users.save({ id: 0, email: Email.of("study-client@hogaria.test"), nombre: "Cliente", rol: "cliente", activo: true, createdAt: new Date() }, "hash");
    const opportunities = new InMemoryOpportunityRepository();
    const opportunity = await opportunities.save({ clienteId: client.id, nombre: "Nueva", email: null, telefono: null, direccion: "Madrid", tipo: "Integral", descripcion: "", estado: "nueva", fechaVisita: null, notasInternas: "" });
    const service = new EstimateUseCases(users, opportunities, new InMemoryEstimateRepository(), new InMemoryProjectRepository(), new InMemoryEventEmitter(), cryptoPort);

    const estimate = await service.create(admin.id, opportunity.id, draft, { ip: "test", userAgent: "test" });

    expect((await opportunities.findById(opportunity.id))?.estado).toBe("en_estudio");
    expect(estimate.numero).toMatch(/^HOG-\d{4}-[0-9A-Z]{13}$/);
    expect(estimate.numero).toHaveLength(22);
  });
});
