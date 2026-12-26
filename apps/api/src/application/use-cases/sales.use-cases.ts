import type {
  IChangeOrderRepository,
  IEstimateRepository,
  IOpportunityRepository,
  IProjectRepository,
  IUserRepository,
} from "@reformapro/domain/repositories";
import type {
  ChangeOrder,
  Estimate,
  EstimateDraft,
  EstimateVersion,
  Opportunity,
  OpportunityStatus,
  Project,
  User,
} from "@reformapro/domain/entities";
import type { DomainEvent, IEventEmitter } from "@reformapro/domain/events";
import { Email, Money, Percentage } from "@reformapro/domain/value-objects";
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  RateLimitError,
  ValidationError,
} from "@reformapro/domain/errors";
import { validateDraft } from "./estimate-validation.js";
import type { ClientContext } from "./auth.use-cases.js";
import type { ISolicitudRepository, ICooldownGate } from "./solicitud.use-cases.js";
import { ABUSE_LIMITS, canAdministrativelyCancelEstimate, canPermanentlyDeleteEstimate, canTransitionOpportunity, createEstimateReference, duplicateEstimateDraft, isOpenOpportunity } from "@reformapro/domain";
import type { ISignatureCrypto } from "../../infrastructure/crypto/crypto.service.js";
import type { ProjectFinanceRepository } from "./project-finance.ports.js";
import { postClientCredit, postClientReceivable } from "./project-finance.use-cases.js";
import { calculateEstimateTotals, createContractMilestones, createFiscalSnapshot, isValidSpanishPhone, scopeDeductionViolation } from "@reformapro/domain";
import { verifySignedEstimateVersion } from "./estimate-signature.js";
import { PNG } from "pngjs";
import { canChangeProjectScope, hasVisibleSignatureStroke } from "@reformapro/domain";

type OpportunityInput = Pick<
  Opportunity,
  | "clienteId"
  | "nombre"
  | "email"
  | "telefono"
  | "direccion"
  | "tipo"
  | "descripcion"
  | "estado"
  | "fechaVisita"
  | "notasInternas"
>;
type PublicEstimateLine = Pick<
  EstimateDraft["partidas"][number],
  | "id"
  | "categoria"
  | "descripcion"
  | "cantidad"
  | "unidad"
  | "precioVentaUnitario"
  | "descuento"
  | "iva"
  | "notaCliente"
  | "pendingConfirmation"
  | "roundingVersion"
>;
type PublicEstimateSnapshot = Pick<
  EstimateDraft,
  | "titulo"
  | "referencia"
  | "validezDias"
  | "condicionesPago"
  | "garantia"
  | "notasCliente"
> & { partidas: PublicEstimateLine[]; scopeAdjustment?: EstimateDraft["scopeAdjustment"] };
export type PublicChangeOrder = {
  id: number;
  revision: number;
  projectId: number;
  numero: string;
  estado: "enviado" | "aprobado" | "rechazado";
  propuesta: PublicEstimateSnapshot;
  aprobadoAt: Date | null;
  createdAt: Date;
};

export interface CommercialRepositories {
  users: IUserRepository;
  opportunities: IOpportunityRepository;
  estimates: IEstimateRepository;
  projects: IProjectRepository;
  finance?: ProjectFinanceRepository;
}
export interface ICommercialTransaction {
  execute<T>(
    operation: (repositories: CommercialRepositories) => Promise<T>,
    estimateId?: number,
    opportunityId?: number,
  ): Promise<T>;
}
class PassthroughCommercialTransaction
  implements ICommercialTransaction
{
  constructor(private readonly repositories: CommercialRepositories) {}
  private tail: Promise<unknown> = Promise.resolve();
  async execute<T>(
    operation: (repositories: CommercialRepositories) => Promise<T>,
  ) {
    const run = this.tail.then(() => operation(this.repositories));
    this.tail = run.catch(() => undefined);
    return run;
  }
}

function assertAdmin(user: User | null): asserts user is User {
  if (!user || user.rol !== "admin") throw new ForbiddenError();
}
function publicSnapshot(draft: EstimateDraft): PublicEstimateSnapshot {
  return {
    titulo: draft.titulo,
    ...(draft.referencia === undefined ? {} : { referencia: draft.referencia }),
    validezDias: draft.validezDias,
    condicionesPago: draft.condicionesPago,
    garantia: draft.garantia,
    notasCliente: draft.notasCliente,
    ...(draft.scopeAdjustment === undefined ? {} : { scopeAdjustment: draft.scopeAdjustment }),
    partidas: draft.partidas.map(
      ({
        id,
        categoria,
        descripcion,
        cantidad,
        unidad,
        precioVentaUnitario,
        descuento,
        iva,
        notaCliente,
        pendingConfirmation,
        roundingVersion,
      }) => ({
        id,
        categoria,
        descripcion,
        cantidad,
        unidad,
        precioVentaUnitario,
        descuento,
        iva,
        ...(notaCliente === undefined ? {} : { notaCliente }),
        ...(pendingConfirmation === undefined ? {} : { pendingConfirmation }),
        ...(roundingVersion === 2 ? { roundingVersion } : {}),
      }),
    ),
  };
}
function isExpired(
  enviadoAt: Date | null,
  validezDias: number,
  now = new Date(),
) {
  return (
    !!enviadoAt &&
    enviadoAt.getTime() + validezDias * 86_400_000 < now.getTime()
  );
}
function validSignatureImage(value: string) {
  if (!/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(value) || value.length > 700_000) return false;
  try {
    const bytes = Buffer.from(value.slice(value.indexOf(",") + 1), "base64");
    if (bytes.length > 500_000) return false;
    const png = [0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a].every((byte,index) => bytes[index] === byte);
    if (!png || bytes.length < 33 || bytes.readUInt32BE(8) !== 13 ||
      String.fromCharCode(...bytes.slice(12, 16)) !== "IHDR" || bytes[28] !== 0) return false;
    const dimension = (offset: number) => ((bytes[offset]! << 24) | (bytes[offset+1]! << 16) | (bytes[offset+2]! << 8) | bytes[offset+3]!) >>> 0;
    const width = dimension(16), height = dimension(20);
    if (width < 100 || height < 40 || width > 4000 || height > 2000) return false;
    return hasVisibleSignatureStroke(PNG.sync.read(bytes).data);
  } catch { return false; }
}

function isClientVisibleChangeStatus(
  status: ChangeOrder["estado"],
): status is PublicChangeOrder["estado"] {
  return status !== "borrador";
}

function validateChangeOrderDraft(project: Project, payload: EstimateDraft, useCurrentRounding = false) {
  if (!canChangeProjectScope(project)) throw new ConflictError("La obra está cerrada y su alcance ya no se puede modificar");
  validateDraft(payload);
  const draft = useCurrentRounding ? withCurrentRounding(payload) : payload;
  const violation = scopeDeductionViolation(project.hitos, draft);
  if (violation) throw new ValidationError(violation, "scopeAdjustment");
  if (draft.scopeAdjustment?.type === "deduction") {
    const reduction = calculateEstimateTotals(draft.partidas).totalSinIva;
    if (reduction > project.presupuesto.amount) throw new ValidationError("La retirada supera el contrato vigente", "partidas");
  }
  return draft;
}

function withCurrentRounding(draft: EstimateDraft): EstimateDraft {
  return { ...draft, partidas: draft.partidas.map(line => ({ ...line, roundingVersion: 2 })) };
}

export class OpportunityUseCases {
  constructor(
    private readonly users: IUserRepository,
    private readonly opportunities: IOpportunityRepository,
    private readonly events: IEventEmitter,
    private readonly solicitudes?: ISolicitudRepository,
  ) {}
  async fromSolicitud(actorId: number, id: number, direccion: string) {
    assertAdmin(await this.users.findById(actorId));
    if (typeof direccion !== "string" || !direccion.trim()) throw new ValidationError("Dirección obligatoria", "direccion");
    const source = await this.solicitudes?.findById(id);
    if (!source) throw new NotFoundError("Solicitud");
    if (source.estado === "rechazado") throw new ConflictError("La solicitud está rechazada");
    return this.opportunities.fromSolicitud(id, { clienteId: null, nombre: source.nombre, email: source.email, telefono: source.telefono, direccion: direccion.trim(), tipo: source.tipo, descripcion: source.descripcion, estado: "nueva", fechaVisita: null, notasInternas: "" });
  }
  async list(actorId: number, estado?: OpportunityStatus) {
    assertAdmin(await this.users.findById(actorId));
    return this.opportunities.findAll(estado);
  }
  async get(actorId: number, id: number) {
    assertAdmin(await this.users.findById(actorId));
    const opportunity = await this.opportunities.findById(id);
    if (!opportunity) throw new NotFoundError("Oportunidad");
    return opportunity;
  }
  async listPage(actorId: number, query: import("@reformapro/domain/repositories").OpportunityPageQuery) {
    assertAdmin(await this.users.findById(actorId));
    return this.opportunities.findPage(query);
  }
  async create(actorId: number, input: OpportunityInput, ctx: ClientContext) {
    const actor = await this.users.findById(actorId);
    assertAdmin(actor);
    if (
      !input.nombre?.trim() ||
      !input.direccion?.trim() ||
      !input.tipo?.trim()
    )
      throw new ValidationError("Nombre, dirección y tipo son obligatorios");
    if (input.estado !== undefined && input.estado !== "nueva") throw new ValidationError("Una oportunidad debe crearse en estado nueva", "estado");
    if (input.fechaVisita !== undefined && input.fechaVisita !== null && (!(input.fechaVisita instanceof Date) || !Number.isFinite(input.fechaVisita.getTime()))) throw new ValidationError("Fecha no válida", "fechaVisita");
    if (input.email?.trim()) Email.of(input.email);
    if (input.telefono?.trim() && !isValidSpanishPhone(input.telefono)) throw new ValidationError("Teléfono no válido", "telefono");
    if (input.clienteId != null) {
      const client = await this.users.findById(input.clienteId);
      if (!client || client.rol !== "cliente")
        throw new ValidationError("Cliente no válido", "clienteId");
    }
    const saved = await this.opportunities.save({
      ...input,
      nombre: input.nombre.trim(),
      email: input.email?.trim() || null,
      telefono: input.telefono?.trim() || null,
      descripcion: input.descripcion ?? "",
      estado: "nueva",
      fechaVisita: input.fechaVisita ?? null,
      notasInternas: input.notasInternas ?? "",
    });
    await this.events.emit({
      type: "OpportunityCreated",
      eventId: crypto.randomUUID(),
      occurredAt: new Date(),
      actorId: actor.id,
      actorName: actor.nombre,
      ip: ctx.ip,
      userAgent: ctx.userAgent,
      opportunityId: saved.id,
    });
    return saved;
  }
  async update(actorId: number, id: number, input: Partial<OpportunityInput>, expectedUpdatedAt: Date) {
    assertAdmin(await this.users.findById(actorId));
    if (!(expectedUpdatedAt instanceof Date) || !Number.isFinite(expectedUpdatedAt.getTime())) throw new ValidationError("Versión de oportunidad no válida", "expectedUpdatedAt");
    const current = await this.opportunities.findById(id);
    if (!current) throw new NotFoundError("Oportunidad");
    const allowed = new Set(["nombre", "clienteId", "email", "telefono", "direccion", "tipo", "descripcion", "estado", "fechaVisita", "notasInternas"]);
    if (Object.keys(input).some(key => !allowed.has(key))) throw new ValidationError("Campo de oportunidad no permitido");
    const changes = Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined)) as Partial<OpportunityInput>;
    for (const field of ["nombre", "direccion", "tipo"] as const) {
      const value = changes[field];
      if (value !== undefined && (typeof value !== "string" || !value.trim())) throw new ValidationError("Campo obligatorio", field);
      if (typeof value === "string") changes[field] = value.trim();
    }
    if (changes.email !== undefined) {
      if (changes.email === null || !changes.email.trim()) changes.email = null;
      else changes.email = Email.of(changes.email).value;
    }
    if (changes.telefono !== undefined) {
      if (changes.telefono === null || !changes.telefono.trim()) changes.telefono = null;
      else if (!isValidSpanishPhone(changes.telefono)) throw new ValidationError("Teléfono no válido", "telefono");
      else changes.telefono = changes.telefono.trim();
    }
    if (changes.clienteId !== undefined && changes.clienteId !== current.clienteId) {
      if (current.clienteId !== null) throw new ConflictError("No se puede cambiar el cliente de una oportunidad vinculada");
      if (changes.clienteId !== null) {
        const client = await this.users.findById(changes.clienteId);
        if (!client || client.rol !== "cliente") throw new ValidationError("Cliente no válido", "clienteId");
      }
    }
    if (changes.estado !== undefined && !["nueva", "contactada", "visita_agendada", "en_estudio", "ganada", "descartada"].includes(changes.estado)) throw new ValidationError("Estado no válido", "estado");
    if (changes.estado !== undefined && changes.estado !== current.estado) {
      if (changes.estado === "ganada") throw new ConflictError("Transición no permitida: la oportunidad solo se marca como ganada durante la conversión de una propuesta firmada");
      if (!canTransitionOpportunity(current.estado, changes.estado)) throw new ConflictError("Transición comercial no permitida");
    }
    if (changes.fechaVisita !== undefined && changes.fechaVisita !== null && (!(changes.fechaVisita instanceof Date) || !Number.isFinite(changes.fechaVisita.getTime()))) throw new ValidationError("Fecha no válida", "fechaVisita");
    return this.opportunities.update(id, changes, expectedUpdatedAt);
  }
}

export class EstimateUseCases {
  private readonly transaction: ICommercialTransaction;
  private locked = false;
  constructor(
    private readonly users: IUserRepository,
    private readonly opportunities: IOpportunityRepository,
    private readonly estimates: IEstimateRepository,
    projects: IProjectRepository,
    private readonly events: IEventEmitter,
    private readonly crypto: ISignatureCrypto,
    transaction?: ICommercialTransaction,
    private readonly gate?: ICooldownGate,
    finance?: ProjectFinanceRepository,
  ) {
    this.transaction =
      transaction ??
      new PassthroughCommercialTransaction({
        users,
        opportunities,
        estimates,
        projects,
        ...(finance ? { finance } : {}),
      });
  }
  private async mutate<T>(
    id: number,
    operation: (service: EstimateUseCases) => Promise<T>,
  ): Promise<T> {
    const events: DomainEvent[] = [];
    const result = await this.transaction.execute(async (repositories) => {
      const buffered: IEventEmitter = {
        emit: async (event) => {
          events.push(event);
        },
        subscribe: () => () => undefined,
      };
      const service = new EstimateUseCases(
        repositories.users,
        repositories.opportunities,
        repositories.estimates,
        repositories.projects,
        buffered,
        this.crypto,
        new PassthroughCommercialTransaction(repositories),
        this.gate,
        repositories.finance,
      );
      service.locked = true;
      return operation(service);
    }, id);
    for (const event of events) await this.events.emit(event);
    return result;
  }
  async publicList(actorId: number, query: { page?: number; limit?: number; search?: string; status?: string } = {}) {
    const actor = await this.users.findById(actorId);
    if (!actor?.activo) throw new ForbiddenError();
    if (!["admin", "cliente"].includes(actor.rol)) throw new ForbiddenError();
    const page = query.page ?? 0;
    if (!Number.isSafeInteger(page) || page < 0 || page > 100000) throw new ValidationError("Página no válida");
    const limit = query.limit ?? 20;
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 21) throw new ValidationError("Límite no válido");
    const requestedStatus = query.status ?? "";
    const all = await this.estimates.findPage({ ...(actor.rol === "cliente" ? { clientId: actor.id } : {}), page, limit, search: (query.search ?? "").trim().slice(0,200), status: requestedStatus });
    // A proposal does not belong to the client portal until the business has
    // explicitly moved it beyond the internal draft state. This keeps titles,
    // numbers and workflow state of work-in-progress private as well.
    const items =
      actor.rol === "admin"
        ? all
        : all.filter(
            (estimate) =>
              estimate.clienteId === actor.id &&
              !["borrador", "en_revision"].includes(estimate.estado),
          );
    const clientNames = actor.rol === "admin"
      ? new Map((await Promise.all([...new Set(items.map((item) => item.clienteId))]
          .map((id) => this.users.findById(id))))
          .filter((client): client is User => client?.rol === "cliente")
          .map((client) => [client.id, client.nombre]))
      : new Map([[actor.id, actor.nombre]]);
    return Promise.all(items.map((item) =>
      this.clientVisibleView(actor, item, clientNames.get(item.clienteId), true),
    ));
  }
  async publicGet(actorId: number, id: number) {
    const actor = await this.users.findById(actorId);
    if (!actor?.activo) throw new ForbiddenError();
    const estimate = await this.get(actorId, id);
    // Do not turn a known numeric identifier into a way of inspecting a
    // proposal that has not been shared with its owner yet.
    if (
      actor.rol === "cliente" &&
      ["borrador", "en_revision"].includes(estimate.estado)
    )
      throw new NotFoundError("Presupuesto");
    return this.clientVisibleView(
      actor,
      estimate,
      actor.rol === "cliente" ? actor.nombre : undefined,
    );
  }
  private async clientVisibleView(
    actor: User,
    estimate: Estimate,
    knownClientName?: string,
    isolateIntegrityFailure = false,
  ) {
    let view;
    if (actor.rol === "admin" && ["borrador", "en_revision"].includes(estimate.estado)) {
      view = this.draftPreview(estimate);
    } else {
      view = await this.publicView(estimate, undefined, isolateIntegrityFailure);
    }
    const clientName = knownClientName ??
      (await this.users.findById(estimate.clienteId))?.nombre ??
      "Cliente no disponible";
    return { ...view, clienteNombre: clientName };
  }
  async get(actorId: number, id: number) {
    const actor = await this.users.findById(actorId);
    if (!actor?.activo) throw new ForbiddenError();
    const estimate = await this.require(id);
    if (actor.rol !== "admin" && estimate.clienteId !== actor.id)
      throw new NotFoundError("Presupuesto");
    return estimate;
  }
  async adminDraft(actorId: number, id: number) {
    assertAdmin(await this.users.findById(actorId));
    return this.require(id);
  }
  async adminPreview(actorId: number, id: number) {
    const actor = await this.users.findById(actorId);
    assertAdmin(actor);
    const estimate = await this.require(id);
    return this.clientVisibleView(actor, estimate);
  }
  async create(
    actorId: number,
    opportunityId: number,
    draft: EstimateDraft,
    ctx: ClientContext,
  ) {
    return this.createInternal(actorId, opportunityId, draft, ctx, false);
  }
  async createShell(
    actorId: number,
    opportunityId: number,
    draft: EstimateDraft,
    ctx: ClientContext,
  ) {
    return this.createInternal(actorId, opportunityId, draft, ctx, true);
  }
  async duplicate(actorId: number, id: number, ctx: ClientContext) {
    assertAdmin(await this.users.findById(actorId));
    const source = await this.require(id);
    if (source.estado === "aceptado")
      throw new ConflictError("Un presupuesto convertido en obra no se puede duplicar en la oportunidad cerrada");
    const draft = duplicateEstimateDraft(source.borrador, () => crypto.randomUUID());
    return this.createInternal(actorId, source.oportunidadId, draft, ctx, true, source.id);
  }
  private async createInternal(
    actorId: number,
    opportunityId: number,
    draft: EstimateDraft,
    ctx: ClientContext,
    allowEmpty: boolean,
    sourceEstimateId?: number,
  ) {
    const actor = await this.users.findById(actorId);
    assertAdmin(actor);
    validateDraft(draft, { allowEmpty });
    const now = new Date();
    const number = createEstimateReference(now.getFullYear(), crypto.randomUUID());
    const saved = await this.transaction.execute(async ({ opportunities, estimates }) => {
      const opportunity = await opportunities.findById(opportunityId);
      if (!opportunity) throw new NotFoundError("Oportunidad");
      if (!opportunity.clienteId)
        throw new ConflictError(
          "Vincula un cliente a la oportunidad antes de crear la propuesta",
        );
      if (!canTransitionOpportunity(opportunity.estado, "en_estudio"))
        throw new ConflictError("La oportunidad está cerrada y no admite nuevas propuestas");
      const created = await estimates.save({
        oportunidadId: opportunityId,
        clienteId: opportunity.clienteId,
        numero: number,
        titulo: draft.titulo.trim(),
        estado: "borrador",
        versionActual: 1,
        borrador: draft,
        motivoRechazo: null,
        motivoAnulacion: null,
      });
      if (opportunity.estado !== "en_estudio")
        await opportunities.update(opportunity.id, { estado: "en_estudio" });
      return created;
    }, undefined, opportunityId);
    await this.events.emit({
      type: "EstimateCreated",
      eventId: crypto.randomUUID(),
      occurredAt: now,
      actorId: actor.id,
      actorName: actor.nombre,
      ip: ctx.ip,
      userAgent: ctx.userAgent,
      estimateId: saved.id,
      opportunityId,
      ...(sourceEstimateId === undefined ? {} : { sourceEstimateId }),
    });
    return saved;
  }
  async update(
    actorId: number,
    id: number,
    draft: EstimateDraft,
    expectedUpdatedAt: Date,
  ): Promise<Estimate> {
    if (!this.locked)
      return this.mutate(id, (service) => service.update(actorId, id, draft, expectedUpdatedAt));
    assertAdmin(await this.users.findById(actorId));
    const estimate = await this.require(id);
    if (estimate.estado !== "borrador" && estimate.estado !== "en_revision")
      throw new ConflictError(
        "Crea una nueva versión para modificar una propuesta enviada",
      );
    validateDraft(draft, { allowEmpty: true });
    return this.estimates.update(id, {
      titulo: draft.titulo.trim(),
      borrador: draft,
    }, expectedUpdatedAt);
  }
  async send(
    actorId: number,
    id: number,
    ctx: ClientContext,
  ): Promise<Estimate> {
    if (!this.locked)
      return this.mutate(id, (service) => service.send(actorId, id, ctx));
    const actor = await this.users.findById(actorId);
    assertAdmin(actor);
    const estimate = await this.require(id);
    if (estimate.estado !== "borrador" && estimate.estado !== "en_revision")
      throw new ConflictError("Solo se puede enviar un borrador");
    validateDraft(estimate.borrador);
    const sentAt = new Date();
    const version = await this.estimates.saveVersion({
      estimateId: id,
      version: estimate.versionActual,
      snapshot: publicSnapshot(withCurrentRounding(estimate.borrador)) as EstimateDraft,
      enviadoAt: sentAt,
      firmadoAt: null,
      firma: null,
    });
    const saved = await this.estimates.update(id, {
      estado: "enviado",
      motivoRechazo: null,
    });
    await this.events.emit({
      type: "EstimateSent",
      eventId: crypto.randomUUID(),
      occurredAt: sentAt,
      actorId: actor.id,
      actorName: actor.nombre,
      ip: ctx.ip,
      userAgent: ctx.userAgent,
      estimateId: id,
      version: version.version,
    });
    return saved;
  }
  async history(actorId: number, id: number) {
    const actor = await this.users.findById(actorId);
    if (!actor?.activo || !["admin", "cliente"].includes(actor.rol)) throw new ForbiddenError();
    const estimate = await this.get(actorId, id);
    if (
      actor.rol === "cliente" &&
      ["borrador", "en_revision"].includes(estimate.estado)
    ) throw new NotFoundError("Presupuesto");
    const versions = (await this.estimates.findVersions(id)).filter(version => version.enviadoAt !== null);
    const clientName = (await this.users.findById(estimate.clienteId))?.nombre ??
      "Cliente no disponible";
    return Promise.all(versions.map(async version => ({
      ...(await this.publicView({ ...estimate, titulo: version.snapshot.titulo, motivoRechazo: version.version === estimate.versionActual ? estimate.motivoRechazo : null, estado: version.version === estimate.versionActual ? estimate.estado : "sustituido" }, version)),
      clienteNombre: clientName,
    })));
  }
  async publicVersion(actorId: number, id: number, number: number) {
    const history = await this.history(actorId, id);
    const version = history.find(item => item.versionActual === number);
    if (!version) throw new NotFoundError("Versión publicada");
    return version;
  }
  async reject(
    actorId: number,
    id: number,
    motivo: string,
    ctx: ClientContext,
  ): Promise<Estimate> {
    if (!this.locked)
      return this.mutate(id, (service) =>
        service.reject(actorId, id, motivo, ctx),
      );
    const actor = await this.users.findById(actorId);
    const estimate = await this.require(id);
    if (!actor || actor.rol !== "cliente" || actor.id !== estimate.clienteId)
      throw new ForbiddenError();
    if (estimate.estado !== "enviado")
      throw new ConflictError(
        "Solo se puede solicitar cambios en una propuesta pendiente",
      );
    const text = typeof motivo === "string" ? motivo.trim() : "";
    if (text.length < 10 || text.length > 2_000)
      throw new ValidationError(
        "Explica los cambios solicitados (entre 10 y 2.000 caracteres)",
        "motivo",
      );
    const saved = await this.estimates.update(id, {
      estado: "rechazado",
      motivoRechazo: text,
    });
    await this.events.emit({
      type: "EstimateRejected",
      eventId: crypto.randomUUID(),
      occurredAt: new Date(),
      actorId: actor.id,
      actorName: actor.nombre,
      ip: ctx.ip,
      userAgent: ctx.userAgent,
      estimateId: id,
      motivo: text,
    });
    return saved;
  }
  async deleteDraft(actorId: number, id: number, expectedUpdatedAt: Date, ctx: ClientContext): Promise<void> {
    if (!this.locked) return this.mutate(id, service => service.deleteDraft(actorId, id, expectedUpdatedAt, ctx));
    const actor = await this.users.findById(actorId);
    assertAdmin(actor);
    const estimate = await this.require(id);
    const versions = await this.estimates.findVersions(id);
    if (!canPermanentlyDeleteEstimate(estimate.estado, versions.length))
      throw new ConflictError("Solo se puede eliminar definitivamente un borrador que nunca se ha publicado");
    await this.estimates.deleteDraft(id, expectedUpdatedAt);
    await this.events.emit({
      type: "EstimateDeleted", eventId: crypto.randomUUID(), occurredAt: new Date(),
      actorId: actor.id, actorName: actor.nombre, ip: ctx.ip, userAgent: ctx.userAgent,
      estimateId: id, opportunityId: estimate.oportunidadId,
    });
  }
  async cancel(actorId: number, id: number, motivo: string, expectedUpdatedAt: Date, ctx: ClientContext): Promise<Estimate> {
    if (!this.locked) return this.mutate(id, service => service.cancel(actorId, id, motivo, expectedUpdatedAt, ctx));
    const actor = await this.users.findById(actorId);
    assertAdmin(actor);
    const estimate = await this.require(id);
    const versions = await this.estimates.findVersions(id);
    if (!canAdministrativelyCancelEstimate(estimate.estado, versions.length))
      throw new ConflictError("Solo se puede anular una propuesta publicada que no esté firmada ni convertida en obra");
    const reason = typeof motivo === "string" ? motivo.trim() : "";
    if (reason.length < 10 || reason.length > 1_000)
      throw new ValidationError("Explica el motivo de la anulación (entre 10 y 1.000 caracteres)", "motivo");
    const saved = await this.estimates.update(id, {
      estado: "anulado", motivoAnulacion: reason,
    }, expectedUpdatedAt);
    await this.events.emit({
      type: "EstimateCancelled", eventId: crypto.randomUUID(), occurredAt: new Date(),
      actorId: actor.id, actorName: actor.nombre, ip: ctx.ip, userAgent: ctx.userAgent,
      estimateId: id, motivo: reason,
    });
    return saved;
  }
  async createRevision(actorId: number, id: number): Promise<Estimate> {
    if (!this.locked)
      return this.mutate(id, (service) => service.createRevision(actorId, id));
    assertAdmin(await this.users.findById(actorId));
    const estimate = await this.require(id);
    if (!["enviado", "rechazado", "caducado"].includes(estimate.estado))
      throw new ConflictError(
        "Solo se puede revisar una propuesta enviada, rechazada o caducada",
      );
    return this.estimates.update(id, {
      estado: "en_revision",
      versionActual: estimate.versionActual + 1,
    });
  }
  async sign(
    actorId: number,
    id: number,
    input: {
      password: string;
      canvasSignature: string;
      consentimiento: string;
      version?: number;
    },
    ctx: ClientContext,
  ): Promise<{ estimate: Estimate; hash: string; fechaFirma: Date }> {
    if (!this.locked)
      return this.mutate(id, (service) =>
        service.sign(actorId, id, input, ctx),
      );
    const actor = await this.users.findById(actorId);
    const estimate = await this.require(id);
    if (!actor || actor.rol !== "cliente" || actor.id !== estimate.clienteId)
      throw new ForbiddenError();
    if (estimate.estado !== "enviado")
      throw new ConflictError("La propuesta no está pendiente de firma");
    const opportunity = await this.opportunities.findById(estimate.oportunidadId);
    if (!opportunity) throw new NotFoundError("Oportunidad");
    if (!isOpenOpportunity(opportunity.estado))
      throw new ConflictError("La oportunidad ya no está abierta para aceptación");
    if (!input || input.version !== estimate.versionActual)
      throw new ConflictError(
        "La versión ha cambiado. Vuelve a abrir el presupuesto antes de firmar.",
      );
    if (
      typeof input.password !== "string" ||
      !input.password ||
      input.password.length > 200 ||
      typeof input.consentimiento !== "string" ||
      !input.consentimiento.trim() ||
      input.consentimiento.length > 4000 ||
      !validSignatureImage(input.canvasSignature)
    )
      throw new ValidationError(
        "Dibuja tu firma. La imagen debe contener un trazo visible y pesar menos de 500 KB.",
        "canvasSignature",
      );
    const current = (await this.estimates.findVersions(id)).find(
      (v) => v.version === estimate.versionActual,
    );
    if (!current || current.firmadoAt)
      throw new ConflictError("Esta versión no está disponible para firmar");
    if (isExpired(current.enviadoAt, current.snapshot.validezDias)) {
      throw new ConflictError(
        "La validez de esta propuesta ha terminado. Solicita una revisión.",
      );
    }
    if (this.gate && !(await this.gate.check(`estimate-sign:${actor.id}:${id}:${ctx.ip}`, ABUSE_LIMITS.estimateSignature.limit, ABUSE_LIMITS.estimateSignature.windowMs))) {
      throw new RateLimitError("Demasiados intentos de firma. Espera un minuto antes de volver a intentarlo");
    }
    const verified = await this.users.verifyPassword(
      actor.email.value,
      input.password,
    );
    if (!verified || verified.id !== actor.id)
      throw new ForbiddenError("No se ha podido verificar tu identidad");
    const now = new Date();
    const hash = await this.crypto.hashDocument(
      JSON.stringify({
        estimateId: estimate.id,
        version: current.version,
        snapshot: current.snapshot,
      }),
    );
    const token = await this.crypto.generateSignatureToken(
      estimate.id,
      actor.id,
      now.getTime(),
      hash.value,
    );
    const firma = {
      firmante: actor.nombre,
      email: actor.email.value,
      ip: ctx.ip,
      userAgent: ctx.userAgent,
      consentimiento: input.consentimiento.trim(),
      canvasSignature: input.canvasSignature,
      hash: hash.value,
      token,
      fechaFirma: now.toISOString(),
    };
    await this.estimates.signVersion(id, current.version, firma, now);
    const saved = await this.estimates.update(id, { estado: "firmado" });
    await this.events.emit({
      type: "EstimateSigned",
      eventId: crypto.randomUUID(),
      occurredAt: now,
      actorId: actor.id,
      actorName: actor.nombre,
      ip: ctx.ip,
      userAgent: ctx.userAgent,
      estimateId: id,
      hash: hash.value,
    });
    return { estimate: saved, hash: hash.value, fechaFirma: now };
  }
  async accept(
    actorId: number,
    id: number,
    ctx: ClientContext,
  ): Promise<Project> {
    if (!this.locked)
      return this.mutate(id, (service) => service.accept(actorId, id, ctx));
    const actor = await this.users.findById(actorId);
    assertAdmin(actor);
    const acceptedAt = new Date();
    const saved = await this.transaction.execute(
      async ({ users, estimates, opportunities, projects, finance }) => {
        const estimate = await estimates.findById(id);
        if (!estimate) throw new NotFoundError("Presupuesto");
        if (estimate.estado !== "firmado")
          throw new ConflictError(
            "Solo una propuesta firmada puede convertirse en proyecto",
          );
        const current = (await estimates.findVersions(id)).find(
          (version) => version.version === estimate.versionActual,
        );
        if (!current?.firmadoAt)
          throw new ConflictError("Falta la firma de la versión vigente");
        await this.verifySignedVersionIntegrity(estimate, current);
        const opportunity = await opportunities.findById(
          estimate.oportunidadId,
        );
        if (!opportunity) throw new NotFoundError("Oportunidad");
        if (!isOpenOpportunity(opportunity.estado))
          throw new ConflictError("La oportunidad ya no está abierta para conversión");
        const fiscalSnapshot = createFiscalSnapshot(
          current.snapshot.partidas,
          { type: "estimate", id: estimate.id, version: current.version },
          current.firmadoAt,
        );
        const planningDate = new Date();
        const project: Project = {
          id: 0,
          estimateId: estimate.id,
          nombre: estimate.titulo,
          descripcion: opportunity.descripcion,
          clienteId: estimate.clienteId,
          direccion: opportunity.direccion,
          tipo: opportunity.tipo,
          estado: "planificacion",
          progreso: Percentage.zero(),
          presupuesto: Money.of(fiscalSnapshot.baseAmount),
          fiscalSnapshots: [fiscalSnapshot],
          fechaInicio: planningDate,
          fechaFinPrevista: planningDate,
          profesionalesAsignados: [],
          hitos: createContractMilestones(
            current.snapshot.partidas,
            { type: "estimate", id: estimate.id, version: current.version },
            planningDate,
          ),
          createdAt: new Date(),
        };
        const created = await projects.save(project);
        if (finance) {
          const customer = await users.findById(estimate.clienteId);
          if (!customer || customer.rol !== "cliente") throw new ConflictError("El cliente del presupuesto ya no está disponible");
          await postClientReceivable(finance, {
            projectId: created.id, clientId: estimate.clienteId, clientName: customer.nombre,
            sourceType: "estimate", sourceId: `${estimate.id}:${current.version}`,
            baseCents: Math.round(fiscalSnapshot.baseAmount * 100), taxCents: Math.round(fiscalSnapshot.vatAmount * 100),
            grossCents: Math.round(fiscalSnapshot.totalAmount * 100), actorId: actor.id,
            occurredAt: acceptedAt.toISOString(),
          });
        }
        await estimates.update(id, { estado: "aceptado" });
        if (opportunity.estado !== "en_estudio")
          await opportunities.update(opportunity.id, { estado: "en_estudio" });
        await opportunities.update(opportunity.id, { estado: "ganada" });
        return created;
      },
      id,
    );
    await this.events.emit({
      type: "EstimateAccepted",
      eventId: crypto.randomUUID(),
      occurredAt: new Date(),
      actorId: actor.id,
      actorName: actor.nombre,
      ip: ctx.ip,
      userAgent: ctx.userAgent,
      estimateId: id,
      projectId: saved.id,
    });
    await this.events.emit({
      type: "ProjectCreated", eventId: crypto.randomUUID(), occurredAt: new Date(),
      actorId: actor.id, actorName: actor.nombre, ip: ctx.ip, userAgent: ctx.userAgent,
      projectId: saved.id, estimateId: id,
    });
    return saved;
  }
  private async require(id: number) {
    const estimate = await this.estimates.findById(id);
    if (!estimate) throw new NotFoundError("Presupuesto");
    return estimate;
  }
  private async publicView(estimate: Estimate, selectedVersion?: EstimateVersion, isolateIntegrityFailure = false) {
    const version = selectedVersion ??
      (await this.estimates.findVersions(estimate.id)).find(
        (v) => v.version === estimate.versionActual,
      ) ?? null;
    let integrityUnavailable = false;
    if (version?.firma) {
      try { await this.verifySignedVersionIntegrity(estimate, version); }
      catch (error) {
        if (!isolateIntegrityFailure || !(error instanceof ConflictError)) throw error;
        integrityUnavailable = true;
      }
    }
    const snapshot = version?.snapshot && !integrityUnavailable
      ? publicSnapshot(version.snapshot)
      : null;
    const totals = snapshot ? calculateEstimateTotals(snapshot.partidas) : null;
    const expired =
      snapshot && version
        ? isExpired(version.enviadoAt, snapshot.validezDias)
        : false;
    return {
      id: estimate.id,
      numero: estimate.numero,
      titulo: estimate.titulo,
      estado:
        expired && estimate.estado === "enviado" ? "caducado" : estimate.estado,
      versionActual: version?.version ?? estimate.versionActual,
      motivoRechazo: estimate.motivoRechazo,
      motivoAnulacion: estimate.motivoAnulacion ?? null,
      ...(integrityUnavailable ? { integrityUnavailable: true } : {}),
      createdAt: estimate.createdAt,
      updatedAt: estimate.updatedAt,
      propuesta: snapshot
        ? {
            ...snapshot,
            ...totals!,
            enviadoAt: version!.enviadoAt,
            expiresAt: version!.enviadoAt
              ? new Date(
                  version!.enviadoAt.getTime() +
                    snapshot.validezDias * 86_400_000,
                )
              : null,
            firmadoAt: version!.firmadoAt,
            hash:
              typeof version!.firma?.hash === "string"
                ? version!.firma.hash
                : null,
          }
        : null,
    };
  }
  private draftPreview(estimate: Estimate) {
    const snapshot = publicSnapshot(withCurrentRounding(estimate.borrador));
    const totals = calculateEstimateTotals(snapshot.partidas);
    return {
      id: estimate.id,
      numero: estimate.numero,
      titulo: estimate.titulo,
      estado: estimate.estado,
      versionActual: estimate.versionActual,
      motivoRechazo: estimate.motivoRechazo,
      motivoAnulacion: estimate.motivoAnulacion ?? null,
      createdAt: estimate.createdAt,
      updatedAt: estimate.updatedAt,
      propuesta: {
        ...snapshot,
        ...totals,
        enviadoAt: null,
        expiresAt: null,
        firmadoAt: null,
        hash: null,
      },
    };
  }
  private async verifySignedVersionIntegrity(estimate: Estimate, version: EstimateVersion) {
    await verifySignedEstimateVersion(this.crypto, estimate, version);
  }
}

export class ChangeOrderUseCases {
  constructor(
    private readonly users: IUserRepository,
    private readonly projects: IProjectRepository,
    private readonly changes: IChangeOrderRepository,
    private readonly gate?: ICooldownGate,
    private readonly events?: IEventEmitter,
    private readonly finance?: import("./project-finance.ports.js").ProjectFinanceStore,
  ) {}
  async edit(actorId: number, projectId: number, id: number, payload: EstimateDraft, expectedRevision: number) {
    assertAdmin(await this.users.findById(actorId));
    const project = await this.projects.findById(projectId);
    if (!project) throw new NotFoundError("Proyecto");
    if (project.archivedAt) throw new ConflictError("La obra está archivada y es de solo lectura");
    const validatedPayload = validateChangeOrderDraft(project, payload, true);
    const order = (await this.changes.findByProject(projectId)).find(item => item.id === id);
    if (!order) throw new NotFoundError("Orden de cambio");
    if (order.estado !== "borrador") throw new ConflictError("Una orden publicada no se puede modificar");
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) throw new ValidationError("Versión de orden no válida");
    return this.changes.update(id, { payload: validatedPayload }, expectedRevision);
  }
  async transition(actorId: number, projectId: number, id: number, next: string, password: string | undefined, expectedRevision: number) {
    const actor = await this.users.findById(actorId);
    if (!actor?.activo) throw new ForbiddenError();
    const project = await this.projects.findById(projectId);
    if (!project) throw new NotFoundError("Proyecto");
    if (project.archivedAt) throw new ConflictError("La obra está archivada y es de solo lectura");
    const order = (await this.changes.findByProject(projectId)).find(item => item.id === id);
    if (!order) throw new NotFoundError("Orden de cambio");
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) throw new ValidationError("Versión de orden no válida");
    if (order.revision !== expectedRevision) throw new ConflictError("La orden ha cambiado. Actualiza los datos antes de continuar.");
    if (next === "enviado") {
      assertAdmin(actor);
      validateChangeOrderDraft(project, order.payload);
      const saved = await this.changes.transition(id, projectId, "borrador", "enviado", actor.id, expectedRevision);
      await this.events?.emit({ type: "ChangeOrderSent", eventId: crypto.randomUUID(), occurredAt: new Date(), actorId: actor.id, actorName: actor.nombre, projectId, changeOrderId: id });
      return saved;
    }
    if (!["aprobado", "rechazado"].includes(next)) throw new ValidationError("Acción no válida");
    if (actor.rol !== "cliente" || project.clienteId !== actor.id) throw new ForbiddenError();
    if (next === "aprobado") validateChangeOrderDraft(project, order.payload);
    if (this.gate && !(await this.gate.check(`change-decision:${actorId}`, ABUSE_LIMITS.changeDecision.limit, ABUSE_LIMITS.changeDecision.windowMs))) throw new ForbiddenError("Espera un minuto antes de volver a intentarlo");
    if (typeof password !== "string" || password.length > 72 || !(await this.users.verifyPassword(actor.email.value, password))) throw new ForbiddenError("Confirma tu contraseña para registrar la decisión");
    const decided = await this.changes.transition(id, projectId, "enviado", next as "aprobado" | "rechazado", actor.id, expectedRevision);
    if (next === "aprobado" && this.finance) {
      const isDeduction = decided.payload.scopeAdjustment?.type === "deduction";
      const fiscalSnapshot = createFiscalSnapshot(decided.payload.partidas, { type: "change_order", id: decided.id }, decided.aprobadoAt!, isDeduction ? "decrease" : "increase");
      await this.finance.transaction(repository => (isDeduction ? postClientCredit : postClientReceivable)(repository, {
        projectId, clientId: actor.id, clientName: actor.nombre,
        sourceType: "change_order", sourceId: String(decided.id),
        baseCents: Math.round(fiscalSnapshot.baseAmount * 100), taxCents: Math.round(fiscalSnapshot.vatAmount * 100),
        grossCents: Math.round(fiscalSnapshot.totalAmount * 100), actorId: actor.id,
        occurredAt: decided.aprobadoAt!.toISOString(),
      }));
    }
    return (await this.list(actorId, projectId)).find(item => item.id === id)!;
  }
  async list(
    actorId: number,
    projectId: number,
  ): Promise<Array<ChangeOrder | PublicChangeOrder>> {
    const actor = await this.users.findById(actorId);
    if (!actor?.activo) throw new ForbiddenError();
    const project = await this.projects.findById(projectId);
    if (!project || (actor.rol !== "admin" && (project.clienteId !== actor.id || Boolean(project.archivedAt))))
      throw new NotFoundError("Proyecto");

    const orders = await this.changes.findByProject(projectId);
    if (actor.rol === "admin") return orders;

    // Change orders follow the same boundary as estimates: a client receives
    // only an explicitly sent decision and never the internal draft payload.
    const visibleOrders = orders.filter(
      (order): order is ChangeOrder & { estado: PublicChangeOrder["estado"] } =>
        isClientVisibleChangeStatus(order.estado),
    );
    return visibleOrders.map((order) => ({
      id: order.id,
      revision: order.revision,
      projectId: order.projectId,
      numero: order.numero,
      estado: order.estado,
      propuesta: publicSnapshot(order.payload),
      aprobadoAt: order.aprobadoAt,
      createdAt: order.createdAt,
    }));
  }
  async create(actorId: number, projectId: number, payload: EstimateDraft) {
    assertAdmin(await this.users.findById(actorId));
    const project = await this.projects.findById(projectId);
    if (!project)
      throw new NotFoundError("Proyecto");
    if (project.archivedAt) throw new ConflictError("La obra está archivada y es de solo lectura");
    const validatedPayload = validateChangeOrderDraft(project, payload, true);
    return this.changes.save({
      projectId,
      numero: `OC-${crypto.randomUUID()}`,
      estado: "borrador",
      payload: validatedPayload,
      aprobadoAt: null,
      revision: 0,
    });
  }
}
