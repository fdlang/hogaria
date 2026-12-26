import { EXPENSE_CAPTURE_STATUSES, EXPENSE_UPLOAD_MIME_TYPES, privateUploadSizeError, reconcileExpenseReview, isExpenseCaptureHash, type ExpenseCaptureStatus, type ExpenseReviewLine } from "@reformapro/domain";
import { ConflictError, ForbiddenError, NotFoundError, RateLimitError, ValidationError } from "@reformapro/domain/errors";
import type { IProjectRepository, IUserRepository } from "@reformapro/domain/repositories";
import type { IFileRepository, IFileStorage } from "./file.use-cases.js";
import { ExpenseAnalysisError, type ExpenseAnalyzer, type ExpenseCaptureStore } from "./expense-capture.ports.js";
import type { ICooldownGate } from "./solicitud.use-cases.js";
import type { ProjectFinanceRepository } from "./project-finance.ports.js";
import { expenseCategoryDirectory, expenseCategoryKey, normalizeExpenseCategory, validateExpenseReclassification } from "@reformapro/domain";

const SUPPORTED_DOCUMENT_MIMES = new Set<string>(EXPENSE_UPLOAD_MIME_TYPES);
const analysisMessages: Record<ExpenseAnalysisError["reason"], string> = {
  credentials: "OpenAI no acepta la clave configurada. Comprueba OPENAI_API_KEY en el entorno de producción.",
  access: "OpenAI ha denegado el análisis. Comprueba el permiso Responses → Write y el acceso al modelo en el proyecto.",
  quota: "El proyecto de OpenAI no tiene cuota disponible. Comprueba los créditos, el saldo y los límites de gasto del proyecto y la clave.",
  rate: "OpenAI ha limitado temporalmente las solicitudes. Espera un minuto antes de reintentar.",
  input: "OpenAI ha rechazado el archivo o la configuración del análisis. Prueba con una foto JPEG nítida de un solo justificante.",
  model: "El modelo de lectura no está disponible para este proyecto de OpenAI. Revisa EXPENSE_AI_MODEL y los modelos permitidos.",
  timeout: "OpenAI ha tardado demasiado. Prueba con una imagen o un PDF más corto.",
  incomplete: "OpenAI no devolvió un desglose utilizable. Puedes completar la revisión manualmente.",
  unavailable: "El servicio de lectura con IA no está disponible en este momento.",
};

function positiveInteger(value: unknown, field: string, maximum = Number.MAX_SAFE_INTEGER): number {
  const parsed = typeof value === "string" && value.trim() ? Number(value) : value;
  if (!Number.isSafeInteger(parsed) || Number(parsed) < 1 || Number(parsed) > maximum) throw new ValidationError("Valor no válido", field);
  return Number(parsed);
}

export class ExpenseCaptureUseCases {
  constructor(
    private readonly users: IUserRepository,
    private readonly projects: IProjectRepository,
    private readonly files: Pick<IFileRepository, "findById">,
    private readonly store: ExpenseCaptureStore,
    private readonly newId: () => string,
    private readonly analysis?: { analyzer: ExpenseAnalyzer; storage: Pick<IFileStorage, "get">; gate: ICooldownGate },
    private readonly planCategories?: Pick<ProjectFinanceRepository, "approvedCostPlanCategories">,
  ) {}

  private async admin(actorId: number) {
    const actor = await this.users.findById(positiveInteger(actorId, "actorId"));
    if (!actor?.activo || actor.rol !== "admin") throw new ForbiddenError();
    return actor;
  }

  async analysisAvailability(actorId: number) {
    await this.admin(actorId);
    return { enabled: Boolean(this.analysis) };
  }
  async categories(actorId: number) {
    await this.admin(actorId);
    return [...new Set((await this.categoryNames()).values())];
  }

  private async categoryNames() {
    const [reviewed, planned] = await Promise.all([
      this.store.categories(),
      this.planCategories?.approvedCostPlanCategories() ?? [],
    ]);
    return expenseCategoryDirectory(reviewed, planned);
  }

  async suggest(actorId: number, projectId: number, id: string, input: Record<string, unknown>) {
    await this.admin(actorId);
    if (!this.analysis) throw new ConflictError("La lectura con IA no está habilitada. Puedes completar el desglose manualmente.");
    if (input.confirm !== true) throw new ValidationError("Confirma el envío del justificante al servicio de IA");
    const revision = positiveInteger(input.expectedRevision, "expectedRevision");
    if (!/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(id)) throw new ValidationError("Justificante inválido");
    const project = await this.projects.findById(projectId);
    if (!project) throw new NotFoundError("Obra");
    if (project.archivedAt) throw new ConflictError("La obra está archivada");
    const capture = await this.store.find(projectId, id);
    if (!capture) throw new NotFoundError("Justificante");
    if (capture.revision !== revision || !["pending_analysis", "review_required"].includes(capture.status)) {
      throw new ConflictError("El justificante ha cambiado. Cierra y vuelve a abrir la revisión.");
    }
    const file = await this.files.findById(capture.fileId);
    if (!file || file.projectId !== projectId || file.deleting || !file.sensitive || file.classification !== "reservado" ||
      file.contentSha256 !== capture.contentSha256 || !SUPPORTED_DOCUMENT_MIMES.has(file.tipo)) throw new NotFoundError("Archivo reservado");
    const { analyzer, storage, gate } = this.analysis;
    if (!await gate.check(`expense-analysis:actor:${actorId}`, 10, 60_000) ||
      !await gate.check(`expense-analysis:capture:${id}`, 1, 45_000)) throw new RateLimitError();
    let bytes: Uint8Array;
    try { bytes = await storage.get(file.storageKey); }
    catch {
      throw new ConflictError("No se pudo recuperar el justificante privado. Comprueba si puedes descargar el original.");
    }
    const sizeError = privateUploadSizeError(bytes.length, "expense");
    if (sizeError) throw new ValidationError(sizeError);
    try { return await analyzer.analyze(bytes, file.tipo); }
    catch (error) {
      const reason = error instanceof ExpenseAnalysisError ? error.reason : "unavailable";
      throw new ConflictError(analysisMessages[reason]);
    }
  }

  async list(actorId: number, input: Record<string, unknown>) {
    await this.admin(actorId);
    const projectId = positiveInteger(input.projectId, "projectId");
    if (!await this.projects.findById(projectId)) throw new NotFoundError("Obra");
    const page = input.page == null || input.page === "" ? 1 : positiveInteger(input.page, "page", 100_000);
    const limit = input.limit == null || input.limit === "" ? 20 : positiveInteger(input.limit, "limit", 100);
    let status: ExpenseCaptureStatus | undefined;
    if (input.status != null && input.status !== "") {
      if (typeof input.status !== "string" || !EXPENSE_CAPTURE_STATUSES.includes(input.status as ExpenseCaptureStatus)) throw new ValidationError("Estado no válido", "status");
      status = input.status as ExpenseCaptureStatus;
    }
    return this.store.list({ projectId, page, limit, ...(status ? { status } : {}) });
  }

  async create(actorId: number, input: Record<string, unknown>) {
    const actor = await this.admin(actorId);
    const projectId = positiveInteger(input.projectId, "projectId");
    const project = await this.projects.findById(projectId);
    if (!project) throw new NotFoundError("Obra");
    if (project.archivedAt) throw new ConflictError("La obra está archivada");
    const fileId = positiveInteger(input.fileId, "fileId");
    const file = await this.files.findById(fileId);
    if (!file || file.projectId !== projectId || file.deleting) throw new NotFoundError("Archivo");
    if (!file.sensitive || file.classification !== "reservado") throw new ValidationError("El justificante debe ser un archivo privado reservado", "fileId");
    if (!SUPPORTED_DOCUMENT_MIMES.has(file.tipo)) throw new ValidationError("Formato de justificante no compatible", "fileId");
    const contentSha256 = file.contentSha256 ?? "";
    if (!isExpenseCaptureHash(contentSha256)) throw new ValidationError("Vuelve a subir el archivo para generar su huella de seguridad", "fileId");
    const existing = await this.store.findActiveByHash(projectId, contentSha256);
    if (existing) return existing;
    return this.store.add({ id: this.newId(), projectId, fileId, contentSha256, status: "pending_analysis", createdBy: actor.id });
  }

  async saveReview(actorId: number, projectId: number, id: string, input: Record<string, unknown>) {
    await this.admin(actorId);
    const project = await this.projects.findById(projectId);
    if (!project) throw new NotFoundError("Obra");
    if (project.archivedAt) throw new ConflictError("La obra está archivada");
    if (!/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(id)) throw new ValidationError("Justificante inválido");
    const revision = positiveInteger(input.expectedRevision, "expectedRevision");
    const supplierName = typeof input.supplierName === "string" ? input.supplierName.trim() : "";
    const { documentKind, baseCents, taxCents, lines } = input;
    if (!supplierName || supplierName.length > 160 || (documentKind !== "supplier_invoice" && documentKind !== "expense_receipt")) {
      throw new ValidationError("Indica el proveedor y el tipo de documento");
    }
    if (typeof baseCents !== "number" || !Number.isSafeInteger(baseCents) || baseCents < 0 ||
      typeof taxCents !== "number" || !Number.isSafeInteger(taxCents) || taxCents < 0 || !Array.isArray(lines) || lines.length > 100) {
      throw new ValidationError("Revisa los importes y los conceptos");
    }
    const reviewLines = await this.parseReviewLines(lines);
    let grossCents: number;
    try { grossCents = reconcileExpenseReview(reviewLines, baseCents, taxCents); }
    catch (error) { throw new ValidationError((error as Error).message); }
    await this.store.saveReview(projectId, id, revision, actorId, { supplierName, documentKind, baseCents, taxCents, grossCents, reviewLines });
  }

  private async parseReviewLines(lines: unknown[]) {
    const categoryNames = await this.categoryNames();
    return lines.map((line: unknown) => {
      if (!line || typeof line !== "object") throw new ValidationError("Concepto inválido");
      const { description, category, grossCents, taxCents: lineTax } = line as ExpenseReviewLine;
      if (typeof description !== "string") throw new ValidationError("Descripción inválida");
      const name = normalizeExpenseCategory(category);
      if (!name) throw new ValidationError("Introduce una categoría válida de hasta 80 caracteres");
      const key = expenseCategoryKey(name);
      const canonical = categoryNames.get(key) ?? name;
      categoryNames.set(key, canonical);
      return { description: description.trim(), category: canonical, grossCents, ...(lineTax === undefined ? {} : { taxCents: lineTax }) };
    });
  }

  async reclassify(actorId: number, projectId: number, id: string, input: Record<string, unknown>) {
    await this.admin(actorId);
    if (!/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(id)) throw new ValidationError("Justificante inválido");
    const project = await this.projects.findById(projectId);
    if (!project) throw new NotFoundError("Obra");
    if (project.archivedAt) throw new ConflictError("La obra está archivada");
    const revision = input.expectedRevision === 0 ? 0 : positiveInteger(input.expectedRevision, "expectedRevision", 2147483646);
    const reason = typeof input.reason === "string" ? input.reason.trim() : "";
    if (reason.length < 5 || reason.length > 500 || !Array.isArray(input.lines) || input.lines.length > 100) {
      throw new ValidationError("Indica el motivo y revisa los conceptos");
    }
    const capture = await this.store.find(projectId, id);
    if (!capture) throw new NotFoundError("Justificante");
    if (capture.status !== "approved" || capture.baseCents === null || capture.taxCents === null) throw new ConflictError("El justificante debe estar confirmado");
    const lines = await this.parseReviewLines(input.lines);
    try { validateExpenseReclassification(lines, capture.baseCents, capture.taxCents); }
    catch (error) { throw new ValidationError((error as Error).message); }
    await this.store.reclassify({ projectId, id, revision, actorId, reason, lines });
  }

  async classificationHistory(actorId: number, projectId: number, id: string, beforeValue: unknown) {
    await this.admin(actorId);
    if (!/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(id)) throw new ValidationError("Justificante inválido");
    const before = beforeValue === undefined ? null : positiveInteger(beforeValue, "before", 2147483647);
    const capture = await this.store.find(projectId, id);
    if (capture?.status !== "approved") throw new NotFoundError("Justificante confirmado");
    const pageSize = 20;
    const entries = await this.store.classificationHistory(projectId, id, before, pageSize + 1);
    const visible = entries.slice(0, pageSize);
    const actors = new Map(await Promise.all([...new Set(visible.map(entry => entry.actorId))]
      .map(async id => [id, (await this.users.findById(id))?.nombre ?? null] as const)));
    const items = visible.map(entry => ({ ...entry, actorName: actors.get(entry.actorId) ?? null }));
    const nextBefore = entries.length > pageSize ? items[pageSize - 1]!.revision : null;
    return { items, nextBefore, originalLines: nextBefore === null ? capture.reviewLines : null };
  }

  async confirm(actorId: number, projectId: number, id: string, input: Record<string, unknown>) {
    await this.admin(actorId);
    const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
    const partyId = typeof input.partyId === "string" ? input.partyId : "";
    const reference = typeof input.reference === "string" ? input.reference.trim() : "";
    if (!uuid.test(id) || !uuid.test(partyId)) throw new ValidationError("Selecciona una contraparte válida");
    if (input.confirm !== true || !reference || reference.length > 160) throw new ValidationError("Indica la referencia y confirma el gasto");
    const project = await this.projects.findById(projectId);
    if (!project) throw new NotFoundError("Obra");
    if (project.archivedAt) throw new ConflictError("La obra está archivada");
    const revision = positiveInteger(input.expectedRevision, "expectedRevision");
    return { obligationId: await this.store.confirm({ projectId, id, revision, actorId, partyId, reference,
      obligationId: this.newId(), attachmentId: this.newId(), at: new Date().toISOString() }) };
  }
}
