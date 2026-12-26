import { test, expect } from "@playwright/test";

const project = (id: number, name: string) => ({
  id, revision: 1, estimateId: 100 + id, clienteId: 2, nombre: name, descripcion: "Reforma",
  direccion: `Calle ${id}`, tipo: "Reforma integral", estado: "planificacion", progreso: 0,
  presupuesto: 1_000, fechaInicio: "2026-12-01", fechaFinPrevista: "2026-12-31",
  profesionalesAsignados: [], hitos: [], archivedAt: null, archiveReason: null,
});

const selected = project(7, "Obra seleccionada");
const other = project(8, "Otra obra");
const financePage = <T>(items: T[]) => ({ items, total: items.length, page: 1, limit: 20, pages: 1 });

test("completes the classification of an approved receipt without editing its totals", async ({ page }) => {
  await page.addInitScript(() => sessionStorage.setItem("rp_token", "test-token"));
  let saved = false;
  await page.route("**/api/**", route => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/auth/me") return route.fulfill({ json: { id: 1, nombre: "Admin", email: "admin@test.invalid", rol: "admin", activo: true } });
    if (path === "/api/projects") return route.fulfill({ json: financePage([selected]) });
    if (path === "/api/projects/7") return route.fulfill({ json: selected });
    if (path === "/api/finance/expense-categories") return route.fulfill({ json: ["tools", "materials"] });
    if (path === "/api/finance/projects/7/cost-comparison") return route.fulfill({ json: { projectId: 7, rows: [
      { category: saved ? "Herramientas" : null, budgetCents: null, committedCents: 0, actualCents: 100, deviationCents: null },
    ] } });
    if (path === "/api/finance/expense-captures") return route.fulfill({ json: financePage([{
      id: "capture-1", projectId: 7, fileId: 2, fileName: "ticket.pdf", mimeType: "application/pdf", status: "approved",
      category: null, documentKind: "expense_receipt", supplierName: "Ferretería", documentNumber: null, issuedOn: null,
      baseCents: 100, taxCents: 21, grossCents: 121, confidenceBasisPoints: null, obligationId: "doc-1",
      reviewLines: [{ description: "Broca", category: "tools", grossCents: 121, ...(saved ? { taxCents: 21 } : {}) }],
      revision: 3, classificationRevision: saved ? 1 : 0, canReclassify: true,
      createdAt: "2026-12-24T10:00:00.000Z", updatedAt: "2026-12-24T10:00:00.000Z",
    }]) });
    if (path.endsWith("/capture-1/reclassify")) {
      expect(route.request().postDataJSON()).toEqual({
        expectedRevision: 0, reason: "Revisado con el ticket", lines: [{ description: "Broca", category: "tools", grossCents: 121, taxCents: 21 }],
      });
      saved = true;
      return route.fulfill({ status: 204 });
    }
    if (path.endsWith("/capture-1/classification-history")) return route.fulfill({ json: {
      items: [{ revision: 1, reason: "Revisado con el ticket", actorId: 1, actorName: "Admin", changedAt: "2026-12-26T10:00:00Z",
        lines: [{ description: "Broca", category: "tools", grossCents: 121, taxCents: 21 }] }],
      nextBefore: null, originalLines: [{ description: "Broca", category: "tools", grossCents: 121 }],
    } });
    return route.fulfill({ json: path.endsWith("unread-count") ? { count: 0 } : financePage([]) });
  });
  await page.goto("/#/admin/finance?project=7&tab=cost-plan");
  await page.getByRole("button", { name: "Completar desglose" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByLabel("Base (€)", { exact: true })).toHaveAttribute("readonly", "");
  await dialog.getByLabel("IVA del concepto (€)").fill("0,21");
  await dialog.getByLabel("Motivo de la corrección").fill("Revisado con el ticket");
  await dialog.getByRole("button", { name: "Guardar desglose" }).click();
  await expect(page.getByRole("button", { name: "Corregir desglose" })).toBeVisible();
  await expect(page.getByRole("rowheader", { name: "Herramientas" })).toBeVisible();
  await page.getByRole("button", { name: "Ver historial" }).click();
  const history = page.getByRole("dialog", { name: "Historial de clasificación" });
  await expect(history.getByText("Revisión 1")).toBeVisible();
  await expect(history.getByText("Revisado con el ticket")).toBeVisible();
  await expect(history.getByText(/^Admin ·/)).toBeVisible();
  await history.getByText("Conceptos de esta revisión").click();
  await expect(history.getByText(/Base 1,00.*IVA 0,21/)).toBeVisible();
  await history.getByText("Desglose original confirmado").click();
  await expect(history.getByText(/IVA por concepto sin desglose/)).toBeVisible();
});

test("records and removes a cash forecast due date after resolving a concurrent edit", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => sessionStorage.setItem("rp_token", "test-token"));
  let dueOn: string | null = null;
  let dueDateRevision = 0;
  let concurrentEdit = true;
  await page.route("**/api/**", route => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    if (path === "/api/auth/me") return route.fulfill({ json: { id: 1, nombre: "Admin", email: "admin@test.invalid", rol: "admin", activo: true } });
    if (path === "/api/projects") return route.fulfill({ json: financePage([selected]) });
    if (path === "/api/projects/7") return route.fulfill({ json: selected });
    if (path === "/api/finance/projects/7/summary") return route.fulfill({ json: {
      contractedRevenueCents: 100000, receivableCents: 12100, customerCreditCents: 0, costBudgetCents: null, committedCostCents: 0,
      incurredCostCents: 0, payableCents: 0, supplierPrepaymentCents: 0, projectedMarginCents: null, currentCashPositionCents: 0,
    } });
    if (path === "/api/finance/obligations") {
      expect(url.searchParams.get("pendingOnly")).toBe("true");
      const byId = url.searchParams.get("obligationId");
      if (byId !== null) expect(byId).toBe("doc-1");
      expect(url.searchParams.get("projectId")).toBe("7");
      return route.fulfill({ json: financePage(byId !== null || url.searchParams.get("direction") === "receivable" ? [{
        id: "doc-1", projectId: 7, partyId: "party-1", partyName: "Cliente", direction: "receivable",
        sourceType: "estimate", sourceId: "FAC-1", baseCents: 10000, taxCents: 2100,
        grossCents: 12100, allocatedCents: 0, status: "posted", revision: 1,
        createdAt: "2026-12-20T09:00:00.000Z", dueOn, dueDateRevision,
      }] : []) });
    }
    if (path === "/api/finance/obligations/doc-1/due-date") {
      const body = route.request().postDataJSON();
      expect(body).toMatchObject({ projectId: 7, expectedRevision: dueDateRevision });
      if (concurrentEdit) {
        concurrentEdit = false;
        dueOn = "2025-01-10";
        dueDateRevision++;
        return route.fulfill({ status: 409, json: { code: "CONFLICT", message: "El vencimiento ha cambiado." } });
      }
      dueOn = body.dueOn;
      dueDateRevision++;
      return route.fulfill({ status: 204 });
    }
    return route.fulfill({ json: { count: 0 } });
  });
  await page.goto("/#/admin/finance?project=7&tab=forecast");
  await expect(page.getByText("Sin vencimiento", { exact: true })).toBeVisible();
  const edit = page.getByRole("button", { name: "Editar vencimiento de FAC-1" });
  await edit.click();
  const field = page.getByLabel("Fecha de vencimiento");
  await expect(field).toHaveValue("");
  await field.fill("2025-01-15");
  const save = page.getByRole("button", { name: "Guardar vencimiento" });
  await save.click();
  await expect(page.getByText("El vencimiento ha cambiado.", { exact: true })).toBeVisible();
  await expect(save).toBeDisabled();
  await page.getByRole("button", { name: "Consultar fecha vigente" }).click();
  await expect(page.getByText(/Fecha vigente: 10\/01\/2025/)).toBeVisible();
  await expect(field).toHaveValue("2025-01-15");
  await save.click();
  await expect(page.getByText("Vencido", { exact: true })).toBeVisible();
  await edit.click();
  await expect(field).toHaveValue("2025-01-15");
  await page.getByRole("button", { name: "Quitar fecha" }).click();
  await page.getByRole("button", { name: "Guardar vencimiento" }).click();
  await expect(page.getByText("Sin vencimiento", { exact: true })).toBeVisible();
  expect(dueDateRevision).toBe(3);
});

test("reuses expense categories in the cost plan form after retry", async ({ page }) => {
  await page.addInitScript(() => sessionStorage.setItem("rp_token", "test-token"));
  let requests = 0;
  await page.route("**/api/**", route => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/auth/me") return route.fulfill({ json: { id: 1, nombre: "Admin", email: "admin@test.invalid", rol: "admin", activo: true } });
    if (path === "/api/projects") return route.fulfill({ json: financePage([selected]) });
    if (path === "/api/projects/7") return route.fulfill({ json: selected });
    if (path === "/api/finance/projects/7/cost-comparison") return route.fulfill({ json: { projectId: 7, rows: [] } });
    if (path === "/api/finance/expense-categories") {
      if (++requests === 1) return route.fulfill({ status: 500, json: { message: "Error temporal" } });
      return route.fulfill({ json: ["materials", "Gestión de residuos"] });
    }
    return route.fulfill({ json: path.endsWith("unread-count") ? { count: 0 } : financePage([]) });
  });
  await page.goto("/#/admin/finance?project=7&tab=cost-plan");
  await page.getByRole("button", { name: "Añadir al presupuesto" }).click();
  const modal = page.getByRole("dialog");
  await modal.getByRole("button", { name: "Reintentar" }).click();
  await expect(modal.locator("datalist option[value='Gestión de residuos']")).toHaveCount(1);
  await expect(modal.locator("datalist option[value='Materiales']")).toHaveCount(1);
  await modal.getByLabel("Categoría").fill("gestión  de RESIDUOS");
  await modal.getByLabel("Precio unitario sin IVA (€)").fill("25");
  await modal.getByLabel("Descripción").fill("Retirada de escombros");
  await modal.getByRole("button", { name: "Revisar previsión" }).click();
  await expect(modal.getByText("Gestión de residuos", { exact: true })).toBeVisible();
});

test("retries the cost comparison and keeps the table within a mobile viewport", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => sessionStorage.setItem("rp_token", "test-token"));
  let requests = 0;
  await page.route("**/api/**", route => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/auth/me") return route.fulfill({ json: { id: 1, nombre: "Admin", email: "admin@test.invalid", rol: "admin", activo: true } });
    if (path === "/api/projects") return route.fulfill({ json: financePage([selected]) });
    if (path === "/api/projects/7") return route.fulfill({ json: selected });
    if (path === "/api/finance/projects/7/cost-comparison") {
      if (++requests === 1) return route.fulfill({ status: 500, json: { message: "Error temporal" } });
      const actualCents = requests === 2 ? 1234 : 927;
      return route.fulfill({ json: { projectId: 7, rows: [
        { category: "Materiales", budgetCents: 1000, committedCents: 900, actualCents, deviationCents: actualCents - 1000 },
        { category: null, budgetCents: null, committedCents: 0, actualCents: 100, deviationCents: null },
        { category: "Pintura", budgetCents: null, committedCents: 0, actualCents: 150, deviationCents: null },
      ] } });
    }
    return route.fulfill({ json: path.endsWith("unread-count") ? { count: 0 } : financePage([]) });
  });
  await page.goto("/#/admin/finance?project=7&tab=cost-plan");
  const comparison = page.getByRole("region", { name: "Comparativa de costes por categoría" });
  await comparison.getByRole("button", { name: "Reintentar" }).click();
  await expect(comparison.getByRole("rowheader", { name: "Materiales" })).toBeVisible();
  await expect(comparison.getByRole("rowheader", { name: "Sin categoría asignable" })).toBeVisible();
  await expect(comparison.getByRole("status")).toHaveText("1 categoría supera su presupuesto aprobado.");
  await expect(comparison.getByText("Sobre el presupuesto", { exact: true })).toBeVisible();
  await expect(comparison.getByText("Gasto sin partida aprobada", { exact: true })).toBeVisible();
  await expect(comparison.getByText("Revisar clasificación", { exact: true })).toBeVisible();
  const tableRegion = comparison.getByRole("region", { name: "Importes por categoría" });
  expect(await tableRegion.evaluate(element => element.scrollWidth > element.clientWidth)).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  await page.getByRole("button", { name: /Actualizar$/ }).first().click();
  await expect(comparison.getByText(/^9,27/)).toBeVisible();
  await expect(comparison.getByText("Sobre el presupuesto", { exact: true })).toHaveCount(0);
});

test("reads a synthetic receipt locally with OpenAI disabled", async ({ page }) => {
  test.setTimeout(85_000);
  const image = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 900;
    canvas.height = 580;
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = "white";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = "black";
    ctx.font = "36px sans-serif";
    ["FACTURA FICTICIA", "Proveedor: Ferreteria", "Broca 12,10", "Base imponible: 10,00", "IVA 2,10", "TOTAL 12,10"].forEach((line, index) => ctx.fillText(line, 40, 75 + index * 75));
    return canvas.toDataURL("image/png").split(",")[1]!;
  });
  const payload = Buffer.from(image, "base64");
  const externalRequests: string[] = [];
  let suggestionsRequested = 0;
  const savedReviews: unknown[] = [];
  await page.addInitScript(() => sessionStorage.setItem("rp_token", "test-token"));
  await page.route("**/*", route => {
    if (new URL(route.request().url()).origin === "http://127.0.0.1:4179") return route.continue();
    externalRequests.push(route.request().url());
    return route.abort();
  });
  await page.route("**/ocr/v7/worker.min.js", async route => {
    const response = await route.fetch();
    await route.fulfill({ response, headers: { ...response.headers(),
      "content-security-policy": "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self'" } });
  });
  await page.route("**/api/**", route => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/auth/me") return route.fulfill({ json: { id: 1, nombre: "Admin", email: "admin@test.invalid", rol: "admin", activo: true } });
    if (path === "/api/projects") return route.fulfill({ json: financePage([selected]) });
    if (path === "/api/projects/7") return route.fulfill({ json: selected });
    if (path === "/api/files/2/download") return route.fulfill({ contentType: "image/png", body: payload });
    if (path === "/api/finance/expense-captures/analysis-availability") return route.fulfill({ json: { enabled: false } });
    if (path.endsWith("/suggestion")) suggestionsRequested++;
    if (path.endsWith("/expense-captures/capture-1/review")) {
      savedReviews.push(route.request().postDataJSON());
      return route.fulfill({ status: 204 });
    }
    if (path === "/api/finance/expense-captures") return route.fulfill({ json: financePage([{
      id: "capture-1", projectId: 7, fileId: 2, fileName: "ticket.png", mimeType: "image/png", status: "pending_analysis",
      category: null, documentKind: null, supplierName: null, documentNumber: null, issuedOn: null, baseCents: null, taxCents: null,
      grossCents: null, confidenceBasisPoints: null, obligationId: null, reviewLines: [], revision: 1,
      createdAt: "2026-12-24T10:00:00.000Z", updatedAt: "2026-12-24T10:00:00.000Z",
    }]) });
    return route.fulfill({ json: path.endsWith("unread-count") ? { count: 0 } : financePage([]) });
  });

  await page.goto("/#/admin/finance?project=7&tab=cost-plan");
  await page.getByRole("button", { name: "Ver justificante" }).click();
  await expect(page.getByRole("button", { name: "Leer con OpenAI" })).toHaveCount(0);
  await page.getByRole("button", { name: "Leer en este dispositivo" }).click();
  await expect(page.getByLabel("Base (€)", { exact: true })).toHaveValue("10.00", { timeout: 65_000 });
  await expect(page.getByLabel("IVA (€)", { exact: true })).toHaveValue("2.10");
  await expect(page.getByLabel("Importe con IVA (€)", { exact: true })).toHaveValue("12.10");
  await expect(page.getByRole("combobox", { name: "Categoría", exact: true })).toHaveValue("tools");
  await page.getByText("Ver texto reconocido", { exact: true }).click();
  await expect(page.getByRole("textbox", { name: "Texto reconocido del justificante" })).toHaveValue(/Broca/i);
  await page.getByRole("checkbox", { name: "Desglosar base e IVA por concepto" }).check();
  const lineTax = page.getByLabel("IVA del concepto (€)", { exact: true });
  await expect(lineTax).toHaveValue("");
  await lineTax.fill("0");
  await page.getByRole("button", { name: "Guardar desglose" }).click();
  await expect(page.getByText("El IVA de los conceptos debe sumar el IVA del documento")).toBeVisible();
  expect(savedReviews).toHaveLength(0);
  await lineTax.fill("2,10");
  await expect(page.getByText(/^Base sin IVA 10,00/)).toBeVisible();
  await page.getByRole("button", { name: "Guardar desglose" }).click();
  await expect.poll(() => savedReviews).toMatchObject([{ lines: [{ grossCents: 1210, taxCents: 210 }] }]);
  expect(suggestionsRequested).toBe(0);
  expect(externalRequests.filter(url => !url.includes("fonts.googleapis.com") && !url.includes("fonts.gstatic.com"))).toEqual([]);
});

for (const width of [390, 1440]) test(`keeps the selected project and handles concurrent 422 and 409 allocation errors at ${width}`, async ({ page }) => {
  await page.setViewportSize({ width, height: 844 });
  await page.addInitScript(() => sessionStorage.setItem("rp_token", "test-token"));
  const projectQueries: string[] = [];
  let allocationAttempts = 0;
  let allocationKey: string | null = null;

  await page.route("**/api/**", async route => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    if (path === "/api/auth/me") return route.fulfill({ json: { id: 1, nombre: "Admin", email: "admin@test.invalid", rol: "admin", activo: true } });
    if (path === "/api/notifications/unread-count") return route.fulfill({ json: { count: 0 } });
    if (path === "/api/projects") {
      projectQueries.push(url.search);
      return route.fulfill({ json: financePage(url.searchParams.get("search") ? [other] : [selected, other]) });
    }
    if (path === "/api/projects/7") return route.fulfill({ json: selected });
    if (path === "/api/projects/8") return route.fulfill({ json: other });
    if (path === "/api/finance/projects/7/summary") return route.fulfill({ json: {
      contractedRevenueCents: 100_000, receivableCents: 121_000, customerCreditCents: 0,
      costBudgetCents: null, committedCostCents: 0, incurredCostCents: 0, payableCents: 0,
      supplierPrepaymentCents: 0, projectedMarginCents: null, currentCashPositionCents: 0,
    } });
    if (path === "/api/finance/projects/7/contract-coverage") return route.fulfill({ json: {
      projectId: 7, projectRevision: 1, status: "complete", missingCount: 0, registeredCount: 1,
      blockingReason: null, documents: [],
    } });
    if (path === "/api/finance/movements") return route.fulfill({ json: financePage([{
      id: "00000000-0000-4000-8000-000000000021", partyId: "00000000-0000-4000-8000-000000000001",
      partyName: "Cliente", direction: "inflow", occurredOn: "2026-12-20", amountCents: 10_000,
      allocatedCents: 0, method: "transfer", reference: "COBRO-1", status: "confirmed", revision: 1,
      createdAt: "2026-12-20T10:00:00.000Z",
    }, {
      id: "00000000-0000-4000-8000-000000000022", partyId: "00000000-0000-4000-8000-000000000001",
      partyName: "Cliente", direction: "inflow", occurredOn: "2026-12-13", amountCents: 420_000,
      allocatedCents: 420_000, method: "transfer", reference: null, status: "confirmed", revision: 1,
      createdAt: "2026-12-13T10:00:00.000Z",
    }]) });
    if (path === "/api/finance/obligations") {
      if (url.searchParams.has("obligationId")) {
        expect(url.searchParams.get("projectId")).toBe("8");
        expect(url.searchParams.get("obligationId")).toBe("00000000-0000-4000-8000-000000000019");
        return route.fulfill({ json: financePage([{
          id: "00000000-0000-4000-8000-000000000019", projectId: 8, partyId: "party-1", partyName: "Cliente", direction: "receivable",
          sourceType: "estimate", sourceId: "FAC-OTRA", baseCents: 400_000, taxCents: 20_000,
          grossCents: 420_000, allocatedCents: 420_000, status: "posted", revision: 1, createdAt: "2026-12-13T09:00:00Z",
        }]) });
      }
      expect(url.searchParams.get("partyId")).toBe("00000000-0000-4000-8000-000000000001");
      expect(url.searchParams.get("direction")).toBe("receivable");
      expect(url.searchParams.get("status")).toBe("posted");
      expect(url.searchParams.get("page")).toBe("1");
      expect(url.searchParams.get("limit")).toBe("20");
      return route.fulfill({ json: financePage([{
      id: "00000000-0000-4000-8000-000000000020", projectId: 7,
      partyId: "00000000-0000-4000-8000-000000000001", partyName: "Cliente", direction: "receivable",
      sourceType: "estimate", sourceId: "FAC-1", baseCents: 10_000, taxCents: 2_100,
      grossCents: 12_100, allocatedCents: 0, status: "posted", revision: 1,
      createdAt: "2026-12-20T09:00:00.000Z",
      }, {
      id: "00000000-0000-4000-8000-000000000019", projectId: 8,
      partyId: "00000000-0000-4000-8000-000000000001", partyName: "Cliente", direction: "receivable",
      sourceType: "estimate", sourceId: "FAC-OTRA", baseCents: 8_000, taxCents: 1_680,
      grossCents: 9_680, allocatedCents: 0, status: "posted", revision: 1,
      createdAt: "2026-12-19T09:00:00.000Z",
      }]) });
    }
    if (path === "/api/finance/allocations" && request.method() === "GET") {
      expect(url.searchParams.get("movementId")).toBe("00000000-0000-4000-8000-000000000022");
      return route.fulfill({ json: financePage([{
        id: "allocation-1", cashMovementId: "00000000-0000-4000-8000-000000000022", obligationId: "00000000-0000-4000-8000-000000000019",
        amountCents: 420_000, reversalOf: null, reason: null, createdAt: "2026-12-13T09:00:00Z",
        projectId: 8, projectName: "Otra obra", obligationSourceId: "FAC-OTRA", reversed: false, reversalReason: null,
      }]) });
    }
    if (path === "/api/finance/allocations" && request.method() === "POST") {
      expect(request.headers().authorization).toBe("Bearer test-token");
      const body = request.postDataJSON() as Record<string, unknown>;
      expect(body.movementId).toBe("00000000-0000-4000-8000-000000000021");
      expect(body.obligationId).toBe("00000000-0000-4000-8000-000000000020");
      expect(body.amountCents).toBe(allocationAttempts === 0 ? 10_000 : 9_000);
      expect(body.idempotencyKey).toEqual(expect.any(String));
      if (allocationKey === null) allocationKey = String(body.idempotencyKey);
      else expect(body.idempotencyKey).toBe(allocationKey);
      allocationAttempts += 1;
      return allocationAttempts === 1
        ? route.fulfill({ status: 422, json: { code: "VALIDATION_ERROR", message: "El importe supera el saldo disponible del cobro o pago", field: "amountCents" } })
        : route.fulfill({ status: 409, json: { code: "CONFLICT", message: "La conciliación ha cambiado. Actualiza los datos antes de continuar." } });
    }
    return route.fulfill({ status: 404, json: { code: "NOT_FOUND", message: `Mock no definido: ${path}` } });
  });

  await page.goto("/#/admin/finance");
  await expect(page.getByRole("heading", { name: "Control económico" })).toBeVisible();
  const projectSelect = page.getByLabel("Obra seleccionada");
  await expect(projectSelect).toHaveValue("");
  await expect(page.getByRole("button", { name: "Nuevo documento de obra" })).toBeDisabled();
  await projectSelect.selectOption("7");
  await expect(page).toHaveURL(/admin\/finance\?project=7/);
  await expect(page.getByRole("button", { name: "Nuevo documento de obra" })).toBeEnabled();
  await page.getByLabel("Buscar obra").fill("otra");
  await expect.poll(() => projectQueries.some(query => query.includes("search=otra"))).toBe(true);
  await expect(projectSelect).toHaveValue("7");
  await expect(page.locator(".finance-project-picker__selection strong", { hasText: "Obra seleccionada" })).toBeVisible();

  await page.getByRole("button", { name: "Caja real", exact: true }).click();
  await expect(page).toHaveURL(/project=7&tab=movements/);
  await expect(page.getByText("Vista general de la empresa", { exact: true })).toBeVisible();
  await expect(projectSelect).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Nuevo documento de obra" })).toHaveCount(0);
  const settled = page.getByRole("row").filter({ hasText: "Conciliación completa" });
  await expect(settled).toContainText("4.200,00");
  await expect(settled.getByRole("button", { name: "Histórico" })).toBeVisible();
  await page.getByRole("button", { name: "Resumen", exact: true }).click();
  await expect(projectSelect).toHaveValue("7");
  await page.getByRole("button", { name: "Caja real", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Caja real de la empresa" })).toBeVisible();
  await page.getByRole("button", { name: "Conciliar", exact: true }).click();
  const documentSelect = page.getByLabel("Documento pendiente");
  await expect(documentSelect.locator("option")).toContainText(["Selecciona un documento", "FAC-1 · Obra seleccionada", "FAC-OTRA · Otra obra"]);
  await documentSelect.selectOption("00000000-0000-4000-8000-000000000020");
  const amount = page.getByLabel("Importe a conciliar (€)");
  await amount.fill("100,00");
  await page.getByRole("button", { name: "Cancelar", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Descartar cambios" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("heading", { name: "Descartar cambios" })).not.toBeVisible();
  await expect(amount).toHaveValue("100,00");
  await page.getByRole("button", { name: "Cancelar", exact: true }).click();
  await page.getByRole("button", { name: "Seguir editando" }).click();
  await expect(amount).toHaveValue("100,00");
  await page.getByRole("button", { name: "Cancelar", exact: true }).click();
  await page.getByRole("button", { name: "Descartar cambios" }).click();
  await expect(page.getByRole("heading", { name: "Conciliar movimiento" })).not.toBeVisible();

  await page.getByRole("button", { name: "Conciliar", exact: true }).click();
  await page.getByLabel("Documento pendiente").selectOption("00000000-0000-4000-8000-000000000020");
  const retriedAmount = page.getByLabel("Importe a conciliar (€)");
  await retriedAmount.fill("100,00");
  await page.getByRole("button", { name: "Revisar conciliación" }).click();
  await page.getByRole("button", { name: "Confirmar conciliación" }).click();
  await expect(retriedAmount).toBeVisible();
  await expect(retriedAmount).toBeFocused();
  await expect(retriedAmount).toHaveAttribute("aria-invalid", "true");
  const describedBy = await retriedAmount.getAttribute("aria-describedby");
  expect(describedBy).toBeTruthy();
  await expect(page.locator(`[id="${describedBy}"]`)).toContainText("El importe supera el saldo disponible del cobro o pago");
  await expect(page.getByText("El importe supera el saldo disponible del cobro o pago")).toBeVisible();
  await retriedAmount.fill("90,00");
  await page.getByRole("button", { name: "Revisar conciliación" }).click();
  await page.getByRole("button", { name: "Confirmar conciliación" }).click();
  await expect(page.getByText("La conciliación ha cambiado. Actualiza los datos antes de continuar.")).toBeVisible();
  expect(allocationAttempts).toBe(2);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
  await page.goto("/#/admin/finance?project=7&tab=movements");
  await settled.getByRole("button", { name: "Histórico" }).click();
  const history = page.getByRole("dialog", { name: "Histórico de conciliaciones" });
  await expect(history.getByText(/^Otra obra ·/)).toBeVisible();
  await history.getByRole("button", { name: "Ver documento FAC-OTRA" }).click();
  await expect(page).toHaveURL(/project=8&tab=obligations&document=/);
  await expect(page.getByRole("row").filter({ hasText: "FAC-OTRA" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Ver todos los documentos" })).toBeVisible();
});
