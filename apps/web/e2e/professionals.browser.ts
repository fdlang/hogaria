import { expect, test } from "@playwright/test";

test("professional access is automatic and personnel documents are managed privately", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => sessionStorage.setItem("rp_token", "test-token"));
  await page.route("**/api/**", route => {
    const url = new URL(route.request().url());
    if (url.pathname === "/api/auth/me") return route.fulfill({ json: { id: 1, nombre: "Admin", email: "admin@test.invalid", rol: "admin", activo: true } });
    if (url.pathname === "/api/users") return route.fulfill({ json: { items: [
      { id: 2, nombre: "Pendiente", email: "pending@test.invalid", rol: "profesional", profesion: "reformista", activo: false, accountStatus: "pending_activation", createdAt: "2026-09-20T00:00:00.000Z" },
      { id: 3, nombre: "Archivado", email: "archived@test.invalid", rol: "profesional", profesion: "reformista", activo: false, accountStatus: "archived", createdAt: "2026-09-20T00:00:00.000Z" },
    ], total: 2, page: 1, limit: 100, pages: 1 } });
    if (url.pathname === "/api/projects") return route.fulfill({ json: { items: [], total: 0, page: 1, limit: 100, pages: 1 } });
    if (url.pathname === "/api/professional-profiles" || url.pathname === "/api/professionals/2/documents") return route.fulfill({ json: [] });
    return route.fulfill({ status: 404, json: { message: "not mocked" } });
  });

  await page.goto("/#/admin/profesionales");
  await expect(page.getByRole("heading", { name: "Profesionales" })).toBeVisible();
  await expect(page.getByText("Pendiente", { exact: true })).toBeVisible();
  await expect(page.getByText("Invitación pendiente", { exact: true })).toBeVisible();
  await expect(page.getByText("Archivado", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Enviar acceso" })).toHaveCount(0);
  await expect(page.getByText("subir imagen", { exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Documentación" }).click();
  await expect(page.getByRole("dialog", { name: "Documentación · Pendiente" })).toBeVisible();
  await expect(page.getByRole("button", { name: "+ Subir documentación" })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
});

test("adds and assigns a professional profile without creating a user", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => sessionStorage.setItem("rp_token", "test-token"));
  const profile = { id: 8, nombre: "Luis", profesion: "Técnico de gas", email: null, telefono: null, createdAt: "2026-12-26T10:00:00Z" };
  let created = false;
  let assigned = false;
  const project = () => ({ id: 7, estimateId: 1, clienteId: 2, nombre: "Obra de prueba", descripcion: "", direccion: "Madrid",
    tipo: "Reforma", estado: "planificacion", progreso: 0, presupuesto: 100,
    fechaInicio: "2026-12-01", fechaFinPrevista: "2027-01-30", profesionalesAsignados: [],
    fichasProfesionalesAsignadas: assigned ? [{ profileId: 8, nombre: "Luis", profesion: "Técnico de gas" }] : [],
    hitos: [], archivedAt: null, archiveReason: null, revision: 1 });
  await page.route("**/api/**", route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === "/api/auth/me") return route.fulfill({ json: { id: 1, nombre: "Admin", email: "admin@test.invalid", rol: "admin", activo: true } });
    if (path === "/api/users") {
      expect(request.method()).toBe("GET");
      return route.fulfill({ status: 500, json: { message: "Fallo temporal de cuentas" } });
    }
    if (path === "/api/projects") return route.fulfill({ json: { items: [project()], total: 1, page: 1, limit: 100, pages: 1 } });
    if (path === "/api/projects/7") return route.fulfill({ json: project() });
    if (path === "/api/professional-profiles" && request.method() === "POST") {
      expect(request.postDataJSON()).toEqual({ nombre: "Luis", profesion: "Técnico de gas", email: "", telefono: "" });
      created = true;
      return route.fulfill({ json: profile, status: 201 });
    }
    if (path === "/api/professional-profiles") return route.fulfill({ json: created ? [profile] : [] });
    if (path === "/api/projects/7/professional-profiles/8") {
      assigned = request.method() === "POST";
      return route.fulfill({ json: project() });
    }
    return route.fulfill({ json: path.endsWith("unread-count") ? { count: 0 } : [] });
  });
  await page.goto("/#/admin/profesionales");
  await expect(page.getByRole("alert")).toContainText("Fallo temporal de cuentas");
  await page.getByRole("button", { name: "Añadir profesional sin cuenta" }).click();
  const form = page.getByRole("dialog", { name: "Añadir profesional" });
  await form.getByLabel("Nombre").fill("Luis");
  await form.getByLabel("Oficio").fill("Técnico de gas");
  await expect(form.getByText("«Técnico de gas» se añadirá al guardar la ficha.")).toBeVisible();
  await form.getByRole("button", { name: "Guardar ficha" }).click();
  await expect(page.getByText("Sin acceso al área privada")).toBeVisible();
  await page.getByRole("button", { name: "Añadir profesional sin cuenta" }).click();
  await expect(page.getByRole("dialog").locator('datalist option[value="Técnico de gas"]')).toHaveCount(1);
  await page.getByRole("dialog").getByRole("button", { name: "Cancelar" }).click();
  await page.goto("/#/admin/projects/7");
  await page.getByLabel("Asignar profesional").selectOption("profile:8");
  await page.getByRole("button", { name: "Añadir", exact: true }).click();
  await expect(page.getByRole("button", { name: "Quitar a Luis" })).toBeVisible();
  await page.getByRole("button", { name: "Quitar a Luis" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Quitar", exact: true }).click();
  await expect(page.getByRole("button", { name: "Quitar a Luis" })).toHaveCount(0);
});
