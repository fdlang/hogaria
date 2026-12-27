/**
 * Project use cases.
 * Projects originate from signed estimates and retain their commercial history.
 * Admin plans them; assigned professionals can complete existing milestones.
 * Contractual progress is derived by the domain and cannot be entered manually.
 */

import { IChangeOrderRepository, IEstimateRepository, IProjectRepository, IUserRepository } from "@reformapro/domain/repositories";
import { IEventEmitter } from "@reformapro/domain/events";
import { Project, ProjectProfessional } from "@reformapro/domain/entities";
import { Percentage } from "@reformapro/domain/value-objects";
import { ValidationError, ForbiddenError, NotFoundError, ConflictError } from "@reformapro/domain/errors";
import { PermissionPolicy } from "@reformapro/domain/services";
import { ClientContext } from "./auth.use-cases.js";
import { projectChanges } from "./project-validation.js";
import { canArchiveProject, canStartProject, projectStateViolation } from "@reformapro/domain";
import { applyApprovedScopeDeduction, calculateContractProgress, createContractMilestones, hasContractMilestones, mergeContractMilestones, reconcileContractMilestones } from "@reformapro/domain";

// Direct creation is intentionally absent: projects originate from signed estimates.

export class UpdateProjectUseCase {
  constructor(
    private readonly users: IUserRepository,
    private readonly projects: IProjectRepository,
    private readonly events: IEventEmitter,
  ) {}

  async execute(cmd: {
    actorId: number;
    projectId: number;
    changes: unknown;
    ctx: ClientContext;
  }): Promise<Project> {
    const actor   = await this.users.findById(cmd.actorId);
    if (!actor?.activo) throw new ForbiddenError();
    const project = await this.projects.findById(cmd.projectId);
    if (!project) throw new NotFoundError("Proyecto");
    if (project.archivedAt) throw new ConflictError("La obra está archivada y es de solo lectura");

    const built: Record<string, unknown> = {};
    const raw = cmd.changes as Record<string, unknown> | null;
    if (raw?.revision !== undefined && (!Number.isSafeInteger(raw.revision) || raw.revision !== (project.revision ?? 0))) throw new ConflictError("La obra ha cambiado. Actualiza los datos antes de guardar.");
    const changes = projectChanges(raw && typeof raw === "object" && !Array.isArray(raw) ? Object.fromEntries(Object.entries(raw).filter(([key]) => key !== "revision")) : cmd.changes, project.hitos);

    if (changes.progreso !== undefined && hasContractMilestones(project.hitos)) {
      throw new ValidationError("El progreso se calcula automáticamente al completar partidas del presupuesto");
    }

    if (actor.rol === "admin") {
      // Admin allowlist — clienteId and profesionalesAsignados are NEVER allowed via this endpoint
      // (use dedicated endpoints for reassigning client or managing professionals)
      const allowed: Array<keyof Project> = ["progreso", "estado", "nombre", "descripcion", "direccion", "tipo", "fechaInicio", "fechaFinPrevista", "hitos"];
      for (const key of allowed) {
        const v = (changes as Record<string, unknown>)[key];
        if (v !== undefined) built[key] = v;
      }
    } else if (actor.rol === "profesional") {
      PermissionPolicy.authorize(actor, "project.read", { project });
      if (project.estado === "finalizado") throw new ForbiddenError("Una obra finalizada es de solo lectura");
      // Legacy projects may still accept manual progress; contractual ones are derived below.
      const forbidden = Object.keys(changes).filter(k => k !== "progreso" && k !== "hitos");
      if (forbidden.length) throw new ForbiddenError(`No puedes editar: ${forbidden.join(", ")}`);
      if (changes.progreso !== undefined) {
        PermissionPolicy.authorize(actor, "project.update.progress", { project });
        built.progreso = changes.progreso;
      }
      if (changes.hitos !== undefined) {
        PermissionPolicy.authorize(actor, "project.update.milestones", { project });
        if (changes.hitos.length !== project.hitos.length || changes.hitos.some((h, index) => {
          const current = project.hitos[index];
          return !current || h.id !== current.id || h.nombre !== current.nombre || h.fecha.getTime() !== current.fecha.getTime();
        })) throw new ForbiddenError("Solo puedes marcar como completados los hitos existentes");
        built.hitos = changes.hitos;
      }
    } else {
      throw new ForbiddenError();
    }

    const allowedChanges = built as Partial<Project>;
    let contractualCompletionChanged = false;
    if (allowedChanges.hitos) {
      const currentById = new Map(project.hitos.map(item => [item.id, item]));
      const submittedIds = new Set(allowedChanges.hitos.map(item => item.id));
      if (project.hitos.some(item => item.kind === "contractual" && !submittedIds.has(item.id))) {
        throw new ForbiddenError("Las partidas contractuales no se pueden eliminar");
      }
      allowedChanges.hitos = allowedChanges.hitos.map(item => {
        const current = currentById.get(item.id);
        if (current?.kind === "contractual") {
          if (item.nombre !== current.nombre) throw new ForbiddenError("Las partidas contractuales no se pueden renombrar");
          if (current.excludedAt && item.completado !== current.completado) throw new ForbiddenError("Una partida retirada no se puede completar");
          if (item.completado !== current.completado) contractualCompletionChanged = true;
          return { ...current, completado: item.completado };
        }
        return { ...item, kind: current?.kind ?? "manual" };
      });
    }
    if (allowedChanges.fechaFinPrevista) {
      const milestones = allowedChanges.hitos ?? project.hitos;
      allowedChanges.hitos = milestones.map(item => item.kind === "contractual"
        ? { ...item, fecha: allowedChanges.fechaFinPrevista! }
        : item);
    }
    const effectiveMilestones = allowedChanges.hitos ?? project.hitos;
    const progressFloor = contractualCompletionChanged ? 0 : project.legacyProgressFloor ?? 0;
    if (contractualCompletionChanged && project.legacyProgressFloor != null) allowedChanges.legacyProgressFloor = null;
    const contractualProgress = calculateContractProgress(effectiveMilestones, progressFloor);
    if (contractualProgress !== null) allowedChanges.progreso = Percentage.of(contractualProgress);
    if (allowedChanges.estado && allowedChanges.estado !== project.estado) {
      const transitions: Record<Project["estado"], Project["estado"][]> = {
        planificacion: ["en_curso"], en_curso: ["pausado", "finalizado"],
        pausado: ["en_curso", "finalizado"], finalizado: [],
      };
      if (!transitions[project.estado].includes(allowedChanges.estado)) throw new ConflictError("Transición de estado no permitida");
    }
    const effectiveState = allowedChanges.estado ?? project.estado;
    const effectiveProgress = (allowedChanges.progreso ?? project.progreso).value;
    if (projectStateViolation(effectiveState, effectiveProgress)) throw new ValidationError("Una obra finalizada debe conservar el progreso al 100 %");
    if (project.estado === "planificacion" && effectiveState === "en_curso") {
      const readiness = canStartProject({
        fechaInicio: allowedChanges.fechaInicio ?? project.fechaInicio,
        fechaFinPrevista: allowedChanges.fechaFinPrevista ?? project.fechaFinPrevista,
        profesionalesAsignados: project.profesionalesAsignados,
        fichasProfesionalesAsignadas: project.fichasProfesionalesAsignadas,
        hitos: allowedChanges.hitos ?? project.hitos,
      });
      if (!readiness.ready) throw new ValidationError("Completa la planificación: fecha de entrega posterior, al menos un profesional y un hito");
    }
    const effectiveStart = allowedChanges.fechaInicio ?? project.fechaInicio;
    const effectiveEnd = allowedChanges.fechaFinPrevista ?? project.fechaFinPrevista;
    if (effectiveStart && effectiveEnd && effectiveEnd <= effectiveStart) throw new ValidationError("La fecha final debe ser posterior al inicio");
    if ((allowedChanges.hitos ?? project.hitos).some(hito => !effectiveStart || !effectiveEnd || hito.fecha < effectiveStart || hito.fecha > effectiveEnd))
      throw new ValidationError("Las fechas de los hitos deben estar dentro del periodo de la obra");
    // Capture old values before repositories that mutate in place run.
    const previousState = project.estado;
    const visibleKeys = ["estado","progreso","hitos","fechaInicio","fechaFinPrevista","nombre","descripcion","direccion","tipo","presupuesto"] as const;
    const changedFields = visibleKeys.filter(key => key in built && JSON.stringify(project[key]) !== JSON.stringify(built[key]));

    if (changedFields.length === 0) return project;

    const updated = await this.projects.update(cmd.projectId, allowedChanges, project.revision ?? 0);

    // Emit ProjectCompleted if we just transitioned to finalizado
    if (changes.estado === "finalizado" && previousState !== "finalizado") {
      await this.events.emit({
        type: "ProjectCompleted", eventId: crypto.randomUUID(), occurredAt: new Date(),
        actorId: actor.id, actorName: actor.nombre,
        ip: cmd.ctx.ip, userAgent: cmd.ctx.userAgent,
        projectId: project.id,
      });
    }

    if(changedFields.length)await this.events.emit({
      type:"ProjectUpdated",eventId:crypto.randomUUID(),occurredAt:new Date(),
      actorId:actor.id,actorName:actor.nombre,ip:cmd.ctx.ip,userAgent:cmd.ctx.userAgent,
      projectId:project.id,changedFields,
    });
    return updated;
  }
}

export class GetProjectUseCase {
  constructor(private readonly users: IUserRepository, private readonly projects: IProjectRepository) {}
  async execute(cmd: { actorId: number; projectId: number }): Promise<Project> {
    const actor = await this.users.findById(cmd.actorId);
    if (!actor?.activo) throw new ForbiddenError();
    const project = await this.projects.findById(cmd.projectId);
    if (!project) throw new NotFoundError("Proyecto");
    // Do not reveal whether another client's or professional's project exists.
    if (!PermissionPolicy.can(actor, "project.read", { project })) throw new NotFoundError("Proyecto");
    return project;
  }
}

export class SynchronizeProjectMilestonesUseCase {
  constructor(
    private readonly users: IUserRepository,
    private readonly projects: IProjectRepository,
    private readonly estimates: IEstimateRepository,
    private readonly changes: IChangeOrderRepository,
    private readonly events: IEventEmitter,
  ) {}

  async execute(cmd: { actorId: number; projectId: number; revision: number; ctx: ClientContext }): Promise<Project> {
    const actor = await this.users.findById(cmd.actorId);
    if (!actor?.activo || actor.rol !== "admin") throw new ForbiddenError();
    const project = await this.projects.findById(cmd.projectId);
    if (!project) throw new NotFoundError("Proyecto");
    if (project.archivedAt) throw new ConflictError("La obra está archivada y es de solo lectura");
    if (!Number.isSafeInteger(cmd.revision) || cmd.revision !== (project.revision ?? 0))
      throw new ConflictError("La obra ha cambiado. Actualiza los datos antes de sincronizar.");

    if (project.estimateId === null || !project.fechaFinPrevista) throw new ConflictError("La obra no tiene presupuesto contractual y fecha de entrega para sincronizar");
    const estimate = await this.estimates.findById(project.estimateId);
    if (!estimate) throw new NotFoundError("Presupuesto de origen");
    const estimateSource = project.fiscalSnapshots?.find(snapshot => snapshot.source.type === "estimate")?.source;
    const versionNumber = estimateSource?.type === "estimate" ? estimateSource.version : estimate.versionActual;
    const version = (await this.estimates.findVersions(estimate.id)).find(item => item.version === versionNumber);
    if (!version) throw new NotFoundError("Versión aceptada del presupuesto");

    let expectedMilestones = createContractMilestones(
      version.snapshot.partidas,
      { type: "estimate", id: estimate.id, version: version.version },
      project.fechaFinPrevista,
    );
    const approvedOrders = (await this.changes.findByProject(project.id)).filter(item => item.estado === "aprobado");
    for (const order of approvedOrders) {
      expectedMilestones = order.payload.scopeAdjustment?.type === "deduction"
        ? applyApprovedScopeDeduction(expectedMilestones, order.payload, order.id, order.aprobadoAt ?? order.createdAt)
        : mergeContractMilestones(expectedMilestones, createContractMilestones(
            order.payload.partidas,
            { type: "change_order", id: order.id },
            project.fechaFinPrevista,
          ));
    }
    const milestones = reconcileContractMilestones(project.hitos, expectedMilestones);
    const inheritedLegacyProgressFloor = hasContractMilestones(project.hitos)
      ? project.legacyProgressFloor
      : project.progreso.value;
    const legacyProgressFloor = inheritedLegacyProgressFloor === 100 && milestones.some(item => item.kind === "contractual" && !item.excludedAt && !item.completado)
      ? null
      : inheritedLegacyProgressFloor;
    const progress = calculateContractProgress(milestones, legacyProgressFloor ?? 0) ?? project.progreso.value;
    const milestonesChanged = milestones.length !== project.hitos.length || milestones.some((item, index) => item !== project.hitos[index]);
    if (!milestonesChanged && progress === project.progreso.value) return project;
    const updated = await this.projects.update(project.id, {
      hitos: milestones,
      progreso: Percentage.of(progress),
      ...(legacyProgressFloor === undefined ? {} : { legacyProgressFloor }),
    }, project.revision ?? 0);
    await this.events.emit({
      type: "ProjectUpdated", eventId: crypto.randomUUID(), occurredAt: new Date(),
      actorId: actor.id, actorName: actor.nombre, ip: cmd.ctx.ip, userAgent: cmd.ctx.userAgent,
      projectId: project.id, changedFields: ["hitos", "progreso"],
    });
    return updated;
  }
}

export class ArchiveProjectUseCase {
  constructor(
    private readonly users: IUserRepository,
    private readonly projects: IProjectRepository,
    private readonly events: IEventEmitter,
  ) {}
  async execute(cmd: { actorId: number; projectId: number; reason: string; revision: number; ctx: ClientContext }): Promise<Project> {
    const actor = await this.users.findById(cmd.actorId);
    if (!actor?.activo || actor.rol !== "admin") throw new ForbiddenError();
    const project = await this.projects.findById(cmd.projectId);
    if (!project) throw new NotFoundError("Proyecto");
    if (!canArchiveProject(project)) throw new ConflictError("La obra ya está archivada");
    if (!Number.isSafeInteger(cmd.revision) || cmd.revision !== (project.revision ?? 0))
      throw new ConflictError("La obra ha cambiado. Actualiza los datos antes de archivarla.");
    const reason = typeof cmd.reason === "string" ? cmd.reason.trim() : "";
    if (reason.length < 10 || reason.length > 1_000)
      throw new ValidationError("Explica el motivo del archivo (entre 10 y 1.000 caracteres)", "reason");
    const previousProfessionalIds = project.profesionalesAsignados.map(item => item.userId);
    const archived = await this.projects.update(project.id, {
      archivedAt: new Date(), archiveReason: reason,
    }, project.revision ?? 0);
    await this.events.emit({
      type: "ProjectArchived", eventId: crypto.randomUUID(), occurredAt: new Date(),
      actorId: actor.id, actorName: actor.nombre, ip: cmd.ctx.ip, userAgent: cmd.ctx.userAgent,
      projectId: project.id, previousProfessionalIds, motivo: reason,
    });
    return archived;
  }
}

export class AssignProjectProfessionalUseCase {
  constructor(private readonly users: IUserRepository, private readonly projects: IProjectRepository) {}
  async execute(cmd: { actorId: number; projectId: number; userId: number; profesion?: ProjectProfessional["profesion"] }): Promise<Project> {
    const actor = await this.users.findById(cmd.actorId);
    if (!actor || actor.rol !== "admin") throw new ForbiddenError();
    const project = await this.projects.findById(cmd.projectId);
    if (!project) throw new NotFoundError("Proyecto");
    if (project.archivedAt) throw new ConflictError("No se puede asignar equipo a una obra archivada");
    const professional = await this.users.findById(cmd.userId);
    if (!professional || professional.rol !== "profesional" || !professional.activo) {
      throw new ValidationError("Profesional inválido", "userId");
    }
    if (project.profesionalesAsignados.some(p => p.userId === professional.id)) {
      throw new ValidationError("El profesional ya está asignado", "userId");
    }
    // The project assignment inherits the verified profession from the account.
    // Do not accept a client-controlled override that could grant mismatched access.
    if (!professional.profesion) throw new ValidationError("El profesional no tiene profesión configurada", "userId");
    const assignment: ProjectProfessional = { userId: professional.id, profesion: professional.profesion };
    return this.projects.update(project.id, { profesionalesAsignados: [...project.profesionalesAsignados, assignment] }, project.revision ?? 0);
  }
}

export class UnassignProjectProfessionalUseCase {
  constructor(private readonly users: IUserRepository, private readonly projects: IProjectRepository) {}
  async execute(cmd: { actorId: number; projectId: number; userId: number }): Promise<Project> {
    const actor = await this.users.findById(cmd.actorId);
    if (!actor || actor.rol !== "admin") throw new ForbiddenError();
    const project = await this.projects.findById(cmd.projectId);
    if (!project) throw new NotFoundError("Proyecto");
    if (project.archivedAt) throw new ConflictError("La obra está archivada");
    const remaining = project.profesionalesAsignados.filter(p => p.userId !== cmd.userId);
    if (remaining.length === project.profesionalesAsignados.length) throw new NotFoundError("Asignación");
    return this.projects.update(project.id, { profesionalesAsignados: remaining }, project.revision ?? 0);
  }
}

export class ListProjectsUseCase {
  constructor(
    private readonly users: IUserRepository,
    private readonly projects: IProjectRepository,
  ) {}
  async execute(cmd: { actorId: number }): Promise<Project[]> {
    const actor = await this.users.findById(cmd.actorId);
    if (!actor?.activo) throw new ForbiddenError();
    if (actor.rol === "admin")        return this.projects.findAll();
    if (actor.rol === "cliente")      return this.projects.findByClient(actor.id);
    if (actor.rol === "profesional")  return this.projects.findByProfesional(actor.id);
    return [];
  }
  async executePage(cmd: { actorId: number; page: number; limit: number; search: string; status?: Project["estado"] | "archivado" | "all" }) {
    const actor = await this.users.findById(cmd.actorId);
    if (!actor?.activo) throw new ForbiddenError();
    if (actor.rol === "admin") return this.projects.findPage(cmd);
    if (actor.rol === "cliente") return this.projects.findPage({ ...cmd, clientId: actor.id });
    if (actor.rol === "profesional") return this.projects.findPage({ ...cmd, professionalId: actor.id });
    throw new ForbiddenError();
  }
}
