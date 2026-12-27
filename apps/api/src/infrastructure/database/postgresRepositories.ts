import pg from "pg";
import { AuditEntry, CatalogItem, ChangeOrder, Estimate, EstimateDraft, EstimateVersion, Opportunity, OpportunityStatus, Project, User, UserRole } from "@reformapro/domain/entities";
import { Email, Money, Percentage } from "@reformapro/domain/value-objects";
import { IAuditRepository, ICatalogRepository, IChangeOrderRepository, IEstimateRepository, IOpportunityRepository, IProjectRepository, IUserRepository } from "@reformapro/domain/repositories";
import { NotFoundError, ConflictError, ValidationError } from "@reformapro/domain/errors";
import type { PasswordHasher } from "./inMemoryRepositories.js";
import type { ProjectFile, IFileRepository } from "../../application/use-cases/file.use-cases.js";
import type { IProfessionalDocumentRepository, ProfessionalDocument } from "../../application/use-cases/professional-document.use-cases.js";
import type { ISolicitudRepository } from "../../application/use-cases/solicitud.use-cases.js";
import { applyApprovedScopeDeduction, calculateContractProgress, canChangeProjectScope, createContractMilestones, createFiscalSnapshot, mergeContractMilestones, scopeDeductionViolation } from "@reformapro/domain";

type Row = Record<string, any>;
const LOGIN_DUMMY_HASH = "$2a$12$86OJUCQ24qCL8ZbIgPWwc.qmeldCwtoTkqEWKfbbxEIc0sX7XvWhu";
const date = (value: string | Date) => new Date(value);
const projectPayload = (p: Project) => ({ ...p, progreso: p.progreso.value, presupuesto: p.presupuesto.amount, fiscalSnapshots: p.fiscalSnapshots?.map(snapshot => ({ ...snapshot, capturedAt: snapshot.capturedAt.toISOString() })), fechaInicio: p.fechaInicio?.toISOString() ?? null, fechaFinPrevista: p.fechaFinPrevista?.toISOString() ?? null, archivedAt: p.archivedAt?.toISOString() ?? null, createdAt: p.createdAt.toISOString(), hitos: p.hitos.map(h => ({ ...h, fecha: h.fecha.toISOString() })) });
const restoreProject = (id: number, p: any): Project => ({ ...p, id, progreso: Percentage.of(p.progreso), presupuesto: Money.of(p.presupuesto), fiscalSnapshots: Array.isArray(p.fiscalSnapshots) ? p.fiscalSnapshots.map((snapshot: any) => ({ ...snapshot, capturedAt: date(snapshot.capturedAt) })) : undefined, fechaInicio: p.fechaInicio ? date(p.fechaInicio) : null, fechaFinPrevista: p.fechaFinPrevista ? date(p.fechaFinPrevista) : null, archivedAt: p.archivedAt ? date(p.archivedAt) : null, archiveReason: p.archiveReason ?? null, createdAt: date(p.createdAt), hitos: p.hitos.map((h: any) => ({ ...h, fecha: date(h.fecha) })) });

export class PostgresUserRepository implements IUserRepository {
  constructor(private readonly pool: pg.Pool | pg.PoolClient, private readonly hasher: PasswordHasher) {}
  private map(r: Row): User { return { id: Number(r.id), email: Email.of(r.email), nombre: r.nombre, rol: r.rol as UserRole, activo: r.activo, accountStatus: r.account_status ?? (r.activo ? "active" : "pending_activation"), sessionVersion: Number(r.session_version ?? 0), createdAt: date(r.created_at), ...(r.profesion ? { profesion: r.profesion } : {}), ...(r.telefono ? { telefono: r.telefono } : {}) }; }
  async findById(id: number) { const r = await this.pool.query("SELECT * FROM users WHERE id=$1", [id]); return r.rows[0] ? this.map(r.rows[0]) : null; }
  async findByEmail(email: string) { const r = await this.pool.query("SELECT * FROM users WHERE lower(email)=lower($1)", [email]); return r.rows[0] ? this.map(r.rows[0]) : null; }
  async findAll() { return (await this.pool.query("SELECT * FROM users ORDER BY id")).rows.map(r => this.map(r)); }
  async findByRole(role: UserRole) { return (await this.pool.query("SELECT * FROM users WHERE rol=$1 ORDER BY id", [role])).rows.map(r => this.map(r)); }
  async findPage(query: import("@reformapro/domain/repositories").UserPageQuery) {
    const values: unknown[] = [];
    const where: string[] = [];
    const add = (value: unknown) => { values.push(value); return `$${values.length}`; };
    if (query.role) where.push(`rol=${add(query.role)}`);
    if (query.status === "current") where.push("COALESCE(account_status,CASE WHEN activo THEN 'active' ELSE 'pending_activation' END)<>'archived'");
    else if (query.status && query.status !== "all") where.push(`COALESCE(account_status,CASE WHEN activo THEN 'active' ELSE 'pending_activation' END)=${add(query.status)}`);
    if (query.search) { const term = add(`%${query.search}%`); where.push(`(nombre ILIKE ${term} OR email ILIKE ${term})`); }
    const clause = where.length ? `WHERE ${where.join(" AND ")}` : "";
    const count = await this.pool.query(`SELECT COUNT(*)::int AS total FROM users ${clause}`, values);
    const offset = add((query.page - 1) * query.limit);
    const limit = add(query.limit);
    const rows = await this.pool.query(`SELECT * FROM users ${clause} ORDER BY id DESC OFFSET ${offset} LIMIT ${limit}`, values);
    const total = Number(count.rows[0]?.total ?? 0);
    return { items: rows.rows.map(row => this.map(row)), total, page: query.page, limit: query.limit, pages: Math.max(1, Math.ceil(total / query.limit)) };
  }
  async save(user: User, passwordHash = "") { try { const r = await this.pool.query("INSERT INTO users(email,nombre,rol,profesion,telefono,activo,account_status,password_hash,created_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *", [user.email.value,user.nombre,user.rol,user.profesion ?? null,user.telefono ?? null,user.activo,user.accountStatus ?? (user.activo ? "active" : "pending_activation"),passwordHash,user.createdAt]); return this.map(r.rows[0]); } catch (error) { if ((error as { code?: string }).code === "23505") throw new ConflictError("Ya existe un usuario con ese email"); throw error; } }
  async update(id: number, changes: Partial<Omit<User,"id"|"createdAt">>, passwordHash?: string) {
    const ownsConnection = !("release" in this.pool);
    const client = ownsConnection ? await (this.pool as pg.Pool).connect() : this.pool as pg.PoolClient;
    try {
      if (ownsConnection) await client.query("BEGIN");
      // Serialize administrator changes, including concurrent deactivations.
      await client.query("SELECT pg_advisory_xact_lock(48127, 1)");
      const found = await client.query("SELECT * FROM users WHERE id=$1 FOR UPDATE", [id]);
      if (!found.rows[0]) throw new NotFoundError("Usuario");
      const current = this.map(found.rows[0]);
      const next = { ...current, ...changes };
      if (changes.accountStatus) next.activo = changes.accountStatus === "active";
      else if (changes.activo !== undefined) next.accountStatus = changes.activo ? "active" : "archived";
      if (current.rol === "admin" && current.activo && (!next.activo || next.rol !== "admin")) {
        const other = await client.query("SELECT id FROM users WHERE rol='admin' AND activo=true AND id<>$1 LIMIT 1", [id]);
        if (!other.rows.length) throw new ConflictError("Debe quedar un administrador activo");
      }
      const revokeSessions = changes.activo === false || passwordHash !== undefined || changes.rol !== undefined;
      const result = await client.query("UPDATE users SET nombre=$2,rol=$3,profesion=$4,telefono=$5,activo=$6,account_status=$7,password_hash=COALESCE($8,password_hash),session_version=session_version+$9 WHERE id=$1 RETURNING *", [id,next.nombre,next.rol,next.profesion ?? null,next.telefono ?? null,next.activo,next.accountStatus ?? (next.activo ? "active" : "archived"),passwordHash ?? null,revokeSessions ? 1 : 0]);
      if (changes.activo === false || passwordHash !== undefined || changes.rol !== undefined) await client.query("DELETE FROM account_activation_tokens WHERE user_id=$1", [id]);
      if (ownsConnection) await client.query("COMMIT");
      return this.map(result.rows[0]);
    } catch (error) {
      if (ownsConnection) await client.query("ROLLBACK");
      throw error;
    } finally { if (ownsConnection) client.release(); }
  }
  async delete(id: number) { await this.pool.query("DELETE FROM users WHERE id=$1", [id]); }
  async verifyPassword(email: string, plaintext: string) { const r = await this.pool.query("SELECT * FROM users WHERE lower(email)=lower($1)", [email]); const valid=await this.hasher.verify(plaintext,r.rows[0]?.password_hash||LOGIN_DUMMY_HASH);if(!r.rows[0]||!valid)return null;return this.map(r.rows[0]); }
  async updatePassword(id: number, hash: string) { await this.update(id, {}, hash); }
  async revokeSessions(id: number) {
    const result = await this.pool.query("UPDATE users SET session_version=session_version+1 WHERE id=$1 RETURNING id", [id]);
    if (!result.rows[0]) throw new NotFoundError("Usuario");
  }
}

export class PostgresProjectRepository implements IProjectRepository {
  constructor(private readonly pool: pg.Pool | pg.PoolClient) {} private map(r: Row) { return restoreProject(Number(r.id), r.payload); }
  async findById(id:number){const r=await this.pool.query("SELECT * FROM projects WHERE id=$1",[id]);return r.rows[0]?this.map(r.rows[0]):null} async findByClient(id:number){return(await this.pool.query("SELECT * FROM projects WHERE cliente_id=$1 AND COALESCE(payload->>'archivedAt','')=''",[id])).rows.map(r=>this.map(r))} async findByProfesional(id:number){return(await this.pool.query("SELECT * FROM projects WHERE COALESCE(payload->>'archivedAt','')='' AND payload->'profesionalesAsignados' @> $1::jsonb",[JSON.stringify([{userId:id}])])).rows.map(r=>this.map(r))} async findAll(){return(await this.pool.query("SELECT * FROM projects ORDER BY id")).rows.map(r=>this.map(r))}
  async findPage(query: import("@reformapro/domain/repositories").ProjectPageQuery) { const values:unknown[]=[];const where:string[]=[];const add=(value:unknown)=>{values.push(value);return `$${values.length}`;};if(query.clientId!==undefined)where.push(`cliente_id=${add(query.clientId)}`);if(query.professionalId!==undefined)where.push(`payload->'profesionalesAsignados' @> ${add(JSON.stringify([{userId:query.professionalId}]))}::jsonb`);if(query.clientId!==undefined||query.professionalId!==undefined)where.push(`COALESCE(payload->>'archivedAt','')=''`);if(query.status&&query.status!=="all")where.push(query.status==="archivado"?`COALESCE(payload->>'archivedAt','')<>''`:`COALESCE(payload->>'archivedAt','')='' AND payload->>'estado'=${add(query.status)}`);if(query.search){const term=add(`%${query.search}%`);where.push(`(payload->>'nombre' ILIKE ${term} OR payload->>'direccion' ILIKE ${term})`);}const clause=where.length?`WHERE ${where.join(" AND ")}`:"";const count=await this.pool.query(`SELECT COUNT(*)::int AS total FROM projects ${clause}`,values);const offset=add((query.page-1)*query.limit);const limit=add(query.limit);const rows=await this.pool.query(`SELECT * FROM projects ${clause} ORDER BY id DESC OFFSET ${offset} LIMIT ${limit}`,values);const total=Number(count.rows[0]?.total??0);return {items:rows.rows.map(row=>this.map(row)),total,page:query.page,limit:query.limit,pages:Math.max(1,Math.ceil(total/query.limit))};}
  async save(p:Project){const r=await this.pool.query("INSERT INTO projects(cliente_id,estimate_id,payload) VALUES($1,$2,$3) RETURNING *",[p.clienteId,p.estimateId,projectPayload(p)]);return this.map(r.rows[0])}
  async saveHistorical(project: Project & { historicalImportKey: string }) {
    const inserted = await this.pool.query(
      "INSERT INTO projects(historical_import_key,payload) VALUES($1,$2) ON CONFLICT(historical_import_key) DO NOTHING RETURNING *",
      [project.historicalImportKey, projectPayload(project)],
    );
    if (inserted.rows[0]) return this.map(inserted.rows[0]);
    const existing = await this.pool.query("SELECT * FROM projects WHERE historical_import_key=$1", [project.historicalImportKey]);
    if (!existing.rows[0]) throw new ConflictError("No se pudo recuperar la obra histórica");
    return this.map(existing.rows[0]);
  }
  async update(id:number,c:Partial<Omit<Project,"id"|"createdAt">>,expectedRevision?:number){
    const old=await this.findById(id);if(!old)throw new NotFoundError("Proyecto");
    const revision=expectedRevision ?? old.revision ?? 0;
    const next={...old,...c,revision:revision+1};
    const r=await this.pool.query("UPDATE projects SET cliente_id=$2,payload=$3 WHERE id=$1 AND COALESCE((payload->>'revision')::int,0)=$4 RETURNING *",[id,next.clienteId,projectPayload(next),revision]);
    if(!r.rows[0])throw new ConflictError("La obra ha cambiado. Actualiza los datos antes de guardar.");
    return this.map(r.rows[0]);
  }
}

export class PostgresOpportunityRepository implements IOpportunityRepository {
  async fromSolicitud(id: number, input: Omit<Opportunity, "id" | "createdAt" | "updatedAt">) {
    const result = await this.pool.query(`WITH source AS (SELECT id FROM solicitudes WHERE id=$1 AND estado<>'rechazado' FOR UPDATE),
      inserted AS (INSERT INTO opportunities(solicitud_id,cliente_id,nombre,email,telefono,direccion,tipo,descripcion,estado,notas_internas)
      SELECT id,NULL,$2,$3,$4,$5,$6,$7,'nueva','' FROM source
      ON CONFLICT(solicitud_id) WHERE solicitud_id IS NOT NULL DO UPDATE SET solicitud_id=EXCLUDED.solicitud_id RETURNING *),
      contacted AS (UPDATE solicitudes SET estado='contactado' WHERE id IN (SELECT solicitud_id FROM inserted))
      SELECT * FROM inserted`, [id,input.nombre,input.email,input.telefono,input.direccion,input.tipo,input.descripcion]);
    if (!result.rows[0]) throw new ConflictError("La solicitud no está disponible para convertir");
    return this.map(result.rows[0]);
  }
  constructor(private readonly pool: pg.Pool | pg.PoolClient) {}
  private map(r: Row): Opportunity { return { id: Number(r.id), clienteId: r.cliente_id == null ? null : Number(r.cliente_id), nombre: r.nombre, email: r.email, telefono: r.telefono, direccion: r.direccion, tipo: r.tipo, descripcion: r.descripcion, estado: r.estado as OpportunityStatus, fechaVisita: r.fecha_visita ? date(r.fecha_visita) : null, notasInternas: r.notas_internas, createdAt: date(r.created_at), updatedAt: date(r.updated_at) }; }
  async findById(id: number) { const r = await this.pool.query("SELECT * FROM opportunities WHERE id=$1", [id]); return r.rows[0] ? this.map(r.rows[0]) : null; }
  async findAll(status?: OpportunityStatus) { const r = await this.pool.query(status ? "SELECT * FROM opportunities WHERE estado=$1 ORDER BY updated_at DESC" : "SELECT * FROM opportunities ORDER BY updated_at DESC", status ? [status] : []); return r.rows.map(row => this.map(row)); }
  async findPage(query: import("@reformapro/domain/repositories").OpportunityPageQuery) {
    const values: unknown[] = [];
    const where: string[] = [];
    const add = (value: unknown) => { values.push(value); return `$${values.length}`; };
    if (query.status && query.status !== "all") where.push(`estado=${add(query.status)}`);
    if (query.search.trim()) {
      const term = add(`%${query.search.trim()}%`);
      where.push(`(nombre ILIKE ${term} OR direccion ILIKE ${term} OR COALESCE(email,'') ILIKE ${term} OR COALESCE(telefono,'') ILIKE ${term})`);
    }
    const clause = where.length ? `WHERE ${where.join(" AND ")}` : "";
    const count = await this.pool.query(`SELECT COUNT(*)::int AS total FROM opportunities ${clause}`, values);
    const offset = add((query.page - 1) * query.limit);
    const limit = add(query.limit);
    const rows = await this.pool.query(`SELECT * FROM opportunities ${clause} ORDER BY updated_at DESC,id DESC OFFSET ${offset} LIMIT ${limit}`, values);
    const total = Number(count.rows[0]?.total ?? 0);
    return { items: rows.rows.map(row => this.map(row)), total, page: query.page, limit: query.limit, pages: Math.max(1, Math.ceil(total / query.limit)) };
  }
  async save(o: Omit<Opportunity, "id" | "createdAt" | "updatedAt">) { const r = await this.pool.query("INSERT INTO opportunities(cliente_id,nombre,email,telefono,direccion,tipo,descripcion,estado,fecha_visita,notas_internas) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *", [o.clienteId,o.nombre,o.email,o.telefono,o.direccion,o.tipo,o.descripcion,o.estado,o.fechaVisita,o.notasInternas]); return this.map(r.rows[0]); }
  async update(id: number, changes: Partial<Omit<Opportunity, "id" | "createdAt" | "updatedAt">>, expectedUpdatedAt?: Date) {
    const columns: Record<string, string> = { clienteId: "cliente_id", nombre: "nombre", email: "email", telefono: "telefono", direccion: "direccion", tipo: "tipo", descripcion: "descripcion", estado: "estado", fechaVisita: "fecha_visita", notasInternas: "notas_internas" };
    const entries = Object.entries(changes).filter(([, value]) => value !== undefined);
    if (!entries.length) { const current = await this.findById(id); if (!current) throw new NotFoundError("Oportunidad"); if (expectedUpdatedAt && current.updatedAt.getTime() !== expectedUpdatedAt.getTime()) throw new ConflictError("La oportunidad ha cambiado. Actualiza los datos antes de guardar."); return current; }
    const values: unknown[] = [id];
    const assignments = entries.map(([key, value]) => { values.push(value); return `${columns[key]}=$${values.length}`; });
    if (expectedUpdatedAt) values.push(expectedUpdatedAt);
    const expectedClause = expectedUpdatedAt ? ` AND date_trunc('milliseconds',updated_at)=$${values.length}` : "";
    const r = await this.pool.query(`UPDATE opportunities SET ${assignments.join(",")},updated_at=GREATEST(clock_timestamp(),updated_at + INTERVAL '1 millisecond') WHERE id=$1${expectedClause} RETURNING *`, values);
    if (!r.rows[0]) throw expectedUpdatedAt ? new ConflictError("La oportunidad ha cambiado. Actualiza los datos antes de guardar.") : new NotFoundError("Oportunidad");
    return this.map(r.rows[0]);
  }
}

export class PostgresCatalogRepository implements ICatalogRepository {
  async categories(includeInactive: boolean, includeArchived: boolean) {
    const result = await this.pool.query(`SELECT DISTINCT category FROM catalog_items WHERE
      ($1 AND ($2 OR review_status<>'archived')) OR
      (NOT $1 AND active=true AND review_status='verified' AND (valid_from IS NULL OR valid_from<=CURRENT_DATE)
        AND (valid_until IS NULL OR valid_until>=CURRENT_DATE))`, [includeInactive, includeArchived]);
    return result.rows.map(row => String(row.category));
  }
  constructor(private readonly pool: pg.Pool) {}
  private map(row: Row): CatalogItem {
    return {
      id: Number(row.id), reference: row.reference, category: row.category,
      description: row.description, unit: row.unit, salePrice: Number(row.sale_price),
      vatRate: Number(row.vat_rate), active: row.active,
      reviewStatus: row.review_status ?? (row.active ? "pending_review" : "archived"),
      replacementReference: row.replacement_reference ?? null,
      reviewNote: row.review_note ?? null,
      itemType: row.item_type ?? "simple",
      costBreakdown: {
        laborCost: row.labor_cost == null ? null : Number(row.labor_cost),
        materialCost: row.material_cost == null ? null : Number(row.material_cost),
        auxiliaryCost: row.auxiliary_cost == null ? null : Number(row.auxiliary_cost),
        overheadPercent: row.overhead_percent == null ? null : Number(row.overhead_percent),
        targetMarginPercent: row.target_margin_percent == null ? null : Number(row.target_margin_percent),
      },
      costComposition: {
        labor: row.labor_breakdown ?? [],
        materials: row.material_breakdown ?? [],
        auxiliaries: row.auxiliary_breakdown ?? [],
      },
      pricingMode: row.pricing_mode ?? "legacy_total",
      tariffZone: row.tariff_zone ?? "Madrid",
      priceVersion: Number(row.price_version ?? 1),
      evidence: {
        sourceName: row.source_name ?? null, sourceUrl: row.source_url ?? null,
        priceDate: row.price_date?.toISOString?.().slice(0, 10) ?? row.price_date ?? null,
        validFrom: row.valid_from?.toISOString?.().slice(0, 10) ?? row.valid_from ?? null,
        validUntil: row.valid_until?.toISOString?.().slice(0, 10) ?? row.valid_until ?? null,
      },
      searchTerms: row.search_terms ?? [],
      createdAt: date(row.created_at), updatedAt: date(row.updated_at),
    };
  }
  async findAll(includeInactive = false) {
    const query = includeInactive
      ? "SELECT * FROM catalog_items ORDER BY category, reference"
      : "SELECT * FROM catalog_items WHERE active=true AND review_status='verified' AND (valid_from IS NULL OR valid_from<=CURRENT_DATE) AND (valid_until IS NULL OR valid_until>=CURRENT_DATE) ORDER BY category, reference";
    return (await this.pool.query(query)).rows.map(row => this.map(row));
  }
  async search(query: import("@reformapro/domain/repositories").CatalogSearchQuery) {
    const words = query.search.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLocaleLowerCase("es-ES").trim().split(/\s+/).filter(Boolean);
    const references = (query.references ?? []).map(reference => reference.trim().toUpperCase()).filter(Boolean);
    const values = [words, query.category ?? "", references, query.limit, query.page * query.limit];
    const availability = query.includeInactive
      ? (query.includeArchived ? "TRUE" : "review_status<>'archived'")
      : "active=true AND review_status='verified' AND (valid_from IS NULL OR valid_from<=CURRENT_DATE) AND (valid_until IS NULL OR valid_until>=CURRENT_DATE)";
    const where = `${availability}
      AND ($2='' OR category=$2) AND (cardinality($3::text[])=0 OR reference=ANY($3::text[]))
      AND NOT EXISTS (SELECT 1 FROM unnest($1::text[]) word WHERE strpos(translate(lower(reference||' '||category||' '||description||' '||array_to_string(search_terms,' ')),'áéíóúüñ','aeiouun'),word)=0)`;
    const [rows, count] = await Promise.all([
      this.pool.query(`SELECT * FROM catalog_items WHERE ${where}
        ORDER BY CASE WHEN lower(reference)=lower($6) THEN 0 WHEN lower(reference) LIKE lower($6)||'%' THEN 1 ELSE 2 END,category,reference LIMIT $4 OFFSET $5`, [...values, query.search.trim()]),
      this.pool.query(`SELECT count(*)::int total FROM catalog_items WHERE ${where}`, values.slice(0, 3)),
    ]);
    const total = Number(count.rows[0]?.total ?? 0);
    return { items: rows.rows.map(row => this.map(row)), total, page: query.page, limit: query.limit, pages: Math.max(1, Math.ceil(total / query.limit)) };
  }
  async findById(id: number) { const result = await this.pool.query("SELECT * FROM catalog_items WHERE id=$1", [id]); return result.rows[0] ? this.map(result.rows[0]) : null; }
  async findByReference(reference: string) { const result = await this.pool.query("SELECT * FROM catalog_items WHERE reference=$1", [reference]); return result.rows[0] ? this.map(result.rows[0]) : null; }
  async save(item: Omit<CatalogItem, "id" | "createdAt" | "updatedAt">) {
    const c = item.costBreakdown; const e = item.evidence; const composition = item.costComposition;
    const result = await this.pool.query(`INSERT INTO catalog_items(
      reference,category,description,unit,sale_price,vat_rate,active,item_type,
      labor_cost,material_cost,auxiliary_cost,overhead_percent,target_margin_percent,
      source_name,source_url,price_date,valid_from,valid_until,search_terms,
      review_status,replacement_reference,review_note,pricing_mode,labor_breakdown,
      material_breakdown,auxiliary_breakdown,tariff_zone,price_version
    ) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28) RETURNING *`,
    [item.reference,item.category,item.description,item.unit,item.salePrice,item.vatRate,item.active,item.itemType,
      c.laborCost,c.materialCost,c.auxiliaryCost,c.overheadPercent,c.targetMarginPercent,
      e.sourceName,e.sourceUrl,e.priceDate,e.validFrom,e.validUntil,item.searchTerms,
      item.reviewStatus,item.replacementReference,item.reviewNote,item.pricingMode,JSON.stringify(composition.labor),
      JSON.stringify(composition.materials),JSON.stringify(composition.auxiliaries),item.tariffZone,item.priceVersion]);
    return this.map(result.rows[0]);
  }
  async update(id: number, changes: Partial<Omit<CatalogItem, "id" | "createdAt" | "updatedAt">>, expectedUpdatedAt?: Date) {
    const flat: Record<string, unknown> = { ...changes };
    delete flat.costBreakdown; delete flat.costComposition; delete flat.evidence; delete flat.priceVersion;
    if (changes.costBreakdown) Object.assign(flat, changes.costBreakdown);
    if (changes.costComposition) Object.assign(flat, {
      laborBreakdown: JSON.stringify(changes.costComposition.labor),
      materialBreakdown: JSON.stringify(changes.costComposition.materials),
      auxiliaryBreakdown: JSON.stringify(changes.costComposition.auxiliaries),
    });
    if (changes.evidence) Object.assign(flat, changes.evidence);
    const columns: Record<string, string> = {
      reference: "reference", category: "category", description: "description", unit: "unit", salePrice: "sale_price", vatRate: "vat_rate", active: "active", itemType: "item_type",
      laborCost: "labor_cost", materialCost: "material_cost", auxiliaryCost: "auxiliary_cost", overheadPercent: "overhead_percent", targetMarginPercent: "target_margin_percent",
      sourceName: "source_name", sourceUrl: "source_url", priceDate: "price_date", validFrom: "valid_from", validUntil: "valid_until", searchTerms: "search_terms",
      reviewStatus: "review_status", replacementReference: "replacement_reference", reviewNote: "review_note",
      pricingMode: "pricing_mode", laborBreakdown: "labor_breakdown", materialBreakdown: "material_breakdown",
      auxiliaryBreakdown: "auxiliary_breakdown", tariffZone: "tariff_zone",
    };
    const entries = Object.entries(flat).filter(([key, value]) => columns[key] && value !== undefined);
    if (!entries.length) { const current = await this.findById(id); if (!current) throw new NotFoundError("Partida de catálogo"); if (expectedUpdatedAt && current.updatedAt.getTime() !== expectedUpdatedAt.getTime()) throw new ConflictError("La partida ha cambiado. Actualiza los datos antes de guardar."); return current; }
    const values: unknown[] = [id];
    const assignments = entries.map(([key, value]) => { values.push(value); return `${columns[key]}=$${values.length}`; });
    if (expectedUpdatedAt) values.push(expectedUpdatedAt);
    const expectedClause = expectedUpdatedAt ? ` AND date_trunc('milliseconds',updated_at)=date_trunc('milliseconds',$${values.length}::timestamptz)` : "";
    const result = await this.pool.query(`UPDATE catalog_items SET ${assignments.join(",")},updated_at=GREATEST(clock_timestamp(),updated_at + INTERVAL '1 millisecond') WHERE id=$1${expectedClause} RETURNING *`, values);
    if (!result.rows[0]) throw expectedUpdatedAt ? new ConflictError("La partida ha cambiado. Actualiza los datos antes de guardar.") : new NotFoundError("Partida de catálogo");
    return this.map(result.rows[0]);
  }
}

export class PostgresEstimateRepository implements IEstimateRepository {
  async findPage(query: import("@reformapro/domain/repositories").EstimatePageQuery) {
    const words = query.search.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim().split(/\s+/).filter(Boolean);
    const rows = await this.pool.query(`WITH visible AS (
      SELECT e.id,e.oportunidad_id,e.cliente_id,e.numero,e.estado,e.version_actual,e.borrador,e.motivo_rechazo,e.motivo_anulacion,e.created_at,e.updated_at,e.titulo,COALESCE(v.snapshot->>'referencia','') reference,
      CASE WHEN e.estado='enviado' AND v.enviado_at+(v.snapshot->>'validezDias')::int*interval '1 day'<now() THEN 'caducado' ELSE e.estado END effective_state
      FROM estimates e LEFT JOIN LATERAL (SELECT * FROM budget_versions b WHERE b.estimate_id=e.id AND b.enviado_at IS NOT NULL AND b.version=e.version_actual ORDER BY b.version DESC LIMIT 1) v ON true
      WHERE ($1::bigint IS NULL OR (e.cliente_id=$1 AND e.estado NOT IN ('borrador','en_revision')))
    ) SELECT * FROM visible WHERE ($3='' OR effective_state=$3)
      AND NOT EXISTS (SELECT 1 FROM unnest($2::text[]) word WHERE strpos(translate(lower(numero||' '||titulo||' '||reference||' '||CASE effective_state WHEN 'borrador' THEN 'Borrador' WHEN 'en_revision' THEN 'En revisión' WHEN 'enviado' THEN 'Enviado' WHEN 'firmado' THEN 'Firmado' WHEN 'aceptado' THEN 'Convertido en proyecto' WHEN 'rechazado' THEN 'Cambios solicitados' ELSE effective_state END),'áéíóúüñ','aeiouun'),word)=0)
      ORDER BY updated_at DESC,id DESC LIMIT $4 OFFSET $5`, [query.clientId ?? null,words,query.status,query.limit,query.page*query.limit]);
    return rows.rows.map(row => this.map(row));
  }
  constructor(private readonly pool: pg.Pool | pg.PoolClient) {}
  private map(r: Row): Estimate { return { id: Number(r.id), oportunidadId: Number(r.oportunidad_id), clienteId: Number(r.cliente_id), numero: r.numero, titulo: r.titulo, estado: r.estado, versionActual: Number(r.version_actual), borrador: r.borrador as EstimateDraft, motivoRechazo: r.motivo_rechazo ?? null, motivoAnulacion: r.motivo_anulacion ?? null, createdAt: date(r.created_at), updatedAt: date(r.updated_at) }; }
  private mapVersion(r: Row): EstimateVersion { return { id: Number(r.id), estimateId: Number(r.estimate_id), version: Number(r.version), snapshot: r.snapshot as EstimateDraft, enviadoAt: r.enviado_at ? date(r.enviado_at) : null, firmadoAt: r.firmado_at ? date(r.firmado_at) : null, firma: r.firma ?? null, createdAt: date(r.created_at) }; }
  async findById(id: number) { const r = await this.pool.query("SELECT * FROM estimates WHERE id=$1", [id]); return r.rows[0] ? this.map(r.rows[0]) : null; }
  async findAll() { return (await this.pool.query("SELECT * FROM estimates ORDER BY updated_at DESC")).rows.map(row => this.map(row)); }
  async save(e: Omit<Estimate, "id" | "createdAt" | "updatedAt">) { const r = await this.pool.query("INSERT INTO estimates(oportunidad_id,cliente_id,numero,titulo,estado,version_actual,borrador,motivo_rechazo,motivo_anulacion) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *", [e.oportunidadId,e.clienteId,e.numero,e.titulo,e.estado,e.versionActual,e.borrador,e.motivoRechazo,e.motivoAnulacion??null]); return this.map(r.rows[0]); }
  async update(id: number, changes: Partial<Pick<Estimate, "titulo" | "estado" | "versionActual" | "borrador" | "motivoRechazo" | "motivoAnulacion">>, expectedUpdatedAt?: Date) { const old = await this.findById(id); if (!old) throw new NotFoundError("Presupuesto"); const next = { ...old, ...changes }; const r = await this.pool.query("UPDATE estimates SET titulo=$2,estado=$3,version_actual=$4,borrador=$5,motivo_rechazo=$6,motivo_anulacion=$7,updated_at=GREATEST(clock_timestamp(),updated_at + interval '1 millisecond') WHERE id=$1 AND ($8::timestamptz IS NULL OR date_trunc('milliseconds',updated_at)=date_trunc('milliseconds',$8::timestamptz)) RETURNING *", [id,next.titulo,next.estado,next.versionActual,next.borrador,next.motivoRechazo,next.motivoAnulacion??null,expectedUpdatedAt ?? null]); if (!r.rows[0]) throw new ConflictError("El presupuesto ha cambiado. Actualiza los datos antes de guardar."); return this.map(r.rows[0]); }
  async deleteDraft(id:number,expectedUpdatedAt:Date){const result=await this.pool.query(`DELETE FROM estimates e WHERE e.id=$1 AND e.estado IN ('borrador','en_revision') AND date_trunc('milliseconds',e.updated_at)=date_trunc('milliseconds',$2::timestamptz) AND NOT EXISTS(SELECT 1 FROM budget_versions v WHERE v.estimate_id=e.id) AND NOT EXISTS(SELECT 1 FROM projects p WHERE p.estimate_id=e.id) RETURNING e.id`,[id,expectedUpdatedAt]);if(!result.rows[0])throw new ConflictError("Solo se puede eliminar un borrador inédito y sin cambios posteriores");}
  async saveVersion(v: Omit<EstimateVersion, "id" | "createdAt">) { const r = await this.pool.query("INSERT INTO budget_versions(estimate_id,version,snapshot,enviado_at,firmado_at,firma) VALUES($1,$2,$3,$4,$5,$6) RETURNING *", [v.estimateId,v.version,v.snapshot,v.enviadoAt,v.firmadoAt,v.firma]); return this.mapVersion(r.rows[0]); }
  async findVersions(estimateId: number) { return (await this.pool.query("SELECT * FROM budget_versions WHERE estimate_id=$1 ORDER BY version DESC", [estimateId])).rows.map(row => this.mapVersion(row)); }
  async signVersion(estimateId: number, version: number, firma: Record<string, unknown>, firmadoAt: Date) { const r = await this.pool.query("UPDATE budget_versions SET firma=$3,firmado_at=$4 WHERE estimate_id=$1 AND version=$2 AND firmado_at IS NULL RETURNING *", [estimateId,version,firma,firmadoAt]); if (!r.rows[0]) throw new NotFoundError("Versión firmable"); return this.mapVersion(r.rows[0]); }
}

export class PostgresChangeOrderRepository implements IChangeOrderRepository {
  async transition(id: number, projectId: number, expected: ChangeOrder["estado"], next: ChangeOrder["estado"], actorId: number, expectedRevision: number) {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const project = await client.query("SELECT id,payload FROM projects WHERE id=$1 FOR UPDATE", [projectId]);
      if (!project.rows.length) throw new NotFoundError("Proyecto");
      const current = restoreProject(Number(project.rows[0].id), project.rows[0].payload);
      if (current.archivedAt) throw new ConflictError("La obra está archivada y es de solo lectura");
      if (next !== "rechazado" && !canChangeProjectScope(current)) throw new ConflictError("La obra está cerrada y su alcance ya no se puede modificar");
      const lockedOrder = await client.query("SELECT * FROM change_orders WHERE id=$1 AND project_id=$2 AND estado=$3 AND revision=$4 FOR UPDATE", [id,projectId,expected,expectedRevision]);
      if (!lockedOrder.rows[0]) throw new ConflictError("La orden ha cambiado o ya fue resuelta. Actualiza los datos.");
      const pendingOrder = this.map(lockedOrder.rows[0]);
      const deductionViolation = next === "aprobado" ? scopeDeductionViolation(current.hitos, pendingOrder.payload) : null;
      if (deductionViolation) throw new ValidationError(deductionViolation, "scopeAdjustment");
      const result = await client.query("UPDATE change_orders SET estado=$4,revision=revision+1,aprobado_at=CASE WHEN $4='aprobado' THEN now() ELSE NULL END,decision=jsonb_build_object('actorId',$5::bigint,'at',now(),'state',$4::text) WHERE id=$1 AND project_id=$2 AND estado=$3 AND revision=$6 RETURNING *", [id,projectId,expected,next,actorId,expectedRevision]);
      if (!result.rows[0]) throw new ConflictError("La orden ha cambiado o ya fue resuelta. Actualiza los datos.");
      if (next === "aprobado") {
        if (!current.fechaFinPrevista) throw new ConflictError("Falta la fecha de entrega de la obra");
        const order = this.map(result.rows[0]);
        const isDeduction = order.payload.scopeAdjustment?.type === "deduction";
        const fiscalSnapshot = createFiscalSnapshot(order.payload.partidas, { type: "change_order", id: order.id }, order.aprobadoAt!, isDeduction ? "decrease" : "increase");
        const hadContractMilestones = current.hitos.some(item => item.kind === "contractual");
        const legacyProgressFloor = current.legacyProgressFloor ?? (hadContractMilestones ? undefined : current.progreso.value);
        const contractualMilestones = isDeduction ? [] : createContractMilestones(
          order.payload.partidas,
          { type: "change_order", id: order.id },
          current.fechaFinPrevista,
        );
        const updatedMilestones = isDeduction
          ? applyApprovedScopeDeduction(current.hitos, order.payload, order.id, order.aprobadoAt!)
          : mergeContractMilestones(current.hitos, contractualMilestones);
        const updated: Project = {
          ...current,
          presupuesto: isDeduction
            ? current.presupuesto.minus(Money.of(fiscalSnapshot.baseAmount))
            : current.presupuesto.plus(Money.of(fiscalSnapshot.baseAmount)),
          revision: (current.revision ?? 0) + 1,
          fiscalSnapshots: [...(current.fiscalSnapshots ?? []), fiscalSnapshot],
          hitos: updatedMilestones,
          progreso: Percentage.of(calculateContractProgress(updatedMilestones, legacyProgressFloor ?? 0) ?? current.progreso.value),
          ...(legacyProgressFloor === undefined ? {} : { legacyProgressFloor }),
        };
        await client.query("UPDATE projects SET payload=$2 WHERE id=$1", [projectId, projectPayload(updated)]);
        await this.onApproved?.(client, { order, project: updated, fiscalSnapshot, actorId });
      }
      await client.query("COMMIT");
      return this.map(result.rows[0]);
    } catch (error) { await client.query("ROLLBACK"); throw error; }
    finally { client.release(); }
  }
  constructor(
    private readonly pool: pg.Pool,
    private readonly onApproved?: (
      client: pg.PoolClient,
      input: { order: ChangeOrder; project: Project; fiscalSnapshot: import("@reformapro/domain").FiscalSnapshot; actorId: number },
    ) => Promise<void>,
  ) {}
  private map(r: Row): ChangeOrder { return { id: Number(r.id), revision: Number(r.revision ?? 0), projectId: Number(r.project_id), numero: r.numero, estado: r.estado, payload: r.payload as EstimateDraft, aprobadoAt: r.aprobado_at ? date(r.aprobado_at) : null, createdAt: date(r.created_at) }; }
  async findByProject(projectId: number) { return (await this.pool.query("SELECT * FROM change_orders WHERE project_id=$1 ORDER BY id DESC", [projectId])).rows.map(row => this.map(row)); }
  async save(c: Omit<ChangeOrder, "id" | "createdAt">) { const r = await this.pool.query("INSERT INTO change_orders(project_id,numero,estado,payload,aprobado_at,revision) VALUES($1,$2,$3,$4,$5,$6) RETURNING *", [c.projectId,c.numero,c.estado,c.payload,c.aprobadoAt,c.revision]); return this.map(r.rows[0]); }
  async update(id: number, changes: Partial<Pick<ChangeOrder, "estado" | "payload" | "aprobadoAt">>, expectedRevision: number) {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const located = await client.query("SELECT project_id FROM change_orders WHERE id=$1", [id]);
      if (!located.rows[0]) throw new NotFoundError("Orden de cambio");
      const project = await client.query("SELECT payload FROM projects WHERE id=$1 FOR UPDATE", [located.rows[0].project_id]);
      if (!project.rows[0]) throw new NotFoundError("Proyecto");
      if (project.rows[0].payload.archivedAt) throw new ConflictError("La obra estÃ¡ archivada y es de solo lectura");
      const result = await client.query("UPDATE change_orders SET estado=COALESCE($2,estado),payload=COALESCE($3,payload),aprobado_at=COALESCE($4,aprobado_at),revision=revision+1 WHERE id=$1 AND revision=$5 AND ($3::jsonb IS NULL OR estado='borrador') RETURNING *", [id,changes.estado ?? null,changes.payload ?? null,changes.aprobadoAt ?? null,expectedRevision]);
      if (!result.rows[0]) throw new ConflictError("La orden ha cambiado o ya fue publicada. Actualiza los datos.");
      await client.query("COMMIT");
      return this.map(result.rows[0]);
    } catch (error) { await client.query("ROLLBACK"); throw error; }
    finally { client.release(); }
  }
}

export class PostgresAuditRepository implements IAuditRepository {
  constructor(private readonly pool: pg.Pool) {}
  async append(e: AuditEntry) {
    await this.pool.query("INSERT INTO audit_entries(id,payload,timestamp) VALUES($1,$2,$3)", [e.id, { ...e, timestamp: e.timestamp.toISOString() }, e.timestamp]);
  }
  async findAll(opts: { page?: number; limit?: number; action?: string | null; userId?: number | null; from?: Date | null; to?: Date | null }) {
    const page = Math.max(0, opts.page ?? 0);
    const limit = Math.min(Math.max(1, opts.limit ?? 50), 200);
    const clauses: string[] = [];
    const values: unknown[] = [];
    const add = (sql: string, value: unknown) => { values.push(value); clauses.push(sql.replace("?", `$${values.length}`)); };
    if (opts.action) add("payload->>'action'=?", opts.action);
    if (opts.userId != null) add("(payload->>'userId')::int=?", opts.userId);
    if (opts.from) add("timestamp>=?", opts.from);
    if (opts.to) add("timestamp<=?", opts.to);
    const where = clauses.length ? ` WHERE ${clauses.join(" AND ")}` : "";
    const totalResult = await this.pool.query(`SELECT count(*)::int AS total FROM audit_entries${where}`, values);
    const total = Number(totalResult.rows[0]?.total ?? 0);
    values.push(limit, page * limit);
    const rows = await this.pool.query(`SELECT payload FROM audit_entries${where} ORDER BY timestamp DESC LIMIT $${values.length - 1} OFFSET $${values.length}`, values);
    const items = rows.rows.map(row => ({ ...row.payload, timestamp: date(row.payload.timestamp) } as AuditEntry));
    return { items, total, page, limit, pages: Math.ceil(total / limit) };
  }
}
export class PostgresSolicitudRepository implements ISolicitudRepository {
  constructor(private readonly pool: pg.Pool) {}
  private map(r: Row) { return { id: Number(r.id), nombre: r.nombre, email: r.email, telefono: r.telefono, tipo: r.tipo, descripcion: r.descripcion, estado: r.estado, ip: r.ip ?? "", fecha: date(r.fecha), motivo: r.motivo ?? null }; }
  async save(s: { nombre:string; email:string; telefono:string; tipo:string; descripcion:string; fecha:Date; estado:"pendiente"; ip:string }) { const r = await this.pool.query("INSERT INTO solicitudes(nombre,email,telefono,tipo,descripcion,estado,ip,fecha) VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id", [s.nombre,s.email,s.telefono,s.tipo,s.descripcion,s.estado,s.ip,s.fecha]); return { id: Number(r.rows[0].id) }; }
  async findAll() { return (await this.pool.query("SELECT * FROM solicitudes ORDER BY fecha DESC")).rows.map(r => this.map(r)); }
  async findPage(query: { page: number; limit: number }) { const count = await this.pool.query("SELECT COUNT(*)::int AS total FROM solicitudes"); const rows = await this.pool.query("SELECT * FROM solicitudes ORDER BY fecha DESC,id DESC OFFSET $1 LIMIT $2", [(query.page - 1) * query.limit, query.limit]); const total = Number(count.rows[0]?.total ?? 0); return { items: rows.rows.map(row => this.map(row)), total, page: query.page, limit: query.limit, pages: Math.max(1, Math.ceil(total / query.limit)) }; }
  async findById(id: number) { const r = await this.pool.query("SELECT * FROM solicitudes WHERE id=$1", [id]); return r.rows[0] ? this.map(r.rows[0]) : null; }
  async update(id: number, changes: { estado: "contactado" | "rechazado"; motivo: string | null }) { const r = await this.pool.query("UPDATE solicitudes SET estado=$2,motivo=$3 WHERE id=$1 AND estado='pendiente' RETURNING *", [id, changes.estado, changes.motivo]); if (!r.rows[0]) throw new ConflictError("La solicitud ya no está pendiente"); return this.map(r.rows[0]); }
}
export class PostgresFileRepository implements IFileRepository {
  constructor(private readonly pool: pg.Pool) {}

  async save(file: Omit<ProjectFile, "id">, connection: pg.Pool | pg.PoolClient = this.pool) {
    const result = await connection.query("INSERT INTO project_files(project_id,payload,uploaded_at) VALUES($1,$2,$3) RETURNING id",
      [file.projectId, { ...file, uploadedAt: file.uploadedAt.toISOString() }, file.uploadedAt]);
    return { ...file, id: Number(result.rows[0].id) };
  }

  async saveDirectExpense(file: Omit<ProjectFile, "id">) {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const project = await client.query("SELECT payload FROM projects WHERE id=$1 FOR UPDATE", [file.projectId]);
      if (!project.rows[0]) throw new NotFoundError("Obra");
      if (project.rows[0].payload.archivedAt) throw new ConflictError("La obra está archivada y es de solo lectura");
      const existing = await this.findByStorageKey(file.storageKey, client);
      if (existing?.deleting) throw new NotFoundError("Archivo");
      if (existing) {
        await client.query("COMMIT");
        return { file: existing, created: false };
      }
      const pending = await client.query("DELETE FROM blob_cleanup_jobs WHERE storage_key=$1 AND next_attempt_at>clock_timestamp() RETURNING storage_key", [file.storageKey]);
      if (pending.rowCount !== 1) throw new ConflictError("La autorización de carga ha caducado. Vuelve a seleccionar el archivo.");
      const saved = await this.save(file, client);
      await client.query("COMMIT");
      return { file: saved, created: true };
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally { client.release(); }
  }

  private map(row: Row): ProjectFile {
    return { ...row.payload, id: Number(row.id), uploadedAt: date(row.payload.uploadedAt) };
  }

  async findById(id: number) {
    const result = await this.pool.query("SELECT id,payload FROM project_files WHERE id=$1", [id]);
    return result.rows[0] ? this.map(result.rows[0]) : null;
  }

  async findByProject(projectId: number) {
    const result = await this.pool.query("SELECT id,payload FROM project_files WHERE project_id=$1 ORDER BY id", [projectId]);
    return result.rows.map(row => this.map(row));
  }

  async findByStorageKey(storageKey: string, connection: pg.Pool | pg.PoolClient = this.pool) {
    const result = await connection.query("SELECT id,payload FROM project_files WHERE payload->>'storageKey'=$1 LIMIT 1", [storageKey]);
    return result.rows[0] ? this.map(result.rows[0]) : null;
  }

  async findDeleting(limit: number) {
    const result = await this.pool.query("SELECT id,payload FROM project_files WHERE payload->>'deleting'='true' ORDER BY id LIMIT $1", [limit]);
    return result.rows.map(row => this.map(row));
  }

  async isFinanciallyLinked(id: number) {
    const result = await this.pool.query("SELECT 1 FROM financial_attachments WHERE file_id=$1 UNION ALL SELECT 1 FROM expense_captures WHERE file_id=$1 LIMIT 1", [id]);
    return result.rowCount === 1;
  }

  async markDeleting(id: number) {
    const result = await this.pool.query("UPDATE project_files SET payload=jsonb_set(payload,'{deleting}','true'::jsonb,true) WHERE id=$1", [id]);
    if (result.rowCount !== 1) throw new NotFoundError("Archivo");
  }

  async delete(id: number) { await this.pool.query("DELETE FROM project_files WHERE id=$1", [id]); }
}

export class PostgresProfessionalDocumentRepository implements IProfessionalDocumentRepository {
  constructor(private readonly pool: pg.Pool) {}
  async save(document: Omit<ProfessionalDocument, "id">) {
    const result = await this.pool.query("INSERT INTO professional_documents(professional_id,payload,uploaded_at) VALUES($1,$2,$3) RETURNING id", [document.professionalId, { ...document, uploadedAt: document.uploadedAt.toISOString() }, document.uploadedAt]);
    return { ...document, id: Number(result.rows[0].id) };
  }
  async findById(id: number) {
    const result = await this.pool.query("SELECT id,payload FROM professional_documents WHERE id=$1", [id]);
    return result.rows[0] ? { ...result.rows[0].payload, id: Number(result.rows[0].id), uploadedAt: date(result.rows[0].payload.uploadedAt) } as ProfessionalDocument : null;
  }
  async findByProfessional(professionalId: number) {
    const result = await this.pool.query("SELECT id,payload FROM professional_documents WHERE professional_id=$1 ORDER BY uploaded_at DESC,id DESC", [professionalId]);
    return result.rows.map(row => ({ ...row.payload, id: Number(row.id), uploadedAt: date(row.payload.uploadedAt) } as ProfessionalDocument));
  }
  async findByStorageKey(storageKey: string) { const result = await this.pool.query("SELECT id,payload FROM professional_documents WHERE payload->>'storageKey'=$1 LIMIT 1", [storageKey]); return result.rows[0] ? { ...result.rows[0].payload, id: Number(result.rows[0].id), uploadedAt: date(result.rows[0].payload.uploadedAt) } as ProfessionalDocument : null; }
  async findDeleting(limit: number) {
    const result = await this.pool.query("SELECT id,payload FROM professional_documents WHERE payload->>'deleting'='true' ORDER BY id LIMIT $1", [limit]);
    return result.rows.map(row => ({ ...row.payload, id: Number(row.id), uploadedAt: date(row.payload.uploadedAt) } as ProfessionalDocument));
  }
  async markDeleting(id: number) { const result = await this.pool.query("UPDATE professional_documents SET payload=jsonb_set(payload,'{deleting}','true'::jsonb,true) WHERE id=$1", [id]); if (result.rowCount !== 1) throw new NotFoundError("Documento"); }
  async delete(id: number) { await this.pool.query("DELETE FROM professional_documents WHERE id=$1", [id]); }
}
