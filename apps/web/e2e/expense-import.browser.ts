import { expect, test } from "@playwright/test";
import type { HistoricalImportReview } from "@reformapro/domain";

const csv = Buffer.from([
  "id_origen;fila;referencia;fecha;obra;categoria;contraparte;concepto;ingreso_eur;gasto_eur;iva_soportado_eur;iva_repercutido_eur;base_segun_excel_eur;observaciones;contrato;codigo;emisor;incidencias",
  "sample:movimientos:11;11;R-11;2026-12-01;Alcorcón;Material;Proveedor;Compra en CSV;;35.25;6.12;;29.13;Cotejar con el ticket;Baño;MT;Emisor de prueba;Cotejar documento existente",
  "sample:movimientos:12;12;R-12;2026-12-01;Alcorcón;Material;Ayudante;Compra revisable;;60.50;10.50;;50.00;;;;;",
  "sample:movimientos:13;13;R-13;2026-12-01;Alcorcón;Cobro;Cliente;Cobro por cotejar;100.00;;;;;;;;;",
  "sample:movimientos:14;14;R-14;;Otra obra;Cobro;Cliente de otra obra;Cobro histórico;9.30;;;;;;;;;",
].join("\r\n"));

test("imports CSV only and saves a reviewed expense on mobile", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const writes: string[] = [];
  const history = new Map<string, HistoricalImportReview>();
  let secondProjectFails = true;
  let releaseSecondProject!: () => void;
  const secondProjectReady = new Promise<void>(resolve => { releaseSecondProject = resolve; });
  const historicalProject = {
    id: 8, nombre: "Otra obra", descripcion: "", direccion: "", tipo: "Obra histórica", historical: true,
    estado: "planificacion", progreso: 0, fechaInicio: "", fechaFinPrevista: "", hitos: [],
  };
  const scopeCsv = Buffer.from([
    "fila_excel;A;B;C;D;E;F;G;H;I;J;K;L;M",
    "3;Obra;Trabajo contratado;Presupuesto (€);;;;;;;;;Estado;Notas",
    "4;Otra obra;Reforma de cocina;1000;;;;;;;;;En curso;",
  ].join("\n"));
  await page.addInitScript(() => sessionStorage.setItem("rp_token", "test-token"));
  await page.route("**/api/**", async route => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    if (request.method() === "GET" && ["/api/finance/parties", "/api/finance/obligations", "/api/finance/movements"].includes(path)
      && Number(url.searchParams.get("limit")) > 50) {
      return route.fulfill({ status: 422, json: { message: "Tamaño de página inválido" } });
    }
    if (request.method() !== "GET") writes.push(path);
    if (path === "/api/finance/historical-import/cash-matches" || path === "/api/finance/historical-import/cash-candidates") {
      expect(request.method()).toBe("GET");
      return route.fulfill({ json: [] });
    }
    if (path === "/api/auth/me") return route.fulfill({ json: { id: 1, nombre: "Admin", email: "admin@test.invalid", rol: "admin", activo: true } });
    if (path === "/api/finance/historical-import/project") {
      expect(request.postDataJSON()).toEqual({ source: "Otra obra" });
      return route.fulfill({ json: historicalProject });
    }
    if (path === "/api/finance/historical-import/project/sheet") {
      expect(request.postDataJSON()).toEqual({ projectId: 8, source: "Otra obra", kind: "scope", csv: scopeCsv.toString(), confirm: true });
      return route.fulfill({ json: { ...historicalProject, historicalAccounting: {
        scope: { sourceRow: 4, scope: "Reforma de cocina", budgetCents: 100000, status: "En curso", notes: "" },
      } } });
    }
    if (path === "/api/projects/8") return route.fulfill({ json: historicalProject });
    if (path === "/api/finance/projects/8/contract-coverage") throw new Error("Historical project has no contract to verify");
    if (path === "/api/finance/projects/8/summary") return route.fulfill({ json: {
      contractedRevenueCents: 0, receivableCents: 0, customerCreditCents: 0, costBudgetCents: null,
      committedCostCents: 0, incurredCostCents: 0, payableCents: 0, supplierPrepaymentCents: 0,
      projectedMarginCents: null, currentCashPositionCents: 0,
    } });
    if (path === "/api/finance/historical-import/client") {
      expect(request.postDataJSON()).toEqual({ projectId: 8, originId: "sample:movimientos:14", name: "Cliente de otra obra" });
      return route.fulfill({ json: { id: "party-historical", kind: "client", userId: null, historicalProjectId: 8,
        name: "Cliente de otra obra", archivedAt: null, revision: 1 } });
    }
    if (["/api/projects/8/files", "/api/users", "/api/professional-profiles"].includes(path)) return route.fulfill({ json: [] });
    if (path === "/api/finance/historical-import") {
      if (request.method() === "GET") return route.fulfill({ json: [...history.values()].filter(item => item.projectId === Number(url.searchParams.get("projectId"))) });
      const { projectId, rows } = request.postDataJSON();
      if (projectId === 8 && secondProjectFails) {
        secondProjectFails = false;
        await secondProjectReady;
        return route.fulfill({ status: 500, json: { message: "Fallo temporal en la segunda obra" } });
      }
      const saved = rows.map((row: HistoricalImportReview) => {
        const entry = history.get(row.originId) ?? { ...row, projectId, status: "pending" as const, obligationId: null };
        history.set(row.originId, entry);
        return entry;
      });
      return route.fulfill({ json: saved });
    }
    if (path === "/api/finance/historical-import/review") {
      const { originId, reference, category, action, confirmEvidence, occurredOn, method, partyId } = request.postDataJSON();
      if (action === "prepare_movement" || action === "confirm_imported_movement") {
        expect(["sample:movimientos:11", "sample:movimientos:12"]).toContain(originId);
        expect(confirmEvidence).toBe(true);
        if (action === "prepare_movement") {
          expect({ occurredOn, method, partyId }).toEqual({
            occurredOn: "2026-12-01", method: "card", partyId: originId.endsWith(":12") ? "party-1" : "party-2",
          });
          expect(request.postDataJSON().reviewNote).toBe("1");
        }
        const entry: HistoricalImportReview = { ...history.get(originId)!, status: "linked", movementId: `cash-${originId.split(":").at(-1)}`,
          movementStatus: action === "prepare_movement" ? "draft" : "confirmed" };
        history.set(originId, entry);
        return route.fulfill({ json: entry });
      }
      if (action === "register_movement") {
        expect({ originId, confirmEvidence, occurredOn, method, partyId }).toEqual({
          originId: "sample:movimientos:14", confirmEvidence: true, occurredOn: "2026-12-01",
          method: "transfer", partyId: "party-historical",
        });
        const entry = { ...history.get(originId)!, status: "linked" as const, movementId: "cash-14", movementStatus: "confirmed" as const };
        history.set(originId, entry);
        return route.fulfill({ json: entry });
      }
      expect(reference).toBe("R-12-ORIGINAL");
      expect(category).toBe("Material");
      const entry = { ...history.get(originId)!, status: "created" as const, obligationId: "draft-csv" };
      history.set(originId, entry);
      return route.fulfill({ json: entry });
    }
    if (path === "/api/finance/parties") {
      const helper = { id: "party-1", kind: "professional", name: "Ayudante", userId: null, archivedAt: null, revision: 1 };
      if (url.searchParams.get("search")) return route.fulfill({ json: { items: [helper], total: 1, page: 1, limit: 50, pages: 1 } });
      const pageNumber = Number(url.searchParams.get("page"));
      return route.fulfill({ json: {
        items: pageNumber === 2 ? [helper] : [{ id: "party-2", kind: "supplier", name: "Proveedor", userId: null, archivedAt: null, revision: 1 }],
        total: 51, page: pageNumber, limit: 50, pages: 2,
      } });
    }
    if (path === "/api/finance/obligations" && new URL(request.url()).searchParams.get("direction") === "payable") {
      return route.fulfill({ json: { items: [{
        id: "posted-5", projectId: 7, partyId: "party-2", partyName: "Proveedor", direction: "payable",
        sourceType: "expense_receipt", sourceId: "RECIBO-5", status: "posted", baseCents: 2913, taxCents: 612,
        grossCents: 3525, allocatedCents: 0, outstandingCents: 3525, dueOn: null, revision: 1,
        createdAt: "2026-12-01", updatedAt: "2026-12-01",
      }], total: 1, page: 1, limit: 100, pages: 1 } });
    }
    if (path === "/api/projects") return route.fulfill({ json: { items: [{
      id: 7, revision: 1, estimateId: 1, clienteId: 2, nombre: "Reforma de baño", descripcion: "", direccion: "Alcorcón",
      tipo: "Reforma integral", estado: "planificacion", progreso: 0, presupuesto: 1000, fechaInicio: "2026-12-01",
      fechaFinPrevista: "2026-12-31", profesionalesAsignados: [], hitos: [], archivedAt: null, archiveReason: null,
    }], total: 1, page: 1, limit: 100, pages: 1 } });
    if (path === "/api/finance/expense-captures") {
      if (url.searchParams.get("projectId") === "8")
        return route.fulfill({ json: { items: [], total: 0, page: 1, limit: 20, pages: 1 } });
      expect(url.searchParams.get("projectId")).toBe("7");
      return route.fulfill({ json: { items: [{
        id: "capture-1", projectId: 7, fileId: 2, fileName: "ticket.jpg", mimeType: "image/jpeg", status: "approved",
        category: null, documentKind: "expense_receipt", supplierName: "Proveedor", documentNumber: null, issuedOn: "2026-12-01",
        baseCents: 2913, taxCents: 612, grossCents: 3525, confidenceBasisPoints: null, obligationId: null,
        reviewLines: [], revision: 1, createdAt: "2026-12-02", updatedAt: "2026-12-02",
      }], total: 1, page: 1, limit: 20, pages: 1 } });
    }
    return route.fulfill({ json: { items: [], total: 0, page: 1, limit: 20, pages: 0, count: 0 } });
  });
  await page.goto("/admin/finance?tab=movements", { waitUntil: "domcontentloaded" });
  await page.getByRole("button", { name: "Importar contabilidad" }).click();
  const modal = page.getByRole("dialog");
  const input = modal.getByLabel("Archivo de contabilidad");
  await expect(input).toHaveAttribute("accept", ".csv,text/csv");
  await input.setInputFiles({ name: "contabilidad.xlsx", mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", buffer: csv });
  await expect(modal.getByRole("alert")).toHaveText("Selecciona un archivo .csv.");
  expect(writes).toEqual([]);

  await input.setInputFiles({ name: "contabilidad.csv", mimeType: "text/csv", buffer: Buffer.from([80, 75, 3, 4]) });
  await expect(modal.getByRole("alert")).toContainText("Selecciona el CSV de movimientos");
  expect(writes).toEqual([]);

  await input.setInputFiles({ name: "01_movimientos.csv", mimeType: "text/csv", buffer: csv });
  await expect(modal.getByText(/4 apuntes con importe/)).toBeVisible();
  await modal.getByText("Comprobar totales con el CSV de control", { exact: true }).click();
  await modal.getByLabel("CSV de control por obra (opcional)").setInputFiles({ name: "control.xlsx", mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", buffer: Buffer.from("obra") });
  await expect(modal.getByRole("alert")).toHaveText("Selecciona un archivo de control .csv.");
  await modal.getByLabel("CSV de control por obra (opcional)").setInputFiles([]);
  await expect(modal.getByRole("button", { name: "Importar apuntes", exact: true })).toBeDisabled();
  await modal.getByLabel("Obra en Hogaria para Alcorcón").selectOption("7");
  await modal.getByRole("button", { name: "Crear obra histórica para Otra obra" }).click();
  await expect(modal.getByLabel("Obra en Hogaria para Otra obra")).toHaveValue("8");
  await modal.getByRole("button", { name: "Importar 4 apuntes" }).click();
  try {
    await expect(modal.getByText("Importando… 3 de 4 apuntes guardados.")).toBeVisible();
  } finally {
    releaseSecondProject();
  }
  await expect(modal.getByText(/3 de 4 apuntes guardados/)).toBeVisible();
  await expect(modal.getByRole("alert")).toHaveText("Fallo temporal en la segunda obra");
  await modal.getByRole("button", { name: "Volver a asignar obras" }).click();
  await expect(modal.getByLabel("Obra en Hogaria para Alcorcón")).toBeDisabled();
  await modal.getByRole("button", { name: "Importar 1 apunte" }).click();
  await expect(modal.getByText(/4 de 4 apuntes guardados/)).toBeVisible();
  await modal.getByRole("button", { name: "Revisar Alcorcón" }).click();
  await expect(modal.getByText("Abre un apunte para registrar", { exact: false })).toBeVisible();
  await modal.getByRole("button", { name: "Preparar pagos por lote" }).click();
  await modal.getByRole("button", { name: "Seleccionar todos los pagos del filtro (2)" }).click();
  await expect(modal.getByText(/2 seleccionados · 95,75.*2 listos/)).toBeVisible();
  await modal.getByLabel("Medio de pago del lote").selectOption("card");
  await modal.getByRole("checkbox", { name: "He comprobado los pagos seleccionados y su soporte." }).check();
  const savePaymentBatch = modal.getByRole("button", { name: "Guardar borradores de pago" });
  await expect(savePaymentBatch).toBeDisabled();
  await expect(modal.getByText("Indica la referencia o una descripción del soporte.")).toBeVisible();
  await modal.getByLabel("Soporte cotejado del lote").fill("1");
  await modal.getByRole("checkbox", { name: "He comprobado los pagos seleccionados y su soporte." }).check();
  await expect(savePaymentBatch).toBeEnabled();
  await savePaymentBatch.click();
  await expect(modal.getByText("Borradores de pago guardados: 2.")).toBeVisible();
  await modal.getByRole("button", { name: "Seleccionar todos los pagos del filtro (2)" }).click();
  await modal.getByRole("checkbox", { name: "He comprobado los pagos seleccionados y su soporte." }).check();
  await modal.getByRole("button", { name: "Confirmar pagos seleccionados" }).click();
  await expect(modal.getByText("Pagos confirmados en Caja real: 2.")).toBeVisible();
  for (const id of ["sample:movimientos:11", "sample:movimientos:12"]) {
    const testedRow = history.get(id)!;
    history.set(id, { ...testedRow, status: "pending", movementId: null, movementStatus: null });
  }
  await modal.getByRole("button", { name: "Volver al resultado", exact: true }).click();
  await modal.getByRole("button", { name: "Revisar Alcorcón" }).click();
  await expect(modal.getByLabel("Referencia original de fila 12")).toHaveCount(0);
  await modal.getByLabel("Buscar apuntes").fill("Compra revisable");
  await expect(modal.getByRole("button", { name: "Revisar apunte 11" })).toHaveCount(0);
  await modal.getByRole("button", { name: "Revisar apunte 12" }).click();
  await modal.getByText("Revisar documento de gasto", { exact: true }).click();
  expect(await modal.evaluate(element => element.scrollWidth)).toBe(await modal.evaluate(element => element.clientWidth));
  await modal.getByLabel("Referencia original de fila 12").fill("R-12-ORIGINAL");
  await modal.getByRole("checkbox", { name: "He cotejado el soporte de la fila 12" }).check();
  await expect(modal.getByRole("checkbox", { name: "He cotejado el soporte de la fila 11" })).toHaveCount(0);
  await modal.getByRole("button", { name: "Guardar 1 borrador", exact: true }).click();
  await expect(modal.getByRole("button", { name: "Revisar apunte 12" })).toContainText("Guardado en Documentos");
  await modal.getByRole("button", { name: "Volver al resultado", exact: true }).click();
  await modal.getByRole("button", { name: "Revisar Alcorcón" }).click();
  await modal.getByLabel("Estado de los apuntes").selectOption("created");
  await expect(modal.getByRole("button", { name: "Revisar apunte 12" })).toContainText("Guardado en Documentos");
  expect(history.size).toBe(4);
  await page.goto("/admin/projects/8", { waitUntil: "domcontentloaded" });
  await expect(page.getByText("Contabilidad importada", { exact: true })).toBeVisible();
  await expect(page.getByText("1 apunte guardado · 1 por revisar")).toBeVisible();
  await expect(page.getByText("Cobro histórico", { exact: true })).toBeVisible();
  await expect(page.getByLabel("Fecha de inicio", { exact: true })).toBeHidden();
  await page.getByText("Planificación de inicio", { exact: true }).click();
  await expect(page.getByLabel("Fecha de inicio", { exact: true })).toBeVisible();
  const start = await page.getByLabel("Fecha de inicio", { exact: true }).boundingBox();
  const end = await page.getByLabel("Entrega prevista", { exact: true }).boundingBox();
  expect(end?.y).toBeGreaterThan(start!.y + start!.height);
  expect(await page.locator("body").evaluate(body => body.scrollWidth)).toBeLessThanOrEqual(390);
  await page.getByRole("button", { name: "Revisar apuntes guardados" }).click();
  await expect(page.getByRole("dialog").getByRole("button", { name: "Revisar apunte 14" })).toBeVisible();
  const cashSearch = page.waitForRequest(request => new URL(request.url()).pathname === "/api/finance/historical-import/cash-matches" &&
    new URL(request.url()).searchParams.get("originId") === "sample:movimientos:14");
  await page.getByRole("button", { name: "Revisar apunte 14" }).click();
  await cashSearch;
  await page.getByRole("button", { name: "Preparar cobro" }).click();
  await expect(page.getByText("Esta obra aún no tiene un cliente financiero.")).toBeVisible();
  await page.getByRole("button", { name: "Añadir cliente sin cuenta" }).click();
  await expect(page.getByLabel("Nombre del cliente")).toHaveValue("Cliente de otra obra");
  await page.getByRole("button", { name: "Guardar cliente" }).click();
  await expect(page.getByLabel("Contraparte del movimiento")).toHaveValue("party-historical");
  await page.getByLabel("Fecha real del movimiento").fill("2026-12-01");
  await page.getByLabel("Medio de pago").selectOption("transfer");
  await page.getByLabel("Detalle del soporte cotejado").fill("Extracto cotejado");
  await expect(page.getByRole("button", { name: "Registrar cobro en Caja real" })).toBeDisabled();
  await page.getByRole("checkbox", { name: "He comprobado el cobro o pago y su soporte." }).check();
  await page.getByRole("button", { name: "Registrar cobro en Caja real" }).click();
  await expect(page.getByText("9,30 € registrados en Caja real.")).toBeVisible();
  await page.getByRole("button", { name: "Cerrar revisión" }).click();
  await page.getByText("Importar alcance o partidas", { exact: true }).click();
  await page.getByLabel("Hoja CSV").setInputFiles({ name: "04_Obras.csv", mimeType: "text/csv", buffer: scopeCsv });
  await page.getByRole("button", { name: "Guardar datos históricos" }).click();
  await expect(page.getByText("Reforma de cocina", { exact: true })).toBeVisible();
  await page.goto("/admin/finance?project=8&tab=summary", { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("heading", { name: "Registros de Hogaria" })).toBeVisible();
  await expect(page.getByText("Ingresos del CSV", { exact: true })).toBeVisible();
  await expect(page.getByText("Revisión manual necesaria", { exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Revisar apuntes guardados" }).click();
  await page.getByLabel("Estado de los apuntes").selectOption("linked");
  await expect(page.getByRole("dialog").getByRole("button", { name: "Revisar apunte 14" })).toBeVisible();
  expect(writes).toEqual(["/api/finance/historical-import/project", ...Array(3).fill("/api/finance/historical-import"),
    ...Array(4).fill("/api/finance/historical-import/review"),
    "/api/finance/historical-import/review", "/api/finance/historical-import/client", "/api/finance/historical-import/review", "/api/finance/historical-import/project/sheet"]);
});
