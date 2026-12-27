import type { Pool, PoolClient, QueryResult } from "pg";
import type {
  CashAllocation,
  CashBoxOpening,
  BankAccount,
  CashMovement,
  CostComparisonAmount,
  ExpenseReviewLine,
  CostPlanEntry,
  CostPlanVersion,
  FinancialObligation,
  FinancialAttachment,
  FinancialParty,
  ProjectFinancialSummaryInput,
  TreasuryTransfer,
  TreasuryBalanceCheck,
  TreasuryTransferInput,
  HistoricalImportReview,
} from "@reformapro/domain";
import { canAssignToBankAccount, canAssignToCashBox, expenseNetCosts, historicalProjectKey } from "@reformapro/domain";
import { ConflictError } from "@reformapro/domain/errors";
import type {
  NewCashAllocation,
  NewCashMovement,
  NewCostPlanEntry,
  NewCostPlanVersion,
  NewFinancialObligation,
  NewFinancialParty,
  NewFinancialAttachment,
  CashMovementListItem,
  CashMovementPageQuery,
  CashAllocationListItem,
  FinancePage,
  FinancialObligationListItem,
  FinancialObligationPageQuery,
  FinancialPartyPageQuery,
  ProjectFinanceRepository,
  ProjectFinanceStore,
  CostPlanEntryListItem,
  CostPlanEntryDetails,
  CostPlanEntryPageQuery,
  FinancialAttachmentListItem,
} from "../../application/use-cases/project-finance.ports.js";

type Queryable = Pick<Pool, "query"> | Pick<PoolClient, "query">;
type Row = Record<string, unknown>;

const iso = (value: unknown): string => value instanceof Date ? value.toISOString() : new Date(String(value)).toISOString();
const nullableIso = (value: unknown): string | null => value == null ? null : iso(value);
const dateOnly = (value: unknown): string => value instanceof Date
  ? `${String(value.getFullYear()).padStart(4, "0")}-${String(value.getMonth() + 1).padStart(2, "0")}-${String(value.getDate()).padStart(2, "0")}`
  : String(value).slice(0, 10);
const nullableDateOnly = (value: unknown): string | null => value == null ? null : dateOnly(value);
function safeCents(value: unknown): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed)) throw new RangeError("Importe financiero fuera del rango seguro");
  return parsed;
}

function sameTreasuryTransfer(current: TreasuryTransfer | null, input: TreasuryTransferInput, actorId: number) {
  return current?.createdBy === actorId && current.sourceBankId === input.sourceBankId &&
    current.destinationBankId === input.destinationBankId && current.occurredOn === input.occurredOn &&
    current.amountCents === input.amountCents && current.reference === input.reference;
}

function sameTreasuryBalanceCheck(current: TreasuryBalanceCheck | null, check: TreasuryBalanceCheck) {
  return current?.checkedBy === check.checkedBy && current.bankAccountId === check.bankAccountId &&
    current.recordedCents === check.recordedCents && current.verifiedCents === check.verifiedCents && current.note === check.note;
}

export class PgProjectFinanceRepository implements ProjectFinanceRepository {
  constructor(protected readonly db: Queryable) {}

  private mapHistoricalImport(row: Row): HistoricalImportReview {
    return { originId: String(row.origin_id), projectId: Number(row.project_id), row: Number(row.source_row),
      details: row.details as HistoricalImportReview["details"], status: row.status as HistoricalImportReview["status"],
      obligationId: row.obligation_id == null ? null : String(row.obligation_id),
      movementId: row.movement_id == null ? null : String(row.movement_id),
      ...(row.movement_status == null ? {} : { movementStatus: row.movement_status as CashMovement["status"] }),
      ...(row.movement_status === "draft" && row.movement_party_name != null ? { draftMovement: {
        occurredOn: dateOnly(row.movement_date), method: String(row.movement_method), partyName: String(row.movement_party_name),
      } } : {}),
      ...(row.movement_needs_review === true ? { movementNeedsReview: true } : {}),
      reviewNote: row.review_note == null ? null : String(row.review_note), reviewedCategory: row.reviewed_category == null ? null : String(row.reviewed_category) };
  }
  async historicalImportRows(projectId: number) {
    const result = await this.db.query(`SELECT entry.*, movement.status AS movement_status,
      movement.occurred_on AS movement_date, movement.method AS movement_method, party.name AS movement_party_name,
      (movement.status='confirmed' AND (
        SELECT COALESCE(SUM(CASE WHEN allocation.reversal_of IS NULL THEN allocation.amount_cents ELSE -allocation.amount_cents END),0)
        FROM cash_allocations allocation JOIN financial_obligations obligation ON obligation.id=allocation.obligation_id
        WHERE allocation.cash_movement_id=movement.id AND obligation.project_id=entry.project_id
      ) <> movement.amount_cents) AS movement_needs_review
      FROM financial_historical_import_rows entry LEFT JOIN cash_movements movement ON movement.id=entry.movement_id
      LEFT JOIN financial_parties party ON party.id=movement.party_id
      WHERE entry.project_id=$1 ORDER BY entry.source_row,entry.origin_id`, [projectId]);
    return result.rows.map(row => this.mapHistoricalImport(row));
  }
  async lockHistoricalImport(id: string) {
    const row = await this.one("SELECT * FROM financial_historical_import_rows WHERE origin_id=$1 FOR UPDATE", [id]);
    return row && this.mapHistoricalImport(row);
  }
  async lockHistoricalImportProject(projectId: number) {
    const project = await this.one("SELECT payload->>'archivedAt' AS archived FROM projects WHERE id=$1 FOR SHARE", [projectId]);
    if (!project || project.archived) throw new ConflictError("La obra ya no está disponible para importar");
  }
  async hasHistoricalExpenseCandidate(projectId: number, partyId: string, originId: string, grossCents: number, details: HistoricalImportReview["details"]) {
    return Boolean(await this.one(`SELECT 1 WHERE EXISTS (
      SELECT 1 FROM financial_obligations WHERE project_id=$1 AND party_id=$2 AND direction='payable' AND status<>'voided' AND gross_cents=$4
    ) OR EXISTS (
      SELECT 1 FROM financial_historical_import_rows WHERE project_id=$1 AND origin_id<>$3
        AND details->'expense'=to_jsonb($4::bigint) AND details->>'date'=$5
        AND lower(btrim(details->>'party'))=lower(btrim($6))
        AND lower(btrim(details->>'description'))=lower(btrim($7))
    ) OR EXISTS (
      SELECT 1 FROM expense_captures WHERE project_id=$1 AND status<>'rejected' AND gross_cents=$4
        AND ($5::text IS NULL OR issued_on=($5::text)::date OR issued_on IS NULL)
        AND (supplier_name IS NULL OR lower(btrim(supplier_name))=lower(btrim($6)))
    )`, [projectId, partyId, originId, grossCents, details.date, details.party, details.description]));
  }
  async lockHistoricalImportParty(id: string) {
    const row = await this.one("SELECT * FROM financial_parties WHERE id=$1 FOR UPDATE", [id]);
    return row && this.mapParty(row);
  }
  async hasHistoricalCashCandidate(partyId: string, direction: CashMovement["direction"], occurredOn: string, amountCents: number) {
    return Boolean(await this.one(`SELECT 1 FROM cash_movements WHERE party_id=$1 AND direction=$2
      AND occurred_on=$3 AND amount_cents=$4 AND status<>'reversed' LIMIT 1`, [partyId, direction, occurredOn, amountCents]));
  }
  async historicalImportRow(projectId: number, originId: string) {
    const row = await this.one("SELECT * FROM financial_historical_import_rows WHERE project_id=$1 AND origin_id=$2", [projectId, originId]);
    return row ? this.mapHistoricalImport(row) : null;
  }
  async historicalCashMatches(projectId: number, direction: CashMovement["direction"], amountCents: number, date: string | null, allocationLimit: number) {
    const result = await this.db.query(`SELECT movement.id, movement.party_id, party.name AS party_name, movement.occurred_on, movement.reference
      FROM cash_movements movement
      JOIN financial_parties party ON party.id=movement.party_id
      WHERE movement.status='confirmed' AND movement.direction=$2 AND movement.amount_cents=$3
        AND ($4::date IS NULL OR movement.occurred_on=$4::date)
        AND NOT EXISTS (SELECT 1 FROM financial_historical_import_rows entry WHERE entry.movement_id=movement.id)
        AND EXISTS (
          SELECT 1 FROM cash_allocations original
          JOIN financial_obligations obligation ON obligation.id=original.obligation_id
          LEFT JOIN cash_allocations reversal ON reversal.reversal_of=original.id
          WHERE original.cash_movement_id=movement.id AND original.reversal_of IS NULL
          HAVING COUNT(*) <= $5
            AND BOOL_AND(obligation.project_id=$1) FILTER (WHERE reversal.id IS NULL)
            AND SUM(original.amount_cents) FILTER (WHERE reversal.id IS NULL)=movement.amount_cents
        )
      ORDER BY movement.occurred_on DESC, movement.id DESC LIMIT 20`, [projectId, direction, amountCents, date, allocationLimit]);
    return result.rows.map(row => ({ id: String(row.id), partyId: String(row.party_id), partyName: String(row.party_name),
      occurredOn: dateOnly(row.occurred_on), reference: row.reference == null ? null : String(row.reference) }));
  }
  async stageHistoricalImports(rows: readonly HistoricalImportReview[], actorId: number) {
    await this.db.query(`INSERT INTO financial_historical_import_rows(origin_id,project_id,source_row,details,created_by)
      SELECT origin_id, project_id, source_row, details, $2
      FROM jsonb_to_recordset($1::jsonb) AS input(origin_id text, project_id bigint, source_row integer, details jsonb)
      ORDER BY origin_id COLLATE "C"
      ON CONFLICT(origin_id) DO NOTHING`, [JSON.stringify(rows.map(row => ({
        origin_id: row.originId, project_id: row.projectId, source_row: row.row, details: row.details,
      }))), actorId]);
    // A separate statement can see a conflicting insertion committed while the INSERT was waiting.
    const saved = await this.db.query(`SELECT * FROM financial_historical_import_rows
      WHERE origin_id = ANY($1::text[]) ORDER BY origin_id COLLATE "C" FOR UPDATE`, [rows.map(row => row.originId)]);
    return saved.rows.map(row => this.mapHistoricalImport(row));
  }
  async hasHistoricalImportDocument(id: string) {
    return Boolean(await this.one("SELECT 1 FROM financial_historical_import_rows WHERE obligation_id=$1", [id]));
  }
  async linkHistoricalMovement(id: string, movementId: string, actorId: number, note: string) {
    const saved = await this.writeOne(`UPDATE financial_historical_import_rows SET status='linked', movement_id=$2,
      reviewed_by=$3, reviewed_at=now(), review_note=$4 WHERE origin_id=$1 AND status='pending' RETURNING *`,
      [id, movementId, actorId, note], "El movimiento ya está asociado a otro apunte histórico");
    if (!saved) throw new ConflictError("La fila histórica ya fue revisada");
    return this.mapHistoricalImport(saved);
  }
  async finishHistoricalImport(id: string, status: "created" | "linked", obligationId: string, actorId: number, note: string | null, category?: string) {
    const saved = await this.writeOne(`UPDATE financial_historical_import_rows SET status=$2, obligation_id=$3, reviewed_by=$4, reviewed_at=now(),
      review_note=$5, reviewed_category=$6 WHERE origin_id=$1 AND status='pending' RETURNING *`,
      [id, status, obligationId, actorId, note, category ?? null], "El documento ya está asociado a otro apunte histórico");
    if (!saved) throw new ConflictError("La fila histórica ya fue revisada");
    return this.mapHistoricalImport(saved);
  }

  async approvedCostPlanCategories(): Promise<string[]> {
    const { rows } = await this.db.query<{ category: string }>(`
      SELECT DISTINCT entry.category
      FROM project_cost_plan_entries entry
      LEFT JOIN project_cost_plan_versions version ON version.id=entry.plan_version_id
      WHERE entry.status='approved' AND (entry.kind='commitment' OR version.status='approved')
    `);
    return rows.map(row => row.category);
  }

  async costComparison(projectId: number): Promise<CostComparisonAmount[]> {
    const result = await this.db.query(`WITH reviewed AS (
      SELECT expense.obligation_id, jsonb_agg(COALESCE(latest.review_lines,expense.review_lines))->0 AS lines
      FROM expense_captures expense
      LEFT JOIN LATERAL (SELECT review_lines FROM expense_capture_reclassifications
        WHERE capture_id=expense.id ORDER BY revision DESC LIMIT 1) latest ON true
      WHERE expense.project_id=$1 AND expense.status='approved'
      GROUP BY expense.obligation_id
      HAVING COUNT(*)=1
    ), actual AS (
      SELECT obligation.base_cents, obligation.tax_cents, reviewed.lines, history.reviewed_category AS category
      FROM financial_obligations obligation
      JOIN financial_parties party ON party.id=obligation.party_id
      LEFT JOIN reviewed ON reviewed.obligation_id=obligation.id
      LEFT JOIN financial_historical_import_rows history ON history.obligation_id=obligation.id AND history.status='created'
      WHERE obligation.project_id=$1 AND obligation.status='posted' AND obligation.direction='payable' AND party.kind<>'client'
    )
      SELECT entry.category, entry.kind AS source, SUM(entry.amount_cents) AS cents, NULL::bigint AS tax_cents, NULL::jsonb AS lines
      FROM project_cost_plan_entries entry
      LEFT JOIN project_cost_plan_versions version ON version.id=entry.plan_version_id
      WHERE entry.project_id=$1 AND entry.status='approved'
        AND (entry.kind='commitment' OR version.status='approved')
      GROUP BY entry.category, entry.kind
      UNION ALL
      SELECT category, 'actual', SUM(base_cents), NULL, NULL FROM actual WHERE lines IS NULL GROUP BY category
      UNION ALL
      SELECT NULL, 'actual', base_cents, tax_cents, lines FROM actual WHERE lines IS NOT NULL
    `, [projectId]) as QueryResult<Row>;
    const totals = new Map<string | null, number>();
    const plan: CostComparisonAmount[] = [];
    for (const row of result.rows) {
      const cents = safeCents(row.cents);
      if (row.source !== "actual") {
        plan.push({ category: String(row.category), source: row.source as "budget" | "commitment", cents });
        continue;
      }
      const allocations = Array.isArray(row.lines)
        ? expenseNetCosts(cents, safeCents(row.tax_cents), row.lines as ExpenseReviewLine[])
        : [{ category: row.category == null ? null : String(row.category), cents }];
      for (const value of allocations) totals.set(value.category, safeCents((totals.get(value.category) ?? 0) + value.cents));
    }
    return [...plan, ...Array.from(totals, ([category, cents]): CostComparisonAmount => ({ category, source: "actual", cents }))];
  }

  private mapParty(row: Row): FinancialParty {
    return { id: String(row.id), kind: row.kind as FinancialParty["kind"], userId: row.user_id == null ? null : Number(row.user_id),
      ...(row.historical_project_id == null ? {} : { historicalProjectId: Number(row.historical_project_id) }),
      name: String(row.name), revision: Number(row.revision), archivedAt: nullableIso(row.archived_at), createdAt: iso(row.created_at), updatedAt: iso(row.updated_at) };
  }
  private mapObligation(row: Row): FinancialObligation {
    return {
      id: String(row.id), projectId: Number(row.project_id), partyId: String(row.party_id), direction: row.direction as FinancialObligation["direction"],
      sourceType: row.source_type as FinancialObligation["sourceType"], sourceId: String(row.source_id), currency: "EUR",
      baseCents: safeCents(row.base_cents), taxCents: safeCents(row.tax_cents), grossCents: safeCents(row.gross_cents),
      status: row.status as FinancialObligation["status"], postedAt: nullableIso(row.posted_at), voidedAt: nullableIso(row.voided_at),
      voidReason: row.void_reason == null ? null : String(row.void_reason), revision: Number(row.revision), createdBy: Number(row.created_by),
      createdAt: iso(row.created_at), updatedAt: iso(row.updated_at),
    };
  }
  private mapMovement(row: Row): CashMovement {
    return {
      id: String(row.id), partyId: String(row.party_id), direction: row.direction as CashMovement["direction"], occurredOn: dateOnly(row.occurred_on),
      amountCents: safeCents(row.amount_cents), currency: "EUR", method: row.method as CashMovement["method"], reference: row.reference == null ? null : String(row.reference),
      status: row.status as CashMovement["status"], confirmedAt: nullableIso(row.confirmed_at), reversedAt: nullableIso(row.reversed_at),
      reversalReason: row.reversal_reason == null ? null : String(row.reversal_reason), idempotencyKey: String(row.idempotency_key),
      revision: Number(row.revision), createdBy: Number(row.created_by), createdAt: iso(row.created_at), updatedAt: iso(row.updated_at),
    };
  }
  private mapCostPlanEntry(row: Row): CostPlanEntry {
    return {
      id: String(row.id), idempotencyKey: String(row.idempotency_key), projectId: Number(row.project_id), partyId: row.party_id == null ? null : String(row.party_id),
      planVersionId: row.plan_version_id == null ? null : String(row.plan_version_id),
      planVersionNumber: row.plan_version_number == null ? null : Number(row.plan_version_number),
      planVersionStatus: row.plan_version_status == null ? null : row.plan_version_status as CostPlanEntry["planVersionStatus"],
      planVersionRevision: row.plan_version_revision == null ? null : Number(row.plan_version_revision),
      kind: row.kind as CostPlanEntry["kind"], category: String(row.category), description: String(row.description),
      quantityMilli: safeCents(row.quantity_milli), measurementUnit: row.measurement_unit as CostPlanEntry["measurementUnit"],
      unitPriceCents: safeCents(row.unit_price_cents), amountCents: safeCents(row.amount_cents),
      vatRateBasisPoints: row.vat_rate_basis_points == null ? null : Number(row.vat_rate_basis_points),
      plannedStartOn: nullableDateOnly(row.planned_start_on), plannedEndOn: nullableDateOnly(row.planned_end_on),
      currency: "EUR", status: row.status as CostPlanEntry["status"],
      approvedAt: nullableIso(row.approved_at), cancelledAt: nullableIso(row.cancelled_at),
      cancellationReason: row.cancellation_reason == null ? null : String(row.cancellation_reason), revision: Number(row.revision),
      createdBy: Number(row.created_by), createdAt: iso(row.created_at), updatedAt: iso(row.updated_at),
    };
  }
  private mapCostPlanVersion(row: Row): CostPlanVersion {
    return {
      id: String(row.id), projectId: Number(row.project_id), versionNumber: Number(row.version_number), status: row.status as CostPlanVersion["status"],
      approvedAt: nullableIso(row.approved_at), supersededAt: nullableIso(row.superseded_at), cancelledAt: nullableIso(row.cancelled_at),
      cancellationReason: row.cancellation_reason == null ? null : String(row.cancellation_reason), revision: Number(row.revision),
      createdBy: Number(row.created_by), createdAt: iso(row.created_at), updatedAt: iso(row.updated_at),
    };
  }
  private mapFinancialAttachment(row: Row): FinancialAttachment {
    const costEntryId = row.cost_plan_entry_id == null ? null : String(row.cost_plan_entry_id);
    return {
      id: String(row.id), projectId: Number(row.project_id), fileId: Number(row.file_id),
      kind: row.kind as FinancialAttachment["kind"], targetType: costEntryId ? "cost_plan_entry" : "obligation",
      targetId: costEntryId ?? String(row.obligation_id), revision: Number(row.revision),
      removedAt: nullableIso(row.removed_at), removalReason: row.removal_reason == null ? null : String(row.removal_reason),
      removedBy: row.removed_by == null ? null : Number(row.removed_by), createdBy: Number(row.created_by), createdAt: iso(row.created_at),
    };
  }
  private mapAllocation(row: Row): CashAllocation {
    return { id: String(row.id), idempotencyKey: String(row.idempotency_key), cashMovementId: String(row.cash_movement_id), obligationId: String(row.obligation_id), amountCents: safeCents(row.amount_cents), reversalOf: row.reversal_of == null ? null : String(row.reversal_of), reason: row.reason == null ? null : String(row.reason), createdBy: Number(row.created_by), createdAt: iso(row.created_at) };
  }
  private async one(sql: string, params: unknown[]): Promise<Row | null> {
    return ((await this.db.query(sql, params)) as QueryResult<Row>).rows[0] ?? null;
  }
  private async writeOne(sql: string, params: unknown[], message: string): Promise<Row | null> {
    try { return await this.one(sql, params); }
    catch (error) {
      const code = (error as { code?: string }).code;
      if (["23503", "23505", "23514", "P0001"].includes(code ?? "")) throw new ConflictError(message);
      throw error;
    }
  }
  private page<T>(items: T[], total: number, page: number, limit: number): FinancePage<T> {
    return { items, total, page, limit, pages: Math.max(1, Math.ceil(total / limit)) };
  }
  private searchTerm(value: string): string { return `%${value.replace(/[\\%_]/g, "\\$&")}%`; }

  async party(id: string) { const row = await this.one("SELECT * FROM financial_parties WHERE id=$1", [id]); return row ? this.mapParty(row) : null; }
  async partyByUser(userId: number) { const row = await this.one("SELECT * FROM financial_parties WHERE user_id=$1", [userId]); return row ? this.mapParty(row) : null; }
  async listParties(query: FinancialPartyPageQuery) {
    const values: unknown[] = []; const where: string[] = [];
    const add = (value: unknown) => { values.push(value); return `$${values.length}`; };
    if (query.search) where.push(`name ILIKE ${add(this.searchTerm(query.search))} ESCAPE '\\'`);
    if (query.kind) where.push(`kind=${add(query.kind)}`);
    if (query.status === "active") where.push("archived_at IS NULL");
    if (query.status === "archived") where.push("archived_at IS NOT NULL");
    const clause = where.length ? `WHERE ${where.join(" AND ")}` : "";
    const count = await this.one(`SELECT COUNT(*)::int total FROM financial_parties ${clause}`, values);
    const offset = add((query.page - 1) * query.limit); const limit = add(query.limit);
    const result = await this.db.query(`SELECT * FROM financial_parties ${clause} ORDER BY name,id OFFSET ${offset} LIMIT ${limit}`, values) as QueryResult<Row>;
    return this.page(result.rows.map(row => this.mapParty(row)), Number(count?.total ?? 0), query.page, query.limit);
  }
  async addParty(value: NewFinancialParty) {
    const row = await this.writeOne("INSERT INTO financial_parties(id,kind,user_id,name) VALUES($1,$2,$3,$4) ON CONFLICT(user_id) DO NOTHING RETURNING *", [value.id, value.kind, value.userId, value.name], "La contraparte no es válida");
    if (row) return this.mapParty(row);
    if (value.userId != null) {
      const existing = await this.partyByUser(value.userId);
      if (existing && existing.kind === value.kind && existing.name === value.name && !existing.archivedAt) return existing;
    }
    throw new ConflictError("El usuario ya tiene otra contraparte financiera");
  }
  async addHistoricalClient({ id, projectId, name, nameKey }: { id: string; projectId: number; name: string; nameKey: string }) {
    const inserted = await this.one(`INSERT INTO financial_parties(id,kind,name,historical_project_id,historical_name_key)
      VALUES($1,'client',$2,$3,$4) ON CONFLICT(historical_project_id,historical_name_key) DO NOTHING RETURNING *`, [id, name, projectId, nameKey]);
    const existing = inserted ?? await this.one(`SELECT * FROM financial_parties
      WHERE historical_project_id=$1 AND historical_name_key=$2`, [projectId, nameKey]);
    if (!existing || existing.archived_at) throw new ConflictError("La contraparte histórica no está disponible");
    return this.mapParty(existing);
  }
  async updateParty(id: string, revision: number, changes: Pick<FinancialParty, "name" | "kind">) {
    const row = await this.writeOne(`UPDATE financial_parties
      SET name=$3, kind=$4, revision=revision+1, updated_at=NOW()
      WHERE id=$1 AND revision=$2 AND archived_at IS NULL RETURNING *`,
    [id, revision, changes.name, changes.kind], "La contraparte no es válida");
    if (!row) throw new ConflictError("La contraparte ha cambiado. Actualiza el listado y vuelve a editarla.");
    return this.mapParty(row);
  }
  async draftCostPlanVersion(projectId: number) { const row = await this.one("SELECT * FROM project_cost_plan_versions WHERE project_id=$1 AND status='draft'", [projectId]); return row ? this.mapCostPlanVersion(row) : null; }
  async costPlanVersion(id: string) { const row = await this.one("SELECT * FROM project_cost_plan_versions WHERE id=$1", [id]); return row ? this.mapCostPlanVersion(row) : null; }
  async addCostPlanVersion(value: NewCostPlanVersion) {
    const row = await this.writeOne(`WITH next_version AS (
        SELECT COALESCE(MAX(version_number),0)+1 AS version_number FROM project_cost_plan_versions WHERE project_id=$2
      ) INSERT INTO project_cost_plan_versions(id,project_id,version_number,created_by)
      SELECT $1,$2,version_number,$3 FROM next_version ON CONFLICT DO NOTHING RETURNING *`, [value.id, value.projectId, value.createdBy], "No se pudo crear la versión del presupuesto");
    if (row) return this.mapCostPlanVersion(row);
    const existing = await this.draftCostPlanVersion(value.projectId);
    if (existing) return existing;
    throw new ConflictError("La versión del presupuesto ha cambiado; actualiza los datos");
  }
  async costPlanEntry(id: string) { const row = await this.one(`SELECT entry.*,version.version_number plan_version_number,version.status plan_version_status,version.revision plan_version_revision
    FROM project_cost_plan_entries entry LEFT JOIN project_cost_plan_versions version ON version.id=entry.plan_version_id WHERE entry.id=$1`, [id]); return row ? this.mapCostPlanEntry(row) : null; }
  async costPlanEntryByIdempotencyKey(key: string, createdBy: number) { const row = await this.one(`SELECT entry.*,version.version_number plan_version_number,version.status plan_version_status,version.revision plan_version_revision
    FROM project_cost_plan_entries entry LEFT JOIN project_cost_plan_versions version ON version.id=entry.plan_version_id WHERE entry.idempotency_key=$1 AND entry.created_by=$2`, [key, createdBy]); return row ? this.mapCostPlanEntry(row) : null; }
  async listCostPlanEntries(query: CostPlanEntryPageQuery) {
    const values: unknown[] = []; const where: string[] = ["entry.project_id=$1"]; values.push(query.projectId);
    const add = (value: unknown) => { values.push(value); return `$${values.length}`; };
    if (query.search) { const term = add(this.searchTerm(query.search)); where.push(`(entry.category ILIKE ${term} ESCAPE '\\' OR entry.description ILIKE ${term} ESCAPE '\\' OR COALESCE(party.name,'') ILIKE ${term} ESCAPE '\\')`); }
    if (query.kind) where.push(`entry.kind=${add(query.kind)}`);
    if (query.status) where.push(`entry.status=${add(query.status)}`);
    if (query.versionStatus) where.push(`version.status=${add(query.versionStatus)}`);
    const clause = `WHERE ${where.join(" AND ")}`;
    const joins = "LEFT JOIN financial_parties party ON party.id=entry.party_id LEFT JOIN project_cost_plan_versions version ON version.id=entry.plan_version_id";
    const count = await this.one(`SELECT COUNT(*)::int total FROM project_cost_plan_entries entry ${joins} ${clause}`, values);
    const offset = add((query.page - 1) * query.limit); const limit = add(query.limit);
    const result = await this.db.query(`SELECT entry.*,party.name party_name,version.version_number plan_version_number,version.status plan_version_status,version.revision plan_version_revision FROM project_cost_plan_entries entry ${joins} ${clause} ORDER BY COALESCE(version.version_number,0) DESC,entry.created_at DESC,entry.id DESC OFFSET ${offset} LIMIT ${limit}`, values) as QueryResult<Row>;
    const items: CostPlanEntryListItem[] = result.rows.map(row => ({ ...this.mapCostPlanEntry(row), partyName: row.party_name == null ? null : String(row.party_name) }));
    return this.page(items, Number(count?.total ?? 0), query.page, query.limit);
  }
  async addCostPlanEntry(value: NewCostPlanEntry) {
    if (value.planVersionId) {
      const version = await this.one("SELECT status FROM project_cost_plan_versions WHERE id=$1 FOR UPDATE", [value.planVersionId]);
      if (!version || version.status !== "draft") throw new ConflictError("La versión del presupuesto ha cambiado; actualiza los datos");
    }
    const row = await this.writeOne(`INSERT INTO project_cost_plan_entries(id,idempotency_key,project_id,party_id,plan_version_id,kind,category,description,quantity_milli,measurement_unit,unit_price_cents,amount_cents,vat_rate_basis_points,planned_start_on,planned_end_on,currency,status,created_by)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18) ON CONFLICT(created_by,idempotency_key) DO NOTHING RETURNING id`, [value.id, value.idempotencyKey, value.projectId, value.partyId, value.planVersionId, value.kind, value.category, value.description, value.quantityMilli, value.measurementUnit, value.unitPriceCents, value.amountCents, value.vatRateBasisPoints, value.plannedStartOn, value.plannedEndOn, value.currency, value.status, value.createdBy], "La previsión de coste no es válida");
    if (row) {
      if (value.planVersionId) await this.db.query("UPDATE project_cost_plan_versions SET revision=revision+1 WHERE id=$1 AND status='draft'", [value.planVersionId]);
      return (await this.costPlanEntry(String(row.id)))!;
    }
    const existing = await this.costPlanEntryByIdempotencyKey(value.idempotencyKey, value.createdBy);
    if (existing) return existing;
    throw new ConflictError("La previsión de coste no se pudo registrar de forma idempotente");
  }
  async activateCostPlanVersion(versionId: string, expectedRevision: number, at: string) {
    const target = await this.one("SELECT * FROM project_cost_plan_versions WHERE id=$1 AND revision=$2 FOR UPDATE", [versionId, expectedRevision]);
    if (!target || target.status !== "draft") throw new ConflictError("La versión del presupuesto ha cambiado; actualiza los datos");
    const entries = await this.one("SELECT COUNT(*)::int total FROM project_cost_plan_entries WHERE plan_version_id=$1 AND status='draft'", [versionId]);
    if (Number(entries?.total ?? 0) < 1) throw new ConflictError("No se puede aprobar una versión del presupuesto sin partidas");
    await this.db.query(`UPDATE project_cost_plan_versions SET status='superseded',superseded_at=$2,revision=revision+1,updated_at=$2
      WHERE project_id=$1 AND status='approved'`, [target.project_id, at]);
    await this.db.query("UPDATE project_cost_plan_versions SET status='approved',approved_at=$2,revision=revision+1,updated_at=$2 WHERE id=$1", [versionId, at]);
    await this.db.query(`UPDATE project_cost_plan_entries SET status='approved',approved_at=$2,revision=revision+1,updated_at=$2
      WHERE plan_version_id=$1 AND status='draft'`, [versionId, at]);
    return (await this.costPlanVersion(versionId))!;
  }
  async updateDraftCostPlanEntry(entry: CostPlanEntry, expectedRevision: number, details: CostPlanEntryDetails) {
    if (entry.planVersionId) {
      const version = await this.one("SELECT id FROM project_cost_plan_versions WHERE id=$1 AND status='draft' FOR UPDATE", [entry.planVersionId]);
      if (!version) throw new ConflictError("La versión del presupuesto ha cambiado; actualiza los datos");
    }
    const row = await this.writeOne(`UPDATE project_cost_plan_entries SET party_id=$3,category=$4,description=$5,
      quantity_milli=$6,measurement_unit=$7,unit_price_cents=$8,amount_cents=$9,vat_rate_basis_points=$10,
      planned_start_on=$11,planned_end_on=$12,revision=revision+1
      WHERE id=$1 AND revision=$2 AND status='draft' RETURNING id`,
      [entry.id, expectedRevision, details.partyId, details.category, details.description, details.quantityMilli,
        details.measurementUnit, details.unitPriceCents, details.amountCents, details.vatRateBasisPoints,
        details.plannedStartOn, details.plannedEndOn], "La previsión no se puede actualizar");
    if (!row) throw new ConflictError("La previsión ha cambiado; actualiza los datos");
    if (entry.planVersionId) await this.db.query("UPDATE project_cost_plan_versions SET revision=revision+1 WHERE id=$1", [entry.planVersionId]);
  }
  async cancelCostPlanVersion(versionId: string, expectedRevision: number, at: string, reason: string) {
    const target = await this.one("SELECT * FROM project_cost_plan_versions WHERE id=$1 AND revision=$2 FOR UPDATE", [versionId, expectedRevision]);
    if (!target || target.status !== "approved") throw new ConflictError("La versión del presupuesto ha cambiado; actualiza los datos");
    await this.db.query(`UPDATE project_cost_plan_versions SET status='cancelled',cancelled_at=$2,cancellation_reason=$3,revision=revision+1,updated_at=$2 WHERE id=$1`, [versionId, at, reason]);
    await this.db.query(`UPDATE project_cost_plan_entries SET status='cancelled',cancelled_at=$2,cancellation_reason=$3,revision=revision+1,updated_at=$2
      WHERE plan_version_id=$1 AND status='approved'`, [versionId, at, reason]);
    return (await this.costPlanVersion(versionId))!;
  }
  async transitionCostPlanEntry(id: string, revision: number, status: "approved" | "cancelled", at: string, reason?: string) {
    const row = await this.writeOne(`UPDATE project_cost_plan_entries SET status=$3,
      approved_at=CASE WHEN $3='approved' THEN $4 ELSE approved_at END,
      cancelled_at=CASE WHEN $3='cancelled' THEN $4 ELSE NULL END,
      cancellation_reason=CASE WHEN $3='cancelled' THEN $5 ELSE NULL END,revision=revision+1
      WHERE id=$1 AND revision=$2 RETURNING *`, [id, revision, status, at, reason ?? null], "La previsión no puede cambiar en su estado actual");
    if (!row) throw new ConflictError("La previsión ha cambiado; actualiza los datos");
    return this.mapCostPlanEntry(row);
  }
  async deleteDraftCostPlanEntry(id: string, revision: number) {
    const current = await this.one("SELECT plan_version_id FROM project_cost_plan_entries WHERE id=$1 AND revision=$2 AND status='draft'", [id, revision]);
    if (current?.plan_version_id) {
      const version = await this.one("SELECT id FROM project_cost_plan_versions WHERE id=$1 AND status='draft' FOR UPDATE", [current.plan_version_id]);
      if (!version) throw new ConflictError("La versión del presupuesto ha cambiado; actualiza los datos");
    }
    const locked = await this.one("SELECT id FROM project_cost_plan_entries WHERE id=$1 AND revision=$2 AND status='draft' FOR UPDATE", [id, revision]);
    if (!locked) throw new ConflictError("La previsión ha cambiado; actualiza los datos");
    const row = await this.writeOne("DELETE FROM project_cost_plan_entries WHERE id=$1 AND revision=$2 AND status='draft' RETURNING id", [id, revision], "La previsión no puede eliminarse en su estado actual");
    if (!row) throw new ConflictError("La previsión ha cambiado; actualiza los datos");
    if (current?.plan_version_id) await this.db.query("UPDATE project_cost_plan_versions SET revision=revision+1 WHERE id=$1 AND status='draft'", [current.plan_version_id]);
  }
  async listFinancialAttachments(projectId: number) {
    const result = await this.db.query(`SELECT attachment.*,file.payload->>'nombre' file_name,file.payload->>'tipo' mime_type,
      (file.payload->>'tamaño')::int file_size FROM financial_attachments attachment
      JOIN project_files file ON file.id=attachment.file_id
      WHERE attachment.project_id=$1 AND attachment.removed_at IS NULL ORDER BY attachment.created_at DESC,attachment.id DESC`, [projectId]) as QueryResult<Row>;
    return result.rows.map(row => ({ ...this.mapFinancialAttachment(row), fileName: String(row.file_name), mimeType: String(row.mime_type), size: Number(row.file_size) } satisfies FinancialAttachmentListItem));
  }
  async addFinancialAttachment(value: NewFinancialAttachment) {
    const costPlanEntryId = value.targetType === "cost_plan_entry" ? value.targetId : null;
    const obligationId = value.targetType === "obligation" ? value.targetId : null;
    const row = await this.writeOne(`INSERT INTO financial_attachments(id,project_id,file_id,kind,cost_plan_entry_id,obligation_id,created_by)
      VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING *`, [value.id, value.projectId, value.fileId, value.kind, costPlanEntryId, obligationId, value.createdBy], "El archivo ya está vinculado o no corresponde al registro financiero");
    if (!row) throw new ConflictError("No se pudo vincular el archivo financiero");
    return this.mapFinancialAttachment(row);
  }
  async removeFinancialAttachment(id: string, revision: number, removedBy: number, removedAt: string, reason: string) {
    const row = await this.writeOne(`UPDATE financial_attachments SET removed_at=$4,removal_reason=$5,removed_by=$3,revision=revision+1
      WHERE id=$1 AND revision=$2 AND removed_at IS NULL RETURNING *`, [id, revision, removedBy, removedAt, reason], "El vínculo documental ha cambiado");
    if (!row) throw new ConflictError("El vínculo documental ha cambiado; actualiza los datos");
    return this.mapFinancialAttachment(row);
  }
  async obligation(id: string) { const row = await this.one("SELECT * FROM financial_obligations WHERE id=$1", [id]); return row ? this.mapObligation(row) : null; }
  async obligationBySource(partyId: string, sourceType: FinancialObligation["sourceType"], sourceId: string) { const row = await this.one("SELECT * FROM financial_obligations WHERE party_id=$1 AND source_type=$2 AND source_id=$3", [partyId, sourceType, sourceId]); return row ? this.mapObligation(row) : null; }
  async hasManualOpeningBalance(projectId: number, partyId: string) {
    return Boolean(await this.one("SELECT 1 FROM financial_obligations WHERE project_id=$1 AND party_id=$2 AND source_type='opening_balance' AND status<>'voided' LIMIT 1", [projectId, partyId]));
  }
  async recordDueDate(input: { id: string; projectId: number; revision: number; dueOn: string | null; actorId: number }) {
    const row = await this.writeOne(`
      INSERT INTO financial_obligation_due_dates(obligation_id, revision, due_on, changed_by)
      SELECT o.id, $3::integer+1, $4::date, $5
      FROM financial_obligations o JOIN projects p ON p.id=o.project_id
      WHERE o.id=$1 AND o.project_id=$2 AND o.status='posted' AND p.payload->>'archivedAt' IS NULL
        AND COALESCE((SELECT max(revision) FROM financial_obligation_due_dates WHERE obligation_id=o.id),0)=$3
      FOR SHARE OF p
      RETURNING revision
    `, [input.id, input.projectId, input.revision, input.dueOn, input.actorId], "El vencimiento ha cambiado o el documento ya no está disponible");
    if (!row) throw new ConflictError("El vencimiento ha cambiado o el documento ya no está disponible");
  }
  async listObligations(query: FinancialObligationPageQuery) {
    const values: unknown[] = []; const where: string[] = [];
    const add = (value: unknown) => { values.push(value); return `$${values.length}`; };
    if (query.search) { const term = add(this.searchTerm(query.search)); where.push(`(o.source_id ILIKE ${term} ESCAPE '\\' OR p.name ILIKE ${term} ESCAPE '\\')`); }
    if (query.projectId !== undefined) where.push(`o.project_id=${add(query.projectId)}`);
    if (query.obligationId) where.push(`o.id=${add(query.obligationId)}`);
    if (query.partyId) where.push(`o.party_id=${add(query.partyId)}`);
    if (query.direction) where.push(`o.direction=${add(query.direction)}`);
    if (query.status) where.push(`o.status=${add(query.status)}`);
    const allocated = "COALESCE((SELECT SUM(CASE WHEN a.reversal_of IS NULL THEN a.amount_cents ELSE -a.amount_cents END) FROM cash_allocations a WHERE a.obligation_id=o.id),0)";
    if (query.pendingOnly) where.push(`o.status='posted' AND o.gross_cents>${allocated}`);
    const clause = where.length ? `WHERE ${where.join(" AND ")}` : "";
    const from = `FROM financial_obligations o JOIN financial_parties p ON p.id=o.party_id`;
    const count = await this.one(`SELECT COUNT(*)::int total ${from} ${clause}`, values);
    const offset = add((query.page - 1) * query.limit); const limit = add(query.limit);
    const result = await this.db.query(`SELECT o.*,p.name party_name,${allocated} allocated_cents,due.due_on::text due_on,COALESCE(due.revision,0) due_date_revision,history.origin_id historical_origin_id
      ${from}
      LEFT JOIN LATERAL (SELECT due_on,revision FROM financial_obligation_due_dates WHERE obligation_id=o.id ORDER BY revision DESC LIMIT 1) due ON true
      LEFT JOIN financial_historical_import_rows history ON history.obligation_id=o.id
      ${clause}
      ORDER BY ${query.pendingOnly ? "due.due_on ASC NULLS LAST," : ""}o.created_at DESC,o.id DESC OFFSET ${offset} LIMIT ${limit}`, values) as QueryResult<Row>;
    const items: FinancialObligationListItem[] = result.rows.map(row => ({ ...this.mapObligation(row), partyName: String(row.party_name), allocatedCents: safeCents(row.allocated_cents), dueOn: row.due_on == null ? null : String(row.due_on), dueDateRevision: Number(row.due_date_revision),
      ...(row.historical_origin_id == null ? {} : { historicalOriginId: String(row.historical_origin_id) }) }));
    return this.page(items, Number(count?.total ?? 0), query.page, query.limit);
  }
  async addObligation(value: NewFinancialObligation) {
    const row = await this.writeOne(`INSERT INTO financial_obligations(id,project_id,party_id,direction,source_type,source_id,currency,base_cents,tax_cents,gross_cents,status,created_by)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
      ON CONFLICT(party_id,source_type,source_id) DO NOTHING RETURNING *`, [value.id, value.projectId, value.partyId, value.direction, value.sourceType, value.sourceId, value.currency, value.baseCents, value.taxCents, value.grossCents, value.status, value.createdBy], "La obligación contradice el estado financiero");
    if (row) return this.mapObligation(row);
    const existing = await this.obligationBySource(value.partyId, value.sourceType, value.sourceId);
    if (existing && existing.projectId === value.projectId && existing.direction === value.direction && existing.baseCents === value.baseCents && existing.taxCents === value.taxCents) return existing;
    throw new ConflictError("La fuente ya está registrada con otros importes");
  }
  async transitionObligation(id: string, revision: number, status: "posted" | "voided", at: string, reason?: string) {
    const row = await this.writeOne(`UPDATE financial_obligations SET status=$3,posted_at=CASE WHEN $3='posted' THEN $4 ELSE posted_at END,
      voided_at=CASE WHEN $3='voided' THEN $4 ELSE NULL END,void_reason=CASE WHEN $3='voided' THEN $5 ELSE NULL END,revision=revision+1
      WHERE id=$1 AND revision=$2 RETURNING *`, [id, revision, status, at, reason ?? null], "La obligación no puede cambiar en su estado actual");
    if (!row) throw new ConflictError("La obligación ha cambiado; actualiza los datos");
    return this.mapObligation(row);
  }
  async deleteDraftObligation(id: string, revision: number) {
    const row = await this.writeOne("DELETE FROM financial_obligations WHERE id=$1 AND revision=$2 AND status='draft' RETURNING id", [id, revision], "El documento no puede eliminarse en su estado actual");
    if (!row) throw new ConflictError("El documento ha cambiado; actualiza los datos");
  }
  async movement(id: string) { const row = await this.one("SELECT * FROM cash_movements WHERE id=$1", [id]); return row ? this.mapMovement(row) : null; }
  async movementByIdempotencyKey(key: string) { const row = await this.one("SELECT * FROM cash_movements WHERE idempotency_key=$1", [key]); return row ? this.mapMovement(row) : null; }
  async companyCashTotalsInput() {
    const row = await this.one(`SELECT
      COALESCE(SUM(amount_cents) FILTER (WHERE direction='inflow'), 0) AS receipts,
      COALESCE(SUM(amount_cents) FILTER (WHERE direction='outflow'), 0) AS payments
      FROM cash_movements WHERE status='confirmed'`, []);
    return { confirmedReceiptsCents: safeCents(row?.receipts ?? 0), confirmedPaymentsCents: safeCents(row?.payments ?? 0) };
  }
  async cashBoxOpening() {
    const row = await this.one("SELECT opening_on, opening_cents FROM cash_box_opening", []);
    return row && { openingOn: dateOnly(row.opening_on), openingCents: safeCents(row.opening_cents) };
  }
  async cashBoxInput() {
    const row = await this.one(`SELECT opening.opening_on, opening.opening_cents,
      COALESCE(SUM(m.amount_cents) FILTER (WHERE latest.assigned AND m.direction='inflow'), 0)
        + COALESCE((SELECT amount_cents FROM active_treasury_transfer_totals WHERE bank_id IS NULL AND direction='inflow'), 0) AS receipts,
      COALESCE(SUM(m.amount_cents) FILTER (WHERE latest.assigned AND m.direction='outflow'), 0)
        + COALESCE((SELECT amount_cents FROM active_treasury_transfer_totals WHERE bank_id IS NULL AND direction='outflow'), 0) AS payments,
      COUNT(m.id) FILTER (WHERE latest.assigned IS NOT TRUE) AS unassigned
      FROM cash_box_opening opening
      LEFT JOIN cash_movements m ON m.method='cash' AND m.status='confirmed' AND m.occurred_on>=opening.opening_on
      LEFT JOIN LATERAL (SELECT assigned FROM cash_box_assignments WHERE movement_id=m.id ORDER BY revision DESC LIMIT 1) latest ON TRUE
      GROUP BY opening.opening_on, opening.opening_cents`, []);
    return row && { openingOn: dateOnly(row.opening_on), openingCents: safeCents(row.opening_cents),
      receiptsCents: safeCents(row.receipts), paymentsCents: safeCents(row.payments), unassignedCount: safeCents(row.unassigned) };
  }
  async openCashBox(opening: CashBoxOpening, actorId: number) {
    const inserted = await this.writeOne(`INSERT INTO cash_box_opening(opening_on,opening_cents,created_by)
      VALUES($1,$2,$3) ON CONFLICT DO NOTHING RETURNING singleton`, [opening.openingOn, opening.openingCents, actorId], "No se pudo abrir la caja");
    if (inserted) return;
    const existing = await this.cashBoxOpening();
    if (existing?.openingOn !== opening.openingOn || existing.openingCents !== opening.openingCents) throw new ConflictError("La caja ya tiene un saldo de apertura");
  }
  async lockCashBoxMovement(id: string) {
    await this.db.query("SELECT id FROM cash_movements WHERE id=$1 FOR UPDATE", [id]);
  }
  async cashBoxAssignment(id: string) {
    const row = await this.one("SELECT revision, assigned FROM cash_box_assignments WHERE movement_id=$1 ORDER BY revision DESC LIMIT 1", [id]);
    return { revision: Number(row?.revision ?? 0), assigned: row?.assigned === true };
  }
  async addCashBoxAssignment(id: string, revision: number, assigned: boolean, actorId: number) {
    await this.writeOne(`INSERT INTO cash_box_assignments(movement_id,revision,assigned,changed_by)
      VALUES($1,$2,$3,$4) RETURNING revision`, [id, revision, assigned, actorId], "La asignación a caja ha cambiado");
  }
  private mapBankAccount(row: Row): BankAccount {
    return { id: String(row.id), name: String(row.name), openingOn: dateOnly(row.opening_on), openingCents: safeCents(row.opening_cents) };
  }
  async bankAccounts() {
    const result = await this.db.query(`WITH latest AS (
      SELECT DISTINCT ON (movement_id) movement_id, account_id
      FROM treasury_bank_assignments ORDER BY movement_id, revision DESC
    )
    SELECT account.*,
      COALESCE(SUM(m.amount_cents) FILTER (WHERE m.direction='inflow'), 0)
        + COALESCE((SELECT amount_cents FROM active_treasury_transfer_totals WHERE bank_id=account.id AND direction='inflow'), 0) AS receipts,
      COALESCE(SUM(m.amount_cents) FILTER (WHERE m.direction='outflow'), 0)
        + COALESCE((SELECT amount_cents FROM active_treasury_transfer_totals WHERE bank_id=account.id AND direction='outflow'), 0) AS payments
    FROM treasury_bank_accounts account
    LEFT JOIN latest ON latest.account_id=account.id
    LEFT JOIN cash_movements m ON m.id=latest.movement_id AND m.status='confirmed'
      AND m.method<>'cash' AND m.occurred_on>=account.opening_on
    GROUP BY account.id ORDER BY lower(account.name), account.id`) as QueryResult<Row>;
    return result.rows.map(row => ({ ...this.mapBankAccount(row), receiptsCents: safeCents(row.receipts), paymentsCents: safeCents(row.payments) }));
  }
  async bankAccount(id: string) {
    const row = await this.one("SELECT * FROM treasury_bank_accounts WHERE id=$1", [id]);
    return row && this.mapBankAccount(row);
  }
  async addBankAccount(account: BankAccount, actorId: number) {
    const row = await this.writeOne(`INSERT INTO treasury_bank_accounts(id,name,opening_on,opening_cents,created_by)
      VALUES($1,$2,$3,$4,$5) ON CONFLICT(id) DO NOTHING RETURNING id`,
      [account.id, account.name, account.openingOn, account.openingCents, actorId], "Ya existe una cuenta con ese nombre");
    if (row) return;
    const current = await this.one("SELECT * FROM treasury_bank_accounts WHERE id=$1", [account.id]);
    if (!current || Number(current.created_by) !== actorId || current.name !== account.name ||
      dateOnly(current.opening_on) !== account.openingOn || safeCents(current.opening_cents) !== account.openingCents) {
      throw new ConflictError("La apertura ya se registró con otros datos");
    }
  }
  async bankAssignment(id: string) {
    const row = await this.one("SELECT revision,account_id FROM treasury_bank_assignments WHERE movement_id=$1 ORDER BY revision DESC LIMIT 1", [id]);
    return { revision: Number(row?.revision ?? 0), accountId: row?.account_id == null ? null : String(row.account_id) };
  }
  async addBankAssignment(id: string, revision: number, accountId: string | null, actorId: number) {
    await this.writeOne(`INSERT INTO treasury_bank_assignments(movement_id,revision,account_id,changed_by)
      VALUES($1,$2,$3,$4) RETURNING revision`, [id, revision, accountId, actorId], "La cuenta del movimiento ha cambiado");
  }
  private mapTreasuryTransfer(row: Row): TreasuryTransfer {
    return {
      id: String(row.id), sourceBankId: row.source_bank_id == null ? null : String(row.source_bank_id),
      destinationBankId: row.destination_bank_id == null ? null : String(row.destination_bank_id),
      occurredOn: dateOnly(row.occurred_on), amountCents: safeCents(row.amount_cents),
      reference: row.reference == null ? null : String(row.reference), createdBy: Number(row.created_by),
      reversal: row.reversed_at == null ? null : { reason: String(row.reason), reversedAt: iso(row.reversed_at), reversedBy: Number(row.reversed_by) },
    };
  }
  async listTreasuryTransfers(page: number, limit: number) {
    const count = await this.one("SELECT COUNT(*) AS total FROM treasury_transfers", []);
    const result = await this.db.query(`SELECT t.*,r.reason,r.reversed_at,r.reversed_by FROM treasury_transfers t
      LEFT JOIN treasury_transfer_reversals r ON r.transfer_id=t.id
      ORDER BY t.occurred_on DESC,t.created_at DESC,t.id DESC OFFSET $1 LIMIT $2`, [(page - 1) * limit, limit]) as QueryResult<Row>;
    return this.page(result.rows.map(row => this.mapTreasuryTransfer(row)), safeCents(count?.total ?? 0), page, limit);
  }
  async treasuryTransfer(id: string) {
    const row = await this.one(`SELECT t.*,r.reason,r.reversed_at,r.reversed_by FROM treasury_transfers t
      LEFT JOIN treasury_transfer_reversals r ON r.transfer_id=t.id WHERE t.id=$1`, [id]);
    return row && this.mapTreasuryTransfer(row);
  }
  async addTreasuryTransfer(input: TreasuryTransferInput, actorId: number) {
    const row = await this.writeOne(`INSERT INTO treasury_transfers(id,source_bank_id,destination_bank_id,occurred_on,amount_cents,reference,created_by)
      VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(id) DO NOTHING RETURNING id`,
      [input.id, input.sourceBankId, input.destinationBankId, input.occurredOn, input.amountCents, input.reference, actorId],
      "No se pudo registrar el traspaso");
    if (!row && !sameTreasuryTransfer(await this.treasuryTransfer(input.id), input, actorId)) {
      throw new ConflictError("La referencia de reintento ya corresponde a otro traspaso");
    }
  }
  async reverseTreasuryTransfer(id: string, reason: string, actorId: number) {
    const row = await this.writeOne(`INSERT INTO treasury_transfer_reversals(transfer_id,reason,reversed_by)
      VALUES($1,$2,$3) ON CONFLICT(transfer_id) DO NOTHING RETURNING transfer_id`, [id, reason, actorId], "No se pudo revertir el traspaso");
    if (row) return;
    const reversal = (await this.treasuryTransfer(id))?.reversal;
    if (reversal?.reason !== reason || reversal.reversedBy !== actorId) throw new ConflictError("El traspaso ya está revertido");
  }
  private mapTreasuryBalanceCheck(row: Row): TreasuryBalanceCheck {
    return {
      id: String(row.id), bankAccountId: row.bank_account_id == null ? null : String(row.bank_account_id),
      recordedCents: safeCents(row.recorded_cents), verifiedCents: safeCents(row.verified_cents),
      note: row.note == null ? null : String(row.note), checkedBy: Number(row.checked_by), checkedAt: iso(row.checked_at),
    };
  }
  async listTreasuryBalanceChecks(page: number, limit: number) {
    const count = await this.one("SELECT COUNT(*) AS total FROM treasury_balance_checks", []);
    const result = await this.db.query(`SELECT * FROM treasury_balance_checks
      ORDER BY checked_at DESC,id DESC OFFSET $1 LIMIT $2`, [(page - 1) * limit, limit]) as QueryResult<Row>;
    return this.page(result.rows.map(row => this.mapTreasuryBalanceCheck(row)), safeCents(count?.total ?? 0), page, limit);
  }
  async treasuryBalanceCheck(id: string) {
    const row = await this.one("SELECT * FROM treasury_balance_checks WHERE id=$1", [id]);
    return row && this.mapTreasuryBalanceCheck(row);
  }
  async addTreasuryBalanceCheck(check: TreasuryBalanceCheck) {
    const row = await this.writeOne(`INSERT INTO treasury_balance_checks(id,bank_account_id,recorded_cents,verified_cents,note,checked_by,checked_at)
      VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(id) DO NOTHING RETURNING *`,
      [check.id, check.bankAccountId, check.recordedCents, check.verifiedCents, check.note, check.checkedBy, check.checkedAt],
      "No se pudo guardar la comprobación de saldo");
    if (row) return this.mapTreasuryBalanceCheck(row);
    const existing = await this.treasuryBalanceCheck(check.id);
    if (!existing || !sameTreasuryBalanceCheck(existing, check)) throw new ConflictError("La comprobación ya se registró con otros datos");
    return existing;
  }
  async listMovements(query: CashMovementPageQuery) {
    const values: unknown[] = []; const where: string[] = [];
    const add = (value: unknown) => { values.push(value); return `$${values.length}`; };
    if (query.search) { const term = add(this.searchTerm(query.search)); where.push(`(COALESCE(m.reference,'') ILIKE ${term} ESCAPE '\\' OR m.idempotency_key ILIKE ${term} ESCAPE '\\' OR p.name ILIKE ${term} ESCAPE '\\')`); }
    if (query.partyId) where.push(`m.party_id=${add(query.partyId)}`);
    if (query.movementId) where.push(`m.id=${add(query.movementId)}`);
    if (query.amountCents !== undefined) where.push(`m.amount_cents=${add(query.amountCents)}`);
    if (query.occurredOn) where.push(`m.occurred_on=${add(query.occurredOn)}`);
    if (query.direction) where.push(`m.direction=${add(query.direction)}`);
    if (query.status) where.push(`m.status=${add(query.status)}`);
    if (query.unallocatedOnly) where.push("m.status='confirmed' AND COALESCE(a.allocated_cents,0)<m.amount_cents");
    const joins = `JOIN financial_parties p ON p.id=m.party_id LEFT JOIN LATERAL (SELECT SUM(CASE WHEN reversal_of IS NULL THEN amount_cents ELSE -amount_cents END) allocated_cents FROM cash_allocations WHERE cash_movement_id=m.id) a ON TRUE`;
    const clause = where.length ? `WHERE ${where.join(" AND ")}` : "";
    const count = await this.one(`SELECT COUNT(*)::int total FROM cash_movements m ${joins} ${clause}`, values);
    const offset = add((query.page - 1) * query.limit); const limit = add(query.limit);
    const result = await this.db.query(`SELECT m.*,p.name party_name,COALESCE(a.allocated_cents,0) allocated_cents,
      box.revision cash_box_revision,box.assigned cash_box_assigned,bank.revision bank_revision,bank.account_id bank_account_id FROM cash_movements m ${joins}
      LEFT JOIN LATERAL (SELECT revision, assigned FROM cash_box_assignments WHERE movement_id=m.id ORDER BY revision DESC LIMIT 1) box ON TRUE
      LEFT JOIN LATERAL (SELECT revision, account_id FROM treasury_bank_assignments WHERE movement_id=m.id ORDER BY revision DESC LIMIT 1) bank ON TRUE ${clause}
      ORDER BY m.occurred_on DESC,m.created_at DESC,m.id DESC OFFSET ${offset} LIMIT ${limit}`, values) as QueryResult<Row>;
    const items: CashMovementListItem[] = result.rows.map(row => ({ ...this.mapMovement(row), partyName: String(row.party_name), allocatedCents: safeCents(row.allocated_cents),
      cashBoxRevision: Number(row.cash_box_revision ?? 0), cashBoxAssigned: row.cash_box_assigned === true,
      bankAssignmentRevision: Number(row.bank_revision ?? 0), bankAccountId: row.bank_account_id == null ? null : String(row.bank_account_id) }));
    return this.page(items, Number(count?.total ?? 0), query.page, query.limit);
  }
  async addMovement(value: NewCashMovement) {
    const row = await this.writeOne(`INSERT INTO cash_movements(id,party_id,direction,occurred_on,amount_cents,currency,method,reference,status,idempotency_key,created_by)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
      ON CONFLICT(idempotency_key) DO NOTHING RETURNING *`, [value.id, value.partyId, value.direction, value.occurredOn, value.amountCents, value.currency, value.method, value.reference, value.status, value.idempotencyKey, value.createdBy], "El movimiento no es válido");
    if (row) return this.mapMovement(row);
    const existing = await this.movementByIdempotencyKey(value.idempotencyKey);
    if (existing && existing.partyId === value.partyId && existing.direction === value.direction && existing.occurredOn === value.occurredOn && existing.amountCents === value.amountCents && existing.method === value.method && existing.reference === value.reference && existing.createdBy === value.createdBy) return existing;
    throw new ConflictError("La clave idempotente corresponde a otro movimiento");
  }
  async transitionMovement(id: string, revision: number, status: "confirmed" | "reversed", at: string, reason?: string) {
    const row = await this.writeOne(`UPDATE cash_movements SET status=$3,confirmed_at=CASE WHEN $3='confirmed' THEN $4 ELSE confirmed_at END,
      reversed_at=CASE WHEN $3='reversed' THEN $4 ELSE NULL END,reversal_reason=CASE WHEN $3='reversed' THEN $5 ELSE NULL END,revision=revision+1
      WHERE id=$1 AND revision=$2 RETURNING *`, [id, revision, status, at, reason ?? null], "El movimiento no puede cambiar en su estado actual");
    if (!row) throw new ConflictError("El movimiento ha cambiado; actualiza los datos");
    return this.mapMovement(row);
  }
  async deleteDraftMovement(id: string, revision: number) {
    if (await this.one("SELECT 1 FROM financial_historical_import_rows WHERE movement_id=$1", [id]))
      throw new ConflictError("El movimiento está vinculado a la contabilidad importada");
    const row = await this.writeOne("DELETE FROM cash_movements WHERE id=$1 AND revision=$2 AND status='draft' RETURNING id", [id, revision], "El movimiento no puede eliminarse en su estado actual");
    if (!row) throw new ConflictError("El movimiento ha cambiado; actualiza los datos");
  }
  async allocation(id: string) { const row = await this.one("SELECT * FROM cash_allocations WHERE id=$1", [id]); return row ? this.mapAllocation(row) : null; }
  async allocationByIdempotencyKey(key: string) { const row = await this.one("SELECT * FROM cash_allocations WHERE idempotency_key=$1", [key]); return row ? this.mapAllocation(row) : null; }
  async reversalFor(id: string) { const row = await this.one("SELECT * FROM cash_allocations WHERE reversal_of=$1", [id]); return row ? this.mapAllocation(row) : null; }
  async lockAllocationBalances(movementId: string, obligationId: string) {
    await this.db.query("SELECT id FROM cash_movements WHERE id=$1 FOR UPDATE", [movementId]);
    await this.db.query("SELECT id FROM financial_obligations WHERE id=$1 FOR UPDATE", [obligationId]);
  }
  async activeAllocation(movementId: string, obligationId: string) {
    // Serializa el movimiento y el documento antes de calcular sus saldos dentro de la transacción.
    await this.lockAllocationBalances(movementId, obligationId);
    const row = await this.one(`SELECT original.* FROM cash_allocations original
      WHERE original.cash_movement_id=$1 AND original.obligation_id=$2 AND original.reversal_of IS NULL
      AND NOT EXISTS (SELECT 1 FROM cash_allocations reversal WHERE reversal.reversal_of=original.id)
      ORDER BY original.created_at DESC,original.id DESC LIMIT 1`, [movementId, obligationId]);
    return row ? this.mapAllocation(row) : null;
  }
  async listAllocations(movementId: string, page: number, limit: number) {
    const count = await this.one("SELECT COUNT(*)::int total FROM cash_allocations WHERE cash_movement_id=$1 AND reversal_of IS NULL", [movementId]);
    const offset = (page - 1) * limit;
    const result = await this.db.query(`SELECT original.*,obligation.project_id,obligation.source_id obligation_source_id,
        (reversal.id IS NOT NULL) reversed,reversal.reason reversal_reason
      FROM cash_allocations original
      JOIN financial_obligations obligation ON obligation.id=original.obligation_id
      LEFT JOIN cash_allocations reversal ON reversal.reversal_of=original.id
      WHERE original.cash_movement_id=$1 AND original.reversal_of IS NULL
      ORDER BY original.created_at DESC,original.id DESC OFFSET $2 LIMIT $3`, [movementId, offset, limit]) as QueryResult<Row>;
    const items: CashAllocationListItem[] = result.rows.map(row => ({ ...this.mapAllocation(row), projectId: Number(row.project_id), obligationSourceId: String(row.obligation_source_id), reversed: Boolean(row.reversed), reversalReason: row.reversal_reason == null ? null : String(row.reversal_reason) }));
    return this.page(items, Number(count?.total ?? 0), page, limit);
  }
  async addAllocation(value: NewCashAllocation) {
    const row = await this.writeOne(`INSERT INTO cash_allocations(id,idempotency_key,cash_movement_id,obligation_id,amount_cents,reversal_of,reason,created_by)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT(idempotency_key) DO NOTHING RETURNING *`, [value.id, value.idempotencyKey, value.cashMovementId, value.obligationId, value.amountCents, value.reversalOf, value.reason, value.createdBy], "La conciliación contradice el saldo o el estado actual");
    const saved = row ? this.mapAllocation(row) : await this.allocationByIdempotencyKey(value.idempotencyKey);
    if (!saved || saved.cashMovementId !== value.cashMovementId || saved.obligationId !== value.obligationId || saved.amountCents !== value.amountCents || saved.reversalOf !== value.reversalOf || saved.reason !== value.reason || saved.createdBy !== value.createdBy) throw new ConflictError("La clave idempotente corresponde a otra conciliación");
    return saved;
  }
  private async allocated(column: "cash_movement_id" | "obligation_id", id: string) {
    const row = await this.one(`SELECT COALESCE(SUM(CASE WHEN reversal_of IS NULL THEN amount_cents ELSE -amount_cents END),0) AS amount FROM cash_allocations WHERE ${column}=$1`, [id]);
    return safeCents(row?.amount ?? 0);
  }
  allocatedToMovement(id: string) { return this.allocated("cash_movement_id", id); }
  allocatedToObligation(id: string) { return this.allocated("obligation_id", id); }
  async summaryInput(projectId: number): Promise<ProjectFinancialSummaryInput> {
    const row = await this.one(`WITH effective AS (
        SELECT obligation_id,SUM(CASE WHEN reversal_of IS NULL THEN amount_cents ELSE -amount_cents END) amount
        FROM cash_allocations GROUP BY obligation_id
      ) SELECT
        COALESCE(SUM(o.base_cents) FILTER(WHERE o.direction='receivable' AND o.source_type='estimate'),0) initial_contract_net,
        COALESCE(SUM(o.base_cents) FILTER(WHERE o.direction='receivable' AND o.source_type='change_order'),0) approved_changes_net,
        COALESCE(SUM(o.base_cents) FILTER(WHERE o.direction='payable' AND o.source_type='change_order' AND p.kind='client'),0) approved_reductions_net,
        COALESCE(SUM(o.gross_cents) FILTER(WHERE o.direction='receivable' AND p.kind='client'),0) customer_obligations_gross,
        COALESCE(SUM(COALESCE(e.amount,0)) FILTER(WHERE o.direction='receivable' AND p.kind='client'),0) customer_receipts,
        COALESCE(SUM(o.gross_cents) FILTER(WHERE o.direction='payable' AND p.kind='client'),0) customer_credits_gross,
        COALESCE(SUM(COALESCE(e.amount,0)) FILTER(WHERE o.direction='payable' AND p.kind='client'),0) customer_refunds,
        (SELECT SUM(entry.amount_cents) FROM project_cost_plan_entries entry
          JOIN project_cost_plan_versions version ON version.id=entry.plan_version_id
          WHERE entry.project_id=$1 AND entry.kind='budget' AND entry.status='approved' AND version.status='approved') approved_cost_budget_net,
        COALESCE((SELECT SUM(amount_cents) FROM project_cost_plan_entries WHERE project_id=$1 AND kind='commitment' AND status='approved'),0) committed_cost_net,
        COALESCE(SUM(o.base_cents) FILTER(WHERE o.direction='payable' AND p.kind<>'client'),0) incurred_cost_net,
        COALESCE(SUM(o.gross_cents) FILTER(WHERE o.direction='payable' AND p.kind<>'client'),0) supplier_obligations_gross,
        COALESCE(SUM(COALESCE(e.amount,0)) FILTER(WHERE o.direction='payable' AND p.kind<>'client'),0) supplier_payments
      FROM financial_obligations o JOIN financial_parties p ON p.id=o.party_id LEFT JOIN effective e ON e.obligation_id=o.id
      WHERE o.project_id=$1 AND o.status='posted'`, [projectId]);
    return {
      initialContractNetCents: safeCents(row?.initial_contract_net ?? 0), approvedChangeOrdersNetCents: safeCents(row?.approved_changes_net ?? 0),
      approvedChangeOrderReductionsNetCents: safeCents(row?.approved_reductions_net ?? 0),
      customerObligationsGrossCents: safeCents(row?.customer_obligations_gross ?? 0), customerReceiptsCents: safeCents(row?.customer_receipts ?? 0),
      customerCreditsGrossCents: safeCents(row?.customer_credits_gross ?? 0), customerRefundsCents: safeCents(row?.customer_refunds ?? 0),
      approvedCostBudgetNetCents: row?.approved_cost_budget_net == null ? null : safeCents(row.approved_cost_budget_net),
      committedCostNetCents: safeCents(row?.committed_cost_net ?? 0), incurredCostNetCents: safeCents(row?.incurred_cost_net ?? 0),
      supplierObligationsGrossCents: safeCents(row?.supplier_obligations_gross ?? 0), supplierPaymentsCents: safeCents(row?.supplier_payments ?? 0),
    };
  }
}

export class PostgresProjectFinanceStore extends PgProjectFinanceRepository implements ProjectFinanceStore {
  constructor(private readonly pool: Pool) { super(pool); }
  async transaction<T>(operation: (repository: ProjectFinanceRepository) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const result = await operation(new PgProjectFinanceRepository(client));
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally { client.release(); }
  }
}

export class MemoryProjectFinanceStore implements ProjectFinanceStore {
  private historicalImports = new Map<string, HistoricalImportReview>();

  async historicalImportRow(projectId: number, originId: string) {
    const row = this.historicalImports.get(originId);
    return row?.projectId === projectId ? row : null;
  }

  async historicalCashMatches(projectId: number, direction: CashMovement["direction"], amountCents: number, date: string | null, allocationLimit: number) {
    const linkedIds = new Set([...this.historicalImports.values()].map(item => item.movementId));
    const candidates = [...this.movements.values()].filter(item => item.status === "confirmed" &&
      item.direction === direction && item.amountCents === amountCents && (!date || date === item.occurredOn) && !linkedIds.has(item.id));
    const matches = [];
    for (const { id, partyId, occurredOn, reference } of candidates) {
      const allocations = await this.listAllocations(id, 1, allocationLimit);
      const active = allocations.items.filter(item => !item.reversed);
      const party = this.parties.get(partyId);
      if (party && allocations.pages <= 1 && active.every(item => item.projectId === projectId) &&
        active.reduce((sum, item) => sum + item.amountCents, 0) === amountCents) {
        matches.push({ id, partyId, partyName: party.name, occurredOn, reference });
      }
    }
    return matches.sort((a, b) => b.occurredOn.localeCompare(a.occurredOn) || b.id.localeCompare(a.id)).slice(0, 20);
  }

  async historicalImportRows(projectId: number) {
    return [...this.historicalImports.values()].filter(row => row.projectId === projectId).map(row => {
      const movement = row.movementId ? this.movements.get(row.movementId) : undefined;
      if (!movement) return row;
      const allocated = [...this.allocations.values()].reduce((sum, item) => item.cashMovementId === movement.id &&
        this.obligations.get(item.obligationId)?.projectId === projectId
        ? sum + (item.reversalOf ? -item.amountCents : item.amountCents) : sum, 0);
      return { ...row, movementStatus: movement.status,
        ...(movement.status === "confirmed" &&
          allocated !== movement.amountCents ? { movementNeedsReview: true } : {}) };
    });
  }
  async lockHistoricalImport(id: string) { return this.historicalImports.get(id) ?? null; }
  async lockHistoricalImportProject(_projectId: number) {}
  async hasHistoricalCashCandidate(partyId: string, direction: CashMovement["direction"], occurredOn: string, amountCents: number) {
    return [...this.movements.values()].some(item => item.partyId === partyId && item.direction === direction &&
      item.occurredOn === occurredOn && item.amountCents === amountCents && item.status !== "reversed");
  }
  async hasHistoricalExpenseCandidate(projectId: number, partyId: string, originId: string, grossCents: number, details: HistoricalImportReview["details"]) {
    const normalized = (value: string) => value.trim().toLowerCase();
    return [...this.obligations.values()].some(item => item.projectId === projectId && item.partyId === partyId &&
      item.direction === "payable" && item.status !== "voided" && item.grossCents === grossCents) ||
      [...this.historicalImports.values()].some(item => item.projectId === projectId && item.originId !== originId &&
        item.details.expense === grossCents && details.date !== null && item.details.date === details.date &&
        normalized(item.details.party) === normalized(details.party) && normalized(item.details.description) === normalized(details.description));
  }
  async linkHistoricalMovement(id: string, movementId: string, _actorId: number, note: string) {
    const row = this.historicalImports.get(id);
    if (!row || row.status !== "pending" || [...this.historicalImports.values()].some(item => item.movementId === movementId)) {
      throw new ConflictError("La fila o el movimiento ya está vinculado");
    }
    const saved = { ...row, status: "linked" as const, movementId, reviewNote: note };
    this.historicalImports.set(id, saved);
    return saved;
  }
  async lockHistoricalImportParty(id: string) { return this.party(id); }
  async addHistoricalClient({ id, projectId, name, nameKey }: { id: string; projectId: number; name: string; nameKey: string }) {
    const current = [...this.parties.values()].find(item => item.historicalProjectId === projectId && historicalProjectKey(item.name) === nameKey);
    if (current?.archivedAt) throw new ConflictError("La contraparte histórica no está disponible");
    return current ?? this.addParty({ id, kind: "client", userId: null, name, historicalProjectId: projectId });
  }
  async stageHistoricalImports(rows: readonly HistoricalImportReview[], _actorId: number) {
    return rows.map(row => {
      const existing = this.historicalImports.get(row.originId);
      if (existing) return existing;
      this.historicalImports.set(row.originId, row);
      return row;
    });
  }
  async hasHistoricalImportDocument(id: string) {
    return [...this.historicalImports.values()].some(row => row.obligationId === id);
  }
  async finishHistoricalImport(id: string, status: "created" | "linked", obligationId: string, _actorId: number, note: string | null, category?: string) {
    const row = this.historicalImports.get(id);
    if (!row || row.status !== "pending" || [...this.historicalImports.values()].some(item => item.obligationId === obligationId)) {
      throw new ConflictError("La fila o el documento ya está vinculado");
    }
    const saved = { ...row, status, obligationId, reviewNote: note, reviewedCategory: category ?? null };
    this.historicalImports.set(id, saved);
    return saved;
  }
  private balanceChecks = new Map<string, TreasuryBalanceCheck>();
  private transfers = new Map<string, TreasuryTransfer>();

  private internalTransferTotals(bankId: string | null) {
    let receiptsCents = 0;
    let paymentsCents = 0;
    for (const transfer of this.transfers.values()) {
      if (transfer.reversal) continue;
      if (transfer.destinationBankId === bankId) receiptsCents += transfer.amountCents;
      if (transfer.sourceBankId === bankId) paymentsCents += transfer.amountCents;
    }
    return { receiptsCents, paymentsCents };
  }
  private accounts = new Map<string, BankAccount & { actorId: number }>();
  private bankAssignments = new Map<string, { revision: number; accountId: string | null }>();
  private boxOpening: CashBoxOpening | null = null;
  private boxAssignments = new Map<string, { revision: number; assigned: boolean }>();
  private readonly dueDates = new Map<string, { dueOn: string | null; dueDateRevision: number }[]>();

  async recordDueDate(input: { id: string; projectId: number; revision: number; dueOn: string | null; actorId: number }) {
    const item = this.obligations.get(input.id);
    const history = this.dueDates.get(input.id) ?? [];
    if (item?.projectId !== input.projectId || item.status !== "posted" || history.length !== input.revision) {
      throw new ConflictError("El vencimiento ha cambiado o el documento ya no está disponible");
    }
    this.dueDates.set(input.id, [...history, { dueOn: input.dueOn, dueDateRevision: input.revision + 1 }]);
  }
  constructor(private readonly reviewedLines: (projectId: number, id: string) => readonly ExpenseReviewLine[] = () => []) {}
  async approvedCostPlanCategories(): Promise<string[]> {
    return [...new Set([...this.costPlanEntries.values()]
      .filter(item => item.status === "approved" && (item.kind === "commitment" || item.planVersionStatus === "approved"))
      .map(item => item.category))];
  }
  async costComparison(projectId: number): Promise<CostComparisonAmount[]> {
    const entries = [...this.costPlanEntries.values()].filter(item => item.projectId === projectId && item.status === "approved" &&
      (item.kind === "commitment" || item.planVersionStatus === "approved"));
    const obligations = [...this.obligations.values()].filter(item => item.projectId === projectId && item.status === "posted" &&
      item.direction === "payable" && this.parties.has(item.partyId) && this.parties.get(item.partyId)?.kind !== "client");
    return [
      ...entries.map(item => ({ category: item.category, source: item.kind, cents: item.amountCents })),
      ...obligations.flatMap(item => {
        const lines = this.reviewedLines(projectId, item.id);
        const historical = [...this.historicalImports.values()].find(row => row.status === "created" && row.obligationId === item.id);
        return (lines.length ? expenseNetCosts(item.baseCents, item.taxCents, lines) :
          [{ category: historical?.reviewedCategory ?? null, cents: item.baseCents }])
          .map(value => ({ ...value, source: "actual" as const }));
      }),
    ];
  }
  private parties = new Map<string, FinancialParty>();
  private costPlanVersions = new Map<string, CostPlanVersion>();
  private costPlanEntries = new Map<string, CostPlanEntry>();
  private financialAttachments = new Map<string, FinancialAttachment>();
  private obligations = new Map<string, FinancialObligation>();
  private movements = new Map<string, CashMovement>();
  private allocations = new Map<string, CashAllocation>();

  private now(): string { return new Date().toISOString(); }
  private page<T>(items: T[], page: number, limit: number): FinancePage<T> {
    const total = items.length; const start = (page - 1) * limit;
    return { items: items.slice(start, start + limit), total, page, limit, pages: Math.max(1, Math.ceil(total / limit)) };
  }
  async party(id: string) { return this.parties.get(id) ?? null; }
  async partyByUser(userId: number) { return [...this.parties.values()].find(item => item.userId === userId) ?? null; }
  async listParties(query: FinancialPartyPageQuery) {
    const search = query.search.toLocaleLowerCase("es");
    const items = [...this.parties.values()].filter(item =>
      (!search || item.name.toLocaleLowerCase("es").includes(search)) &&
      (!query.kind || item.kind === query.kind) &&
      (query.status === "all" || (query.status === "archived" ? item.archivedAt !== null : item.archivedAt === null)),
    ).sort((a, b) => a.name.localeCompare(b.name, "es") || a.id.localeCompare(b.id));
    return this.page(items, query.page, query.limit);
  }
  async addParty(value: NewFinancialParty) {
    if (this.parties.has(value.id) || (value.userId != null && await this.partyByUser(value.userId))) throw new ConflictError("La contraparte ya existe");
    const now = this.now();
    const saved: FinancialParty = { ...value, revision: 1, archivedAt: null, createdAt: now, updatedAt: now };
    this.parties.set(saved.id, saved);
    return saved;
  }
  async updateParty(id: string, revision: number, changes: Pick<FinancialParty, "name" | "kind">) {
    const current = this.parties.get(id);
    if (!current || current.revision !== revision || current.archivedAt) {
      throw new ConflictError("La contraparte ha cambiado. Actualiza el listado y vuelve a editarla.");
    }
    const saved = { ...current, ...changes, revision: revision + 1, updatedAt: this.now() };
    this.parties.set(id, saved);
    return saved;
  }
  async draftCostPlanVersion(projectId: number) { return [...this.costPlanVersions.values()].find(item => item.projectId === projectId && item.status === "draft") ?? null; }
  async costPlanVersion(id: string) { return this.costPlanVersions.get(id) ?? null; }
  async addCostPlanVersion(value: NewCostPlanVersion) {
    const existing = await this.draftCostPlanVersion(value.projectId);
    if (existing) return existing;
    const now = this.now();
    const versionNumber = Math.max(0, ...[...this.costPlanVersions.values()].filter(item => item.projectId === value.projectId).map(item => item.versionNumber)) + 1;
    const saved: CostPlanVersion = { ...value, versionNumber, status: "draft", approvedAt: null, supersededAt: null, cancelledAt: null, cancellationReason: null, revision: 1, createdAt: now, updatedAt: now };
    this.costPlanVersions.set(saved.id, saved); return saved;
  }
  async costPlanEntry(id: string) { return this.costPlanEntries.get(id) ?? null; }
  async costPlanEntryByIdempotencyKey(key: string, createdBy: number) { return [...this.costPlanEntries.values()].find(item => item.idempotencyKey === key && item.createdBy === createdBy) ?? null; }
  async listCostPlanEntries(query: CostPlanEntryPageQuery) {
    const search = query.search.toLocaleLowerCase("es");
    const items: CostPlanEntryListItem[] = [...this.costPlanEntries.values()].filter(item => {
      const party = item.partyId ? this.parties.get(item.partyId) : null;
      return item.projectId === query.projectId && (!query.kind || item.kind === query.kind) && (!query.status || item.status === query.status) &&
        (!query.versionStatus || item.planVersionStatus === query.versionStatus) &&
        (!search || item.category.toLocaleLowerCase("es").includes(search) || item.description.toLocaleLowerCase("es").includes(search) || party?.name.toLocaleLowerCase("es").includes(search));
    }).sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id))
      .map(item => ({ ...item, partyName: item.partyId ? this.parties.get(item.partyId)?.name ?? null : null }));
    return this.page(items, query.page, query.limit);
  }
  async addCostPlanEntry(value: NewCostPlanEntry) {
    const existing = await this.costPlanEntryByIdempotencyKey(value.idempotencyKey, value.createdBy);
    if (existing) return existing;
    if (this.costPlanEntries.has(value.id)) throw new ConflictError("La previsión ya existe");
    const now = this.now();
    const version = value.planVersionId ? this.costPlanVersions.get(value.planVersionId) : null;
    if (value.planVersionId && version?.status !== "draft") throw new ConflictError("La versión del presupuesto ha cambiado; actualiza los datos");
    const updatedVersion = version ? { ...version, revision: version.revision + 1, updatedAt: now } : null;
    if (updatedVersion) this.costPlanVersions.set(updatedVersion.id, updatedVersion);
    const saved: CostPlanEntry = { ...value, planVersionNumber: updatedVersion?.versionNumber ?? null, planVersionStatus: updatedVersion?.status ?? null, planVersionRevision: updatedVersion?.revision ?? null, revision: 1, approvedAt: null, cancelledAt: null, cancellationReason: null, createdAt: now, updatedAt: now };
    this.costPlanEntries.set(saved.id, saved); return saved;
  }
  async activateCostPlanVersion(versionId: string, expectedRevision: number, at: string) {
    const target = this.costPlanVersions.get(versionId);
    if (!target || target.status !== "draft" || target.revision !== expectedRevision) throw new ConflictError("La versión del presupuesto ha cambiado; actualiza los datos");
    if (![...this.costPlanEntries.values()].some(entry => entry.planVersionId === versionId && entry.status === "draft")) throw new ConflictError("No se puede aprobar una versión del presupuesto sin partidas");
    for (const [id, version] of this.costPlanVersions) if (version.projectId === target.projectId && version.status === "approved") {
      this.costPlanVersions.set(id, { ...version, status: "superseded", supersededAt: at, revision: version.revision + 1, updatedAt: at });
      for (const [lineId, line] of this.costPlanEntries) if (line.planVersionId === id) this.costPlanEntries.set(lineId, { ...line, planVersionStatus: "superseded", planVersionRevision: version.revision + 1 });
    }
    this.costPlanVersions.set(versionId, { ...target, status: "approved", approvedAt: at, revision: target.revision + 1, updatedAt: at });
    for (const [lineId, line] of this.costPlanEntries) if (line.planVersionId === versionId && line.status === "draft") this.costPlanEntries.set(lineId, { ...line, status: "approved", approvedAt: at, planVersionStatus: "approved", planVersionRevision: target.revision + 1, revision: line.revision + 1, updatedAt: at });
    return this.costPlanVersions.get(versionId)!;
  }
  async cancelCostPlanVersion(versionId: string, expectedRevision: number, at: string, reason: string) {
    const target = this.costPlanVersions.get(versionId);
    if (!target || target.status !== "approved" || target.revision !== expectedRevision) throw new ConflictError("La versión del presupuesto ha cambiado; actualiza los datos");
    this.costPlanVersions.set(versionId, { ...target, status: "cancelled", cancelledAt: at, cancellationReason: reason, revision: target.revision + 1, updatedAt: at });
    for (const [lineId, line] of this.costPlanEntries) if (line.planVersionId === versionId && line.status === "approved") this.costPlanEntries.set(lineId, { ...line, status: "cancelled", cancelledAt: at, cancellationReason: reason, planVersionStatus: "cancelled", planVersionRevision: target.revision + 1, revision: line.revision + 1, updatedAt: at });
    return this.costPlanVersions.get(versionId)!;
  }
  async transitionCostPlanEntry(id: string, revision: number, status: "approved" | "cancelled", at: string, reason?: string) {
    const current = this.costPlanEntries.get(id);
    if (!current || current.revision !== revision) throw new ConflictError("La previsión ha cambiado; actualiza los datos");
    const saved: CostPlanEntry = { ...current, status, approvedAt: status === "approved" ? at : current.approvedAt, cancelledAt: status === "cancelled" ? at : null, cancellationReason: status === "cancelled" ? reason ?? null : null, revision: revision + 1, updatedAt: at };
    this.costPlanEntries.set(id, saved); return saved;
  }
  async deleteDraftCostPlanEntry(id: string, revision: number) {
    const current = this.costPlanEntries.get(id);
    if (!current || current.revision !== revision || current.status !== "draft") throw new ConflictError("La previsión ha cambiado o ya no es un borrador");
    this.costPlanEntries.delete(id);
    if (current.planVersionId) {
      const version = this.costPlanVersions.get(current.planVersionId);
      if (!version || version.status !== "draft") throw new ConflictError("La versión del presupuesto ha cambiado; actualiza los datos");
      this.costPlanVersions.set(version.id, { ...version, revision: version.revision + 1, updatedAt: this.now() });
    }
  }
  async updateDraftCostPlanEntry(entry: CostPlanEntry, expectedRevision: number, details: CostPlanEntryDetails) {
    const current = this.costPlanEntries.get(entry.id);
    if (!current || current.status !== "draft" || current.revision !== expectedRevision) throw new ConflictError("La previsión ha cambiado; actualiza los datos");
    const updatedAt = this.now();
    if (current.planVersionId) {
      const version = this.costPlanVersions.get(current.planVersionId);
      if (version?.status !== "draft") throw new ConflictError("La versión del presupuesto ha cambiado; actualiza los datos");
      this.costPlanVersions.set(version.id, { ...version, revision: version.revision + 1, updatedAt });
    }
    this.costPlanEntries.set(current.id, { ...current, ...details, revision: current.revision + 1, updatedAt });
  }
  async listFinancialAttachments(projectId: number) {
    return [...this.financialAttachments.values()].filter(item => item.projectId === projectId && !item.removedAt)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id))
      .map(item => ({ ...item, fileName: `Archivo ${item.fileId}`, mimeType: "application/octet-stream", size: 0 }));
  }
  async addFinancialAttachment(value: NewFinancialAttachment) {
    if ([...this.financialAttachments.values()].some(item => item.fileId === value.fileId && !item.removedAt)) throw new ConflictError("El archivo ya está vinculado");
    const saved: FinancialAttachment = { ...value, revision: 1, removedAt: null, removalReason: null, removedBy: null, createdAt: this.now() };
    this.financialAttachments.set(saved.id, saved); return saved;
  }
  async removeFinancialAttachment(id: string, revision: number, removedBy: number, removedAt: string, reason: string) {
    const current = this.financialAttachments.get(id);
    if (!current || current.revision !== revision || current.removedAt) throw new ConflictError("El vínculo documental ha cambiado; actualiza los datos");
    const saved = { ...current, revision: revision + 1, removedBy, removedAt, removalReason: reason };
    this.financialAttachments.set(id, saved); return saved;
  }
  async obligation(id: string) { return this.obligations.get(id) ?? null; }
  async obligationBySource(partyId: string, sourceType: FinancialObligation["sourceType"], sourceId: string) {
    return [...this.obligations.values()].find(item => item.partyId === partyId && item.sourceType === sourceType && item.sourceId === sourceId) ?? null;
  }
  async hasManualOpeningBalance(projectId: number, partyId: string) {
    return [...this.obligations.values()].some(item =>
      item.projectId === projectId && item.partyId === partyId && item.sourceType === "opening_balance" && item.status !== "voided");
  }
  async listObligations(query: FinancialObligationPageQuery) {
    const search = query.search.toLocaleLowerCase("es");
    const items: FinancialObligationListItem[] = [...this.obligations.values()].filter(item => {
      const party = this.parties.get(item.partyId);
      return (!search || item.sourceId.toLocaleLowerCase("es").includes(search) || party?.name.toLocaleLowerCase("es").includes(search)) &&
        (query.projectId === undefined || item.projectId === query.projectId) && (!query.obligationId || item.id === query.obligationId) &&
        (!query.partyId || item.partyId === query.partyId) &&
        (!query.direction || item.direction === query.direction) && (!query.status || item.status === query.status);
    }).map(item => ({
      ...item, partyName: this.parties.get(item.partyId)?.name ?? "", allocatedCents: this.allocated("obligationId", item.id),
      historicalOriginId: [...this.historicalImports.values()].find(record => record.obligationId === item.id)?.originId,
      ...(this.dueDates.get(item.id)?.at(-1) ?? { dueOn: null, dueDateRevision: 0 }),
    })).filter(item => !query.pendingOnly || (item.status === "posted" && item.grossCents > item.allocatedCents))
      .sort((a, b) => (query.pendingOnly ? (a.dueOn ?? "9999-99-99").localeCompare(b.dueOn ?? "9999-99-99") : 0) ||
        b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
    return this.page(items, query.page, query.limit);
  }
  async addObligation(value: NewFinancialObligation) {
    if (this.obligations.has(value.id)) throw new ConflictError("La obligación ya existe");
    const existing = await this.obligationBySource(value.partyId, value.sourceType, value.sourceId);
    if (existing) {
      if (existing.projectId === value.projectId && existing.direction === value.direction && existing.baseCents === value.baseCents && existing.taxCents === value.taxCents) return existing;
      throw new ConflictError("La fuente ya está registrada con otros importes");
    }
    const now = this.now();
    const saved: FinancialObligation = { ...value, revision: 1, postedAt: null, voidedAt: null, voidReason: null, createdAt: now, updatedAt: now };
    this.obligations.set(saved.id, saved);
    return saved;
  }
  async transitionObligation(id: string, revision: number, status: "posted" | "voided", at: string, reason?: string) {
    const current = this.obligations.get(id);
    if (!current || current.revision !== revision) throw new ConflictError("La obligación ha cambiado; actualiza los datos");
    if (status === "voided" && await this.allocatedToObligation(id) !== 0) throw new ConflictError("La obligación mantiene conciliaciones activas");
    const saved: FinancialObligation = { ...current, status, postedAt: status === "posted" ? at : current.postedAt, voidedAt: status === "voided" ? at : null, voidReason: status === "voided" ? reason ?? null : null, revision: revision + 1, updatedAt: at };
    this.obligations.set(id, saved);
    return saved;
  }
  async deleteDraftObligation(id: string, revision: number) {
    const current = this.obligations.get(id);
    if (!current || current.revision !== revision || current.status !== "draft") throw new ConflictError("El documento ha cambiado o ya no es un borrador");
    this.obligations.delete(id);
  }
  async movement(id: string) { return this.movements.get(id) ?? null; }
  async movementByIdempotencyKey(key: string) { return [...this.movements.values()].find(item => item.idempotencyKey === key) ?? null; }
  async companyCashTotalsInput() {
    let confirmedReceiptsCents = 0;
    let confirmedPaymentsCents = 0;
    for (const movement of this.movements.values()) {
      if (movement.status !== "confirmed") continue;
      if (movement.direction === "inflow") confirmedReceiptsCents += movement.amountCents;
      else confirmedPaymentsCents += movement.amountCents;
    }
    return { confirmedReceiptsCents: safeCents(confirmedReceiptsCents), confirmedPaymentsCents: safeCents(confirmedPaymentsCents) };
  }
  async cashBoxOpening() { return this.boxOpening; }
  async cashBoxInput() {
    const opening = this.boxOpening;
    if (!opening) return null;
    let { receiptsCents, paymentsCents } = this.internalTransferTotals(null);
    let unassignedCount = 0;
    for (const movement of this.movements.values()) {
      if (!canAssignToCashBox(movement, opening.openingOn)) continue;
      if (!this.boxAssignments.get(movement.id)?.assigned) unassignedCount++;
      else if (movement.direction === "inflow") receiptsCents += movement.amountCents;
      else paymentsCents += movement.amountCents;
    }
    return { ...opening, receiptsCents, paymentsCents, unassignedCount };
  }
  async openCashBox(opening: CashBoxOpening, _actorId: number) {
    if (this.boxOpening && (this.boxOpening.openingOn !== opening.openingOn || this.boxOpening.openingCents !== opening.openingCents)) {
      throw new ConflictError("La caja ya tiene un saldo de apertura");
    }
    this.boxOpening ??= { ...opening };
  }
  async lockCashBoxMovement(_id: string) {}
  async cashBoxAssignment(id: string) { return this.boxAssignments.get(id) ?? { revision: 0, assigned: false }; }
  async addCashBoxAssignment(id: string, revision: number, assigned: boolean, _actorId: number) {
    if (revision !== (this.boxAssignments.get(id)?.revision ?? 0) + 1) throw new ConflictError("La asignación ha cambiado");
    this.boxAssignments.set(id, { revision, assigned });
  }
  async bankAccounts() {
    const accounts = [...this.accounts.values()].sort((a, b) => a.name.localeCompare(b.name, "es"));
    return accounts.map(({ id, name, openingOn, openingCents }) => {
      let { receiptsCents, paymentsCents } = this.internalTransferTotals(id);
      for (const movement of this.movements.values()) {
        if (this.bankAssignments.get(movement.id)?.accountId !== id || !canAssignToBankAccount(movement, openingOn)) continue;
        if (movement.direction === "inflow") receiptsCents += movement.amountCents;
        else paymentsCents += movement.amountCents;
      }
      return { id, name, openingOn, openingCents, receiptsCents, paymentsCents };
    });
  }
  async bankAccount(id: string) { return this.accounts.get(id) ?? null; }
  async addBankAccount(account: BankAccount, actorId: number) {
    const existing = this.accounts.get(account.id);
    if (existing) {
      if (existing.actorId === actorId && existing.name === account.name && existing.openingOn === account.openingOn &&
        existing.openingCents === account.openingCents) return;
      throw new ConflictError("La apertura ya se registró con otros datos");
    }
    if ([...this.accounts.values()].some(item => item.name.toLowerCase() === account.name.toLowerCase())) {
      throw new ConflictError("Ya existe una cuenta con ese nombre");
    }
    this.accounts.set(account.id, { ...account, actorId });
  }
  async bankAssignment(id: string) { return this.bankAssignments.get(id) ?? { revision: 0, accountId: null }; }
  async addBankAssignment(id: string, revision: number, accountId: string | null, _actorId: number) {
    if (revision !== (this.bankAssignments.get(id)?.revision ?? 0) + 1) throw new ConflictError("La cuenta del movimiento ha cambiado");
    this.bankAssignments.set(id, { revision, accountId });
  }
  async listTreasuryTransfers(page: number, limit: number) {
    const items = [...this.transfers.values()].reverse().sort((a, b) => b.occurredOn.localeCompare(a.occurredOn));
    return this.page(items, page, limit);
  }
  async treasuryTransfer(id: string) { return this.transfers.get(id) ?? null; }
  async addTreasuryTransfer(input: TreasuryTransferInput, actorId: number) {
    const current = this.transfers.get(input.id);
    if (!current) this.transfers.set(input.id, { ...input, createdBy: actorId, reversal: null });
    else if (!sameTreasuryTransfer(current, input, actorId)) throw new ConflictError("La referencia de reintento ya corresponde a otro traspaso");
  }
  async reverseTreasuryTransfer(id: string, reason: string, actorId: number) {
    const current = this.transfers.get(id);
    if (!current) throw new ConflictError("No se pudo revertir el traspaso");
    if (!current.reversal) this.transfers.set(id, { ...current, reversal: { reason, reversedBy: actorId, reversedAt: this.now() } });
    else if (current.reversal.reason !== reason || current.reversal.reversedBy !== actorId) throw new ConflictError("El traspaso ya está revertido");
  }
  async listTreasuryBalanceChecks(page: number, limit: number) {
    const checks = [...this.balanceChecks.values()].sort((a, b) => b.checkedAt.localeCompare(a.checkedAt) || b.id.localeCompare(a.id));
    return this.page(checks, page, limit);
  }
  async treasuryBalanceCheck(id: string) { return this.balanceChecks.get(id) ?? null; }
  async addTreasuryBalanceCheck(check: TreasuryBalanceCheck) {
    const existing = this.balanceChecks.get(check.id);
    if (existing) {
      if (!sameTreasuryBalanceCheck(existing, check)) throw new ConflictError("La comprobación ya se registró con otros datos");
      return existing;
    }
    this.balanceChecks.set(check.id, { ...check });
    return check;
  }
  async listMovements(query: CashMovementPageQuery) {
    const search = query.search.toLocaleLowerCase("es");
    const items: CashMovementListItem[] = [...this.movements.values()].filter(item => {
      const party = this.parties.get(item.partyId); const allocatedCents = this.allocated("cashMovementId", item.id);
      return (!search || item.reference?.toLocaleLowerCase("es").includes(search) || item.idempotencyKey.toLocaleLowerCase("es").includes(search) || party?.name.toLocaleLowerCase("es").includes(search)) &&
        (!query.partyId || item.partyId === query.partyId) && (!query.movementId || item.id === query.movementId) &&
        (query.amountCents === undefined || item.amountCents === query.amountCents) &&
        (!query.occurredOn || item.occurredOn === query.occurredOn) && (!query.direction || item.direction === query.direction) &&
        (!query.status || item.status === query.status) && (!query.unallocatedOnly || (item.status === "confirmed" && allocatedCents < item.amountCents));
    }).sort((a, b) => b.occurredOn.localeCompare(a.occurredOn) || b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id))
      .map(item => ({ ...item, partyName: this.parties.get(item.partyId)?.name ?? "", allocatedCents: this.allocated("cashMovementId", item.id),
        cashBoxRevision: this.boxAssignments.get(item.id)?.revision ?? 0, cashBoxAssigned: this.boxAssignments.get(item.id)?.assigned ?? false,
        bankAssignmentRevision: this.bankAssignments.get(item.id)?.revision ?? 0, bankAccountId: this.bankAssignments.get(item.id)?.accountId ?? null }));
    return this.page(items, query.page, query.limit);
  }
  async addMovement(value: NewCashMovement) {
    if (this.movements.has(value.id)) throw new ConflictError("El movimiento ya existe");
    const existing = await this.movementByIdempotencyKey(value.idempotencyKey);
    if (existing) {
      if (existing.partyId === value.partyId && existing.direction === value.direction && existing.occurredOn === value.occurredOn &&
        existing.amountCents === value.amountCents && existing.method === value.method && existing.reference === value.reference && existing.createdBy === value.createdBy) return existing;
      throw new ConflictError("La clave de reintento ya pertenece a otro movimiento");
    }
    const now = this.now();
    const saved: CashMovement = { ...value, revision: 1, confirmedAt: null, reversedAt: null, reversalReason: null, createdAt: now, updatedAt: now };
    this.movements.set(saved.id, saved);
    return saved;
  }
  async transitionMovement(id: string, revision: number, status: "confirmed" | "reversed", at: string, reason?: string) {
    const current = this.movements.get(id);
    if (!current || current.revision !== revision) throw new ConflictError("El movimiento ha cambiado; actualiza los datos");
    if (status === "reversed" && await this.allocatedToMovement(id) !== 0) throw new ConflictError("El movimiento mantiene conciliaciones activas");
    const saved: CashMovement = { ...current, status, confirmedAt: status === "confirmed" ? at : current.confirmedAt, reversedAt: status === "reversed" ? at : null, reversalReason: status === "reversed" ? reason ?? null : null, revision: revision + 1, updatedAt: at };
    this.movements.set(id, saved);
    return saved;
  }
  async deleteDraftMovement(id: string, revision: number) {
    const current = this.movements.get(id);
    if ([...this.historicalImports.values()].some(row => row.movementId === id))
      throw new ConflictError("El movimiento está vinculado a la contabilidad importada");
    if (!current || current.revision !== revision || current.status !== "draft") throw new ConflictError("El movimiento ha cambiado o ya no es un borrador");
    this.movements.delete(id);
  }
  async allocation(id: string) { return this.allocations.get(id) ?? null; }
  async allocationByIdempotencyKey(key: string) { return [...this.allocations.values()].find(item => item.idempotencyKey === key) ?? null; }
  async reversalFor(id: string) { return [...this.allocations.values()].find(item => item.reversalOf === id) ?? null; }
  async lockAllocationBalances(_movementId: string, _obligationId: string) { return undefined; }
  async activeAllocation(movementId: string, obligationId: string) {
    const reversals = new Set([...this.allocations.values()].flatMap(item => item.reversalOf ? [item.reversalOf] : []));
    return [...this.allocations.values()].find(item => item.cashMovementId === movementId && item.obligationId === obligationId && item.reversalOf === null && !reversals.has(item.id)) ?? null;
  }
  async listAllocations(movementId: string, page: number, limit: number) {
    const reversals = new Map([...this.allocations.values()].filter(item => item.reversalOf !== null).map(item => [item.reversalOf!, item]));
    const items: CashAllocationListItem[] = [...this.allocations.values()].filter(item => item.cashMovementId === movementId && item.reversalOf === null)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id))
      .map(item => { const reversal = reversals.get(item.id); const obligation = this.obligations.get(item.obligationId)!; return { ...item, projectId: obligation.projectId, obligationSourceId: obligation.sourceId, reversed: Boolean(reversal), reversalReason: reversal?.reason ?? null }; });
    return this.page(items, page, limit);
  }
  async addAllocation(value: NewCashAllocation) {
    const duplicate = await this.allocationByIdempotencyKey(value.idempotencyKey);
    if (duplicate) {
      if (duplicate.cashMovementId === value.cashMovementId && duplicate.obligationId === value.obligationId && duplicate.amountCents === value.amountCents && duplicate.reversalOf === value.reversalOf && duplicate.reason === value.reason && duplicate.createdBy === value.createdBy) return duplicate;
      throw new ConflictError("La clave idempotente corresponde a otra conciliación");
    }
    if (this.allocations.has(value.id) || (value.reversalOf && await this.reversalFor(value.reversalOf))) throw new ConflictError("La conciliación ya existe");
    const saved: CashAllocation = { ...value, createdAt: this.now() };
    this.allocations.set(saved.id, saved);
    return saved;
  }
  private allocated(column: "cashMovementId" | "obligationId", id: string) {
    return [...this.allocations.values()].filter(item => item[column] === id).reduce((sum, item) => sum + (item.reversalOf ? -item.amountCents : item.amountCents), 0);
  }
  async allocatedToMovement(id: string) { return this.allocated("cashMovementId", id); }
  async allocatedToObligation(id: string) { return this.allocated("obligationId", id); }
  async summaryInput(projectId: number): Promise<ProjectFinancialSummaryInput> {
    const obligations = [...this.obligations.values()].filter(item => item.projectId === projectId && item.status === "posted");
    const partyKind = (partyId: string) => this.parties.get(partyId)?.kind;
    const allocated = (obligationId: string) => this.allocated("obligationId", obligationId);
    const sum = (predicate: (item: FinancialObligation) => boolean, amount: (item: FinancialObligation) => number) => obligations.filter(predicate).reduce((total, item) => total + amount(item), 0);
    const receivable = (item: FinancialObligation) => item.direction === "receivable";
    const clientCredit = (item: FinancialObligation) => item.direction === "payable" && partyKind(item.partyId) === "client";
    const payable = (item: FinancialObligation) => item.direction === "payable" && partyKind(item.partyId) !== "client";
    const approvedPlans = [...this.costPlanEntries.values()].filter(item => item.projectId === projectId && item.status === "approved" && (item.kind === "commitment" || item.planVersionStatus === "approved"));
    const budget = approvedPlans.filter(item => item.kind === "budget");
    return {
      initialContractNetCents: sum(item => receivable(item) && item.sourceType === "estimate", item => item.baseCents),
      approvedChangeOrdersNetCents: sum(item => receivable(item) && item.sourceType === "change_order", item => item.baseCents),
      approvedChangeOrderReductionsNetCents: sum(item => clientCredit(item) && item.sourceType === "change_order", item => item.baseCents),
      customerObligationsGrossCents: sum(item => receivable(item) && partyKind(item.partyId) === "client", item => item.grossCents),
      customerReceiptsCents: sum(item => receivable(item) && partyKind(item.partyId) === "client", item => allocated(item.id)),
      customerCreditsGrossCents: sum(clientCredit, item => item.grossCents),
      customerRefundsCents: sum(clientCredit, item => allocated(item.id)),
      approvedCostBudgetNetCents: budget.length ? budget.reduce((total, item) => total + item.amountCents, 0) : null,
      committedCostNetCents: approvedPlans.filter(item => item.kind === "commitment").reduce((total, item) => total + item.amountCents, 0),
      incurredCostNetCents: sum(payable, item => item.baseCents), supplierObligationsGrossCents: sum(payable, item => item.grossCents),
      supplierPaymentsCents: sum(payable, item => allocated(item.id)),
    };
  }
  async transaction<T>(operation: (repository: ProjectFinanceRepository) => Promise<T>): Promise<T> {
    const snapshot = [new Map(this.parties), new Map(this.costPlanVersions), new Map(this.costPlanEntries), new Map(this.obligations), new Map(this.movements), new Map(this.allocations)] as const;
    const imports = new Map(this.historicalImports);
    try { return await operation(this); }
    catch (error) {
      [this.parties, this.costPlanVersions, this.costPlanEntries, this.obligations, this.movements, this.allocations] = snapshot;
      this.historicalImports = imports;
      throw error;
    }
  }
}
