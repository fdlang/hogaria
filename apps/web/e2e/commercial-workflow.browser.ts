import { test, expect, type Page } from "@playwright/test";
import { validPdf } from "./pdf-fixture";
async function authenticated(page: Page, role: string) {
  await page.addInitScript(() => sessionStorage.setItem("rp_token", "test"));
  await page.route("**/api/**", route => {
    const path = new URL(route.request().url()).pathname;
    return route.fulfill({json:path === "/api/auth/me" ? {id:2,nombre:"Prueba",email:"test@example.es",rol:role,activo:true} : []});
  });
}
const line = {id:"line",categoria:"Obra",descripcion:"Ampliación de iluminación",cantidad:1,unidad:"global",precioVentaUnitario:100,descuento:0,iva:21};
const proposal = {titulo:"Propuesta",validezDias:30,condicionesPago:"A la entrega",garantia:"",notasCliente:"",partidas:[line],totalSinIva:100,totalIva:21,totalConIva:121,enviadoAt:"2026-09-01",expiresAt:"2026-10-01",firmadoAt:null,hash:null};
const estimate = {id:1,numero:"HOG-001",clienteNombre:"Cliente Hogaria",titulo:"Propuesta",estado:"enviado",versionActual:2,motivoRechazo:null,createdAt:"2026-09-01",updatedAt:"2026-09-01",propuesta:proposal};

test("request conversion opens an existing opportunity without creating a duplicate", async ({page}) => {
  await authenticated(page,"admin");
  await page.route("**/api/solicitudes?*", route => route.fulfill({json:{items:[{id:3,nombre:"Solicitud prueba",email:"cliente@test.es",telefono:"614786341",tipo:"Baño",descripcion:"Reforma del baño completo",estado:"pendiente",fecha:"2026-09-01",ip:"127.0.0.1"}],total:1,page:1,limit:20,pages:1}}));
  let converted = false;
  await page.route("**/api/solicitudes/3/opportunity", route => { converted = true; expect(route.request().postDataJSON()).toEqual({direccion:"Calle Madrid 1"}); return route.fulfill({json:{id:9}}); });
  await page.route("**/api/opportunities*", route => route.fulfill({json:{items:[{id:9,clienteId:null,nombre:"Solicitud prueba",direccion:"Calle Madrid 1",tipo:"Baño",descripcion:"Reforma del baño completo",updatedAt:"2026-10-07T10:00:00.000Z"}],total:1,page:1,limit:20,pages:1}}));
  await page.goto("/admin/solicitudes");
  await page.getByRole("button",{name:"Ver",exact:true}).click();
  await page.getByLabel("Dirección de la obra").fill("Calle Madrid 1");
  await page.getByRole("button",{name:"Crear o abrir oportunidad"}).click();
  const selection = page.locator(".sales-opportunity-selection");
  await expect(selection.getByText("Solicitud prueba", { exact: true })).toBeVisible();
  await expect(selection.getByText("Calle Madrid 1", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Continuar con esta oportunidad" })).toBeVisible();
  expect(converted).toBe(true);
});
test("admin searches paginated opportunities and preserves the edited version", async ({page}) => {
  await authenticated(page,"admin");
  const revision = "2026-10-07T10:00:00.000Z";
  const item = {id:22,clienteId:2,nombre:"Cocina",email:null,telefono:null,direccion:"Calle Mayor 2",tipo:"Integral",descripcion:"Reforma",estado:"nueva",fechaVisita:null,notasInternas:"",createdAt:revision,updatedAt:revision};
  await page.route("**/api/users**", route => route.fulfill({json:[{id:2,nombre:"Cliente",email:"cliente@test.es",rol:"cliente",activo:true,createdAt:revision}]}));
  await page.route("**/api/estimates**", route => route.fulfill({json:[]}));
  await page.route("**/api/catalog", route => route.fulfill({json:[]}));
  await page.route("**/api/opportunities**", route => {
    const url = new URL(route.request().url());
    const matches = url.searchParams.get("search") === "cocina";
    return route.fulfill({json:{items:matches?[item]:[],total:matches?1:0,page:1,limit:20,pages:1}});
  });
  let updateBody: Record<string, unknown> | null = null;
  await page.route("**/api/opportunities/22", route => {
    updateBody = route.request().postDataJSON() as Record<string, unknown>;
    return route.fulfill({json:{...item,nombre:String(updateBody.nombre)}});
  });

  await page.goto("/admin/budgets");
  await page.getByRole("button",{name:"Nuevo presupuesto"}).click();
  await page.getByLabel("Buscar oportunidad").fill("cocina");
  await expect(page.getByText("1 oportunidades · página 1 de 1")).toBeVisible();
  await page.getByLabel("Continuar una oportunidad existente").selectOption("22");
  await page.getByRole("button", { name: "Editar datos" }).click();
  await page.getByLabel("Nombre de la oportunidad *",{exact:true}).fill("Cocina actualizada");
  await page.getByRole("button",{name:"Guardar cambios y continuar",exact:true}).click();

  expect(updateBody).toMatchObject({nombre:"Cocina actualizada",expectedUpdatedAt:revision});
});
test("client can inspect and download a published historical version", async ({page}) => {
  await authenticated(page,"cliente");
  await page.route("**/api/estimates?*",route => route.fulfill({json:[estimate]}));
  await page.route("**/api/estimates/1/history",route => route.fulfill({json:[{...estimate,versionActual:1,estado:"sustituido"}]}));
  await page.route("**/api/estimates/1/pdf?version=1",route => route.fulfill({contentType:"application/pdf",body:validPdf}));
  await page.goto("/cliente/budgets");
  await page.getByRole("button",{name:/Ver propuesta/}).click();
  await page.getByRole("button",{name:"Ver histórico de versiones"}).click();
  await page.getByRole("button",{name:"Versión 1",exact:true}).click();
  const region = page.getByRole("region",{name:"Histórico de versiones"});
  const download = page.waitForEvent("download", event =>
    event.suggestedFilename().includes("v1.pdf"),
  );
  await region.getByRole("button",{name:"Descargar PDF"}).click();
  expect((await download).suggestedFilename()).toContain("v1.pdf");
});
test("client pagination searches beyond the current page", async ({page}) => {
  await authenticated(page,"cliente");
  await page.route("**/api/estimates?*",route => {
    const url = new URL(route.request().url());
    const searching = url.searchParams.get("search");
    const second = url.searchParams.get("page")==="2";
    return route.fulfill({json:searching ? [{...estimate,id:51,titulo:"Reforma lejana"}] : second ? [{...estimate,id:21,titulo:"Página segunda"}] : Array.from({length:21},(_,i)=>({...estimate,id:i+1,numero:`HOG-${i+1}`}))});
  });
  await page.goto("/cliente/budgets");
  await expect(page.getByText("20 propuestas en esta página", { exact: true })).toBeVisible();
  await page.getByRole("button",{name:"Siguiente",exact:true}).click();
  await expect(page.getByText("Página segunda",{exact:true})).toBeVisible();
  await page.getByLabel("Buscar presupuestos").fill("Reforma lejana");
  await expect(page.getByText("Reforma lejana",{exact:true})).toBeVisible();
});
test("client explicitly approves a change and sees the updated project amount", async ({page}) => {
  await page.setViewportSize({width:390,height:850});
  await authenticated(page,"cliente");
  let approved = false;
  const project = {id:1,estimateId:1,nombre:"Obra",descripcion:"",clienteId:2,direccion:"Madrid",tipo:"Reforma",estado:"en_curso",progreso:10,presupuesto:100,fechaInicio:"2026-09-01",fechaFinPrevista:"2026-10-01",profesionalesAsignados:[{userId:9,profesion:"carpintero"}],hitos:[]};
  await page.route("**/api/projects/1",route => route.fulfill({json:{
    ...project,
    presupuesto:approved?200:100,
    financialSummary: approved
      ? {baseAmount:200,vatAmount:42,totalAmount:242,vatBreakdown:[{rate:21,baseAmount:200,vatAmount:42,totalAmount:242}]}
      : {baseAmount:100,vatAmount:21,totalAmount:121,vatBreakdown:[{rate:21,baseAmount:100,vatAmount:21,totalAmount:121}]},
  }}));
  await page.route("**/api/projects/1/change-orders",route => route.fulfill({json:[{id:7,revision:approved?2:1,numero:"OC-7",estado:approved?"aprobado":"enviado",propuesta:proposal}]}));
  await page.route("**/api/projects/1/change-orders/7/transition",route => {expect(route.request().postDataJSON()).toEqual({estado:"aprobado",password:"Password12345",revision:1});approved=true;return route.fulfill({json:{id:7,estado:"aprobado"}});});
  await page.goto("/cliente/projects/1");
  await expect(page.getByRole("heading", { name: /Equipo/ })).toHaveCount(0);
  await expect(page.getByText("121,00 €",{exact:true})).toBeVisible();
  await page.getByRole("button",{name:"Revisar decisión"}).click();
  await expect(page.getByRole("button",{name:"Aceptar ampliación"})).toBeDisabled();
  await page.getByLabel("Confirma tu contraseña").fill("Password12345");
  await page.getByRole("button",{name:"Aceptar ampliación"}).click();
  await expect(page.getByText("OC-7 · ampliación · aprobado",{exact:true})).toBeVisible();
  await expect(page.getByText("242,00 €",{exact:true})).toBeVisible();
  expect(approved).toBe(true);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
});
