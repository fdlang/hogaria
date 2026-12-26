import { PGlite } from "@electric-sql/pglite";
import type { Pool } from "pg";
import { expect, it } from "vitest";
import { applyMigrations } from "../../../scripts/migrations.mjs";
import { PostgresProfessionalProfileStore } from "./professionalProfileStore.js";

it("reuses the persisted name of a custom trade and preserves standard trades", async () => {
  const database = new PGlite();
  try {
    await applyMigrations({ query: async (sql: string, params?: unknown[]) => {
      if (!params && sql.split(";").length > 2) {
        await database.exec(sql);
        return { rows: [] };
      }
      return database.query(sql, params);
    } });
    const store = new PostgresProfessionalProfileStore(database as unknown as Pool);
    const contact = { email: null, telefono: null };
    const first = await store.create({ ...contact, nombre: "Ana", profesion: "Técnico de gas" }, "tecnico de gas");
    const second = await store.create({ ...contact, nombre: "Luis", profesion: "TECNICO DE GAS" }, "tecnico de gas");
    const standard = await store.create({ ...contact, nombre: "Eva", profesion: "albanil" }, null);
    expect(second.profesion).toBe(first.profesion);
    expect(standard.profesion).toBe("albanil");
    expect((await database.query("SELECT name FROM professional_trades")).rows).toEqual([{ name: "Técnico de gas" }]);
  } finally { await database.close(); }
});
