/**
 * In-memory repository implementations.
 *
 * Swappable with TypeORM/Prisma without touching domain or use-cases.
 * Uses local mutation, so do NOT share across requests in production.
 */

import {
  IUserRepository, IProjectRepository, IAuditRepository, ICatalogRepository, IChangeOrderRepository, IEstimateRepository, IOpportunityRepository,
} from "@reformapro/domain/repositories";
import { CatalogItem, ChangeOrder, Estimate, EstimateVersion, Opportunity, OpportunityStatus, User, Project, AuditEntry, UserRole } from "@reformapro/domain/entities";
import { NotFoundError, ConflictError, ValidationError } from "@reformapro/domain/errors";
import { Money, Percentage } from "@reformapro/domain/value-objects";
import { applyApprovedScopeDeduction, calculateContractProgress, canChangeProjectScope, createContractMilestones, createFiscalSnapshot, mergeContractMilestones, scopeDeductionViolation } from "@reformapro/domain";

// Hashes are stored ONLY hashed, never plaintext.
export interface PasswordHasher {
  hash(plaintext: string): Promise<string>;
  verify(plaintext: string, hash: string): Promise<boolean>;
}

type StoredUser = User & { passwordHash: string };
const LOGIN_DUMMY_HASH = "$2a$12$86OJUCQ24qCL8ZbIgPWwc.qmeldCwtoTkqEWKfbbxEIc0sX7XvWhu";

export class InMemoryUserRepository implements IUserRepository {
  private readonly users: StoredUser[] = [];
  private nextId = 1;
  private readonly activationRevisions = new Map<number, number>();
  activationRevision(id: number) { return this.activationRevisions.get(id) ?? 0; }

  constructor(private readonly hasher: PasswordHasher) {}

  async findById(id: number): Promise<User | null> {
    const u = this.users.find(u => u.id === id);
    return u ? this.strip(u) : null;
  }

  async findByEmail(email: string): Promise<User | null> {
    const u = this.users.find(u => u.email.value.toLowerCase() === email.toLowerCase());
    return u ? this.strip(u) : null;
  }

  async findAll(): Promise<User[]> { return this.users.map(u => this.strip(u)); }

  async findByRole(role: UserRole): Promise<User[]> {
    return this.users.filter(u => u.rol === role).map(u => this.strip(u));
  }

  async findPage(query: import("@reformapro/domain/repositories").UserPageQuery) {
    const search = query.search.toLocaleLowerCase("es");
    const filtered = this.users.filter(user => {
      if (query.role && user.rol !== query.role) return false;
      const status = user.accountStatus ?? (user.activo ? "active" : "pending_activation");
      if (query.status === "current" && status === "archived") return false;
      if (query.status && !["all", "current"].includes(query.status) && status !== query.status) return false;
      return !search || user.nombre.toLocaleLowerCase("es").includes(search) || user.email.value.toLocaleLowerCase("es").includes(search);
    }).sort((left, right) => right.id - left.id);
    const start = (query.page - 1) * query.limit;
    return { items: filtered.slice(start, start + query.limit).map(user => this.strip(user)), total: filtered.length, page: query.page, limit: query.limit, pages: Math.max(1, Math.ceil(filtered.length / query.limit)) };
  }

  async save(user: User, passwordHash?: string): Promise<User> {
    if (this.users.some(existing => existing.email.value.toLowerCase() === user.email.value.toLowerCase())) throw new ConflictError("Ya existe un usuario con ese email");
    const id = user.id || this.nextId++;
    if (user.id && id >= this.nextId) this.nextId = id + 1;
    const stored: StoredUser = { ...user, id, accountStatus: user.accountStatus ?? (user.activo ? "active" : "pending_activation"), sessionVersion: user.sessionVersion ?? 0, passwordHash: passwordHash ?? "" };
    this.users.push(stored);
    return this.strip(stored);
  }

  async update(id: number, changes: Partial<Omit<User, "id" | "createdAt">>, passwordHash?: string): Promise<User> {
    const idx = this.users.findIndex(u => u.id === id);
    const current = this.users[idx];
    if (!current) throw new NotFoundError("Usuario");
    const merged: StoredUser = { ...current, ...changes };
    if (changes.accountStatus) merged.activo = changes.accountStatus === "active";
    else if (changes.activo !== undefined) merged.accountStatus = changes.activo ? "active" : "archived";
    if (current.rol === "admin" && current.activo && (!merged.activo || merged.rol !== "admin") && !this.users.some(u => u.id !== id && u.rol === "admin" && u.activo)) throw new ConflictError("Debe quedar un administrador activo");
    if (passwordHash !== undefined) merged.passwordHash = passwordHash;
    if (changes.activo === false || passwordHash !== undefined || changes.rol !== undefined) {
      this.activationRevisions.set(id, this.activationRevision(id) + 1);
      merged.sessionVersion = (current.sessionVersion ?? 0) + 1;
    }
    this.users[idx] = merged;
    return this.strip(merged);
  }

  async delete(id: number): Promise<void> {
    const idx = this.users.findIndex(u => u.id === id);
    if (idx === -1) throw new NotFoundError("Usuario");
    this.users.splice(idx, 1);
  }

  async verifyPassword(email: string, plaintext: string): Promise<User | null> {
    const u = this.users.find(u => u.email.value.toLowerCase() === email.toLowerCase());
    const ok = await this.hasher.verify(plaintext, u?.passwordHash ?? LOGIN_DUMMY_HASH);
    if (!u) return null;
    return ok ? this.strip(u) : null;
  }

  activateAccount(id: number, passwordHash: string): void {
    const user = this.users.find(user => user.id === id);
    if (!user || !["admin", "cliente", "profesional"].includes(user.rol)) throw new NotFoundError("Invitación");
    user.passwordHash = passwordHash;
    user.activo = true;
    user.accountStatus = "active";
    user.sessionVersion = (user.sessionVersion ?? 0) + 1;
  }

  async updatePassword(id: number, newPasswordHash: string): Promise<void> {
    await this.update(id, {}, newPasswordHash);
  }

  async revokeSessions(id: number): Promise<void> {
    const user = this.users.find(user => user.id === id);
    if (!user) throw new NotFoundError("Usuario");
    user.sessionVersion = (user.sessionVersion ?? 0) + 1;
  }

  // Never return passwordHash externally
  private strip(u: StoredUser): User {
    const { passwordHash: _, ...rest } = u;
    return rest;
  }
}

export class InMemoryProjectRepository implements IProjectRepository {
  private readonly projects: Project[] = [];
  private nextId = 1;

  async findById(id: number): Promise<Project | null> {
    return this.projects.find(p => p.id === id) ?? null;
  }
  async findByClient(clienteId: number): Promise<Project[]> {
    return this.projects.filter(p => p.clienteId === clienteId && !p.archivedAt);
  }
  async findByProfesional(userId: number): Promise<Project[]> {
    return this.projects.filter(p => !p.archivedAt && p.profesionalesAsignados.some(a => a.userId === userId));
  }
  async findAll(): Promise<Project[]> { return [...this.projects]; }
  async findPage(query: import("@reformapro/domain/repositories").ProjectPageQuery) {
    const search = query.search.toLocaleLowerCase("es");
    const scoped = query.clientId !== undefined || query.professionalId !== undefined;
    const filtered = this.projects.filter(project =>
      (query.clientId === undefined || project.clienteId === query.clientId) &&
      (query.professionalId === undefined || project.profesionalesAsignados.some(assignment => assignment.userId === query.professionalId)) &&
      (!scoped || !project.archivedAt) &&
      (!query.status || query.status === "all" || (query.status === "archivado" ? Boolean(project.archivedAt) : !project.archivedAt && project.estado === query.status)) &&
      (!search || project.nombre.toLocaleLowerCase("es").includes(search) || project.direccion.toLocaleLowerCase("es").includes(search))
    ).sort((left, right) => right.id - left.id);
    const start = (query.page - 1) * query.limit;
    return { items: filtered.slice(start, start + query.limit), total: filtered.length, page: query.page, limit: query.limit, pages: Math.max(1, Math.ceil(filtered.length / query.limit)) };
  }
  async save(project: Project): Promise<Project> {
    const id = project.id || this.nextId++;
    if (project.id && id >= this.nextId) this.nextId = id + 1;
    const stored: Project = { ...project, id };
    this.projects.push(stored);
    return stored;
  }
  async saveHistorical(project: Project & { historicalImportKey: string }): Promise<Project> {
    return this.projects.find(item => item.historicalImportKey === project.historicalImportKey) ?? this.save(project);
  }
  async update(id: number, changes: Partial<Omit<Project, "id" | "createdAt">>, expectedRevision?: number): Promise<Project> {
    const idx = this.projects.findIndex(p => p.id === id);
    const current = this.projects[idx];
    if (!current) throw new NotFoundError("Proyecto");
    if (expectedRevision !== undefined && expectedRevision !== (current.revision ?? 0)) throw new ConflictError("La obra ha cambiado. Actualiza los datos antes de guardar.");
    const merged: Project = { ...current, ...changes, revision: (current.revision ?? 0) + 1 };
    this.projects[idx] = merged;
    return merged;
  }
}

export class InMemoryOpportunityRepository implements IOpportunityRepository {
  private readonly sources = new Map<number, Promise<Opportunity>>();
  async fromSolicitud(id: number, input: Omit<Opportunity, "id" | "createdAt" | "updatedAt">) {
    let saved = this.sources.get(id);
    if (!saved) { saved = this.save(input); this.sources.set(id, saved); }
    return saved;
  }
  private readonly items: Opportunity[] = []; private nextId = 1;
  async findById(id: number) { return this.items.find(item => item.id === id) ?? null; }
  async findAll(status?: OpportunityStatus) { return this.items.filter(item => !status || item.estado === status).sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime()); }
  async findPage(query: import("@reformapro/domain/repositories").OpportunityPageQuery) {
    const search = query.search.trim().toLocaleLowerCase("es");
    const filtered = this.items.filter(item =>
      (!query.status || query.status === "all" || item.estado === query.status) &&
      (!search || [item.nombre, item.direccion, item.email ?? "", item.telefono ?? ""].some(value => value.toLocaleLowerCase("es").includes(search)))
    ).sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime() || b.id - a.id);
    const total = filtered.length;
    return { items: filtered.slice((query.page - 1) * query.limit, query.page * query.limit), total, page: query.page, limit: query.limit, pages: Math.max(1, Math.ceil(total / query.limit)) };
  }
  async save(item: Omit<Opportunity, "id" | "createdAt" | "updatedAt">) { const now = new Date(); const saved: Opportunity = { ...item, id: this.nextId++, createdAt: now, updatedAt: now }; this.items.push(saved); return saved; }
  async update(id: number, changes: Partial<Omit<Opportunity, "id" | "createdAt" | "updatedAt">>, expectedUpdatedAt?: Date) { const old = await this.findById(id); if (!old) throw new NotFoundError("Oportunidad"); if (expectedUpdatedAt && old.updatedAt.getTime() !== expectedUpdatedAt.getTime()) throw new ConflictError("La oportunidad ha cambiado. Actualiza los datos antes de guardar."); const next = { ...old, ...changes, updatedAt: new Date(Math.max(Date.now(), old.updatedAt.getTime() + 1)) }; this.items[this.items.indexOf(old)] = next; return next; }
}

export class InMemoryCatalogRepository implements ICatalogRepository {
  async categories(includeInactive: boolean, includeArchived: boolean) {
    return [...new Set(this.items.filter(item => this.available(item, includeInactive, includeArchived)).map(item => item.category))];
  }
  private available(item: CatalogItem, includeInactive: boolean, includeArchived: boolean) {
    const today = new Date().toISOString().slice(0, 10);
    return includeInactive ? includeArchived || item.reviewStatus !== "archived"
      : item.active && item.reviewStatus === "verified" && (!item.evidence.validFrom || item.evidence.validFrom <= today)
        && (!item.evidence.validUntil || item.evidence.validUntil >= today);
  }
  private readonly items: CatalogItem[] = []; private nextId = 1;
  async findAll(includeInactive = false) { return this.items.filter(item => includeInactive || item.active); }
  async search(query: import("@reformapro/domain/repositories").CatalogSearchQuery) {
    const normalize = (value: string) => value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLocaleLowerCase("es-ES");
    const words = normalize(query.search).trim().split(/\s+/).filter(Boolean);
    const references = new Set((query.references ?? []).map(reference => reference.trim().toUpperCase()));
    const filtered = this.items.filter(item => {
      const available = this.available(item, Boolean(query.includeInactive), Boolean(query.includeArchived));
      const text = normalize(`${item.reference} ${item.category} ${item.description} ${item.searchTerms.join(" ")}`);
      return available && (!query.category || item.category === query.category) && (!references.size || references.has(item.reference)) && words.every(word => text.includes(word));
    }).sort((left, right) => left.reference.localeCompare(right.reference, "es"));
    const start = query.page * query.limit;
    return { items: filtered.slice(start, start + query.limit), total: filtered.length, page: query.page, limit: query.limit, pages: Math.max(1, Math.ceil(filtered.length / query.limit)) };
  }
  async findById(id: number) { return this.items.find(item => item.id === id) ?? null; }
  async findByReference(reference: string) { return this.items.find(item => item.reference === reference) ?? null; }
  async save(item: Omit<CatalogItem, "id" | "createdAt" | "updatedAt">) { const now = new Date(); const saved = { ...item, id: this.nextId++, createdAt: now, updatedAt: now }; this.items.push(saved); return saved; }
  async update(id: number, changes: Partial<Omit<CatalogItem, "id" | "createdAt" | "updatedAt">>, expectedUpdatedAt?: Date) { const old = await this.findById(id); if (!old) throw new NotFoundError("Partida de catálogo"); if (expectedUpdatedAt && old.updatedAt.getTime() !== expectedUpdatedAt.getTime()) throw new ConflictError("La partida ha cambiado. Actualiza los datos antes de guardar."); const next = { ...old, ...changes, updatedAt: new Date(Math.max(Date.now(), old.updatedAt.getTime() + 1)) }; this.items[this.items.indexOf(old)] = next; return next; }
}

export class InMemoryEstimateRepository implements IEstimateRepository {
  async findPage(query: import("@reformapro/domain/repositories").EstimatePageQuery) {
    const normalize = (value: string) => value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
    return (await this.findAll()).filter(item => {
      const version = this.versions.find(v => v.estimateId === item.id && v.enviadoAt && v.version === item.versionActual);
      const state = item.estado === "enviado" && version?.enviadoAt && version.enviadoAt.getTime()+version.snapshot.validezDias*86400000<Date.now() ? "caducado" : item.estado;
      const labels: Record<string,string> = { en_revision:"En revisión",aceptado:"Convertido en proyecto",rechazado:"Cambios solicitados",anulado:"Anulado por administración" };
      const title = item.titulo;
      const text = normalize(`${item.numero} ${title} ${version?.snapshot.referencia ?? ""} ${labels[state] ?? state}`);
      return (query.clientId === undefined || (item.clienteId === query.clientId && !["borrador", "en_revision"].includes(item.estado))) && (!query.status || state === query.status) && normalize(query.search).trim().split(/\s+/).every(word => text.includes(word));
    })
      .sort((a,b) => b.updatedAt.getTime()-a.updatedAt.getTime() || b.id-a.id).slice(query.page*query.limit,(query.page+1)*query.limit);
  }
  private readonly items: Estimate[] = []; private readonly versions: EstimateVersion[] = []; private nextId = 1; private nextVersionId = 1;
  async findById(id: number) { return this.items.find(item => item.id === id) ?? null; }
  async findAll() { return [...this.items].sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime()); }
  async save(item: Omit<Estimate, "id" | "createdAt" | "updatedAt">) { const now = new Date(); const saved: Estimate = { ...item, id: this.nextId++, createdAt: now, updatedAt: now }; this.items.push(saved); return saved; }
  async update(id: number, changes: Partial<Pick<Estimate, "titulo" | "estado" | "versionActual" | "borrador" | "motivoRechazo" | "motivoAnulacion">>, expectedUpdatedAt?: Date) { const old = await this.findById(id); if (!old) throw new NotFoundError("Presupuesto"); if (expectedUpdatedAt && old.updatedAt.getTime() !== expectedUpdatedAt.getTime()) throw new ConflictError("El presupuesto ha cambiado. Actualiza los datos antes de guardar."); const next = { ...old, ...changes, updatedAt: new Date(Math.max(Date.now(), old.updatedAt.getTime() + 1)) }; this.items[this.items.indexOf(old)] = next; return next; }
  async deleteDraft(id: number, expectedUpdatedAt: Date) { const item = await this.findById(id); if (!item) throw new NotFoundError("Presupuesto"); if (item.updatedAt.getTime() !== expectedUpdatedAt.getTime()) throw new ConflictError("El presupuesto ha cambiado. Actualiza los datos antes de eliminarlo."); if (!["borrador", "en_revision"].includes(item.estado) || this.versions.some(version => version.estimateId === id)) throw new ConflictError("Solo se puede eliminar un borrador nunca publicado"); this.items.splice(this.items.indexOf(item), 1); }
  async saveVersion(item: Omit<EstimateVersion, "id" | "createdAt">) { const saved: EstimateVersion = { ...item, id: this.nextVersionId++, createdAt: new Date() }; this.versions.push(saved); return saved; }
  async findVersions(estimateId: number) { return this.versions.filter(item => item.estimateId === estimateId).sort((a, b) => b.version - a.version); }
  async signVersion(estimateId: number, version: number, firma: Record<string, unknown>, firmadoAt: Date) { const old = this.versions.find(item => item.estimateId === estimateId && item.version === version && !item.firmadoAt); if (!old) throw new NotFoundError("Versión firmable"); const next = { ...old, firma, firmadoAt }; this.versions[this.versions.indexOf(old)] = next; return next; }
}

export class InMemoryChangeOrderRepository implements IChangeOrderRepository {
  constructor(private readonly projects?: IProjectRepository) {}
  private changing = false;
  async transition(id: number, projectId: number, expected: ChangeOrder["estado"], next: ChangeOrder["estado"], _actorId: number, expectedRevision: number) {
    if (this.changing) throw new ConflictError("La orden está siendo actualizada");
    this.changing = true;
    try {
      const item = this.items.find(row => row.id === id && row.projectId === projectId);
      if (!item || item.estado !== expected || item.revision !== expectedRevision) throw new ConflictError("La orden ha cambiado o ya fue resuelta");
      const currentProject = await this.projects?.findById(projectId);
      if (currentProject?.archivedAt) throw new ConflictError("La obra está archivada y es de solo lectura");
      if (currentProject && next !== "rechazado" && !canChangeProjectScope(currentProject)) throw new ConflictError("La obra está cerrada y su alcance ya no se puede modificar");
      if (next === "aprobado") {
        const project = currentProject;
        if (!project || !this.projects) throw new NotFoundError("Proyecto");
        if (!project.fechaFinPrevista) throw new ConflictError("Falta la fecha de entrega de la obra");
        const violation = scopeDeductionViolation(project.hitos, item.payload);
        if (violation) throw new ValidationError(violation, "scopeAdjustment");
        const approvedAt = new Date();
        const isDeduction = item.payload.scopeAdjustment?.type === "deduction";
        const fiscalSnapshot = createFiscalSnapshot(item.payload.partidas, { type: "change_order", id: item.id }, approvedAt, isDeduction ? "decrease" : "increase");
        const hadContractMilestones = project.hitos.some(item => item.kind === "contractual");
        const legacyProgressFloor = project.legacyProgressFloor ?? (hadContractMilestones ? undefined : project.progreso.value);
        const contractualMilestones = isDeduction ? [] : createContractMilestones(
          item.payload.partidas,
          { type: "change_order", id: item.id },
          project.fechaFinPrevista,
        );
        const updatedMilestones = isDeduction
          ? applyApprovedScopeDeduction(project.hitos, item.payload, item.id, approvedAt)
          : mergeContractMilestones(project.hitos, contractualMilestones);
        await this.projects.update(projectId, {
          presupuesto: isDeduction
            ? project.presupuesto.minus(Money.of(fiscalSnapshot.baseAmount))
            : project.presupuesto.plus(Money.of(fiscalSnapshot.baseAmount)),
          fiscalSnapshots: [...(project.fiscalSnapshots ?? []), fiscalSnapshot],
          hitos: updatedMilestones,
          progreso: Percentage.of(calculateContractProgress(updatedMilestones, legacyProgressFloor ?? 0) ?? project.progreso.value),
          ...(legacyProgressFloor === undefined ? {} : { legacyProgressFloor }),
        }, project.revision ?? 0);
      }
      return this.update(id, { estado: next, aprobadoAt: next === "aprobado" ? new Date() : null }, item.revision);
    } finally { this.changing = false; }
  }
  private readonly items: ChangeOrder[] = []; private nextId = 1;
  async findByProject(projectId: number) { return this.items.filter(item => item.projectId === projectId); }
  async save(item: Omit<ChangeOrder, "id" | "createdAt">) { const saved: ChangeOrder = { ...item, id: this.nextId++, createdAt: new Date() }; this.items.push(saved); return saved; }
  async update(id: number, changes: Partial<Pick<ChangeOrder, "estado" | "payload" | "aprobadoAt">>, expectedRevision: number) { const old = this.items.find(item => item.id === id); if (!old) throw new NotFoundError("Orden de cambio"); if (old.revision !== expectedRevision) throw new ConflictError("La orden ha cambiado. Actualiza los datos."); if (changes.payload && old.estado !== "borrador") throw new ConflictError("Una orden publicada no se puede modificar"); const next = { ...old, ...changes, revision: old.revision + 1 }; this.items[this.items.indexOf(old)] = next; return next; }
}

// In production: Redis with TTL — challenges auto-expire without a cleanup job.
// Here we check `exp` on every get().
export class InMemoryAuditRepository implements IAuditRepository {
  private readonly entries: AuditEntry[] = [];

  async append(entry: AuditEntry): Promise<void> {
    // Append-only: entries are NEVER mutated or removed
    this.entries.push(entry);
  }
  async findAll(opts: {
    page?: number; limit?: number;
    action?: string | null; userId?: number | null;
    from?: Date | null;     to?: Date | null;
  }): Promise<{ items: AuditEntry[]; total: number; page: number; limit: number; pages: number }> {
    const page  = opts.page  ?? 0;
    const limit = opts.limit ?? 50;
    let filtered = [...this.entries].reverse();
    if (opts.action) filtered = filtered.filter(e => e.action === opts.action);
    if (opts.userId) filtered = filtered.filter(e => e.userId === opts.userId);
    if (opts.from)   filtered = filtered.filter(e => e.timestamp >= opts.from!);
    if (opts.to)     filtered = filtered.filter(e => e.timestamp <= opts.to!);
    const total = filtered.length;
    const items = filtered.slice(page * limit, page * limit + limit);
    return { items, total, page, limit, pages: Math.ceil(total / limit) };
  }
}
