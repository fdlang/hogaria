import { afterEach, describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { readFile } from "node:fs/promises";
import type { Pool } from "pg";
import { ConflictError } from "@reformapro/domain/errors";
import { applyMigrations, MIGRATIONS } from "../../../scripts/migrations.mjs";
import { MemoryProjectFinanceStore, PostgresProjectFinanceStore } from "./postgresProjectFinanceStore.js";
import { PostgresExpenseCaptureStore } from "./postgresExpenseCaptureStore.js";
import { createHistoricalProject, type HistoricalImportReview } from "@reformapro/domain";
import { PostgresProjectRepository } from "./postgresRepositories.js";

let database: PGlite | undefined;

afterEach(async () => {
  await database?.close();
  database = undefined;
});

describe("project finance migration", () => {
  it("backfills approved historical cost entries without weakening their history guard", async () => {
    database = new PGlite();
    const executeMigration = async (name: string) => database!.exec(await readFile(new URL(`../../../database/${name}`, import.meta.url), "utf8"));
    await executeMigration("schema.sql");
    await executeMigration("durable-audit.sql");
    await executeMigration("project-finance.sql");
    await executeMigration("project-finance-cost-plan-integrity.sql");
    await database.exec(`
      INSERT INTO users(id,email,nombre,rol,password_hash)
      VALUES(1,'admin-history@test.invalid','Admin','admin','hash'),(2,'client-history@test.invalid','Client','cliente','hash');
      INSERT INTO opportunities(id,cliente_id,nombre,direccion,tipo) VALUES(1,2,'Obra histórica','Madrid','Reforma');
      INSERT INTO estimates(id,oportunidad_id,cliente_id,numero,titulo,estado,borrador) VALUES(1,1,2,'HOG-HISTORY','Obra','aceptado','{}');
      INSERT INTO projects(id,cliente_id,estimate_id,payload) VALUES(1,2,1,'{"id":1,"revision":1,"progreso":0,"profesionalesAsignados":[]}');
      INSERT INTO financial_parties(id,kind,name) VALUES('00000000-0000-4000-8000-000000000099','supplier','Proveedor');
      INSERT INTO project_cost_plan_entries(id,idempotency_key,project_id,party_id,kind,category,description,amount_cents,status,approved_at,created_by)
      VALUES('00000000-0000-4000-8000-000000000098','historical-approved-entry',1,'00000000-0000-4000-8000-000000000099','commitment','General','Compromiso histórico',12345,'approved',now(),1);
    `);

    await executeMigration("project-finance-cost-plan-details.sql");
    const result = await database.query<{ quantity_milli: number; measurement_unit: string; unit_price_cents: number; amount_cents: number; revision: number }>(`
      SELECT quantity_milli,measurement_unit,unit_price_cents,amount_cents,revision FROM project_cost_plan_entries
      WHERE id='00000000-0000-4000-8000-000000000098'
    `);
    expect(result.rows[0]).toEqual({ quantity_milli: 1000, measurement_unit: "global", unit_price_cents: 12345, amount_cents: 12345, revision: 1 });
    await expect(database.query(`UPDATE project_cost_plan_entries SET amount_cents=13000,unit_price_cents=13000,revision=2
      WHERE id='00000000-0000-4000-8000-000000000098'`)).rejects.toThrow("inmutable");
  });

  it("scopes cost-plan idempotency keys to the administrator", async () => {
    const store = new MemoryProjectFinanceStore();
    const common = { idempotencyKey: "shared-browser-intention", projectId: 1, partyId: "00000000-0000-4000-8000-000000000001", planVersionId: null, kind: "commitment", category: "General", description: "Oferta", amountCents: 1_000, currency: "EUR", status: "draft" } as const;
    const first = await store.addCostPlanEntry({ ...common, id: "00000000-0000-4000-8000-000000000051", createdBy: 1 });
    const second = await store.addCostPlanEntry({ ...common, id: "00000000-0000-4000-8000-000000000052", createdBy: 2 });
    expect(first.id).not.toBe(second.id);
    await expect(store.costPlanEntryByIdempotencyKey(common.idempotencyKey, 1)).resolves.toMatchObject({ id: first.id, createdBy: 1 });
    await expect(store.costPlanEntryByIdempotencyKey(common.idempotencyKey, 2)).resolves.toMatchObject({ id: second.id, createdBy: 2 });
  });

  it("creates an auditable ledger with database-enforced reconciliation", async () => {
    expect(MIGRATIONS).toContain("project-finance.sql");
    database = new PGlite();
    const adapter = {
      connect: async () => adapter,
      query: async (sql: string, params?: unknown[]) => {
        if (sql.includes("pg_advisory_")) return { rows: [] };
        if (!params && sql.split(";").length > 2) {
          await database!.exec(sql);
          return { rows: [] };
        }
        return database!.query(sql, params);
      },
      release: () => undefined,
    };
    const applied = await applyMigrations(adapter);
    expect(applied.filter(name => name === "project-finance-due-dates.sql")).toHaveLength(1);
    expect(applied.filter(name => name === "project-finance-expense-reclassifications.sql")).toHaveLength(1);
    expect(applied.filter(name => name === "project-finance-external-professionals.sql")).toHaveLength(1);
    expect(applied.filter(name => name === "project-finance-historical-import.sql")).toHaveLength(1);
    expect(applied.filter(name => name === "project-finance-accounting-staging.sql")).toHaveLength(1);
    expect(applied.filter(name => name === "project-finance-historical-projects.sql")).toHaveLength(1);
    expect(applied.filter(name => name === "project-finance-historical-counterparties.sql")).toHaveLength(1);
    expect(applied).toContain("project-finance-service-receivables.sql");
    await expect(applyMigrations(adapter)).resolves.toEqual([]);

    await database.exec(`
      INSERT INTO users(id,email,nombre,rol,password_hash)
      VALUES(1,'admin@test.invalid','Admin','admin','hash'),(2,'client@test.invalid','Client','cliente','hash'),(3,'other@test.invalid','Other','cliente','hash');
      INSERT INTO opportunities(id,cliente_id,nombre,direccion,tipo)
      VALUES(1,2,'Obra','Madrid','Reforma integral');
      INSERT INTO estimates(id,oportunidad_id,cliente_id,numero,titulo,estado,borrador)
      VALUES(1,1,2,'HOG-TEST','Obra','aceptado','{}');
      INSERT INTO projects(id,cliente_id,estimate_id,payload)
      VALUES(1,2,1,'{"id":1,"revision":1,"progreso":0,"profesionalesAsignados":[]}');
      INSERT INTO financial_parties(id,kind,user_id,name)
      VALUES('00000000-0000-4000-8000-000000000001','client',2,'Client'),
        ('00000000-0000-4000-8000-000000000009','client',3,'Marisa');
      INSERT INTO financial_obligations(
        id,project_id,party_id,direction,source_type,source_id,
        base_cents,tax_cents,gross_cents,status,created_by
      ) VALUES(
        '00000000-0000-4000-8000-000000000002',1,
        '00000000-0000-4000-8000-000000000001','receivable','estimate','1:1',
        10000,2100,12100,'draft',1
      );
    `);

    await database.query("SELECT setval('projects_id_seq', 1)");
    const projects = new PostgresProjectRepository(adapter as unknown as Pool);
    const historical = await projects.saveHistorical(createHistoricalProject("Leganés", new Date()));
    await database.query("BEGIN");
    try {
      const historicalFinance = new PostgresProjectFinanceStore(adapter as unknown as Pool);
      const payer = await historicalFinance.addHistoricalClient({
        id: "00000000-0000-4000-8000-000000000075", projectId: historical.id, name: "Cliente histórico", nameKey: "cliente historico",
      });
      await expect(historicalFinance.addObligation({
        id: "00000000-0000-4000-8000-000000000076", projectId: historical.id, partyId: payer.id, direction: "receivable",
        sourceType: "service_receivable", sourceId: "PERITAJE-TEST", currency: "EUR", baseCents: 90_000, taxCents: 0,
        grossCents: 90_000, status: "draft", createdBy: 1,
      })).resolves.toMatchObject({ status: "draft", grossCents: 90_000, sourceType: "service_receivable" });
    } finally { await database.query("ROLLBACK"); }
    await expect(projects.saveHistorical(createHistoricalProject("LEGANES", new Date()))).resolves.toMatchObject({
      id: historical.id, nombre: "Leganés", clienteId: null, estimateId: null, fechaInicio: null, fechaFinPrevista: null,
    });
    await expect(database.query("INSERT INTO projects(payload) VALUES ('{}')")).rejects.toThrow("project_contract_or_historical");

    const schema = "contabilidad_importacion";
    await database.exec(`
      INSERT INTO ${schema}.lotes(id,movimientos_sha256,compras_sha256,control_sha256,movimientos_esperados,compras_esperadas,obras_esperadas)
      VALUES(1,repeat('a',64),repeat('b',64),repeat('c',64),1,1,1);
      INSERT INTO ${schema}.control_obras(lote_id,obra_origen,apuntes,ingresos_centimos,gastos_centimos,diferencia_centimos)
      VALUES(1,'Obra de origen',1,0,3500,-3500);
      INSERT INTO ${schema}.movimientos(lote_id,id_origen,fila,obra_origen,ingreso_centimos,gasto_centimos,datos)
      VALUES(1,'test:movimientos:2',2,'Obra de origen',0,3500,'{}');
    `);
    const ready = () => database!.query(`SELECT id_origen,proyecto_id FROM ${schema}.apuntes_para_revision`);
    expect((await database.query(`SELECT cuadra FROM ${schema}.cuadre_lotes`)).rows).toEqual([{ cuadra: false }]);
    await database.exec(`INSERT INTO ${schema}.compras_detalle VALUES(1,'test:compras:2',2,'{}')`);
    expect((await database.query(`SELECT cuadra FROM ${schema}.cuadre_lotes`)).rows).toEqual([{ cuadra: true }]);
    expect((await ready()).rows).toEqual([]);
    await database.exec(`UPDATE ${schema}.control_obras SET proyecto_id=1,vinculado_por=1,vinculado_en=now() WHERE lote_id=1`);
    expect((await ready()).rows).toEqual([{ id_origen: "test:movimientos:2", proyecto_id: 1 }]);
    expect((await database.query(`SELECT count(*)::int AS total FROM cash_movements`)).rows).toEqual([{ total: 0 }]);
    const historyQueries: string[] = [];
    const historyAdapter = {
      ...adapter,
      connect: async () => historyAdapter,
      query: (sql: string, params?: unknown[]) => {
        historyQueries.push(sql);
        return adapter.query(sql, params);
      },
    };
    const historyStore = new PostgresProjectFinanceStore(historyAdapter as unknown as Pool);
    const historicClient = { id: "00000000-0000-4000-8000-000000000075", projectId: historical.id, name: "Titular histórico", nameKey: "titular historico" };
    const savedClient = await historyStore.addHistoricalClient(historicClient);
    expect(savedClient).toMatchObject({ userId: null, historicalProjectId: historical.id, kind: "client" });
    await expect(historyStore.addHistoricalClient({ ...historicClient, id: "00000000-0000-4000-8000-000000000076" })).resolves.toEqual(savedClient);
    const origin: HistoricalImportReview = { originId: "test:movimientos:2", row: 2, projectId: 1, status: "pending", obligationId: null,
      details: { reference: "", date: null, project: "Obra", party: "Client", category: "", description: "",
        income: 12100, expense: 0, tax: null, salesTax: null, reportedNet: null, notes: "", contract: "", code: "", issuer: "", issue: "" } };
    const nextOrigin = { ...origin, originId: "test:movimientos:3", row: 3 };
    await historyStore.transaction(repository => repository.stageHistoricalImports([origin], 1));
    historyQueries.length = 0;
    await historyStore.transaction(repository => repository.stageHistoricalImports([nextOrigin, origin], 1));
    expect(historyQueries.filter(sql => sql.includes("financial_historical_import_rows"))).toHaveLength(2);
    expect(await historyStore.historicalImportRows(1)).toMatchObject([origin, nextOrigin]);
    await expect(historyStore.hasHistoricalExpenseCandidate(1, "00000000-0000-4000-8000-000000000001", origin.originId, 1200, origin.details)).resolves.toBe(false);
    const failedMovementId = "00000000-0000-4000-8000-000000000079";
    await expect(historyStore.transaction(async repository => {
      const movement = await repository.addMovement({
        id: failedMovementId, partyId: "00000000-0000-4000-8000-000000000001", direction: "inflow",
        occurredOn: "2026-12-01", amountCents: origin.details.income, method: "transfer", currency: "EUR",
        reference: null, status: "draft", createdBy: 1, idempotencyKey: `historical-csv:${origin.originId}`,
      });
      await repository.linkHistoricalMovement(origin.originId, movement.id, 1, "Extracto cotejado");
      await repository.transitionMovement(movement.id, movement.revision + 1, "confirmed", new Date().toISOString());
    })).rejects.toBeInstanceOf(ConflictError);
    await expect(historyStore.movement(failedMovementId)).resolves.toBeNull();
    expect(await historyStore.historicalImportRows(1)).toMatchObject([origin, nextOrigin]);

    await database.query(`
      UPDATE financial_obligations
      SET status='posted',posted_at=now(),revision=revision+1
      WHERE id='00000000-0000-4000-8000-000000000002'
    `);
    await expect(database.query(`
      INSERT INTO financial_obligations(
        id,project_id,party_id,direction,source_type,source_id,
        base_cents,tax_cents,gross_cents,status,created_by
      ) VALUES(
        '00000000-0000-4000-8000-000000000011',1,
        '00000000-0000-4000-8000-000000000001','receivable','supplier_invoice','invalid-source',
        1000,210,1210,'draft',1
      )
    `)).rejects.toThrow("derecho de cobro");
    await expect(database.query(`
      INSERT INTO financial_obligations(
        id,project_id,party_id,direction,source_type,source_id,
        base_cents,tax_cents,gross_cents,status,created_by
      ) VALUES(
        '00000000-0000-4000-8000-000000000012',1,
        '00000000-0000-4000-8000-000000000009','receivable','opening_balance','wrong-client',
        1000,210,1210,'draft',1
      )
    `)).rejects.toThrow("derecho de cobro");
    await expect(database.query(`
      UPDATE financial_obligations SET gross_cents=13000,revision=revision+1
      WHERE id='00000000-0000-4000-8000-000000000002'
    `)).rejects.toThrow("inmutable");

    await database.exec(`
      INSERT INTO cash_movements(
        id,party_id,direction,occurred_on,amount_cents,method,status,
        confirmed_at,idempotency_key,created_by
      ) VALUES(
        '00000000-0000-4000-8000-000000000003',
        '00000000-0000-4000-8000-000000000001','inflow','2026-12-11',10000,
        'transfer','confirmed',now(),'test-receipt-1',1
      );
      INSERT INTO cash_allocations(
        id,idempotency_key,cash_movement_id,obligation_id,amount_cents,created_by
      ) VALUES(
        '00000000-0000-4000-8000-000000000004','allocation-1',
        '00000000-0000-4000-8000-000000000003',
        '00000000-0000-4000-8000-000000000002',6000,1
      );
    `);
    await database.query("BEGIN");
    await database.query(`
      INSERT INTO cash_allocations(id,idempotency_key,cash_movement_id,obligation_id,amount_cents,created_by)
      VALUES(
        '00000000-0000-4000-8000-000000000030','allocation-top-up-db',
        '00000000-0000-4000-8000-000000000003',
        '00000000-0000-4000-8000-000000000002',1000,1
      )
    `);
    const activeForSamePair = await database.query(`
      SELECT COUNT(*)::int AS total FROM cash_allocations
      WHERE cash_movement_id='00000000-0000-4000-8000-000000000003'
        AND obligation_id='00000000-0000-4000-8000-000000000002'
        AND reversal_of IS NULL
    `);
    expect(activeForSamePair.rows[0]?.total).toBe(2);
    await database.query("ROLLBACK");
    await expect(database.query(`
      INSERT INTO cash_movements(id,party_id,direction,occurred_on,amount_cents,method,status,idempotency_key,created_by)
      VALUES('00000000-0000-4000-8000-000000000014','00000000-0000-4000-8000-000000000001','outflow','2026-12-11',1000,'transfer','draft','client-refund-draft',1)
    `)).resolves.toMatchObject({ rowCount: 1 });

    await expect(database.query(`
      UPDATE cash_movements
      SET status='reversed',reversed_at=now(),reversal_reason='Cobro incorrecto',revision=revision+1
      WHERE id='00000000-0000-4000-8000-000000000003'
    `)).rejects.toThrow("conciliaciones activas");
    await expect(database.query(`
      UPDATE financial_obligations
      SET status='voided',voided_at=now(),void_reason='Contrato corregido',revision=revision+1
      WHERE id='00000000-0000-4000-8000-000000000002'
    `)).rejects.toThrow("conciliaciones activas");

    await database.exec(`
      INSERT INTO financial_parties(id,kind,name)
      VALUES
        ('00000000-0000-4000-8000-000000000007','supplier','Otra contraparte'),
        ('00000000-0000-4000-8000-000000000019','supplier','Segundo proveedor');
      INSERT INTO project_files(id,project_id,payload)
      VALUES
        (900,1,'{"uploadedBy":1,"nombre":"oferta.pdf","tipo":"application/pdf","tamaño":100,"storageKey":"projects/1/oferta.pdf","sensitive":true,"classification":"reservado","uploadedAt":"2026-12-11T12:00:00.000Z"}'::jsonb),
        (901,1,'{"uploadedBy":1,"nombre":"publico.pdf","tipo":"application/pdf","tamaño":100,"storageKey":"projects/1/publico.pdf","sensitive":false,"classification":"publico","uploadedAt":"2026-12-11T12:00:00.000Z"}'::jsonb);
      INSERT INTO project_cost_plan_versions(id,project_id,version_number,created_by)
      VALUES('00000000-0000-4000-8000-000000000027',1,1,1);
      INSERT INTO project_cost_plan_entries(id,project_id,plan_version_id,kind,category,description,amount_cents,created_by)
      VALUES('00000000-0000-4000-8000-000000000015',1,'00000000-0000-4000-8000-000000000027','budget','Histórica','Presupuesto aprobado',8000,1);
      INSERT INTO project_cost_plan_entries(id,project_id,party_id,kind,category,description,amount_cents,status,approved_at,created_by)
      VALUES('00000000-0000-4000-8000-000000000016',1,'00000000-0000-4000-8000-000000000007','commitment','General','Oferta aceptada',7000,'approved',now(),1);
      INSERT INTO financial_obligations(
        id,project_id,party_id,direction,source_type,source_id,
        base_cents,tax_cents,gross_cents,status,posted_at,created_by
      ) VALUES(
        '00000000-0000-4000-8000-000000000008',1,
        '00000000-0000-4000-8000-000000000007','payable','supplier_invoice','other-party',
        1000,0,1000,'posted',now(),1
      );
      INSERT INTO financial_obligations(
        id,project_id,party_id,direction,source_type,source_id,
        base_cents,tax_cents,gross_cents,status,created_by
      ) VALUES
        ('00000000-0000-4000-8000-000000000020',1,
         '00000000-0000-4000-8000-000000000007','payable','supplier_invoice','F-001',
         100,21,121,'draft',1),
        ('00000000-0000-4000-8000-000000000021',1,
         '00000000-0000-4000-8000-000000000019','payable','supplier_invoice','F-001',
         200,42,242,'draft',1);
      INSERT INTO financial_obligations(
        id,project_id,party_id,direction,source_type,source_id,
        base_cents,tax_cents,gross_cents,status,posted_at,created_by
      ) VALUES(
        '00000000-0000-4000-8000-000000000022',1,
        '00000000-0000-4000-8000-000000000001','receivable','opening_balance','migration-2026',
        500,0,500,'posted',now(),1
      );
    `);
    const legacyCostPlan = await database.query<{
      quantity_milli: number; measurement_unit: string; unit_price_cents: number; vat_rate_basis_points: number | null;
    }>(`SELECT quantity_milli,measurement_unit,unit_price_cents,vat_rate_basis_points
        FROM project_cost_plan_entries WHERE id='00000000-0000-4000-8000-000000000015'`);
    expect(legacyCostPlan.rows[0]).toEqual({
      quantity_milli: 1000, measurement_unit: "global", unit_price_cents: 8000, vat_rate_basis_points: null,
    });
    await expect(database.query(`INSERT INTO financial_attachments(id,project_id,file_id,kind,cost_plan_entry_id,created_by)
      VALUES('00000000-0000-4000-8000-000000000092',1,900,'offer','00000000-0000-4000-8000-000000000016',1)`)).resolves.toMatchObject({ rowCount: 1 });
    await expect(database.query(`INSERT INTO financial_attachments(id,project_id,file_id,kind,cost_plan_entry_id,created_by)
      VALUES('00000000-0000-4000-8000-000000000093',1,901,'offer','00000000-0000-4000-8000-000000000016',1)`)).rejects.toThrow("privado");
    await expect(database.query(`INSERT INTO project_cost_plan_entries(id,project_id,party_id,kind,category,description,amount_cents,created_by)
      VALUES('00000000-0000-4000-8000-000000000017',1,'00000000-0000-4000-8000-000000000001','commitment','Error','Cliente no válido',1000,1)`)).rejects.toThrow("contraparte de coste");
    await expect(database.query(`
      INSERT INTO cash_allocations(id,idempotency_key,cash_movement_id,obligation_id,amount_cents,created_by)
      VALUES(
        '00000000-0000-4000-8000-000000000009','allocation-invalid-party',
        '00000000-0000-4000-8000-000000000003',
        '00000000-0000-4000-8000-000000000008',500,1
      )
    `)).rejects.toThrow("contraparte");

    const store = new PostgresProjectFinanceStore(adapter as unknown as Pool);
    await expect(store.companyCashTotalsInput()).resolves.toEqual({ confirmedReceiptsCents: 10_000, confirmedPaymentsCents: 0 });
    const bank = { id: "00000000-0000-4000-8000-000000000058", name: "Banco principal", openingOn: "2026-12-11", openingCents: -100 };
    const bankMovement = "00000000-0000-4000-8000-000000000003";
    await expect(store.historicalCashMatches(1, "inflow", 10_000, "2026-12-11", 100)).resolves.toEqual([]);
    await database.query("BEGIN");
    try {
      await store.addAllocation({ id: "00000000-0000-4000-8000-000000000030", cashMovementId: bankMovement,
        obligationId: "00000000-0000-4000-8000-000000000002", amountCents: 4000, idempotencyKey: "match-db",
        reversalOf: null, reason: null, createdBy: 1 });
      await expect(store.historicalCashMatches(1, "inflow", 10_000, "2026-12-11", 100)).resolves.toMatchObject([{ id: bankMovement }]);
      await expect(store.historicalCashMatches(2, "inflow", 10_000, "2026-12-11", 100)).resolves.toEqual([]);
    } finally { await database.query("ROLLBACK"); }
    await store.addBankAccount(bank, 1);
    await store.addBankAccount(bank, 1);
    await expect(store.addBankAccount({ ...bank, id: "00000000-0000-4000-8000-000000000059" }, 1)).rejects.toBeInstanceOf(ConflictError);
    await store.addBankAssignment(bankMovement, 1, bank.id, 1);
    await expect(store.bankAccounts()).resolves.toEqual([{ ...bank, receiptsCents: 10_000, paymentsCents: 0 }]);
    await expect(store.listMovements({ page: 1, limit: 1, search: "test-receipt-1" })).resolves.toMatchObject({
      items: [{ bankAccountId: bank.id, bankAssignmentRevision: 1 }],
    });
    await expect(database.query("DELETE FROM treasury_bank_assignments")).rejects.toThrow("inmutable");
    const captures = new PostgresExpenseCaptureStore(adapter as unknown as Pool);
    const fingerprint = "a".repeat(64);
    await database.query("INSERT INTO project_files(id,project_id,payload) VALUES(902,1,$1)", [{
      nombre: "ticket.jpg", tipo: "image/jpeg", sensitive: true, classification: "reservado", contentSha256: fingerprint,
    }]);
    const capture = { id: "00000000-0000-4000-8000-000000000095", projectId: 1, fileId: 902, contentSha256: fingerprint,
      status: "pending_analysis", createdBy: 1 } as const;
    await expect(captures.add({ ...capture, fileId: 901 })).rejects.toBeInstanceOf(ConflictError);
    await captures.add(capture);
    await expect(captures.add({ ...capture, id: "00000000-0000-4000-8000-000000000096" })).resolves.toMatchObject({ id: capture.id });
    const review = { supplierName: "Proveedor", documentKind: "expense_receipt", baseCents: 100, taxCents: 21, grossCents: 121,
      reviewLines: [{ description: "Broca", category: "tools", grossCents: 121 }] } as const;
    await captures.saveReview(1, capture.id, 1, 1, { ...review, reviewLines: [...review.reviewLines] });
    await expect(captures.categories()).resolves.toEqual(["tools"]);
    await expect(captures.list({ projectId: 1, page: 1, limit: 20 })).resolves.toMatchObject({
      items: [{ fileName: "ticket.jpg", reviewLines: review.reviewLines, revision: 2, obligationId: null }],
    });
    await expect(database.query("UPDATE project_files SET payload=payload || '{\"deleting\":true}' WHERE id=902")).rejects.toThrow("histórico");
    await expect(store.listFinancialAttachments(1)).resolves.toMatchObject([{ fileId: 900, kind: "offer", fileName: "oferta.pdf" }]);
    await expect(store.removeFinancialAttachment("00000000-0000-4000-8000-000000000092", 1, 1, "2026-12-11T13:00:00.000Z", "Oferta vinculada por error"))
      .resolves.toMatchObject({ revision: 2, removalReason: "Oferta vinculada por error" });
    await expect(store.listFinancialAttachments(1)).resolves.toEqual([]);
    await expect(database.query("DELETE FROM project_files WHERE id=900")).rejects.toThrow();
    await expect(store.transaction(repository => repository.activateCostPlanVersion(
      '00000000-0000-4000-8000-000000000027', 1, '2026-12-11T12:00:00.000Z',
    ))).resolves.toMatchObject({ status: "approved", versionNumber: 1, revision: 2 });
    await expect(store.approvedCostPlanCategories()).resolves.toEqual(expect.arrayContaining(["Histórica", "General"]));
    await expect(store.party('00000000-0000-4000-8000-000000000001')).resolves.toMatchObject({ kind: "client", userId: 2 });
    const clientPartyId = "00000000-0000-4000-8000-000000000009";
    await expect(store.updateParty(clientPartyId, 1, { name: "Marisa García", kind: "client" }))
      .resolves.toMatchObject({ id: clientPartyId, userId: 3, name: "Marisa García", revision: 2 });
    await expect(store.updateParty(clientPartyId, 1, { name: "Nombre desactualizado", kind: "client" }))
      .rejects.toBeInstanceOf(ConflictError);
    const partyAudit = await database.query(`SELECT 1 FROM audit_entries
      WHERE payload->>'action' = 'DB_FINANCIAL_PARTIES_UPDATE' AND payload->'details'->>'recordId' = $1`, [clientPartyId]);
    expect(partyAudit.rows).toHaveLength(1);
    const externalPartyId = "00000000-0000-4000-8000-000000000007";
    await expect(store.updateParty(externalPartyId, 1, { name: "Otra contraparte", kind: "client" })).rejects.toBeInstanceOf(ConflictError);
    await expect(store.updateParty(externalPartyId, 1, { name: "Otra contraparte", kind: "professional" }))
      .resolves.toMatchObject({ id: externalPartyId, userId: null, kind: "professional", revision: 2 });
    await expect(store.obligation("00000000-0000-4000-8000-000000000008"))
      .resolves.toMatchObject({ partyId: externalPartyId, grossCents: 1000, status: "posted" });
    await expect(store.addParty({ id: '00000000-0000-4000-8000-000000000010', kind: "client", userId: 2, name: "Duplicado" })).rejects.toBeInstanceOf(ConflictError);
    const obligationRetry = {
      projectId: 1, partyId: '00000000-0000-4000-8000-000000000001', direction: "receivable" as const,
      sourceType: "estimate" as const, sourceId: "retry-source", currency: "EUR" as const,
      baseCents: 2_000, taxCents: 420, grossCents: 2_420, status: "draft" as const, createdBy: 1,
    };
    const retriedObligations = await Promise.all([
      store.addObligation({ ...obligationRetry, id: '00000000-0000-4000-8000-000000000023' }),
      store.addObligation({ ...obligationRetry, id: '00000000-0000-4000-8000-000000000024' }),
    ]);
    expect(new Set(retriedObligations.map(item => item.id)).size).toBe(1);
    const movementRetry = {
      partyId: '00000000-0000-4000-8000-000000000001', direction: "inflow" as const,
      occurredOn: "2026-12-12", amountCents: 2_420, currency: "EUR" as const, method: "transfer" as const,
      reference: "RETRY", status: "draft" as const, idempotencyKey: "movement-retry", createdBy: 1,
    };
    const retriedMovements = await Promise.all([
      store.addMovement({ ...movementRetry, id: '00000000-0000-4000-8000-000000000025' }),
      store.addMovement({ ...movementRetry, id: '00000000-0000-4000-8000-000000000026' }),
    ]);
    expect(new Set(retriedMovements.map(item => item.id)).size).toBe(1);
    await database.query(`INSERT INTO financial_obligations(id,project_id,party_id,direction,source_type,source_id,base_cents,tax_cents,gross_cents,status,created_by)
      VALUES('00000000-0000-4000-8000-000000000012',1,'00000000-0000-4000-8000-000000000001','receivable','estimate','discardable-draft',1000,210,1210,'draft',1)`);
    await expect(store.deleteDraftObligation('00000000-0000-4000-8000-000000000012', 1)).resolves.toBeUndefined();
    await expect(store.deleteDraftObligation('00000000-0000-4000-8000-000000000002', 2)).rejects.toBeInstanceOf(ConflictError);
    await database.query(`INSERT INTO cash_movements(id,party_id,direction,occurred_on,amount_cents,method,status,idempotency_key,created_by)
      VALUES('00000000-0000-4000-8000-000000000013','00000000-0000-4000-8000-000000000001','inflow','2026-12-11',1000,'transfer','draft','discardable-movement',1)`);
    await expect(store.deleteDraftMovement('00000000-0000-4000-8000-000000000013', 1)).resolves.toBeUndefined();
    await expect(store.deleteDraftMovement('00000000-0000-4000-8000-000000000003', 1)).rejects.toBeInstanceOf(ConflictError);
    await expect(store.activeAllocation('00000000-0000-4000-8000-000000000003', '00000000-0000-4000-8000-000000000002')).resolves.toMatchObject({ amountCents: 6_000 });
    await expect(store.summaryInput(1)).resolves.toEqual({
      initialContractNetCents: 10_000,
      approvedChangeOrdersNetCents: 0,
      approvedChangeOrderReductionsNetCents: 0,
      customerObligationsGrossCents: 12_600,
      customerReceiptsCents: 6_000,
      customerCreditsGrossCents: 0,
      customerRefundsCents: 0,
      approvedCostBudgetNetCents: 8_000,
      committedCostNetCents: 7_000,
      incurredCostNetCents: 1_000,
      supplierObligationsGrossCents: 1_000,
      supplierPaymentsCents: 0,
    });
    await expect(store.addObligation({
      id: "00000000-0000-4000-8000-000000000053", projectId: 1,
      partyId: "00000000-0000-4000-8000-000000000001", direction: "payable",
      sourceType: "change_order", sourceId: "deduction-1", currency: "EUR",
      baseCents: 1_000, taxCents: 210, grossCents: 1_210, status: "draft", createdBy: 1,
    })).resolves.toMatchObject({ direction: "payable", sourceType: "change_order" });
    await expect(store.addObligation({
      id: "00000000-0000-4000-8000-000000000055", projectId: 1,
      partyId: "00000000-0000-4000-8000-000000000009", direction: "payable",
      sourceType: "change_order", sourceId: "foreign-client-deduction", currency: "EUR",
      baseCents: 1_000, taxCents: 210, grossCents: 1_210, status: "draft", createdBy: 1,
    })).rejects.toBeInstanceOf(ConflictError);
    await expect(store.addMovement({
      id: "00000000-0000-4000-8000-000000000054", partyId: "00000000-0000-4000-8000-000000000001",
      direction: "outflow", occurredOn: "2026-12-12", amountCents: 1_210, currency: "EUR", method: "transfer",
      reference: "Devolución", status: "draft", idempotencyKey: "client-refund-1", createdBy: 1,
    })).resolves.toMatchObject({ direction: "outflow" });
    await expect(store.listCostPlanEntries({ page: 1, limit: 10, search: "General", projectId: 1, status: "approved" })).resolves.toMatchObject({ total: 1 });
    await database.query(`INSERT INTO project_cost_plan_versions(id,project_id,version_number,created_by)
      VALUES('00000000-0000-4000-8000-000000000028',1,2,1)`);
    await database.query(`INSERT INTO project_cost_plan_entries(id,project_id,plan_version_id,kind,category,description,amount_cents,created_by)
      VALUES('00000000-0000-4000-8000-000000000018',1,'00000000-0000-4000-8000-000000000028','budget','Borrador','Descartable',500,1)`);
    await expect(store.deleteDraftCostPlanEntry('00000000-0000-4000-8000-000000000018', 1)).resolves.toBeUndefined();
    await expect(store.deleteDraftCostPlanEntry('00000000-0000-4000-8000-000000000015', 1)).rejects.toBeInstanceOf(ConflictError);
    const revisedCostPlan = {
      id: '00000000-0000-4000-8000-000000000029', idempotencyKey: 'cost-plan-integration-00029', projectId: 1, partyId: null,
      planVersionId: '00000000-0000-4000-8000-000000000028', kind: "budget", category: "General",
      description: "Presupuesto revisado", quantityMilli: 3000, measurementUnit: "m²", unitPriceCents: 3_000,
      amountCents: 9_000, vatRateBasisPoints: 2100, plannedStartOn: "2026-12-15", plannedEndOn: "2026-12-20",
      currency: "EUR", status: "draft", createdBy: 1,
    } as const;
    await expect(store.addCostPlanEntry(revisedCostPlan)).resolves.toMatchObject({ planVersionNumber: 2, planVersionStatus: "draft" });
    await expect(store.addCostPlanEntry({ ...revisedCostPlan, id: '00000000-0000-4000-8000-000000000039' })).resolves.toMatchObject({ id: revisedCostPlan.id });
    const editable = (await store.costPlanEntry(revisedCostPlan.id))!;
    await store.transaction(repository => repository.updateDraftCostPlanEntry(editable, 1, {
      ...revisedCostPlan, description: "Presupuesto corregido",
    }));
    await expect(store.costPlanEntry(editable.id)).resolves.toMatchObject({ description: "Presupuesto corregido", revision: 2, planVersionRevision: 4 });
    await expect(store.transaction(repository => repository.updateDraftCostPlanEntry(editable, 1, revisedCostPlan))).rejects.toBeInstanceOf(ConflictError);
    await expect(store.transaction(repository => repository.activateCostPlanVersion(
      '00000000-0000-4000-8000-000000000028', 2, '2026-12-12T11:59:00.000Z',
    ))).rejects.toBeInstanceOf(ConflictError);
    await expect(database.query(`INSERT INTO project_cost_plan_entries(id,idempotency_key,project_id,plan_version_id,kind,category,description,amount_cents,created_by)
      VALUES('00000000-0000-4000-8000-000000000038','',1,'00000000-0000-4000-8000-000000000028','budget','General','Clave vacía',100,1)`)).rejects.toThrow();
    await expect(store.transaction(repository => repository.activateCostPlanVersion(
      '00000000-0000-4000-8000-000000000028', 4, '2026-12-12T12:00:00.000Z',
    ))).resolves.toMatchObject({ status: "approved", versionNumber: 2, revision: 5 });
    await database.query(`INSERT INTO project_cost_plan_versions(id,project_id,version_number,created_by)
      VALUES('00000000-0000-4000-8000-000000000040',1,3,1)`);
    await expect(store.transaction(repository => repository.activateCostPlanVersion(
      '00000000-0000-4000-8000-000000000040', 1, '2026-12-12T12:01:00.000Z',
    ))).rejects.toBeInstanceOf(ConflictError);
    await expect(store.costPlanEntry('00000000-0000-4000-8000-000000000015')).resolves.toMatchObject({ planVersionStatus: "superseded" });
    await expect(store.approvedCostPlanCategories()).resolves.toEqual(["General"]);
    await expect(store.listCostPlanEntries({ page: 1, limit: 10, search: "", projectId: 1, kind: "budget", status: "approved", versionStatus: "approved" })).resolves.toMatchObject({ total: 1, items: [{ description: "Presupuesto corregido", planVersionStatus: "approved" }] });
    await expect(store.summaryInput(1)).resolves.toMatchObject({ approvedCostBudgetNetCents: 9_000 });
    await expect(store.listParties({ page: 1, limit: 10, search: "Client", status: "active" })).resolves.toMatchObject({ total: 1, items: [{ kind: "client" }] });
    await expect(store.listObligations({ page: 1, limit: 10, search: "Client", projectId: 1, status: "posted" })).resolves.toMatchObject({
      total: 2,
    });
    await expect(store.listMovements({ page: 1, limit: 10, search: "", unallocatedOnly: true })).resolves.toMatchObject({
      total: 1, items: [{ partyName: "Client", allocatedCents: 6_000, amountCents: 10_000 }],
    });
    const datedId = "00000000-0000-4000-8000-000000000002";
    const deadline = { id: datedId, projectId: 1, revision: 0, dueOn: "2027-01-15", actorId: 1 };
    const pending = { page: 1, limit: 10, search: "", projectId: 1, direction: "receivable", pendingOnly: true } as const;
    await expect(store.recordDueDate({ ...deadline, revision: 3 })).rejects.toBeInstanceOf(ConflictError);
    await expect(store.recordDueDate({ ...deadline, projectId: 999 })).rejects.toBeInstanceOf(ConflictError);
    await store.recordDueDate(deadline);
    await expect(store.listObligations({ ...pending, obligationId: datedId })).resolves.toMatchObject({
      total: 1, items: [{ id: datedId, projectId: 1, dueOn: deadline.dueOn, dueDateRevision: 1 }],
    });
    await expect(store.listObligations({ ...pending, obligationId: datedId, projectId: 2 })).resolves.toMatchObject({ total: 0, items: [] });
    await expect(store.recordDueDate(deadline)).rejects.toBeInstanceOf(ConflictError);
    await expect(store.listObligations(pending)).resolves.toMatchObject({
      items: expect.arrayContaining([expect.objectContaining({ id: datedId, dueOn: "2027-01-15", dueDateRevision: 1, allocatedCents: 6000 })]),
    });
    await store.recordDueDate({ ...deadline, revision: 1, dueOn: null });
    await expect(database.query("DELETE FROM financial_obligation_due_dates WHERE obligation_id=$1", [datedId])).rejects.toThrow("inmutable");
    await expect(store.listObligations(pending)).resolves.toMatchObject({
      items: expect.arrayContaining([expect.objectContaining({ id: datedId, dueOn: null, dueDateRevision: 2 })]),
    });
    await expect(store.transaction(repository => repository.allocatedToMovement('00000000-0000-4000-8000-000000000003'))).resolves.toBe(6_000);
    await expect(store.listAllocations('00000000-0000-4000-8000-000000000003', 1, 10)).resolves.toMatchObject({
      total: 1, items: [{ obligationSourceId: "1:1", projectId: 1, amountCents: 6_000, reversed: false }],
    });

    await expect(database.query(`
      INSERT INTO cash_allocations(id,idempotency_key,cash_movement_id,obligation_id,amount_cents,created_by)
      VALUES(
        '00000000-0000-4000-8000-000000000005','allocation-over-limit',
        '00000000-0000-4000-8000-000000000003',
        '00000000-0000-4000-8000-000000000002',5000,1
      )
    `)).rejects.toThrow("movimiento");
    await expect(database.query(`
      INSERT INTO cash_allocations(id,idempotency_key,cash_movement_id,obligation_id,amount_cents,created_by)
      VALUES(
        '00000000-0000-4000-8000-000000000035','',
        '00000000-0000-4000-8000-000000000003',
        '00000000-0000-4000-8000-000000000002',1,1
      )
    `)).rejects.toThrow();

    await database.query(`
      INSERT INTO cash_allocations(
        id,idempotency_key,cash_movement_id,obligation_id,amount_cents,reversal_of,reason,created_by
      ) VALUES(
        '00000000-0000-4000-8000-000000000006','reversal:00000000-0000-4000-8000-000000000004',
        '00000000-0000-4000-8000-000000000003',
        '00000000-0000-4000-8000-000000000002',6000,
        '00000000-0000-4000-8000-000000000004','Conciliación incorrecta',1
      )
    `);
    await expect(store.listAllocations('00000000-0000-4000-8000-000000000003', 1, 10)).resolves.toMatchObject({
      total: 1, items: [{ amountCents: 6_000, reversed: true, reversalReason: "Conciliación incorrecta" }],
    });
    await expect(database.query("DELETE FROM cash_allocations")).rejects.toThrow("inmutable");

    await database.query(`
      UPDATE cash_movements
      SET status='reversed',reversed_at=now(),reversal_reason='Cobro incorrecto',revision=revision+1
      WHERE id='00000000-0000-4000-8000-000000000003'
    `);
    await database.query(`
      UPDATE financial_obligations
      SET status='voided',voided_at=now(),void_reason='Contrato corregido',revision=revision+1
      WHERE id='00000000-0000-4000-8000-000000000002'
    `);
    const expenseConfirmation = {
      projectId: 1, id: capture.id, revision: 2, actorId: 1,
      partyId: "00000000-0000-4000-8000-000000000007",
      reference: "TICKET-902", obligationId: "00000000-0000-4000-8000-000000000097",
      attachmentId: "00000000-0000-4000-8000-000000000098", at: "2026-12-24T10:00:00.000Z",
    };
    const beforeExpense = await store.summaryInput(1);
    await expect(store.bankAccounts()).resolves.toEqual([{ ...bank, receiptsCents: 0, paymentsCents: 0 }]);
    await expect(store.companyCashTotalsInput()).resolves.toEqual({ confirmedReceiptsCents: 0, confirmedPaymentsCents: 0 });
    const cashId = "00000000-0000-4000-8000-000000000057";
    await store.openCashBox({ openingOn: "2026-12-24", openingCents: 5000 }, 1);
    await store.addMovement({ id: cashId, partyId: "00000000-0000-4000-8000-000000000007", direction: "outflow",
      occurredOn: "2026-12-24", amountCents: 1525, currency: "EUR", method: "cash", reference: "TICKET EFECTIVO",
      status: "draft", idempotencyKey: "test-cash-box-payment", createdBy: 1 });
    await store.transitionMovement(cashId, 1, "confirmed", "2026-12-24T10:00:00.000Z");
    await expect(store.cashBoxInput()).resolves.toMatchObject({ openingCents: 5000, paymentsCents: 0, unassignedCount: 1 });
    await store.addCashBoxAssignment(cashId, 1, true, 1);
    await expect(store.cashBoxInput()).resolves.toMatchObject({ paymentsCents: 1525, unassignedCount: 0 });
    await expect(store.listMovements({ page: 1, limit: 1, search: "TICKET EFECTIVO" })).resolves.toMatchObject({
      items: [{ id: cashId, cashBoxRevision: 1, cashBoxAssigned: true }],
    });
    await store.addCashBoxAssignment(cashId, 2, false, 1);
    await expect(store.cashBoxInput()).resolves.toMatchObject({ paymentsCents: 0, unassignedCount: 1 });
    await store.addCashBoxAssignment(cashId, 3, true, 1);
    await store.transitionMovement(cashId, 2, "reversed", "2026-12-24T10:01:00.000Z", "Movimiento de prueba");
    await expect(store.cashBoxInput()).resolves.toMatchObject({ paymentsCents: 0, unassignedCount: 0 });
    await expect(database.query("DELETE FROM cash_box_assignments")).rejects.toThrow("inmutable");
    const internal = { id: "00000000-0000-4000-8000-000000000066", sourceBankId: bank.id, destinationBankId: null,
      occurredOn: "2026-12-24", amountCents: 1235, reference: "Retirada de efectivo" };
    await store.addTreasuryTransfer(internal, 1);
    await store.addTreasuryTransfer(internal, 1);
    await expect(store.addTreasuryTransfer({ ...internal, amountCents: 999 }, 1)).rejects.toBeInstanceOf(ConflictError);
    await expect(store.cashBoxInput()).resolves.toMatchObject({ receiptsCents: 1235, paymentsCents: 0 });
    await expect(store.bankAccounts()).resolves.toMatchObject([{ id: bank.id, receiptsCents: 0, paymentsCents: 1235 }]);
    await expect(store.companyCashTotalsInput()).resolves.toEqual({ confirmedReceiptsCents: 0, confirmedPaymentsCents: 0 });
    await expect(store.listTreasuryTransfers(1, 1)).resolves.toMatchObject({ total: 1, items: [{ ...internal, reversal: null }] });
    await store.reverseTreasuryTransfer(internal.id, "Registro duplicado", 1);
    await store.reverseTreasuryTransfer(internal.id, "Registro duplicado", 1);
    await expect(store.cashBoxInput()).resolves.toMatchObject({ receiptsCents: 0 });
    await expect(store.bankAccounts()).resolves.toMatchObject([{ paymentsCents: 0 }]);
    await expect(store.treasuryTransfer(internal.id)).resolves.toMatchObject({ reversal: { reason: "Registro duplicado", reversedBy: 1 } });
    await expect(database.query("DELETE FROM treasury_transfer_reversals")).rejects.toThrow("inmutable");
    const balanceCheck = { id: "00000000-0000-4000-8000-000000000067", bankAccountId: bank.id,
      recordedCents: -100, verifiedCents: -105, note: "Pendiente cotejar extracto", checkedBy: 1, checkedAt: "2026-12-24T11:00:00.000Z" };
    await expect(store.addTreasuryBalanceCheck(balanceCheck)).resolves.toEqual(balanceCheck);
    await expect(store.addTreasuryBalanceCheck({ ...balanceCheck, checkedAt: "2026-12-24T11:01:00.000Z" })).resolves.toEqual(balanceCheck);
    await expect(store.addTreasuryBalanceCheck({ ...balanceCheck, id: "00000000-0000-4000-8000-000000000068", note: null })).rejects.toBeInstanceOf(ConflictError);
    await expect(store.listTreasuryBalanceChecks(1, 10)).resolves.toMatchObject({ items: [balanceCheck], total: 1 });
    await expect(database.query("DELETE FROM treasury_balance_checks")).rejects.toThrow("inmutable");
    await expect(store.bankAccounts()).resolves.toMatchObject([{ openingCents: -100, receiptsCents: 0, paymentsCents: 0 }]);
    await store.transitionMovement("00000000-0000-4000-8000-000000000014", 1, "confirmed", "2026-12-24T10:00:00.000Z");
    await expect(store.companyCashTotalsInput()).resolves.toEqual({ confirmedReceiptsCents: 0, confirmedPaymentsCents: 1_000 });
    await store.transitionMovement("00000000-0000-4000-8000-000000000014", 2, "reversed", "2026-12-24T10:01:00.000Z", "Movimiento de prueba");
    await expect(store.companyCashTotalsInput()).resolves.toEqual({ confirmedReceiptsCents: 0, confirmedPaymentsCents: 0 });
    await expect(captures.confirm({ ...expenseConfirmation, revision: 1 })).rejects.toBeInstanceOf(ConflictError);
    await expect(captures.confirm({ ...expenseConfirmation, partyId: "00000000-0000-4000-8000-000000000001" })).rejects.toBeInstanceOf(ConflictError);
    await expect(captures.confirm(expenseConfirmation)).resolves.toBe(expenseConfirmation.obligationId);
    await expect(captures.confirm(expenseConfirmation)).resolves.toBe(expenseConfirmation.obligationId);
    await expect(captures.confirm({ ...expenseConfirmation, reference: "OTRA" })).rejects.toBeInstanceOf(ConflictError);
    await expect(store.obligation(expenseConfirmation.obligationId)).resolves.toMatchObject({ status: "posted", grossCents: 121 });
    const comparison = await store.costComparison(1);
    expect(comparison).toContainEqual({ category: "tools", source: "actual", cents: 100 });
    expect(comparison.filter(row => row.source === "actual").reduce((total, row) => total + row.cents, 0))
      .toBe(beforeExpense.incurredCostNetCents + 100);
    await expect(store.costComparison(999)).resolves.toEqual([]);
    await expect(store.listFinancialAttachments(1)).resolves.toMatchObject([
      { fileId: 902, targetId: expenseConfirmation.obligationId, kind: "expense_receipt" },
    ]);
    await expect(store.summaryInput(1)).resolves.toMatchObject({
      incurredCostNetCents: beforeExpense.incurredCostNetCents + 100,
      supplierObligationsGrossCents: beforeExpense.supplierObligationsGrossCents + 121,
      supplierPaymentsCents: beforeExpense.supplierPaymentsCents,
    });
    const mixedCapture = { ...capture, id: "00000000-0000-4000-8000-000000000091", fileId: 903, contentSha256: "b".repeat(64) };
    await database.query("INSERT INTO project_files(id,project_id,payload) VALUES(903,1,$1)", [{
      nombre: "mixto.jpg", tipo: "image/jpeg", sensitive: true, classification: "reservado", contentSha256: mixedCapture.contentSha256,
    }]);
    await captures.add(mixedCapture);
    await captures.saveReview(1, mixedCapture.id, 1, 1, {
      ...review, reviewLines: [
        { description: "Broca", category: "tools", grossCents: 60 },
        { description: "Mortero", category: "materials", grossCents: 61 },
      ],
    });
    await captures.confirm({
      ...expenseConfirmation, id: mixedCapture.id, reference: "TICKET-903",
      obligationId: "00000000-0000-4000-8000-000000000093", attachmentId: "00000000-0000-4000-8000-000000000094",
    });
    const mixedComparison = await store.costComparison(1);
    expect(mixedComparison.find(row => row.source === "actual" && row.category === null)?.cents)
      .toBe((comparison.find(row => row.source === "actual" && row.category === null)?.cents ?? 0) + 100);
    expect(mixedComparison).toContainEqual({ category: "tools", source: "actual", cents: 100 });
    expect(mixedComparison).toContainEqual({ category: "General", source: "budget", cents: 9000 });
    const detailedCapture = { ...capture, id: "00000000-0000-4000-8000-000000000081", fileId: 904, contentSha256: "c".repeat(64) };
    await database.query("INSERT INTO project_files(id,project_id,payload) VALUES(904,1,$1)", [{
      nombre: "detallado.jpg", tipo: "image/jpeg", sensitive: true, classification: "reservado", contentSha256: detailedCapture.contentSha256,
    }]);
    await captures.add(detailedCapture);
    await captures.saveReview(1, detailedCapture.id, 1, 1, { ...review, reviewLines: [
      { description: "Broca", category: "tools", grossCents: 60, taxCents: 10 },
      { description: "Mortero", category: "materials", grossCents: 61, taxCents: 11 },
    ] });
    await captures.confirm({
      ...expenseConfirmation, id: detailedCapture.id, reference: "TICKET-904",
      obligationId: "00000000-0000-4000-8000-000000000083", attachmentId: "00000000-0000-4000-8000-000000000084",
    });
    const detailed = await store.costComparison(1);
    expect(detailed).toContainEqual({ category: "tools", source: "actual", cents: 150 });
    expect(detailed).toContainEqual({ category: "materials", source: "actual", cents: 50 });
    expect(detailed.filter(row => row.source === "actual").reduce((total, row) => total + row.cents, 0))
      .toBe(beforeExpense.incurredCostNetCents + 300);
    const correction = { projectId: 1, id: mixedCapture.id, revision: 0, actorId: 1, reason: "Desglose comprobado en el ticket",
      lines: [
        { description: "Broca", category: "tools", grossCents: 60, taxCents: 10 },
        { description: "Mortero", category: "materials", grossCents: 61, taxCents: 11 },
      ] };
    const original = await captures.find(1, mixedCapture.id);
    const summaryBefore = await store.summaryInput(1);
    await expect(captures.reclassify({ ...correction, projectId: 999 })).rejects.toBeInstanceOf(ConflictError);
    await captures.reclassify(correction);
    await expect(captures.classificationHistory(1, mixedCapture.id, null, 20)).resolves.toEqual([
      { revision: 1, reason: correction.reason, actorId: 1, changedAt: expect.any(String), lines: correction.lines },
    ]);
    await expect(captures.classificationHistory(2, mixedCapture.id, null, 20)).resolves.toEqual([]);
    await expect(captures.classificationHistory(1, mixedCapture.id, 1, 20)).resolves.toEqual([]);
    await expect(captures.reclassify(correction)).rejects.toBeInstanceOf(ConflictError);
    await expect(captures.find(1, mixedCapture.id)).resolves.toEqual(original);
    await expect(store.summaryInput(1)).resolves.toEqual(summaryBefore);
    await expect(store.costComparison(1)).resolves.toEqual(expect.arrayContaining([
      { category: "tools", source: "actual", cents: 200 }, { category: "materials", source: "actual", cents: 100 },
    ]));
    await expect(database.query("DELETE FROM expense_capture_reclassifications")).rejects.toThrow("inmutable");
    await database.query("UPDATE projects SET payload=jsonb_set(payload,'{archivedAt}',to_jsonb('2026-12-12T13:00:00.000Z'::text)) WHERE id=1");
    await expect(store.transaction(repository => repository.cancelCostPlanVersion(
      '00000000-0000-4000-8000-000000000028', 5, '2026-12-12T13:01:00.000Z', 'Corrección posterior al archivo',
    ))).resolves.toMatchObject({ status: "cancelled", revision: 6 });

    const effective = await database.query<{ amount: number }>(`
      SELECT COALESCE(SUM(CASE WHEN reversal_of IS NULL THEN amount_cents ELSE -amount_cents END),0)::int AS amount
      FROM cash_allocations
    `);
    expect(effective.rows[0]?.amount).toBe(0);

    const reset = await readFile(new URL("../../../database/reset-all.sql", import.meta.url), "utf8");
    await database.exec(reset);
    await expect(applyMigrations(adapter)).resolves.toEqual([...MIGRATIONS]);
  });
});
