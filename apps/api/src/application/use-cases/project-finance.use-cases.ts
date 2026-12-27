import {
  calculateCashAllocation,
  calculateCompanyCashTotals,
  calculateCashBoxBalance,
  calculateBankBalance,
  canAssignToBankAccount,
  treasuryTransferIssue,
  treasuryBalanceCheckIssue,
  treasuryBalanceDifference,
  type TreasuryTransferInput,
  canAssignToCashBox,
  canRecordDocumentPayment,
  compareProjectCosts,
  calculateProjectFinancialSummary,
  reconcileHistoricalFinancialSummary,
  canTransitionCashMovement,
  canDiscardCashMovement,
  canTransitionFinancialDocument,
  canDiscardFinancialDocument,
  canDiscardCostPlanEntry,
  canEditCostPlanEntry,
  canEditFinancialPartyKind,
  isFinancialPartyUserLinkValid,
  isHistoricalCashPartyEligible,
  canTransitionCostPlanEntry,
  isFinancialObligationClassificationValid,
  canCreateProjectReceivable,
  isCashDirectionValidForParty,
  isCashDateRealized,
  isCostPlanClassificationValid,
  calculateCostPlanLine,
  COST_PLAN_MEASUREMENT_UNITS,
  isCostPlanDateRangeValid,
  fiscalPolicyAt,
  FINANCIAL_ATTACHMENT_KINDS,
  isFinancialAttachmentTargetValid,
  historicalImportOriginIsValid,
  createHistoricalProject,
  historicalProjectKey,
  readHistoricalProjectScope,
  readHistoricalProjectParts,
  expenseImportIssues,
  historicalExpenseDraftAmounts,
  historicalCashMatchAmount,
  historicalCashDraft,
  HISTORICAL_CASH_SUPPORT_MIN_LENGTH,
  type HistoricalImportDetails,
  type CashDirection,
  type CashMethod,
  type CostPlanEntryKind,
  type CostPlanMeasurementUnit,
  type FinancialDirection,
  type FinancialPartyKind,
  type FinancialSourceType,
  type FinancialAttachmentKind,
  type FinancialAttachmentTargetType,
} from "@reformapro/domain";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "@reformapro/domain/errors";
import type { IProjectRepository, IUserRepository } from "@reformapro/domain/repositories";
import type { IChangeOrderRepository, IEstimateRepository } from "@reformapro/domain/repositories";
import type { ISignatureCrypto } from "../../infrastructure/crypto/crypto.service.js";
import type { ProjectFinanceRepository, ProjectFinanceStore } from "./project-finance.ports.js";
import { createFiscalSnapshot } from "@reformapro/domain";
import { verifySignedEstimateVersion } from "./estimate-signature.js";
import type { IFileRepository } from "./file.use-cases.js";

export interface ClientReceivableInput {
  projectId: number;
  clientId: number;
  clientName: string;
  sourceType: "estimate" | "change_order";
  sourceId: string;
  baseCents: number;
  taxCents: number;
  grossCents: number;
  actorId: number;
  occurredAt: string;
  newId?: () => string;
}

export interface ContractCoverageDocument {
  sourceType: "estimate" | "change_order";
  sourceId: string;
  label: string;
  direction: "receivable" | "payable";
  baseCents: number;
  taxCents: number;
  grossCents: number;
  occurredAt: string;
  status: "missing" | "registered";
}

export interface ContractCoverage {
  projectId: number;
  projectRevision: number;
  status: "complete" | "incomplete" | "blocked";
  missingCount: number;
  registeredCount: number;
  blockingReason: string | null;
  documents: ContractCoverageDocument[];
}

export async function postClientReceivable(repository: ProjectFinanceRepository, input: ClientReceivableInput) {
  if (input.grossCents === 0 && input.baseCents === 0 && input.taxCents === 0) return null;
  const createId = input.newId ?? (() => crypto.randomUUID());
  const party = await repository.partyByUser(input.clientId) ?? await repository.addParty({
    id: createId(), kind: "client", userId: input.clientId, name: input.clientName,
  });
  const obligation = await repository.addObligation({
    id: createId(), projectId: input.projectId, partyId: party.id, direction: "receivable",
    sourceType: input.sourceType, sourceId: input.sourceId, currency: "EUR",
    baseCents: input.baseCents, taxCents: input.taxCents, grossCents: input.grossCents,
    status: "draft", createdBy: input.actorId,
  });
  return obligation.status === "draft"
    ? repository.transitionObligation(obligation.id, obligation.revision, "posted", input.occurredAt)
    : obligation;
}

export async function postClientCredit(repository: ProjectFinanceRepository, input: ClientReceivableInput) {
  if (input.grossCents === 0 && input.baseCents === 0 && input.taxCents === 0) return null;
  const createId = input.newId ?? (() => crypto.randomUUID());
  const party = await repository.partyByUser(input.clientId) ?? await repository.addParty({
    id: createId(), kind: "client", userId: input.clientId, name: input.clientName,
  });
  const obligation = await repository.addObligation({
    id: createId(), projectId: input.projectId, partyId: party.id, direction: "payable",
    sourceType: "change_order", sourceId: input.sourceId, currency: "EUR",
    baseCents: input.baseCents, taxCents: input.taxCents, grossCents: input.grossCents,
    status: "draft", createdBy: input.actorId,
  });
  return obligation.status === "draft"
    ? repository.transitionObligation(obligation.id, obligation.revision, "posted", input.occurredAt)
    : obligation;
}

const PARTY_KINDS: readonly FinancialPartyKind[] = ["client", "supplier", "professional", "other"];
const FINANCIAL_DIRECTIONS: readonly FinancialDirection[] = ["receivable", "payable"];
const CASH_DIRECTIONS: readonly CashDirection[] = ["inflow", "outflow"];
// Técnica. Acota el historial que se puede cotejar de forma íntegra. Vigente 2026-12-27. Revisar 2027-03-27.
const historicalAllocationLimit = 100;
const SOURCE_TYPES: readonly FinancialSourceType[] = ["estimate", "change_order", "supplier_invoice", "expense_receipt", "work_entry", "opening_balance", "service_receivable"];
const CASH_METHODS: readonly CashMethod[] = ["transfer", "cash", "card", "direct_debit", "other"];
const DOCUMENT_STATUSES = ["draft", "posted", "voided"] as const;
const MOVEMENT_STATUSES = ["draft", "confirmed", "reversed"] as const;
const COST_PLAN_KINDS: readonly CostPlanEntryKind[] = ["budget", "commitment"];
const COST_PLAN_UNITS: readonly CostPlanMeasurementUnit[] = COST_PLAN_MEASUREMENT_UNITS;
const COST_PLAN_STATUSES = ["draft", "approved", "cancelled"] as const;
const COST_PLAN_VERSION_STATUSES = ["draft", "approved", "superseded", "cancelled"] as const;
const PARTY_PAGE_STATUSES = ["active", "archived", "all"] as const;
const FINANCIAL_ATTACHMENT_TARGETS: readonly FinancialAttachmentTargetType[] = ["cost_plan_entry", "obligation"];

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new ValidationError("Datos financieros inválidos");
  return value as Record<string, unknown>;
}
function positiveId(value: unknown, field = "id"): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1) throw new ValidationError("Identificador inválido", field);
  return value;
}
function cents(value: unknown, field: string, allowZero = true): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < (allowZero ? 0 : 1)) throw new ValidationError("Importe inválido", field);
  return value;
}
function revision(value: unknown): number {
  return positiveId(value, "expectedRevision");
}
function uuid(value: unknown, field = "id"): string {
  if (typeof value !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)) throw new ValidationError("Identificador financiero inválido", field);
  return value;
}
function text(value: unknown, field: string, max: number, min = 1): string {
  if (typeof value !== "string") throw new ValidationError("Texto inválido", field);
  const normalized = value.trim();
  if (normalized.length < min || normalized.length > max) throw new ValidationError("Texto inválido", field);
  return normalized;
}
function optionalDateOnly(value: unknown, field: string): string | null {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string") throw new ValidationError("Fecha prevista inválida", field);
  return value.trim();
}
function optionalText(value: unknown, field: string, max: number): string | null {
  if (value == null || value === "") return null;
  return text(value, field, max);
}
function enumValue<T extends string>(value: unknown, values: readonly T[], field: string): T {
  if (typeof value !== "string" || !values.includes(value as T)) throw new ValidationError("Valor financiero inválido", field);
  return value as T;
}
function localDate(value: unknown, field = "occurredOn"): string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith("0000-")) throw new ValidationError("Fecha inválida", field);
  const parsed = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) throw new ValidationError("Fecha inválida", field);
  return value;
}
function costPlanDetails(value: Record<string, unknown>, kind: CostPlanEntryKind, at: Date, allowUnspecifiedVat = false) {
  const partyId = optionalUuid(value.partyId, "partyId") ?? null;
  if (!isCostPlanClassificationValid(kind, partyId)) throw new ValidationError("El presupuesto no lleva contraparte y el compromiso sí la requiere", "partyId");
  const category = text(value.category, "category", 120);
  const description = text(value.description, "description", 500);
  const usesDetailedComposition = value.quantityMilli !== undefined || value.measurementUnit !== undefined || value.unitPriceCents !== undefined || value.vatRate !== undefined;
  let quantityMilli: number;
  let measurementUnit: CostPlanMeasurementUnit;
  let unitPriceCents: number;
  let vatRateBasisPoints: number | null;
  let amountCents: number;
  if (usesDetailedComposition) {
    quantityMilli = positiveId(value.quantityMilli, "quantityMilli");
    measurementUnit = enumValue(value.measurementUnit, COST_PLAN_UNITS, "measurementUnit");
    unitPriceCents = cents(value.unitPriceCents, "unitPriceCents", false);
    const vatRate = value.vatRate;
    const fiscalPolicy = fiscalPolicyAt(at);
    if (!(allowUnspecifiedVat && vatRate === null) && (typeof vatRate !== "number" || !fiscalPolicy.selectableVatRates.includes(vatRate))) throw new ValidationError("Selecciona un IVA vigente", "vatRate");
    vatRateBasisPoints = typeof vatRate === "number" ? vatRate * 100 : null;
    try { amountCents = calculateCostPlanLine(quantityMilli, unitPriceCents, vatRateBasisPoints ?? 0).amountCents; }
    catch { throw new ValidationError("Cantidad o precio unitario inválidos", "quantityMilli"); }
    if (value.amountCents !== undefined && value.amountCents !== amountCents) throw new ValidationError("El importe no coincide con cantidad y precio unitario", "amountCents");
  } else {
    amountCents = cents(value.amountCents, "amountCents", false);
    quantityMilli = 1000;
    measurementUnit = "global";
    unitPriceCents = amountCents;
    vatRateBasisPoints = null;
  }
  const plannedStartOn = optionalDateOnly(value.plannedStartOn, "plannedStartOn");
  const plannedEndOn = optionalDateOnly(value.plannedEndOn, "plannedEndOn");
  if (!isCostPlanDateRangeValid(plannedStartOn, plannedEndOn)) throw new ValidationError("Las fechas previstas no son coherentes", "plannedEndOn");
  return { partyId, category, description, quantityMilli, measurementUnit, unitPriceCents, amountCents, vatRateBasisPoints, plannedStartOn, plannedEndOn };
}

function page(value: unknown): number {
  if (value == null || value === "") return 1;
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > 100_000) throw new ValidationError("Página inválida", "page");
  return parsed;
}
function limit(value: unknown): number {
  if (value == null || value === "") return 20;
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > 50) throw new ValidationError("Tamaño de página inválido", "limit");
  return parsed;
}
function search(value: unknown): string {
  if (value == null) return "";
  if (typeof value !== "string") throw new ValidationError("Búsqueda inválida", "search");
  return value.trim().slice(0, 100);
}
function optionalEnum<T extends string>(value: unknown, values: readonly T[], field: string): T | undefined {
  return value == null || value === "" ? undefined : enumValue(value, values, field);
}
function optionalUuid(value: unknown, field: string): string | undefined {
  return value == null || value === "" ? undefined : uuid(value, field);
}
function optionalBoolean(value: unknown, field: string): boolean | undefined {
  if (value == null || value === "") return undefined;
  if (typeof value !== "boolean") throw new ValidationError("Indicador inválido", field);
  return value;
}

export class ProjectFinanceUseCases {
  constructor(
    private readonly users: IUserRepository,
    private readonly projects: IProjectRepository,
    private readonly store: ProjectFinanceStore,
    private readonly newId: () => string,
    private readonly clock = () => new Date(),
    private readonly estimates?: IEstimateRepository,
    private readonly changes?: IChangeOrderRepository,
    private readonly signatureCrypto?: ISignatureCrypto,
    private readonly files?: Pick<IFileRepository, "findById">,
  ) {}

  private async admin(id: number) {
    const user = await this.users.findById(positiveId(id, "actorId"));
    if (!user?.activo || user.rol !== "admin") throw new ForbiddenError();
    return user;
  }
  private now(): string { return this.clock().toISOString(); }
  async createHistoricalImportProject(actorId: number, source: unknown) {
    await this.admin(actorId);
    const candidate = createHistoricalProject(source, this.clock());
    const projects = await this.projects.findAll();
    const matching = projects.filter(project => !project.archivedAt &&
      (project.historicalImportKey === candidate.historicalImportKey || historicalProjectKey(project.nombre) === candidate.historicalImportKey));
    if (matching.length > 1) throw new ConflictError("Hay varias obras con ese nombre. Selecciona la que corresponda.");
    if (matching[0]) return matching[0];
    if (projects.some(project => project.archivedAt &&
      (project.historicalImportKey === candidate.historicalImportKey || historicalProjectKey(project.nombre) === candidate.historicalImportKey)))
      throw new ConflictError("Ya existe una obra archivada con ese nombre. Revisa su ficha antes de importar.");
    const project = await this.projects.saveHistorical(candidate);
    if (project.archivedAt) throw new ConflictError("La obra histórica está archivada");
    return project;
  }
  private async activeProject(id: number) {
    const project = await this.projects.findById(positiveId(id, "projectId"));
    if (!project) throw new NotFoundError("Obra");
    if (project.archivedAt) throw new ConflictError("La obra está archivada");
    return project;
  }

  async importHistoricalProjectSheet(actorId: number, input: unknown) {
    await this.admin(actorId);
    const value = record(input);
    if (value.confirm !== true) throw new ValidationError("Confirma la importación de la hoja histórica");
    const project = await this.activeProject(positiveId(value.projectId, "projectId"));
    const source = text(value.source, "source", 200);
    const sourceKey = historicalProjectKey(source);
    if (project.historicalImportKey !== sourceKey &&
      !(await this.store.historicalImportRows(project.id)).some(row => historicalProjectKey(row.details.project) === sourceKey))
      throw new ConflictError("La obra de origen debe coincidir con la ficha histórica o con sus apuntes importados");
    const kind = enumValue(value.kind, ["scope", "parts"] as const, "kind");
    const csv = text(value.csv, "csv", 350_000);
    const current = project.historicalAccounting ?? {};
    let updated: typeof current;
    try {
      updated = kind === "scope" ? { ...current, scope: readHistoricalProjectScope(csv, source) } :
        { ...current, parts: readHistoricalProjectParts(csv, source) };
    } catch (error) {
      throw new ValidationError(error instanceof Error ? error.message : "La hoja histórica no es válida");
    }
    const sameSheet = kind === "scope"
      ? current.scope && updated.scope && Object.entries(updated.scope).every(([key, item]) => current.scope?.[key as keyof typeof updated.scope] === item)
      : current.parts?.length === updated.parts?.length && updated.parts?.every((part, index) =>
        Object.entries(part).every(([key, item]) => current.parts?.[index]?.[key as keyof typeof part] === item));
    if (sameSheet) return project;
    if (current[kind]) throw new ConflictError("Ya hay una hoja histórica distinta guardada para esta obra");
    return this.projects.update(project.id, { historicalAccounting: updated }, project.revision ?? 0);
  }

  private async contractCoverageWith(repository: ProjectFinanceRepository, actorId: number, projectId: number): Promise<ContractCoverage> {
    await this.admin(actorId);
    const project = await this.activeProject(projectId);
    const blocked = (reason: string): ContractCoverage => ({
      projectId,
      projectRevision: project.revision ?? 0,
      status: "blocked",
      missingCount: 0,
      registeredCount: 0,
      blockingReason: reason,
      documents: [],
    });
    if (project.estimateId === null || project.clienteId === null) return blocked("Esta obra no tiene presupuesto contractual vinculado.");
    if (!this.estimates || !this.changes || !this.signatureCrypto) throw new ConflictError("La regularización contractual no está configurada");
    const estimate = await this.estimates.findById(project.estimateId);
    if (!estimate || estimate.clienteId !== project.clienteId || estimate.estado !== "aceptado") {
      throw new ConflictError("La obra no conserva un presupuesto aceptado coherente");
    }
    const version = (await this.estimates.findVersions(estimate.id)).find(item => item.version === estimate.versionActual);
    if (!version?.firmadoAt || !version.firma) throw new ConflictError("La versión contractual firmada no está disponible");
    await verifySignedEstimateVersion(this.signatureCrypto, estimate, version);
    const client = await this.users.findById(project.clienteId);
    if (!client || client.rol !== "cliente") throw new ConflictError("El cliente contractual ya no está disponible");
    const party = await repository.partyByUser(client.id);
    if (party && await repository.hasManualOpeningBalance(projectId, party.id)) {
      return blocked("Existe un saldo inicial manual para este cliente y obra. Debe revisarse antes de reconstruir el contrato.");
    }
    if (!Array.isArray(version.snapshot?.partidas)) return blocked("La versión contractual utiliza un formato histórico que requiere revisión manual.");
    const initial = createFiscalSnapshot(version.snapshot.partidas, { type: "estimate", id: estimate.id, version: version.version }, version.firmadoAt);
    const expected: Omit<ContractCoverageDocument, "status">[] = [{
      sourceType: "estimate", sourceId: `${estimate.id}:${version.version}`, label: `Presupuesto ${estimate.numero} · versión ${version.version}`,
      direction: "receivable", baseCents: Math.round(initial.baseAmount * 100), taxCents: Math.round(initial.vatAmount * 100), grossCents: Math.round(initial.totalAmount * 100), occurredAt: version.firmadoAt.toISOString(),
    }];
    const approvedChanges = (await this.changes.findByProject(projectId)).filter(item => item.estado === "aprobado" && item.aprobadoAt);
    for (const order of approvedChanges) {
      const deduction = order.payload.scopeAdjustment?.type === "deduction";
      const snapshot = createFiscalSnapshot(order.payload.partidas, { type: "change_order", id: order.id }, order.aprobadoAt!, deduction ? "decrease" : "increase");
      expected.push({ sourceType: "change_order", sourceId: String(order.id), label: `${deduction ? "Reducción" : "Ampliación"} ${order.numero}`,
        direction: deduction ? "payable" : "receivable", baseCents: Math.round(snapshot.baseAmount * 100), taxCents: Math.round(snapshot.vatAmount * 100), grossCents: Math.round(snapshot.totalAmount * 100), occurredAt: order.aprobadoAt!.toISOString() });
    }
    const expectedContractBaseCents = expected.reduce((total, item) => total + (item.direction === "receivable" ? item.baseCents : -item.baseCents), 0);
    if (!Number.isSafeInteger(expectedContractBaseCents) || expected.some(item => !Number.isSafeInteger(item.taxCents) || !Number.isSafeInteger(item.grossCents)))
      return blocked("Alguna partida contractual histórica no contiene importes o impuestos válidos. Requiere revisión manual.");
    if (expectedContractBaseCents !== Math.round(project.presupuesto.amount * 100))
      return blocked("El importe vigente de la obra no coincide con el presupuesto firmado y sus cambios aprobados. Requiere revisión manual.");
    for (const snapshot of project.fiscalSnapshots ?? []) {
      const source = (snapshot as { source?: { type?: unknown; id?: unknown; version?: unknown } }).source;
      if (!source || !["estimate", "change_order"].includes(String(source.type)) || !Number.isSafeInteger(source.id))
        return blocked("El histórico fiscal de la obra utiliza un formato antiguo que requiere revisión manual.");
      if (source.type === "estimate" && !Number.isSafeInteger(source.version))
        return blocked("El histórico fiscal no identifica la versión aceptada del presupuesto. Requiere revisión manual.");
      const sourceId = source.type === "estimate" ? `${source.id}:${source.version}` : String(source.id);
      const matching = expected.find(item => item.sourceType === source.type && item.sourceId === sourceId);
      if (matching && (matching.baseCents !== Math.round(snapshot.baseAmount * 100) || matching.taxCents !== Math.round(snapshot.vatAmount * 100) || matching.grossCents !== Math.round(snapshot.totalAmount * 100))) {
        return blocked(`El histórico fiscal de ${matching.label} no coincide con su documento de origen. Requiere revisión manual.`);
      }
    }
    const documents: ContractCoverageDocument[] = [];
    for (const document of expected) {
      if (document.grossCents === 0 && document.baseCents === 0 && document.taxCents === 0) continue;
      const existing = party ? await repository.obligationBySource(party.id, document.sourceType, document.sourceId) : null;
      if (existing && (existing.projectId !== projectId || existing.direction !== document.direction || existing.baseCents !== document.baseCents || existing.taxCents !== document.taxCents || existing.grossCents !== document.grossCents || existing.status !== "posted")) {
        throw new ConflictError(`El documento ${document.label} ya existe con datos distintos o sin contabilizar`);
      }
      documents.push({ ...document, status: existing ? "registered" : "missing" });
    }
    const missingCount = documents.filter(item => item.status === "missing").length;
    return { projectId, projectRevision: project.revision ?? 0, status: missingCount ? "incomplete" : "complete", missingCount,
      registeredCount: documents.length - missingCount, blockingReason: null, documents };
  }

  async contractCoverage(actorId: number, projectId: number) {
    return this.contractCoverageWith(this.store, actorId, positiveId(projectId, "projectId"));
  }

  async regularizeContract(actorId: number, projectId: number, input: unknown) {
    const value = record(input);
    if (value.confirm !== true) throw new ValidationError("Debes confirmar expresamente la regularización", "confirm");
    const expectedRevision = typeof value.expectedProjectRevision === "number" ? value.expectedProjectRevision : NaN;
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) throw new ValidationError("Versión de obra no válida", "expectedProjectRevision");
    const preview = await this.contractCoverage(actorId, projectId);
    if (preview.projectRevision !== expectedRevision) throw new ConflictError("La obra ha cambiado. Actualiza los datos antes de continuar.");
    if (preview.status === "blocked") throw new ConflictError(preview.blockingReason ?? "La regularización requiere revisión manual");
    if (preview.missingCount === 0) return preview;
    const actor = await this.admin(actorId);
    const project = await this.activeProject(projectId);
    const client = project.clienteId === null ? null : await this.users.findById(project.clienteId);
    if (!client || client.rol !== "cliente") throw new ConflictError("El cliente contractual ya no está disponible");
    await this.store.transaction(async repository => {
      const current = await this.contractCoverageWith(repository, actorId, projectId);
      if (current.projectRevision !== expectedRevision || current.status === "blocked") throw new ConflictError("La situación contractual ha cambiado; revisa de nuevo la vista previa");
      for (const document of current.documents.filter(item => item.status === "missing")) {
        const post = document.direction === "payable" ? postClientCredit : postClientReceivable;
        await post(repository, { projectId, clientId: client.id, clientName: client.nombre, sourceType: document.sourceType,
          sourceId: document.sourceId, baseCents: document.baseCents, taxCents: document.taxCents, grossCents: document.grossCents,
          actorId: actor.id, occurredAt: document.occurredAt, newId: this.newId });
      }
    });
    return this.contractCoverage(actorId, projectId);
  }

  async listParties(actorId: number, input: unknown) {
    await this.admin(actorId);
    const value = record(input);
    const kind = optionalEnum(value.kind, PARTY_KINDS, "kind");
    return this.store.listParties({
      page: page(value.page), limit: limit(value.limit), search: search(value.search),
      ...(kind ? { kind } : {}),
      status: optionalEnum(value.status, PARTY_PAGE_STATUSES, "status") ?? "active",
    });
  }

  async getParty(actorId: number, id: string) {
    await this.admin(actorId);
    const party = await this.store.party(uuid(id, "partyId"));
    if (!party) throw new NotFoundError("Contraparte financiera");
    return party;
  }

  async listObligations(actorId: number, input: unknown) {
    await this.admin(actorId);
    const value = record(input);
    const projectId = value.projectId == null || value.projectId === "" ? undefined : positiveId(typeof value.projectId === "string" ? Number(value.projectId) : value.projectId, "projectId");
    if (projectId !== undefined && !(await this.projects.findById(projectId))) throw new NotFoundError("Obra");
    const partyId = optionalUuid(value.partyId, "partyId");
    const obligationId = optionalUuid(value.obligationId, "obligationId");
    const direction = optionalEnum(value.direction, FINANCIAL_DIRECTIONS, "direction");
    const pendingOnly = optionalEnum(value.pendingOnly, ["true", "false"], "pendingOnly") === "true";
    const status = optionalEnum(value.status, DOCUMENT_STATUSES, "status");
    return this.store.listObligations({
      page: page(value.page), limit: limit(value.limit), search: search(value.search),
      ...(projectId !== undefined ? { projectId } : {}), ...(partyId ? { partyId } : {}), ...(obligationId ? { obligationId } : {}),
      ...(direction ? { direction } : {}), ...(status ? { status } : {}), ...(pendingOnly ? { pendingOnly } : {}),
    });
  }

  async recordDueDate(actorId: number, id: string, input: unknown) {
    await this.admin(actorId);
    const value = record(input);
    const projectId = positiveId(value.projectId, "projectId");
    const expected = value.expectedRevision === 0 ? 0 : revision(value.expectedRevision);
    const dueOn = value.dueOn === null ? null : localDate(value.dueOn, "dueOn");
    await this.activeProject(projectId);
    await this.store.recordDueDate({ id: uuid(id), projectId, revision: expected, dueOn, actorId });
  }

  async listMovements(actorId: number, input: unknown) {
    await this.admin(actorId);
    const value = record(input);
    const partyId = optionalUuid(value.partyId, "partyId");
    const movementId = optionalUuid(value.movementId, "movementId");
    const direction = optionalEnum(value.direction, CASH_DIRECTIONS, "direction");
    const status = optionalEnum(value.status, MOVEMENT_STATUSES, "status");
    const unallocatedOnly = optionalBoolean(value.unallocatedOnly, "unallocatedOnly");
    return this.store.listMovements({
      page: page(value.page), limit: limit(value.limit), search: search(value.search),
      ...(partyId ? { partyId } : {}), ...(movementId ? { movementId } : {}), ...(direction ? { direction } : {}),
      ...(status ? { status } : {}), ...(unallocatedOnly !== undefined ? { unallocatedOnly } : {}),
    });
  }

  async companyCashTotals(actorId: number) {
    await this.admin(actorId);
    const { confirmedReceiptsCents, confirmedPaymentsCents } = await this.store.companyCashTotalsInput();
    return calculateCompanyCashTotals(confirmedReceiptsCents, confirmedPaymentsCents);
  }

  async cashBox(actorId: number) {
    await this.admin(actorId);
    const box = await this.store.cashBoxInput();
    return box && { ...box, balanceCents: calculateCashBoxBalance(box.openingCents, box.receiptsCents, box.paymentsCents) };
  }

  async openCashBox(actorId: number, input: unknown) {
    const actor = await this.admin(actorId);
    const value = record(input);
    const openingOn = localDate(value.openingOn, "openingOn");
    const today = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Madrid" }).format(this.clock());
    if (openingOn > today) throw new ValidationError("La fecha de apertura no puede ser futura", "openingOn");
    await this.store.openCashBox({ openingOn, openingCents: cents(value.openingCents, "openingCents") }, actor.id);
  }

  async assignCashBoxMovement(actorId: number, id: string, input: unknown) {
    const actor = await this.admin(actorId);
    const movementId = uuid(id, "movementId");
    const value = record(input);
    const expectedRevision = value.expectedRevision === 0 ? 0 : revision(value.expectedRevision);
    if (typeof value.assigned !== "boolean") throw new ValidationError("Indica si el movimiento pertenece a la caja", "assigned");
    const assigned = value.assigned;
    await this.store.transaction(async repository => {
      await repository.lockCashBoxMovement(movementId);
      const movement = await repository.movement(movementId);
      if (!movement) throw new NotFoundError("Movimiento financiero");
      const opening = await repository.cashBoxOpening();
      if (!opening || !canAssignToCashBox(movement, opening.openingOn)) throw new ConflictError("El movimiento no está disponible para esta caja");
      const current = await repository.cashBoxAssignment(movementId);
      if (current.revision === expectedRevision + 1 && current.assigned === assigned) return;
      if (current.revision !== expectedRevision) throw new ConflictError("La asignación ha cambiado. Actualiza Caja real.");
      if (current.assigned !== assigned) await repository.addCashBoxAssignment(movementId, expectedRevision + 1, assigned, actor.id);
    });
  }

  async listBankAccounts(actorId: number) {
    await this.admin(actorId);
    const accounts = await this.store.bankAccounts();
    return accounts.map(account => ({ ...account, balanceCents: calculateBankBalance(account.openingCents, account.receiptsCents, account.paymentsCents) }));
  }

  async listTreasuryTransfers(actorId: number, input: unknown) {
    await this.admin(actorId);
    const value = record(input);
    return this.store.listTreasuryTransfers(page(value.page), limit(value.limit));
  }

  async listTreasuryBalanceChecks(actorId: number, input: unknown) {
    await this.admin(actorId);
    const value = record(input);
    const result = await this.store.listTreasuryBalanceChecks(page(value.page), limit(value.limit));
    return { ...result, items: result.items.map(check => ({ ...check, differenceCents: treasuryBalanceDifference(check.recordedCents, check.verifiedCents) })) };
  }

  async recordTreasuryBalanceCheck(actorId: number, input: unknown) {
    const actor = await this.admin(actorId);
    const value = record(input);
    const id = uuid(value.id).toLowerCase();
    const bankAccountId = value.bankAccountId === null ? null : uuid(value.bankAccountId, "bankAccountId").toLowerCase();
    if (typeof value.recordedCents !== "number" || typeof value.verifiedCents !== "number") {
      throw new ValidationError("Importe inválido", "verifiedCents");
    }
    const check = { id, bankAccountId, recordedCents: value.recordedCents, verifiedCents: value.verifiedCents,
      note: optionalText(value.note, "note", 500), checkedBy: actor.id, checkedAt: this.now() };
    switch (treasuryBalanceCheckIssue(check)) {
      case "negative_cash": throw new ValidationError("El efectivo contado debe ser igual o mayor que cero", "verifiedCents");
      case "invalid_balance": throw new ValidationError("Importe fuera del rango permitido", "verifiedCents");
      case "missing_note": throw new ValidationError("Anota el motivo de la diferencia o qué queda por revisar", "note");
    }
    // On retry, keep the amount and timestamp from the original snapshot.
    const existing = await this.store.treasuryBalanceCheck(check.id);
    if (existing) {
      await this.store.addTreasuryBalanceCheck(check);
      return;
    }
    const balance = bankAccountId === null
      ? await this.store.cashBoxInput()
      : (await this.store.bankAccounts()).find(account => account.id === bankAccountId);
    if (!balance) throw new NotFoundError("Caja o cuenta bancaria");
    if (calculateBankBalance(balance.openingCents, balance.receiptsCents, balance.paymentsCents) !== check.recordedCents) {
      // Another request with the same key may have saved the snapshot during the balance read.
      if (!await this.store.treasuryBalanceCheck(check.id)) throw new ConflictError("El saldo registrado ha cambiado. Consulta el saldo actualizado.");
    }
    await this.store.addTreasuryBalanceCheck(check);
  }

  async recordTreasuryTransfer(actorId: number, input: unknown) {
    const actor = await this.admin(actorId);
    const value = record(input);
    if (value.confirmed !== true) throw new ValidationError("Confirma que el traspaso ya se realizó", "confirmed");
    const transfer: TreasuryTransferInput = {
      id: uuid(value.id).toLowerCase(),
      sourceBankId: value.sourceBankId === null ? null : uuid(value.sourceBankId, "sourceBankId").toLowerCase(),
      destinationBankId: value.destinationBankId === null ? null : uuid(value.destinationBankId, "destinationBankId").toLowerCase(),
      occurredOn: localDate(value.occurredOn),
      amountCents: cents(value.amountCents, "amountCents", false),
      reference: optionalText(value.reference, "reference", 200),
    };
    const opening = (bankId: string | null) => bankId === null ? this.store.cashBoxOpening() : this.store.bankAccount(bankId);
    const [source, destination] = await Promise.all([opening(transfer.sourceBankId), opening(transfer.destinationBankId)]);
    if (!source || !destination) throw new NotFoundError("Cuenta de origen o destino");
    const today = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Madrid" }).format(this.clock());
    switch (treasuryTransferIssue(transfer, source.openingOn, destination.openingOn, today)) {
      case "same_account": throw new ValidationError("El origen y el destino deben ser distintos", "destinationBankId");
      case "invalid_amount": throw new ValidationError("Importe inválido", "amountCents");
      case "future_date": throw new ValidationError("Indica la fecha en que se realizó el traspaso", "occurredOn");
      case "before_opening": throw new ValidationError("La fecha es anterior a la apertura del origen o del destino", "occurredOn");
    }
    await this.store.addTreasuryTransfer(transfer, actor.id);
  }

  async reverseTreasuryTransfer(actorId: number, id: string, input: unknown) {
    const actor = await this.admin(actorId);
    const transferId = uuid(id).toLowerCase();
    const reason = text(record(input).reason, "reason", 500, 3);
    if (!await this.store.treasuryTransfer(transferId)) throw new NotFoundError("Traspaso interno");
    await this.store.reverseTreasuryTransfer(transferId, reason, actor.id);
  }

  async openBankAccount(actorId: number, input: unknown) {
    const actor = await this.admin(actorId);
    const value = record(input);
    const id = uuid(value.id, "id").toLowerCase();
    const name = text(value.name, "name", 100);
    const openingOn = localDate(value.openingOn, "openingOn");
    const today = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Madrid" }).format(this.clock());
    if (openingOn > today) throw new ValidationError("La fecha de apertura no puede ser futura", "openingOn");
    const openingCents = value.openingCents;
    if (typeof openingCents !== "number" || !Number.isSafeInteger(openingCents)) {
      throw new ValidationError("Saldo de apertura inválido", "openingCents");
    }
    await this.store.addBankAccount({ id, name, openingOn, openingCents }, actor.id);
  }

  async assignBankMovement(actorId: number, id: string, input: unknown) {
    const actor = await this.admin(actorId);
    const movementId = uuid(id, "movementId");
    const value = record(input);
    const expectedRevision = value.expectedRevision === 0 ? 0 : revision(value.expectedRevision);
    const accountId = value.accountId === null ? null : uuid(value.accountId, "accountId").toLowerCase();
    await this.store.transaction(async repository => {
      await repository.lockCashBoxMovement(movementId);
      const movement = await repository.movement(movementId);
      if (!movement) throw new NotFoundError("Movimiento financiero");
      const current = await repository.bankAssignment(movementId);
      if (current.revision === expectedRevision + 1 && current.accountId === accountId) return;
      if (current.revision !== expectedRevision) throw new ConflictError("La cuenta del movimiento ha cambiado. Actualiza Caja real.");
      if (current.accountId === accountId) return;
      const account = accountId ? await repository.bankAccount(accountId) : null;
      if (accountId && !account) throw new NotFoundError("Cuenta bancaria");
      if (!canAssignToBankAccount(movement, account?.openingOn ?? movement.occurredOn)) {
        throw new ConflictError("Solo se pueden asignar movimientos bancarios confirmados desde la fecha de apertura");
      }
      await repository.addBankAssignment(movementId, expectedRevision + 1, accountId, actor.id);
    });
  }

  async listAllocations(actorId: number, input: unknown) {
    await this.admin(actorId);
    const value = record(input);
    const movementId = uuid(value.movementId, "movementId");
    if (!(await this.store.movement(movementId))) throw new NotFoundError("Movimiento financiero");
    const result = await this.store.listAllocations(movementId, page(value.page), limit(value.limit));
    const projectNames = new Map(await Promise.all([...new Set(result.items.map(item => item.projectId))]
      .map(async id => [id, (await this.projects.findById(id))?.nombre ?? null] as const)));
    return { ...result, items: result.items.map(item => ({ ...item, projectName: projectNames.get(item.projectId) ?? null })) };
  }

  async listCostPlanEntries(actorId: number, input: unknown) {
    await this.admin(actorId);
    const value = record(input);
    const projectId = positiveId(typeof value.projectId === "string" ? Number(value.projectId) : value.projectId, "projectId");
    if (!(await this.projects.findById(projectId))) throw new NotFoundError("Obra");
    const kind = optionalEnum(value.kind, COST_PLAN_KINDS, "kind");
    const status = optionalEnum(value.status, COST_PLAN_STATUSES, "status");
    const versionStatus = optionalEnum(value.versionStatus, COST_PLAN_VERSION_STATUSES, "versionStatus");
    return this.store.listCostPlanEntries({ page: page(value.page), limit: limit(value.limit), search: search(value.search), projectId, ...(kind ? { kind } : {}), ...(status ? { status } : {}), ...(versionStatus ? { versionStatus } : {}) });
  }

  async createParty(actorId: number, input: unknown) {
    await this.admin(actorId);
    const value = record(input);
    const kind = enumValue(value.kind, PARTY_KINDS, "kind");
    const name = text(value.name, "name", 160);
    const userId = value.userId == null ? null : positiveId(value.userId, "userId");
    if (!isFinancialPartyUserLinkValid(kind, userId)) {
      throw new ValidationError(kind === "client" ? "Selecciona la cuenta del cliente" : "Este tipo de contraparte no admite una cuenta vinculada", "userId");
    }
    if (userId != null) {
      const user = await this.users.findById(userId);
      const expectedRole = kind === "client" ? "cliente" : "profesional";
      if (!user || user.rol !== expectedRole) throw new ValidationError("El usuario no coincide con el tipo de contraparte", "userId");
      const existing = await this.store.partyByUser(userId);
      if (existing) {
        if (existing.kind === kind && existing.name === name && !existing.archivedAt) return existing;
        throw new ConflictError("El usuario ya tiene otra contraparte financiera");
      }
    }
    return this.store.addParty({ id: uuid(this.newId()), kind, userId, name });
  }

  async updateParty(actorId: number, id: string, input: unknown) {
    await this.admin(actorId);
    const partyId = uuid(id, "id");
    const value = record(input);
    const expectedRevision = revision(value.expectedRevision);
    const name = text(value.name, "name", 160);
    const party = await this.store.party(partyId);
    if (!party) throw new NotFoundError("Contraparte financiera");
    if (party.archivedAt) throw new ConflictError("La contraparte está archivada");
    if (party.revision !== expectedRevision) throw new ConflictError("La contraparte ha cambiado. Actualiza el listado y vuelve a editarla.");
    const kind = value.kind === undefined ? party.kind : enumValue(value.kind, PARTY_KINDS, "kind");
    if (kind !== party.kind && (!canEditFinancialPartyKind(party) || !isFinancialPartyUserLinkValid(kind, party.userId))) {
      throw new ValidationError("Solo se puede cambiar el tipo entre Proveedor, Profesional y Otro en contrapartes externas", "kind");
    }
    if (party.name === name && party.kind === kind) return party;
    return this.store.updateParty(partyId, expectedRevision, { name, kind });
  }

  async createCostPlanEntry(actorId: number, input: unknown) {
    const actor = await this.admin(actorId);
    const value = record(input);
    const projectId = positiveId(value.projectId, "projectId");
    const kind = enumValue(value.kind, COST_PLAN_KINDS, "kind");
    const { partyId, category, description, quantityMilli, measurementUnit, unitPriceCents, amountCents, vatRateBasisPoints, plannedStartOn, plannedEndOn } = costPlanDetails(value, kind, this.clock());
    const idempotencyKey = text(value.idempotencyKey, "idempotencyKey", 200, 8);
    const prior = await this.store.costPlanEntryByIdempotencyKey(idempotencyKey, actor.id);
    if (prior) {
      if (prior.projectId === projectId && prior.partyId === partyId && prior.kind === kind && prior.category === category &&
        prior.description === description && (prior.quantityMilli ?? 1000) === quantityMilli && (prior.measurementUnit ?? "global") === measurementUnit &&
        (prior.unitPriceCents ?? prior.amountCents) === unitPriceCents && prior.amountCents === amountCents && (prior.vatRateBasisPoints ?? null) === vatRateBasisPoints &&
        (prior.plannedStartOn ?? null) === plannedStartOn && (prior.plannedEndOn ?? null) === plannedEndOn && prior.createdBy === actor.id) return prior;
      throw new ConflictError("La clave de reintento ya pertenece a otra previsión de coste");
    }
    await this.activeProject(projectId);
    if (partyId) {
      const party = await this.store.party(partyId);
      if (!party || party.archivedAt || party.kind === "client") throw new ValidationError("El compromiso requiere una contraparte de coste activa", "partyId");
    }
    return this.store.transaction(async repository => {
      const existing = await repository.costPlanEntryByIdempotencyKey(idempotencyKey, actor.id);
      if (existing) {
        if (existing.projectId === projectId && existing.partyId === partyId && existing.kind === kind &&
          existing.category === category && existing.description === description && (existing.quantityMilli ?? 1000) === quantityMilli &&
          (existing.measurementUnit ?? "global") === measurementUnit && (existing.unitPriceCents ?? existing.amountCents) === unitPriceCents && existing.amountCents === amountCents &&
          (existing.vatRateBasisPoints ?? null) === vatRateBasisPoints && (existing.plannedStartOn ?? null) === plannedStartOn && (existing.plannedEndOn ?? null) === plannedEndOn &&
          existing.createdBy === actor.id) return existing;
        throw new ConflictError("La clave de reintento ya pertenece a otra previsión de coste");
      }
      let planVersionId: string | null = null;
      if (kind === "budget") {
        const draft = await repository.draftCostPlanVersion(projectId) ?? await repository.addCostPlanVersion({ id: uuid(this.newId()), projectId, createdBy: actor.id });
        planVersionId = draft.id;
      }
      const saved = await repository.addCostPlanEntry({
        id: uuid(this.newId()), idempotencyKey, projectId, partyId, planVersionId, kind, category, description,
        quantityMilli, measurementUnit, unitPriceCents, amountCents, vatRateBasisPoints, plannedStartOn, plannedEndOn,
        currency: "EUR", status: "draft", createdBy: actor.id,
      });
      if (saved.idempotencyKey !== idempotencyKey || saved.projectId !== projectId || saved.partyId !== partyId || saved.kind !== kind ||
        saved.category !== category || saved.description !== description || saved.quantityMilli !== quantityMilli ||
        saved.measurementUnit !== measurementUnit || saved.unitPriceCents !== unitPriceCents || saved.amountCents !== amountCents ||
        saved.vatRateBasisPoints !== vatRateBasisPoints || saved.plannedStartOn !== plannedStartOn || saved.plannedEndOn !== plannedEndOn || saved.createdBy !== actor.id) {
        throw new ConflictError("La clave de reintento ya pertenece a otra previsión de coste");
      }
      return saved;
    });
  }

  async updateDraftCostPlanEntry(actorId: number, id: string, input: unknown) {
    await this.admin(actorId);
    const value = record(input);
    const projectId = positiveId(value.projectId, "projectId");
    const expectedRevision = revision(value.expectedRevision);
    const entry = await this.store.costPlanEntry(uuid(id));
    if (!entry || entry.projectId !== projectId) throw new NotFoundError("Previsión de costes");
    if (!canEditCostPlanEntry(entry) || entry.revision !== expectedRevision) {
      throw new ConflictError("La previsión ha cambiado o ya no es un borrador. Actualiza el plan de costes.");
    }
    await this.activeProject(projectId);
    if (value.quantityMilli === undefined) throw new ValidationError("Indica la cantidad de la previsión", "quantityMilli");
    const details = costPlanDetails(value, entry.kind, this.clock(), (entry.vatRateBasisPoints ?? null) === null);
    if (details.partyId && details.partyId !== entry.partyId) {
      const party = await this.store.party(details.partyId);
      if (!party || party.archivedAt || party.kind === "client") throw new ValidationError("Selecciona una contraparte de coste activa", "partyId");
    }
    await this.store.transaction(repository => repository.updateDraftCostPlanEntry(entry, expectedRevision, details));
  }

  async listFinancialAttachments(actorId: number, projectId: number) {
    await this.admin(actorId);
    const id = positiveId(projectId, "projectId");
    if (!await this.projects.findById(id)) throw new NotFoundError("Obra");
    return this.store.listFinancialAttachments(id);
  }

  async addFinancialAttachment(actorId: number, input: unknown) {
    const actor = await this.admin(actorId);
    const value = record(input);
    const projectId = positiveId(value.projectId, "projectId");
    await this.activeProject(projectId);
    if (!this.files) throw new ConflictError("La documentación privada no está configurada");
    const fileId = positiveId(value.fileId, "fileId");
    const kind = enumValue(value.kind, FINANCIAL_ATTACHMENT_KINDS, "kind") as FinancialAttachmentKind;
    const targetType = enumValue(value.targetType, FINANCIAL_ATTACHMENT_TARGETS, "targetType");
    const targetId = uuid(value.targetId, "targetId");
    if (!isFinancialAttachmentTargetValid(kind, targetType)) throw new ValidationError("El tipo de archivo no corresponde al registro seleccionado", "kind");
    const file = await this.files.findById(fileId);
    if (!file || file.deleting || file.projectId !== projectId) throw new NotFoundError("Archivo");
    if (!file.sensitive || (file.classification ?? "reservado") !== "reservado") throw new ValidationError("Selecciona un archivo privado con clasificación reservada", "fileId");
    if (targetType === "cost_plan_entry") {
      const target = await this.store.costPlanEntry(targetId);
      if (!target || target.projectId !== projectId || target.kind !== "commitment") throw new ValidationError("Selecciona un compromiso de la misma obra", "targetId");
    } else {
      const target = await this.store.obligation(targetId);
      if (!target || target.projectId !== projectId || target.sourceType !== kind) throw new ValidationError("Selecciona un documento financiero compatible de la misma obra", "targetId");
    }
    const saved = await this.store.addFinancialAttachment({ id: uuid(this.newId()), projectId, fileId, kind, targetType, targetId, createdBy: actor.id });
    return (await this.store.listFinancialAttachments(projectId)).find(item => item.id === saved.id) ?? saved;
  }

  async removeFinancialAttachment(actorId: number, id: string, input: unknown) {
    const actor = await this.admin(actorId);
    const value = record(input);
    const expectedRevision = positiveId(value.expectedRevision, "expectedRevision");
    const reason = text(value.reason, "reason", 500, 5);
    return this.store.removeFinancialAttachment(uuid(id), expectedRevision, actor.id, this.now(), reason);
  }

  async approveCostPlanEntry(actorId: number, id: string, expectedRevision: number) {
    await this.admin(actorId);
    const entry = await this.store.costPlanEntry(uuid(id));
    if (!entry) throw new NotFoundError("Previsión de coste");
    if (entry.kind === "budget") throw new ConflictError("Aprueba la versión completa del presupuesto de costes");
    if (entry.status === "approved") return entry;
    if (!canTransitionCostPlanEntry(entry.status, "approved")) throw new ConflictError("La previsión no puede aprobarse");
    await this.activeProject(entry.projectId);
    const expected = revision(expectedRevision);
    return this.store.transitionCostPlanEntry(entry.id, expected, "approved", this.now());
  }

  async approveCostPlanVersion(actorId: number, id: string, expectedRevision: number) {
    await this.admin(actorId);
    const version = await this.store.costPlanVersion(uuid(id));
    if (!version) throw new NotFoundError("Versión del presupuesto de costes");
    if (version.status === "approved") return version;
    if (version.status !== "draft") throw new ConflictError("La versión del presupuesto no puede aprobarse");
    await this.activeProject(version.projectId);
    return this.store.transaction(repository => repository.activateCostPlanVersion(version.id, revision(expectedRevision), this.now()));
  }

  async cancelCostPlanEntry(actorId: number, id: string, expectedRevision: number, reasonValue: unknown) {
    await this.admin(actorId);
    const entry = await this.store.costPlanEntry(uuid(id));
    if (!entry) throw new NotFoundError("Previsión de coste");
    if (entry.kind === "budget") throw new ConflictError("Cancela la versión completa del presupuesto de costes");
    const reason = text(reasonValue, "reason", 500, 3);
    if (entry.status === "cancelled") {
      if (entry.cancellationReason === reason) return entry;
      throw new ConflictError("La previsión ya fue cancelada con otro motivo");
    }
    if (!canTransitionCostPlanEntry(entry.status, "cancelled")) throw new ConflictError("La previsión no puede cancelarse");
    const expected = revision(expectedRevision);
    return this.store.transitionCostPlanEntry(entry.id, expected, "cancelled", this.now(), reason);
  }

  async cancelCostPlanVersion(actorId: number, id: string, expectedRevision: number, reasonValue: unknown) {
    await this.admin(actorId);
    const version = await this.store.costPlanVersion(uuid(id));
    if (!version) throw new NotFoundError("Versión del presupuesto de costes");
    const reason = text(reasonValue, "reason", 500, 3);
    if (version.status === "cancelled") {
      if (version.cancellationReason === reason) return version;
      throw new ConflictError("La versión ya fue cancelada con otro motivo");
    }
    if (version.status !== "approved") throw new ConflictError("La versión del presupuesto no puede cancelarse");
    return this.store.transaction(repository => repository.cancelCostPlanVersion(version.id, revision(expectedRevision), this.now(), reason));
  }

  async discardCostPlanEntry(actorId: number, id: string, expectedRevision: number) {
    await this.admin(actorId);
    const entry = await this.store.costPlanEntry(uuid(id));
    if (!entry) throw new NotFoundError("Previsión de coste");
    if (!canDiscardCostPlanEntry(entry.status)) throw new ConflictError("Solo se pueden eliminar previsiones en borrador");
    await this.store.transaction(repository => repository.deleteDraftCostPlanEntry(entry.id, revision(expectedRevision)));
  }

  async createObligation(actorId: number, input: unknown) {
    const actor = await this.admin(actorId);
    const value = record(input);
    const projectId = positiveId(value.projectId, "projectId");
    const project = await this.activeProject(projectId);
    const partyId = uuid(value.partyId, "partyId");
    const party = await this.store.party(partyId);
    if (!party || party.archivedAt) throw new NotFoundError("Contraparte financiera");
    const direction = enumValue(value.direction, FINANCIAL_DIRECTIONS, "direction");
    const sourceType = enumValue(value.sourceType, SOURCE_TYPES, "sourceType");
    if (sourceType === "estimate" || sourceType === "change_order") {
      throw new ValidationError("Los derechos contractuales se generan automáticamente desde ventas", "sourceType");
    }
    if (!isFinancialObligationClassificationValid(direction, sourceType, party.kind)) {
      throw new ValidationError("La fuente, contraparte y dirección financiera no son compatibles", "sourceType");
    }
    if (direction === "receivable" && !canCreateProjectReceivable(project, party, sourceType)) {
      throw new ValidationError("La contraparte no pertenece al cliente de la obra", "partyId");
    }
    const sourceId = text(value.sourceId, "sourceId", 160);
    const baseCents = cents(value.baseCents, "baseCents");
    const taxCents = cents(value.taxCents, "taxCents");
    const grossCents = baseCents + taxCents;
    if (!Number.isSafeInteger(grossCents) || grossCents < 1) throw new ValidationError("Total inválido", "grossCents");
    const existing = await this.store.obligationBySource(partyId, sourceType, sourceId);
    if (existing) {
      if (existing.projectId === projectId && existing.partyId === partyId && existing.direction === direction && existing.baseCents === baseCents && existing.taxCents === taxCents) return existing;
      throw new ConflictError("La fuente ya está registrada con otros importes");
    }
    return this.store.addObligation({
      id: uuid(this.newId()), projectId, partyId, direction, sourceType, sourceId,
      currency: "EUR", baseCents, taxCents, grossCents, status: "draft", createdBy: actor.id,
    });
  }

  async listHistoricalImports(actorId: number, projectId: number) {
    await this.admin(actorId);
    if (!await this.projects.findById(positiveId(projectId, "projectId"))) throw new NotFoundError("Obra");
    return this.store.historicalImportRows(projectId);
  }

  async listHistoricalCashMatches(actorId: number, projectId: number, origin: unknown) {
    await this.admin(actorId);
    await this.activeProject(positiveId(projectId, "projectId"));
    const row = await this.store.historicalImportRow(projectId, text(origin, "originId", 120));
    if (!row) throw new NotFoundError("Apunte histórico");
    if (row.status !== "pending") return [];
    const draft = historicalCashDraft(row.details);
    const amount = draft?.amountCents ?? historicalCashMatchAmount(row.details);
    if (amount === null) return [];
    return this.store.historicalCashMatches(projectId, draft?.direction ?? "inflow", amount, row.details.date, historicalAllocationLimit);
  }

  async listHistoricalCashCandidates(actorId: number, projectId: number, origin: unknown, partyValue: unknown, dateValue: unknown) {
    await this.admin(actorId);
    const project = await this.activeProject(projectId);
    const row = await this.store.historicalImportRow(project.id, text(origin, "originId", 120));
    if (!row) throw new NotFoundError("Apunte histórico");
    const draft = historicalCashDraft(row.details);
    if (!draft || row.status !== "pending") return [];
    const partyId = uuid(partyValue, "partyId");
    const party = await this.store.party(partyId);
    if (!party || party.archivedAt || !isHistoricalCashPartyEligible(draft.direction, party, project.id, project.clienteId ?? null)) return [];
    const matches = await this.store.listMovements({ page: 1, limit: 20, search: "", partyId, direction: draft.direction,
      occurredOn: localDate(dateValue), amountCents: draft.amountCents });
    return matches.items.filter(item => item.status !== "reversed").map(({ id, status, reference, allocatedCents, amountCents }) =>
      ({ id, status, reference, allocatedCents, amountCents }));
  }

  async createHistoricalClient(actorId: number, input: unknown) {
    await this.admin(actorId);
    const value = record(input);
    const project = await this.activeProject(positiveId(value.projectId, "projectId"));
    if (!project.historicalImportKey || project.clienteId !== null) throw new ConflictError("Usa el cliente vinculado a la obra");
    const originId = text(value.originId, "originId", 120);
    const name = text(value.name, "name", 160);
    const nameKey = historicalProjectKey(name);
    if (!nameKey || /\p{Cc}/u.test(name)) throw new ValidationError("El nombre de la contraparte no es válido");
    return this.store.transaction(async repository => {
      await repository.lockHistoricalImportProject(project.id);
      const entry = await repository.lockHistoricalImport(originId);
      if (!entry || entry.projectId !== project.id) throw new NotFoundError("Fila histórica");
      if (entry.status !== "pending" || historicalCashDraft(entry.details)?.direction !== "inflow")
        throw new ConflictError("Selecciona un cobro pendiente de revisión");
      return repository.addHistoricalClient({ id: uuid(this.newId()), projectId: project.id, name, nameKey });
    });
  }

  async stageHistoricalImports(actorId: number, input: unknown) {
    const actor = await this.admin(actorId);
    const value = record(input);
    const projectId = positiveId(value.projectId, "projectId");
    await this.activeProject(projectId);
    if (!Array.isArray(value.rows) || !value.rows.length || value.rows.length > 40) {
      throw new ValidationError("Selecciona entre 1 y 40 filas por envío", "rows");
    }
    const batch = value.rows.map(inputRow => {
      const source = record(inputRow);
      const row = positiveId(source.row, "row");
      const originId = text(source.originId, "originId", 120);
      if (row > 2147483647 || !historicalImportOriginIsValid(originId, row)) throw new ValidationError("Origen de fila inválido", "originId");
      const raw = record(source.details);
      const str = (key: keyof HistoricalImportDetails, max = 500) => text(raw[key], key, max, 0).replace(/\u0000/g, "");
      const amount = (key: keyof HistoricalImportDetails) => {
        const n = raw[key];
        if (typeof n !== "number" || !Number.isSafeInteger(n) || Math.abs(n) > 100_000_000_000) throw new ValidationError("Importe histórico inválido", key);
        return n;
      };
      const nullableAmount = (key: keyof HistoricalImportDetails) => raw[key] === null ? null : amount(key);
      const details: HistoricalImportDetails = {
        reference: str("reference"), date: raw.date === null ? null : localDate(raw.date, "date"),
        project: str("project"), party: str("party"), category: str("category", 120),
        description: str("description", 4000), income: amount("income"), expense: amount("expense"),
        tax: nullableAmount("tax"), salesTax: nullableAmount("salesTax"), reportedNet: nullableAmount("reportedNet"),
        notes: str("notes", 4000), contract: str("contract"), code: str("code"), issuer: str("issuer"), issue: str("issue", 2000),
      };
      if (!details.income && !details.expense) throw new ValidationError("Fila histórica sin importe", "rows");
      return { originId, projectId, row, details, status: "pending" as const, obligationId: null };
    }).sort((a, b) => a.originId.localeCompare(b.originId));
    if (new Set(batch.map(row => row.originId)).size !== batch.length) throw new ValidationError("Hay filas de origen repetidas", "rows");
    return this.store.transaction(async repository => {
      await repository.lockHistoricalImportProject(projectId);
      const saved = new Map((await repository.stageHistoricalImports(batch, actor.id)).map(row => [row.originId, row]));
      return batch.map(row => {
        const current = saved.get(row.originId);
        if (!current) throw new ConflictError("No se pudo preparar la fila histórica");
        if (current.projectId !== projectId || Object.entries(row.details).some(([key, data]) => current.details[key as keyof HistoricalImportDetails] !== data)) {
          throw new ConflictError(`La fila ${row.row} ya está registrada con otra obra o con datos distintos`);
        }
        return current;
      });
    });
  }

  async reviewHistoricalImport(actorId: number, input: unknown) {
    const actor = await this.admin(actorId);
    const value = record(input);
    const projectId = positiveId(value.projectId, "projectId");
    const project = await this.activeProject(projectId);
    const originId = text(value.originId, "originId", 120);
    const action = enumValue(value.action, ["create", "link", "link_movement", "prepare_movement", "register_movement", "confirm_imported_movement"] as const, "action");
    return this.store.transaction(async repository => {
      await repository.lockHistoricalImportProject(projectId);
      const row = await repository.lockHistoricalImport(originId);
      if (!row || row.projectId !== projectId) throw new NotFoundError("Fila histórica");
      const expense = { row: row.row, ...row.details };
      if (action === "confirm_imported_movement" || (action === "register_movement" && row.status !== "pending")) {
        if (value.confirmEvidence !== true) throw new ValidationError("Confirma el soporte del movimiento");
        if (row.status !== "linked" || !row.movementId) throw new ConflictError("El apunte ya se resolvió de otra forma");
        const linkedMovement = await repository.movement(row.movementId);
        if (!linkedMovement || linkedMovement.idempotencyKey !== `historical-csv:${originId}`)
          throw new ConflictError("El movimiento se registró fuera de esta importación");
        const party = await repository.lockHistoricalImportParty(linkedMovement.partyId);
        await repository.lockCashBoxMovement(row.movementId);
        const movement = await repository.movement(row.movementId);
        if (!movement || movement.partyId !== linkedMovement.partyId)
          throw new ConflictError("El movimiento ha cambiado. Actualiza la revisión.");
        if (action === "register_movement" && (movement.status !== "confirmed" || movement.partyId !== uuid(value.partyId, "partyId") ||
          movement.occurredOn !== value.occurredOn || movement.method !== value.method))
          throw new ConflictError("El apunte ya tiene un movimiento. Actualiza la revisión.");
        if (movement.status === "confirmed") return { ...row, movementStatus: movement.status };
        if (!canTransitionCashMovement(movement.status, "confirmed") || !isCashDateRealized(movement.occurredOn, this.clock()))
          throw new ConflictError("El movimiento no está disponible para confirmar");
        if (!party || party.archivedAt || !isHistoricalCashPartyEligible(movement.direction, party, project.id, project.clienteId ?? null))
          throw new ConflictError("La contraparte ya no está disponible para este movimiento");
        const confirmed = await repository.transitionMovement(movement.id, movement.revision, "confirmed", this.now());
        return { ...row, movementStatus: confirmed.status, movementNeedsReview: true };
      }
      if (row.status !== "pending") return row;
      if (action === "prepare_movement" || action === "register_movement") {
        const draft = historicalCashDraft(expense);
        if (!draft || value.confirmEvidence !== true) throw new ValidationError("Coteja el cobro o pago y confirma su soporte");
        const note = text(value.reviewNote, "reviewNote", 1000, HISTORICAL_CASH_SUPPORT_MIN_LENGTH);
        const occurredOn = localDate(value.occurredOn);
        if (!isCashDateRealized(occurredOn, this.clock())) throw new ValidationError("Indica la fecha real del movimiento");
        const method = enumValue(value.method, CASH_METHODS, "method");
        const partyId = uuid(value.partyId, "partyId");
        const party = await repository.lockHistoricalImportParty(partyId);
        if (!party || party.archivedAt) throw new NotFoundError("Contraparte financiera");
        if (!isHistoricalCashPartyEligible(draft.direction, party, project.id, project.clienteId ?? null))
          throw new ValidationError("La contraparte no corresponde a este cobro o pago");
        if (await repository.hasHistoricalCashCandidate(partyId, draft.direction, occurredOn, draft.amountCents))
          throw new ConflictError("Ya existe un movimiento de la misma contraparte, fecha e importe. Coteja Caja real antes de continuar.");
        const movement = await repository.addMovement({
          ...draft, id: uuid(this.newId()), partyId, occurredOn, currency: "EUR", method,
          reference: expense.reference.length <= 200 ? optionalText(expense.reference, "reference", 200) : null, status: "draft",
          idempotencyKey: `historical-csv:${originId}`, createdBy: actor.id,
        });
        const linked = await repository.linkHistoricalMovement(originId, movement.id, actor.id, note);
        const result = action === "register_movement"
          ? await repository.transitionMovement(movement.id, movement.revision, "confirmed", this.now()) : movement;
        return { ...linked, movementStatus: result.status, ...(result.status === "confirmed" ? { movementNeedsReview: true } : {}) };
      }
      if (action === "link_movement") {
        const note = text(value.reviewNote, "reviewNote", 1000, 3);
        const movementId = uuid(value.movementId, "movementId");
        await repository.lockCashBoxMovement(movementId);
        const movement = await repository.movement(movementId);
        const draft = historicalCashDraft(expense);
        const amount = draft?.amountCents ?? historicalCashMatchAmount(expense);
        if (!movement || movement.partyId !== uuid(value.partyId, "partyId") || movement.direction !== (draft?.direction ?? "inflow") ||
          movement.status !== "confirmed" || movement.amountCents !== amount ||
          (expense.date && expense.date !== movement.occurredOn)) throw new ConflictError("El movimiento confirmado no coincide con el apunte");
        const allocations = await repository.listAllocations(movementId, 1, historicalAllocationLimit);
        const active = allocations.items.filter(item => !item.reversed);
        if (allocations.pages > 1 || !active.length || active.some(item => item.projectId !== projectId) ||
          active.reduce((sum, item) => sum + item.amountCents, 0) !== movement.amountCents) {
          throw new ConflictError("Coteja primero la conciliación completa del movimiento en esta obra");
        }
        return repository.linkHistoricalMovement(originId, movementId, actor.id, note);
      }
      if (expense.income !== 0 || expense.expense <= 0) throw new ValidationError("Esta revisión solo vincula gastos positivos con documentos");
      const partyId = uuid(value.partyId, "partyId");
      const party = await repository.lockHistoricalImportParty(partyId);
      if (!party || party.archivedAt || party.kind === "client") throw new NotFoundError("Contraparte financiera");
      if (action === "link") {
        const obligation = await repository.obligation(uuid(value.obligationId, "obligationId"));
        if (!obligation || obligation.projectId !== projectId || obligation.partyId !== partyId || obligation.direction !== "payable" ||
          obligation.status === "voided" || obligation.grossCents !== expense.expense) throw new ConflictError("El documento no coincide con la obra, contraparte e importe");
        const note = text(value.reviewNote, "reviewNote", 1000, 3);
        return repository.finishHistoricalImport(originId, "linked", obligation.id, actor.id, note);
      }
      const note = optionalText(value.reviewNote, "reviewNote", 1000);
      const reviewedTax = value.taxCents === undefined ? expense.tax : cents(value.taxCents, "taxCents");
      const amounts = historicalExpenseDraftAmounts(expense, reviewedTax);
      const requiresNote = expenseImportIssues(expense).length > 0 || expense.issue || reviewedTax !== expense.tax ||
        (expense.reportedNet !== null && expense.reportedNet !== amounts?.baseCents) ||
        ((note?.length ?? 0) < 3 && await repository.hasHistoricalExpenseCandidate(projectId, partyId, originId, expense.expense, row.details));
      if (!amounts || (requiresNote && (!note || note.length < 3))) {
        throw new ConflictError("Coteja la incidencia y el soporte antes de crear un borrador");
      }
      const category = text(value.category, "category", 120);
      const sourceType = enumValue(value.sourceType, ["expense_receipt", "supplier_invoice", "work_entry"] as const, "sourceType");
      if (!isFinancialObligationClassificationValid("payable", sourceType, party.kind)) throw new ValidationError("El tipo de documento no corresponde a la contraparte");
      const sourceId = text(value.reference, "reference", 160);
      const existing = await repository.listObligations({ partyId, search: sourceId, page: 1, limit: 100 });
      if (existing.pages > 1 || existing.items.some(item => item.sourceId.toLowerCase() === sourceId.toLowerCase())) {
        throw new ConflictError("La referencia ya existe. Vincula el documento tras cotejarlo");
      }
      const id = uuid(this.newId());
      const obligation = await repository.addObligation({ id, projectId, partyId, direction: "payable", sourceType, sourceId,
        currency: "EUR", ...amounts, grossCents: expense.expense, status: "draft", createdBy: actor.id });
      if (obligation.id !== id) throw new ConflictError("El documento se ha registrado durante el cotejo");
      return repository.finishHistoricalImport(originId, "created", id, actor.id, note, category);
    });
  }

  async postObligation(actorId: number, id: string, expectedRevision: number) {
    await this.admin(actorId);
    const obligation = await this.store.obligation(uuid(id));
    if (!obligation) throw new NotFoundError("Obligación financiera");
    if (obligation.status === "posted") return obligation;
    if (!canTransitionFinancialDocument(obligation.status, "posted")) throw new ConflictError("La obligación no puede contabilizarse");
    return this.store.transitionObligation(obligation.id, revision(expectedRevision), "posted", this.now());
  }

  async voidObligation(actorId: number, id: string, expectedRevision: number, reasonValue: unknown) {
    await this.admin(actorId);
    const obligation = await this.store.obligation(uuid(id));
    if (!obligation) throw new NotFoundError("Obligación financiera");
    const reason = text(reasonValue, "reason", 500, 3);
    if (obligation.status === "voided") {
      if (obligation.voidReason === reason) return obligation;
      throw new ConflictError("La obligación ya fue anulada con otro motivo");
    }
    if (!canTransitionFinancialDocument(obligation.status, "voided")) throw new ConflictError("La obligación no puede anularse");
    return this.store.transitionObligation(obligation.id, revision(expectedRevision), "voided", this.now(), reason);
  }

  async discardObligation(actorId: number, id: string, expectedRevision: number) {
    await this.admin(actorId);
    const obligation = await this.store.obligation(uuid(id));
    if (!obligation) throw new NotFoundError("Obligación financiera");
    if (!canDiscardFinancialDocument(obligation.status)) throw new ConflictError("Solo se pueden eliminar documentos en borrador");
    if (await this.store.hasHistoricalImportDocument(obligation.id)) throw new ConflictError("El documento forma parte del histórico de importación");
    await this.store.deleteDraftObligation(obligation.id, revision(expectedRevision));
  }

  async createMovement(actorId: number, input: unknown) {
    const actor = await this.admin(actorId);
    const value = record(input);
    const partyId = uuid(value.partyId, "partyId");
    const party = await this.store.party(partyId);
    if (!party || party.archivedAt) throw new NotFoundError("Contraparte financiera");
    const direction = enumValue(value.direction, CASH_DIRECTIONS, "direction");
    if (!isCashDirectionValidForParty(direction, party.kind)) throw new ValidationError("La dirección del movimiento no corresponde al tipo de contraparte", "direction");
    const occurredOn = localDate(value.occurredOn);
    if (!isCashDateRealized(occurredOn, this.clock())) throw new ValidationError("Indica la fecha en la que se realizó el movimiento", "occurredOn");
    const amountCents = cents(value.amountCents, "amountCents", false);
    const method = enumValue(value.method, CASH_METHODS, "method");
    const reference = optionalText(value.reference, "reference", 200);
    const idempotencyKey = text(value.idempotencyKey, "idempotencyKey", 160);
    if (idempotencyKey.startsWith("historical-csv:")) throw new ValidationError("La clave está reservada para la importación", "idempotencyKey");
    const existing = await this.store.movementByIdempotencyKey(idempotencyKey);
    if (existing) {
      if (existing.partyId === partyId && existing.direction === direction && existing.occurredOn === occurredOn && existing.amountCents === amountCents && existing.method === method && existing.reference === reference && existing.createdBy === actor.id) return existing;
      throw new ConflictError("La clave idempotente corresponde a otro movimiento");
    }
    const saved = await this.store.addMovement({
      id: uuid(this.newId()), partyId, direction, occurredOn, amountCents, currency: "EUR",
      method, reference, status: "draft", idempotencyKey, createdBy: actor.id,
    });
    if (saved.partyId !== partyId || saved.direction !== direction || saved.occurredOn !== occurredOn || saved.amountCents !== amountCents ||
      saved.method !== method || saved.reference !== reference || saved.createdBy !== actor.id) throw new ConflictError("La clave idempotente corresponde a otro movimiento");
    return saved;
  }

  async confirmMovement(actorId: number, id: string, expectedRevision: number) {
    await this.admin(actorId);
    const movement = await this.store.movement(uuid(id));
    if (!movement) throw new NotFoundError("Movimiento financiero");
    if (movement.status === "confirmed") return movement;
    if (!canTransitionCashMovement(movement.status, "confirmed")) throw new ConflictError("El movimiento no puede confirmarse");
    if (!isCashDateRealized(movement.occurredOn, this.clock())) throw new ValidationError("El movimiento tiene una fecha futura", "occurredOn");
    return this.store.transitionMovement(movement.id, revision(expectedRevision), "confirmed", this.now());
  }

  async reverseMovement(actorId: number, id: string, expectedRevision: number, reasonValue: unknown) {
    await this.admin(actorId);
    const movement = await this.store.movement(uuid(id));
    if (!movement) throw new NotFoundError("Movimiento financiero");
    const reason = text(reasonValue, "reason", 500, 3);
    if (movement.status === "reversed") {
      if (movement.reversalReason === reason) return movement;
      throw new ConflictError("El movimiento ya fue revertido con otro motivo");
    }
    if (!canTransitionCashMovement(movement.status, "reversed")) throw new ConflictError("El movimiento no puede revertirse");
    return this.store.transitionMovement(movement.id, revision(expectedRevision), "reversed", this.now(), reason);
  }

  async discardMovement(actorId: number, id: string, expectedRevision: number) {
    await this.admin(actorId);
    const movement = await this.store.movement(uuid(id));
    if (!movement) throw new NotFoundError("Movimiento financiero");
    if (!canDiscardCashMovement(movement.status)) throw new ConflictError("Solo se pueden eliminar movimientos en borrador");
    await this.store.deleteDraftMovement(movement.id, revision(expectedRevision));
  }

  async allocate(actorId: number, input: unknown, postDraft = false) {
    const actor = await this.admin(actorId);
    const value = record(input);
    const movementId = uuid(value.movementId, "movementId");
    const obligationId = uuid(value.obligationId, "obligationId");
    const amountCents = cents(value.amountCents, "amountCents", false);
    const idempotencyKey = text(value.idempotencyKey, "idempotencyKey", 160);
    const expectedRevision = postDraft ? revision(value.expectedRevision) : undefined;
    return this.store.transaction(repository => this.allocateWith(repository, actor.id, movementId, obligationId, amountCents, idempotencyKey, false, expectedRevision));
  }

  async recordDocumentPayment(actorId: number, id: string, input: unknown) {
    const actor = await this.admin(actorId);
    const obligationId = uuid(id, "obligationId");
    const value = record(input);
    const projectId = positiveId(value.projectId, "projectId");
    const occurredOn = localDate(value.occurredOn);
    const amountCents = cents(value.amountCents, "amountCents", false);
    const method = enumValue(value.method, CASH_METHODS, "method");
    const reference = optionalText(value.reference, "reference", 200);
    const idempotencyKey = `document-payment:${uuid(value.idempotencyKey, "idempotencyKey")}`;
    const today = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Madrid" }).format(this.clock());
    if (occurredOn > today) throw new ValidationError("Indica la fecha en la que se realizó el pago", "occurredOn");
    const project = await this.projects.findById(projectId);
    if (!project) throw new NotFoundError("Obra");

    return this.store.transaction(async repository => {
      const obligation = await repository.obligation(obligationId);
      if (!obligation || obligation.projectId !== projectId) throw new NotFoundError("Obligación financiera");
      const party = await repository.party(obligation.partyId);
      if (!party) throw new NotFoundError("Contraparte financiera");
      const existing = await repository.movementByIdempotencyKey(idempotencyKey);
      const movementId = uuid(this.newId());
      if (!existing) {
        if (project.archivedAt) throw new ConflictError("La obra está archivada");
        if (party.archivedAt) throw new ConflictError("La contraparte está archivada");
      }
      const movement = existing ?? await repository.addMovement({
        id: movementId, partyId: party.id, direction: "outflow", occurredOn, amountCents, currency: "EUR",
        method, reference, status: "draft", idempotencyKey, createdBy: actor.id,
      });
      if (existing || movement.id !== movementId) {
        const allocation = await repository.allocationByIdempotencyKey(idempotencyKey);
        if (movement.partyId === party.id && movement.direction === "outflow" && movement.occurredOn === occurredOn &&
          movement.amountCents === amountCents && movement.method === method && movement.reference === reference &&
          movement.createdBy === actor.id && allocation?.cashMovementId === movement.id &&
          allocation.obligationId === obligationId && allocation.amountCents === amountCents &&
          allocation.createdBy === actor.id && !allocation.reversalOf) return allocation;
        throw new ConflictError("La clave idempotente corresponde a otro pago");
      }
      await repository.transitionMovement(movement.id, movement.revision, "confirmed", this.now());
      return this.allocateWith(repository, actor.id, movement.id, obligationId, amountCents, idempotencyKey, true);
    });
  }

  private async allocateWith(repository: ProjectFinanceRepository, actorId: number, movementId: string, obligationId: string, amountCents: number, idempotencyKey: string, documentPayment = false, draftRevision?: number) {
    await repository.lockAllocationBalances(movementId, obligationId);
    const movement = await repository.movement(movementId);
    const obligation = await repository.obligation(obligationId);
    if (!movement || movement.status !== "confirmed") throw new ConflictError("El movimiento no está confirmado");
    if (!obligation || (obligation.status !== "posted" && !(obligation.status === "draft" && draftRevision !== undefined))) {
      throw new ConflictError("La obligación no está contabilizada");
    }
    if (movement.partyId !== obligation.partyId) throw new ValidationError("La contraparte no coincide", "partyId");
    if ((obligation.direction === "receivable" ? "inflow" : "outflow") !== movement.direction) throw new ValidationError("La dirección de cobro o pago no coincide", "direction");
    const existing = await repository.allocationByIdempotencyKey(idempotencyKey);
    if (existing) {
      if (existing.cashMovementId === movement.id && existing.obligationId === obligation.id && existing.amountCents === amountCents && !existing.reversalOf && existing.createdBy === actorId) return existing;
      throw new ConflictError("La clave idempotente corresponde a otra conciliación");
    }
    const [movementAllocated, obligationAllocated] = await Promise.all([
      repository.allocatedToMovement(movement.id), repository.allocatedToObligation(obligation.id),
    ]);
    const movementAvailableCents = movement.amountCents - movementAllocated;
    const obligationOutstandingCents = obligation.grossCents - obligationAllocated;
    if (movementAvailableCents < 0 || obligationOutstandingCents < 0) {
      throw new ConflictError("Los saldos conciliados no son coherentes. Revisa el historial antes de continuar.");
    }
    if (documentPayment && !canRecordDocumentPayment(obligation, obligationAllocated)) {
      throw new ConflictError("El documento ya no tiene un pago pendiente.");
    }
    if (amountCents > movementAvailableCents) {
      throw new ValidationError("El importe supera el saldo disponible del cobro o pago", "amountCents");
    }
    if (amountCents > obligationOutstandingCents) {
      if (documentPayment) throw new ConflictError("El importe supera el saldo pendiente del documento. Consulta el saldo actualizado.");
      throw new ValidationError("El importe supera el saldo pendiente del documento", "amountCents");
    }
    try {
      calculateCashAllocation({
        movementAmountCents: movement.amountCents,
        previouslyAllocatedCents: movementAllocated,
        allocations: [{ documentId: obligation.id, amountCents, outstandingCents: obligationOutstandingCents }],
      });
    } catch (error) {
      if (error instanceof RangeError) {
        throw new ConflictError("La conciliación ha cambiado. Actualiza los datos antes de continuar.");
      }
      throw error;
    }
    if (draftRevision !== undefined) {
      if (obligation.status !== "draft" || obligation.revision !== draftRevision) {
        throw new ConflictError("El documento cambió. Actualiza la conciliación y vuelve a revisarlo.");
      }
      await this.activeProject(obligation.projectId);
      await repository.transitionObligation(obligationId, draftRevision, "posted", this.now());
    }
    return repository.addAllocation({
      id: uuid(this.newId()), idempotencyKey, cashMovementId: movement.id, obligationId: obligation.id,
      amountCents, reversalOf: null, reason: null, createdBy: actorId,
    });
  }

  async reverseAllocation(actorId: number, allocationIdValue: string, reasonValue: unknown) {
    const actor = await this.admin(actorId);
    const allocationId = uuid(allocationIdValue, "allocationId");
    const reason = text(reasonValue, "reason", 500, 3);
    return this.store.transaction(async (repository: ProjectFinanceRepository) => {
      const allocation = await repository.allocation(allocationId);
      if (!allocation || allocation.reversalOf) throw new NotFoundError("Conciliación financiera");
      await repository.lockAllocationBalances(allocation.cashMovementId, allocation.obligationId);
      const existing = await repository.reversalFor(allocation.id);
      if (existing) {
        if (existing.reason === reason && existing.createdBy === actor.id) return existing;
        throw new ConflictError("La conciliación ya fue revertida con otro motivo");
      }
      return repository.addAllocation({
        id: uuid(this.newId()), idempotencyKey: `reversal:${allocation.id}`, cashMovementId: allocation.cashMovementId,
        obligationId: allocation.obligationId, amountCents: allocation.amountCents,
        reversalOf: allocation.id, reason, createdBy: actor.id,
      });
    });
  }

  async costComparison(actorId: number, projectIdValue: number) {
    await this.admin(actorId);
    const projectId = positiveId(projectIdValue, "projectId");
    if (!await this.projects.findById(projectId)) throw new NotFoundError("Obra");
    return { projectId, rows: compareProjectCosts(await this.store.costComparison(projectId)) };
  }

  async summary(actorId: number, projectIdValue: number) {
    await this.admin(actorId);
    const projectId = positiveId(projectIdValue, "projectId");
    if (!(await this.projects.findById(projectId))) throw new NotFoundError("Obra");
    const input = await this.store.summaryInput(projectId);
    const reconciled = reconcileHistoricalFinancialSummary(input);
    return calculateProjectFinancialSummary(reconciled.input);
  }
}
