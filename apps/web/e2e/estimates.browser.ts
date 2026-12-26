import { test, expect, type Page } from "@playwright/test";
import { validPdf } from "./pdf-fixture";
const proposal = {
  id: 1,
  numero: "HOG-2026-001",
  titulo: "Reforma de baño Pinto",
  clienteNombre: "María García",
  estado: "enviado",
  versionActual: 1,
  motivoRechazo: null,
  motivoAnulacion: null,
  createdAt: "2026-09-01",
  updatedAt: "2026-09-01",
  propuesta: {
    titulo: "Reforma de baño Pinto",
    referencia: "REF-" + "x".repeat(160),
    validezDias: 30,
    condicionesPago: "50% por adelantado y 50% al finalizar.",
    garantia: "Según propuesta",
    notasCliente: "Nota pública",
    enviadoAt: "2026-09-01",
    expiresAt: "2026-10-01",
    firmadoAt: null,
    hash: null,
    totalSinIva: 200,
    totalIva: 42,
    totalConIva: 242,
    partidas: [
      {
        id: "1",
        categoria: "Baño",
        descripcion: "Porcelánico de gran formato " + "detalle".repeat(30),
        cantidad: 2,
        unidad: "m²",
        precioVentaUnitario: 100,
        descuento: 0,
        iva: 21,
        notaCliente: "Acabado mate",
      },
    ],
  },
};
async function fixture(page: Page, role: string) {
  const emails: unknown[] = [];
  await page.addInitScript(() =>
    sessionStorage.setItem("rp_token", "test-token"),
  );
  await page.route("**/api/**", async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname.replace("/api", "");
    if (path.endsWith("/pdf"))
      return route.fulfill({
        contentType: "application/pdf",
        body: validPdf,
      });
    if (path.endsWith("/email")) {
      emails.push(route.request().postDataJSON());
      if (emails.length === 1)
        return route.fulfill({
          status: 409,
          json: { message: "El proveedor no ha aceptado el correo" },
        });
      return route.fulfill({
        json: {
          messageId: "1",
          recipient: "cliente@test.es",
          status: "accepted",
        },
      });
    }
    const json =
      path === "/auth/me"
        ? {
            id: 1,
            nombre: "Prueba",
            rol: role,
            activo: true,
            email: "cliente@test.es",
          }
        : path === "/estimates/1"
          ? proposal
        : path === "/estimates"
          ? (url.searchParams.get("search") === "inexistente" ? [] : [proposal])
          : path === "/users"
            ? { items: [{ id: 2, nombre: "María García", email: "cliente@test.es", rol: "cliente", activo: true, createdAt: "2026-09-01" }], total: 1, page: 1, pages: 1, limit: 100 }
          : path === "/opportunities"
            ? { items: [], total: 0, page: 1, limit: 20, pages: 1 }
          : [];
    return route.fulfill({ json });
  });
  await page.goto(role === "admin" ? "/#/admin/budgets" : "/#/cliente/budgets");
  if (role === "admin") {
    await expect(page.getByLabel("Buscar presupuestos")).toBeVisible();
    await expect(page.getByRole("button", { name: "Ver presupuesto" })).toBeHidden();
  }
  return emails;
}
for (const width of [320, 390, 768, 1440]) {
  test(`client dashboard keeps its editorial layout at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await fixture(page, "cliente");
    await page.goto("/cliente");
    await expect(page.getByRole("heading", { name: "Tu proyecto con Hogaria" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Mis proyectos" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Propuestas" })).toBeHidden();
    const hero = await page.locator(".client-estimates__hero").boundingBox();
    const firstSection = await page.locator(".client-estimates__section").first().boundingBox();
    const logoLocator = page.locator(".client-estimates__brand-logo");
    const logo = await logoLocator.boundingBox();
    const introduction = await page.locator(".client-estimates__intro > p:last-child").boundingBox();
    expect(hero).not.toBeNull();
    expect(firstSection).not.toBeNull();
    expect(logo).not.toBeNull();
    expect(introduction).not.toBeNull();
    expect(await logoLocator.evaluate(element => parseFloat(getComputedStyle(element).marginTop))).toBeGreaterThanOrEqual(18);
    expect(introduction!.y - (logo!.y + logo!.height)).toBeGreaterThanOrEqual(25);
    expect(firstSection!.y - (hero!.y + hero!.height)).toBeGreaterThanOrEqual(28);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth + 1,
      ),
    ).toBe(true);
  });
}
test("client navigation separates projects from budgets", async ({ page }) => {
  await fixture(page, "cliente");
  await page.goto("/cliente/budgets");
  await expect(page.getByRole("heading", { name: "Presupuestos", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Propuestas" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Mis proyectos" })).toBeHidden();
});
test("a tap on the signature canvas does not enable acceptance", async ({ page }) => {
  await fixture(page, "cliente");
  await page.getByRole("button", { name: "Revisar y firmar" }).click();
  const dialog = page.getByRole("dialog");
  const canvas = dialog.getByLabel("Firma manuscrita");
  const accept = dialog.getByRole("button", { name: "Firmar y aceptar" });
  await dialog.getByRole("checkbox").check();
  await dialog.getByLabel("Contraseña", { exact: true }).fill("Prueba1234");
  await canvas.click();
  await expect(accept).toBeDisabled();
  await canvas.press("ArrowRight");
  await expect(accept).toBeEnabled();
});
test("client opens an assigned project with an explicit button", async ({ page }) => {
  await fixture(page, "cliente");
  await page.route(/\/api\/projects\?/, route => route.fulfill({
    json: { items: [{ id: 7, nombre: "Reforma cocina", descripcion: "", direccion: "Madrid", tipo: "Reforma", estado: "en_curso",
      progreso: 35, fechaInicio: "2026-09-01", fechaFinPrevista: "2026-10-01", hitos: [] }], total: 1, page: 1, limit: 100, pages: 1 },
  }));
  await page.goto("/cliente");
  const openProject = page.getByRole("button", { name: "Ver obra" });
  await expect(openProject).toBeVisible();
  await openProject.click();
  await expect(page).toHaveURL(/\/cliente\/projects\/7$/);
});
for (const state of ["borrador", "en_revision", "rechazado"]) {
  test(`admin resumes ${state} and saves the same estimate`, async ({ page }) => {
    await fixture(page, "admin");
    let saved = false, revised = false;
    const draft = { ...proposal.propuesta, notasInternas: "Nota interna", partidas: proposal.propuesta.partidas.map(line => ({ ...line, costeUnitario: 30 })) };
    await page.route("**/api/opportunities*", route => {
      const opportunity = { id: 4, clienteId: 2, nombre: "Obra", email: null, telefono: null, direccion: "Madrid", tipo: "Reforma", descripcion: "", estado: "en_estudio", fechaVisita: null, notasInternas: "", createdAt: "2026-10-07T09:00:00.000Z", updatedAt: "2026-10-07T10:00:00.000Z" };
      return route.fulfill({ json: new URL(route.request().url()).pathname.endsWith("/4") ? opportunity : { items: [opportunity], total: 1, page: 1, limit: 20, pages: 1 } });
    });
    await page.route("**/api/estimates?*", route => {
      expect(route.request().method()).toBe("GET");
      return route.fulfill({ json: [{ ...proposal, estado: state }] });
    });
    await page.route("**/api/estimates/1/draft", route => route.fulfill({ json: { id: 1, oportunidadId: 4, estado: "borrador", borrador: draft, updatedAt: "2026-10-11T10:00:00.000Z" } }));
    await page.route("**/api/estimates/1/revise", route => {
      revised = true;
      return route.fulfill({ json: { id: 1, oportunidadId: 4, estado: "en_revision", borrador: draft, updatedAt: "2026-10-11T10:00:00.000Z" } });
    });
    await page.route("**/api/estimates/1", route => {
      if (route.request().method() === "GET") return route.fulfill({ json: { ...proposal, titulo: saved ? "Título corregido" : proposal.titulo, estado: "borrador" } });
      expect(route.request().method()).toBe("PATCH");
      expect(route.request().postDataJSON().borrador.titulo).toBe("Título corregido");
      saved = true;
      return route.fulfill({ json: { ...proposal, titulo: "Título corregido", estado: "borrador", updatedAt: "2026-10-11T10:00:00.001Z" } });
    });
    await page.reload();
    await page.getByRole("button", { name: "Mostrar propuestas" }).click();
    await page.getByRole("button", { name: ["borrador", "en_revision"].includes(state) ? "Editar borrador" : "Crear revisión" }).click();
    const title = page.getByLabel("Título visible al cliente");
    await expect(title).toHaveValue(draft.titulo);
    await expect(title).toBeInViewport();
    await page.getByLabel("Título visible al cliente").fill("Título corregido");
    await page.getByRole("button", { name: "Continuar", exact: true }).click();
    await page.getByRole("button", { name: "Revisar propuesta" }).click();
    await page.getByRole("button", { name: "Guardar como borrador" }).click();
    await expect(page.getByRole("dialog", { name: /Presupuesto de María García/ })).toBeVisible();
    await expect(page.getByLabel("Buscar presupuestos")).toBeVisible();
    await expect(page.getByRole("heading", { name: "Nueva oportunidad" })).toBeHidden();
    expect(saved).toBe(true);
    expect(revised).toBe(state === "rechazado");
  });
}
for (const role of ["admin", "cliente"])
  for (const width of [320, 390, 768, 1440]) {
    test(role + " budget detail fits " + width + "px", async ({ page }) => {
      await page.setViewportSize({ width, height: 850 });
      await fixture(page, role);
      await page.getByLabel("Buscar presupuestos").fill("inexistente");
      await expect(
        page.getByText("No hay presupuestos que coincidan con los filtros."),
      ).toBeVisible();
      await page.getByLabel("Buscar presupuestos").fill("bano pinto");
      await page
        .getByRole("button", {
          name: role === "admin" ? "Ver presupuesto" : /Ver propuesta/,
        })
        .click();
      const dialog = page.getByRole("dialog");
      await expect(dialog.getByText("María García", { exact: true })).toBeVisible();
      const preview = dialog.getByLabel("Vista previa del presupuesto en PDF");
      await expect(preview).toBeVisible();
      const firstPage = preview.getByRole("img", { name: "Página 1 de 1" });
      await expect(firstPage).toBeVisible();
      expect(await firstPage.evaluate((canvas: HTMLCanvasElement) => canvas.width > 0 && canvas.height > 0)).toBe(true);
      expect(
        await dialog.evaluate((e) => e.scrollWidth <= e.clientWidth + 1),
      ).toBe(true);
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth + 1,
        ),
      ).toBe(true);
      const download = page.waitForEvent("download");
      await dialog.getByRole("button", { name: "Descargar PDF" }).click();
      expect((await download).suggestedFilename()).toBe(
        "presupuesto-HOG-2026-001-v1.pdf",
      );
      await page.screenshot({
        path: "test-results/estimate-" + role + "-" + width + ".png",
        fullPage: true,
      });
    });
  }
test("budget detail offers download only, never email", async ({ page }) => {
  const emails = await fixture(page, "admin");
  await page.getByRole("button", { name: "Mostrar propuestas" }).click();
  await page.getByRole("button", { name: "Ver presupuesto" }).click();
  await expect(
    page.getByRole("button", { name: "Descargar PDF" }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", {
      name: /Enviar PDF|Recibir PDF|Confirmar envío/,
    }),
  ).toHaveCount(0);
  expect(emails).toHaveLength(0);
});

test("admin sees search first and opens the creation wizard explicitly", async ({ page }) => {
  await fixture(page, "admin");
  await expect(page.getByLabel("Buscar presupuestos")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Nueva oportunidad" })).toBeHidden();
  await page.getByRole("button", { name: "Nuevo presupuesto" }).click();
  await expect(page.getByRole("heading", { name: "Nueva oportunidad" })).toBeVisible();
});

test("admin annuls a published proposal with a visible reason and preserved record", async ({ page }) => {
  await fixture(page, "admin");
  let current = { ...proposal };
  let cancellation: Record<string, unknown> | null = null;
  await page.route("**/api/estimates?*", route => route.fulfill({ json: [current] }));
  await page.route("**/api/estimates/1/cancel", route => {
    cancellation = route.request().postDataJSON();
    current = { ...current, estado: "anulado", motivoAnulacion: String(cancellation?.motivo ?? ""), updatedAt: "2026-10-13T00:00:00.000Z" };
    return route.fulfill({ json: current });
  });
  await page.reload();
  await page.getByRole("button", { name: "Mostrar propuestas" }).click();
  await page.getByRole("button", { name: "Anular propuesta" }).click();
  const dialog = page.getByRole("dialog", { name: "Anular propuesta" });
  await dialog.getByLabel("Motivo visible para el cliente").fill("El alcance comercial ha quedado sin efecto");
  await dialog.getByRole("button", { name: "Anular propuesta" }).click();

  await expect(dialog).toBeHidden();
  expect(cancellation).toMatchObject({ motivo: "El alcance comercial ha quedado sin efecto", expectedUpdatedAt: proposal.updatedAt });
  await expect(page.getByText(/v1 · Anulado por administración/)).toBeVisible();
});

test("admin permanently deletes only an unpublished draft after confirmation", async ({ page }) => {
  await fixture(page, "admin");
  let deleted = false;
  const unpublished = { ...proposal, estado: "borrador", propuesta: null };
  await page.route("**/api/estimates?*", route => route.fulfill({ json: deleted ? [] : [unpublished] }));
  await page.route("**/api/estimates/1?expectedUpdatedAt=*", route => {
    expect(route.request().method()).toBe("DELETE");
    deleted = true;
    return route.fulfill({ status: 204 });
  });
  await page.reload();
  await page.getByRole("button", { name: "Mostrar propuestas" }).click();
  await page.getByRole("button", { name: "Eliminar borrador" }).click();
  const dialog = page.getByRole("dialog", { name: "Eliminar borrador" });
  await expect(dialog).toContainText("nunca se publicó");
  await dialog.getByRole("button", { name: "Eliminar definitivamente" }).click();

  await expect(dialog).toBeHidden();
  expect(deleted).toBe(true);
  await expect(page.getByText("0 propuestas en esta página")).toBeVisible();
});

test("search stays visible and opens results independently of recent estimates", async ({ page }) => {
  await fixture(page, "admin");
  await page.getByLabel("Buscar presupuestos").fill("Pinto");
  await expect(page.getByRole("heading", { name: "Resultados de búsqueda" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Ver presupuesto" })).toBeVisible();
  await page.getByRole("button", { name: "Limpiar filtros" }).click();
  await expect(page.getByRole("button", { name: "Ver presupuesto" })).toBeHidden();
  await page.getByRole("combobox", { name: "Estado", exact: true }).selectOption("rechazado");
  await expect(page.getByText("No hay presupuestos que coincidan con los filtros.")).toBeVisible();
  await page.getByRole("combobox", { name: "Estado", exact: true }).selectOption("enviado");
  await expect(page.getByRole("button", { name: "Ver presupuesto" })).toBeVisible();
  await page.getByRole("button", { name: "Limpiar filtros" }).click();
  await page.getByRole("button", { name: "Mostrar propuestas" }).click();
  await expect(page.getByRole("button", { name: "Ver presupuesto" })).toBeVisible();
  await page.getByRole("button", { name: "Ocultar propuestas" }).click();
  await expect(page.getByLabel("Buscar presupuestos")).toBeVisible();
  await expect(page.getByRole("combobox", { name: "Estado", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Ver presupuesto" })).toBeHidden();
});

test("request changes uses one modal, clears cancelled text and preserves the proposal", async ({ page }) => {
  await fixture(page, "cliente");
  await page.getByRole("button", { name: /Ver propuesta/ }).click();
  await page.getByRole("button", { name: "Solicitar cambios" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(1);
  await page.getByRole("textbox", { name: "Cambios solicitados" }).fill("Cambiar el revestimiento seleccionado");
  await page.getByRole("button", { name: "Cancelar" }).click();
  await expect(page.getByRole("button", { name: "Solicitar cambios" })).toBeVisible();
  await page.getByRole("button", { name: "Solicitar cambios" }).click();
  await expect(page.getByRole("textbox", { name: "Cambios solicitados" })).toHaveValue("");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: "Solicitar cambios" })).toBeVisible();
});

test("request-change errors remain visible inside the active modal", async ({ page }) => {
  await fixture(page, "cliente");
  await page.route("**/api/estimates/1/reject", route => route.fulfill({
    status: 409,
    json: { code: "CONFLICT", message: "La propuesta ha cambiado. Actualiza antes de continuar." },
  }));
  await page.getByRole("button", { name: /Ver propuesta/ }).click();
  await page.getByRole("button", { name: "Solicitar cambios" }).click();
  const dialog = page.getByRole("dialog", { name: "Solicitar cambios" });
  await dialog.getByRole("textbox", { name: "Cambios solicitados" }).fill("Cambiar el revestimiento seleccionado");
  await dialog.getByRole("button", { name: "Enviar solicitud" }).click();

  const alert = dialog.getByRole("alert");
  await expect(alert).toContainText("La propuesta ha cambiado");
  await expect(alert).toBeFocused();
});

test("an exact full page does not expose an empty next page", async ({ page }) => {
  await fixture(page, "cliente");
  await page.route("**/api/estimates?*", route => route.fulfill({
    json: Array.from({ length: 20 }, (_, index) => ({ ...proposal, id: index + 1, numero: `HOG-2026-${index + 1}` })),
  }));
  await page.reload();
  await expect(page.getByRole("button", { name: "Siguiente" })).toBeDisabled();
});
