import type { Pool } from "pg";
import type { ProfessionalProfile } from "@reformapro/domain";
import type { ProfessionalProfileStore } from "../../application/use-cases/professional-profile.use-cases.js";

type ProfileRow = Omit<ProfessionalProfile, "id" | "createdAt"> & { id: string; created_at: Date };
const map = (row: ProfileRow): ProfessionalProfile => ({
  id: Number(row.id), nombre: row.nombre, profesion: row.profesion, email: row.email,
  telefono: row.telefono, createdAt: new Date(row.created_at),
});

export class PostgresProfessionalProfileStore implements ProfessionalProfileStore {
  constructor(private readonly db: Pool) {}
  async list() {
    const { rows } = await this.db.query<ProfileRow>("SELECT * FROM professional_profiles WHERE user_id IS NULL ORDER BY lower(nombre),id");
    return rows.map(map);
  }
  async find(id: number) {
    const { rows } = await this.db.query<ProfileRow>("SELECT * FROM professional_profiles WHERE id=$1 AND user_id IS NULL", [id]);
    return rows[0] ? map(rows[0]) : null;
  }
  async create(profile: Omit<ProfessionalProfile, "id" | "createdAt">, customTradeKey: string | null) {
    const { rows } = await this.db.query<ProfileRow>(`WITH trade AS (
      INSERT INTO professional_trades(trade_key,name)
      SELECT $5::text,$2::text WHERE $5 IS NOT NULL
      ON CONFLICT(trade_key) DO UPDATE SET name=professional_trades.name RETURNING name
    )
    INSERT INTO professional_profiles(nombre,profesion,email,telefono)
    VALUES($1,COALESCE((SELECT name FROM trade),$2),$3,$4) RETURNING *`,
    [profile.nombre, profile.profesion, profile.email, profile.telefono, customTradeKey]);
    return map(rows[0]!);
  }
}

export class MemoryProfessionalProfileStore implements ProfessionalProfileStore {
  private readonly profiles = new Map<number, ProfessionalProfile>();
  private readonly trades = new Map<string, string>();
  async list() { return [...this.profiles.values()].sort((a, b) => a.nombre.localeCompare(b.nombre, "es")); }
  async find(id: number) { return this.profiles.get(id) ?? null; }
  async create(input: Omit<ProfessionalProfile, "id" | "createdAt">, customTradeKey: string | null) {
    const profesion = customTradeKey ? this.trades.get(customTradeKey) ?? input.profesion : input.profesion;
    if (customTradeKey) this.trades.set(customTradeKey, profesion);
    const profile = { ...input, profesion, id: this.profiles.size + 1, createdAt: new Date() };
    this.profiles.set(profile.id, profile);
    return profile;
  }
}
