import { isValidSpanishPhone, normalizeProfessionalTrade, type ProfessionalProfile } from "@reformapro/domain";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "@reformapro/domain/errors";
import type { IProjectRepository, IUserRepository } from "@reformapro/domain/repositories";
import { Email } from "@reformapro/domain/value-objects";

export interface ProfessionalProfileStore {
  list(): Promise<ProfessionalProfile[]>;
  find(id: number): Promise<ProfessionalProfile | null>;
  create(profile: Omit<ProfessionalProfile, "id" | "createdAt">, customTradeKey: string | null): Promise<ProfessionalProfile>;
}

export class ProfessionalProfileUseCases {
  constructor(private readonly users: IUserRepository, private readonly projects: IProjectRepository, private readonly profiles: ProfessionalProfileStore) {}

  private async requireAdmin(actorId: number) {
    const actor = await this.users.findById(actorId);
    if (!actor?.activo || actor.rol !== "admin") throw new ForbiddenError();
  }

  async list(actorId: number) {
    await this.requireAdmin(actorId);
    return this.profiles.list();
  }

  async create(actorId: number, input: Record<string, unknown>) {
    await this.requireAdmin(actorId);
    const nombre = typeof input.nombre === "string" ? input.nombre.trim() : "";
    if (!nombre || nombre.length > 120) throw new ValidationError("Indica un nombre de hasta 120 caracteres", "nombre");
    const trade = typeof input.profesion === "string" ? normalizeProfessionalTrade(input.profesion) : null;
    if (!trade) throw new ValidationError("Escribe un oficio válido de hasta 80 caracteres", "profesion");
    const optional = (value: unknown, field: string, max: number) => {
      if (value === undefined || value === null || value === "") return null;
      if (typeof value !== "string" || value.trim().length > max) throw new ValidationError("Dato de contacto inválido", field);
      return value.trim() || null;
    };
    const email = optional(input.email, "email", 254);
    const telefono = optional(input.telefono, "telefono", 30);
    if (telefono && !isValidSpanishPhone(telefono)) throw new ValidationError("Indica un teléfono válido", "telefono");
    return this.profiles.create({ nombre, profesion: trade.name, email: email ? Email.of(email).value : null, telefono }, trade.standard ? null : trade.key);
  }

  async setAssignment(actorId: number, projectId: number, profileId: number, assigned: boolean) {
    await this.requireAdmin(actorId);
    const project = await this.projects.findById(projectId);
    if (!project) throw new NotFoundError("Obra");
    if (project.archivedAt) throw new ConflictError("La obra está archivada");
    const assignments = project.fichasProfesionalesAsignadas ?? [];
    if (assigned) {
      if (assignments.some(item => item.profileId === profileId)) return project;
      const profile = await this.profiles.find(profileId);
      if (!profile) throw new NotFoundError("Ficha profesional");
      return this.projects.update(projectId, {
        fichasProfesionalesAsignadas: [...assignments, { profileId, nombre: profile.nombre, profesion: profile.profesion }],
      }, project.revision ?? 0);
    }
    if (!assignments.some(item => item.profileId === profileId)) return project;
    return this.projects.update(projectId, {
      fichasProfesionalesAsignadas: assignments.filter(item => item.profileId !== profileId),
    }, project.revision ?? 0);
  }
}
