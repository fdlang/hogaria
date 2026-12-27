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

test("creates a financial party from a professional profile with a custom trade", async ({ page }) => {
  await page.addInitScript(() => sessionStorage.setItem("rp_token", "test-token"));
  const parties: { id: string; kind: string; name: string; userId: null; revision: number; archivedAt: null }[] = [];
  const profile = { id: 22, nombre: "Álvaro Ruiz", profesion: "ayudante", email: null, telefono: null, createdAt: "2026-12-24T10:00:00.000Z" };
  await page.route("**/api/**", route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === "/api/auth/me") return route.fulfill({ json: { id: 1, nombre: "Admin", email: "admin@test.invalid", rol: "admin", activo: true } });
    if (path === "/api/professional-profiles") return route.fulfill({ json: [profile, { ...profile, id: 23, nombre: "José", profesion: "fontanero" }] });
    if (path === "/api/finance/parties" && request.method() === "POST") {
      expect(request.postDataJSON()).toEqual({ kind: "professional", name: profile.nombre });
      const party = { id: "00000000-0000-4000-8000-000000000034", kind: "professional", name: profile.nombre, userId: null, revision: 1, archivedAt: null };
      parties.push(party);
      return route.fulfill({ status: 201, json: party });
    }
    return route.fulfill({ json: path.endsWith("unread-count") ? { count: 0 } : financePage(parties) });
  });
  await page.goto("/admin/finance?tab=parties");
  await page.getByRole("button", { name: "Nueva contraparte" }).click();
  const dialog = page.getByRole("dialog", { name: "Nueva contraparte" });
  await dialog.getByLabel("Tipo").selectOption("professional");
  await dialog.getByLabel("Buscar ficha profesional").fill("ayudante");
  const selector = dialog.getByLabel("Ficha profesional", { exact: true });
  await expect(selector.getByRole("option", { name: /Álvaro Ruiz · ayudante/i })).toHaveCount(1);
  await expect(selector.getByRole("option", { name: /José/ })).toHaveCount(0);
  await selector.selectOption("22");
  await dialog.getByRole("button", { name: "Crear contraparte" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("button", { name: "Editar contraparte Álvaro Ruiz" })).toBeVisible();
});

test("edits a financial party and refreshes the list on mobile", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => sessionStorage.setItem("rp_token", "test-token"));
  const id = "00000000-0000-4000-8000-000000000034";
  let party = { id, kind: "other", userId: null, name: "Nombre anterior", archivedAt: null, revision: 1 };
  await page.route("**/api/**", route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === "/api/auth/me") return route.fulfill({ json: { id: 1, nombre: "Admin", email: "admin@test.invalid", rol: "admin", activo: true } });
    if (path === "/api/finance/parties") return route.fulfill({ json: financePage([party]) });
    if (path === `/api/finance/parties/${id}` && request.method() === "PATCH") {
      expect(request.postDataJSON()).toEqual({ name: "Nombre corregido", kind: "professional", expectedRevision: 1 });
      party = { ...party, name: "Nombre corregido", kind: "professional", revision: 2 };
      return route.fulfill({ json: party });
    }
    return route.fulfill({ json: { count: 0 } });
  });
  await page.goto("/admin/finance?tab=parties");
  await page.reload();
  await page.getByRole("button", { name: "Editar contraparte Nombre anterior" }).click();
  const dialog = page.getByRole("dialog", { name: "Editar contraparte" });
  const name = dialog.getByLabel("Nombre de la contraparte");
  await expect(name).toHaveValue("Nombre anterior");
  await name.fill("Nombre corregido");
  await expect(dialog.getByRole("option", { name: /Cliente/ })).toBeDisabled();
  await dialog.getByLabel("Tipo").selectOption("professional");
  await dialog.getByRole("button", { name: "Guardar cambios" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("button", { name: "Editar contraparte Nombre corregido" })).toBeVisible();
  await expect(page.getByRole("cell", { name: "Profesional", exact: true })).toBeVisible();
});

test("checks cash against a count and reloads a changed balance before saving", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => sessionStorage.setItem("rp_token", "test-token"));
  let recordedCents = 5000;
  let saved: { id: string; bankAccountId: null; recordedCents: number; verifiedCents: number; note: string } | null = null;
  await page.route("**/api/**", route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === "/api/auth/me") return route.fulfill({ json: { id: 1, nombre: "Admin", email: "admin@test.invalid", rol: "admin", activo: true } });
    if (path === "/api/finance/cash-box") return route.fulfill({ json: { box: {
      openingOn: "2026-01-01", openingCents: 5000, receiptsCents: recordedCents - 5000, paymentsCents: 0,
      unassignedCount: 0, balanceCents: recordedCents,
    } } });
    if (path === "/api/finance/bank-accounts") return route.fulfill({ json: [] });
    if (path === "/api/finance/movements/totals") return route.fulfill({ json: { confirmedReceiptsCents: 0, confirmedPaymentsCents: 0, netCashCents: 0 } });
    if (path === "/api/finance/movements" || path === "/api/finance/treasury-transfers") return route.fulfill({ json: financePage([]) });
    if (path === "/api/finance/treasury-balance-checks" && request.method() === "POST") {
      const body = request.postDataJSON();
      expect(body).toMatchObject({ bankAccountId: null, verifiedCents: 4900, note: "Revisar ticket" });
      if (recordedCents === 5000) {
        expect(body.recordedCents).toBe(5000);
        recordedCents = 5100;
        return route.fulfill({ status: 409, json: { message: "El saldo registrado ha cambiado." } });
      }
      expect(body.recordedCents).toBe(5100);
      saved = body;
      return route.fulfill({ status: 204 });
    }
    if (path === "/api/finance/treasury-balance-checks") return route.fulfill({ json: financePage(saved ? [{
      ...saved, differenceCents: -200, checkedBy: 1, checkedAt: "2026-01-02T10:00:00Z",
    }] : []) });
    return route.fulfill({ json: { count: 0 } });
  });
  await page.goto("/#/admin/finance?tab=movements");
  await page.getByRole("button", { name: "Comprobar saldo" }).click();
  const dialog = page.getByRole("dialog", { name: "Comprobar saldo" });
  await dialog.getByLabel("Cuenta que vas a comprobar").selectOption("cash");
  await dialog.getByLabel("Efectivo contado (€)").fill("49");
  const save = dialog.getByRole("button", { name: "Guardar comprobación" });
  await expect(save).toBeDisabled();
  await dialog.getByLabel("Motivo o revisión pendiente").fill("Revisar ticket");
  await save.click();
  await expect(dialog.getByRole("alert")).toContainText("El saldo registrado ha cambiado");
  await dialog.getByRole("button", { name: "Consultar saldo actualizado" }).click();
  await expect(dialog.getByText(/^Diferencia/)).toContainText("-2,00");
  await save.click();
  await expect(page.getByRole("region", { name: "Comprobaciones de saldo" }).getByText("Revisar ticket")).toBeVisible();
});

test("records and reverses a treasury transfer while the company total stays unchanged", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => sessionStorage.setItem("rp_token", "test-token"));
  const bankId = "00000000-0000-4000-8000-000000000034";
  let transfer: { id: string; sourceBankId: string; destinationBankId: null; amountCents: number; occurredOn: string; reference: string } | null = null;
  let reversal: { reason: string; reversedAt: string; reversedBy: number } | null = null;
  await page.route("**/api/**", route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    const applied = transfer && !reversal ? transfer.amountCents : 0;
    if (path === "/api/auth/me") return route.fulfill({ json: { id: 1, nombre: "Admin", email: "admin@test.invalid", rol: "admin", activo: true } });
    if (path === "/api/finance/cash-box") return route.fulfill({ json: { box: {
      openingOn: "2026-01-01", openingCents: 1000, receiptsCents: applied, paymentsCents: 0, unassignedCount: 0, balanceCents: 1000 + applied,
    } } });
    if (path === "/api/finance/bank-accounts") return route.fulfill({ json: [{
      id: bankId, name: "Banco principal", openingOn: "2026-01-01", openingCents: 21000, receiptsCents: 0, paymentsCents: applied, balanceCents: 21000 - applied,
    }] });
    if (path === "/api/finance/movements/totals") return route.fulfill({ json: { confirmedReceiptsCents: 0, confirmedPaymentsCents: 0, netCashCents: 0 } });
    if (path === "/api/finance/movements" || path === "/api/finance/treasury-balance-checks") return route.fulfill({ json: financePage([]) });
    if (path === "/api/finance/treasury-transfers" && request.method() === "POST") {
      const body = request.postDataJSON();
      expect(body).toMatchObject({ sourceBankId: bankId, destinationBankId: null, amountCents: 5000, confirmed: true, occurredOn: "2026-01-02" });
      transfer = body;
      return route.fulfill({ status: 204 });
    }
    if (path === "/api/finance/treasury-transfers") return route.fulfill({ json: financePage(transfer ? [{ ...transfer, createdBy: 1, reversal }] : []) });
    if (transfer && path === `/api/finance/treasury-transfers/${transfer.id}/reverse`) {
      const { reason } = request.postDataJSON();
      expect(reason).toBe("Registro duplicado");
      reversal = { reason, reversedAt: "2026-01-02T10:00:00Z", reversedBy: 1 };
      return route.fulfill({ status: 204 });
    }
    return route.fulfill({ json: { count: 0 } });
  });
  await page.goto("/#/admin/finance?tab=movements");
  await page.getByRole("button", { name: "Registrar traspaso", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Registrar traspaso interno" });
  await dialog.getByLabel("Cuenta de origen").selectOption(bankId);
  await expect(dialog.getByLabel("Cuenta de destino").getByRole("option", { name: "Banco principal" })).toHaveCount(0);
  await dialog.getByLabel("Cuenta de destino").selectOption("cash");
  await dialog.getByLabel("Fecha del traspaso").fill("2026-01-02");
  await dialog.getByLabel("Importe del traspaso (€)").fill("50");
  await expect(dialog.getByRole("button", { name: "Confirmar traspaso" })).toBeDisabled();
  await dialog.getByRole("checkbox").check();
  await dialog.getByRole("button", { name: "Confirmar traspaso" }).click();
  const bank = page.getByRole("region", { name: "Cuentas bancarias" });
  const cash = page.getByRole("region", { name: "Caja de efectivo" });
  const totals = page.getByRole("region", { name: "Totales de caja" });
  await expect(bank.getByText("160,00 €", { exact: true })).toBeVisible();
  await expect(cash.getByText("60,00 €", { exact: true })).toBeVisible();
  await expect(totals.getByText("0,00 €", { exact: true })).toHaveCount(3);
  await page.getByRole("button", { name: "Revertir traspaso" }).click();
  const reverse = page.getByRole("dialog", { name: "Revertir traspaso" });
  await reverse.getByLabel("Motivo de la corrección").fill("Registro duplicado");
  await reverse.getByRole("button", { name: "Revertir registro" }).click();
  await expect(page.getByRole("region", { name: "Traspasos internos" }).getByText("Registro duplicado")).toBeVisible();
  await expect(bank.getByRole("strong")).toHaveText("210,00 €");
  await expect(cash.getByText("10,00 €", { exact: true })).toHaveCount(2);
});

test("opens a bank account from a verified balance and assigns a transfer", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => sessionStorage.setItem("rp_token", "test-token"));
  const movementId = "00000000-0000-4000-8000-000000000057";
  let account: { id: string; name: string; openingOn: string; openingCents: number } | null = null;
  let assigned = false;
  await page.route("**/api/**", route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === "/api/auth/me") return route.fulfill({ json: { id: 1, nombre: "Admin", email: "admin@test.invalid", rol: "admin", activo: true } });
    if (path === "/api/finance/cash-box") return route.fulfill({ json: { box: null } });
    if (path === "/api/finance/movements/totals") return route.fulfill({ json: { confirmedReceiptsCents: 5000, confirmedPaymentsCents: 0, netCashCents: 5000 } });
    if (path === "/api/finance/treasury-transfers" || path === "/api/finance/treasury-balance-checks") return route.fulfill({ json: financePage([]) });
    if (path === "/api/finance/bank-accounts" && request.method() === "POST") {
      const body = request.postDataJSON();
      expect(body).toMatchObject({ name: "Banco principal", openingOn: "2026-01-01", openingCents: -1230 });
      account = body;
      return route.fulfill({ status: 204 });
    }
    if (path === "/api/finance/bank-accounts") return route.fulfill({ json: account ? [{
      ...account, receiptsCents: assigned ? 5000 : 0, paymentsCents: 0, balanceCents: assigned ? 3770 : -1230,
    }] : [] });
    if (path === `/api/finance/movements/${movementId}/bank-account`) {
      expect(request.postDataJSON()).toEqual({ accountId: account?.id, expectedRevision: 0 });
      assigned = true;
      return route.fulfill({ status: 204 });
    }
    if (path === "/api/finance/movements") return route.fulfill({ json: financePage([{
      id: movementId, partyId: "party-1", partyName: "Cliente", direction: "inflow", occurredOn: "2026-01-02", amountCents: 5000,
      allocatedCents: 0, method: "transfer", reference: "TRANSFERENCIA", status: "confirmed", revision: 2,
      createdAt: "2026-01-02T10:00:00Z", bankAccountId: assigned ? account?.id : null, bankAssignmentRevision: assigned ? 1 : 0,
    }]) });
    return route.fulfill({ json: { count: 0 } });
  });
  await page.goto("/#/admin/finance?tab=movements");
  await page.getByRole("button", { name: "Añadir cuenta bancaria" }).click();
  const opening = page.getByRole("dialog", { name: "Añadir cuenta bancaria" });
  await opening.getByLabel("Nombre de la cuenta").fill("Banco principal");
  await opening.getByLabel("Fecha de apertura").fill("2026-01-01");
  await opening.getByLabel("Saldo según extracto (€)").fill("-12,30");
  await opening.getByRole("checkbox").check();
  await opening.getByRole("button", { name: "Crear cuenta" }).click();
  await page.getByRole("button", { name: "Asignar cuenta bancaria: TRANSFERENCIA" }).click();
  const assign = page.getByRole("dialog", { name: "Cuenta bancaria del movimiento" });
  await assign.getByLabel("Cuenta bancaria", { exact: true }).selectOption({ label: "Banco principal" });
  await assign.getByRole("button", { name: "Guardar asignación" }).click();
  await expect(page.getByRole("region", { name: "Cuentas bancarias" }).getByText("37,70 €", { exact: true })).toBeVisible();
});

test("opens the physical cash box and updates its balance when assigning a payment", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => sessionStorage.setItem("rp_token", "test-token"));
  const id = "00000000-0000-4000-8000-000000000057";
  let opened = false;
  let assigned = false;
  let revision = 0;
  await page.route("**/api/**", route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === "/api/auth/me") return route.fulfill({ json: { id: 1, nombre: "Admin", email: "admin@test.invalid", rol: "admin", activo: true } });
    if (path === "/api/finance/cash-box") return route.fulfill({ json: { box: opened ? {
      openingOn: "2026-01-01", openingCents: 5000, receiptsCents: 0, paymentsCents: assigned ? 1525 : 0,
      unassignedCount: assigned ? 0 : 1, balanceCents: assigned ? 3475 : 5000,
    } : null } });
    if (path === "/api/finance/cash-box/open") {
      expect(request.postDataJSON()).toEqual({ openingOn: "2026-01-01", openingCents: 5000 });
      opened = true;
      return route.fulfill({ status: 204 });
    }
    if (path === `/api/finance/movements/${id}/cash-box`) {
      const body = request.postDataJSON();
      expect(body).toEqual({ assigned: !assigned, expectedRevision: revision });
      assigned = body.assigned;
      revision++;
      return route.fulfill({ status: 204 });
    }
    if (path === "/api/finance/movements/totals") return route.fulfill({ json: { confirmedReceiptsCents: 0, confirmedPaymentsCents: 1525, netCashCents: -1525 } });
    if (path === "/api/finance/bank-accounts") return route.fulfill({ json: [] });
    if (path === "/api/finance/treasury-transfers" || path === "/api/finance/treasury-balance-checks") return route.fulfill({ json: financePage([]) });
    if (path === "/api/finance/movements") return route.fulfill({ json: financePage([{
      id, partyId: "party-1", partyName: "Proveedor", direction: "outflow", occurredOn: "2026-01-02", amountCents: 1525,
      allocatedCents: 0, method: "cash", reference: "TICKET EFECTIVO", status: "confirmed", revision: 2,
      createdAt: "2026-01-02T10:00:00Z", cashBoxRevision: revision, cashBoxAssigned: assigned,
    }]) });
    return route.fulfill({ json: { count: 0 } });
  });
  await page.goto("/#/admin/finance?tab=movements");
  await page.getByRole("button", { name: "Abrir caja de efectivo" }).click();
  const dialog = page.getByRole("dialog", { name: "Abrir caja de efectivo" });
  await dialog.getByLabel("Fecha de apertura").fill("2026-01-01");
  await dialog.getByLabel("Efectivo contado (€)").fill("50");
  await expect(dialog.getByRole("button", { name: "Confirmar apertura" })).toBeDisabled();
  await dialog.getByRole("checkbox").check();
  await dialog.getByRole("button", { name: "Confirmar apertura" }).click();
  await page.getByRole("button", { name: "Asignar a efectivo: TICKET EFECTIVO" }).click();
  const box = page.getByRole("region", { name: "Caja de efectivo" });
  await expect(box.getByText("34,75 €", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Quitar de efectivo: TICKET EFECTIVO" }).click();
  await expect(box.getByText(/1 movimiento/)).toBeVisible();
});

test("keeps global cash totals across pages and filters while recovering a failed cash list", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => sessionStorage.setItem("rp_token", "test-token"));
  let first = true;
  let lastPage = 2;
  const movement = {
    id: "00000000-0000-4000-8000-000000000022", partyId: "party-1", partyName: "Cliente",
    direction: "inflow", occurredOn: "2026-12-13", amountCents: 420000, allocatedCents: 420000,
    method: "transfer", reference: "COBRO-4200", status: "confirmed", revision: 1, createdAt: "2026-12-13T10:00:00Z",
  };
  await page.route("**/api/**", route => {
    const url = new URL(route.request().url());
    if (url.pathname === "/api/auth/me") return route.fulfill({ json: { id: 1, nombre: "Admin", email: "admin@test.invalid", rol: "admin", activo: true } });
    if (url.pathname === "/api/finance/cash-box") return route.fulfill({ json: { box: null } });
    if (url.pathname === "/api/finance/bank-accounts") return route.fulfill({ json: [] });
    if (url.pathname === "/api/finance/treasury-transfers" || url.pathname === "/api/finance/treasury-balance-checks") return route.fulfill({ json: financePage([]) });
    if (url.pathname === "/api/finance/movements/totals") {
      expect(url.search).toBe("");
      return route.fulfill({ json: { confirmedReceiptsCents: 500000, confirmedPaymentsCents: 20000, netCashCents: 480000 } });
    }
    if (url.pathname !== "/api/finance/movements") return route.fulfill({ json: url.pathname.endsWith("unread-count") ? { count: 0 } : financePage([]) });
    if (Number(url.searchParams.get("limit")) > 50) {
      return route.fulfill({ status: 422, json: { message: "Tamaño de página inválido" } });
    }
    if (url.searchParams.get("limit") === "50") {
      expect(url.searchParams.get("status")).toBe("confirmed");
      return route.fulfill({ json: financePage([movement]) });
    }
    if (first) {
      first = false;
      return route.fulfill({ status: 500, json: { message: "Error temporal de caja" } });
    }
    if (url.searchParams.get("unallocatedOnly") === "true") {
      expect(url.searchParams.get("status")).toBe("confirmed");
      return route.fulfill({ json: financePage([]) });
    }
    const requestedPage = Number(url.searchParams.get("page"));
    return route.fulfill({ json: {
      ...financePage(requestedPage > lastPage ? [] : [movement]),
      page: requestedPage, pages: lastPage, total: lastPage === 2 ? 21 : 1,
    } });
  });
  await page.goto("/#/admin/finance?tab=movements");
  await expect(page.getByRole("alert")).toContainText("Error temporal de caja");
  await page.getByRole("button", { name: "Reintentar" }).click();
  await expect(page.getByText("COBRO-4200", { exact: true })).toBeVisible();
  const cashTotals = page.getByRole("region", { name: "Totales de caja" });
  await expect(cashTotals.getByText("Flujo neto registrado")).toBeVisible();
  await expect(cashTotals.getByText(/4\.800,00/)).toBeVisible();
  await expect(page.getByRole("region", { name: "Cobros y pagos confirmados por mes" }).getByText(/4\.200,00/)).toBeVisible();
  await page.getByRole("checkbox", { name: "Solo pendientes de conciliar" }).check();
  await expect(page.getByLabel("Estado del movimiento")).toBeDisabled();
  await expect(page.getByText("No hay movimientos que coincidan con los filtros")).toBeVisible();
  await expect(cashTotals.getByText(/4\.800,00/)).toBeVisible();
  await page.getByRole("button", { name: "Quitar filtros" }).click();
  await expect(page.getByText("COBRO-4200", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Siguiente", exact: true }).click();
  await expect(page.getByText("Página 2 de 2")).toBeVisible();
  await expect(cashTotals.getByText(/4\.800,00/)).toBeVisible();
  lastPage = 1;
  const recovered = page.waitForResponse(response => {
    const url = new URL(response.url());
    return url.pathname === "/api/finance/movements" && url.searchParams.get("page") === "1";
  });
  await page.getByRole("button", { name: /Actualizar$/ }).first().click();
  await recovered;
  await expect(page.getByText("COBRO-4200", { exact: true })).toBeVisible();
});

test("records a customer refund and reconciles it against a customer credit", async ({ page }) => {
  await page.addInitScript(() => sessionStorage.setItem("rp_token", "test-token"));
  const partyId = "00000000-0000-4000-8000-000000000001";
  const movementId = "00000000-0000-4000-8000-000000000021";
  const obligationId = "00000000-0000-4000-8000-000000000020";
  let status: "draft" | "confirmed" | null = null;
  let allocatedCents = 0;
  await page.route("**/api/**", route => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    if (path === "/api/auth/me") return route.fulfill({ json: { id: 1, nombre: "Admin", email: "admin@test.invalid", rol: "admin", activo: true } });
    if (path === "/api/projects") return route.fulfill({ json: financePage([selected]) });
    if (path === "/api/finance/parties") return route.fulfill({ json: financePage([
      { id: partyId, kind: "client", userId: 2, name: "Cliente", archivedAt: null, revision: 1 },
      { id: "supplier", kind: "supplier", userId: null, name: "Proveedor", archivedAt: null, revision: 1 },
    ]) });
    if (path === "/api/finance/movements" && request.method() === "POST") {
      expect(request.postDataJSON()).toMatchObject({ partyId, direction: "outflow", amountCents: 5000 });
      status = "draft";
      return route.fulfill({ json: { id: movementId, status, revision: 1 } });
    }
    if (path === `/api/finance/movements/${movementId}/confirm`) {
      expect(request.postDataJSON()).toEqual({ expectedRevision: 1 });
      status = "confirmed";
      return route.fulfill({ json: { id: movementId, status, revision: 2 } });
    }
    if (path === "/api/finance/movements/totals") {
      const confirmedPaymentsCents = status === "confirmed" ? 5000 : 0;
      return route.fulfill({ json: { confirmedReceiptsCents: 0, confirmedPaymentsCents, netCashCents: -confirmedPaymentsCents } });
    }
    if (path === "/api/finance/cash-box") return route.fulfill({ json: { box: null } });
    if (path === "/api/finance/bank-accounts") return route.fulfill({ json: [] });
    if (path === "/api/finance/treasury-transfers" || path === "/api/finance/treasury-balance-checks") return route.fulfill({ json: financePage([]) });
    if (path === "/api/finance/movements") return route.fulfill({ json: financePage(status ? [{
      id: movementId, partyId, partyName: "Cliente", direction: "outflow", occurredOn: "2026-12-20",
      amountCents: 5000, allocatedCents, method: "transfer", reference: null, status,
      revision: status === "draft" ? 1 : 2, createdAt: "2026-12-20T10:00:00Z",
    }] : []) });
    if (path === "/api/finance/obligations") {
      expect(url.searchParams.get("partyId")).toBe(partyId);
      expect(url.searchParams.get("direction")).toBe("payable");
      expect(url.searchParams.get("status")).toBe("posted");
      return route.fulfill({ json: financePage([{
        id: obligationId, projectId: 7, partyId, partyName: "Cliente", direction: "payable",
        sourceType: "change_order", sourceId: "CRÉDITO-1", baseCents: 5000, taxCents: 0,
        grossCents: 5000, allocatedCents: 0, status: "posted", revision: 1, createdAt: "2026-12-20T10:00:00Z",
      }]) });
    }
    if (path === "/api/finance/allocations" && request.method() === "POST") {
      expect(request.postDataJSON()).toMatchObject({ movementId, obligationId, amountCents: 5000 });
      allocatedCents = 5000;
      return route.fulfill({ json: { id: "allocation-1", cashMovementId: movementId, obligationId, amountCents: 5000,
        reversalOf: null, reason: null, createdAt: "2026-12-20T10:00:00Z" } });
    }
    return route.fulfill({ json: path.endsWith("unread-count") ? { count: 0 } : financePage([]) });
  });
  await page.goto("/#/admin/finance?tab=movements");
  await page.getByRole("button", { name: "Nuevo cobro o pago" }).click();
  const party = page.getByLabel("Contraparte", { exact: true });
  const direction = page.getByLabel("Tipo de movimiento");
  await party.selectOption(partyId);
  await expect(direction).toHaveValue("inflow");
  await direction.selectOption("outflow");
  await party.selectOption("supplier");
  await expect(direction).toHaveCount(0);
  await party.selectOption(partyId);
  await expect(direction).toHaveValue("inflow");
  await direction.selectOption("outflow");
  await page.getByLabel("Importe (€)", { exact: true }).fill("50");
  await page.getByRole("button", { name: "Revisar movimiento" }).click();
  await expect(page.getByText("Devolución al cliente", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Crear borrador" }).click();
  const cashTotals = page.getByRole("region", { name: "Totales de caja" });
  await expect(cashTotals.getByText("0,00 €", { exact: true })).toHaveCount(3);
  await page.getByRole("button", { name: "Confirmar", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Confirmar", exact: true }).click();
  await expect(cashTotals.getByText("-50,00 €", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Conciliar", exact: true }).click();
  await page.getByLabel("Documento pendiente").selectOption(obligationId);
  await page.getByLabel("Importe a conciliar (€)").fill("50");
  await page.getByRole("button", { name: "Revisar conciliación" }).click();
  await page.getByRole("button", { name: "Confirmar conciliación" }).click();
  await expect(page.getByText("Conciliación completa", { exact: true })).toBeVisible();
});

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
  await dialog.getByRole("button", { name: "Cerrar modal" }).click();
  await page.getByRole("button", { name: "Seguir editando" }).click();
  await expect(dialog.getByLabel("IVA del concepto (€)")).toHaveValue("0,21");
  await expect(dialog.getByLabel("Motivo de la corrección")).toHaveValue("Revisado con el ticket");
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

test("records a partial document payment and retries with the same key after a lost response", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => sessionStorage.setItem("rp_token", "test-token"));
  const documentId = "00000000-0000-4000-8000-000000000002";
  const existingMovementId = "00000000-0000-4000-8000-000000000079";
  let allocatedCents = 0;
  let sentPayment: unknown;
  await page.route("**/api/**", route => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/auth/me") return route.fulfill({ json: { id: 1, nombre: "Admin", email: "admin@test.invalid", rol: "admin", activo: true } });
    if (path === "/api/projects") return route.fulfill({ json: financePage([selected]) });
    if (path === "/api/projects/7") return route.fulfill({ json: selected });
    if (path === "/api/finance/movements") return route.fulfill({ json: financePage([{
      id: existingMovementId, partyId: "party-1", partyName: "Proveedor", direction: "outflow", status: "confirmed",
      occurredOn: "2026-12-20", amountCents: 2_000, allocatedCents: 0, method: "card", reference: "TARJETA-1",
      revision: 1, createdAt: "2026-12-20T09:00:00.000Z",
    }]) });
    if (path === "/api/finance/obligations") return route.fulfill({ json: financePage([{
      id: documentId, projectId: 7, partyId: "party-1", partyName: "Proveedor", direction: "payable",
      sourceType: "expense_receipt", sourceId: "T-1", baseCents: 2913, taxCents: 612, grossCents: 3525,
      allocatedCents, status: "posted", revision: 1, createdAt: "2026-12-20T09:00:00.000Z",
    }]) });
    if (path === `/api/finance/obligations/${documentId}/payments`) {
      const body = route.request().postDataJSON();
      expect(body).toMatchObject({ projectId: 7, amountCents: 1000, method: "card", idempotencyKey: expect.any(String) });
      if (!sentPayment) {
        sentPayment = body;
        allocatedCents = body.amountCents;
        return route.abort("failed");
      }
      expect(body).toEqual(sentPayment);
      return route.fulfill({ status: 201, json: {
        id: "allocation-1", cashMovementId: "movement-1", obligationId: documentId,
        amountCents: 1000, reversalOf: null, reason: null, createdAt: "2026-12-20T09:00:00.000Z",
      } });
    }
    return route.fulfill({ json: { count: 0 } });
  });
  await page.goto(`/#/admin/finance?project=7&tab=obligations&document=${documentId}`);
  await page.getByRole("button", { name: "Vincular pago existente" }).click();
  await page.getByRole("button", { name: "Elegir movimiento" }).click();
  await expect(page.getByLabel("Importe a conciliar (€)")).toHaveValue("20,00");
  await page.getByRole("button", { name: "Cancelar", exact: true }).click();
  await page.getByRole("button", { name: "Descartar cambios" }).click();
  await page.getByRole("button", { name: "Registrar pago" }).click();
  const dialog = page.getByRole("dialog", { name: "Registrar pago" });
  await expect(dialog.getByText("Proveedor", { exact: true })).toBeVisible();
  const amount = dialog.getByLabel("Importe pagado (€)");
  await expect(amount).toHaveValue("35.25");
  await amount.fill("10,00");
  await dialog.getByLabel("Medio de pago").selectOption("card");
  await dialog.getByRole("button", { name: "Confirmar pago realizado" }).click();
  await expect(dialog.getByText(/No se pudo verificar el resultado/)).toBeVisible();
  await expect(amount).toBeDisabled();
  await dialog.getByRole("button", { name: "Reintentar registro" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByText(/Pendiente 25,25/)).toBeVisible();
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

test("edits a draft commitment in place with its details prefilled", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => sessionStorage.setItem("rp_token", "test-token"));
  const id = "00000000-0000-4000-8000-000000000081";
  const partyId = "00000000-0000-4000-8000-000000000082";
  let saved = false;
  await page.route("**/api/**", route => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    if (path === "/api/auth/me") return route.fulfill({ json: { id: 1, nombre: "Admin", email: "admin@test.invalid", rol: "admin", activo: true } });
    if (path === "/api/projects") return route.fulfill({ json: financePage([selected]) });
    if (path === "/api/projects/7") return route.fulfill({ json: selected });
    if (path === "/api/finance/projects/7/cost-comparison") return route.fulfill({ json: { projectId: 7, rows: [] } });
    if (path === "/api/finance/expense-categories") return route.fulfill({ json: ["professional_services"] });
    if (path === "/api/finance/cost-plan-entries") return route.fulfill({ json: financePage(url.searchParams.get("kind") === "budget" ? [] : [{
      id, projectId: 7, partyId, partyName: "Proveedor", idempotencyKey: "editable-commitment", kind: "commitment",
      planVersionId: null, planVersionNumber: null, planVersionStatus: null, planVersionRevision: null,
      category: "Profesionales", description: saved ? "Fontanería corregida" : "Fontanería", quantityMilli: 1000, measurementUnit: "global",
      unitPriceCents: saved ? 45000 : 50000, amountCents: saved ? 45000 : 50000, vatRateBasisPoints: 2100,
      plannedStartOn: null, plannedEndOn: null, status: "draft", revision: saved ? 2 : 1, currency: "EUR",
      approvedAt: null, cancelledAt: null, cancellationReason: null, createdAt: "2026-12-20T09:00:00Z", updatedAt: "2026-12-20T09:00:00Z",
    }]) });
    if (path === `/api/finance/cost-plan-entries/${id}`) {
      expect(route.request().method()).toBe("PATCH");
      expect(route.request().postDataJSON()).toMatchObject({ projectId: 7, expectedRevision: 1, partyId,
        description: "Fontanería corregida", unitPriceCents: 45000, vatRate: 21 });
      saved = true;
      return route.fulfill({ status: 204 });
    }
    return route.fulfill({ json: path.endsWith("unread-count") ? { count: 0 } : financePage([]) });
  });
  await page.goto("/#/admin/finance?project=7&tab=cost-plan");
  await page.getByRole("button", { name: "Editar Fontanería", exact: true }).click();
  const modal = page.getByRole("dialog");
  await expect(modal.getByLabel("Contraparte", { exact: true })).toHaveValue(partyId);
  const price = modal.getByLabel("Precio unitario sin IVA (€)");
  await expect(price).toHaveValue("500.00");
  await price.fill("450");
  await modal.getByLabel("Descripción").fill("Fontanería corregida");
  await modal.getByRole("button", { name: "Revisar previsión" }).click();
  await modal.getByRole("button", { name: "Guardar cambios" }).click();
  const updated = page.getByRole("row").filter({ hasText: "Fontanería corregida" });
  await expect(updated.getByRole("button", { name: "Archivos" })).toBeVisible();
  await expect(updated.getByRole("cell", { name: /^450,00/ })).toBeVisible();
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
  const chart = comparison.getByRole("region", { name: "Distribución de costes de la obra" });
  await expect(chart.getByText(/^9,00/).first()).toBeVisible();
  await chart.getByLabel("Importe en el gráfico").selectOption("actualCents");
  await expect(chart.getByText(/^12,34/)).toBeVisible();
  await comparison.getByLabel("Categoría en la tabla").selectOption(JSON.stringify("Materiales"));
  await expect(tableRegion.getByRole("rowheader", { name: "Pintura" })).toHaveCount(0);
  await expect(chart.getByText("Pintura", { exact: true })).toBeVisible();
  await comparison.getByLabel("Categoría en la tabla").selectOption("");
  expect(await tableRegion.evaluate(element => element.scrollWidth > element.clientWidth)).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  await page.getByRole("button", { name: /Actualizar$/ }).first().click();
  await expect(tableRegion.getByText(/^9,27/)).toBeVisible();
  await expect(chart.getByText(/^9,27/)).toBeVisible();
  await expect(comparison.getByText("Sobre el presupuesto", { exact: true })).toHaveCount(0);
});

test("shows the exact ticket size and uploads 2.9 MB and 5 MB images", async ({ page, browserName }) => {
  const uploaded: { size: number; encodedSize: number }[] = [];
  const blobUploads: (number | null)[] = [];
  const confirmations: unknown[] = [];
  const key = "expense-uploads/7/1/1798300600000/073cb090-5c66-45a3-b7ea-6e062861ae11";
  await page.addInitScript(() => sessionStorage.setItem("rp_token", "test-token"));
  await page.route("**/api/**", route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === "/api/auth/me") return route.fulfill({ json: { id: 1, nombre: "Admin", email: "admin@test.invalid", rol: "admin", activo: true } });
    if (path === "/api/projects") return route.fulfill({ json: financePage([selected]) });
    if (path === "/api/projects/7") return route.fulfill({ json: selected });
    if (path === "/api/projects/7/files" && request.method() === "POST") {
      const body = request.postDataJSON();
      uploaded.push({ size: body.tamaño, encodedSize: body.contenidoBase64.length });
      return route.fulfill({ status: 201, json: { id: 2 } });
    }
    if (path === "/api/projects/7/expense-upload/start") {
      expect(request.postDataJSON()).toEqual({ name: "ticket.jpg", mime: "image/jpeg", size: 5_000_000 });
      return route.fulfill({ status: 201, json: { key, token: "vercel_blob_client_test_test" } });
    }
    if (path === "/api/projects/7/expense-upload/finish") {
      confirmations.push(request.postDataJSON());
      if (confirmations.length === 1) return route.fulfill({ status: 503, json: { message: "Vuelve a intentarlo" } });
      return route.fulfill({ json: { id: 2 } });
    }
    if (path === "/api/finance/expense-captures" && request.method() === "POST") {
      return route.fulfill({ status: 201, json: {
        id: "capture-1", projectId: 7, fileId: 2, status: "pending_analysis",
        category: null, documentKind: null, supplierName: null, documentNumber: null, issuedOn: null, baseCents: null,
        taxCents: null, grossCents: null, confidenceBasisPoints: null, obligationId: null, reviewLines: [], revision: 1,
        createdAt: "2026-12-24T10:00:00.000Z", updatedAt: "2026-12-24T10:00:00.000Z",
      } });
    }
    return route.fulfill({ json: path.endsWith("unread-count") ? { count: 0 } : financePage([]) });
  });
  await page.route("https://vercel.com/api/blob/**", route => {
    const request = route.request();
    const headers = { "access-control-allow-origin": "*", "access-control-allow-methods": "PUT, OPTIONS",
      "access-control-allow-headers": request.headers()["access-control-request-headers"] ?? "*" };
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers });
    expect(new URL(request.url()).searchParams.get("pathname")).toBe(key);
    blobUploads.push(request.postDataBuffer()?.length ?? null);
    return route.fulfill({ headers, json: { pathname: key, url: `https://test.private.blob.vercel-storage.com/${key}`, contentType: "image/jpeg" } });
  });

  await page.goto("/#/admin/finance?project=7&tab=cost-plan");
  await page.getByRole("button", { name: "Subir justificante" }).click();
  const dialog = page.getByRole("dialog");
  const input = dialog.getByLabel("Archivo privado", { exact: false });
  const save = dialog.getByRole("button", { name: "Guardar justificante" });
  await input.setInputFiles({ name: "ticket.jpg", mimeType: "image/jpeg", buffer: Buffer.alloc(5_000_001) });
  await expect(dialog.getByRole("alert")).toContainText("5.000.001 bytes");
  await expect(save).toBeDisabled();
  await input.setInputFiles({ name: "ticket.jpg", mimeType: "image/jpeg", buffer: Buffer.alloc(2_900_000) });
  await expect(dialog.getByRole("status")).toContainText("2.900.000 bytes");
  await save.click();
  await expect(dialog).toBeHidden();
  expect(uploaded).toEqual([{ size: 2_900_000, encodedSize: 3_866_668 }]);
  await page.getByRole("button", { name: "Subir justificante" }).click();
  await input.setInputFiles({ name: "ticket.jpg", mimeType: "image/jpeg", buffer: Buffer.alloc(5_000_000) });
  await expect(dialog.getByRole("status")).toContainText("5.000.000 bytes");
  await save.click();
  await expect.poll(() => confirmations.length).toBe(1);
  await expect(save).toBeEnabled();
  await save.click();
  await expect(dialog).toBeHidden();
  // WebKit interception can omit File bodies even when the binary PUT is sent.
  expect(blobUploads).toHaveLength(1);
  if (browserName !== "webkit" || blobUploads[0] !== null) expect(blobUploads[0]).toBe(5_000_000);
  expect(confirmations).toEqual(Array(2).fill({ key, name: "ticket.jpg", mime: "image/jpeg", size: 5_000_000 }));
});

test("reads and reviews a multi-category receipt locally with OpenAI disabled", async ({ page }) => {
  test.setTimeout(85_000);
  const image = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 900;
    canvas.height = 670;
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = "white";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = "black";
    ctx.font = "36px sans-serif";
    ["FACTURA FICTICIA", "Proveedor: Ferreteria", "Broca 12,10", "Pintura 24,20", "Gasolina 6,05",
      "Base imponible: 35,00", "IVA 7,35", "TOTAL 42,35"].forEach((line, index) => ctx.fillText(line, 40, 75 + index * 75));
    return canvas.toDataURL("image/png").split(",")[1]!;
  });
  const payload = Buffer.from(image, "base64");
  const externalRequests: string[] = [];
  let suggestionsRequested = 0;
  const savedReviews: unknown[] = [];
  let expensePosted = false;
  await page.addInitScript(() => sessionStorage.setItem("rp_token", "test-token"));
  const appOrigin = new URL(test.info().project.use.baseURL!).origin;
  await page.route("**/*", route => {
    if (new URL(route.request().url()).origin === appOrigin) return route.continue();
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
    if (path.endsWith("/expense-captures/capture-1/confirm")) {
      expect(route.request().postDataJSON()).toMatchObject({ partyId: "party-1", reference: "TICKET-1", confirm: true });
      expensePosted = true;
      return route.fulfill({ json: { obligationId: "expense-1" } });
    }
    if (path === "/api/finance/parties") return route.fulfill({ json: financePage([{
      id: "party-1", kind: "supplier", userId: null, archivedAt: null, name: "Ferretería", revision: 1,
    }]) });
    if (path === "/api/finance/obligations") return route.fulfill({ json: financePage([{
      id: "expense-1", projectId: 7, partyId: "party-1", partyName: "Ferretería", direction: "payable",
      sourceType: "expense_receipt", sourceId: "TICKET-1", baseCents: 3500, taxCents: 735, grossCents: 4235,
      allocatedCents: 0, status: "posted", revision: 1, createdAt: "2026-12-24T10:00:00.000Z",
    }]) });
    if (path === "/api/finance/movements") return route.fulfill({ json: financePage([{
      id: "payment-1", partyId: "party-1", partyName: "Ferretería", direction: "outflow", status: "confirmed",
      occurredOn: "2026-12-24", amountCents: 4235, allocatedCents: 0, method: "card", reference: "TARJETA-1",
      revision: 1, createdAt: "2026-12-24T10:00:00.000Z",
    }]) });
    if (path === "/api/finance/expense-captures") return route.fulfill({ json: financePage([{
      id: "capture-1", projectId: 7, fileId: 2, fileName: "ticket.png", mimeType: "image/png", status: expensePosted ? "approved" : savedReviews.length ? "review_required" : "pending_analysis",
      category: null, documentKind: null, supplierName: null, documentNumber: null, issuedOn: null, baseCents: null, taxCents: null,
      grossCents: savedReviews.length ? 4235 : null, confidenceBasisPoints: null, obligationId: expensePosted ? "expense-1" : null,
      reviewLines: savedReviews.length ? [{ description: "Broca", category: "tools", grossCents: 1210, taxCents: 210 }] : [], revision: 1,
      createdAt: "2026-12-24T10:00:00.000Z", updatedAt: "2026-12-24T10:00:00.000Z",
    }]) });
    return route.fulfill({ json: path.endsWith("unread-count") ? { count: 0 } : financePage([]) });
  });

  await page.goto("/#/admin/finance?project=7&tab=cost-plan");
  await page.getByRole("button", { name: "Ver justificante" }).click();
  await expect(page.getByRole("button", { name: "Leer con OpenAI" })).toHaveCount(0);
  await page.getByRole("button", { name: "Leer en este dispositivo" }).click();
  await expect(page.getByLabel("Base (€)", { exact: true })).toHaveValue("35.00", { timeout: 65_000 });
  await expect(page.getByLabel("IVA (€)", { exact: true })).toHaveValue("7.35");
  for (const [index, category, amount] of [[1, "tools", "12.10"], [2, "materials", "24.20"], [3, "fuel", "6.05"]] as const) {
    const line = page.getByRole("group", { name: `Concepto ${index}`, exact: true });
    await expect(line.getByRole("combobox", { name: "Categoría", exact: true })).toHaveValue(category);
    await expect(line.getByLabel("Importe con IVA (€)", { exact: true })).toHaveValue(amount);
  }
  await page.getByText("Ver texto reconocido", { exact: true }).click();
  await expect(page.getByRole("textbox", { name: "Texto reconocido del justificante" })).toHaveValue(/Broca/i);
  await page.getByRole("dialog").getByRole("button", { name: "Cerrar modal" }).click();
  await page.getByRole("button", { name: "Seguir editando" }).click();
  await expect(page.getByLabel("Importe con IVA (€)", { exact: true })).toHaveCount(3);
  await page.getByRole("checkbox", { name: "Desglosar base e IVA por concepto" }).check();
  const lineTaxes = page.getByLabel("IVA del concepto (€)", { exact: true });
  await expect(lineTaxes).toHaveCount(3);
  for (const [index, tax] of ["0", "4,20", "1,05"].entries()) {
    await expect(lineTaxes.nth(index)).toHaveValue("");
    await lineTaxes.nth(index).fill(tax);
  }
  await page.getByRole("button", { name: "Guardar desglose" }).click();
  await expect(page.getByText("El IVA de los conceptos debe sumar el IVA del documento")).toBeVisible();
  expect(savedReviews).toHaveLength(0);
  await lineTaxes.first().fill("2,10");
  await expect(page.getByText(/^Base sin IVA 10,00/)).toBeVisible();
  await page.getByRole("button", { name: "Guardar desglose" }).click();
  await expect.poll(() => savedReviews).toMatchObject([{ lines: [
    { category: "tools", grossCents: 1210, taxCents: 210 },
    { category: "materials", grossCents: 2420, taxCents: 420 },
    { category: "fuel", grossCents: 605, taxCents: 105 },
  ] }]);
  expect(suggestionsRequested).toBe(0);
  expect(externalRequests.filter(url => !url.includes("fonts.googleapis.com") && !url.includes("fonts.gstatic.com"))).toEqual([]);
  await page.getByRole("button", { name: "Registrar gasto", exact: true }).click();
  await page.getByLabel("Contraparte financiera").selectOption("party-1");
  await page.getByLabel("Referencia del ticket o factura").fill("TICKET-1");
  await page.getByRole("button", { name: "Registrar gasto y buscar pago" }).click();
  await page.getByRole("dialog", { name: "Confirmar gasto" }).getByRole("button", { name: "Registrar gasto", exact: true }).click();
  await page.getByRole("button", { name: "Elegir movimiento" }).click();
  await expect(page.getByLabel("Importe a conciliar (€)")).toHaveValue("42,35");
  await expect(page).toHaveURL(/tab=cost-plan/);
});

for (const width of [390, 1440]) test(`keeps the selected project and handles concurrent 422 and 409 allocation errors at ${width}`, async ({ page }) => {
  await page.setViewportSize({ width, height: 844 });
  await page.addInitScript(() => sessionStorage.setItem("rp_token", "test-token"));
  const projectQueries: string[] = [];
  let allocationAttempts = 0;
  let allocationKey: string | null = null;
  let hasMatchingDocument = false;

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
    if (path === "/api/finance/movements/totals") {
      return route.fulfill({ json: { confirmedReceiptsCents: 430000, confirmedPaymentsCents: 0, netCashCents: 430000 } });
    }
    if (path === "/api/finance/cash-box") return route.fulfill({ json: { box: null } });
    if (path === "/api/finance/bank-accounts") return route.fulfill({ json: [] });
    if (path === "/api/finance/treasury-transfers" || path === "/api/finance/treasury-balance-checks") return route.fulfill({ json: financePage([]) });
    if (path === "/api/finance/movements") return route.fulfill({ json: financePage([{
      id: "00000000-0000-4000-8000-000000000021", partyId: "00000000-0000-4000-8000-000000000001",
      partyName: "Cliente", direction: "inflow", occurredOn: "2026-12-20", amountCents: 10_000,
      allocatedCents: url.searchParams.has("movementId") ? 4_000 : 0, method: "transfer", reference: "COBRO-1", status: "confirmed", revision: 1,
      createdAt: "2026-12-20T10:00:00.000Z",
    }, {
      id: "00000000-0000-4000-8000-000000000022", partyId: "00000000-0000-4000-8000-000000000001",
      partyName: "Cliente", direction: "inflow", occurredOn: "2026-12-13", amountCents: 420_000,
      allocatedCents: 420_000, method: "transfer", reference: null, status: "confirmed", revision: 1,
      createdAt: "2026-12-13T10:00:00.000Z",
    }]) });
    if (path === "/api/finance/obligations") {
      if (url.searchParams.has("obligationId")) {
        if (url.searchParams.get("obligationId") === "00000000-0000-4000-8000-000000000020") {
          return route.fulfill({ json: financePage([{
            id: "00000000-0000-4000-8000-000000000020", projectId: 7,
            partyId: "00000000-0000-4000-8000-000000000001", partyName: "Cliente", direction: "receivable",
            sourceType: "opening_balance", sourceId: "BORRADOR-1", baseCents: 10_000, taxCents: 2_100,
            grossCents: 12_100, allocatedCents: 0, status: "draft", revision: 2, createdAt: "2026-12-20T09:00:00.000Z",
          }]) });
        }
        expect(url.searchParams.get("projectId")).toBe("8");
        expect(url.searchParams.get("obligationId")).toBe("00000000-0000-4000-8000-000000000019");
        return route.fulfill({ json: financePage([{
          id: "00000000-0000-4000-8000-000000000019", projectId: 8, partyId: "party-1", partyName: "Cliente", direction: "receivable",
          sourceType: "estimate", sourceId: "FAC-OTRA", baseCents: 400_000, taxCents: 20_000,
          grossCents: 420_000, allocatedCents: 420_000, status: "posted", revision: 1, createdAt: "2026-12-13T09:00:00Z",
        }]) });
      }
      if (!url.searchParams.has("partyId")) return route.fulfill({ json: financePage([]) });
      expect(url.searchParams.get("partyId")).toBe("00000000-0000-4000-8000-000000000001");
      expect(url.searchParams.get("direction")).toBe("receivable");
      if (url.searchParams.get("status") === "draft") {
        return route.fulfill({ json: financePage([{
          id: "00000000-0000-4000-8000-000000000020", projectId: 7,
          partyId: "00000000-0000-4000-8000-000000000001", partyName: "Cliente", direction: "receivable",
          sourceType: "opening_balance", sourceId: "BORRADOR-1", baseCents: 10_000, taxCents: 2_100,
          grossCents: 12_100, allocatedCents: 0, status: "draft", revision: 1, createdAt: "2026-12-20T09:00:00.000Z",
        }]) });
      }
      expect(url.searchParams.get("status")).toBe("posted");
      expect(url.searchParams.get("pendingOnly")).toBe("true");
      expect(url.searchParams.get("page")).toBe("1");
      expect(url.searchParams.get("limit")).toBe("20");
      if (!hasMatchingDocument) return route.fulfill({ json: financePage([]) });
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
    if (path === "/api/finance/allocations/post-document" && request.method() === "POST") {
      expect(request.headers().authorization).toBe("Bearer test-token");
      const body = request.postDataJSON() as Record<string, unknown>;
      expect(body.movementId).toBe("00000000-0000-4000-8000-000000000021");
      expect(body.obligationId).toBe("00000000-0000-4000-8000-000000000020");
      expect(body.expectedRevision).toBe(1);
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
  await expect(page.getByText("Falta un documento por cobrar")).toBeVisible();
  await page.getByRole("button", { name: "Ir a Documentos de obra" }).click();
  await expect(page).toHaveURL(/project=7&tab=obligations/);
  hasMatchingDocument = true;
  await page.getByRole("button", { name: "Retomar conciliación" }).click();
  const documentSelect = page.getByLabel("Documento pendiente");
  await expect(documentSelect.locator("option")).toContainText(["Selecciona un documento", "FAC-1 · Obra seleccionada", "FAC-OTRA · Otra obra"]);
  await documentSelect.selectOption("00000000-0000-4000-8000-000000000020");
  const amount = page.getByLabel("Importe a conciliar (€)");
  await expect(amount).toHaveValue("100,00");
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
  await page.getByRole("button", { name: "Buscar documentos en borrador" }).click();
  await page.getByLabel("Documento pendiente").selectOption("00000000-0000-4000-8000-000000000020");
  const retriedAmount = page.getByLabel("Importe a conciliar (€)");
  await retriedAmount.fill("100,00");
  await page.getByRole("button", { name: "Revisar conciliación" }).click();
  await page.getByRole("button", { name: "Contabilizar y conciliar" }).click();
  await expect(retriedAmount).toBeVisible();
  await expect(retriedAmount).toBeFocused();
  await expect(retriedAmount).toHaveAttribute("aria-invalid", "true");
  const describedBy = await retriedAmount.getAttribute("aria-describedby");
  expect(describedBy).toBeTruthy();
  await expect(page.locator(`[id="${describedBy}"]`)).toContainText("El importe supera el saldo disponible del cobro o pago");
  await expect(page.getByText("El importe supera el saldo disponible del cobro o pago")).toBeVisible();
  await retriedAmount.fill("90,00");
  await page.getByRole("button", { name: "Revisar conciliación" }).click();
  await page.getByRole("button", { name: "Contabilizar y conciliar" }).click();
  await expect(page.getByText("La conciliación ha cambiado. Actualiza los datos antes de continuar.")).toBeVisible();
  await page.getByRole("button", { name: "Actualizar saldos" }).click();
  await expect(retriedAmount).toHaveValue("60,00");
  await expect(page.getByRole("button", { name: "Revisar conciliación" })).toBeEnabled();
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
