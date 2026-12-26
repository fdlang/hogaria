import { describe, expect, it } from "vitest";
import { Email } from "@reformapro/domain/value-objects";
import { ForbiddenError, ValidationError } from "@reformapro/domain/errors";
import { InMemoryCatalogRepository, InMemoryUserRepository } from "../../infrastructure/database/inMemoryRepositories.js";
import { CatalogUseCases } from "./catalog.use-cases.js";
import type { ICatalogRepository } from "@reformapro/domain/repositories";

const hasher = { hash: async () => "hash", verify: async () => true };
const input = { reference: "DEM-900", category: "Demoliciones", description: "Partida de prueba", unit: "ud" as const, salePrice: 125, vatRate: 21 };
const traceable = {
  ...input,
  evidence: { sourceName: "Tarifa proveedor", sourceUrl: null, priceDate: "2026-10-10", validFrom: "2026-10-10", validUntil: "2027-01-10" },
};

async function setup() {
  const users = new InMemoryUserRepository(hasher);
  const admin = await users.save({ id: 0, email: Email.of("admin@hogaria.test"), nombre: "Admin", rol: "admin", activo: true, createdAt: new Date() });
  const client = await users.save({ id: 0, email: Email.of("client@hogaria.test"), nombre: "Client", rol: "cliente", activo: true, createdAt: new Date() });
  return { admin, client, catalog: new CatalogUseCases(users, new InMemoryCatalogRepository()) };
}

describe("CatalogUseCases — administración exclusiva", () => {
  it("lists categories independently of the current page and respects archived visibility", async () => {
    const { admin, client, catalog } = await setup();
    await catalog.create(admin.id, input);
    const late = await catalog.create(admin.id, { ...input, reference: "ZZZ-001", category: "Ventilación" });
    const page = await catalog.search(admin.id, { page: 0, limit: 1, search: "", includeInactive: true });
    expect(page.items.map(row => row.category)).toEqual(["Demoliciones"]);
    await expect(catalog.categories(admin.id, true, false)).resolves.toEqual(["Demoliciones", "Ventilación"]);
    await catalog.archive(admin.id, late.id, late.updatedAt.toISOString());
    await expect(catalog.categories(admin.id, true, false)).resolves.toEqual(["Demoliciones"]);
    await expect(catalog.categories(admin.id, true, true)).resolves.toEqual(["Demoliciones", "Ventilación"]);
    await expect(catalog.categories(client.id, true, true)).rejects.toBeInstanceOf(ForbiddenError);
  });
  it("rechaza a usuarios que no son administradores", async () => {
    const { client, catalog } = await setup();
    await expect(catalog.create(client.id, input)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(catalog.list(client.id)).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("crea pendiente, valida y archiva sin eliminar el registro histórico", async () => {
    const { admin, catalog } = await setup();
    const item = await catalog.create(admin.id, traceable);
    expect(item.reviewStatus).toBe("pending_review");
    expect(await catalog.list(admin.id)).toHaveLength(0);
    const verified = await catalog.update(admin.id, item.id, { reviewStatus: "verified", expectedUpdatedAt: item.updatedAt.toISOString() });
    expect(verified.active).toBe(true);
    expect((await catalog.list(admin.id)).map(row => row.reference)).toContain("DEM-900");
    await catalog.archive(admin.id, item.id, verified.updatedAt.toISOString());
    expect(await catalog.list(admin.id)).toHaveLength(0);
    expect((await catalog.list(admin.id, true))[0]?.active).toBe(false);
  });

  it("bloquea la activación sin trazabilidad, vigencia o precio positivo", async () => {
    const { admin, catalog } = await setup();
    const item = await catalog.create(admin.id, input);
    await expect(catalog.update(admin.id, item.id, { reviewStatus: "verified", expectedUpdatedAt: item.updatedAt.toISOString() })).rejects.toThrow("no puede activarse");
  });

  it("rechaza tipos de IVA fuera de la política fiscal vigente", async () => {
    const { admin, catalog } = await setup();
    await expect(catalog.create(admin.id, { ...input, vatRate: 17 })).rejects.toThrow("IVA");
  });

  it("rechaza cuerpos con tipos inválidos sin convertirlos en errores internos", async () => {
    const { admin, catalog } = await setup();
    await expect(catalog.create(admin.id, { ...input, reference: 1 })).rejects.toBeInstanceOf(ValidationError);
    await expect(catalog.create(admin.id, { ...input, searchTerms: "ducha" })).rejects.toBeInstanceOf(ValidationError);
    await expect(catalog.create(admin.id, { ...input, costComposition: { labor: [{}], materials: [], auxiliaries: [] } })).rejects.toBeInstanceOf(ValidationError);
  });

  it("usa reviewStatus como único contrato para activar o archivar", async () => {
    const { admin, catalog } = await setup();
    const item = await catalog.create(admin.id, traceable);
    await expect(catalog.update(admin.id, item.id, { active: true, expectedUpdatedAt: item.updatedAt.toISOString() })).rejects.toBeInstanceOf(ValidationError);
  });

  it("rechaza costes sin fuente y fecha de contraste", async () => {
    const { admin, catalog } = await setup();
    await expect(catalog.create(admin.id, {
      ...input,
      costBreakdown: { laborCost: 75.76, materialCost: null, auxiliaryCost: null, overheadPercent: null, targetMarginPercent: null },
    })).rejects.toThrow("fuente y fecha");
  });

  it("normaliza sinónimos y conserva la evidencia del coste", async () => {
    const { admin, catalog } = await setup();
    const item = await catalog.create(admin.id, {
      ...input,
      costBreakdown: { laborCost: 75.76, materialCost: 2.55, auxiliaryCost: null, overheadPercent: 13, targetMarginPercent: 20 },
      evidence: { sourceName: " CYPE ", sourceUrl: "https://example.test/precio", priceDate: "2026-10-10", validFrom: "2026-10-10", validUntil: null },
      searchTerms: [" Plato de ducha ", "plato de ducha"],
    });
    expect(item.evidence.sourceName).toBe("CYPE");
    expect(item.searchTerms).toEqual(["plato de ducha"]);
  });

  it("calcula el precio de una partida descompuesta sin confiar en totales del cliente", async () => {
    const { admin, catalog } = await setup();
    const item = await catalog.create(admin.id, {
      ...traceable, salePrice: 1, pricingMode: "decomposed", tariffZone: "Madrid",
      costComposition: {
        labor: [{ trade: "Oficial", performanceHoursPerUnit: 2, hourlyCost: 25 }],
        materials: [{ description: "Material", unit: "kg", quantityPerUnit: 3, unitCost: 10 }],
        auxiliaries: [{ description: "Herramienta", amountPerUnit: 5 }],
      },
      costBreakdown: { laborCost: 999, materialCost: 999, auxiliaryCost: 999, overheadPercent: 10, targetMarginPercent: 20 },
    });
    expect(item.costBreakdown).toEqual({ laborCost: 50, materialCost: 30, auxiliaryCost: 5, overheadPercent: 10, targetMarginPercent: 20 });
    expect(item.salePrice).toBe(116.88);
    expect(item.priceVersion).toBe(1);
    const revised = await catalog.update(admin.id, item.id, {
      costBreakdown: { ...item.costBreakdown, overheadPercent: 12 }, expectedUpdatedAt: item.updatedAt.toISOString(),
    });
    expect(revised.priceVersion).toBe(2);
    expect(revised.salePrice).toBe(119);
  });

  it("updates only explicitly supplied fields after normalization", async () => {
    const users = new InMemoryUserRepository(hasher);
    const admin = await users.save({ id: 0, email: Email.of("patch@hogaria.test"), nombre: "Admin", rol: "admin", activo: true, createdAt: new Date() });
    const stored = {
      id: 7, ...traceable, active: true, reviewStatus: "verified" as const,
      replacementReference: null, reviewNote: null, itemType: "simple" as const,
      costBreakdown: { laborCost: null, materialCost: null, auxiliaryCost: null, overheadPercent: null, targetMarginPercent: null },
      searchTerms: [], createdAt: new Date(), updatedAt: new Date(),
    };
    let received: Record<string, unknown> | undefined;
    const repository = {
      findById: async () => stored,
      findByReference: async () => null,
      update: async (_id: number, changes: Record<string, unknown>) => { received = changes; return { ...stored, ...changes }; },
    } as unknown as ICatalogRepository;

    await new CatalogUseCases(users, repository).update(admin.id, stored.id, { description: "  Nueva partida  ", expectedUpdatedAt: stored.updatedAt.toISOString() });
    expect(received).toEqual({ description: "Nueva partida" });
  });

  it("rechaza una edición basada en una versión obsoleta", async () => {
    const { admin, catalog } = await setup();
    const item = await catalog.create(admin.id, traceable);
    const revised = await catalog.update(admin.id, item.id, { description: "Primera edición", expectedUpdatedAt: item.updatedAt.toISOString() });
    await expect(catalog.update(admin.id, item.id, { description: "Edición atrasada", expectedUpdatedAt: item.updatedAt.toISOString() })).rejects.toThrow("ha cambiado");
    expect(revised.description).toBe("Primera edición");
  });

  it("rechaza una edición basada en una versión obsoleta", async () => {
    const { admin, catalog } = await setup();
    const item = await catalog.create(admin.id, traceable);
    const revised = await catalog.update(admin.id, item.id, { description: "Primera edición", expectedUpdatedAt: item.updatedAt.toISOString() });
    await expect(catalog.update(admin.id, item.id, { description: "Edición atrasada", expectedUpdatedAt: item.updatedAt.toISOString() })).rejects.toThrow("ha cambiado");
    expect(revised.description).toBe("Primera edición");
  });

  it("searches verified items with bounded pagination without exposing inactive rows", async () => {
    const { admin, catalog } = await setup();
    const first = await catalog.create(admin.id, { ...traceable, reference: "FON-901", description: "Instalación de lavabo", searchTerms: ["grifo baño"] });
    const second = await catalog.create(admin.id, { ...traceable, reference: "FON-902", description: "Instalación de ducha" });
    await catalog.update(admin.id, first.id, { reviewStatus: "verified", expectedUpdatedAt: first.updatedAt.toISOString() });
    const verifiedSecond = await catalog.update(admin.id, second.id, { reviewStatus: "verified", expectedUpdatedAt: second.updatedAt.toISOString() });
    await catalog.archive(admin.id, second.id, verifiedSecond.updatedAt.toISOString());

    const result = await catalog.search(admin.id, { search: "lavabo", category: "", page: 0, limit: 12 });

    expect(result.total).toBe(1);
    expect(result.items.map(item => item.reference)).toEqual(["FON-901"]);

    const administrative = await catalog.search(admin.id, { search: "", page: 0, limit: 12, includeInactive: true });
    expect(administrative.items.map(item => item.reference)).toEqual(["FON-901"]);
    const withArchived = await catalog.search(admin.id, { search: "", page: 0, limit: 12, includeInactive: true, includeArchived: true });
    expect(withArchived.items.map(item => item.reference).sort()).toEqual(["FON-901", "FON-902"]);
  });

  it("rechaza paginación no segura y referencias mal formadas", async () => {
    const { admin, catalog } = await setup();
    await expect(catalog.search(admin.id, { search: "", page: Number.MAX_SAFE_INTEGER, limit: 50 })).rejects.toBeInstanceOf(ValidationError);
    await expect(catalog.search(admin.id, { search: "", page: 0, limit: 12, references: ["../../etc"] })).rejects.toBeInstanceOf(ValidationError);
  });
});
