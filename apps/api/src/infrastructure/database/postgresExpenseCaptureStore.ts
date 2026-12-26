import type { Pool, QueryResult } from "pg";
import { canTransitionExpenseCapture, reconcileExpenseReview, isFinancialObligationClassificationValid, type ExpenseCapture } from "@reformapro/domain";
import { ConflictError } from "@reformapro/domain/errors";
import type { ConfirmExpense, ExpenseCapturePageQuery, ExpenseCaptureStore, NewExpenseCapture, ExpenseReview, ExpenseReclassification, ExpenseClassificationEvent } from "../../application/use-cases/expense-capture.ports.js";
import type { ProjectFinanceRepository, ProjectFinanceStore } from "../../application/use-cases/project-finance.ports.js";
import { PgProjectFinanceRepository } from "./postgresProjectFinanceStore.js";

type Row = Record<string, unknown>;
const iso = (value: unknown): string => value instanceof Date ? value.toISOString() : new Date(String(value)).toISOString();
const nullableIso = (value: unknown): string | null => value == null ? null : iso(value);
const nullableText = (value: unknown): string | null => value == null ? null : String(value);
const nullableNumber = (value: unknown): number | null => value == null ? null : Number(value);

function map(row: Row): ExpenseCapture {
  return {
    id: String(row.id), projectId: Number(row.project_id), fileId: Number(row.file_id), contentSha256: String(row.content_sha256),
    status: row.status as ExpenseCapture["status"], category: row.category as ExpenseCapture["category"],
    documentKind: row.document_kind as ExpenseCapture["documentKind"], supplierName: nullableText(row.supplier_name),
    documentNumber: nullableText(row.document_number), issuedOn: row.issued_on == null ? null : String(row.issued_on).slice(0, 10),
    baseCents: nullableNumber(row.base_cents), taxCents: nullableNumber(row.tax_cents), grossCents: nullableNumber(row.gross_cents),
    confidenceBasisPoints: nullableNumber(row.confidence_basis_points), obligationId: nullableText(row.obligation_id),
    revision: Number(row.revision), createdBy: Number(row.created_by), reviewedBy: nullableNumber(row.reviewed_by),
    reviewedAt: nullableIso(row.reviewed_at), rejectionReason: nullableText(row.rejection_reason),
    createdAt: iso(row.created_at), updatedAt: iso(row.updated_at),
    reviewLines: row.review_lines as ExpenseCapture["reviewLines"],
  };
}

async function postReviewedExpense(capture: ExpenseCapture, input: ConfirmExpense, finance: ProjectFinanceRepository) {
  const { documentKind, baseCents, taxCents, grossCents } = capture;
  if (!canTransitionExpenseCapture(capture.status, "approved") || capture.revision !== input.revision ||
    !capture.reviewedBy || !documentKind || baseCents === null || taxCents === null || grossCents === null) {
    throw new ConflictError("Guarda el desglose vigente antes de confirmar el gasto");
  }
  try {
    if (reconcileExpenseReview(capture.reviewLines, baseCents, taxCents) !== grossCents) throw new RangeError();
  } catch {
    throw new ConflictError("Los importes del justificante no coinciden");
  }
  const party = await finance.party(input.partyId);
  if (!party || party.archivedAt || !isFinancialObligationClassificationValid("payable", documentKind, party.kind)) {
    throw new ConflictError("Selecciona una contraparte de costes activa");
  }
  const obligation = await finance.addObligation({
    id: input.obligationId, projectId: input.projectId, partyId: input.partyId, direction: "payable",
    sourceType: documentKind, sourceId: input.reference, currency: "EUR", baseCents, taxCents, grossCents,
    status: "draft", createdBy: input.actorId,
  });
  if (obligation.id !== input.obligationId) throw new ConflictError("Ya existe un documento de esta contraparte con la misma referencia");
  await finance.addFinancialAttachment({
    id: input.attachmentId, projectId: input.projectId, fileId: capture.fileId, kind: documentKind,
    targetType: "obligation", targetId: obligation.id, createdBy: input.actorId,
  });
  await finance.transitionObligation(obligation.id, obligation.revision, "posted", input.at);
  return obligation.id;
}

async function confirmedRetry(capture: ExpenseCapture, input: ConfirmExpense, finance: ProjectFinanceRepository) {
  const obligation = capture.obligationId ? await finance.obligation(capture.obligationId) : null;
  if (!obligation || obligation.partyId !== input.partyId || obligation.sourceId !== input.reference ||
    capture.revision !== input.revision + 1) throw new ConflictError("El justificante ya está confirmado");
  return obligation.id;
}

export class PostgresExpenseCaptureStore implements ExpenseCaptureStore {
  constructor(private readonly pool: Pool) {}
  async classificationHistory(projectId: number, id: string, before: number | null, limit: number): Promise<ExpenseClassificationEvent[]> {
    const { rows } = await this.pool.query(`
      SELECT history.revision, history.reason, history.changed_by, history.changed_at, history.review_lines
      FROM expense_capture_reclassifications history
      JOIN expense_captures capture ON capture.id=history.capture_id
      WHERE capture.project_id=$1 AND capture.id=$2 AND capture.status='approved'
        AND ($3::integer IS NULL OR history.revision<$3)
      ORDER BY history.revision DESC LIMIT $4
    `, [projectId, id, before, limit]);
    return rows.map(row => ({ revision: Number(row.revision), reason: String(row.reason), actorId: Number(row.changed_by), changedAt: iso(row.changed_at), lines: row.review_lines as ExpenseClassificationEvent["lines"] }));
  }
  async reclassify(input: ExpenseReclassification) {
    try {
      const { rowCount } = await this.pool.query(`
        INSERT INTO expense_capture_reclassifications(capture_id,revision,review_lines,reason,changed_by)
        SELECT e.id,$3::integer+1,$4::jsonb,$5,$6
        FROM expense_captures e
        JOIN projects p ON p.id=e.project_id
        JOIN financial_obligations o ON o.id=e.obligation_id AND o.project_id=e.project_id
        WHERE e.project_id=$1 AND e.id=$2 AND e.status='approved' AND o.status='posted'
          AND o.base_cents=e.base_cents AND o.tax_cents=e.tax_cents AND o.gross_cents=e.gross_cents
          AND NULLIF(p.payload->>'archivedAt','') IS NULL
          AND COALESCE((SELECT max(revision) FROM expense_capture_reclassifications WHERE capture_id=e.id),0)=$3
        FOR SHARE OF p,o
      `, [input.projectId, input.id, input.revision, JSON.stringify(input.lines), input.reason, input.actorId]);
      if (rowCount === 1) return;
    } catch (error) {
      if ((error as { code?: string }).code !== "23505") throw error;
    }
    throw new ConflictError("La clasificación ha cambiado o el documento ya no está disponible. Actualiza los justificantes.");
  }
  async categories() {
    const result = await this.pool.query(`SELECT DISTINCT line->>'category' AS category
      FROM expense_captures capture
      LEFT JOIN LATERAL (SELECT review_lines FROM expense_capture_reclassifications
        WHERE capture_id=capture.id ORDER BY revision DESC LIMIT 1) latest ON true
      CROSS JOIN LATERAL jsonb_array_elements(COALESCE(latest.review_lines,capture.review_lines)) AS line
      WHERE capture.status IN ('review_required','approved') AND jsonb_typeof(line->'category')='string'`);
    return result.rows.map(row => String(row.category));
  }
  async find(projectId: number, id: string) {
    const row = (await this.pool.query("SELECT * FROM expense_captures WHERE project_id=$1 AND id=$2", [projectId, id])).rows[0];
    return row ? map(row) : null;
  }
  async confirm(input: ConfirmExpense) {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const project = (await client.query("SELECT payload FROM projects WHERE id=$1 FOR SHARE", [input.projectId])).rows[0];
      const row = (await client.query("SELECT * FROM expense_captures WHERE project_id=$1 AND id=$2 FOR UPDATE", [input.projectId, input.id])).rows[0];
      if (!project || !row) throw new ConflictError("No se encontró el justificante de esta obra");
      const capture = map(row);
      const finance = new PgProjectFinanceRepository(client);
      let obligationId: string;
      if (capture.status === "approved") {
        obligationId = await confirmedRetry(capture, input, finance);
      } else {
        if (project.payload.archivedAt) throw new ConflictError("La obra está archivada");
        await client.query("SELECT id FROM financial_parties WHERE id=$1 FOR SHARE", [input.partyId]);
        obligationId = await postReviewedExpense(capture, input, finance);
        await client.query(`UPDATE expense_captures SET status='approved', obligation_id=$2, document_number=$3,
          reviewed_by=$4, reviewed_at=$5, revision=revision+1 WHERE id=$1`,
          [input.id, obligationId, input.reference, input.actorId, input.at]);
      }
      await client.query("COMMIT");
      return obligationId;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally { client.release(); }
  }
  async hasFile(fileId: number) {
    return (await this.pool.query("SELECT 1 FROM expense_captures WHERE file_id=$1", [fileId])).rowCount === 1;
  }
  async saveReview(projectId: number, id: string, revision: number, actorId: number, review: ExpenseReview) {
    const result = await this.pool.query(`WITH active AS (
      SELECT id FROM projects WHERE id=$1 AND NULLIF(payload->>'archivedAt','') IS NULL FOR SHARE
    ) UPDATE expense_captures SET status='review_required', document_kind=$5, supplier_name=$6,
      base_cents=$7, tax_cents=$8, gross_cents=$9, review_lines=$10, reviewed_by=$4, reviewed_at=now(),
      revision=revision+1
      WHERE project_id IN (SELECT id FROM active) AND id=$2 AND revision=$3
        AND status IN ('pending_analysis','review_required')`,
      [projectId, id, revision, actorId, review.documentKind, review.supplierName, review.baseCents,
        review.taxCents, review.grossCents, JSON.stringify(review.reviewLines)]);
    if (result.rowCount !== 1) throw new ConflictError("El justificante ha cambiado o ya no admite revisión");
  }
  async findActiveByHash(projectId: number, contentSha256: string) {
    const row = (await this.pool.query("SELECT * FROM expense_captures WHERE project_id=$1 AND content_sha256=$2 AND status<>'rejected'", [projectId, contentSha256])).rows[0];
    return row ? map(row) : null;
  }
  async list(query: ExpenseCapturePageQuery) {
    const values: unknown[] = [query.projectId];
    const where = ["project_id=$1"];
    if (query.status) { values.push(query.status); where.push(`status=$${values.length}`); }
    const count = Number((await this.pool.query(`SELECT COUNT(*)::int total FROM expense_captures WHERE ${where.join(" AND ")}`, values)).rows[0]?.total ?? 0);
    values.push((query.page - 1) * query.limit, query.limit);
    const result = await this.pool.query(`SELECT capture.*,file.payload->>'nombre' file_name,file.payload->>'tipo' mime_type,
      latest.review_lines AS classified_lines, COALESCE(latest.revision,0) AS classification_revision,
      (obligation.status IS NOT DISTINCT FROM 'posted') AS can_reclassify
      FROM expense_captures capture JOIN project_files file ON file.id=capture.file_id
      LEFT JOIN financial_obligations obligation ON obligation.id=capture.obligation_id AND obligation.project_id=capture.project_id
      LEFT JOIN LATERAL (SELECT review_lines,revision FROM expense_capture_reclassifications
        WHERE capture_id=capture.id ORDER BY revision DESC LIMIT 1) latest ON true
      WHERE ${where.map(value => `capture.${value}`).join(" AND ")} ORDER BY capture.created_at DESC,capture.id DESC OFFSET $${values.length - 1} LIMIT $${values.length}`, values) as QueryResult<Row>;
    return { items: result.rows.map(row => ({ ...map({ ...row, review_lines: row.classified_lines ?? row.review_lines }),
      classificationRevision: Number(row.classification_revision), canReclassify: row.can_reclassify === true,
      fileName: String(row.file_name), mimeType: String(row.mime_type) })), total: count, page: query.page, limit: query.limit, pages: Math.max(1, Math.ceil(count / query.limit)) };
  }
  async add(value: NewExpenseCapture) {
    try {
      const row = (await this.pool.query(`INSERT INTO expense_captures(id,project_id,file_id,content_sha256,status,created_by)
        VALUES($1,$2,$3,$4,$5,$6) RETURNING *`, [value.id, value.projectId, value.fileId, value.contentSha256, value.status, value.createdBy])).rows[0];
      return map(row);
    } catch (error) {
      if ((error as { code?: string }).code === "23505") {
        const existing = await this.findActiveByHash(value.projectId, value.contentSha256);
        if (existing) return existing;
        throw new ConflictError("El archivo ya forma parte de otra captura de gasto");
      }
      if (["23503", "P0001"].includes((error as { code?: string }).code ?? "")) throw new ConflictError("El justificante o la obra ya no están disponibles");
      throw error;
    }
  }
}

export class MemoryExpenseCaptureStore implements ExpenseCaptureStore {
  private readonly classifications = new Map<string, Array<ExpenseReclassification & { changedAt: string }>>();
  async classificationHistory(projectId: number, id: string, before: number | null, limit: number): Promise<ExpenseClassificationEvent[]> {
    const capture = this.items.get(id);
    if (capture?.projectId !== projectId || capture.status !== "approved") return [];
    return [...(this.classifications.get(id) ?? [])].reverse()
      .filter(event => before === null || event.revision + 1 < before).slice(0, limit)
      .map(event => ({ revision: event.revision + 1, reason: event.reason, actorId: event.actorId, changedAt: event.changedAt, lines: event.lines }));
  }
  async reclassify(input: ExpenseReclassification) {
    const item = this.items.get(input.id);
    const obligation = item?.obligationId ? await this.finance?.obligation(item.obligationId) : null;
    const history = this.classifications.get(input.id) ?? [];
    if (item?.projectId !== input.projectId || item.status !== "approved" || obligation?.status !== "posted" ||
      obligation.projectId !== input.projectId || history.length !== input.revision ||
      obligation.baseCents !== item.baseCents || obligation.taxCents !== item.taxCents || obligation.grossCents !== item.grossCents) {
      throw new ConflictError("La clasificación ha cambiado o el documento ya no está disponible. Actualiza los justificantes.");
    }
    this.classifications.set(input.id, [...history, { ...input, changedAt: new Date().toISOString() }]);
  }
  reviewedLinesForExpense(projectId: number, obligationId: string): ExpenseCapture["reviewLines"] {
    const matches = [...this.items.values()].filter(item => item.projectId === projectId && item.obligationId === obligationId && item.status === "approved");
    if (matches.length !== 1) return [];
    return this.classifications.get(matches[0]!.id)?.at(-1)?.lines ?? matches[0]!.reviewLines;
  }
  async categories() {
    return [...this.items.values()].filter(item => item.status === "review_required" || item.status === "approved")
      .flatMap(item => (this.classifications.get(item.id)?.at(-1)?.lines ?? item.reviewLines).map(line => line.category));
  }
  private readonly items = new Map<string, ExpenseCapture>();
  private confirmationQueue: Promise<unknown> = Promise.resolve();
  constructor(private readonly finance?: ProjectFinanceStore) {}
  async find(projectId: number, id: string) {
    const capture = this.items.get(id);
    return capture?.projectId === projectId ? capture : null;
  }
  confirm(input: ConfirmExpense): Promise<string> {
    const result = this.confirmationQueue.then(() => this.confirmInMemory(input));
    this.confirmationQueue = result.catch(() => undefined);
    return result;
  }
  private async confirmInMemory(input: ConfirmExpense) {
    const capture = this.items.get(input.id);
    if (!this.finance || !capture || capture.projectId !== input.projectId) throw new ConflictError("No se encontró el justificante de esta obra");
    const finance = this.finance;
    if (capture.status === "approved") return confirmedRetry(capture, input, finance);
    return finance.transaction(async repository => {
      const obligationId = await postReviewedExpense(capture, input, repository);
      if (this.items.get(input.id) !== capture) throw new ConflictError("El justificante ha cambiado");
      this.items.set(input.id, { ...capture, status: "approved", obligationId, documentNumber: input.reference,
        revision: capture.revision + 1, reviewedBy: input.actorId, reviewedAt: input.at, updatedAt: input.at });
      return obligationId;
    });
  }
  async hasFile(fileId: number) {
    return [...this.items.values()].some(item => item.fileId === fileId);
  }
  async saveReview(projectId: number, id: string, revision: number, actorId: number, review: ExpenseReview) {
    const current = this.items.get(id);
    if (!current || current.projectId !== projectId || current.revision !== revision ||
      !["pending_analysis", "review_required"].includes(current.status)) throw new ConflictError("El justificante ha cambiado o ya no admite revisión");
    const now = new Date().toISOString();
    this.items.set(id, { ...current, ...review, status: "review_required", reviewedBy: actorId,
      reviewedAt: now, updatedAt: now, revision: revision + 1 });
  }
  async findActiveByHash(projectId: number, contentSha256: string) {
    return [...this.items.values()].find(item => item.projectId === projectId && item.contentSha256 === contentSha256 && item.status !== "rejected") ?? null;
  }
  async list(query: ExpenseCapturePageQuery) {
    const all = [...this.items.values()].filter(item => item.projectId === query.projectId && (!query.status || item.status === query.status))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
    const start = (query.page - 1) * query.limit;
    const items = await Promise.all(all.slice(start, start + query.limit).map(async item => {
      const history = this.classifications.get(item.id) ?? [];
      const obligation = item.obligationId ? await this.finance?.obligation(item.obligationId) : null;
      return { ...item, reviewLines: history.at(-1)?.lines ?? item.reviewLines, classificationRevision: history.length,
        canReclassify: obligation?.status === "posted", fileName: `Archivo ${item.fileId}`, mimeType: "application/octet-stream" };
    }));
    return { items, total: all.length, page: query.page, limit: query.limit, pages: Math.max(1, Math.ceil(all.length / query.limit)) };
  }
  async add(value: NewExpenseCapture) {
    const existing = [...this.items.values()].find(item => item.projectId === value.projectId &&
      item.contentSha256 === value.contentSha256 && item.status !== "rejected");
    if (existing) return existing;
    if ([...this.items.values()].some(item => item.fileId === value.fileId)) throw new ConflictError("El archivo ya forma parte de otra captura de gasto");
    const now = new Date().toISOString();
    const saved: ExpenseCapture = { ...value, category: null, documentKind: null, supplierName: null, documentNumber: null, issuedOn: null,
      baseCents: null, taxCents: null, grossCents: null, confidenceBasisPoints: null, obligationId: null, revision: 1,
      reviewedBy: null, reviewedAt: null, rejectionReason: null, reviewLines: [], createdAt: now, updatedAt: now };
    this.items.set(saved.id, saved); return saved;
  }
}
