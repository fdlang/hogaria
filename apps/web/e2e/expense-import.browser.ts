import { expect, test } from "@playwright/test";
import { strToU8, zipSync } from "fflate";
import type { HistoricalImportReview } from "@reformapro/domain";

const main = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const rel = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const row = (index: number, values: Record<string, string | number>) =>
  `<row r="${index}">${Object.entries(values).map(([column, value]) => typeof value === "number"
    ? `<c r="${column}${index}"><v>${value}</v></c>`
    : `<c r="${column}${index}" t="inlineStr"><is><t>${value}</t></is></c>`).join("")}</row>`;
const sheet = [
  row(4, { A: "Ref. origen", B: "Fecha", D: "Obra", E: "Categoría", F: "Proveedor / cliente", G: "Concepto", H: "Ingreso (€)", I: "Gasto (€)", J: "IVA soportado (€)" }),
  row(5, { A: "AJ", B: 46357, D: "Alcorcón", E: "Material", F: "Proveedor", G: "Justificante", I: 35.25, J: 6.12,
    M: "Cotejar con el ticket", N: "Baño", O: "MT", P: 29.13, Q: "Emisor de prueba" }),
  row(6, { A: "AJ", D: "Otra obra", E: "Material", F: "Proveedor", G: "Devolución", I: -9.30 }),
  row(7, { B: 46357, D: "Alcorcón", F: "Ayudante", G: "Trabajo por revisar", I: 12.1 }),
  row(8, { B: 46357, D: "Alcorcón", F: "Ayudante", G: "Compra menor", I: 24.2, J: 4.2 }),
  row(9, { B: 46357, D: "Alcorcón", F: "Ayudante", G: "Compra adicional", I: 36.3, J: 6.3 }),
];
const fixture = Buffer.from(zipSync({
  "xl/workbook.xml": strToU8(`<workbook xmlns="${main}" xmlns:r="${rel}"><sheets><sheet name="Movimientos" r:id="rId3"/><sheet name="Compras detalle" r:id="rId4"/></sheets></workbook>`),
  "xl/_rels/workbook.xml.rels": strToU8('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId3" Target="worksheets/sheet3.xml"/><Relationship Id="rId4" Target="worksheets/sheet4.xml"/></Relationships>'),
  "xl/worksheets/sheet3.xml": strToU8(`<worksheet xmlns="${main}"><sheetData>${sheet.join("")}</sheetData></worksheet>`),
  "xl/worksheets/sheet4.xml": strToU8(`<worksheet xmlns="${main}"><sheetData>${row(3, { A: "Proveedor", I: "Concepto / modelo", Q: "Total (€)" })}${row(4, { A: "Proveedor", B: 46357, C: "Alcorcón", D: "Baño", I: "Pieza de prueba", O: 29.13, P: 6.12, Q: 35.25 })}</sheetData></worksheet>`),
}));

test("previews accounting workbooks locally and filters by project and review issues", async ({ page }) => {
  const writes: string[] = [];
  const history = new Map<string, HistoricalImportReview>();
  await page.addInitScript(() => sessionStorage.setItem("rp_token", "test-token"));
  await page.route("**/api/**", route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (request.method() !== "GET") writes.push(path);
    if (path === "/api/auth/me") return route.fulfill({ json: { id: 1, nombre: "Admin", email: "admin@test.invalid", rol: "admin", activo: true } });
    if (path === "/api/finance/historical-import") {
      if (request.method() === "GET") return route.fulfill({ json: [...history.values()] });
      const { projectId, rows } = request.postDataJSON();
      const saved = rows.map((row: HistoricalImportReview) => {
        const entry = history.get(row.originId) ?? { ...row, projectId, status: "pending" as const, obligationId: null };
        history.set(row.originId, entry);
        return entry;
      });
      return route.fulfill({ json: saved });
    }
    if (path === "/api/finance/historical-import/review") {
      const { originId, reference, category } = request.postDataJSON();
      expect(reference).toBe("R-12-ORIGINAL");
      expect(category).toBe("Material");
      const entry = { ...history.get(originId)!, status: "created" as const, obligationId: "draft-csv" };
      history.set(originId, entry);
      return route.fulfill({ json: entry });
    }
    if (path === "/api/finance/parties") return route.fulfill({ json: { items: [
      { id: "party-1", kind: "professional", name: "Ayudante", userId: null, archivedAt: null, revision: 1 },
      { id: "party-2", kind: "supplier", name: "Proveedor", userId: null, archivedAt: null, revision: 1 },
    ], total: 2, page: 1, limit: 50, pages: 1 } });
    if (path === "/api/finance/obligations" && request.method() === "POST") {
      const body = request.postDataJSON();
      const expected = {
        "PARTE-7": { sourceType: "work_entry", baseCents: 1210, taxCents: 0 },
        "TICKET-8": { sourceType: "expense_receipt", baseCents: 2000, taxCents: 420 },
        "TICKET-9": { sourceType: "expense_receipt", baseCents: 3000, taxCents: 630 },
      }[String(body.sourceId)];
      expect(expected).toBeDefined();
      expect(body).toEqual({ projectId: 7, partyId: "party-1", direction: "payable", sourceId: body.sourceId, ...expected });
      return route.fulfill({ status: 201, json: { id: "draft-1", status: "draft", revision: 1 } });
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
      expect(new URL(request.url()).searchParams.get("projectId")).toBe("7");
      return route.fulfill({ json: { items: [{
        id: "capture-1", projectId: 7, fileId: 2, fileName: "ticket.jpg", mimeType: "image/jpeg", status: "approved",
        category: null, documentKind: "expense_receipt", supplierName: "Proveedor", documentNumber: null, issuedOn: "2026-12-01",
        baseCents: 2913, taxCents: 612, grossCents: 3525, confidenceBasisPoints: null, obligationId: null,
        reviewLines: [], revision: 1, createdAt: "2026-12-02", updatedAt: "2026-12-02",
      }], total: 1, page: 1, limit: 20, pages: 1 } });
    }
    return route.fulfill({ json: { items: [], total: 0, page: 1, limit: 20, pages: 0, count: 0 } });
  });
  await page.goto("/admin/finance?tab=movements");
  await page.getByRole("button", { name: "Revisar contabilidad histórica" }).click();
  const modal = page.getByRole("dialog");
  const input = modal.getByLabel("Archivo de contabilidad");
  await input.setInputFiles({ name: "contabilidad.xlsx", mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", buffer: fixture });
  await expect(modal.getByText(/5 apuntes con importe/)).toBeVisible();
  await modal.getByLabel("Obra en el archivo").selectOption("Alcorcón");
  await expect(modal.getByRole("cell", { name: "2026-12-01", exact: true })).toHaveCount(4);
  await expect(modal.getByRole("cell", { name: /35,25/ })).toBeVisible();
  await modal.getByLabel("Contrato en el archivo").selectOption("Baño");
  await modal.getByText("Detalle de la fila 5").click();
  await expect(modal.getByText("Emisor de prueba")).toBeVisible();
  await expect(modal.getByText(/29,13/)).toBeVisible();
  await modal.getByLabel("Obra de Hogaria para cotejar justificantes").selectOption("7");
  await expect(modal.getByText(/1 apuntes con posibles coincidencias/)).toBeVisible();
  await expect(modal.getByText(/ticket.jpg.*Confirmado/)).toBeVisible();
  await modal.getByRole("button", { name: "Compras detalle" }).click();
  await expect(modal.getByRole("cell", { name: /Pieza de prueba/ })).toBeVisible();
  await expect(modal.getByRole("cell", { name: "Movimientos · fila 5 · Posible justificante en Hogaria", exact: true })).toBeVisible();
  await modal.getByRole("button", { name: "Movimientos", exact: true }).click();
  await modal.getByLabel("Contrato en el archivo").selectOption("");
  await expect(modal.getByRole("button", { name: "Preparar borrador fila 5" })).toHaveCount(0);
  await modal.getByRole("button", { name: "Preparar borrador fila 7" }).click();
  await modal.getByLabel("Contraparte del gasto", { exact: true }).selectOption("party-1");
  await modal.getByLabel("Tipo de documento del gasto").selectOption("work_entry");
  await modal.getByLabel("Referencia del justificante original").fill("PARTE-7");
  await expect(modal.getByRole("button", { name: "Guardar borrador de gasto" })).toBeDisabled();
  await modal.getByRole("checkbox", { name: /He cotejado/ }).check();
  await expect(modal.getByRole("button", { name: "Guardar borrador de gasto" })).toBeDisabled();
  await modal.getByLabel("Cuota de IVA del documento (€)").fill("0");
  await modal.getByRole("checkbox", { name: /He cotejado/ }).check();
  await modal.getByRole("button", { name: "Guardar borrador de gasto" }).click();
  await expect(modal.getByText("Borrador disponible en Documentos")).toBeVisible();
  await modal.getByRole("button", { name: "Revisar lote de la obra" }).click();
  await expect(modal.getByText(/Posible|Revisar la coincidencia/).first()).toBeVisible();
  await modal.getByLabel("Documento existente para la fila 5").selectOption("posted-5");
  await expect(modal.getByLabel("Documento existente para la fila 5")).toHaveValue("posted-5");
  await expect(modal.getByRole("button", { name: "Descargar revisión del lote" })).toBeEnabled();
  for (const number of [8, 9]) {
    await modal.getByLabel(`Referencia original de fila ${number}`).fill(`TICKET-${number}`);
    await modal.getByRole("checkbox", { name: `He cotejado el soporte de la fila ${number}` }).check();
  }
  await modal.getByRole("button", { name: "Guardar 2 borradores" }).click();
  await expect(modal.getByText("Guardado en Documentos", { exact: true })).toHaveCount(2);
  await modal.getByRole("button", { name: "Volver", exact: true }).click();
  await modal.getByLabel("Obra en el archivo").selectOption("");
  await modal.getByRole("checkbox", { name: /avisos de revisión/ }).check();
  await expect(modal.getByText(/Fecha por confirmar.*Revisar devolución/)).toBeVisible();
  await expect(modal.getByRole("cell", { name: /Justificante/ })).toHaveCount(0);

  await input.setInputFiles({
    name: "01_movimientos.csv", mimeType: "text/csv", buffer: Buffer.from([
      "id_origen;fila;referencia;fecha;obra;categoria;contraparte;concepto;ingreso_eur;gasto_eur;iva_soportado_eur;iva_repercutido_eur;base_segun_excel_eur;observaciones;contrato;codigo;emisor;incidencias",
      "sample:movimientos:11;11;R-11;2026-12-01;Alcorcón;Material;Ayudante;Compra en CSV;;61.71;10.71;;51.00;;;;;Cotejar documento existente",
      "sample:movimientos:12;12;R-12;2026-12-01;Alcorcón;Material;Ayudante;Compra revisable;;60.50;10.50;;50.00;;;;;",
    ].join("\r\n")),
  });
  await expect(modal.getByText(/2 apuntes con importe/)).toBeVisible();
  await expect(modal.getByText("Cotejar documento existente", { exact: true })).toBeVisible();
  await modal.getByLabel("Obra en el archivo").selectOption("Alcorcón");
  await modal.getByLabel("Obra de Hogaria para cotejar justificantes").selectOption("7");
  await modal.getByRole("button", { name: "Revisar lote de la obra" }).click();
  await modal.getByRole("button", { name: "Guardar 2 apuntes para revisión" }).click();
  await modal.getByLabel("Referencia original de fila 12").fill("R-12-ORIGINAL");
  await modal.getByRole("checkbox", { name: "He cotejado el soporte de la fila 12" }).check();
  await expect(modal.getByRole("checkbox", { name: "He cotejado el soporte de la fila 11" })).toHaveCount(0);
  await modal.getByRole("button", { name: "Guardar 1 borradores" }).click();
  await expect(modal.getByText("Guardado en Documentos", { exact: true })).toBeVisible();
  await modal.getByRole("button", { name: "Volver", exact: true }).click();
  await modal.getByRole("button", { name: "Revisar lote de la obra" }).click();
  await expect(modal.getByText("Guardado en Documentos", { exact: true })).toBeVisible();
  expect(writes).toEqual([...Array(3).fill("/api/finance/obligations"), "/api/finance/historical-import", "/api/finance/historical-import/review"]);
});
