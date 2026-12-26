import { describe, expect, it } from "vitest";
import { Email, Money, Percentage } from "@reformapro/domain/value-objects";
import { ForbiddenError, NotFoundError, ValidationError } from "@reformapro/domain/errors";
import { InMemoryChangeOrderRepository, InMemoryEstimateRepository, InMemoryProjectRepository, InMemoryUserRepository } from "../../infrastructure/database/inMemoryRepositories.js";
import { InMemoryEventEmitter } from "../../infrastructure/events/inMemoryEventEmitter.js";
import { MemoryProfessionalProfileStore } from "../../infrastructure/database/professionalProfileStore.js";
import { ProfessionalProfileUseCases } from "./professional-profile.use-cases.js";
import { toProjectDTO } from "../../interfaces/http/projectController.js";
import { ArchiveProjectUseCase, AssignProjectProfessionalUseCase, GetProjectUseCase, ListProjectsUseCase, SynchronizeProjectMilestonesUseCase, UnassignProjectProfessionalUseCase, UpdateProjectUseCase } from "./project.use-cases.js";

const hasher = { hash: async () => "hash", verify: async () => true };

describe("project professional assignments", () => {
  it("assigns a profile without login and keeps it private to the admin", async () => {
    const users = new InMemoryUserRepository(hasher);
    const projects = new InMemoryProjectRepository();
    const admin = await users.save({ id: 0, email: Email.of("admin@hogaria.test"), nombre: "Admin", rol: "admin", activo: true, createdAt: new Date() });
    const client = await users.save({ id: 0, email: Email.of("owner@hogaria.test"), nombre: "Cliente", rol: "cliente", activo: true, createdAt: new Date() });
    const project = await projects.save({ id: 0, estimateId: 1, nombre: "Obra", descripcion: "", clienteId: client.id, direccion: "Calle", tipo: "Reforma", estado: "planificacion", progreso: Percentage.zero(), presupuesto: Money.of(0), fechaInicio: new Date(), fechaFinPrevista: new Date(), profesionalesAsignados: [], hitos: [], createdAt: new Date() });
    const service = new ProfessionalProfileUseCases(users, projects, new MemoryProfessionalProfileStore());
    await expect(service.create(client.id, { nombre: "Luis", profesion: "fontanero" })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(service.list(client.id)).rejects.toBeInstanceOf(ForbiddenError);
    const profile = await service.create(admin.id, { nombre: "Luis", profesion: "fontanero" });
    const newTrade = await service.create(admin.id, { nombre: "Ana", profesion: "  Técnico   de gas  " });
    await expect(service.create(admin.id, { nombre: "Eva", profesion: "TECNICO DE GAS" })).resolves.toMatchObject({ profesion: newTrade.profesion });
    expect(newTrade.profesion).toBe("Técnico de gas");
    await expect(service.create(admin.id, { nombre: "Pablo", profesion: "ALBAÑIL" })).resolves.toMatchObject({ profesion: "albanil" });
    await expect(service.create(admin.id, { nombre: "Sara", profesion: "123" })).rejects.toBeInstanceOf(ValidationError);
    expect(profile).toMatchObject({ email: null, telefono: null });
    await expect(service.setAssignment(client.id, project.id, profile.id, true)).rejects.toBeInstanceOf(ForbiddenError);
    const assigned = await service.setAssignment(admin.id, project.id, profile.id, true);
    expect(assigned.profesionalesAsignados).toEqual([]);
    expect(assigned.fichasProfesionalesAsignadas).toEqual([{ profileId: profile.id, nombre: "Luis", profesion: "fontanero" }]);
    expect(toProjectDTO(assigned, "client")).not.toHaveProperty("fichasProfesionalesAsignadas");
    expect(toProjectDTO(assigned, "professional")).not.toHaveProperty("fichasProfesionalesAsignadas");
    await expect(service.setAssignment(admin.id, project.id, profile.id, true)).resolves.toMatchObject({ revision: assigned.revision });
    await expect(service.setAssignment(admin.id, project.id, profile.id, false)).resolves.toMatchObject({ fichasProfesionalesAsignadas: [] });
  });
  it("assigns only an active professional and preserves their registered profession", async () => {
    const users = new InMemoryUserRepository(hasher);
    const projects = new InMemoryProjectRepository();
    const admin = await users.save({ id: 0, email: Email.of("admin@hogaria.test"), nombre: "Admin", rol: "admin", activo: true, createdAt: new Date() });
    const professional = await users.save({ id: 0, email: Email.of("pro@hogaria.test"), nombre: "Pro", rol: "profesional", profesion: "electricista", activo: true, createdAt: new Date() });
    const project = await projects.save({ id: 0, estimateId: 1, nombre: "Obra", descripcion: "", clienteId: 1, direccion: "Calle", tipo: "Reforma", estado: "planificacion", progreso: Percentage.zero(), presupuesto: Money.of(0), fechaInicio: new Date(), fechaFinPrevista: new Date(), profesionalesAsignados: [], hitos: [], createdAt: new Date() });
    const assign = new AssignProjectProfessionalUseCase(users, projects);
    const updated = await assign.execute({ actorId: admin.id, projectId: project.id, userId: professional.id, profesion: "pintor" });
    expect(updated.profesionalesAsignados).toEqual([{ userId: professional.id, profesion: "electricista" }]);
    await expect(assign.execute({ actorId: admin.id, projectId: project.id, userId: professional.id })).rejects.toBeInstanceOf(ValidationError);
    const unassign = new UnassignProjectProfessionalUseCase(users, projects);
    expect((await unassign.execute({ actorId: admin.id, projectId: project.id, userId: professional.id })).profesionalesAsignados).toEqual([]);
  });

  it("hides projects belonging to another client", async () => {
    const users = new InMemoryUserRepository(hasher);
    const projects = new InMemoryProjectRepository();
    const owner = await users.save({ id: 0, email: Email.of("owner@hogaria.test"), nombre: "Owner", rol: "cliente", activo: true, createdAt: new Date() });
    const other = await users.save({ id: 0, email: Email.of("other@hogaria.test"), nombre: "Other", rol: "cliente", activo: true, createdAt: new Date() });
    const project = await projects.save({ id: 0, estimateId: 1, nombre: "Obra", descripcion: "", clienteId: owner.id, direccion: "Calle", tipo: "Reforma", estado: "planificacion", progreso: Percentage.zero(), presupuesto: Money.of(0), fechaInicio: new Date(), fechaFinPrevista: new Date(), profesionalesAsignados: [], hitos: [], createdAt: new Date() });
    await expect(new GetProjectUseCase(users, projects).execute({ actorId: other.id, projectId: project.id })).rejects.toBeInstanceOf(NotFoundError);
  });

  it("enforces project transitions and prevents professionals from replacing milestones", async () => {
    const users = new InMemoryUserRepository(hasher);
    const projects = new InMemoryProjectRepository();
    const admin = await users.save({ id: 0, email: Email.of("admin-flow@hogaria.test"), nombre: "Admin", rol: "admin", activo: true, createdAt: new Date() });
    const professional = await users.save({ id: 0, email: Email.of("worker-flow@hogaria.test"), nombre: "Worker", rol: "profesional", profesion: "reformista", activo: true, createdAt: new Date() });
    const milestoneDate = new Date("2026-10-01T00:00:00.000Z");
    const project = await projects.save({ id: 0, estimateId: 1, nombre: "Obra", descripcion: "", clienteId: 20, direccion: "Calle", tipo: "Reforma", estado: "planificacion", progreso: Percentage.zero(), presupuesto: Money.of(0), fechaInicio: new Date("2026-09-01"), fechaFinPrevista: new Date("2026-11-01"), profesionalesAsignados: [{ userId: professional.id, profesion: "reformista" }], hitos: [{ id: "h1", nombre: "Inicio", completado: false, fecha: milestoneDate }], createdAt: new Date() });
    const update = new UpdateProjectUseCase(users, projects, new InMemoryEventEmitter());
    const ctx = { ip: "test", userAgent: "test" };
    await expect(update.execute({ actorId: admin.id, projectId: project.id, changes: { estado: "finalizado", revision: 0 }, ctx })).rejects.toThrow("Transición");
    await expect(update.execute({ actorId: professional.id, projectId: project.id, changes: { hitos: [{ id: "new", nombre: "Sustituido", completado: true, fecha: milestoneDate.toISOString() }], revision: 0 }, ctx })).rejects.toThrow("existentes");
    const updated = await update.execute({ actorId: professional.id, projectId: project.id, changes: { hitos: [{ id: "h1", nombre: "Inicio", completado: true, fecha: milestoneDate.toISOString() }], revision: 0 }, ctx });
    expect(updated.hitos[0]?.completado).toBe(true);
    await expect(update.execute({ actorId: admin.id, projectId: project.id, changes: { fechaFinPrevista: "2026-09-15", revision: updated.revision }, ctx }))
      .rejects.toThrow("hitos");
  });

  it("blocks professional changes after completion and direct contractual budget edits", async () => {
    const users = new InMemoryUserRepository(hasher);
    const projects = new InMemoryProjectRepository();
    const admin = await users.save({ id: 0, email: Email.of("admin-closed@hogaria.test"), nombre: "Admin", rol: "admin", activo: true, createdAt: new Date() });
    const professional = await users.save({ id: 0, email: Email.of("worker-closed@hogaria.test"), nombre: "Worker", rol: "profesional", profesion: "reformista", activo: true, createdAt: new Date() });
    const project = await projects.save({ id: 0, estimateId: 1, nombre: "Obra", descripcion: "", clienteId: 20, direccion: "Calle", tipo: "Reforma", estado: "finalizado", progreso: Percentage.of(100), presupuesto: Money.of(100), fechaInicio: new Date("2026-09-01"), fechaFinPrevista: new Date("2026-11-01"), profesionalesAsignados: [{ userId: professional.id, profesion: "reformista" }], hitos: [], createdAt: new Date() });
    const update = new UpdateProjectUseCase(users, projects, new InMemoryEventEmitter());
    const ctx = { ip: "test", userAgent: "test" };

    await expect(update.execute({ actorId: professional.id, projectId: project.id, changes: { progreso: 90, revision: 0 }, ctx })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(update.execute({ actorId: admin.id, projectId: project.id, changes: { progreso: 90, revision: 0 }, ctx })).rejects.toThrow("100 %");
    await expect(update.execute({ actorId: admin.id, projectId: project.id, changes: { presupuesto: 200, revision: 0 }, ctx })).rejects.toBeInstanceOf(ValidationError);
  });

  it("calculates progress from completed contractual milestones and blocks manual overrides", async () => {
    const users = new InMemoryUserRepository(hasher);
    const projects = new InMemoryProjectRepository();
    const admin = await users.save({ id: 0, email: Email.of("progress-admin@hogaria.test"), nombre: "Admin", rol: "admin", activo: true, createdAt: new Date() });
    const professional = await users.save({ id: 0, email: Email.of("progress-worker@hogaria.test"), nombre: "Worker", rol: "profesional", profesion: "reformista", activo: true, createdAt: new Date() });
    const date = new Date("2026-10-01T00:00:00.000Z");
    const hitos = [
      { id: "estimate:1:1:a", nombre: "Demolición", completado: false, fecha: date, kind: "contractual" as const, source: { type: "estimate" as const, id: 1, version: 1, lineId: "a" }, weightCents: 10_000 },
      { id: "estimate:1:1:b", nombre: "Instalación", completado: false, fecha: date, kind: "contractual" as const, source: { type: "estimate" as const, id: 1, version: 1, lineId: "b" }, weightCents: 30_000 },
    ];
    const project = await projects.save({ id: 0, estimateId: 1, nombre: "Obra", descripcion: "", clienteId: 20, direccion: "Calle", tipo: "Reforma", estado: "en_curso", progreso: Percentage.of(100), legacyProgressFloor: 100, presupuesto: Money.of(400), fechaInicio: new Date("2026-09-01"), fechaFinPrevista: new Date("2026-11-01"), profesionalesAsignados: [{ userId: professional.id, profesion: "reformista" }], hitos, createdAt: new Date() });
    const update = new UpdateProjectUseCase(users, projects, new InMemoryEventEmitter());
    const changed = hitos.map((item, index) => ({ ...item, completado: index === 0, fecha: item.fecha.toISOString() }));

    const updated = await update.execute({ actorId: professional.id, projectId: project.id, changes: { hitos: changed, revision: 0 }, ctx: { ip: "test", userAgent: "test" } });
    expect(updated.progreso.value).toBe(25);
    expect(updated.legacyProgressFloor).toBeNull();
    await expect(update.execute({ actorId: admin.id, projectId: project.id, changes: { progreso: 80, revision: updated.revision }, ctx: { ip: "test", userAgent: "test" } }))
      .rejects.toThrow("automáticamente");
  });

  it("requires dates, a milestone and an assigned professional before starting", async () => {
    const users = new InMemoryUserRepository(hasher);
    const projects = new InMemoryProjectRepository();
    const admin = await users.save({ id: 0, email: Email.of("admin-ready@hogaria.test"), nombre: "Admin", rol: "admin", activo: true, createdAt: new Date() });
    const project = await projects.save({ id: 0, estimateId: 1, nombre: "Obra", descripcion: "", clienteId: 20, direccion: "Calle", tipo: "Reforma", estado: "planificacion", progreso: Percentage.zero(), presupuesto: Money.of(0), fechaInicio: new Date("2026-09-01"), fechaFinPrevista: new Date("2026-09-01"), profesionalesAsignados: [], hitos: [], createdAt: new Date() });
    const update = new UpdateProjectUseCase(users, projects, new InMemoryEventEmitter());

    await expect(update.execute({ actorId: admin.id, projectId: project.id, changes: { estado: "en_curso", revision: 0 }, ctx: { ip: "test", userAgent: "test" } })).rejects.toThrow("planificación");
  });

  it("regularizes an existing project from its accepted estimate without replacing manual milestones", async () => {
    const users = new InMemoryUserRepository(hasher);
    const projects = new InMemoryProjectRepository();
    const estimates = new InMemoryEstimateRepository();
    const changes = new InMemoryChangeOrderRepository(projects);
    const admin = await users.save({ id: 0, email: Email.of("sync-admin@hogaria.test"), nombre: "Admin", rol: "admin", activo: true, createdAt: new Date() });
    const draft = { titulo: "Reforma", validezDias: 30, condicionesPago: "Pago", garantia: "Garantía", notasCliente: "", notasInternas: "", partidas: [{ id: "line-1", categoria: "Baño", descripcion: "Alicatado", cantidad: 10, unidad: "m²", precioVentaUnitario: 50, costeUnitario: null, descuento: 0, iva: 21 }] };
    const estimate = await estimates.save({ oportunidadId: 1, clienteId: 2, numero: "HOG-1", titulo: "Reforma", estado: "aceptado", versionActual: 1, borrador: draft, motivoRechazo: null });
    await estimates.saveVersion({ estimateId: estimate.id, version: 1, snapshot: draft, enviadoAt: new Date(), firmadoAt: new Date(), firma: {} });
    const project = await projects.save({ id: 0, estimateId: estimate.id, nombre: "Obra", descripcion: "", clienteId: 2, direccion: "Calle", tipo: "Reforma", estado: "planificacion", progreso: Percentage.of(40), presupuesto: Money.of(500), fechaInicio: new Date("2026-12-01"), fechaFinPrevista: new Date("2026-12-31"), profesionalesAsignados: [], hitos: [{ id: "manual", nombre: "Visita", completado: false, fecha: new Date("2026-12-02") }], createdAt: new Date() });
    const sync = new SynchronizeProjectMilestonesUseCase(users, projects, estimates, changes, new InMemoryEventEmitter());

    const updated = await sync.execute({ actorId: admin.id, projectId: project.id, revision: 0, ctx: { ip: "test", userAgent: "test" } });
    expect(updated.hitos).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "manual", nombre: "Visita" }),
      expect.objectContaining({ nombre: "Alicatado", kind: "contractual", weightCents: 50_000 }),
    ]));
    expect(updated.progreso.value).toBe(40);
    expect(updated.legacyProgressFloor).toBe(40);
    expect((await sync.execute({ actorId: admin.id, projectId: project.id, revision: updated.revision ?? 1, ctx: { ip: "test", userAgent: "test" } })).hitos).toHaveLength(2);
  });

  it("archives a project, revokes operational access and keeps it available to administration", async () => {
    const users = new InMemoryUserRepository(hasher);
    const projects = new InMemoryProjectRepository();
    const admin = await users.save({ id: 0, email: Email.of("archive-admin@hogaria.test"), nombre: "Admin", rol: "admin", activo: true, createdAt: new Date() });
    const client = await users.save({ id: 0, email: Email.of("archive-client@hogaria.test"), nombre: "Cliente", rol: "cliente", activo: true, createdAt: new Date() });
    const professional = await users.save({ id: 0, email: Email.of("archive-worker@hogaria.test"), nombre: "Worker", rol: "profesional", profesion: "reformista", activo: true, createdAt: new Date() });
    const saved = await projects.save({ id: 0, estimateId: 99, nombre: "Obra", descripcion: "", clienteId: client.id, direccion: "Calle", tipo: "Reforma", estado: "en_curso", progreso: Percentage.of(20), presupuesto: Money.of(100), fechaInicio: new Date("2026-09-01"), fechaFinPrevista: new Date("2026-11-01"), profesionalesAsignados: [{ userId: professional.id, profesion: "reformista" }], hitos: [], createdAt: new Date() });
    const archive = new ArchiveProjectUseCase(users, projects, new InMemoryEventEmitter());

    const result = await archive.execute({ actorId: admin.id, projectId: saved.id, reason: "Cancelación acordada y cierre administrativo", revision: 0, ctx: { ip: "test", userAgent: "vitest" } });

    expect(result.archivedAt).toBeInstanceOf(Date);
    expect(result.profesionalesAsignados).toEqual([{ userId: professional.id, profesion: "reformista" }]);
    expect(await new ListProjectsUseCase(users, projects).execute({ actorId: client.id })).toEqual([]);
    expect(await new ListProjectsUseCase(users, projects).execute({ actorId: professional.id })).toEqual([]);
    expect((await new ListProjectsUseCase(users, projects).execute({ actorId: admin.id }))[0]?.archiveReason).toContain("Cancelación");
    await expect(new GetProjectUseCase(users, projects).execute({ actorId: client.id, projectId: saved.id })).rejects.toBeInstanceOf(NotFoundError);
    await expect(archive.execute({ actorId: admin.id, projectId: saved.id, reason: "Intento de archivo repetido", revision: result.revision ?? 1, ctx: { ip: "test", userAgent: "vitest" } })).rejects.toThrow("archivada");
  });
});
